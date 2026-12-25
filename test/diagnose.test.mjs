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

const answerWith = (result, options) => ({ response, message }) => sendJson(response, { jsonrpc: '2.0', id: message.id, result }, options);
const severityOf = (report, id) => report.findings.find((finding) => finding.id === id)?.severity;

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
  const later = calls.slice(start + 1).filter(({ headers }) => headers['mcp-protocol-version'] !== '2026-07-28');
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

const INITIALIZE_RESULT = { protocolVersion: '2025-11-25', capabilities: { tools: {} }, serverInfo: { name: 'f', version: '1' } };

const legacyResults = (answer) => (exchange) => {
  const result = { initialize: INITIALIZE_RESULT, 'tools/list': { tools: [GOOD_TOOL] } }[exchange.message?.method];
  if (!result) return respondWith(exchange.request.method === 'POST' && exchange.message.id === undefined ? 202 : 405)(exchange);
  return answer(exchange, result);
};

const eventStream = (write) => legacyResults(({ response, message }, result) => {
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  write(response, `data: ${JSON.stringify({ jsonrpc: '2.0', id: message.id, result })}`);
});

test('a result with an HTTP error status is not a working exchange', async () => {
  for (const status of [202, 404, 500]) {
    const { report } = await check(legacyResults((exchange, result) => answerWith(result, { status })(exchange)));
    assert.equal(report.status, 'broken', status);
    assert.match(report.findings[0].detail, /HTTP status that clients do not accept/);
  }
});

test('later pages that reach a limit give partial counts and a warning', async () => {
  const pages = (index) => ({ tools: [{ ...GOOD_TOOL, name: `t${index}`, description: 'x'.repeat(index ? 5000 : 5) }], ...(index ? {} : { nextCursor: '1' }) });
  const large = await check(mcpHandler({ eras: ['legacy'], pages }), { limits: { bodyBytes: 2000 } });
  assert.equal(large.report.toolCount, 1);
  assert.equal(severityOf(large.report, 'tools-partial'), 'warning');
  assert.ok(!ids(large.report).includes('tools-list-failed'));
  const first = await check(mcpHandler({ eras: ['legacy'], tools: [{ ...GOOD_TOOL, description: 'x'.repeat(5000) }] }), { limits: { bodyBytes: 2000 } });
  assert.equal(severityOf(first.report, 'tools-list-unread'), 'error');
});

test('a later page with a server fault is an error and keeps the partial count', async () => {
  const pages = (index) => index ? { tools: null } : { tools: [GOOD_TOOL], nextCursor: '1' };
  const { report } = await check(mcpHandler({ eras: ['legacy'], pages }));
  assert.equal(report.toolCount, 1);
  assert.equal(severityOf(report, 'tools-page-failed'), 'error');
});

test('a slow second generation does not turn a complete list into an error', async () => {
  for (const slowMethodCall of [1, 2]) {
    const answer = mcpHandler({
      sessionId: 'abc',
      pages: (index) => ({ tools: [{ ...GOOD_TOOL, name: `t${index}` }], ...(index < 2 ? { nextCursor: String(index + 1) } : {}) }),
    });
    let legacyLists = 0;
    const { report } = await check((exchange) => {
      const isLegacyList = exchange.message?.method === 'tools/list' && exchange.request.headers['mcp-protocol-version'] !== '2026-07-28';
      if (isLegacyList && ++legacyLists >= slowMethodCall) return undefined;
      return answer(exchange);
    }, { limits: { totalMs: 1500 } });
    assert.equal(report.toolCount, 3);
    assert.deepEqual(report.findings.filter(({ severity }) => severity === 'error'), []);
    assert.equal(report.findings.filter(({ id }) => id === 'tools-size').length, 1);
    assert.ok(ids(report).includes('check-incomplete'));
    assert.ok(!ids(report).includes('tools-partial'));
  }
});

test('a missing server/discover is reported for a server with both generations', async () => {
  const { report } = await check(mcpHandler({ discover: false }));
  assert.deepEqual(report.protocolVersions, ['2026-07-28', '2025-11-25']);
  assert.deepEqual(ids(report), ['discover-missing']);
  assert.equal(report.server, 'fixture 1.0.0');
});

test('a server without modern behavior does not get the modern revision', async () => {
  const { report } = await check((exchange) => {
    if (exchange.message?.method === 'tools/list') return answerWith({ tools: [GOOD_TOOL] })(exchange);
    return sendJson(exchange.response, { jsonrpc: '2.0', id: exchange.message?.id, error: { code: -32601, message: 'Method not found' } });
  });
  assert.equal(report.status, 'broken');
  assert.deepEqual(report.protocolVersions, []);
  const older = await check(legacyResults((exchange, result) => answerWith(result)(exchange)));
  assert.deepEqual(older.report.protocolVersions, ['2025-11-25']);
});

