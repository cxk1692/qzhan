// Compare the Drizzle schema with a real database: lists every column the
// code expects but the table lacks (SQLite silently returns the column NAME
// as a string for a missing quoted column), and every missing table.
// Read-only. Usage: bun scripts/schema-drift.ts /path/to/app.db
import { Database } from "bun:sqlite";
import { getTableConfig, SQLiteTable } from "drizzle-orm/sqlite-core";
import * as schema from "../src/schema";

const db = new Database(process.argv[2] ?? "/data/starry-ai-v2/app.db", { readonly: true });
let problems = 0;
for (const value of Object.values(schema)) {
  if (!(value instanceof SQLiteTable)) continue;
  const cfg = getTableConfig(value);
  const have = new Set((db.query(`PRAGMA table_info("${cfg.name}")`).all() as { name: string }[]).map((c) => c.name));
  if (have.size === 0) {
    console.log(`MISSING TABLE  ${cfg.name}`);
    problems++;
    continue;
  }
  for (const col of cfg.columns) {
    if (!have.has(col.name)) {
      console.log(`MISSING COLUMN ${cfg.name}.${col.name}`);
      problems++;
    }
  }
}
console.log(problems === 0 ? "schema and database match" : `${problems} problem(s)`);
