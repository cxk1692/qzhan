// 后台按钮提示: every tip belongs to a button that really exists in the admin (a typo would never show).
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ADMIN_TIPS } from "../../web/src/AdminTips";

const WEB = join(import.meta.dir, "../../web/src");
const source = readdirSync(WEB).filter((f) => f.endsWith(".tsx")).map((f) => readFileSync(join(WEB, f), "utf8")).join("\n").replace(/\s+/g, "");

describe("后台按钮提示", () => {
  test("each tip's button text is somewhere in the admin, and says something", () => {
    for (const [label, tip] of Object.entries(ADMIN_TIPS)) {
      expect({ label, found: source.includes(label.replace(/\s+/g, "")) }).toEqual({ label, found: true });
      expect(tip.length).toBeGreaterThan(5);
      expect(tip.length).toBeLessThan(80);
    }
  });
  test("labels are unique once spaces are dropped", () => {
    const keys = Object.keys(ADMIN_TIPS).map((k) => k.replace(/\s+/g, ""));
    expect(new Set(keys).size).toBe(keys.length);
  });
});
