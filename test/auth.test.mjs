import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { assertSafeMetadataUrl, isPrivateAddress, metadataUrlFromChallenge, wellKnownUrls } from '../lib/auth.mjs';
import { diagnose } from '../lib/diagnose.mjs';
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
