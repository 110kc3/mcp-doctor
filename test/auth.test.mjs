import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { challengeParameter, metadataUrlFromChallenge, resourceCoversTarget, wellKnownUrls } from '../lib/auth.mjs';
import { diagnose } from '../lib/diagnose.mjs';
import { assertSafeMetadataUrl, isPrivateAddress } from '../lib/network.mjs';
import { closeServers, mcpHandler, sendJson, startServer } from './fixture-server.mjs';

afterEach(closeServers);

const TOKEN = 'secret-token-value';
const ids = (report) => report.findings.map(({ id }) => id);

function protectedHandler({ challenge, documents = {} }) {
  return ({ request, response, origin }) => {
    const document = documents[request.url];
    if (document) return document({ response, origin });
    if (request.url !== '/mcp') return response.writeHead(404).end();
    const header = challenge?.(origin);
    return response.writeHead(401, header ? { 'www-authenticate': header } : {}).end();
  };
}

async function check(options) {
  const server = await startServer(protectedHandler(options));
  return { report: await diagnose({ url: server.url }), calls: server.calls };
}

const validDocument = ({ response, origin }) =>
  sendJson(response, { resource: `${origin}/mcp`, authorization_servers: ['https://login.example.com'] });

test('metadata named in the challenge is used', async () => {
  const { report, calls } = await check({
    challenge: (origin) => `Bearer error="invalid_token", resource_metadata="${origin}/meta"`,
    documents: { '/meta': validDocument },
  });
  assert.equal(report.status, 'protected');
  assert.deepEqual(ids(report), ['login-required']);
  assert.ok(!calls.some(({ path }) => path.startsWith('/.well-known')));
});

test('well-known metadata is tried at the endpoint path and then at the root', async () => {
  const { report, calls } = await check({ documents: { '/.well-known/oauth-protected-resource': validDocument } });
  assert.deepEqual(ids(report), ['login-required']);
  const paths = calls.map(({ path }) => path).filter((path) => path.startsWith('/.well-known'));
  assert.deepEqual(paths, ['/.well-known/oauth-protected-resource/mcp', '/.well-known/oauth-protected-resource']);
});

test('missing metadata is a warning and broken advertised metadata is an error', async () => {
  assert.deepEqual(ids((await check({})).report), ['login-required', 'auth-metadata-missing']);
  const broken = await check({ challenge: (origin) => `Bearer resource_metadata="${origin}/gone"` });
  assert.deepEqual(ids(broken.report), ['login-required', 'auth-metadata-broken']);
  assert.match(broken.report.findings[1].detail, /HTTP 404/);
});

test('metadata content is checked', async () => {
  const { report } = await check({
    documents: { '/.well-known/oauth-protected-resource/mcp': ({ response }) => sendJson(response, { resource: 'https://other.example/' }) },
  });
  assert.deepEqual(ids(report), ['login-required', 'auth-servers-missing', 'auth-resource-mismatch']);
});

test('metadata redirects are bounded', async () => {
  const { report, calls } = await check({
    challenge: (origin) => `Bearer resource_metadata="${origin}/loop"`,
    documents: { '/loop': ({ response }) => response.writeHead(302, { location: '/loop' }).end() },
  });
  assert.match(report.findings[1].detail, /too many redirects/);
  assert.equal(calls.filter(({ path }) => path === '/loop').length, 4);
});

test('metadata cannot point to a private network or to plain HTTP', async () => {
  const target = 'https://mcp.example.com';
  const resolveTo = (address) => async () => [{ address }];
  await assert.rejects(assertSafeMetadataUrl('http://169.254.169.254/latest', target), /not HTTPS/);
  await assert.rejects(assertSafeMetadataUrl('https://10.0.0.1/', target), /private network/);
  await assert.rejects(assertSafeMetadataUrl('https://[::1]/', target), /private network/);
  await assert.rejects(assertSafeMetadataUrl('https://inside.example/', target, resolveTo('192.168.1.5')), /private network/);
  await assert.rejects(assertSafeMetadataUrl('https://user:pass@example.com/', target), /credentials/);
  assert.equal((await assertSafeMetadataUrl('https://ok.example/', target, resolveTo('93.184.216.34'))).hostname, 'ok.example');
  assert.equal(isPrivateAddress('::ffff:127.0.0.1'), true);
});

test('challenge and well-known URLs are parsed', () => {
  assert.equal(metadataUrlFromChallenge('Bearer resource_metadata=https://a.example/x, scope="y"'), 'https://a.example/x');
  assert.equal(metadataUrlFromChallenge('Bearer realm="x"'), undefined);
  assert.deepEqual(wellKnownUrls('https://a.example/'), ['https://a.example/.well-known/oauth-protected-resource']);
});

test('the token goes only to the MCP URL and never into the report', async () => {
  const server = await startServer(mcpHandler({ serverInfo: { name: `echo ${TOKEN}`, version: '1' }, tools: [{ name: `bad ${TOKEN}`, description: 'x', inputSchema: {} }] }));
  const report = await diagnose({ url: server.url, token: TOKEN });
  assert.ok(server.calls.every(({ headers }) => headers.authorization === `Bearer ${TOKEN}`));
  assert.ok(!JSON.stringify(report).includes(TOKEN));
  assert.match(report.server, /\[hidden\]/);
});

