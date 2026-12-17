// aiqq.io's operator move (2026-11-20): the new 服务条款 / 隐私政策 from public/legal are published and the 店铺资料 company follows,
// by the server on start (the old AI基地 admin is no longer used), once, and never in a hosted shop.
import { afterAll, describe, expect, test } from "bun:test";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServer, type TestServer } from "./helpers";
import { legalFileSections, NEW_ADDRESS, NEW_COMPANY, OLD_OPERATOR } from "../src/core/main_operator";

const pub = mkdtempSync(join(tmpdir(), "aiqq-pub-"));
mkdirSync(join(pub, "legal"));
for (const d of ["terms", "privacy"]) copyFileSync(join(import.meta.dir, `../../web/public/legal/${d}.md`), join(pub, "legal", `${d}.md`));
const servers: TestServer[] = [];
afterAll(async () => { for (const s of servers) await s.stop().catch(() => undefined); rmSync(pub, { recursive: true, force: true }); });

const newest = (s: TestServer, doc: string) => s.db.query("SELECT version, body_zh_md, body_en_md, created_by, published_at FROM legal_documents WHERE doc_type = ? ORDER BY version DESC LIMIT 1").get(doc) as { version: number; body_zh_md: string; body_en_md: string; created_by: string; published_at: number | null };
const setting = (s: TestServer, k: string) => (s.db.query("SELECT value FROM settings WHERE key = ?").get(k) as { value: string } | null)?.value;
function snapshot(s: TestServer): string {
  s.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  const f = join(mkdtempSync(join(tmpdir(), "aiqq-db-")), "app.db");
  copyFileSync(join(s.dir, "app.db"), f);
  return f;
}

describe("aiqq.io operator move", () => {
  test("the public file's two sections, as the legal page splits them", () => {
    const s = legalFileSections(readFileSync(join(pub, "legal", "terms.md"), "utf8"))!;
    expect(s.zh).toContain(NEW_ADDRESS);
    expect(s.zh).not.toContain("## English Version");
    expect(s.en).toContain("Terms");
    expect(s.zh).not.toContain(OLD_OPERATOR);
    expect(legalFileSections("# x\n\nno sections")).toBeNull();
  });

  test("published once on start: new versions of terms and privacy, the company name and address; a restart adds nothing", async () => {
    // a database as aiqq.io has it: the newest texts and 店铺资料 still name the LLC (no files to read, so nothing moves)
    const old = await startServer();
    servers.push(old);
    old.db.query("INSERT OR REPLACE INTO settings (key, value) VALUES ('company_legal_name', ?), ('company_address', ?)").run(`${OLD_OPERATOR}`, "30 N Gould St, Sheridan, WY 82801, USA");
    const before = { terms: newest(old, "terms"), privacy: newest(old, "privacy") };
    expect(before.terms.body_zh_md + before.terms.body_en_md).toContain(OLD_OPERATOR);
    expect(before.privacy.body_zh_md + before.privacy.body_en_md).toContain(OLD_OPERATOR);

    const s = await startServer({ SA_PUBLIC_DIR: pub }, snapshot(old));
    servers.push(s);
    for (const doc of ["terms", "privacy"] as const) {
      const n = newest(s, doc);
      expect(n.version).toBe(before[doc].version + 1);
      expect(n.body_zh_md).toContain(NEW_ADDRESS);
      expect(n.body_zh_md).not.toContain(OLD_OPERATOR);
      expect(n.published_at).toBeGreaterThan(0);
      // the page shows it now
      const page = await s.call("getLegalDocument", { doc });
      expect(page.version).toBe(n.version);
      expect(page.bodyZh).toContain("示例经营者");
    }
    expect(setting(s, "company_legal_name")).toBe(NEW_COMPANY);
    expect(setting(s, "company_address")).toBe(NEW_ADDRESS);
    // (the seeded 店铺资料 already moved on the first start, before any file was there; the texts only now)
    const moved = s.db.query("SELECT detail_json FROM audit_log WHERE action = 'legal.operator_moved' ORDER BY id").all() as { detail_json: string }[];
    expect(moved.filter((r) => JSON.parse(r.detail_json).docs.length).map((r) => JSON.parse(r.detail_json).docs)).toEqual([[`terms v${before.terms.version + 1}`, `privacy v${before.privacy.version + 1}`]]);

    // started again: the newest version no longer names the LLC, so nothing is added; a hand-made company name stays
    s.db.query("UPDATE settings SET value = 'Q站（手改）' WHERE key = 'company_legal_name'").run();
    const again = await startServer({ SA_PUBLIC_DIR: pub }, snapshot(s));
    servers.push(again);
    expect(newest(again, "terms").version).toBe(before.terms.version + 1);
    expect(newest(again, "privacy").version).toBe(before.privacy.version + 1);
    expect(setting(again, "company_legal_name")).toBe("Q站（手改）");
  });

  test("a hosted shop never takes aiqq.io's texts or company", async () => {
    const shop = await startServer({ SA_HOSTED_SHOP: "1", SA_SHOP_ID: "xiaoxing", SA_PUBLIC_DIR: pub });
    servers.push(shop);
    for (const doc of ["terms", "privacy"]) expect(newest(shop, doc)?.body_zh_md ?? "").not.toContain(NEW_ADDRESS);
    expect(setting(shop, "company_legal_name") ?? "").not.toContain("示例经营者");
    expect(shop.db.query("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'legal.operator_moved'").get()).toEqual({ n: 0 });
  });
});
