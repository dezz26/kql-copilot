// Loads and validates the schema file that describes your tables.
import { readFile } from 'node:fs/promises';

const TYPES = new Set(['bool', 'datetime', 'decimal', 'dynamic', 'guid', 'int', 'long', 'real', 'string', 'timespan']);
const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function parseSchema(raw) {
  const tables = raw?.tables;
  if (!tables || typeof tables !== 'object' || !Object.keys(tables).length) {
    throw new Error('The schema needs a "tables" object with at least one table');
  }
  const result = { database: raw.database || 'Database', tables: {} };
  for (const [name, table] of Object.entries(tables)) {
    if (!NAME.test(name)) throw new Error(`"${name}" is not a simple table name`);
    const columns = {};
    for (const [column, value] of Object.entries(table?.columns ?? {})) {
      const { type, description = '' } = typeof value === 'string' ? { type: value } : (value ?? {});
      if (!NAME.test(column)) throw new Error(`"${name}.${column}" is not a simple column name`);
      if (!TYPES.has(type)) throw new Error(`"${name}.${column}" has an unknown type: ${type}`);
      columns[column] = { type, description };
    }
    if (!Object.keys(columns).length) throw new Error(`Table "${name}" has no columns`);
    const timeColumn = table.timeColumn ?? null;
    if (timeColumn && columns[timeColumn]?.type !== 'datetime') {
      throw new Error(`The timeColumn of "${name}" must name a datetime column`);
    }
    result.tables[name] = { description: table.description ?? '', timeColumn, columns };
  }
  return result;
}

export async function loadSchema(path) {
  let raw;
  try {
    raw = JSON.parse(await readFile(path, 'utf8'));
  } catch (error) {
    throw new Error(`Could not read the schema ${path}: ${error.message}`);
  }
  return parseSchema(raw);
}
