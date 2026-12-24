import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import { createFinding } from './findings.mjs';
import { discard, failureReason, parseJson, readText } from './http.mjs';
import { cleanText, displayUrl } from './text.mjs';

const WELL_KNOWN = '/.well-known/oauth-protected-resource';
const PRIVATE_NETWORKS = new BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3],
]) PRIVATE_NETWORKS.addSubnet(network, prefix, 'ipv4');
for (const [network, prefix] of [
  ['::', 96], ['::ffff:0:0:0', 96], ['64:ff9b::', 96], ['64:ff9b:1::', 48], ['100::', 64], ['2001::', 32], ['2002::', 16],
  ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8],
]) PRIVATE_NETWORKS.addSubnet(network, prefix, 'ipv6');

export function isPrivateAddress(address) {
  return PRIVATE_NETWORKS.check(address, isIP(address) === 6 ? 'ipv6' : 'ipv4');
}

export function challengeParameter(header, name) {
  const match = new RegExp(`(?:^|[\\s,])${name}\\s*=\\s*(?:"([^"]*)"|([^\\s,]+))`, 'i').exec(header ?? '');
  return match ? match[1] ?? match[2] : undefined;
}

export const metadataUrlFromChallenge = (header) => challengeParameter(header, 'resource_metadata');

export function wellKnownUrls(target) {
  const { origin, pathname } = new URL(target);
  const path = pathname.replace(/\/$/, '');
  return path ? [`${origin}${WELL_KNOWN}${path}`, `${origin}${WELL_KNOWN}`] : [`${origin}${WELL_KNOWN}`];
}

export async function assertSafeMetadataUrl(value, targetOrigin, resolve = lookup) {
  const url = new URL(value);
  if (url.username || url.password) throw new Error('URL contains credentials');
  if (url.origin === targetOrigin) return url;
  if (url.protocol !== 'https:') throw new Error('URL is not HTTPS');
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  const addresses = isIP(hostname) ? [{ address: hostname }] : await resolve(hostname, { all: true });
  if (addresses.some(({ address }) => isPrivateAddress(address))) throw new Error('URL points to a private network');
  return url;
}

async function fetchMetadata(startUrl, { targetOrigin, limits, budget, fetchImpl, resolve }) {
  let next = startUrl;
  for (let hop = 0; hop <= limits.metadataRedirects; hop++) {
    const url = await assertSafeMetadataUrl(next, targetOrigin, resolve);
    const response = await fetchImpl(url, {
      redirect: 'manual', signal: budget.signal(), headers: { accept: 'application/json', 'user-agent': 'mcp-doctor/0.1.0' },
    });
    const location = response.headers.get('location');
    if (response.status >= 300 && response.status < 400 && location) {
      await discard(response);
      next = new URL(location, url).href;
      continue;
    }
    if (response.status !== 200) {
      await discard(response);
      throw new Error(`HTTP ${response.status}`);
    }
    const document = parseJson(await readText(response, limits.bodyBytes));
    if (!document || typeof document !== 'object' || Array.isArray(document)) throw new Error('response is not a JSON object');
    return document;
  }
  throw new Error('too many redirects');
}

const directoryPath = ({ pathname }) => pathname.endsWith('/') ? pathname : `${pathname}/`;

export function resourceCoversTarget(resource, target) {
  if (typeof resource !== 'string' || !URL.canParse(resource)) return false;
  const [covering, covered] = [new URL(resource), new URL(target)];
  return covering.origin === covered.origin && directoryPath(covered).startsWith(directoryPath(covering));
}

function inspectMetadata(document, target, clean) {
  const servers = document.authorization_servers;
  const findings = [];
  if (!Array.isArray(servers) || !servers.some((server) => typeof server === 'string' && URL.canParse(server))) {
    findings.push(createFinding('auth-servers-missing'));
  }
  if (!resourceCoversTarget(document.resource, target)) {
    findings.push(createFinding('auth-resource-mismatch', `resource: ${displayUrl(document.resource, { clean })}`));
  }
  return findings;
}

function explain(error) {
  const reason = failureReason(error);
  return reason === 'network error' && error.message ? error.message : reason;
}

export async function inspectAuthorization({ url, challenge, limits, budget, fetchImpl = fetch, resolve = lookup, clean = cleanText }) {
  const context = { targetOrigin: new URL(url).origin, limits, budget, fetchImpl, resolve };
  const advertised = metadataUrlFromChallenge(challenge);
  if (advertised !== undefined) {
    try {
      return inspectMetadata(await fetchMetadata(advertised, context), url, clean);
    } catch (error) {
      return [createFinding('auth-metadata-broken', `${displayUrl(advertised, { clean })}: ${clean(explain(error))}`)];
    }
  }
  for (const candidate of wellKnownUrls(url)) {
    try {
      return inspectMetadata(await fetchMetadata(candidate, context), url, clean);
    } catch {
      continue;
    }
  }
  return [createFinding('auth-metadata-missing')];
}
