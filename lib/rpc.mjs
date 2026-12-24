import { discard, failureReason, mediaType, parseJson, readText, serverSentData } from './http.mjs';

export const MODERN_VERSION = '2026-07-28';
export const NEWEST_LEGACY_VERSION = '2025-11-25';
export const LEGACY_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const CLIENT_INFO = { name: 'mcp-doctor', version: '0.1.0' };
const USER_AGENT = 'mcp-doctor/0.1.0';

function isAnswerTo(id, message) {
  return Boolean(message) && typeof message === 'object' && message.jsonrpc === '2.0' && message.id === id
    && ('result' in message || 'error' in message);
}

async function findAnswer(response, id, maxBytes) {
  if (mediaType(response) !== 'text/event-stream') {
    const message = parseJson(await readText(response, maxBytes));
    const isErrorWithoutId = message?.jsonrpc === '2.0' && message.error && (message.id === null || message.id === undefined);
    return isAnswerTo(id, message) || isErrorWithoutId ? message : undefined;
  }
  for await (const data of serverSentData(response, maxBytes)) {
    const message = parseJson(data);
    if (isAnswerTo(id, message)) return message;
  }
  return undefined;
}

export function createClient({ url, token, limits, budget, fetchImpl = fetch }) {
  let nextId = 1;
  const authorization = token ? { authorization: `Bearer ${token}` } : {};
  const send = (method, headers, body) => fetchImpl(url, {
    method, body, redirect: 'manual', signal: budget.signal(),
    headers: { 'user-agent': USER_AGENT, ...authorization, ...headers },
  });
  const post = (message, headers) => send('POST', {
    'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers,
  }, JSON.stringify(message));

  async function request(method, params, headers = {}) {
    const id = nextId++;
    try {
      const response = await post({ jsonrpc: '2.0', id, method, params }, headers);
      const outcome = { status: response.status, headers: response.headers, type: mediaType(response) };
      const isRedirect = response.status >= 300 && response.status < 400;
      if (isRedirect) {
        await discard(response);
        return outcome;
      }
      try {
        return { ...outcome, message: await findAnswer(response, id, limits.bodyBytes) };
      } catch (error) {
        return { ...outcome, readFailure: failureReason(error) };
      }
    } catch (error) {
      return { failure: failureReason(error) };
    }
  }

  async function statusOnly(action) {
    try {
      const response = await action();
      const outcome = { status: response.status, type: mediaType(response) };
      await discard(response);
      return outcome;
    } catch (error) {
      return { failure: failureReason(error) };
    }
  }

  return {
    initialize: () => request('initialize', {
      protocolVersion: NEWEST_LEGACY_VERSION, capabilities: {}, clientInfo: CLIENT_INFO,
    }),
    legacyRequest: (method, params, session) => request(method, params, session),
    modernRequest: (method, params = {}) => request(method, {
      ...params,
      _meta: {
        'io.modelcontextprotocol/protocolVersion': MODERN_VERSION,
        'io.modelcontextprotocol/clientInfo': CLIENT_INFO,
        'io.modelcontextprotocol/clientCapabilities': {},
      },
    }, { 'mcp-protocol-version': MODERN_VERSION, 'mcp-method': method }),
    confirmInitialized: (session) => statusOnly(() => post({ jsonrpc: '2.0', method: 'notifications/initialized' }, session)),
    endSession: (session) => statusOnly(() => send('DELETE', session)),
    lookAtPage: () => statusOnly(() => send('GET', { accept: 'text/html, text/event-stream;q=0.9, */*;q=0.5' })),
  };
}
