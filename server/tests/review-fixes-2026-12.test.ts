// 开源版代码检查 (2026-12-18): browser security headers on every answer, no more forwarding to a local 总控台 port,
// signatures compared in constant time, no start without the encryption keys or outside 单店版 mode, backups with a password.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServer, type TestServer } from "./helpers";
import { signParams, verifyCallback } from "../src/zpay";
import { verifyXunhuNotify, xunhuSign } from "../src/xunhu";
import { safeEqual } from "../src/core/safe_equal";
import { keyBytes, missingEncryptionKeys, plainSecretsAllowed, startProblems } from "../src/core/start_guard";

let s: TestServer;
beforeAll(async () => { s = await startServer(); }, 60_000);
afterAll(async () => { await s?.stop(); });

describe("security headers", () => {
  test("pages may only be framed by the shop itself and scripts come only from the shop and Turnstile", async () => {
    for (const path of ["/", "/admin", "/legal/terms"]) {
      const r = await fetch(`${s.url}${path}`);
      expect([path, r.headers.get("content-type")?.startsWith("text/html")]).toEqual([path, true]);
      const csp = r.headers.get("content-security-policy") ?? "";
      expect(csp).toContain("frame-ancestors 'self'");
      expect(csp).toContain("script-src 'self' https://challenges.cloudflare.com");
      expect(csp).toContain("object-src 'none'");
      expect(csp).toContain("base-uri 'self'");
      expect(r.headers.get("x-frame-options")).toBe("SAMEORIGIN");
      expect(r.headers.get("x-content-type-options")).toBe("nosniff");
      expect(r.headers.get("referrer-policy")).toBe("strict-origin-when-cross-origin");
      await r.arrayBuffer();
    }
  });

  test("other answers are never sniffed, and keep a header they set themselves", async () => {
    const h = await fetch(`${s.url}/healthz`);
    expect(h.headers.get("x-content-type-options")).toBe("nosniff");
    expect(h.headers.get("content-security-policy")).toBeNull();
    await h.arrayBuffer();
    const a = await s.raw("getStorefront", {});
    expect(a.headers.get("x-content-type-options")).toBe("nosniff");
    await a.arrayBuffer();
    // the payment page sends no referrer at all: its own header stays
    const p = await fetch(`${s.url}/pay/ORDER123`);
    expect(p.headers.get("referrer-policy")).toBe("no-referrer");
    expect(p.headers.get("content-security-policy")).toContain("frame-ancestors 'self'");
    await p.arrayBuffer();
  });
});

test("nothing is forwarded to a 总控台 on this machine any more", async () => {
  // a fake control on a free port: before, /monitor/ctl/*, /hmd-ads and /digest were handed to it
  let hits = 0;
  const control = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => { hits++; return new Response("from control", { status: 200 }); } });
  const t = await startServer({ SA_CONTROL_LOCAL_URL: `http://127.0.0.1:${control.port}` });
  try {
    const hex = "a".repeat(64);
    const answers = [
      await fetch(`${t.url}/monitor/ctl/healthz`),
      await fetch(`${t.url}/monitor/ctl/targets`),
      await fetch(`${t.url}/hmd-ads`, { headers: { "x-hmd-auth": hex, "x-hmd-source": hex } }),
      await fetch(`${t.url}/digest?s=x&t=y`),
    ];
    for (const r of answers) expect(await r.text()).not.toContain("from control");
    expect(hits).toBe(0);
  } finally {
    await t.stop();
    control.stop(true);
  }
}, 60_000);

