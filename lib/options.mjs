export class UsageError extends Error {}

const LOOPBACK_HOSTS = ['localhost', '127.0.0.1', '[::1]'];
export const USAGE = 'Usage: node cli.mjs <url> [--json] [--fail-on error|warning]';

export function parseTarget(value, token) {
  if (!URL.canParse(value)) throw new UsageError('The URL is not valid.');
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol)) throw new UsageError('The URL must use http or https.');
  if (url.username || url.password) throw new UsageError('The URL must not contain credentials. Use MCP_DOCTOR_TOKEN.');
  if (token && url.protocol !== 'https:' && !LOOPBACK_HOSTS.includes(url.hostname)) {
    throw new UsageError('A token can be sent only over HTTPS or to this machine.');
  }
  url.hash = '';
  return url.href;
}

export function parseToken(value) {
  const token = value?.trim();
  if (!token) return undefined;
  if (!/^[\x21-\x7e]+$/.test(token)) throw new UsageError('MCP_DOCTOR_TOKEN contains characters that are not permitted.');
  return token;
}

export function parseFailOn(value) {
  if (!['error', 'warning'].includes(value)) throw new UsageError('--fail-on must be error or warning.');
  return value;
}

export function parseArguments(args, env) {
  const positional = [];
  let json = false;
  let failOn = 'error';
  for (let index = 0; index < args.length; index++) {
    const argument = args[index];
    if (argument === '--json') json = true;
    else if (argument === '--fail-on') failOn = parseFailOn(args[++index]);
    else if (argument.startsWith('-')) throw new UsageError('Unknown option.');
    else positional.push(argument);
  }
  if (positional.length !== 1) throw new UsageError('Give one URL.');
  const token = parseToken(env.MCP_DOCTOR_TOKEN);
  return { url: parseTarget(positional[0], token), token, json, failOn };
}
