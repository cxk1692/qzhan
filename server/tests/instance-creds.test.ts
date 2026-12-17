// 2026-11-02 (code check 4): an upstream instance's key pair (OrbitCard, card and supply platforms) — the pair typed
// in the admin wins; the server's <envRef>_API_KEY / _API_SECRET only fill in while the admin pair is not complete.
import { afterAll, expect, test } from "bun:test";
import { instanceCreds } from "../src/plugins/registry";
import { resolveOrbitcardCreds } from "../src/actions";

process.env.TESTORB_API_KEY = "server-key";
process.env.TESTORB_API_SECRET = "server-secret";
afterAll(() => { delete process.env.TESTORB_API_KEY; delete process.env.TESTORB_API_SECRET; });
const cfg = (c: Record<string, string>) => JSON.stringify(c);

test("the admin pair wins over the server's; the server's fills in when the admin pair is missing or half", () => {
  expect(resolveOrbitcardCreds({ envRef: "TESTORB", configJson: cfg({ api_key: "admin-key", api_secret: "admin-secret" }) }))
    .toEqual({ apiKey: "admin-key", secret: "admin-secret", baseUrl: "https://orbitcard.cc", source: "admin" });
  expect(resolveOrbitcardCreds({ envRef: "TESTORB", configJson: "{}", baseUrl: "https://x.example" }))
    .toEqual({ apiKey: "server-key", secret: "server-secret", baseUrl: "https://x.example", source: "server" });
  // half a pair in the admin never mixes with the server's other half
  expect(instanceCreds({ api_key: "admin-key" }, "TESTORB")).toEqual({ apiKey: "server-key", secret: "server-secret", source: "server" });
  expect(instanceCreds({ api_key: "admin-key", api_secret: "admin-secret" }, "")).toEqual({ apiKey: "admin-key", secret: "admin-secret", source: "admin" });
  expect(instanceCreds({ api_key: "admin-key" }, "")).toEqual({ apiKey: "admin-key", secret: "", source: "" });
});
