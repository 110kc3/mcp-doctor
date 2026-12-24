import { diagnose } from './diagnose.mjs';
import { createFinding, reachesThreshold } from './findings.mjs';
import { displayUrl } from './text.mjs';

export const CHECK_FAILED_EXIT_CODE = 3;

export function errorKind(error) {
  return error instanceof Error ? error.constructor.name : 'unknown error';
}

function createFailureReport(url, error) {
  return {
    url: displayUrl(url), protocolVersions: [], status: 'check-failed',
    findings: [createFinding('check-failed', errorKind(error))],
  };
}

export async function runCheck(options, render, check = diagnose) {
  try {
    const report = await check(options);
    return { report, output: render(report), exitCode: reachesThreshold(report.findings, options.failOn) ? 1 : 0 };
  } catch (error) {
    const report = createFailureReport(options.url, error);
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
