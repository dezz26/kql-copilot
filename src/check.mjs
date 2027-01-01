// Checks a query with Microsoft's Kusto parser, then applies our own safety rules.
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
require('@kusto/language-service-next/bridge.min.js');
require('@kusto/language-service-next/Kusto.Language.Bridge.min.js');
const { KustoCode, GlobalState, Symbols, Syntax } = globalThis.Kusto.Language;

const KIND = new Map(Object.entries(Syntax.SyntaxKind).filter(([, v]) => typeof v === 'number').map(([k, v]) => [v, k]));

// These reach outside the tables in the schema, or hide which table is read.
const BLOCKED_CALLS = new Set([
  'adx', 'app', 'arg', 'cluster', 'database', 'external_table', 'materialized_view', 'resource', 'table', 'workspace',
]);
const BLOCKED_NODES = new Map([
  ['ExternalDataExpression', 'externaldata reads from outside the database'],
  ['EvaluateOperator', 'evaluate runs a plugin'],
  ['SearchOperator', 'search can scan every table'],
  ['FindOperator', 'find can scan every table'],
]);
const MAX_LENGTH = 20_000;

export function buildGlobals(schema) {
  const tables = Object.entries(schema.tables).map(([name, table]) => {
    const columns = Object.entries(table.columns).map(([c, { type }]) => `${c}: ${type}`).join(', ');
    return new Symbols.TableSymbol.$ctor7(name, `(${columns})`, table.description);
  });
  return GlobalState.Default.WithDatabase(new Symbols.DatabaseSymbol.ctor(schema.database, tables));
}

function toArray(list) {
  const out = [];
  for (let i = 0; i < list.Count; i++) out.push(list.getItem(i));
  return out;
}

function lineOf(text, offset) {
  return text.slice(0, offset).split('\n').length;
}

function walk(node, visit) {
  visit(node);
  for (let i = 0; i < node.ChildCount; i++) {
    const child = node.GetChild(i);
    if (child) walk(child, visit);
  }
}

const kindOf = (node) => KIND.get(node.Kind) ?? '';

// Does a "where" step give the time column a starting point, as "Time > ago(1h)" does?
// Only conditions joined with "and" count, because "or" can let older rows back in.
function hasStartTime(node, column) {
  const kind = kindOf(node);
  const isColumn = (child) => child && kindOf(child) === 'NameReference' && child.SimpleName === column;
  if (/^(GreaterThan|GreaterThanOrEqual|Between|Equal)Expression$/.test(kind)) return isColumn(node.GetChild(0));
  if (/^LessThan(OrEqual)?Expression$/.test(kind)) return isColumn(node.GetChild(2));
  if (!['FilterOperator', 'AndExpression', 'ParenthesizedExpression'].includes(kind)) return false;
  for (let i = 0; i < node.ChildCount; i++) {
    const child = node.GetChild(i);
    if (child && hasStartTime(child, column)) return true;
  }
  return false;
}

// Follows the pipeline that starts at this table and looks for a time filter in it.
// A filter on the other side of a join does not count.
function hasTimeFilter(tableNode, column) {
  let node = tableNode;
  for (let parent = node.Parent; parent; node = parent, parent = parent.Parent) {
    const kind = kindOf(parent);
    if (kind === 'PipeExpression') {
      if (parent.GetChild(0) === node) {
        const step = parent.GetChild(2);
        if (kindOf(step) === 'FilterOperator' && hasStartTime(step, column)) return true;
      } else if (kindOf(node) !== 'UnionOperator') return false;
    } else if (!['ParenthesizedExpression', 'UnionOperator', 'List', 'SeparatedElement'].includes(kind)) {
      return false;
    }
  }
  return false;
}

export function checkQuery(query, schema, globals = buildGlobals(schema)) {
  const text = String(query ?? '').trim();
  const errors = [];
  const warnings = [];
  const add = (list, rule, message, offset = 0) => list.push({ rule, line: lineOf(text, offset), message });
  const result = () => ({ ok: errors.length === 0, errors, warnings, tables: [...tables].sort() });
  const tables = new Set();

  if (!text) { add(errors, 'empty', 'The query is empty'); return result(); }
  if (text.length > MAX_LENGTH) { add(errors, 'length', `The query is longer than ${MAX_LENGTH} characters`); return result(); }

  const code = KustoCode.ParseAndAnalyze(text, globals);
  if (code.Kind !== 'Query') {
    add(errors, 'not-a-query', 'Only read-only queries are allowed, not management commands');
    return result();
  }
  for (const d of toArray(code.GetDiagnostics())) {
    add(d.Severity === 'Error' ? errors : warnings, d.Code, d.Message, d.Start);
  }

  const unfiltered = new Map();
  let bounded = false;
  walk(code.Syntax, (node) => {
    const kind = kindOf(node);
    if (BLOCKED_NODES.has(kind)) add(errors, 'blocked', BLOCKED_NODES.get(kind), node.TextStart);
    if (kind === 'FunctionCallExpression') {
      const name = node.Name.SimpleName.toLowerCase();
      if (BLOCKED_CALLS.has(name)) add(errors, 'blocked', `${name}() is not allowed. Name the tables in the schema directly`, node.TextStart);
    }
    if (/^Wildcarded/.test(kind)) add(errors, 'blocked', 'Name each table instead of using *', node.TextStart);
    if (kind === 'NameReference' && node.ReferencedSymbol instanceof Symbols.TableSymbol && Object.hasOwn(schema.tables, node.SimpleName)) {
      const name = node.SimpleName;
      tables.add(name);
      const column = schema.tables[name].timeColumn;
      if (column && !unfiltered.has(name) && !hasTimeFilter(node, column)) unfiltered.set(name, node.TextStart);
    }
    if (/^(Summarize|Take|Top|TopHitters|Count|MakeSeries|Distinct)Operator$/.test(kind)) bounded = true;
  });

  for (const [name, offset] of unfiltered) {
    const column = schema.tables[name].timeColumn;
    add(errors, 'no-time-filter', `${name} can be scanned in full. Add a start time on ${column} right after the table, such as: where ${column} > ago(1d)`, offset);
  }
  if (!tables.size && !errors.length) add(warnings, 'no-table', 'The query does not read a table from the schema');
  if (!bounded) add(warnings, 'unbounded', 'The query may return many rows. Add take, top or summarize');
  return result();
}
