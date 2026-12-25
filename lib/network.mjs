import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';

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