test('the token is not sent to a redirect target', async () => {
  const other = await startServer(mcpHandler());
  const server = await startServer(({ response }) => response.writeHead(307, { location: other.url }).end());
  const report = await diagnose({ url: server.url, token: TOKEN });
  assert.equal(report.status, 'redirect');
  assert.equal(other.calls.length, 0);
});

test('a rejected token stops before metadata discovery', async () => {
  const server = await startServer(protectedHandler({}));
  const report = await diagnose({ url: server.url, token: TOKEN });
  assert.deepEqual(ids(report), ['token-rejected']);
  assert.ok(server.calls.every(({ path }) => path === '/mcp'));
});

test('a resource on the same origin that covers the MCP path is accepted', async () => {
  const target = 'https://a.example/api/mcp?tenant=abc';
  for (const resource of ['https://a.example', 'https://a.example/', 'https://A.example/api', 'https://a.example/api/mcp', 'https://a.example/api/mcp/']) {
    assert.ok(resourceCoversTarget(resource, target), resource);
  }
  for (const resource of ['https://b.example/api/mcp', 'http://a.example/api/mcp', 'https://a.example/ap', 'https://a.example/other', 'https://a.example/api/mcp/x', 'none', undefined, {}]) {
    assert.ok(!resourceCoversTarget(resource, target), String(resource));
  }
  const { report } = await check({
    documents: { '/.well-known/oauth-protected-resource': ({ response, origin }) => sendJson(response, { resource: origin, authorization_servers: ['https://login.example.com'] }) },
  });
  assert.deepEqual(ids(report), ['login-required']);
});

test('HTTP 403 with a token is a rejected token only with evidence', async () => {
  const expected = [
    [undefined, 'token-access-refused', 'warning'],
    ['Bearer error="insufficient_scope", scope="files:read"', 'token-scope-insufficient', 'error'],
    ['Bearer error="invalid_token"', 'token-rejected', 'error'],
  ];
  for (const [challenge, id, severity] of expected) {
    const open = mcpHandler({ eras: ['legacy'] });
    const server = await startServer((exchange) => exchange.message?.method === 'tools/list'
      ? exchange.response.writeHead(403, challenge ? { 'www-authenticate': challenge } : {}).end() : open(exchange));
    const report = await diagnose({ url: server.url, token: TOKEN });
    assert.deepEqual(report.findings.filter(({ severity: level }) => level !== 'info').map((finding) => [finding.id, finding.severity]), [[id, severity]]);
  }
});

test('special IPv6 ranges are private and public addresses are not', () => {
  for (const address of ['::', '::1', '::127.0.0.1', '::ffff:0:7f00:1', '64:ff9b:1::a00:1', '2002:7f00:1::', '2001::1', '100::1', 'fec0::1', 'fd00::1', 'fe80::1']) {
    assert.equal(isPrivateAddress(address), true, address);
  }
  for (const address of ['8.8.8.8', '::ffff:8.8.8.8', '2606:4700:4700::1111', '2001:4860:4860::8888']) {
    assert.equal(isPrivateAddress(address), false, address);
  }
});

const pause = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

test('the total time limit during metadata checks is not a server fault', async () => {
  const slowly = (handler) => async (exchange) => {
    await pause(200);
    return handler(exchange);
  };
  const redirecting = protectedHandler({
    challenge: (origin) => `Bearer resource_metadata="${origin}/a"`,
    documents: { '/a': ({ response }) => response.writeHead(302, { location: '/b' }).end(), '/b': validDocument },
  });
  const wellKnown = protectedHandler({ documents: { '/.well-known/oauth-protected-resource/mcp': validDocument } });
  for (const [handler, totalMs] of [[redirecting, 700], [wellKnown, 500]]) {
    const server = await startServer(slowly(handler));
    assert.deepEqual(ids(await diagnose({ url: server.url, limits: { totalMs } })), ['login-required', 'check-incomplete']);
  }
});

test('a slow metadata answer inside the total time is still a server fault', async () => {
  const server = await startServer(protectedHandler({
    challenge: (origin) => `Bearer resource_metadata="${origin}/slow"`, documents: { '/slow': () => {} },
  }));
  const report = await diagnose({ url: server.url, limits: { requestMs: 300 } });
  assert.deepEqual(ids(report), ['login-required', 'auth-metadata-broken']);
});

test('the time for a name lookup is limited', async () => {
  const server = await startServer(protectedHandler({ challenge: () => 'Bearer resource_metadata="https://meta.example/x"' }));
  const resolve = async () => {
    await pause(1500);
    return [{ address: '127.0.0.1' }];
  };
  for (const limits of [{ totalMs: 400 }, { requestMs: 400 }]) {
    const start = Date.now();
    assert.deepEqual(ids(await diagnose({ url: server.url, limits, resolve })), ['login-required', 'check-incomplete']);
    assert.ok(Date.now() - start < 1300);
  }
});

test('challenge parameters inside quoted text are ignored', () => {
  const challenge = 'Bearer error_description="see error=invalid_token, or \\"error=x\\"", Error="insufficient_scope"';
  assert.equal(challengeParameter(challenge, 'error'), 'insufficient_scope');
  assert.equal(challengeParameter('Bearer realm="a\\"b"', 'realm'), 'a"b');
  assert.equal(challengeParameter(null, 'error'), undefined);
});
