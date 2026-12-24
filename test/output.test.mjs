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
import { cleanText, workflowCommand } from '../lib/text.mjs';
import { closeServers, GOOD_TOOL, mcpHandler, startServer } from './fixture-server.mjs';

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
