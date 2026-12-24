export const DEFAULT_LIMITS = Object.freeze({
  requestMs: 10_000,
  totalMs: 45_000,
  bodyBytes: 4_000_000,
  toolPages: 20,
  metadataRedirects: 3,
});

export class BodyLimitError extends Error {}

export function createBudget(limits, now = Date.now) {
  const deadline = now() + limits.totalMs;
  return { signal: () => AbortSignal.timeout(Math.max(1, Math.min(limits.requestMs, deadline - now()))) };
}

export function failureReason(error) {
  if (error instanceof BodyLimitError) return 'response is too large';
  if (error?.name === 'TimeoutError' || error?.name === 'AbortError') return 'timeout';
  return error?.cause?.code ?? error?.code ?? 'network error';
}

export function mediaType(response) {
  return (response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
}

export async function discard(response) {
  await response.body?.cancel().catch(() => {});
}

async function* textChunks(response, maxBytes) {
  if (!response.body) return;
  const decoder = new TextDecoder();
  let received = 0;
  for await (const chunk of response.body) {
    received += chunk.length;
    if (received > maxBytes) throw new BodyLimitError();
    yield decoder.decode(chunk, { stream: true });
  }
  yield decoder.decode();
}

export function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

export async function readText(response, maxBytes) {
  let text = '';
  for await (const chunk of textChunks(response, maxBytes)) text += chunk;
  return text;
}

function eventData(block) {
  return block.split('\n')
    .filter((line) => line.startsWith('data:'))
    .map((line) => line.slice(5).replace(/^ /, ''))
    .join('\n');
}

export async function* serverSentData(response, maxBytes) {
  let pending = '';
  for await (const chunk of textChunks(response, maxBytes)) {
    pending += chunk;
    const endsInsideLineBreak = pending.endsWith('\r');
    const usable = endsInsideLineBreak ? pending.slice(0, -1) : pending;
    const blocks = usable.replace(/\r\n?/g, '\n').split('\n\n');
    pending = blocks.pop() + (endsInsideLineBreak ? '\r' : '');
    for (const block of blocks) {
      const data = eventData(block);
      if (data) yield data;
    }
  }
  const lastData = eventData(pending.replace(/\r\n?/g, '\n'));
  if (lastData) yield lastData;
}
