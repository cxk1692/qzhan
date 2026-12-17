// 定时任务页：查看每个任务的状态和最近运行记录，开关任务、立即运行、复位 USDT 熔断。
// 频率修改等完整管理功能在阶段 4 后台重构时补齐。
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";

const STATUS_LABEL: Record<string, { text: string; cls: string }> = {
  ok: { text: "正常", cls: "bg-emerald-500/15 text-emerald-300" },
  noop: { text: "无事", cls: "bg-white/10 text-white/60" },
  warn: { text: "需关注", cls: "bg-amber-500/15 text-amber-300" },
  error: { text: "出错", cls: "bg-red-500/15 text-red-300" },
  running: { text: "运行中", cls: "bg-sky-500/15 text-sky-300" },
  "": { text: "未运行", cls: "bg-white/10 text-white/50" },
};

function Badge({ status }: { status: string }) {
  const s = STATUS_LABEL[status] ?? { text: status, cls: "bg-white/10 text-white/60" };
  return <span className={`inline-block rounded-full px-2 py-0.5 text-xs ${s.cls}`}>{s.text}</span>;
}

function fmt(ts: number | null | undefined): string {
  if (!ts) return "—";
  return new Date(ts).toLocaleString("zh-CN", { hour12: false, month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
}

function every(schedule: string, intervalSec: number): string {
  try {
    const s = JSON.parse(schedule) as { kind: string; dow?: number; hour?: number; minute?: number };
    if (s.kind === "weekly") {
      const day = ["日", "一", "二", "三", "四", "五", "六"][s.dow ?? 0];
      return `每周${day} ${String(s.hour ?? 0).padStart(2, "0")}:${String(s.minute ?? 0).padStart(2, "0")}（伦敦时间）`;
    }
  } catch {
    /* fall through */
  }
  return intervalSec >= 3600 ? `每 ${intervalSec / 3600} 小时` : `每 ${Math.round(intervalSec / 60)} 分钟`;
}

export function JobsAdmin() {
  const qc = useQueryClient();
  const [selected, setSelected] = useState<string>("");
  const [message, setMessage] = useState("");

  const q = useQuery({
    queryKey: ["adminListJobs", selected],
    queryFn: () => api.adminListJobs({ runsLimit: 30, jobKey: selected || undefined }),
    refetchInterval: 15_000,
  });

  const done = (r: { ok: boolean; reason: string }, okText: string) => {
    setMessage(r.ok ? okText : `操作失败：${r.reason}`);
    qc.invalidateQueries({ queryKey: ["adminListJobs"] });
  };

  const toggle = useMutation({
    mutationFn: (v: { key: string; enabled: boolean }) => api.adminUpdateJob(v),
    onSuccess: (r, v) => done(r, v.enabled ? "已开启" : "已关闭"),
  });
  const runNow = useMutation({
    mutationFn: (key: string) => api.adminRunJobNow({ key }),
    onSuccess: (r) => done(r, "已排队，15 秒内开始运行"),
  });
  const resetBreaker = useMutation({
    mutationFn: () => api.adminResetUsdtPatrolBreaker({ secondConfirm: true }),
    onSuccess: (r) => done(r, "USDT 熔断已复位"),
  });
  const resetWatchdog = useMutation({
    mutationFn: () => api.adminResetSuperWatchdogBreaker({}),
    onSuccess: (r) => done(r, "安全熔断已复位，排队的单 5 分钟内自动继续"),
  });

  const d = q.data;
  if (q.isLoading) return <div className="p-6 text-white/60">加载中…</div>;
  if (!d?.ok) return <div className="p-6 text-red-300">读取失败：{d?.reason ?? String(q.error ?? "")}</div>;

  return (
    <div className="space-y-6">
      <div>
        <h2 className="font-display text-[26px] font-black text-white">自动任务</h2>
        <p className="mt-1 text-sm text-white/60">这些任务由服务器上的独立进程运行，替代原来 Muse 上的定时任务。每 15 秒自动刷新。</p>
      </div>

      {message && <div className="rounded-lg border border-white/10 bg-white/5 px-4 py-2 text-sm text-white/80">{message}</div>}

      {d.watchdogBreaker?.tripped && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-3">
          <div className="text-sm text-amber-200">
            安全熔断已触发（{d.watchdogBreaker.reason || "巡检连续发现异常"}）：所有自动花钱的操作都停了，包括 GPT 自动代充。先在「异常」里看过原因，确认没问题再复位。
          </div>
          <button
            type="button"
            className="rounded-lg bg-amber-500 px-3 py-1.5 text-sm font-medium text-black disabled:opacity-50"
            disabled={resetWatchdog.isPending}
            onClick={() => window.confirm("确认已经检查过异常原因，要复位安全熔断吗？") && resetWatchdog.mutate()}
          >
            复位安全熔断
          </button>
        </div>
      )}

      {d.usdtBreaker.tripped && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-3">
          <div className="text-sm text-amber-200">
            USDT 自动核验已熔断（{d.usdtBreaker.reason}，{fmt(d.usdtBreaker.trippedAt)}），当前只读不确认。检查异常原因后再复位。
          </div>
          <button
            type="button"
            className="rounded-lg bg-amber-500 px-3 py-1.5 text-sm font-medium text-black disabled:opacity-50"
            disabled={resetBreaker.isPending}
            onClick={() => window.confirm("确认已经检查过异常原因，要复位 USDT 熔断吗？") && resetBreaker.mutate()}
          >
            复位熔断
          </button>
        </div>
      )}

      <div className="overflow-x-auto rounded-xl border border-white/10">
        <table className="w-full min-w-[720px] text-sm">
          <thead className="bg-white/5 text-left text-white/60">
            <tr>
              <th className="px-4 py-2 font-medium">任务</th>
              <th className="px-4 py-2 font-medium">频率</th>
              <th className="px-4 py-2 font-medium">最近运行</th>
              <th className="px-4 py-2 font-medium">结果</th>
              <th className="px-4 py-2 font-medium">开关</th>
              <th className="px-4 py-2 font-medium" />
            </tr>
          </thead>
          <tbody>
            {d.jobs.length === 0 && (
              <tr>
                <td colSpan={6} className="px-4 py-6 text-center text-white/50">任务进程还没启动过（服务器上的 aiqq-jobs 服务）。</td>
              </tr>
            )}
            {d.jobs.map((j) => (
              <tr key={j.key} className={`border-t border-white/5 ${selected === j.key ? "bg-white/5" : ""}`}>
                <td className="px-4 py-3">
                  <button type="button" className="text-left text-white hover:underline" onClick={() => setSelected(selected === j.key ? "" : j.key)}>
                    {j.title}
                  </button>
                  {j.consecutiveFailures >= 3 && <div className="text-xs text-red-300">连续失败 {j.consecutiveFailures} 次</div>}
                </td>
                <td className="px-4 py-3 text-white/70">{every(j.schedule, j.intervalSec)}</td>
                <td className="px-4 py-3 text-white/70">{fmt(j.lastStartedAt)}</td>
                <td className="px-4 py-3">
                  <Badge status={j.runRequested ? "running" : j.lastStatus} />
                  <div className="mt-1 max-w-xs truncate text-xs text-white/50" title={j.lastSummary}>{j.lastSummary}</div>
                </td>
                <td className="px-4 py-3">
                  <button
                    type="button"
                    role="switch"
                    aria-checked={j.enabled}
                    aria-label={`${j.title}开关`}
                    disabled={toggle.isPending}
                    onClick={() => window.confirm(`${j.enabled ? "关闭" : "开启"}「${j.title}」？`) && toggle.mutate({ key: j.key, enabled: !j.enabled })}
                    className={`relative h-6 w-11 rounded-full transition-colors ${j.enabled ? "bg-[#c9a227]" : "bg-white/20"}`}
                  >
                    <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white transition-all ${j.enabled ? "left-[22px]" : "left-0.5"}`} />
                  </button>
                </td>
                <td className="px-4 py-3 text-right">
                  <button
                    type="button"
                    className="rounded-lg border border-white/15 px-3 py-1 text-xs text-white/80 hover:bg-white/10 disabled:opacity-50"
                    disabled={runNow.isPending || j.runRequested}
                    onClick={() => runNow.mutate(j.key)}
                  >
                    立即运行
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div>
        <h3 className="mb-2 text-sm font-medium text-white/80">{selected ? "该任务最近运行" : "最近运行记录"}</h3>
        <div className="divide-y divide-white/5 rounded-xl border border-white/10">
          {d.runs.length === 0 && <div className="px-4 py-4 text-sm text-white/50">暂无记录</div>}
          {d.runs.map((r) => (
            <div key={r.id} className="flex flex-wrap items-start gap-3 px-4 py-2 text-sm">
              <span className="w-24 shrink-0 text-white/50">{fmt(r.startedAt)}</span>
              <Badge status={r.status} />
              <span className="text-white/50">{d.jobs.find((j) => j.key === r.jobKey)?.title ?? r.jobKey}</span>
              <span className="min-w-0 flex-1 break-words text-white/80">{r.summary}</span>
            </div>
          ))}
        </div>
      </div>

      {d.alerts.length > 0 && (
        <div>
          <h3 className="mb-2 text-sm font-medium text-white/80">最近发出的提醒</h3>
          <div className="divide-y divide-white/5 rounded-xl border border-white/10">
            {d.alerts.map((a, i) => (
              <div key={`${a.at}-${i}`} className="flex gap-3 px-4 py-2 text-sm">
                <span className="w-24 shrink-0 text-white/50">{fmt(a.at)}</span>
                <span className="whitespace-pre-wrap text-white/80">{a.text}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
