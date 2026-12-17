// Calls every read-only action with the owner key on the seeded database.
// The test server runs with SA_STRICT_RESPONSES=1, so an action whose result
// does not match its own response schema, or that throws, fails here.
// Actions that need more arguments than an API key answer 400 and are skipped.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { Actions } from "../src/actions";
import { JobsAdminActions } from "../src/jobs/admin_actions";
import { RestoredAdminActions } from "../src/modules/restored_admin";
import { FulfillmentAdminActions } from "../src/modules/fulfillment_admin";
import { RichContentActions } from "../src/modules/rich_content";
import { BreakerActions } from "../src/modules/breaker_admin";
import { OWNER_KEY, startServer, type TestServer } from "./helpers";

const READ_ONLY = /^(admin)?(List|Get|Dashboard|Overview|Stats|Load|Search|Preview|Check|Readiness|Summary|list|get)[A-Z]?/;
const names = Object.keys({ ...Actions, ...JobsAdminActions, ...RestoredAdminActions, ...FulfillmentAdminActions, ...RichContentActions, ...BreakerActions })
  .filter((n) => READ_ONLY.test(n.replace(/^admin/, "")) || /^admin(List|Get)/.test(n))
  .sort();

let s: TestServer;
beforeAll(async () => {
  s = await startServer();
}, 30_000);
afterAll(async () => {
  await s?.stop();
});

test("there are read-only actions to check", () => {
  expect(names.length).toBeGreaterThan(30);
});

test("every read-only action answers within its schema", async () => {
  const broken: string[] = [];
  const skipped: string[] = [];
  for (const name of names) {
    const res = await s.raw(name, { apiKey: OWNER_KEY });
    // 400: needs more arguments; 404: internal-only, not reachable from outside
    if (res.status === 400 || res.status === 404) {
      skipped.push(name);
      continue;
    }
    if (res.status !== 200) {
      const body = await res.text();
      broken.push(`${name}: HTTP ${res.status} ${body.slice(0, 300)}`);
    }
  }
  console.log(`checked ${names.length - skipped.length}, skipped ${skipped.length} that need more arguments`);
  expect(broken).toEqual([]);
}, 180_000); // was 60 s: too tight on the 4 GB laptop (phase5-merge.md)
