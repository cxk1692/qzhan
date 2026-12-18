// Jobs process entry point: `bun dist/jobs.js`, run by systemd as its own
// service next to the web server. It ticks every 15 s, runs whatever is due,
// and records every run in the jobs / job_runs tables so the admin page can
// show status, toggle jobs, change intervals and trigger a run now.
//
// Safety:
// - one job at a time (no overlapping runs of anything);
// - a job that throws is recorded as "error"; after 3 consecutive errors an
//   alert is sent (once a day) but the job keeps its schedule;
// - JOBS_API_KEY must be set, otherwise every action call would be refused.
// first: stop before anything opens the database when the shop is not set up to start (core/start_guard.ts)
import "./start_check";
import { JOBS, type JobDef } from "./definitions";
import { weeklyDue } from "./schedule";
import { notify } from "./notify";
import { callAction, JOBS_API_KEY, jobTablesReady, now, sqlite } from "./runtime";
import { markJobsProcess } from "../core/telegram";
import { ensureJobRows } from "./rows";
import { backupWorkDir, sweepBackupLeftovers } from "./backup";

const TICK_MS = 15_000;
const KEEP_RUNS_PER_JOB = 500;

type JobRow = {
  key: string;
  enabled: number;
  interval_sec: number;
  run_requested: number;
  last_started_at: number | null;
  consecutive_failures: number;
};

function row(key: string): JobRow | null {
  return sqlite.query("SELECT key, enabled, interval_sec, run_requested, last_started_at, consecutive_failures FROM jobs WHERE key = ?").get(key) as JobRow | null;
}

function isDue(job: JobDef, r: JobRow, at: Date): boolean {
  if (r.run_requested) return true;
  if (!r.enabled) return false;
  if (job.schedule.kind === "weekly") return weeklyDue(job.schedule, at, r.last_started_at);
  const every = Math.max(60, r.interval_sec || job.schedule.seconds) * 1000;
  return at.getTime() - (r.last_started_at ?? 0) >= every;
}

async function runOne(job: JobDef, r: JobRow): Promise<void> {
  const started = now();
  sqlite.query("UPDATE jobs SET run_requested = 0, last_started_at = ? WHERE key = ?").run(started, job.key);
  const runId = Number(
    (sqlite.query("INSERT INTO job_runs (job_key, started_at) VALUES (?, ?) RETURNING id").get(job.key, started) as { id: number }).id,
  );
  let status = "error";
  let summary = "";
  let detail: unknown = {};
  try {
    const res = await job.run();
    status = res.status;
    summary = res.summary;
    detail = res.detail ?? {};
  } catch (e) {
    summary = `运行出错：${e instanceof Error ? e.message : String(e)}`;
    console.error(`[jobs] ${job.key} failed:`, e);
  }
  const finished = now();
  const failures = status === "error" ? r.consecutive_failures + 1 : 0;
  sqlite.query("UPDATE job_runs SET finished_at = ?, status = ?, summary = ?, detail_json = ? WHERE id = ?").run(
    finished,
    status,
    summary.slice(0, 2000),
    JSON.stringify(detail).slice(0, 20000),
    runId,
  );
  sqlite
    .query("UPDATE jobs SET last_finished_at = ?, last_status = ?, last_summary = ?, consecutive_failures = ?, updated_at = ? WHERE key = ?")
    .run(finished, status, summary.slice(0, 500), failures, finished, job.key);
  sqlite
    .query("DELETE FROM job_runs WHERE job_key = ? AND id NOT IN (SELECT id FROM job_runs WHERE job_key = ? ORDER BY id DESC LIMIT ?)")
    .run(job.key, job.key, KEEP_RUNS_PER_JOB);
  console.log(`[jobs] ${job.key} ${status} (${finished - started} ms): ${summary}`);
  if (failures >= 3) {
    await notify(`job-failing-${job.key}`, `定时任务「${job.title}」已连续失败 ${failures} 次，最近一次：${summary}`).catch(() => {});
  }
}

let busy = false;

async function tick(): Promise<void> {
  if (busy) return;
  busy = true;
  try {
    const at = new Date();
    for (const job of JOBS) {
      const r = row(job.key);
      if (r && isDue(job, r, at)) await runOne(job, r);
    }
  } finally {
    busy = false;
  }
}

async function main(): Promise<void> {
  if (!JOBS_API_KEY) {
    console.error("[jobs] JOBS_API_KEY is not set; refusing to start (every action call would be denied).");
    process.exit(1);
  }
  while (!jobTablesReady()) {
    console.log("[jobs] waiting for the server to create the jobs tables (migration 0068)…");
    await Bun.sleep(10_000);
  }
  // A run left "running" by a crash is closed out as an error.
  sqlite.query("UPDATE job_runs SET status = 'error', summary = '进程中断', finished_at = ? WHERE status = 'running'").run(now());
  // and a backup it was making leaves an unencrypted copy of the database: out now, not at the next backup
  const swept = sweepBackupLeftovers(backupWorkDir(sqlite.filename));
  if (swept) console.log(`[jobs] removed ${swept} unfinished backup folder(s)`);
  ensureJobRows();
  // 2026-10-20: the jobs key is an ordinary admin key; a missing right made a
  try {
    const me = await callAction<{ ok: boolean; isOwner: boolean; scopes: string[] }>("adminLogin", {});
    const need = ["orders:read", "orders:confirm_paid", "dashboard:read", "settings:write"];
    const missing = !me.ok ? need : me.isOwner ? [] : need.filter((x) => !me.scopes.includes(x));
    if (missing.length > 0) {
      console.error(`[jobs] JOBS_API_KEY lacks scopes: ${missing.join(", ")}`);
      await notify("jobs-key-scopes", `定时任务用的密钥缺少权限：${missing.join("、")}。相关任务会一直失败，请在后台「系统 / 密钥」给这个密钥补上。`, 24 * 3600 * 1000);
    }
  } catch (e) {
    console.error("[jobs] scope check failed:", e);
  }
  // 地基 A: only this process reads Telegram (getUpdates), see core/telegram.ts
  markJobsProcess();
  console.log(`[jobs] started with ${JOBS.length} jobs; tick ${TICK_MS / 1000}s`);
  await tick();
  setInterval(() => {
    tick().catch((e) => console.error("[jobs] tick failed:", e));
  }, TICK_MS);
}

await main();
