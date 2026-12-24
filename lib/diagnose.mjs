import { inspectAuthorization } from './auth.mjs';
import { createFinding } from './findings.mjs';
import { createBudget, DEFAULT_LIMITS } from './http.mjs';
import { createClient, LEGACY_VERSIONS, MODERN_VERSION } from './rpc.mjs';
import { cleanText, displayUrl, redact, secretsFor } from './text.mjs';
import { inspectTools, listTools } from './tools.mjs';

const PROTECTED_STATUSES = [401, 402, 403];
const MODERN_ERROR_CODES = [-32020, -32021, -32022];
const METHOD_NOT_FOUND = -32601;
const VISIBLE_ASCII = /^[\x21-\x7e]+$/;

const isObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const isProtected = (outcome) => PROTECTED_STATUSES.includes(outcome?.status);

function describeOutcome(outcome) {
  if (outcome.failure) return outcome.failure;
  const problem = outcome.message?.error
    ? `JSON-RPC error ${cleanText(outcome.message.error.code, 20)}: ${cleanText(outcome.message.error.message, 150)}`
    : outcome.readFailure ?? 'no JSON-RPC answer';
  return `HTTP ${outcome.status}, ${problem}`;
}

function inspectContentType(outcome) {
  const isAllowed = ['application/json', 'text/event-stream'].includes(outcome.type);
  return isAllowed ? [] : [createFinding('content-type-wrong', outcome.type || 'no Content-Type')];
}

function inspectServerInfo(info) {
  const isComplete = typeof info?.name === 'string' && info.name && typeof info?.version === 'string' && info.version;
  return isComplete ? [] : [createFinding('server-info-missing')];
}

function inspectCapabilities(capabilities) {
  return isObject(capabilities) ? [] : [createFinding('capabilities-missing')];
}

function inspectModernFields(result, method) {
  const missing = [
    ['resultType', result.resultType === 'complete'],
    ['ttlMs', Number.isInteger(result.ttlMs) && result.ttlMs >= 0],
    ['cacheScope', ['public', 'private'].includes(result.cacheScope)],
  ].filter(([, isValid]) => !isValid).map(([field]) => field);
  return missing.length ? [createFinding('result-fields-missing', `${method}: ${missing.join(', ')}`)] : [];
}

async function inspectToolList(capabilities, requestPage, limits) {
  if (isObject(capabilities) && !capabilities.tools) return { findings: [createFinding('tools-not-offered')] };
  const list = await listTools(requestPage, limits.toolPages);
  if (!list.failedOutcome) return { toolCount: list.tools.length, findings: [...list.findings, ...inspectTools(list.tools)] };
  if (isProtected(list.failedOutcome)) return { blockedBy: list.failedOutcome, findings: [] };
  return { findings: [createFinding('tools-list-failed', describeOutcome(list.failedOutcome))] };
}

async function inspectSessionEnd(client, session, canListTools) {
  const ending = await client.endSession(session);
  if (ending.failure || ending.status >= 500) {
    return [createFinding('session-delete-failed', ending.failure ?? `HTTP ${ending.status}`)];
  }
  const wasDeleted = ending.status >= 200 && ending.status < 300;
  if (!wasDeleted || !canListTools) return [];
  const afterwards = await client.legacyRequest('tools/list', {}, session);
  return afterwards.message?.result ? [createFinding('session-still-answers')] : [];
}

async function checkLegacy(client, outcome, limits) {
  const { protocolVersion, capabilities, serverInfo } = outcome.message.result;
  const findings = [
    ...inspectContentType(outcome), ...inspectCapabilities(capabilities), ...inspectServerInfo(serverInfo),
  ];
  const isKnownVersion = LEGACY_VERSIONS.includes(protocolVersion);
  if (!isKnownVersion) findings.push(createFinding('protocol-version-invalid', protocolVersion));
  const sessionId = outcome.headers.get('mcp-session-id');
  const hasUsableSession = sessionId !== null && VISIBLE_ASCII.test(sessionId);
  if (sessionId !== null && !hasUsableSession) findings.push(createFinding('session-id-invalid'));
  const session = {
    ...(isKnownVersion ? { 'mcp-protocol-version': protocolVersion } : {}),
    ...(hasUsableSession ? { 'mcp-session-id': sessionId } : {}),
  };
  const confirmation = await client.confirmInitialized(session);
  const wasAccepted = confirmation.status >= 200 && confirmation.status < 300;
  if (!wasAccepted) findings.push(createFinding('initialized-rejected', confirmation.failure ?? `HTTP ${confirmation.status}`));
  else if (confirmation.status !== 202) findings.push(createFinding('initialized-status', `HTTP ${confirmation.status}`));

  const list = await inspectToolList(capabilities, (params) => client.legacyRequest('tools/list', params, session), limits);
  if (hasUsableSession) findings.push(...await inspectSessionEnd(client, session, list.toolCount !== undefined));
  return { ...list, version: protocolVersion, serverInfo, findings: [...findings, ...list.findings] };
}

async function checkModern(client, outcome, limits) {
  const result = outcome.message.result;
  const serverInfo = result._meta?.['io.modelcontextprotocol/serverInfo'];
  let firstPageFindings;
  const requestPage = async (params) => {
    const page = await client.modernRequest('tools/list', params);
    if (page.message?.result) firstPageFindings ??= inspectModernFields(page.message.result, 'tools/list');
    return page;
  };
  const list = await inspectToolList(result.capabilities, requestPage, limits);
  return {
    ...list, version: MODERN_VERSION, serverInfo,
    findings: [
      ...inspectContentType(outcome), ...inspectCapabilities(result.capabilities), ...inspectServerInfo(serverInfo),
      ...inspectModernFields(result, 'server/discover'), ...(firstPageFindings ?? []), ...list.findings,
    ],
  };
}

