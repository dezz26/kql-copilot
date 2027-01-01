import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { ask } from '../src/ask.mjs';
import { checkQuery } from '../src/check.mjs';
import { callGrok, settingsFrom } from '../src/grok.mjs';
import { loadSchema, parseSchema } from '../src/schema.mjs';

const schema = await loadSchema('examples/schema.json');
const rules = (query) => checkQuery(query, schema).errors.map((e) => e.rule);
const DAY = 'AppRequests | where TimeGenerated > ago(1d)';

test('accepts good queries', () => {
  for (const query of [
    `${DAY} | summarize count() by Name`,
    'AppRequests | where TimeGenerated between (ago(2d) .. ago(1d)) | count',
    'AppRequests | where ago(1d) < TimeGenerated and Success == false | take 5',
    'AppServices | take 10',
    `let r = ${DAY}; r | join kind=inner (AppExceptions | where TimeGenerated > ago(1d)) on OperationId | take 5`,
    'union AppRequests, AppExceptions | where TimeGenerated > ago(1h) | count',
  ]) assert.deepEqual(rules(query), [], query);
});

test('finds wrong names, types and syntax, with the line', () => {
  assert.ok(rules('Nope | take 1').length);
  assert.ok(rules(`${DAY} | sumarize count()`).length);
  const result = checkQuery(`${DAY}\n| summarize avg(Duration) by Name`, schema);
  assert.match(result.errors[0].message, /Duration/);
  assert.equal(result.errors[0].line, 2);
});

test('blocks commands and anything outside the schema', () => {
  assert.deepEqual(rules('.drop table AppRequests'), ['not-a-query']);
  for (const query of [
    'externaldata(a:string)["https://x.example/a.csv"]',
    'cluster("x").database("y").T | take 1',
    'workspace("x").AppRequests | take 1',
    `${DAY} | evaluate bag_unpack(Name)`,
    'search "x"',
    'union * | count',
    'union App* | count',
    'table("AppRequests") | count',
  ]) assert.ok(rules(query).includes('blocked'), query);
});

test('needs a start time for every large table', () => {
  for (const query of [
    'AppRequests | take 5',
    'AppRequests | where TimeGenerated < now() | count',
    'AppRequests | where TimeGenerated > ago(1d) or Success | count',
    'AppRequests | where Name == tostring(TimeGenerated) | count',
    `${DAY} | join AppExceptions on OperationId | take 1`,
    `${DAY} | union AppExceptions | count`,
  ]) assert.ok(rules(query).includes('no-time-filter'), query);
});

test('warns about unbounded results', () => {
  assert.equal(checkQuery(DAY, schema).warnings[0].rule, 'unbounded');
});

test('validates the schema file', () => {
  assert.throws(() => parseSchema({}), /tables/);
  assert.throws(() => parseSchema({ tables: { T: { columns: { a: 'text' } } } }), /unknown type/);
  assert.throws(() => parseSchema({ tables: { T: { timeColumn: 'a', columns: { a: 'string' } } } }), /datetime/);
  assert.throws(() => parseSchema({ tables: { 'T) x': { columns: { a: 'string' } } } }), /simple/);
});

const reply = (kql, extra = {}) =>
  JSON.stringify({ can_answer: true, kql, explanation: 'Test.', assumptions: [], ...extra });

test('sends problems back to Grok until the query passes', async () => {
  const replies = ['not json', reply('AppRequests | take 5'), `\`\`\`json\n${reply(`${DAY} | count`)}\n\`\`\``];
  const seen = [];
  const answer = await ask('How many?', schema, {}, {
    call: async (input) => { seen.push(input.at(-1).content); return replies.shift(); },
  });
  assert.equal(answer.rounds, 3);
  assert.ok(answer.check.ok);
  assert.match(seen[1], /JSON/);
  assert.match(seen[2], /start time/);
});

test('marks a query that never passes, and says when it cannot answer', async () => {
  const bad = await ask('x', schema, {}, { call: async () => reply('Nope | take 1') });
  assert.equal(bad.check.ok, false);
  const no = await ask('x', schema, {}, { call: async () => reply('', { can_answer: false }) });
  assert.equal(no.check, null);
  assert.equal(no.rounds, 1);
  await assert.rejects(ask('x', schema, {}, { call: async () => 'nope' }), /usable/);
});

test('chooses Foundry or the Grok API', () => {
  const azure = settingsFrom({ AZURE_ENDPOINT: 'https://demo.services.ai.azure.com/', DEPLOYMENT_NAME: 'grok' });
  assert.equal(azure.url, 'https://demo.services.ai.azure.com/openai/v1/responses');
  assert.equal(settingsFrom({ XAI_API_KEY: 'k' }).url, 'https://api.x.ai/v1/responses');
  assert.throws(() => settingsFrom({}), /env.example/);
  assert.throws(() => settingsFrom({ AZURE_ENDPOINT: 'http://x', DEPLOYMENT_NAME: 'g' }), /https/);
});

test('retries when Grok is busy, not when the key is wrong', async () => {
  const settings = { url: 'https://x.example', model: 'm', getToken: async () => 't' };
  const ok = { output: [{ type: 'message', content: [{ type: 'output_text', text: 'hi' }] }] };
  let calls = 0;
  const text = await callGrok([], settings, {
    sleep: async () => {},
    fetchImpl: async () => (++calls < 3 ? new Response('', { status: 429 }) : Response.json(ok)),
  });
  assert.equal(text, 'hi');
  calls = 0;
  await assert.rejects(callGrok([], settings, {
    sleep: async () => {},
    fetchImpl: async () => { calls++; return new Response('', { status: 401 }); },
  }), /401/);
  assert.equal(calls, 1);
});

test('the check command sets its exit code', () => {
  const out = execFileSync(process.execPath, ['src/cli.mjs', 'check', 'examples/slow-requests.kql', '--schema', 'examples/schema.json']);
  assert.match(String(out), /Passed/);
  const bad = spawnSync(process.execPath, ['src/cli.mjs', 'check', 'missing.kql', '--schema', 'examples/schema.json']);
  assert.equal(bad.status, 2);
});
