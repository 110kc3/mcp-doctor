import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { serverSentData } from '../lib/http.mjs';
import { VERSION } from '../lib/version.mjs';

function streamOf(text, chunkSize) {
  const bytes = new TextEncoder().encode(text);
  let start = 0;
  return new Response(new ReadableStream({
    pull(controller) {
      if (start >= bytes.length) return controller.close();
      controller.enqueue(bytes.slice(start, start + chunkSize));
      start += chunkSize;
    },
  }));
}

async function readAll(text, chunkSize) {
  const events = [];
  for await (const data of serverSentData(streamOf(text, chunkSize), 10_000_000)) events.push(data);
  return events;
}

test('events are the same for each piece size', async () => {
  const text = ['\n\n: ping\n\n', 'data: one\r\ndata: zwölf\r\n\r\n', 'event: other\ndata: no\n\n', 'data:three\r\r', '\ndata: four\n\n\n', 'data: not complete\n'].join('');
  for (let chunkSize = 1; chunkSize <= text.length + 1; chunkSize++) {
    assert.deepEqual(await readAll(text, chunkSize), ['one\nzwölf', 'three', 'four'], `chunk size ${chunkSize}`);
  }
});

test('the time to read an event stream does not grow with the square of its size', async () => {
  const cpuTime = async (length) => {
    const start = process.cpuUsage();
    await readAll(`data: ${'x'.repeat(length)}`, 16);
    const { user, system } = process.cpuUsage(start);
    return user + system;
  };
  await cpuTime(100_000);
  const small = await cpuTime(200_000);
  const large = await cpuTime(1_600_000);
  assert.ok(large < small * 30, `${small} and ${large} microseconds`);
});

test('the version is the package version', async () => {
  const { version } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(VERSION, version);
});
