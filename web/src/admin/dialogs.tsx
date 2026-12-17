// 后台自己的确认框和填写框（第 7 步收尾，交接清单「全后台检查」）：替掉浏览器的 window.confirm / window.prompt。
// confirmBox / promptBox 返回 Promise，所以调用的地方都要 await；对话框挂在后台外壳里（AdminShell 的 <DialogHost />），
// 没挂的页面（比如合作后台）还用浏览器的。一次只显示一个，排着队来。
import { useEffect, useState } from "react";
import { Button } from "./ui";

type Req =
  | { kind: "confirm"; message: string; resolve: (ok: boolean) => void }
  | { kind: "prompt"; message: string; initial: string; resolve: (v: string | null) => void };
let push: ((r: Req) => void) | null = null;

/** 「确定吗？」：点确定是 true */
export function confirmBox(message: string): Promise<boolean> {
  return new Promise((resolve) => {
    if (!push) { resolve(window.confirm(message)); return; }
    push({ kind: "confirm", message, resolve });
  });
}
/** 要写一句：点取消是 null */
export function promptBox(message: string, initial = ""): Promise<string | null> {
  return new Promise((resolve) => {
    if (!push) { resolve(window.prompt(message, initial)); return; }
    push({ kind: "prompt", message, initial, resolve });
  });
}

// 删除、作废、停用、退出、清除这类：确定按钮是红的
const DANGER = /删除|作废|停用|退出|清除|取消|扣|不发放|关掉|退出卡池|全部放行/;

export function DialogHost() {
  const [queue, setQueue] = useState<Req[]>([]);
  const [text, setText] = useState("");
  useEffect(() => {
    push = (r) => setQueue((q) => [...q, r]);
    return () => { push = null; };
  }, []);
  const cur = queue[0];
  useEffect(() => { setText(cur?.kind === "prompt" ? cur.initial : ""); }, [cur]);
  useEffect(() => {
    if (!cur) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") close(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });
  if (!cur) return null;
  function close(ok: boolean) {
    if (!cur) return;
    if (cur.kind === "confirm") cur.resolve(ok);
    else cur.resolve(ok ? text : null);
    setQueue((q) => q.slice(1));
  }
  const [title, ...rest] = cur.message.split(/\n/);
  return (
    <div className="adm-dialog-back" onClick={() => close(false)}>
      <div role="alertdialog" aria-modal="true" aria-label={title} className="adm-dialog adm-confirm" onClick={(e) => e.stopPropagation()}>
        <h2>{title}</h2>
        {rest.join("\n").trim() ? <div className="adm-dialog-body">{rest.join("\n").trim()}</div> : null}
        {cur.kind === "prompt" ? <input className="adm-input" aria-label={title} autoFocus value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && text.trim()) close(true); }} /> : null}
        <div className="adm-dialog-actions">
          <Button kind="outline" onClick={() => close(false)}>取消</Button>
          <Button kind={DANGER.test(cur.message) ? "danger" : "primary"} disabled={cur.kind === "prompt" && !text.trim()} onClick={() => close(true)}>确定</Button>
        </div>
      </div>
    </div>
  );
}
