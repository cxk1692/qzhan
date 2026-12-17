// Bundles the server into dist/server.js and the jobs process into dist/jobs.js.
// The "@hatch/space-sdk" import used by src/actions.ts is aliased to the local
// shim (src/space-sdk.ts); drizzle-orm and zod are bundled in. Runtime deps on
// the server: Bun only (bun:sqlite).
import { join } from "node:path";

const shim = {
  name: "space-sdk-shim",
  setup(build: any) {
    build.onResolve({ filter: /^@hatch\/space-sdk$/ }, () => ({
      // a URL's pathname is "/C:/…" on Windows, which Bun cannot open
      path: join(import.meta.dir, "src/space-sdk.ts"),
    }));
  },
};

for (const [entry, name] of [
  ["./src/server.ts", "server.js"],
  ["./src/jobs/runner.ts", "jobs.js"],
  ["./scripts/schema-drift.ts", "schema-drift.js"],
  // L3 熔断 · 服务器后备命令 (phase5-breaker.md)
  ["./scripts/breaker.ts", "breaker.js"],
] as const) {
  const result = await Bun.build({ entrypoints: [entry], outdir: "./dist", naming: name, target: "bun", plugins: [shim] });
  if (!result.success) {
    for (const log of result.logs) console.error(log);
    process.exit(1);
  }
  console.log(`built dist/${name}`);
}
