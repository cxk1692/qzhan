// 单店版: on the owner's own server the 禁售词 and 防代付 are the owner's
// own settings (a hosted shop gets both from the 总控台). Shown on 「风控」 only in 单店版.
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../api";
import { Button, Panel, PanelHead, Toggle } from "./ui";

const plain = (r: string) => r.replace(/^[a-z_]+:\s*/, "");

export function SelfRulesCard() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["admin-plan"], queryFn: () => api.adminPlanStatus({}), staleTime: 60_000 });
  const rules = q.data?.ok ? q.data.selfRules : undefined;
  const [draft, setDraft] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  if (!rules) return null;
  const words = draft ?? rules.words.join("\n");
  const save = async (key: string, value: string, done: string) => {
    setBusy(true);
    setMsg(null);
    try {
      const r = await api.adminUpdateSetting({ key, value });
      setMsg(r.ok ? { ok: true, text: done } : { ok: false, text: plain(r.reason) });
      if (r.ok) {
        setDraft(null);
        await qc.invalidateQueries({ queryKey: ["admin-plan"] });
      }
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Panel aria-label="禁售词">
        <PanelHead title="禁售词" aside={`${rules.words.length} 个`} />
        <p className="adm-pay-about">商品名、介绍或店铺简介里有这些词，就不能上架。一行一个，你可以加、可以删；全部删掉就是不检查。默认放的是最容易惹麻烦的几类（AI 反代、破甲、接码、社工库、跑分）。卖什么、不卖什么由你自己决定，也由你自己负责。</p>
        <textarea className="adm-input mt-2 w-full" aria-label="禁售词，一行一个" rows={6} value={words} onChange={(e) => setDraft(e.target.value)} />
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <Button kind="primary" disabled={busy || draft === null} onClick={() => void save("shop_blocked_words", words, "禁售词已保存，商品马上按新的词检查")}>保存禁售词</Button>
          {draft !== null ? <Button kind="text" disabled={busy} onClick={() => setDraft(null)}>不改了</Button> : null}
        </div>
      </Panel>
      <Panel aria-label="防代付">
        <PanelHead title="防代付：下单和付款要同一个网络" />
        <p className="adm-pay-about">打开时，顾客要在下单时用的网络里去付款（扫码收款和支付回调不受影响）。这样骗子很难拿别人的单子找人代付。默认打开，觉得碍事可以关掉。</p>
        <label className="adm-contacts-show mt-2">
          <Toggle checked={rules.payIpCheck} disabled={busy} onChange={(on) => void save("pay_ip_check", on ? "1" : "0", on ? "防代付已打开" : "防代付已关掉")} label="防代付" />
          <span>{rules.payIpCheck ? "开着" : "关着"}</span>
        </label>
      </Panel>
      {msg ? <p role="status" aria-live="polite" className="adm-prod-msg" data-ok={msg.ok ? "true" : "false"}>{msg.text}</p> : null}
    </>
  );
}
