import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test } from 'node:test';
import { diagnose } from '../lib/diagnose.mjs';
import { createFinding, FINDING_IDS, SEVERITIES } from '../lib/findings.mjs';
import { parseArguments, UsageError } from '../lib/options.mjs';
import { renderMarkdown, renderText } from '../lib/report.mjs';
import { runCheck } from '../lib/run.mjs';
import { cleanText, displayUrl, redact, workflowCommand } from '../lib/text.mjs';
import { closeServers, GOOD_TOOL, mcpHandler, sendJson, startServer } from './fixture-server.mjs';

afterEach(closeServers);

const ROOT = join(import.meta.dirname, '..');
const HOSTILE = '\u001b[31m\n::error::x ##[error]y <img src=x> | [a](http://b) \u202e';

function run(script, args = [], env = {}) {
  return new Promise((resolve) => {
    execFile(process.execPath, [join(ROOT, script), ...args], { env: { PATH: process.env.PATH, ...env } },
      (error, stdout, stderr) => resolve({ code: error?.code ?? 0, stdout, stderr }));
  });
}

test('exit codes follow the findings and the threshold', async () => {
  const clean = await startServer(mcpHandler());
  const warning = await startServer(mcpHandler({ tools: [] }));
  const faulty = await startServer(mcpHandler({ tools: [{ ...GOOD_TOOL, inputSchema: null }] }));
  const results = await Promise.all([
    run('cli.mjs', [clean.url, '--json', '--fail-on', 'warning']), run('cli.mjs', [warning.url]),
    run('cli.mjs', [warning.url, '--fail-on', 'warning']), run('cli.mjs', [faulty.url]), run('cli.mjs', []),
  ]);
  assert.deepEqual(results.map(({ code }) => code), [0, 0, 1, 1, 2]);
  assert.equal(JSON.parse(results[0].stdout).status, 'working');
  assert.match(results[4].stderr, /Usage/);
});

test('arguments and the token are validated', () => {
  const parse = (args, env = {}) => parseArguments(args, env);
  for (const args of [['ftp://a.example'], ['nope'], ['https://u:p@a.example'], ['https://a.example', '--x'], ['https://a.example', '--fail-on'], ['https://a.example', 'https://b.example']]) {
    assert.throws(() => parse(args), UsageError);
  }
  assert.throws(() => parse(['http://a.example/mcp'], { MCP_DOCTOR_TOKEN: 'abc' }), /HTTPS/);
  assert.throws(() => parse(['https://a.example/mcp'], { MCP_DOCTOR_TOKEN: 'a b' }), UsageError);
  assert.equal(parse(['http://127.0.0.1:1/mcp#x'], { MCP_DOCTOR_TOKEN: 'abc' }).url, 'http://127.0.0.1:1/mcp');
});

test('server text cannot control the terminal, Markdown or workflow commands', async () => {
  const server = await startServer(mcpHandler({ serverInfo: { name: HOSTILE, version: '1' }, tools: [{ name: HOSTILE, inputSchema: null }] }));
  const report = await diagnose({ url: server.url });
  const text = renderText(report);
  assert.doesNotMatch(text, /[\u001b\u202e]|##\[|^::/m);
  assert.doesNotMatch(renderMarkdown(report), /<img|\[a\]\(/);
  assert.equal(workflowCommand('error', 'a\n::b%'), '::error::a%0A::b%25');
  assert.equal(cleanText('x'.repeat(500)).length, 200);
});

test('secrets in the URL query are hidden', async () => {
  const server = await startServer(mcpHandler({ serverInfo: { name: 'key-123456', version: '1' } }));
  const report = await diagnose({ url: `${server.url}?key=key-123456&mode=working` });
  assert.ok(!JSON.stringify(report).includes('key-123456'));
  assert.equal(report.status, 'working');
});

test('each finding has a severity, message and remedy', () => {
  for (const id of FINDING_IDS) {
    const finding = createFinding(id);
    assert.ok(SEVERITIES.includes(finding.severity) && finding.message && finding.remedy, id);
  }
});

test('the action writes outputs and a summary, and returns the exit code', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'mcp-doctor-'));
  try {
    const server = await startServer(mcpHandler({ tools: [] }));
    const env = { INPUT_URL: server.url, INPUT_FAIL_ON: 'warning', GITHUB_OUTPUT: join(directory, 'output'), GITHUB_STEP_SUMMARY: join(directory, 'summary') };
    const result = await run('action.mjs', [], env);
    assert.equal(result.code, 1);
    assert.match(result.stdout, /^::warning::tools-empty/m);
    assert.equal(readFileSync(env.GITHUB_OUTPUT, 'utf8'), 'status=working\nerrors=0\nwarnings=1\n');
    assert.match(readFileSync(env.GITHUB_STEP_SUMMARY, 'utf8'), /MCP Doctor/);
    const invalid = await run('action.mjs', [], { INPUT_URL: 'nope', INPUT_FAIL_ON: 'error' });
    assert.equal(invalid.code, 2);
  } finally {
    rmSync(directory, { recursive: true });
  }
});

