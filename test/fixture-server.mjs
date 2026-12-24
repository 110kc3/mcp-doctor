import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';

export const GOOD_TOOL = {
  name: 'get_weather', description: 'Gets the weather.', annotations: { readOnlyHint: true },
  inputSchema: { type: 'object', properties: { city: { type: 'string', description: 'City name.' } } },
};
const openServers = new Set();
const MODERN = '2026-07-28';

export function sendJson(response, body, { status = 200, headers = {} } = {}) {
  response.writeHead(status, { 'content-type': 'application/json', ...headers });
  response.end(JSON.stringify(body));
}

async function readMessage(request) {
  let text = '';
  for await (const chunk of request) text += chunk;
  return text ? JSON.parse(text) : undefined;
}

export async function startServer(handler) {
  const calls = [];
  const server = createServer(async (request, response) => {
    const message = await readMessage(request);
    calls.push({ verb: request.method, path: request.url, headers: request.headers, message });
    await handler({ request, response, message, origin: `http://${request.headers.host}` });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const close = async () => {
    openServers.delete(close);
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  };
  openServers.add(close);
  return { origin, url: `${origin}/mcp`, calls, close };
}

export async function closeServers() {
  await Promise.all([...openServers].map((close) => close()));
}

export function mcpHandler({
  eras = ['modern', 'legacy'], tools = [GOOD_TOOL], sessionId, pages, version = '2025-11-25', sse = false,
  initializedStatus = 202, capabilities = { tools: {} }, serverInfo = { name: 'fixture', version: '1.0.0' },
  modernFields = { resultType: 'complete', ttlMs: 0, cacheScope: 'public' }, contentType, discover = true,
  deleteStatus = 204, keepsDeletedSession = false,
} = {}) {
  let sessionEnded = false;
  return ({ request, response, message }) => {
    if (request.method === 'DELETE') {
      sessionEnded = !keepsDeletedSession;
      return response.writeHead(deleteStatus).end();
    }
    if (request.method === 'GET') return response.writeHead(405).end();
    if (message.id === undefined) return response.writeHead(initializedStatus).end();
    const isModern = request.headers['mcp-protocol-version'] === MODERN;
    const fail = (code, text, status = 400) => sendJson(response, { jsonrpc: '2.0', id: message.id, error: { code, message: text } }, { status });
    const reply = (result, headers = {}) => {
      const body = { jsonrpc: '2.0', id: message.id, result };
      if (!sse) return sendJson(response, body, { headers: { ...headers, ...(contentType ? { 'content-type': contentType } : {}) } });
      response.writeHead(200, { 'content-type': 'text/event-stream', ...headers });
      response.write(': keep-alive\r\n\r\n');
      response.write(`data: ${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/message', params: {} })}\r\n\r`);
      return response.write(`\nevent: message\r\ndata: ${JSON.stringify(body)}\r\n\r\n`);
    };
    const listTools = () => pages ? pages(Number(message.params.cursor ?? 0)) : { tools };
    if (isModern) {
      if (!eras.includes('modern')) return fail(-32000, 'Server not initialized');
      if (message.method === 'server/discover' && discover) {
        return reply({ ...modernFields, supportedVersions: [MODERN], capabilities, _meta: { 'io.modelcontextprotocol/serverInfo': serverInfo } });
      }
      if (message.method === 'tools/list') return reply({ ...modernFields, ...listTools() });
      return fail(-32601, 'Method not found', 404);
    }
    if (!eras.includes('legacy')) return fail(-32020, 'Header mismatch');
    if (message.method === 'initialize') {
      return reply({ protocolVersion: version, capabilities, serverInfo }, sessionId ? { 'mcp-session-id': sessionId } : {});
    }
    if (sessionEnded) return fail(-32000, 'Session ended', 404);
    if (sessionId && request.headers['mcp-session-id'] !== sessionId) return fail(-32000, 'Session is missing');
    if (message.method === 'tools/list') return reply(listTools());
    return fail(-32601, 'Method not found');
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const handler = mcpHandler();
  createServer(async (request, response) => {
    const message = await readMessage(request);
    handler({ request, response, message });
  }).listen(Number(process.argv[2]), '127.0.0.1');
}
