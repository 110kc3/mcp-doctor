import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fromByteText, toByteText, utf8ByteLength } from '../lib/bytes.mjs';

test('byte text is identical to the Node Buffer conversion', () => {
  const samples = ['', 'plain', 'zażółć', '\u0080\u009f', '\ufeffmark', '😀', '\ud800 alone', 'ż'.repeat(20_000)];
  for (const sample of samples) {
    const expected = Buffer.from(sample).toString('latin1');
    assert.equal(toByteText(sample), expected);
    assert.equal(utf8ByteLength(sample), Buffer.byteLength(sample));
    assert.equal(fromByteText(expected), Buffer.from(expected, 'latin1').toString());
  }
  assert.equal(fromByteText('\xff\xc5'), Buffer.from('\xff\xc5', 'latin1').toString());
});

test('the portable core does not use Node modules or globals', async () => {
  const { readFileSync } = await import('node:fs');
  const visited = new Set();
  const visit = (file) => {
    if (visited.has(file)) return;
    visited.add(file);
    const source = readFileSync(new URL(`../lib/${file}`, import.meta.url), 'utf8');
    assert.doesNotMatch(source, /'node:|\bBuffer\b|\bprocess\./, file);
    for (const [, imported] of source.matchAll(/from '\.\/([\w-]+\.mjs)'/g)) visit(imported);
  };
  visit('checks.mjs');
  visit('report.mjs');
  assert.ok(visited.size > 8);
});
