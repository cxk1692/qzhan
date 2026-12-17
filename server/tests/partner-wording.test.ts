// 「代理」改叫「合作伙伴 / 合作」: nothing a customer, an owner or
// a partner reads says 代理 — not the code's words (checked over the source) and not the words the database keeps (migration 0214).
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { PRIVATE_TREE, startServer, type TestServer } from "./helpers";

let s: TestServer;
beforeAll(async () => { s = await startServer(); }, 60_000);
afterAll(async () => { await s?.stop(); });

function files(dir: string, out: string[] = []): string[] {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) files(p, out);
    else if (/\.(ts|tsx|css|html)$/.test(f)) out.push(p);
  }
  return out;
}

describe("合作伙伴, not 代理", () => {
  test("the database's words: page copy, email templates, email names, AI 客服 answers, settings", () => {
    for (const [t, cols] of Object.entries({ terms: ["group_name", "value", "default_value"], email_templates: ["name", "subject", "body", "preheader", "title", "button_label", "notice"], email_scenarios: ["event_label"], ai_faq: ["question", "answer"], settings: ["value"] })) {
      for (const c of cols) expect({ t, c, n: (s.db.query(`SELECT COUNT(*) AS n FROM ${t} WHERE ${c} LIKE '%代理%'`).get() as { n: number }).n }).toEqual({ t, c, n: 0 });
    }
    expect((s.db.query("SELECT COUNT(*) AS n FROM email_templates WHERE body LIKE '%合作伙伴%' OR name LIKE '%合作%'").get() as { n: number }).n).toBeGreaterThan(0);
  });
  test("English too (「英文的改吧」): partner, not agent, in the English the database keeps (the company name STARRY AI AGENT LLC stays)", () => {
    for (const [t, cols] of Object.entries({ email_templates: ["subject_en", "preheader_en", "chip_en", "title_en", "body_en", "button_label_en", "notice_en"], ai_faq: ["question_en", "answer_en"], terms: ["value_en"] })) {
      for (const c of cols) expect({ t, c, n: (s.db.query(`SELECT COUNT(*) AS n FROM ${t} WHERE ${c} GLOB '*[Aa]gent*'`).get() as { n: number }).n }).toEqual({ t, c, n: 0 });
    }
    expect((s.db.query("SELECT COUNT(*) AS n FROM ai_faq WHERE answer_en LIKE '%STARRY AI AGENT LLC%' OR answer LIKE '%STARRY AI AGENT LLC%'").get() as { n: number }).n).toBeGreaterThan(0);
  });
  test("the code's words (web, server, 总控台)", () => {
    const root = join(import.meta.dir, "..", "..");
    const left = [join(root, "web", "src"), join(root, "server", "src"), ...(PRIVATE_TREE ? [join(root, "control")] : [])].flatMap((d) => files(d)).filter((p) => readFileSync(p, "utf8").includes("代理"));
    expect(left).toEqual([]);
  });
});
