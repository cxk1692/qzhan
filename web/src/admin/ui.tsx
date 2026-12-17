// 后台组件（后台重整第 2 步下半，2026-11-02，交接清单「组件」）：全后台共用一套，颜色全走 theme.css 的 --adm-* 变量，
// 曜石黑和瓷白都对。每页重做时（第 3 步起）用这些，不再写死金色、bg-white/[0.04] 这类类名。样式在 theme.css 的 `.adm-ui` 段。
import { useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from "react";

/** 玻璃面板 */
export function Panel({ children, className = "", as: Tag = "section", ...rest }: { children: ReactNode; className?: string; as?: "section" | "div"; "aria-label"?: string }) {
  return <Tag className={`adm-panel ${className}`} {...rest}>{children}</Tag>;
}

/** 面板标题：左边一句，右边可放小字或按钮 */
export function PanelHead({ title, aside }: { title: ReactNode; aside?: ReactNode }) {
  return (
    <div className="adm-panel-head">
      <h2>{title}</h2>
      {aside ? <span className="adm-panel-aside">{aside}</span> : null}
    </div>
  );
}

type ButtonKind = "primary" | "outline" | "text" | "danger";
/** 按钮：每页一个主按钮（金色 / 瓷白里是黑色），其余用描边或文字按钮；危险操作用 danger */
export function Button({ kind = "outline", size = "md", className = "", children, ...rest }: { kind?: ButtonKind; size?: "sm" | "md" } & ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button type="button" className={`adm-b jelly-press ${className}`} data-kind={kind} data-size={size} {...rest}>{children}</button>;
}

/** 金额：¥ 和小数缩小一号，数字细体、等宽。fen 是整数分。 */
export function Money({ fen, size = "md", sign = false }: { fen: number; size?: "xl" | "lg" | "md"; sign?: boolean }) {
  const neg = fen < 0;
  const abs = Math.abs(Math.round(fen));
  const int = Math.floor(abs / 100).toLocaleString("en-US");
  const dec = String(abs % 100).padStart(2, "0");
  return (
    <span className="adm-money" data-size={size}>
      {neg ? "−" : sign ? "+" : ""}<span className="adm-money-cur">¥</span>{int}<span className="adm-money-dec">.{dec}</span>
    </span>
  );
}

/** 小指标：标签、数字、一句补充 */
export function Stat({ label, value, sub }: { label: ReactNode; value: ReactNode; sub?: ReactNode }) {
  return (
    <div className="adm-stat">
      <span className="adm-stat-label">{label}</span>
      <span className="adm-stat-value">{value}</span>
      {sub ? <span className="adm-stat-sub">{sub}</span> : null}
    </div>
  );
}

/** 空页面：一句话 + 一个按钮 */
export function EmptyState({ text, action }: { text: ReactNode; action?: { label: string; onClick: () => void } }) {
  return (
    <div className="adm-empty">
      <p>{text}</p>
      {action ? <Button kind="primary" onClick={action.onClick}>{action.label}</Button> : null}
    </div>
  );
}

/** 折叠的「更多设置」：不常用的放这里 */
export function MoreSettings({ title = "更多设置", children, defaultOpen = false }: { title?: string; children: ReactNode; defaultOpen?: boolean }) {
  return (
    <details className="adm-moreset" open={defaultOpen}>
      <summary>{title}</summary>
      <div className="adm-moreset-body">{children}</div>
    </details>
  );
}

type Tone = "ok" | "warn" | "bad" | "gold" | "plain";
/** 小标签 */
export function Badge({ tone = "plain", children }: { tone?: Tone; children: ReactNode }) {
  return <span className="adm-pill" data-tone={tone}>{children}</span>;
}

/** 开关 */
export function Toggle({ checked, onChange, label, disabled }: { checked: boolean; onChange: (next: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={label} disabled={disabled} onClick={() => onChange(!checked)} className="adm-toggle" data-on={checked ? "true" : "false"}>
      <span className="adm-toggle-knob" aria-hidden="true" />
    </button>
  );
}

/** 单选卡片（「怎么发货」这类） */
export function RadioCards<T extends string>({ options, value, onChange, name }: { options: { value: T; label: string; hint?: string; disabled?: boolean }[]; value: T; onChange: (v: T) => void; name: string }) {
  return (
    <div className="adm-radios" role="radiogroup" aria-label={name}>
      {options.map((o) => (
        <button key={o.value} type="button" role="radio" aria-checked={value === o.value} disabled={o.disabled} onClick={() => onChange(o.value)} className="adm-radio jelly-press" data-on={value === o.value ? "true" : "false"}>
          <span className="adm-radio-dot" aria-hidden="true" />
          <span className="adm-radio-text"><span>{o.label}</span>{o.hint ? <small>{o.hint}</small> : null}</span>
        </button>
      ))}
    </div>
  );
}

/** 表单一行：标签、输入、说明 */
export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: (id: string) => ReactNode }) {
  const id = useId();
  return (
    <div className="adm-field">
      <label htmlFor={id}>{label}</label>
      {children(id)}
      {hint ? <p className="adm-field-hint">{hint}</p> : null}
    </div>
  );
}

