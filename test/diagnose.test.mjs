import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { diagnose } from '../lib/diagnose.mjs';
import { closeServers, GOOD_TOOL, mcpHandler, sendJson, startServer } from './fixture-server.mjs';

afterEach(closeServers);

const ids = (report) => report.findings.map(({ id }) => id).filter((id) => id !== 'tools-size');

async function check(handler, options = {}) {
  const server = await startServer(handler);
  const report = await diagnose({ url: server.url, ...options });
  return { report, calls: server.calls };
}

const respondWith = (status, body = '', headers = {}) => ({ response }) => response.writeHead(status, headers).end(body);

test('a server with both protocol eras works without faults', async () => {
  const { report } = await check(mcpHandler());
  assert.equal(report.status, 'working');
  assert.deepEqual(report.protocolVersions, ['2026-07-28', '2025-11-25']);
  assert.equal(report.toolCount, 1);
  assert.deepEqual(report.findings.map(({ id }) => id), ['tools-size']);
});

test('only read-only methods are sent', async () => {
  const { calls } = await check(mcpHandler({ sessionId: 'abc' }));
  const methods = new Set(calls.map(({ verb, message }) => message?.method ?? verb));
  assert.deepEqual([...methods].sort(), ['DELETE', 'initialize', 'notifications/initialized', 'server/discover', 'tools/list']);
});

test('a legacy server is reported as an older revision', async () => {
  const { report } = await check(mcpHandler({ eras: ['legacy'] }));
  assert.equal(report.status, 'working');
  assert.deepEqual(ids(report), ['older-revision']);
});

test('a modern-only server works and is reported', async () => {
  const { report } = await check(mcpHandler({ eras: ['modern'] }));
  assert.equal(report.status, 'working');
  assert.deepEqual(ids(report), ['modern-only']);
});

test('a modern server without server/discover is an error', async () => {
  const { report } = await check(mcpHandler({ eras: ['modern'], discover: false }));
  assert.equal(report.status, 'working');
  assert.ok(ids(report).includes('discover-missing'));
});

test('missing modern result fields are a warning', async () => {
  const { report } = await check(mcpHandler({ modernFields: {} }));
  assert.equal(report.findings.filter(({ id }) => id === 'result-fields-missing').length, 2);
});

test('open SSE streams are read up to the answer', async () => {
  const { report } = await check(mcpHandler({ sse: true, sessionId: 'abc' }));
  assert.equal(report.status, 'working');
  assert.deepEqual(ids(report), []);
});

test('the session ID is sent on every later legacy request', async () => {
  const { calls } = await check(mcpHandler({ eras: ['legacy'], sessionId: 'session-1' }));
  const start = calls.findIndex(({ message }) => message?.method === 'initialize');
  const later = calls.slice(start + 1);
  assert.equal(later.length, 4);
  assert.ok(later.every(({ headers }) => headers['mcp-session-id'] === 'session-1' && headers['mcp-protocol-version'] === '2025-11-25'));
});

test('a session ID with spaces is an error', async () => {
  const { report } = await check(mcpHandler({ eras: ['legacy'], sessionId: 'not valid' }));
  assert.ok(ids(report).includes('session-id-invalid'));
});

test('session deletion is checked', async () => {
  const expected = [[{}, []], [{ deleteStatus: 405 }, []], [{ deleteStatus: 500 }, ['session-delete-failed']],
    [{ keepsDeletedSession: true }, ['session-still-answers']]];
  for (const [options, findings] of expected) {
    const { report } = await check(mcpHandler({ sessionId: 'abc', ...options }));
    assert.deepEqual(ids(report), findings);
  }
});

test('handshake faults are reported', async () => {
  const { report } = await check(mcpHandler({ eras: ['legacy'], version: '1.0', serverInfo: {}, initializedStatus: 400 }));
  for (const id of ['protocol-version-invalid', 'server-info-missing', 'initialized-rejected']) assert.ok(ids(report).includes(id), id);
  const relaxed = await check(mcpHandler({ initializedStatus: 200 }));
  assert.deepEqual(ids(relaxed.report), ['initialized-status']);
});

test('a wrong content type is an error', async () => {
  const { report } = await check(mcpHandler({ contentType: 'text/plain' }));
  assert.deepEqual(ids(report), ['content-type-wrong']);
});

test('a server without the tools capability is not asked for tools', async () => {
  const { report, calls } = await check(mcpHandler({ capabilities: {} }));
  assert.deepEqual(ids(report), ['tools-not-offered']);
  assert.ok(!calls.some(({ message }) => message?.method === 'tools/list'));
});

test('an empty tool list is a warning', async () => {
  const { report } = await check(mcpHandler({ tools: [] }));
  assert.deepEqual(ids(report), ['tools-empty']);
});

