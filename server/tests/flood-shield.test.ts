// The 2026-11-06 flood: getStorefront read every product on every call. Under a flood one answer serves everybody for a few
// seconds; in normal traffic every call stays fresh, so a change in the admin shows at once.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createFloodShield } from "../src/core/flood_shield";
import { startServer, type TestServer } from "./helpers";

describe("the shield itself", () => {
  const shield = (clock: { t: number }) => createFloodShield({ hotPerSecond: 3, ttlMs: 5000, maxKeys: 2, now: () => clock.t });

  test("stays off in normal traffic, comes on when a second is busy, and goes off again", () => {
    const clock = { t: 10_000 };
    const s = shield(clock);
    expect([s.hit(), s.hit(), s.hit()]).toEqual([false, false, false]);
    clock.t += 1000;
    expect([s.hit(), s.hit(), s.hit()]).toEqual([false, false, false]);
    expect(s.hit()).toBe(true);
    clock.t += 4999;
    expect(s.hit()).toBe(true);
    clock.t += 1;
    expect(s.hit()).toBe(false);
  });

  test("one computation per key while it is on, including calls that arrive during it; a new one after the time is up", async () => {
    const clock = { t: 10_000 };
    const s = shield(clock);
    let runs = 0;
    const compute = async () => `answer ${++runs}`;
    expect(await Promise.all([s.get("a", compute), s.get("a", compute), s.get("a", compute)])).toEqual(["answer 1", "answer 1", "answer 1"]);
    expect(runs).toBe(1);
    clock.t += 4999;
    expect(await s.get("a", compute)).toBe("answer 1");
    clock.t += 1;
    expect(await s.get("a", compute)).toBe("answer 2");
  });

  test("a failed computation is not kept, and the number of kept answers is limited", async () => {
    const clock = { t: 10_000 };
    const s = shield(clock);
    await expect(s.get("a", async () => { throw new Error("db"); })).rejects.toThrow("db");
    expect(await s.get("a", async () => "ok")).toBe("ok");
    await s.get("b", async () => "b");
    await s.get("c", async () => "c");
    expect(await s.get("a", async () => "computed again")).toBe("computed again");
  });
});

describe("getStorefront on the real server", () => {
  let s: TestServer;
  const siteName = async (host?: string) => {
    const res = await fetch(`${s.url}/actions`, { method: "POST", headers: { "content-type": "application/json", ...(host ? { host } : {}) }, body: JSON.stringify({ action: "getStorefront", args: {} }) });
    return ((await res.json()) as { data: { settings: Record<string, string> } }).data.settings.site_name;
  };
  const setName = (name: string) => s.db.query("INSERT INTO settings (key, value) VALUES ('site_name', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(name);

  beforeAll(async () => { s = await startServer(); }, 60_000);
  afterAll(async () => { await s?.stop(); });

  test("in normal traffic a change shows at once; under a flood one answer is served, per site; then fresh again", async () => {
    setName("第一");
    expect(await siteName()).toBe("第一");
    setName("第二");
    expect(await siteName()).toBe("第二");

    const flood = await Promise.all(Array.from({ length: 60 }, () => siteName()));
    expect(new Set(flood)).toEqual(new Set(["第二"]));
    setName("第三");
    expect(await siteName()).toBe("第二");
    // another site's answer is its own
    expect(await siteName("other-site.test")).toBe("第三");

    await Bun.sleep(5200);
    expect(await siteName()).toBe("第三");
  }, 60_000);
});
