import { lookup } from 'node:dns/promises';
import { checkServer } from './checks.mjs';
import { assertSafeMetadataUrl } from './network.mjs';

export function diagnose({ resolve = lookup, ...options }) {
  return checkServer({
    ...options, assertSafeUrl: (address, targetOrigin) => assertSafeMetadataUrl(address, targetOrigin, resolve),
  });
}