test('all pages of the tool list are read', async () => {
  const pages = (index) => ({ tools: [{ ...GOOD_TOOL, name: `tool_${index}` }], ...(index < 2 ? { nextCursor: String(index + 1) } : {}) });
  const { report } = await check(mcpHandler({ pages }));
  assert.equal(report.toolCount, 3);
  assert.deepEqual(ids(report), []);
});

test('repeated cursors and endless pages stop', async () => {
  const repeated = await check(mcpHandler({ pages: () => ({ tools: [], nextCursor: '1' }) }));
  assert.ok(ids(repeated.report).includes('cursor-repeated'));
  const endless = await check(mcpHandler({ pages: (index) => ({ tools: [{ ...GOOD_TOOL, name: `t${index}` }], nextCursor: String(index + 1) }) }), { limits: { toolPages: 3 } });
  assert.ok(ids(endless.report).includes('tools-truncated'));
  assert.equal(endless.report.toolCount, 3);
});

test('an invalid tool list is an error', async () => {
  const { report } = await check(mcpHandler({ pages: () => ({ tools: 'none' }) }));
  assert.ok(ids(report).includes('tools-list-failed'));
});

test('a web page and a document are not endpoints', async () => {
  for (const type of ['text/html', 'text/markdown', 'application/json']) {
    const { report } = await check(({ request, response }) =>
      response.writeHead(request.method === 'GET' ? 200 : 422, { 'content-type': type }).end('{}'));
    assert.equal(report.status, 'page', type);
    assert.deepEqual(ids(report), ['not-an-endpoint']);
  }
});

test('the deprecated HTTP+SSE transport is recognized', async () => {
  const { report } = await check(({ request, response }) => {
    if (request.method !== 'GET') return response.writeHead(405).end();
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    return response.write('event: endpoint\ndata: /messages\n\n');
  });
  assert.equal(report.status, 'unsupported-transport');
});

test('a redirect is reported and not followed', async () => {
  const { report, calls } = await check(respondWith(308, '', { location: 'https://example.com/mcp?key=private-value' }));
  assert.equal(report.status, 'redirect');
  assert.match(report.findings[0].detail, /example\.com\/mcp\?\[hidden\]/);
  assert.equal(calls.length, 2);
});

test('server errors, missing pages and JSON-RPC errors are broken', async () => {
  for (const handler of [
    respondWith(502, '<html>', { 'content-type': 'text/html' }),
    respondWith(404),
    ({ response, message }) => sendJson(response, { jsonrpc: '2.0', id: message?.id, error: { code: -32603, message: 'Internal' } }),
  ]) {
    const { report } = await check(handler);
    assert.equal(report.status, 'broken');
    assert.deepEqual(ids(report), ['handshake-failed']);
  }
});

test('an answer with the wrong id is not accepted', async () => {
  const { report } = await check(({ response }) => sendJson(response, { jsonrpc: '2.0', id: 999, result: { protocolVersion: '2025-11-25' } }));
  assert.notEqual(report.status, 'working');
});

test('a closed port is unreachable', async () => {
  const server = await startServer(respondWith(200));
  await server.close();
  const report = await diagnose({ url: server.url });
  assert.equal(report.status, 'unreachable');
  assert.equal(report.findings[0].detail, 'ECONNREFUSED');
});

test('slow and oversized answers stop at the limits', async () => {
  const slow = await check(() => {}, { limits: { requestMs: 60 } });
  assert.equal(slow.report.status, 'unreachable');
  assert.equal(slow.report.findings[0].detail, 'timeout');
  const large = await check(({ request, response }) => {
    response.writeHead(request.method === 'GET' ? 405 : 200, { 'content-type': 'application/json' });
    response.end(`"${'x'.repeat(5000)}"`);
  }, { limits: { bodyBytes: 1000 } });
  assert.equal(large.report.status, 'broken');
  assert.match(large.report.findings[0].detail, /too large/);
});

test('HTTP 402 and 403 are protected', async () => {
  const paid = await check(respondWith(402));
  assert.equal(paid.report.status, 'protected');
  assert.deepEqual(ids(paid.report), ['payment-required']);
  const refused = await check(respondWith(403));
  assert.deepEqual(ids(refused.report), ['access-refused']);
});

test('a login that starts at tools/list is protected', async () => {
  const open = mcpHandler({ eras: ['legacy'] });
  const { report } = await check((exchange) =>
    exchange.message?.method === 'tools/list' ? respondWith(401)(exchange) : open(exchange));
  assert.equal(report.status, 'protected');
  assert.deepEqual(report.protocolVersions, ['2025-11-25']);
  assert.ok(ids(report).includes('login-required'));
});
