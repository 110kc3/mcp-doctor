import { diagnose } from './diagnose.mjs';
import { createFinding, reachesThreshold } from './findings.mjs';
import { createCleaner, displayUrl, secretsFor } from './text.mjs';

export const CHECK_FAILED_EXIT_CODE = 3;

export function errorKind(error) {
  return error instanceof Error ? error.constructor.name : 'unknown error';
}

function createFailureReport({ url, token }, error) {
  return {
    url: displayUrl(url, { clean: createCleaner(secretsFor(url, token)) }), protocolVersions: [], status: 'check-failed',
    findings: [createFinding('check-failed', errorKind(error))],
  };
}

export async function runCheck(options, render, check = diagnose) {
  try {
    const report = await check(options);
    return { report, output: render(report), exitCode: reachesThreshold(report.findings, options.failOn) ? 1 : 0 };
  } catch (error) {
    const report = createFailureReport(options, error);
    return { report, output: render(report), exitCode: CHECK_FAILED_EXIT_CODE };
  }
}

export async function exitSafely(run) {
  try {
    return await run();
  } catch (error) {
    console.error(`MCP Doctor had an internal error: ${errorKind(error)}`);
    return CHECK_FAILED_EXIT_CODE;
  }
}

const flush = (stream) => new Promise((resolve) => stream.write('', resolve));

export async function runAndExit(run) {
  const exitCode = await exitSafely(run);
  await Promise.all([process.stdout, process.stderr].map(flush));
  process.exit(exitCode);
}
