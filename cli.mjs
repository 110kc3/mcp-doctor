#!/usr/bin/env node
import { diagnose } from './lib/diagnose.mjs';
import { reachesThreshold } from './lib/findings.mjs';
import { parseArguments, USAGE, UsageError } from './lib/options.mjs';
import { renderJson, renderText } from './lib/report.mjs';

async function run(args, env) {
  if (args.includes('--help')) {
    console.log(USAGE);
    return 0;
  }
  let options;
  try {
    options = parseArguments(args, env);
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    console.error(`${error.message}\n${USAGE}`);
    return 2;
  }
  const report = await diagnose(options);
  console.log(options.json ? renderJson(report) : renderText(report));
  return reachesThreshold(report.findings, options.failOn) ? 1 : 0;
}

process.exitCode = await run(process.argv.slice(2), process.env);