/** 危险操作的确认框：写清后果、能不能撤回 */
export function ConfirmDialog({ open, title, consequence, reversible, confirmLabel = "确定", danger = false, busy = false, onConfirm, onCancel }: {
  open: boolean; title: string; consequence: ReactNode; reversible: boolean; confirmLabel?: string; danger?: boolean; busy?: boolean;
  onConfirm: () => void; onCancel: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    ref.current?.querySelector<HTMLButtonElement>("button[data-cancel]")?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onCancel(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onCancel]);
  if (!open) return null;
  return (
    <div className="adm-dialog-back" onClick={onCancel}>
      <div ref={ref} role="alertdialog" aria-modal="true" aria-label={title} className="adm-dialog" onClick={(e) => e.stopPropagation()}>
        <h2>{title}</h2>
        <div className="adm-dialog-body">{consequence}</div>
        <p className="adm-dialog-undo" data-tone={reversible ? "ok" : "bad"}>{reversible ? "之后还能改回来。" : "做了就撤不回来。"}</p>
        <div className="adm-dialog-actions">
          <Button kind="outline" data-cancel onClick={onCancel}>取消</Button>
          <Button kind={danger ? "danger" : "primary"} disabled={busy} onClick={onConfirm}>{busy ? "处理中…" : confirmLabel}</Button>
        </div>
      </div>
    </div>
  );
}

export type AskField = { key: string; label: string; placeholder?: string; numeric?: boolean };
export type Ask = { title: string; consequence: ReactNode; confirmLabel: string; danger?: boolean; reversible?: boolean; fields?: AskField[]; run: (values: Record<string, string>) => void };
/** 要写一两句的确认框（原来的浏览器 prompt）：每一格都要填才能点确定（第 7 步收尾） */
export function AskDialog({ ask, onClose }: { ask: Ask | null; onClose: () => void }) {
  const [values, setValues] = useState<Record<string, string>>({});
  useEffect(() => { setValues({}); }, [ask]);
  if (!ask) return null;
  const ready = (ask.fields ?? []).every((f) => (values[f.key] ?? "").trim());
  return (
    <div className="adm-dialog-back" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label={ask.title} className="adm-dialog adm-confirm" onClick={(e) => e.stopPropagation()}>
        <h2>{ask.title}</h2>
        <div className="adm-dialog-body">{ask.consequence}</div>
        {(ask.fields ?? []).map((f) => (
          <Field key={f.key} label={f.label}>{(id) => <input id={id} className="adm-input" inputMode={f.numeric ? "decimal" : undefined} placeholder={f.placeholder} value={values[f.key] ?? ""} onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))} />}</Field>
        ))}
        {ask.reversible === undefined ? null : <p className="adm-dialog-undo" data-tone={ask.reversible ? "ok" : "bad"}>{ask.reversible ? "之后还能改回来。" : "做了就撤不回来。"}</p>}
        <div className="adm-dialog-actions">
          <Button kind="outline" onClick={onClose}>取消</Button>
          <Button kind={ask.danger ? "danger" : "primary"} disabled={!ready} onClick={() => { const v = values; onClose(); ask.run(v); }}>{ask.confirmLabel}</Button>
        </div>
      </div>
    </div>
  );
}

/** 加载时的骨架占位（不转圈） */
export function Skeleton({ lines = 3, tall = false }: { lines?: number; tall?: boolean }) {
  return <div className="adm-skel" aria-busy="true" aria-label="正在加载">{Array.from({ length: lines }, (_, i) => <span key={i} data-tall={tall && i === 0 ? "true" : "false"} />)}</div>;
}

/** 进度条（0–1） */
export function ProgressBar({ value, label }: { value: number; label?: string }) {
  const pct = Math.max(0, Math.min(1, value)) * 100;
  return <div className="adm-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct)} aria-label={label}><i style={{ width: `${pct}%` }} /></div>;
}

// ── 流程图和分步──
// 一页顶上一条：这件事分几步、现在在哪一步、哪一步要你动手。橙色 = 要你动手，蓝色 = 系统自动做，绿色 = 做完了。
// 样式在 theme.css 最后的「店主后台更简单」段。

/** 去后台的另一页（Admin.tsx 听 sa-admin-goto；不是后台页的名字会被忽略） */
export function goAdmin(page: string): void {
  window.dispatchEvent(new CustomEvent("sa-admin-goto", { detail: page }));
}

export type FlowState = "done" | "on" | "you" | "auto";
export type FlowStep = { label: ReactNode; hint?: ReactNode; state?: FlowState };
const FLOW_WORD: Record<FlowState, string> = { done: "做完了", on: "现在这一步", you: "要你动手", auto: "系统自动做" };

