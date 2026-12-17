// 瘦身 (2026-11-13): a shop's customers no longer download the 后台 and the Q站 官网 with the storefront; those pages load when
// opened, and a page left open across a release reloads once instead of breaking.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { loadOrReloadOnce } from "../../web/src/lazyPage";

const web = (f: string) => readFileSync(join(import.meta.dir, "../../web/src", f), "utf8");

describe("storefront bundle", () => {
  test("App.tsx loads the 后台 and the 合作伙伴 pages on demand, never with the storefront", () => {
    const app = web("App.tsx");
    for (const mod of ["./Admin", "./AgentPermPortal", "./AgentDomains", "./SourcedManualOrders"]) {
      expect([mod, app.includes(`from "${mod}"`)]).toEqual([mod, false]);
      expect([mod, app.includes(`import("${mod}")`)]).toEqual([mod, true]);
    }
  });
  test("no file the storefront imports pulls the 后台 back in", () => {
    for (const f of ["main.tsx", "App.tsx", "LiteShop.tsx", "ShowcaseShop.tsx", "Referral.tsx", "Lottery.tsx", "SelfCollect.tsx", "PartnerLogin.tsx"]) {
      expect([f, /from "\.\/Admin"/.test(web(f))]).toEqual([f, false]);
    }
  });
  test("recharts is gone (nothing used it)", () => {
    expect(readFileSync(join(import.meta.dir, "../../web/package.json"), "utf8")).not.toContain("recharts");
  });
});

function fakeWindow() {
  const store = new Map<string, string>();
  let reloads = 0;
  return {
    win: {
      sessionStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) },
      location: { reload: () => void reloads++ },
    },
    reloads: () => reloads,
    store,
  };
}
const settles = (p: Promise<unknown>) => Promise.race([p.then(() => "resolved", () => "rejected"), new Promise((r) => setTimeout(() => r("pending"), 20))]);

describe("a page open across a release", () => {
  test("the first failed load reloads the page once and waits", async () => {
    const f = fakeWindow();
    const p = loadOrReloadOnce(() => Promise.reject(new Error("Failed to fetch dynamically imported module")), f.win);
    expect(await settles(p)).toBe("pending");
    expect(f.reloads()).toBe(1);
  });
  test("a second failure in a row is shown, not reloaded again", async () => {
    const f = fakeWindow();
    f.store.set("sa-chunk-reload", "1");
    const p = loadOrReloadOnce(() => Promise.reject(new Error("offline")), f.win);
    expect(await settles(p)).toBe("rejected");
    expect(f.reloads()).toBe(0);
  });
  test("a good load clears the guard, so the next release can reload again", async () => {
    const f = fakeWindow();
    f.store.set("sa-chunk-reload", "1");
    expect(await loadOrReloadOnce(() => Promise.resolve(42), f.win)).toBe(42);
    expect(f.store.has("sa-chunk-reload")).toBe(false);
    const p = loadOrReloadOnce(() => Promise.reject(new Error("new release")), f.win);
    expect(await settles(p)).toBe("pending");
    expect(f.reloads()).toBe(1);
  });
  test("storage switched off: never reloads in a loop", async () => {
    const f = fakeWindow();
    const broken = { ...f.win, sessionStorage: { getItem: () => { throw new Error("denied"); }, setItem: () => { throw new Error("denied"); }, removeItem: () => { throw new Error("denied"); } } };
    expect(await settles(loadOrReloadOnce(() => Promise.reject(new Error("x")), broken))).toBe("rejected");
    expect(f.reloads()).toBe(0);
  });
});
