import { appendFileSync } from 'node:fs';
import { countBySeverity } from './lib/findings.mjs';
import { parseFailOn, parseTarget, parseToken, UsageError } from './lib/options.mjs';
import { renderMarkdown, renderText } from './lib/report.mjs';
import { exitSafely, runCheck } from './lib/run.mjs';
import { workflowCommand } from './lib/text.mjs';

const ANNOTATION_LEVELS = { error: 'error', warning: 'warning', info: 'notice' };

function appendIfConfigured(path, text) {
  if (path) appendFileSync(path, text);
}

const renderOutputs = (report) => ({ summary: renderMarkdown(report), text: renderText(report) });

function publish(report, { summary, text }, env) {
  const counts = countBySeverity(report.findings);
  appendIfConfigured(env.GITHUB_OUTPUT, `status=${report.status}\nerrors=${counts.error}\nwarnings=${counts.warning}\n`);
  appendIfConfigured(env.GITHUB_STEP_SUMMARY, summary);
  console.log(text);
  for (const { severity, id, message, detail } of report.findings) {
    console.log(workflowCommand(ANNOTATION_LEVELS[severity], `${id}: ${message}${detail ? ` ${detail}` : ''}`));
  }
}

async function run(env) {
  let options;
  try {
    const token = parseToken(env.MCP_DOCTOR_TOKEN);
    options = { token, url: parseTarget(env.INPUT_URL, token), failOn: parseFailOn(env.INPUT_FAIL_ON) };
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    console.log(workflowCommand('error', error.message));
    return 2;
  }
  const { report, output, exitCode } = await runCheck(options, renderOutputs);
  publish(report, output, env);
  return exitCode;
}

process.exitCode = await exitSafely(() => run(process.env));
