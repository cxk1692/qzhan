// OrbitCard only takes sign-ups with an invite code. The GPT 自动代充 page gives an owner without an account the project author's
// invite link (the code in it, and written out to type in), instead of a bare link to the home page.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { OWNER_KEY, startServer, type TestServer } from "./helpers";
import { GPT_PLATFORMS, ORBITCARD_INVITE_CODE, ORBITCARD_SIGNUP_URL, gptPlatformDef } from "../src/core/gpt_platforms";

describe("OrbitCard sign-up with the invite code", () => {
  test("the platform row carries the invite link and code", () => {
    expect(ORBITCARD_INVITE_CODE).toBe("JZSCL6U8UE");
    expect(ORBITCARD_SIGNUP_URL).toBe("https://orbitcard.cc/register/JZSCL6U8UE");
    const p = gptPlatformDef("orbitcard")!;
    expect(p.signup).toBe(ORBITCARD_SIGNUP_URL);
    expect(p.inviteCode).toBe(ORBITCARD_INVITE_CODE);
    expect(p.site).toBe("https://orbitcard.cc"); // owners who already have an account still get the plain site
    // the first step says sign-up needs the code, and which one
    expect(p.howTo[0]).toContain("邀请码");
    expect(p.howTo[0]).toContain(ORBITCARD_INVITE_CODE);
    // the link stays on the platform's own host (the only host the shop talks to for it)
    for (const def of GPT_PLATFORMS) if (def.signup) expect(def.hosts).toContain(new URL(def.signup).hostname);
  });

  let s: TestServer;
  beforeAll(async () => { s = await startServer({ SA_HOSTED_SHOP: "1", SA_SELF_HOSTED: "1", SA_SHOP_ID: "self", PAY_RETURN_BASE: "https://shop.example" }); }, 60_000);
  afterAll(async () => { await s?.stop(); });

  test("a self-hosted shop's GPT page gets the invite link and code", async () => {
    const o = await s.call("adminGptAutoOverview", { apiKey: OWNER_KEY });
    expect(o.ok).toBe(true);
    const orbit = o.platforms.find((p: { key: string }) => p.key === "orbitcard");
    expect(orbit).toBeDefined();
    expect(orbit.signup).toBe("https://orbitcard.cc/register/JZSCL6U8UE");
    expect(orbit.inviteCode).toBe("JZSCL6U8UE");
    expect(orbit.connected).toBeNull();
  });
});