const LONG_TOKEN = `eyJhbGciOiJSUzI1NiJ9.${'A1b2C3d4'.repeat(40)}`;

const refuseWith = (describe) => ({ request, response, message }) =>
  sendJson(response, { jsonrpc: '2.0', id: message?.id, error: { code: -32000, message: describe(request) } }, { status: 400 });

test('a long token is hidden before the text is shortened', async () => {
  const visibleStart = LONG_TOKEN.slice(0, 12);
  const refused = await startServer(refuseWith(({ headers }) => `Unknown token ${headers.authorization}`));
  const named = await startServer(mcpHandler({
    tools: [{ ...GOOD_TOOL, name: `${'x'.repeat(20)} ${LONG_TOKEN}` }],
    serverInfo: { name: `${'y'.repeat(100)}${LONG_TOKEN}`, version: '1' }, version: LONG_TOKEN,
  }));
  for (const { url } of [refused, named]) {
    const text = JSON.stringify(await diagnose({ url, token: LONG_TOKEN }));
    assert.ok(!text.includes(visibleStart));
    assert.match(text, /\[hidden\]/);
  }
});

test('encoded secrets and redirect queries are hidden', async () => {
  const echo = await startServer(refuseWith(({ url }) => `No route ${url.replaceAll('%2F', '%2f')}`));
  const report = await diagnose({ url: `${echo.url}?key=abc%2Fdef%2Bghi%3D%3D` });
  assert.match(report.findings[0].detail, /No route \/mcp\?key=\[hidden\]$/);
  const redirecting = await startServer(({ response }) => response.writeHead(302, { location: '/login?session=server-value' }).end());
  assert.equal((await diagnose({ url: redirecting.url })).findings[0].detail, `HTTP 302 to ${redirecting.origin}/login?[hidden]`);
  assert.equal(redact('é a%20b+c%2Fd%2fe %zz ab+cdef', ['a b+c/d/e', 'ab cdef']), 'é [hidden] %zz [hidden]');
  const longSecret = 'aB3.-_~+/='.repeat(3000);
  assert.equal(redact(encodeURIComponent(longSecret), [longSecret]), '[hidden]');
  assert.equal(displayUrl('https://user:pass@[bad?key=value'), 'https://[bad?[hidden]');
});

test('values that cannot become text do not stop the CLI', async () => {
  const unreadable = { toString: null, valueOf: null };
  const refused = await startServer(({ response, message }) =>
    sendJson(response, { jsonrpc: '2.0', id: message?.id, error: { code: unreadable, message: unreadable } }));
  const named = await startServer(mcpHandler({ serverInfo: { name: 'x', version: unreadable } }));
  const results = await Promise.all([refused, named].map(({ url }) => run('cli.mjs', [url, '--json'])));
  assert.deepEqual(results.map(({ code }) => code), [1, 0]);
  assert.deepEqual(results.map(({ stdout }) => JSON.parse(stdout).status), ['broken', 'working']);
});

test('an internal failure has its own report and exit code, without secrets', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'mcp-doctor-'));
  const breakClock = `--import=data:text/javascript,${encodeURIComponent('Date.now = () => { throw new RangeError(process.env.MCP_DOCTOR_TOKEN); };')}`;
  const env = { NODE_OPTIONS: breakClock, MCP_DOCTOR_TOKEN: LONG_TOKEN };
  try {
    const cli = await run('cli.mjs', ['http://127.0.0.1:1/mcp?key=private-value', '--json'], env);
    assert.equal(cli.code, 3);
    const report = JSON.parse(cli.stdout);
    assert.equal(report.status, 'check-failed');
    assert.equal(report.counts.error, 1);
    assert.equal(report.findings[0].detail, 'RangeError');
    const outputPath = join(directory, 'output');
    const action = await run('action.mjs', [], { ...env, INPUT_URL: 'http://127.0.0.1:1/mcp', INPUT_FAIL_ON: 'error', GITHUB_OUTPUT: outputPath });
    assert.equal(action.code, 3);
    assert.equal(readFileSync(outputPath, 'utf8'), 'status=check-failed\nerrors=1\nwarnings=0\n');
    const unwritable = await run('action.mjs', [], { ...env, INPUT_URL: 'http://127.0.0.1:1/mcp', INPUT_FAIL_ON: 'error', GITHUB_OUTPUT: directory });
    assert.equal(unwritable.code, 3);
    for (const { stdout, stderr } of [cli, action, unwritable]) assert.doesNotMatch(stdout + stderr, /eyJh|private-value/);
  } finally {
    rmSync(directory, { recursive: true });
  }
});

