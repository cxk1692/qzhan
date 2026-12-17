// Real client IP (2026-10-21, risk plan phase 1): CF-Connecting-IP counts only
// when the connection came from Cloudflare.
import { expect, test } from "bun:test";
import { isCloudflareIp, realClientIp } from "../src/client_ip";

const h = (o: Record<string, string>) => new Headers(o);

test("Cloudflare ranges, v4 and v6", () => {
  expect(isCloudflareIp("172.70.1.2")).toBe(true); // 172.64.0.0/13
  expect(isCloudflareIp("104.16.0.1")).toBe(true);
  expect(isCloudflareIp("2606:4700:10::6816:1")).toBe(true);
  expect(isCloudflareIp("::ffff:162.158.3.4")).toBe(true);
  expect(isCloudflareIp("203.0.113.9")).toBe(false);
  expect(isCloudflareIp("2001:db8::1")).toBe(false);
  expect(isCloudflareIp("not-an-ip")).toBe(false);
});

test("via Cloudflare the customer is CF-Connecting-IP; straight to the server it is the connection", () => {
  expect(realClientIp(h({ "x-real-ip": "172.70.1.2", "cf-connecting-ip": "198.51.100.7" }))).toBe("198.51.100.7");
  // an agent domain that reaches the server directly: a self-made header is ignored
  expect(realClientIp(h({ "x-real-ip": "203.0.113.9", "cf-connecting-ip": "192.0.2.4" }))).toBe("203.0.113.9");
  expect(realClientIp(h({ "x-forwarded-for": "9.9.9.9", "x-real-ip": "203.0.113.9" }))).toBe("203.0.113.9");
  expect(realClientIp(h({}), "203.0.113.10")).toBe("203.0.113.10");
});