test('a login that starts after initialize gives no false errors', async () => {
  for (const listStatus of [401, 400]) {
    const open = mcpHandler({ eras: ['legacy'], sessionId: 'abc' });
    const { report } = await check((exchange) => {
      if (exchange.message?.method === 'notifications/initialized') return respondWith(401)(exchange);
      return exchange.message?.method === 'tools/list' ? respondWith(listStatus)(exchange) : open(exchange);
    });
    assert.equal(report.status, 'protected');
    assert.deepEqual(report.findings.filter(({ severity }) => severity === 'error'), []);
  }
});

test('a rejected notification is still an error if the tools are open', async () => {
  const { report } = await check(mcpHandler({ eras: ['legacy'], initializedStatus: 401 }));
  assert.equal(report.status, 'working');
  assert.ok(ids(report).includes('initialized-rejected'));
});

test('an event without its final blank line or with another type is not an answer', async () => {
  for (const write of [
    (response, data) => response.end(`${data}\n`),
    (response, data) => response.end(data),
    (response, data) => response.end(`event: other\n${data}\n\n`),
  ]) {
    const { report } = await check(eventStream(write));
    assert.equal(report.status, 'broken');
    assert.match(report.findings[0].detail, /no complete JSON-RPC answer/);
  }
});

test('all SSE line breaks work on an open stream', async () => {
  for (const lineBreak of ['\r', '\n', '\r\n']) {
    const { report } = await check(eventStream((response, data) =>
      response.write(`event: message${lineBreak}${data}${lineBreak}${lineBreak}`)), { limits: { requestMs: 2000 } });
    assert.equal(report.status, 'working', JSON.stringify(lineBreak));
  }
  const bytewise = await check(eventStream(async (response, data) => {
    for (const byte of Buffer.from(`id: 1\r\ndata:\r\n\r\n${data}\r\n\r\n`)) {
      response.write(Buffer.from([byte]));
      if (byte < 32) await new Promise((resolve) => setTimeout(resolve, 3));
    }
  }));
  assert.equal(bytewise.report.status, 'working');
});

test('a JSON-RPC error without an id is read from an event stream', async () => {
  const { report } = await check(respondWith(400, 'data: {"jsonrpc":"2.0","id":null,"error":{"code":-32000,"message":"Bad header"}}\n\n', { 'content-type': 'text/event-stream' }));
  assert.match(report.findings[0].detail, /-32000: Bad header/);
});

test('a page behind HTTP 403 is a warning, and a protected server is not', async () => {
  const page = await check(({ request, response }) =>
    response.writeHead(request.method === 'GET' ? 200 : 403, { 'content-type': 'text/html' }).end('<html>'));
  assert.equal(page.report.status, 'protected');
  assert.deepEqual(ids(page.report), ['access-refused', 'page-behind-refusal']);
  assert.equal(severityOf(page.report, 'page-behind-refusal'), 'warning');
  const jsonRefusal = await check(({ request, response, message }) => request.method === 'GET'
    ? response.writeHead(200, { 'content-type': 'text/html' }).end('<html>')
    : sendJson(response, { jsonrpc: '2.0', id: message.id, error: { code: -32000, message: 'Forbidden' } }, { status: 403 }));
  assert.deepEqual(ids(jsonRefusal.report), ['access-refused']);
});

test('a repeated cursor does not count the same tools again', async () => {
  const { report } = await check(mcpHandler({ eras: ['legacy'], pages: () => ({ tools: [GOOD_TOOL], nextCursor: '1' }) }));
  assert.equal(report.toolCount, 1);
  assert.deepEqual(ids(report), ['cursor-repeated', 'older-revision']);
});

const onMethod = (method, answer, otherwise) => (exchange) => (exchange.message?.method === method ? answer : otherwise)(exchange);
const isLegacyList = ({ request, message }) => message?.method === 'tools/list' && request.headers['mcp-protocol-version'] !== '2026-07-28';

test('a refused notification does not hide a fault that access cannot explain', async () => {
  const refuses = (options) => onMethod('notifications/initialized', respondWith(403), mcpHandler({ eras: ['legacy'], ...options }));
  const faulty = await check(onMethod('tools/list', respondWith(500), refuses()));
  assert.equal(faulty.report.status, 'working');
  assert.deepEqual(ids(faulty.report), ['initialized-rejected', 'tools-list-failed', 'older-revision']);
  const withoutTools = await check(refuses({ capabilities: {} }));
  assert.equal(severityOf(withoutTools.report, 'initialized-rejected'), 'error');
});

