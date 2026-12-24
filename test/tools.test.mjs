import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { diagnose } from '../lib/diagnose.mjs';
import { closeServers, GOOD_TOOL, mcpHandler, startServer } from './fixture-server.mjs';

afterEach(closeServers);

async function findingsFor(tools) {
  const server = await startServer(mcpHandler({ tools }));
  return new Map((await diagnose({ url: server.url })).findings.map((finding) => [finding.id, finding]));
}

const withParameters = (name, properties) => ({ ...GOOD_TOOL, name, inputSchema: { type: 'object', properties } });
const described = { type: 'string', description: 'A value.' };
const undescribed = { type: 'string' };

test('invalid tools are grouped by fault', async () => {
  const findings = await findingsFor([GOOD_TOOL, GOOD_TOOL, { name: 'bad name', inputSchema: null }, { description: 'x', inputSchema: { type: 'object' } }]);
  for (const id of ['tool-name-missing', 'tool-name-duplicate', 'tool-name-format', 'tool-description-missing', 'tool-schema-invalid']) {
    assert.ok(findings.has(id), id);
  }
});

test('the size is always reported with a rough token estimate', async () => {
  const size = (await findingsFor([GOOD_TOOL])).get('tools-size');
  const bytes = Buffer.byteLength(JSON.stringify(GOOD_TOOL));
  assert.equal(size.severity, 'info');
  assert.ok(size.detail.startsWith(`${bytes} bytes, rough estimate ${Math.round(bytes / 4)} tokens`));
});

test('a 700 KB list is read, warned about and names the largest tools', async () => {
  const sized = (name, length) => ({ ...GOOD_TOOL, name, description: 'x'.repeat(length) });
  const findings = await findingsFor([sized('small', 10), sized('huge', 600_000), sized('large', 100_000)]);
  const size = findings.get('tools-size-large');
  assert.equal(size.severity, 'warning');
  assert.match(size.detail, /Largest: huge 600\.\d KB, large 100\.\d KB, small/);
  assert.ok(!findings.has('tools-size'));
});

test('undescribed parameters are a note for few and a warning for most', async () => {
  const few = await findingsFor([withParameters('a', { one: described, two: described, three: undescribed })]);
  assert.match(few.get('parameters-undescribed-some').detail, /^1 of 3 parameters\. Examples: a\.three/);
  const most = await findingsFor([withParameters('a', { one: described, two: undescribed, three: undescribed })]);
  assert.equal(most.get('parameters-undescribed-most').severity, 'warning');
  const half = await findingsFor([withParameters('a', { one: described, two: undescribed })]);
  assert.ok(half.has('parameters-undescribed-some'));
  const reference = await findingsFor([withParameters('a', { one: { $ref: '#/$defs/x' } })]);
  assert.ok(!reference.has('parameters-undescribed-most'));
});

test('names that are valid in MCP but not portable are a warning', async () => {
  for (const name of ['files.read', 'x'.repeat(65)]) {
    const findings = await findingsFor([{ ...GOOD_TOOL, name }]);
    assert.equal(findings.get('tool-name-portability').severity, 'warning');
    assert.ok(!findings.has('tool-name-format'));
  }
  assert.ok(!(await findingsFor([{ ...GOOD_TOOL, name: 'x'.repeat(64) }])).has('tool-name-portability'));
});

test('missing annotations are a note', async () => {
  const { annotations, ...withoutAnnotations } = GOOD_TOOL;
  assert.ok(annotations);
  assert.equal((await findingsFor([withoutAnnotations])).get('tool-annotations-missing').severity, 'info');
});

test('unusual tool values do not stop the check', async () => {
  const findings = await findingsFor([null, 'text', { name: 7, inputSchema: { type: 'object', properties: 'none' } }, withParameters('a', { one: true, two: null })]);
  assert.ok(findings.has('tool-name-missing'));
});
