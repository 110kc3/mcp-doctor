const UNSAFE_CHARACTERS = /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g;
const MARKDOWN_CHARACTERS = /[\\`*_{}[\]()#+\-!|~@:]/g;
const PERCENT_SIGN = 0x25;
const MIN_SECRET_LENGTH = 6;
const NON_TEXT_LABEL = '(not text)';

export function toText(value) {
  if (value === undefined || value === null) return '';
  return typeof value === 'object' ? NON_TEXT_LABEL : String(value);
}

export function cleanText(value, maxLength = 200) {
  const text = toText(value).slice(0, maxLength * 4)
    .replace(UNSAFE_CHARACTERS, ' ')
    .replaceAll('##[', '# #[')
    .replace(/ {2,}/g, ' ')
    .trim();
  return text.length > maxLength ? `${text.slice(0, maxLength - 1)}…` : text;
}

export function escapeMarkdown(value) {
  return cleanText(value, 1000)
    .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replace(MARKDOWN_CHARACTERS, (character) => `&#${character.charCodeAt(0)};`);
}

export function workflowCommand(level, message) {
  const escaped = String(message).replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A');
  return `::${level}::${escaped}`;
}

export function createCleaner(secrets = []) {
  return (value, maxLength) => cleanText(redact(toText(value), secrets), maxLength);
}

function withoutPrivateParts(text) {
  const [visible] = text.split(/[?#]/);
  const hidden = text.includes('?') ? '?[hidden]' : '';
  return `${visible.replace(/\/\/[^/]*@/, '//')}${hidden}`;
}

export function displayUrl(value, { base, clean = cleanText } = {}) {
  const text = toText(value);
  if (!URL.canParse(text, base)) return clean(withoutPrivateParts(text), 300);
  const { protocol, host, pathname, search } = new URL(text, base);
  return clean(`${protocol}${host ? `//${host}` : ''}${pathname}${search ? '?[hidden]' : ''}`, 300);
}

export function secretsFor(url, token) {
  const queryValues = [...new URL(url).searchParams.values()];
  return [token, ...queryValues]
    .filter((secret) => secret && secret.length >= MIN_SECRET_LENGTH)
    .sort((a, b) => b.length - a.length);
}

function percentDecoded(source) {
  const bytes = Buffer.alloc(source.length);
  const offsets = new Uint32Array(source.length + 1);
  let length = 0;
  for (let offset = 0; offset < source.length; length++) {
    const digits = source[offset] === PERCENT_SIGN ? source.toString('latin1', offset + 1, offset + 3) : '';
    const isEncoded = /^[0-9a-f]{2}$/i.test(digits);
    bytes[length] = isEncoded ? Number.parseInt(digits, 16) : source[offset];
    offsets[length] = offset;
    offset += isEncoded ? 3 : 1;
  }
  offsets[length] = source.length;
  return { bytes: bytes.subarray(0, length), offsets };
}

function redactPercentEncoded(text, secret) {
  if (!text.includes('%')) return text;
  const source = Buffer.from(text);
  const wanted = Buffer.from(secret);
  const { bytes, offsets } = percentDecoded(source);
  const parts = [];
  let copiedTo = 0;
  for (let found = bytes.indexOf(wanted); found !== -1; found = bytes.indexOf(wanted, found + wanted.length)) {
    parts.push(source.toString('utf8', copiedTo, offsets[found]), '[hidden]');
    copiedTo = offsets[found + wanted.length];
  }
  return parts.join('') + source.toString('utf8', copiedTo);
}

const writtenForms = (secret) => [...new Set([secret, secret.replaceAll(' ', '+')])];

export function redact(value, secrets) {
  if (Array.isArray(value)) return value.map((item) => redact(item, secrets));
  return secrets.flatMap(writtenForms)
    .reduce((text, form) => redactPercentEncoded(text.replaceAll(form, '[hidden]'), form), value);
}
