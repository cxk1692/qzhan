// 2026-10-25 (0191): the agent application form asks 「是否接受合作门槛金额」
// (wording: 成为合作伙伴有门槛金额（不是免费的），具体金额审核时会告诉你。你是否接受？ — no amounts shown). Covered here:
//   1. the answer is required on new applications (missing or unknown → threshold_required, nothing stored)
//   2. 接受 / 暂不接受 are stored on agent_applications.threshold_answer
//   3. both admin lists (adminListAgents → 申请审核, adminListAgentApplications) return it;
//      applications from before the question show null (旧申请未填)
import { afterAll, beforeAll, expect, test } from "bun:test";
import { OWNER_KEY, startServer, uniqueEmail, type TestServer } from "./helpers";

let s: TestServer;
let ipSeq = 10;
const freshIp = () => `203.0.113.${ipSeq++}`;

beforeAll(async () => { s = await startServer(); }, 120_000);
afterAll(async () => { await s?.stop(); });

async function submit(over: Record<string, unknown> = {}): Promise<any> {
  const email = uniqueEmail();
  const args = { applicantName: "王五", email, emailConfirm: email, contact: "@wangwu", contactType: "twitter", channelText: "推特 1 万粉丝，主要发 AI 工具教程", agreementAccepted: true, ...over };
  const res = await fetch(`${s.url}/actions`, { method: "POST", headers: { "content-type": "application/json", "x-real-ip": freshIp() }, body: JSON.stringify({ action: "submitAgentApplication", args }) });
  const body: any = await res.json();
  if (!res.ok) throw new Error(`HTTP ${res.status} ${JSON.stringify(body)}`);
  return { ...body.data, email };
}
const count = (email: string) => (s.db.query("SELECT COUNT(*) n FROM agent_applications WHERE email = ?").get(email) as any).n;

test("the threshold answer is required: missing, empty or unknown is refused with a Chinese reason", async () => {
  for (const over of [{}, { thresholdAnswer: "" }, { thresholdAnswer: "maybe" }]) {
    const r = await submit(over);
    expect(r.ok).toBe(false);
    expect(r.reason).toBe("threshold_required: 请选择是否接受合作门槛金额（接受 / 暂不接受）");
    expect(count(r.email)).toBe(0);
  }
});

test("接受 and 暂不接受 are stored with the application", async () => {
  const a = await submit({ thresholdAnswer: "accept" });
  const d = await submit({ thresholdAnswer: "decline" });
  expect(a.ok).toBe(true);
  expect(d.ok).toBe(true);
  const ans = (id: string) => (s.db.query("SELECT threshold_answer t FROM agent_applications WHERE id = ?").get(id) as any).t;
  expect(ans(a.applicationId)).toBe("accept");
  expect(ans(d.applicationId)).toBe("decline");
});

test("the admin review lists show the answer; old applications show null", async () => {
  const a = await submit({ thresholdAnswer: "accept" });
  const d = await submit({ thresholdAnswer: "decline" });
  const t = Date.now();
  s.db.query("INSERT INTO agent_applications (id, applicant_name, email, contact, status, created_at, updated_at) VALUES ('APP-OLD-THRESHOLD', '旧申请人', ?, '', 'pending', ?, ?)").run(uniqueEmail(), t, t);
  const review = await s.call("adminListAgents", { apiKey: OWNER_KEY });
  expect(review.ok).toBe(true);
  const list = await s.call("adminListAgentApplications", { apiKey: OWNER_KEY, limit: 500 });
  expect(list.ok).toBe(true);
  for (const apps of [review.applications, list.applications]) {
    const by = (id: string) => apps.find((x: any) => x.id === id);
    expect(by(a.applicationId).thresholdAnswer).toBe("accept");
    expect(by(d.applicationId).thresholdAnswer).toBe("decline");
    expect(by("APP-OLD-THRESHOLD").thresholdAnswer).toBeNull();
  }
});
