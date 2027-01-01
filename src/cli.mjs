#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { ask } from './ask.mjs';
import { checkQuery } from './check.mjs';
import { settingsFrom } from './grok.mjs';
import { loadSchema } from './schema.mjs';

const HELP = `Usage:
  kql-copilot ask "question" --schema schema.json [--json]
  kql-copilot check query.kql --schema schema.json [--json]

It never runs a query. Exit codes: 0 passed, 1 did not pass, 2 could not run.`;

function report(check) {
  const lines = [
    ...check.errors.map((e) => `  error    line ${e.line}  ${e.message} [${e.rule}]`),
    ...check.warnings.map((w) => `  warning  line ${w.line}  ${w.message} [${w.rule}]`),
  ];
  return [check.ok ? 'Passed the checks' : 'Did not pass the checks', ...lines].join('\n');
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { schema: { type: 'string' }, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } },
  });
  const [command, target] = positionals;
  if (values.help || !command) { console.log(HELP); return 0; }
  if (!['ask', 'check'].includes(command) || !target || !values.schema) throw new Error(HELP);
  const schema = await loadSchema(values.schema);

  if (command === 'check') {
    const check = checkQuery(await readFile(target, 'utf8'), schema);
    console.log(values.json ? JSON.stringify(check, null, 2) : report(check));
    return check.ok ? 0 : 1;
  }

  const answer = await ask(target, schema, settingsFrom(process.env));
  if (values.json) console.log(JSON.stringify(answer, null, 2));
  else if (!answer.can_answer) console.log(`The schema cannot answer this.\n${answer.explanation}`);
  else {
    console.log(`${answer.kql}\n\n${answer.explanation}`);
    if (answer.assumptions.length) console.log(`\nAssumptions:\n${answer.assumptions.map((a) => `  - ${a}`).join('\n')}`);
    console.log(`\n${report(answer.check)}`);
  }
  return answer.check?.ok ? 0 : 1;
}

try {
  process.exitCode = await main();
} catch (error) {
  console.error(error.message);
  process.exitCode = 2;
}
