import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../api";
import { PaymentCheck } from "../PaymentCheck";

type Provider = Awaited<ReturnType<typeof api.adminPaymentDirectory>>["providers"][number];
type Channel = "alipay" | "wxpay";
const title = (c: Channel) => (c === "alipay" ? "支付宝" : "微信支付");

export function PayConnect({ onProducts }: { onProducts: () => void }) {
  const client = useQueryClient();
  const q = useQuery({
    queryKey: ["shop-payment-directory"],
    queryFn: () => api.adminPaymentDirectory({}),
    retry: false,
  });
  const [message, setMessage] = useState("");
  const [stopping, setStopping] = useState(0);
  const [busy, setBusy] = useState(false);
  function refresh(msg: string) {
    setMessage(msg);
    for (const key of [
      "shop-payment-directory",
      "admin-pay-cards",
      "admin-payment-methods",
      "admin-instances",
      "admin-brief",
      "storefront",
      "admin-products",
    ])
      void client.invalidateQueries({ queryKey: [key] });
  }
  async function stop(methodId: number) {
    setBusy(true);
    try {
      const r = await api.adminPayConnect({ op: "disable", methodId });
      if (r.ok) {
        setStopping(0);
        refresh("已停止新收款。已发起的付款仍会核对到账。");
      } else setMessage(r.reason);
    } catch {
      setMessage("未确认停用结果，请刷新后查看。");
    } finally {
      setBusy(false);
    }
  }
  if (q.data && !q.data.ok) return null;
  return (
    <PaymentCheck>
      {(tab) => {
        if (q.isPending) return <p>正在读取本店的签约渠道…</p>;
        if (!q.data || q.isError)
          return (
            <button type="button" onClick={() => void q.refetch()}>
              未能读取签约渠道，重新加载
            </button>
          );
        const { providers, connections } = q.data;
        const list = providers.filter((g) => g.id !== "bbpay"); // BBpay 一键接入 stopped; the server no longer lists it either
        return (
          <>
            {message && <p role="status">{message}</p>}
            {connections.map((r) => (
              <div key={r.methodId} className="qpc-box">
                <div className="qpc-row">
                  <div>
                    <strong>
                      {r.name} · {r.specIds.length ? "已开启" : "暂停收款"}
                    </strong>
                    <p>
                      {r.recipient} · {r.specIds.length} 件适用商品
                    </p>
                  </div>
                  {stopping !== r.methodId ? (
                    <button type="button" onClick={() => setStopping(r.methodId)}>
                      停用
                    </button>
                  ) : (
                    <div className="qpc-row">
                      <span>停止新收款？</span>
                      <button type="button" disabled={busy} onClick={() => void stop(r.methodId)}>
                        确认停用
                      </button>
                      <button type="button" onClick={() => setStopping(0)}>
                        取消
                      </button>
                    </div>
                  )}
                </div>
                {r.provider === "bbpay" && (
                  <p>
                    BBpay 2027 年 1 月 18 日停止服务，1 月 11 日起本店不再用它收款。请换一种收款方式。{" "}
                    <a href="https://bbpay.uk/dashboard/qshop" target="_blank" rel="noreferrer">
                      在 BBpay 撤销授权 ↗
                    </a>
                  </p>
                )}
              </div>
            ))}
            {list.length ? (
              list.map((p) => <ProviderForm key={p.id} provider={p} tab={tab} refresh={refresh} />)
            ) : (
              <div className="qpc-row">
                <span>
                  本店暂无{tab === 2 ? "可接入的第三方网关" : "可直接申请的新渠道"}
                  。可先保存商品，准入条件请问收款机构。
                </span>
                <button type="button" onClick={onProducts}>
                  去商品页
                </button>
              </div>
            )}
          </>
        );
      }}
    </PaymentCheck>
  );
}