describe("signatures are compared in constant time", () => {
  test("safeEqual", () => {
    expect(safeEqual("abc", "abc")).toBe(true);
    expect(safeEqual("abc", "abd")).toBe(false);
    expect(safeEqual("abc", "abcd")).toBe(false);
    expect(safeEqual("", "")).toBe(true);
  });
  test("ZPay / 易支付 callback", () => {
    const params: Record<string, string> = { pid: "1001", out_trade_no: "A1", money: "10.20", trade_status: "TRADE_SUCCESS", sign_type: "MD5" };
    const sign = signParams(params, "k-1");
    expect(verifyCallback({ ...params, sign }, "k-1")).toBe(true);
    expect(verifyCallback({ ...params, sign: sign.toUpperCase() }, "k-1")).toBe(true);
    expect(verifyCallback({ ...params, sign }, "k-2")).toBe(false);
    expect(verifyCallback({ ...params, sign: sign.slice(0, 31) }, "k-1")).toBe(false);
    expect(verifyCallback({ ...params, sign: "" }, "k-1")).toBe(false);
    expect(verifyCallback(params, "k-1")).toBe(false);
  });
  test("虎皮椒 callback", () => {
    const params: Record<string, string> = { trade_order_id: "A1", total_fee: "10.00", status: "OD", nonce_str: "n1" };
    const hash = xunhuSign(params, "s-1");
    expect(verifyXunhuNotify({ ...params, hash }, "s-1")).toBe(true);
    expect(verifyXunhuNotify({ ...params, hash: hash.toUpperCase() }, "s-1")).toBe(true);
    expect(verifyXunhuNotify({ ...params, hash }, "s-2")).toBe(false);
    expect(verifyXunhuNotify({ ...params, hash: `${hash}0` }, "s-1")).toBe(false);
    expect(verifyXunhuNotify(params, "s-1")).toBe(false);
  });
});