async function checkModernWithoutDiscover(client, limits) {
  const requestPage = (params) => client.modernRequest('tools/list', params);
  const firstPage = await requestPage({});
  if (!Array.isArray(firstPage.message?.result?.tools)) return undefined;
  const list = await inspectToolList(undefined, requestPage, limits);
  return { ...list, version: MODERN_VERSION, findings: [createFinding('discover-missing'), ...list.findings] };
}

function supportsModern(outcome) {
  const versions = outcome.message?.result?.supportedVersions;
  return Array.isArray(versions) && versions.includes(MODERN_VERSION);
}

function mergeFindings(groups) {
  const unique = new Map(groups.flat().map((finding) => [`${finding.id}|${finding.detail ?? ''}`, finding]));
  return [...unique.values()];
}

async function explainProtection(outcome, context) {
  if (outcome.status === 402) return [createFinding('payment-required')];
  if (context.token) return [createFinding('token-rejected', `HTTP ${outcome.status}`)];
  if (outcome.status === 403) return [createFinding('access-refused')];
  const challenge = outcome.headers.get('www-authenticate');
  return [createFinding('login-required'), ...await inspectAuthorization({ ...context, challenge })];
}

async function explainFailure(client, outcomes) {
  if (outcomes.every(({ failure }) => failure)) {
    return { status: 'unreachable', findings: [createFinding('unreachable', outcomes.at(-1).failure)] };
  }
  const redirect = outcomes.find(({ status }) => status >= 300 && status < 400);
  if (redirect) {
    const location = redirect.headers.get('location');
    const detail = `HTTP ${redirect.status}${location ? ` to ${displayUrl(location)}` : ''}`;
    return { status: 'redirect', findings: [createFinding('redirect', detail)] };
  }
  const lastOutcome = outcomes.at(-1);
  const isServerError = lastOutcome.status >= 500;
  const speaksJsonRpc = outcomes.some(({ message }) => message);
  if (!isServerError && !speaksJsonRpc) {
    const page = await client.lookAtPage();
    if (page.status === 200 && page.type === 'text/event-stream') {
      return { status: 'unsupported-transport', findings: [createFinding('http-sse-only')] };
    }
    if (page.status === 200) return { status: 'page', findings: [createFinding('not-an-endpoint', page.type)] };
  }
  return { status: 'broken', findings: [createFinding('handshake-failed', describeOutcome(lastOutcome))] };
}

function summarizeServer(info) {
  if (typeof info?.name !== 'string') return {};
  return { server: cleanText(`${info.name} ${info.version ?? ''}`, 120) };
}

async function runChecks(context) {
  const client = createClient(context);
  const { limits } = context;
  const discovery = await client.modernRequest('server/discover');
  const initialization = await client.initialize();
  const isLegacy = isObject(initialization.message?.result) && typeof initialization.message.result.protocolVersion === 'string';
  let modern = supportsModern(discovery) ? await checkModern(client, discovery, limits) : undefined;
  const legacy = isLegacy ? await checkLegacy(client, initialization, limits) : undefined;

  const blockedAtStart = [discovery, initialization].find(isProtected);
  const discoverIsUnknown = discovery.message?.error?.code === METHOD_NOT_FOUND;
  const answersAsModern = MODERN_ERROR_CODES.includes(initialization.message?.error?.code);
  if (!modern && !legacy && (discoverIsUnknown || answersAsModern)) modern = await checkModernWithoutDiscover(client, limits);

  const working = [modern, legacy].filter(Boolean);
  const blocked = working.find(({ blockedBy }) => blockedBy)?.blockedBy ?? (working.length ? undefined : blockedAtStart);
  if (!working.length && !blocked) return explainFailure(client, [discovery, initialization]);

  const eraFindings = working.length === 1 ? [createFinding(modern ? 'modern-only' : 'older-revision')] : [];
  return {
    status: blocked ? 'protected' : 'working',
    protocolVersions: working.map(({ version }) => cleanText(version, 40)),
    ...summarizeServer(working[0]?.serverInfo),
    ...(working[0]?.toolCount === undefined ? {} : { toolCount: working[0].toolCount }),
    findings: mergeFindings([
      ...working.map(({ findings }) => findings), eraFindings,
      blocked ? await explainProtection(blocked, context) : [],
    ]),
  };
}

function hideSecrets(report, secrets) {
  return {
    ...report,
    protocolVersions: redact(report.protocolVersions, secrets),
    ...(report.server ? { server: redact(report.server, secrets) } : {}),
    findings: report.findings.map((finding) =>
      finding.detail ? { ...finding, detail: redact(finding.detail, secrets) } : finding),
  };
}

export async function diagnose({ url, token, limits: overrides, fetchImpl = fetch, resolve }) {
  const limits = { ...DEFAULT_LIMITS, ...overrides };
  const budget = createBudget(limits);
  const result = await runChecks({ url, token, limits, budget, fetchImpl, resolve });
  return hideSecrets({ url: displayUrl(url), protocolVersions: [], ...result }, secretsFor(url, token));
}
