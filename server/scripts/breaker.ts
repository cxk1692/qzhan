// L3 熔断 · 服务器后备命令 (清单 A 第 12 条): when the admin cannot be reached, set the level from
// an AWS Session Manager shell. Writes the BREAKER file (+ BREAKER.log), an audit row and the
// episode; the alert goes out from the jobs process within a minute (breaker-monitor), and at
// once to Telegram when its env variables are present in this shell.
//
//   sudo -u starry-v2 /usr/local/bin/bun /opt/starry-ai-v2/current/server/dist/breaker.js status
//   sudo -u starry-v2 /usr/local/bin/bun /opt/starry-ai-v2/current/server/dist/breaker.js set 2 --reason "说明原因"
//
// This command may also LOWER the level (it is the owner's last resort when the phone with the
// breaker authenticator is lost); it still writes everything down and alerts.
// Optional: --db /data/starry-ai-v2/app.db (default: SA_DB_PATH, else that path).
import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { dirname } from "node:path";
import type { Ctx } from "../src/space-sdk";
import { configureSiteGate, gateStatus, setBreaker, type BreakerLevel } from "../src/core/site_gate";
import { syncEpisode, LEVEL_NAMES, queueServerAlert } from "../src/core/breaker";
import { sendTelegram } from "../src/core/alerts";

const argv = process.argv.slice(2);
const opt = (name: string) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] ?? "" : ""; };
const dbPath = opt("--db") || process.env.SA_DB_PATH || "/data/starry-ai-v2/app.db";
const db = new Database(dbPath, { readwrite: true, create: false });
db.exec("PRAGMA busy_timeout=5000;");
const d = drizzle(db);
const ctx: Ctx = { db: (() => d) as Ctx["db"], invalidateQueries() {} };
configureSiteGate({ dir: dirname(dbPath) });

const cmd = argv[0] ?? "status";
if (cmd === "status") {
  const g = gateStatus();
  console.log(`维护：${g.maintenance ? "开" : "关"}`);
  console.log(`熔断档位：${LEVEL_NAMES[g.breaker.level]}${g.breaker.reason ? `（${g.breaker.reason}，${g.breaker.by}）` : ""}`);
  process.exit(0);
}
if (cmd !== "set") {
  console.error("用法：breaker.js status | breaker.js set <0|1|2|3> --reason \"原因\"");
  process.exit(2);
}
const level = Number(argv[1]);
const reason = opt("--reason").trim();
if (![0, 1, 2, 3].includes(level) || !reason) {
  console.error("要写档位（0-3）和 --reason \"原因\"");
  process.exit(2);
}
const by = `server:${process.env.SUDO_USER || process.env.USER || "ssm"}`;
const r = setBreaker(ctx, { level: level as BreakerLevel, reason, by, via: "server" });
if (!r.ok) {
  console.error(`没有生效：${r.reason}`);
  process.exit(1);
}
syncEpisode(ctx, by, "server");
if (level === 3 && r.from < 3) db.query("UPDATE sessions SET revoked = 1 WHERE identity_kind != 'owner' AND revoked = 0").run();
const subject = `【AI基地】服务器命令改了熔断档位：${LEVEL_NAMES[r.from]} → ${LEVEL_NAMES[level]}`;
const body = `原因：${reason}\n操作：${by}（AWS 会话管理器）\n不是你本人操作的话，请立刻检查 AWS 账号。`;
const telegramSent = await sendTelegram(`${subject}\n\n${body}`).catch(() => false);
queueServerAlert(ctx, subject, body, telegramSent); // the jobs process sends it (email, and Telegram if not sent here) within a minute
console.log(`已生效：${LEVEL_NAMES[r.from]} → ${LEVEL_NAMES[level]}`);
process.exit(0);
