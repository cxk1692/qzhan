// 每次推送都跑的检查（.github/workflows/scan.yml）：仓库里不能有真钥匙、服务器的公网地址，和维护者登记的禁止词。
//   bun scripts/forbidden-scan.ts
// 禁止词清单本身不放进仓库（放进来就等于公开了）：维护者把它存在仓库的 Actions secret QZHAN_FORBIDDEN 里，
// 一行一个正则（/规则/i = 不分大小写）。日志里只写「哪个文件、第几行、第几条」，不写碰到的原文，也不写那条规则。
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const KEYS: [string, RegExp][] = [
  ["真钥匙（Stripe）", /\b(?:sk|rk)_live_[0-9A-Za-z]{10,}/],
  ["真钥匙（Stripe webhook）", /\bwhsec_[0-9A-Za-z]{24,}/],
  ["真钥匙（GitHub）", /\b(?:ghp|gho|ghs|ghu|github_pat)_[0-9A-Za-z_]{20,}/],
  ["真钥匙（Slack）", /\bxox[abprs]-[0-9A-Za-z-]{10,}/],
  ["真钥匙（AWS）", /\bAKIA[0-9A-Z]{16}\b/],
  ["真钥匙（Anthropic）", /\bsk-ant-[0-9A-Za-z_-]{20,}/],
  ["私钥", /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/],
];
const IPV4 = /\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b/g;
/** 文档用的、内网的、Cloudflare 公布的网段（server/src/client_ip.ts 用到）、常见公共 DNS */
const CF = ["173.245.48.0/20", "103.21.244.0/22", "103.22.200.0/22", "103.31.4.0/22", "141.101.64.0/18", "108.162.192.0/18", "190.93.240.0/20",
  "188.114.96.0/20", "197.234.240.0/22", "198.41.128.0/17", "162.158.0.0/15", "104.16.0.0/13", "104.24.0.0/14", "172.64.0.0/13", "131.0.72.0/22"];
const toInt = (ip: string) => ip.split(".").reduce((s, x) => s * 256 + Number(x), 0);
export function ipOk(ip: string): boolean {
  const [a, b, c] = ip.split(".").map(Number) as [number, number, number];
  if (a === 10 || a === 127 || a === 0 || a >= 224) return true;
  if ((a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127)) return true;
  if ((a === 192 && b === 0 && c === 2) || (a === 198 && b === 51 && c === 100) || (a === 203 && b === 0 && c === 113) || (a === 198 && (b === 18 || b === 19))) return true;
  if (["1.1.1.1", "1.0.0.1", "8.8.8.8", "8.8.4.4", "9.9.9.9", "93.184.216.34"].includes(ip)) return true;
  const n = toInt(ip);
  return CF.some((r) => {
    const [base, bits] = r.split("/");
    const size = 2 ** (32 - Number(bits));
    const start = toInt(base!);
    return n >= start && n < start + size;
  });
}

/** 测试里一看就是假的钥匙（和 .gitleaks.toml 同一条规矩）：只在 server/tests/ 里放过 */
const FAKE_IN_TESTS = /0123456789|abcdef|EXAMPLE|_test_|test-|for_tests|AAAA\\n/;

/** 维护者自己要公开的联系方式（推特，「反馈和交流」）：禁止词里有这个名字，只有这几种原样写法可以出现（长的先去掉） */
export const PUBLIC_CONTACT = ["https://x.com/starry2023", "x.com/starry2023", "@starry2023"];
const withoutContact = (l: string) => PUBLIC_CONTACT.reduce((t, c) => t.split(c).join(""), l);

export type Hit = { file: string; line: number; what: string };
export function scan(file: string, text: string, forbidden: RegExp[]): Hit[] {
  const hits: Hit[] = [];
  text.split("\n").forEach((l, i) => {
    const fakeOk = /(^|\/)server\/tests\//.test(file) && FAKE_IN_TESTS.test(l);
    if (!fakeOk) for (const [what, re] of KEYS) if (re.test(l)) hits.push({ file, line: i + 1, what });
    for (const m of l.match(IPV4) ?? []) if (!ipOk(m)) hits.push({ file, line: i + 1, what: "公网 IP 地址" });
    const named = withoutContact(l);
    forbidden.forEach((re, k) => {
      if (re.test(named)) hits.push({ file, line: i + 1, what: `禁止词第 ${k + 1} 条` });
    });
  });
  return hits;
}

if (import.meta.main) {
  const raw = (process.env.QZHAN_FORBIDDEN ?? "").split("\n").map((s) => s.trim()).filter((s) => s && !s.startsWith("#"));
  // 一行一条：写成 /规则/i 就是不分大小写，直接写就分大小写
  const forbidden = raw.map((s) => {
    const m = s.match(/^\/(.+)\/([a-z]*)$/);
    return m ? new RegExp(m[1]!, m[2]) : new RegExp(s);
  });
  if (!forbidden.length) {
    if (process.env.QZHAN_FORBIDDEN_REQUIRED === "true") {
      console.error("禁止词清单（secret QZHAN_FORBIDDEN）没有配置：本仓库自己的推送必须带着它检查。");
      process.exit(1);
    }
    console.log("没有禁止词清单（从别人的分支来的 PR 拿不到 secret），只查钥匙和公网地址。");
  }
  const files = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" }).split("\0").filter(Boolean);
  const hits: Hit[] = [];
  for (const f of files) {
    let buf: Buffer;
    try {
      buf = readFileSync(f);
    } catch {
      continue; // 删掉的、子模块
    }
    if (buf.includes(0) || buf.length > 5_000_000) continue;
    hits.push(...scan(f, buf.toString("utf8"), forbidden));
  }
  for (const h of hits) console.log(`${h.file}:${h.line}  ${h.what}`);
  console.log(`查了 ${files.length} 个文件，${hits.length} 处要改。`);
  process.exit(hits.length ? 1 : 0);
}
