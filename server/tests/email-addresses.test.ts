// 2026-10-31: addresses that can never receive mail are skipped on a live instance instead of failing at Resend.
import { expect, test } from "bun:test";
import { undeliverableAddress } from "../src/actions";

test("example / test / invalid domains are undeliverable; real ones are not", () => {
  for (const a of ["a@example.com", "b@EXAMPLE.org", "c@example.net", "d@shop.test", "e@x.invalid", "f@localhost", "g@foo.example", "nodomain", ""]) expect(undeliverableAddress(a), a).toBe(true);
  for (const a of ["buyer@gmail.com", "x@qq.com", "y@163.com", "z@example.com.cn", "w@myexample.com"]) expect(undeliverableAddress(a), a).toBe(false);
});
