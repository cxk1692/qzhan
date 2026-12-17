// shows text read from other people's 卡网. A login cookie with Domain=.aiqq.io would be sent there too, so every cookie we set stays
// host-only: no Domain attribute anywhere, in the server, the 总控台 or the web app. This locks it.
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { deviceCookieHeader } from "../src/core/guess_guard";
import { PRIVATE_TREE } from "./helpers";

const ROOT = join(import.meta.dir, "..", "..");
function files(dir: string): string[] {
  const out: string[] = [];
  for (const f of readdirSync(dir)) {
    if (f === "node_modules" || f === "dist" || f.startsWith(".")) continue;
    const p = join(dir, f);
    if (statSync(p).isDirectory()) out.push(...files(p));
    else if (/\.(ts|tsx|js|mjs)$/.test(f)) out.push(p);
  }
  return out;
}

describe("cookies stay on their own host", () => {
  test("no code sets a Domain on a cookie, and nothing writes document.cookie with one", () => {
    const bad: string[] = [];
    for (const dir of ["server/src", ...(PRIVATE_TREE ? ["control"] : []), "web/src"]) {
      for (const f of files(join(ROOT, dir))) {
        readFileSync(f, "utf8").split("\n").forEach((line, i) => {
          if (/;\s*domain\s*=/i.test(line) || (/cookie/i.test(line) && /\bdomain\s*[=:]/i.test(line))) bad.push(`${f.slice(ROOT.length + 1)}:${i + 1}`);
        });
      }
    }
    expect(bad).toEqual([]);
  });
  test("the cookies themselves: path / only, no Domain", () => {
    for (const secure of [true, false]) {
      const c = deviceCookieHeader("tok", secure);
      expect(c).toMatch(/^sa_dev=tok; Path=\/; HttpOnly; SameSite=Lax; Max-Age=\d+(; Secure)?$/);
      expect(c).not.toMatch(/domain/i);
    }
    // sa_session (官网 and shops): tests/auth.test.ts checks the whole header; ctl_session (总控台): tests/control.test.ts
  });
});
