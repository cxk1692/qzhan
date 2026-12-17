// 风控页最上面的「紧急停止」（后台重整第 7 步，方案页「风控页最上面一个紧急停止按钮」）：现在开着还是停着、一个按钮。
// 停哪一档、验证码、恢复前的检查都在原来的紧急停止页（BreakerAdmin，菜单里不再单列，从这里进）。
import { useQuery } from "@tanstack/react-query";
import { api } from "../api";
import { Badge, Button, Panel } from "./ui";
import { orderTime } from "./orderWords";

export function StopCard({ onOpen }: { onOpen: () => void }) {
  const q = useQuery({ queryKey: ["admin-breaker"], queryFn: () => api.adminBreakerOverview({}), refetchInterval: 30_000 });
  const d = q.data?.ok ? q.data : null;
  const stopped = !!d && d.level > 0;
  return (
    <Panel className="adm-stop" aria-label="紧急停止">
      <div className="adm-stop-top">
        <div className="adm-pay-title"><b>紧急停止</b>{d ? stopped ? <Badge tone="bad">{d.levelName.replace(/^\d（|）$/g, "")}</Badge> : <Badge tone="ok">正常营业</Badge> : null}</div>
        {stopped
          ? <Button kind="primary" onClick={onOpen}>去恢复</Button>
          : <Button kind="danger" onClick={onOpen}>紧急停止</Button>}
      </div>
      <p className="adm-pay-about">
        {stopped
          ? `${d!.levelAt ? `${orderTime(d!.levelAt)} ` : ""}停的${d!.levelReason ? `，原因：${d!.levelReason}` : ""}。查清楚以后点「去恢复」，一次恢复一档，要验证器的码。`
          : "出事时先停下来：被人刷单、货源出问题、收款对不上。可以只停接单，也可以连发货一起停；停了以后要用验证器才能恢复。"}
      </p>
      {d && (d.pendingHits.length > 0 || d.queueCount > 0) ? <p className="adm-pay-about">{d.queueCount > 0 ? `${d.queueCount} 单付了钱、停住没发货。` : ""}{d.pendingHits.length > 0 ? `${d.pendingHits.length} 条自动停的规则在等执行。` : ""}点「{stopped ? "去恢复" : "紧急停止"}」进去看。</p> : null}
    </Panel>
  );
}