describe("no start without the encryption keys", () => {
  const B64 = Buffer.alloc(32, 7).toString("base64");
  const HEX = Buffer.alloc(32, 7).toString("hex");
  test("a key is 32 bytes written as base64 or as 64 hex digits", () => {
    for (const name of ["SA_ENCRYPTION_KEY", "VOUCHER_ENCRYPTION_KEY"] as const) {
      expect(keyBytes(name, B64)).toBe(32);
      expect(keyBytes(name, HEX)).toBe(32);
      expect(keyBytes(name, ` ${B64}\n`)).toBe(32);
      expect(keyBytes(name, Buffer.alloc(16, 1).toString("base64"))).toBe(16);
    }
    expect(missingEncryptionKeys({ SA_ENCRYPTION_KEY: B64, VOUCHER_ENCRYPTION_KEY: HEX })).toEqual([]);
    expect(missingEncryptionKeys({ SA_ENCRYPTION_KEY: HEX, VOUCHER_ENCRYPTION_KEY: "short" })).toEqual(["VOUCHER_ENCRYPTION_KEY"]);
    expect(missingEncryptionKeys({})).toEqual(["SA_ENCRYPTION_KEY", "VOUCHER_ENCRYPTION_KEY"]);
  });
  test("a hex SA_ENCRYPTION_KEY really seals secrets (it used to be read as base64 and leave them in plain text)", async () => {
    const script = `
      const s = await import(${JSON.stringify(join(import.meta.dir, "../src/plugins/secrets.ts"))});
      const a = await import(${JSON.stringify(join(import.meta.dir, "../src/actions.ts"))});
      const sealed = s.sealSecret("pay-key-1"), enc = await a.encryptSecret("pay-key-2");
      console.log(JSON.stringify({ sealed: sealed.slice(0, 7), open: s.openSecret(sealed), enc: enc.slice(0, 7), dec: await a.decryptSecret(enc), cross: s.openSecret(enc) }));
      process.exit(0);`;
    const dir = mkdtempSync(join(tmpdir(), "qzhan-hexkey-"));
    try {
      const p = Bun.spawn(["bun", "-e", script], { env: { ...process.env, SA_ENCRYPTION_KEY: HEX, VOUCHER_ENCRYPTION_KEY: HEX, SA_DB_PATH: join(dir, "app.db") }, stdout: "pipe", stderr: "pipe" });
      const out = await new Response(p.stdout).text();
      expect(await p.exited).toBe(0);
      const r = JSON.parse(out.trim().split("\n").pop()!);
      expect(r).toEqual({ sealed: "enc:v1:", open: "pay-key-1", enc: "enc:v1:", dec: "pay-key-2", cross: "pay-key-2" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
  test("plain-text secrets only for the tests or an explicit try-out, never with SA_FAIL_CLOSED=1", () => {
    expect(plainSecretsAllowed({ NODE_ENV: "test" })).toBe(true);
    expect(plainSecretsAllowed({ NODE_ENV: "production" })).toBe(false);
    expect(plainSecretsAllowed({})).toBe(false);
    expect(plainSecretsAllowed({ SA_ALLOW_PLAIN_SECRETS: "1" })).toBe(true);
    expect(plainSecretsAllowed({ NODE_ENV: "test", SA_FAIL_CLOSED: "1" })).toBe(false);
    expect(plainSecretsAllowed({ SA_ALLOW_PLAIN_SECRETS: "1", SA_FAIL_CLOSED: "1" })).toBe(false);
  });
  const SHOP = { SA_HOSTED_SHOP: "1", SA_SELF_HOSTED: "1", SA_SHOP_ID: "self", PAY_RETURN_BASE: "https://shop.example.com" };
  test("outside the tests it only starts as a 单店版 with its own address", () => {
    const keys = { SA_ENCRYPTION_KEY: B64, VOUCHER_ENCRYPTION_KEY: HEX };
    expect(startProblems({ NODE_ENV: "production", ...keys, ...SHOP })).toEqual([]);
    expect(startProblems({ NODE_ENV: "test", ...keys })).toEqual([]);
    expect(startProblems({ NODE_ENV: "production", ...keys }).join(" ")).toContain("单店版");
    expect(startProblems({ ...keys }).join(" ")).toContain("单店版");
    expect(startProblems({ NODE_ENV: "production", ...keys, ...SHOP, SA_SELF_HOSTED: "" }).join(" ")).toContain("单店版");
    for (const base of ["", "shop.example.com", "https://aiqq.io", "https://shop.example.com/x"]) {
      expect([base, startProblems({ NODE_ENV: "production", ...keys, ...SHOP, PAY_RETURN_BASE: base }).join(" ")]).toEqual([base, expect.stringContaining("PAY_RETURN_BASE")]);
    }
    expect(startProblems({ NODE_ENV: "production", ...SHOP }).join(" ")).toContain("SA_ENCRYPTION_KEY, VOUCHER_ENCRYPTION_KEY");
    expect(startProblems({ NODE_ENV: "production", ...SHOP, SA_ALLOW_PLAIN_SECRETS: "1" })).toEqual([]);
  });
  for (const [what, entry] of [["the web server", "../src/server.ts"], ["the jobs process", "../src/jobs/runner.ts"]] as const) {
    for (const [why, extra, says] of [
      ["without keys", { ...SHOP, SA_ENCRYPTION_KEY: "", VOUCHER_ENCRYPTION_KEY: "" }, ["SA_ENCRYPTION_KEY", "VOUCHER_ENCRYPTION_KEY"]],
      ["as the hosted platform", { SA_HOSTED_SHOP: "", SA_SELF_HOSTED: "", PAY_RETURN_BASE: "", SA_ENCRYPTION_KEY: B64, VOUCHER_ENCRYPTION_KEY: B64 }, ["单店版"]],
    ] as const) {
      test(`${what} started without Docker ${why} stops`, async () => {
        const dir = mkdtempSync(join(tmpdir(), "qzhan-start-"));
        try {
          const proc = Bun.spawn(["bun", join(import.meta.dir, entry)], {
            env: { ...process.env, NODE_ENV: "production", SA_FAIL_CLOSED: "", SA_DB_PATH: join(dir, "app.db"), SA_PUBLIC_DIR: dir, PORT: "0", JOBS_API_KEY: "x", ...extra },
            stdout: "ignore", stderr: "pipe",
          });
          const timer = setTimeout(() => proc.kill(), 30_000);
          const code = await proc.exited;
          clearTimeout(timer);
          const err = await new Response(proc.stderr).text();
          expect(code).toBe(1);
          expect(err).toContain("refusing to start");
          for (const w of says) expect(err).toContain(w);
        } finally {
          rmSync(dir, { recursive: true, force: true });
        }
      }, 40_000);
    }
  }
});

describe("a backup can carry a password (docker/start.ts encrypt / decrypt, used by qzhan backup / restore)", () => {
  const START = join(import.meta.dir, "..", "..", "docker", "start.ts");
  const run = async (role: string, input: Uint8Array) => {
    const p = Bun.spawn(["bun", START, role], { stdin: input, stdout: "pipe", stderr: "pipe" });
    const [out, err, code] = await Promise.all([new Response(p.stdout).arrayBuffer(), new Response(p.stderr).text(), p.exited]);
    return { out: new Uint8Array(out), err, code };
  };
  const withPw = (pw: string, data: Uint8Array) => new Uint8Array(Buffer.concat([Buffer.from(`${pw}\n`), Buffer.from(data)]));
  const plain = new Uint8Array(Buffer.from(Array.from({ length: 200_000 }, (_, i) => (i * 7919) % 251)));

  test("only the right password opens it, and a changed byte is noticed", async () => {
    const enc = await run("encrypt", withPw("backup-pass-1", plain));
    expect(enc.code).toBe(0);
    expect(Buffer.from(enc.out.subarray(0, 9)).toString()).toBe("QZHANENC1");
    // the key file inside a backup must not be readable from the encrypted file
    expect(Buffer.from(enc.out).includes(Buffer.from(plain.subarray(1000, 1064)))).toBe(false);
    const back = await run("decrypt", withPw("backup-pass-1", enc.out));
    expect(back.code).toBe(0);
    expect(Buffer.from(back.out).equals(Buffer.from(plain))).toBe(true);
    const wrong = await run("decrypt", withPw("backup-pass-2", enc.out));
    expect(wrong.code).toBe(4);
    expect(wrong.err).toContain("密码不对");
    const changed = new Uint8Array(enc.out);
    changed[5000] = changed[5000]! ^ 1;
    expect((await run("decrypt", withPw("backup-pass-1", changed))).code).toBe(4);
    expect((await run("decrypt", withPw("backup-pass-1", enc.out.subarray(0, enc.out.length - 3)))).code).toBe(4);
    // a plain backup is not taken for an encrypted one, and there is no encryption without a password
    expect((await run("decrypt", withPw("backup-pass-1", plain))).code).toBe(3);
    expect((await run("encrypt", new Uint8Array(Buffer.from("\nabc")))).code).toBe(2);
  }, 60_000);
});

test("the forbidden-word scan lets through only the maintainer's public X address, written as is", async () => {
  const { scan, PUBLIC_CONTACT } = await import("../../scripts/forbidden-scan");
  // the rule and the other mentions are put together here, so this file itself passes the real scan
  const name = ["st", "arry"].join(""), Name = `S${name.slice(1)}`;
  const rule = [new RegExp(`${Name}|${name}(?:2023|w\\.)`)];
  expect(scan("README.md", `推特 [${PUBLIC_CONTACT[2]}](${PUBLIC_CONTACT[0]})`, rule)).toEqual([]);
  expect(scan("a.tsx", `const X = "${PUBLIC_CONTACT[0]}";`, rule)).toEqual([]);
  // the name anywhere else is still a hit
  expect(scan("a.md", `问 ${Name}`, rule).length).toBe(1);
  expect(scan("a.md", `github.com/${name}2023`, rule).length).toBe(1);
  expect(scan("a.md", `${name}w./x`, rule).length).toBe(1);
});
