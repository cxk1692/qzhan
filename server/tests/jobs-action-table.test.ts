// 2026-10-29: the GPT 自动代充 jobs called actions the jobs process did not know ("unknown_action"),
// so queued GPT orders never resumed. Every callAction("…") in the job definitions must be in the table.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { JOB_ACTIONS } from "../src/jobs/action_table";

test("every action a job calls is known to the jobs process", () => {
  const src = readFileSync(join(import.meta.dir, "../src/jobs/definitions.ts"), "utf8");
  const names = [...src.matchAll(/callAction(?:<[^>]*>)?\(\s*"([A-Za-z0-9_]+)"/g)].map((m) => m[1]!);
  expect(names.length).toBeGreaterThan(5);
  expect(names).toContain("adminGptAutoTick");
  const missing = names.filter((n) => !JOB_ACTIONS[n]);
  expect(missing).toEqual([]);
});