test('the content type of each tool page is checked once for each value', async () => {
  const plainText = ({ response, message }, result) =>
    sendJson(response, { jsonrpc: '2.0', id: message.id, result }, { headers: { 'content-type': 'text/plain' } });
  const pages = (cursor) => ({ tools: [{ ...GOOD_TOOL, name: `t${cursor ?? 0}` }], ...(cursor === '2' ? {} : { nextCursor: String(Number(cursor ?? 0) + 1) }) });
  for (const firstWrongPage of [0, 1]) {
    const { report } = await check(onMethod('tools/list', (exchange) => {
      const { cursor } = exchange.message.params;
      return Number(cursor ?? 0) >= firstWrongPage ? plainText(exchange, pages(cursor)) : answerWith(pages(cursor))(exchange);
    }, mcpHandler({ eras: ['legacy'] })));
    assert.equal(report.toolCount, 3);
    assert.deepEqual(ids(report), ['content-type-wrong', 'older-revision']);
  }
  const modernFields = { resultType: 'complete', ttlMs: 0, cacheScope: 'public' };
  const probed = await check(onMethod('tools/list', (exchange) =>
    plainText(exchange, { ...modernFields, tools: [GOOD_TOOL] }), mcpHandler({ eras: ['modern'], discover: false })));
  assert.deepEqual(ids(probed.report), ['discover-missing', 'content-type-wrong', 'modern-only']);
});

test('a legacy server can refuse server/discover with any content type', async () => {
  const { report } = await check(onMethod('server/discover', ({ response, message }) =>
    sendJson(response, { jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'x' } }, { status: 404, headers: { 'content-type': 'text/plain' } }),
  mcpHandler({ eras: ['legacy'] })));
  assert.deepEqual(ids(report), ['older-revision']);
});

test('the total number and size of tools are limited', async () => {
  const pages = (index) => ({ tools: [0, 1].map((item) => ({ ...GOOD_TOOL, name: `t${index}_${item}` })), nextCursor: String(index + 1) });
  for (const limits of [{ toolCount: 4 }, { toolBytes: 500 }]) {
    const { report } = await check(mcpHandler({ eras: ['legacy'], pages }), { limits });
    assert.equal(report.toolCount, 4);
    assert.equal(severityOf(report, 'tools-truncated'), 'warning');
  }
});

test('open tools give a working status when another part needs access', async () => {
  const oneGeneration = (exchange) => (isLegacyList(exchange) ? respondWith(401) : mcpHandler())(exchange);
  const first = await check(oneGeneration);
  assert.equal(first.report.status, 'working');
  assert.equal(first.report.toolCount, 1);
  assert.deepEqual(ids(first.report), ['tools-access-partial', 'auth-metadata-missing']);
  const laterPage = (exchange) => (exchange.message?.params?.cursor
    ? respondWith(401) : mcpHandler({ eras: ['legacy'], pages: () => ({ tools: [GOOD_TOOL], nextCursor: '1' }) }))(exchange);
  const second = await check(laterPage);
  assert.equal(second.report.status, 'working');
  assert.match(second.report.findings.find(({ id }) => id === 'tools-access-partial').detail, /pages read: 1/);
  const refusedToken = await check(oneGeneration, { token: 'valid-token' });
  assert.equal(severityOf(refusedToken.report, 'token-rejected'), 'error');
  assert.ok(!JSON.stringify(refusedToken.report).includes('not checked'));
});

test('an answer that starts but does not end in time is too slow and not a page', async () => {
  const stalls = (type) => ({ request, response }) => {
    if (request.method === 'GET') return response.writeHead(200, { 'content-type': 'text/html' }).end('<p>Page</p>');
    response.writeHead(200, { 'content-type': type });
    return response.write('{"jsonrpc":');
  };
  for (const type of ['application/json', 'text/event-stream']) {
    const { report } = await check(stalls(type), { limits: { requestMs: 100 } });
    assert.equal(report.status, 'broken', type);
    assert.deepEqual(ids(report), ['handshake-too-slow'], type);
  }
  const { report } = await check(stalls('text/html'), { limits: { requestMs: 100 } });
  assert.equal(report.status, 'page');
});

test('a finding names the limit that stopped the tool list', async () => {
  const pages = (index) => ({ tools: [{ ...GOOD_TOOL, name: `t${index}` }], nextCursor: String(index + 1) });
  const limitOf = async (options, limits, id) => {
    const { report } = await check(mcpHandler({ eras: ['legacy'], ...options }), { limits });
    return report.findings.find((finding) => finding.id === id).limit;
  };
  assert.equal(await limitOf({ pages }, { toolPages: 2 }, 'tools-truncated'), 'tool-pages');
  assert.equal(await limitOf({ pages }, { toolCount: 2 }, 'tools-truncated'), 'tool-count');
  assert.equal(await limitOf({ pages }, { toolBytes: 300 }, 'tools-truncated'), 'tool-bytes');
  const tools = [{ ...GOOD_TOOL, description: 'x'.repeat(5000) }];
  assert.equal(await limitOf({ tools }, { bodyBytes: 2000 }, 'tools-list-unread'), 'size');
});