function ProviderForm({
  provider: p,
  tab,
  refresh,
}: {
  provider: Provider;
  tab: number;
  refresh: (msg: string) => void;
}) {
  const [channel, setChannel] = useState<Channel>(p.channels[0]!);
  const [pid, setPid] = useState("");
  const [secret, setSecret] = useState("");
  const [verified, setVerified] = useState<{ token: string; recipient: string } | null>(null);
  const [specIds, setSpecIds] = useState<number[]>([]);
  const [accepted, setAccepted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [show, setShow] = useState(false);
  function clear() {
    setAccepted(false);
    setVerified(null);
    setSpecIds([]);
    setPid("");
    setSecret("");
    setShow(false);
  }
  async function run(op: "bind" | "enable" | "cancel") {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const r = await api.adminPayConnect({
        op,
        provider: p.id,
        channel,
        ...(op === "bind"
          ? { pid: pid.trim(), secret: secret.trim() }
          : op === "enable"
            ? { token: verified?.token, specIds, accepted }
            : {}),
      });
      if (!r.ok) {
        setError(r.reason.replace(/^[a-z_]+:\s*/, ""));
        return;
      }
      if (op === "bind") setVerified({ token: r.token, recipient: r.recipient });
      else {
        if (op === "enable") refresh("已为所选商品开启" + title(channel) + "。");
        clear();
      }
    } catch {
      setError("没有收到确认，请刷新核对收款状态。");
    } finally {
      setSecret("");
      setBusy(false);
    }
  }
  return (
    <div className="qpc-box">
      <div className="qpc-row">
        <strong>{p.name}</strong>
        <span>{p.channels.map(title).join(" · ")}</span>
      </div>
      <p>{p.conditions}</p>
      <div className="qpc-links">
        <a href={p.terms} target="_blank" rel="noreferrer">
          查看协议、退款与投诉方式 ↗
        </a>
        <a href={p.apply} target="_blank" rel="noreferrer">
          到机构官网申请 ↗
        </a>
      </div>
      {!p.products.length ? (
        <p>请先保存商品并确认获批范围。申请进度以机构官网为准。</p>
      ) : !show && tab === 0 ? (
        <div>
          <button type="button" onClick={() => setShow(true)}>
            已签约，继续连接
          </button>
        </div>
      ) : verified ? (
        <>
          <div className="qpc-note">
            <strong>核对{title(channel)}收款方</strong>
            <p>
              {verified.recipient} · {p.domain}
            </p>
          </div>
          <fieldset>
            <legend>选择这次要开通的商品</legend>
            {p.products.map((s) => (
              <label key={s.id}>
                <input
                  type="checkbox"
                  checked={specIds.includes(s.id)}
                  onChange={(e) =>
                    setSpecIds(e.target.checked ? [...specIds, s.id] : specIds.filter((id) => id !== s.id))
                  }
                />{" "}
                {s.name}
              </label>
            ))}
          </fieldset>
          <label>
            <input type="checkbox" checked={accepted} onChange={(e) => setAccepted(e.target.checked)} />{" "}
            我已核对收款账户和协议，所选商品及本店网址均在签约范围内
          </label>
          <div>
            <button
              type="button"
              className="qpc-primary"
              disabled={busy || !accepted || !specIds.length}
              onClick={() => void run("enable")}
            >
              为 {specIds.length} 件商品开启{title(channel)}
            </button>
          </div>
        </>
      ) : (
        <>
          <div className="qpc-choices">
            <label>
              收款渠道
              <select disabled={busy} value={channel} onChange={(e) => setChannel(e.target.value as Channel)}>
                {p.channels.map((c) => (
                  <option key={c} value={c}>
                    {title(c)}
                  </option>
                ))}
              </select>
            </label>
            <label>
              商户号
              <input autoComplete="off" value={pid} onChange={(e) => setPid(e.target.value)} />
            </label>
            <label>
              商户密钥
              <input
                type="password"
                autoComplete="new-password"
                value={secret}
                onChange={(e) => setSecret(e.target.value)}
              />
            </label>
          </div>
          <div>
            <button
              type="button"
              className="qpc-primary"
              disabled={busy || !pid || !secret}
              onClick={() => void run("bind")}
            >
              验证正式账户
            </button>
          </div>
        </>
      )}
      {verified && (
        <div>
          <button type="button" disabled={busy} onClick={() => void run("cancel")}>
            取消本次连接
          </button>
        </div>
      )}
      {busy && <p role="status">正在核对，请稍候…</p>}
      {error && (
        <p className="qpc-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