test('a failure while the report is made also gives a report', async () => {
  let calls = 0;
  const failOnce = (report) => {
    if (calls++ === 0) throw new Error('first');
    return report.status;
  };
  const check = async () => ({ url: 'x', protocolVersions: [], status: 'working', findings: [] });
  const { output, exitCode } = await runCheck({ url: 'https://a.example/', failOn: 'error' }, failOnce, check);
  assert.deepEqual([output, exitCode], ['check-failed', 3]);
});

const refusalFor = async (search, describe, token) => {
  const server = await startServer(refuseWith(describe));
  return JSON.stringify(await diagnose({ url: `${server.url}${search}`, token }));
};
const queryOf = ({ url }) => new URL(url, 'http://a.example').searchParams;

test('a secret in the URL path is hidden, also after an internal failure', async () => {
  const report = await refusalFor('/token-1234/value-5678?key=value-5678', () => 'x', 'token-1234');
  assert.match(report, /\/mcp\/\[hidden\]\/\[hidden\]\?\[hidden\]"/);
  const failing = async () => { throw new Error('x'); };
  const options = { url: 'https://a.example/token-1234', token: 'token-1234', failOn: 'error' };
  assert.equal((await runCheck(options, ({ url }) => url, failing)).output, 'https://a.example/[hidden]');
});

test('a query key without a value is hidden', async () => {
  for (const search of ['?sk-live-abc123', '?mode=a&sk-live-abc123', '?sk-live-abc123==']) {
    assert.doesNotMatch(await refusalFor(search, ({ url }) => `No route ${url}`), /sk-live/, search);
  }
});

test('escaped forms of a secret are hidden', async () => {
  const encodeTimes = (text, times) => times === 0 ? text : encodeURIComponent(encodeTimes(text, times - 1));
  for (const times of [0, 1, 2]) {
    assert.doesNotMatch(await refusalFor('?key=abc%2Fdef%2Bghi', ({ url }) => encodeTimes(url, times)), /def/, times);
  }
  assert.doesNotMatch(await refusalFor('?key=%ff%fesecretvalue', ({ url }) => url), /secretvalue/);
  const special = `?key=${encodeURIComponent('ab"c/d&e<f\'g')}`;
  const forms = [
    (text) => JSON.stringify(text), (text) => JSON.stringify(text).replaceAll('/', '\\/'),
    (text) => text.replaceAll('&', '\\u0026').replaceAll('<', '\\u003C'),
    (text) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;'),
    (text) => text.replaceAll("'", '&#x27;'), (text) => text.toUpperCase(),
  ];
  for (const form of forms) assert.match(await refusalFor(special, (request) => `<${form(queryOf(request).get('key'))}>`), /<(?:\\")?\[hidden\](?:\\")?>/);
  const typed = await startServer(mcpHandler({ contentType: 'x/tok-abcdef' }));
  assert.ok(!JSON.stringify(await diagnose({ url: typed.url, token: 'ToK-ABCDEF' })).includes('tok-abcdef'));
});

test('each secret is replaced once and MCP revisions stay visible', async () => {
  assert.equal(redact('mode=hidden key=alpha-secret', ['alpha-secret', 'hidden']), 'mode=[hidden] key=[hidden]');
  assert.equal(redact(redact('alpha-secret', ['alpha-secret', 'hidden']), ['alpha-secret', 'hidden']), '[hidden]');
  assert.equal(redact('AAAABBBBCCCC é', ['AAAABBBB', 'BBBBCCCC']), '[hidden] é');
  const server = await startServer(mcpHandler());
  const report = await diagnose({ url: `${server.url}?version=2025-11-25` });
  assert.deepEqual(report.protocolVersions, ['2026-07-28', '2025-11-25']);
});

test('no part of a secret shows at the end of a very long text', async () => {
  const report = await refusalFor('', () => `${LONG_TOKEN} `.repeat(200), LONG_TOKEN);
  assert.doesNotMatch(report, /eyJh|A1b2/);
});

test('an open handle does not delay the exit, and the output is complete', async () => {
  const program = `import { runAndExit } from ${JSON.stringify(join(ROOT, 'lib/run.mjs'))};
    setTimeout(() => {}, 20000);
    await runAndExit(async () => { console.log('x'.repeat(500000)); return 1; });`;
  const start = Date.now();
  const { code, stdout } = await new Promise((resolve) => {
    execFile(process.execPath, ['--input-type=module', '-e', program], (error, text) => resolve({ code: error?.code ?? 0, stdout: text }));
  });
  assert.deepEqual([code, stdout.length], [1, 500_001]);
  assert.ok(Date.now() - start < 10_000);
});

test('a secret that contains escape-like text is hidden in every written form', () => {
  const secret = 'k\\/9%9c"<&x\\\\Z';
  const htmlForm = secret.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;');
  for (const form of [secret, encodeURIComponent(secret), JSON.stringify(secret).slice(1, -1), htmlForm]) {
    assert.equal(redact(`before ${form} after`, [secret]), 'before [hidden] after');
  }
});