/** 页顶的流程图。name 是这条流程的名字（读屏用，也显示在最左边）。 */
export function FlowSteps({ name, steps, legend = false, className = "" }: { name: string; steps: FlowStep[]; legend?: boolean; className?: string }) {
  return (
    <div className={`adm-flow-wrap ${className}`}>
      <ol className="adm-flow" aria-label={`${name}：${steps.length} 步`}>
        <li className="adm-flow-name" aria-hidden="true">{name}</li>
        {steps.map((s, i) => (
          <li key={i} className="adm-flow-step" data-state={s.state ?? "todo"}>
            <i aria-hidden="true">{s.state === "done" ? "✓" : i + 1}</i>
            <span>
              <b>{s.label}</b>
              {s.hint ? <small>{s.hint}</small> : null}
              {s.state ? <span className="sr-only">（{FLOW_WORD[s.state]}）</span> : null}
            </span>
          </li>
        ))}
      </ol>
      {legend ? <FlowLegend /> : null}
    </div>
  );
}

/** 橙色、蓝色各是什么意思 */
export function FlowLegend() {
  return (
    <p className="adm-flow-legend" aria-hidden="true">
      <span data-state="you"><i />橙色 = 要你动手</span>
      <span data-state="auto"><i />蓝色 = 系统自动做</span>
    </p>
  );
}

/** 卡片里的小流程：顾客付款 › 你点确认到账 › 自动发货 */
export function MiniFlow({ steps }: { steps: { text: string; state?: "you" | "auto" }[] }) {
  return (
    <p className="adm-miniflow" aria-label={steps.map((s) => s.text + (s.state === "you" ? "（要你动手）" : s.state === "auto" ? "（系统自动做）" : "")).join("，然后")}>
      {steps.map((s, i) => (
        <span key={i} aria-hidden="true" className="adm-miniflow-item">
          {i ? <em>›</em> : null}
          <span data-state={s.state ?? "plain"}>{s.text}</span>
        </span>
      ))}
    </p>
  );
}

/** 大一点的单选卡片：上面一条小流程（橙色 = 要你动手，蓝色 = 系统自动做），下面名字和一句话。上架商品「东西怎么给他」用 */
export function ChoiceCards<T extends string>({ options, value, onChange, name }: {
  options: { value: T; label: string; hint?: string; tag?: string; flow?: { text: string; state?: "you" | "auto" }[]; disabled?: boolean }[];
  value: T; onChange: (v: T) => void; name: string;
}) {
  return (
    <div className="adm-choices" role="radiogroup" aria-label={name}>
      {options.map((o) => (
        <button key={o.value} type="button" role="radio" aria-checked={value === o.value} disabled={o.disabled} onClick={() => onChange(o.value)} className="adm-choice jelly-press" data-on={value === o.value ? "true" : "false"}>
          <span className="adm-radio-dot" aria-hidden="true" />
          {o.flow ? (
            <span className="adm-choice-flow" aria-hidden="true">
              {o.flow.map((f, i) => <span key={i} className="adm-miniflow-item"><span data-state={f.state ?? "plain"}>{f.text}</span>{i < o.flow!.length - 1 ? <em>›</em> : null}</span>)}
            </span>
          ) : null}
          <span className="adm-choice-name"><b>{o.label}</b>{o.tag ? <em>{o.tag}</em> : null}</span>
          {o.hint ? <small>{o.hint}</small> : null}
        </button>
      ))}
    </div>
  );
}

/** 页面标题：一句大白话说这页干什么 */
export function PageLead({ title, children, aside }: { title: ReactNode; children?: ReactNode; aside?: ReactNode }) {
  return (
    <header className="adm-lead">
      <div>
        <h1>{title}</h1>
        {children ? <p>{children}</p> : null}
      </div>
      {aside ? <div className="adm-lead-aside">{aside}</div> : null}
    </header>
  );
}

/** 带圈数字的一节：① 卖什么、卖多少钱 */
export function NumSection({ n, title, note, children, dim = false }: { n: number; title: ReactNode; note?: ReactNode; children: ReactNode; dim?: boolean }) {
  return (
    <section className="adm-panel adm-num" data-dim={dim ? "true" : "false"}>
      <div className="adm-num-head">
        <i aria-hidden="true">{n}</i>
        <h2><span className="sr-only">第 {n} 步：</span>{title}</h2>
        {note ? <span>{note}</span> : null}
      </div>
      {children}
    </section>
  );
}

/** 「这些词是什么意思」：一页里用到的词，一句话一个 */
export function WordList({ title = "这些词是什么意思", words }: { title?: string; words: [string, ReactNode][] }) {
  return (
    <aside className="adm-panel adm-words" aria-label={title}>
      <h2>{title}</h2>
      <dl>
        {words.map(([w, d]) => <div key={w}><dt>{w}</dt><dd>{d}</dd></div>)}
      </dl>
    </aside>
  );
}
