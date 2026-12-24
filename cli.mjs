#!/usr/bin/env node
import { parseArguments, USAGE, UsageError } from './lib/options.mjs';
import { renderJson, renderText } from './lib/report.mjs';
import { exitSafely, runCheck } from './lib/run.mjs';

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
  const { output, exitCode } = await runCheck(options, options.json ? renderJson : renderText);
  console.log(output);
  return exitCode;
}

process.exitCode = await exitSafely(() => run(process.argv.slice(2), process.env));
