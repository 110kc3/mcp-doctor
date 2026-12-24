const UNSAFE_CHARACTERS = /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g;
const MARKDOWN_CHARACTERS = /[\\`*_{}[\]()#+\-!|~@:]/g;
const MIN_SECRET_LENGTH = 6;

export function cleanText(value, maxLength = 200) {
  const text = String(value ?? '').slice(0, maxLength * 4)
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

export function displayUrl(value) {
  try {
    const url = new URL(value);
    return cleanText(`${url.origin}${url.pathname}${url.search ? '?[hidden]' : ''}`, 300);
  } catch {
    return cleanText(value, 300);
  }
}

export function secretsFor(url, token) {
  const queryValues = [...new URL(url).searchParams.values()];
  return [token, ...queryValues]
    .filter((secret) => secret && secret.length >= MIN_SECRET_LENGTH)
    .sort((a, b) => b.length - a.length);
}

export function redact(value, secrets) {
  if (Array.isArray(value)) return value.map((item) => redact(item, secrets));
  return secrets.reduce((text, secret) => text.replaceAll(secret, '[hidden]'), value);
}
