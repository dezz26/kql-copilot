# KQL Copilot

Ask a question in plain English and get KQL for Azure Monitor or Azure Data Explorer. Every query is checked against your table schema before you see it.

AI models often invent column names or write queries that scan far too much data. This tool checks each query with [Microsoft's own Kusto parser](https://www.npmjs.com/package/@kusto/language-service-next). If a check fails, the exact errors go back to Grok, which gets up to three tries.

It never runs a query. You decide what to run.

## What it checks

| Check | Result |
|---|---|
| Syntax, table names, column names and types | Error |
| Management commands, such as `.drop` | Error |
| `cluster()`, `workspace()`, `externaldata`, plugins, `search`, `find` and wildcards | Error |
| A table with a time column is read without a start time, on either side of a join | Error |
| The result has no row limit or summary | Warning |

A query that passes can still answer the wrong question, so read the explanation and assumptions.

## Set up

You need Node 22 or newer.

```
npm install
```

Copy `.env.example` to `.env` and fill in one option:

- **Grok in your Azure subscription.** Set `AZURE_ENDPOINT` and `DEPLOYMENT_NAME`, then sign in with `az login`. No key is stored. Your account needs the Cognitive Services User role on the Foundry resource.
- **The Grok API.** Set `XAI_API_KEY`.

## Use it

Ask a question:

```
node --env-file=.env src/cli.mjs ask "Which operations were slowest today?" --schema examples/schema.json
```

Check a query you already have. This needs no AI and no key:

```
node src/cli.mjs check examples/slow-requests.kql --schema examples/schema.json
```

Add `--json` for output that scripts can read. Exit codes are 0 for passed, 1 for not passed and 2 for could not run, so `check` also works in a pipeline.

## Describe your tables

See [`examples/schema.json`](examples/schema.json). For each table, list its columns and types. Set `timeColumn` on large tables to turn on the time check. To see a table's columns and types, run `YourTable | getschema`.

**What is sent to the AI:** your question and the schema file. No log data is read or sent.

## Test it

```
npm test
```

The tests use a stand-in for Grok, so they need no key.

## License

MIT
