// 熔断时的中性提示条（L3，phase5-breaker.md，清单 A 第 9 条）：档位 ≥ 1 时在前台和合作后台顶部显示。
// 文字在「网站文字」里可改（breaker.notice / breaker.agent_notice，中英两版）；不出现「攻击」「漏洞」「安全检查」。
import { useQuery } from "@tanstack/react-query";
import { api } from "./api";

export function SiteNotice({ t, partner }: { t: (key: string, fallback: string) => string; partner: boolean }) {
  const q = useQuery({ queryKey: ["site-notice"], queryFn: () => api.getSiteNotice({}), refetchInterval: 60_000, retry: false });
  const level = q.data?.level ?? 0;
  if (level < 1) return null;
  const text = partner ? t("breaker.agent_notice", "平台临时维护") : t("breaker.notice", "系统临时维护，暂停下单。已付款的订单不受影响，恢复后自动发货并邮件通知。");
  return (
    // fixed over the top navigation (which is fixed too): only shown during an incident
    <div role="status" className="fixed inset-x-0 top-0 z-[60] px-4 py-1.5 text-center text-[12.5px] font-bold leading-snug" style={{ background: "#ffcc00", color: "#1c1c1a" }}>
      {text}
    </div>
  );
}
