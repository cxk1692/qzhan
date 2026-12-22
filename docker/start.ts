// Q站 单店版的容器入口（Dockerfile 的 ENTRYPOINT）。
//   site       网站。第一次启动时先在容器里面（只开 127.0.0.1）准备好店：生成加密钥匙、领走出厂店主密钥、
//              建定时任务的钥匙；做完才对外，所以 Caddy 不会把一个谁都能领的店放到网上。
//   jobs       定时任务（等网站第一次启动做完）。
//   health     健康检查（Dockerfile 的 HEALTHCHECK）。
//   owner-key  打印第一次生成的店主密钥。
//   backup     把整个店（数据库快照 + 上传的图片 + 钥匙）打成 tar.gz 写到标准输出。
//   restore    从标准输入读回 backup 打的包（只在网站停着、数据卷里还没有店的时候）。
//   encrypt    给备份加密码：标准输入第一行是密码，后面是备份；加密后的写到标准输出（qzhan backup 用）。
//   decrypt    反过来：第一行密码，后面是加密的备份；密码对了才算成功（退出码 0），不对退出码 4（qzhan restore 用）。
// 钥匙只生成一次，写在数据卷 /data/secrets（只有容器用户能读）。丢了它，店里加密存的卡密就打不开了；
// 备份里带着它，所以备份文件要和密码一样保管；要拷到别处的备份，请用 qzhan backup 时设个密码。
import { Database } from "bun:sqlite";
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const DATA = process.env.QZHAN_DATA_DIR || "/data";
const RUN = process.env.QZHAN_RUN_DIR || "/run/qzhan";
const RELEASE = process.env.QZHAN_RELEASE_DIR || "/opt/qzhan/current";
const SECRETS = join(DATA, "secrets");
const KEYS = join(SECRETS, "keys.env");
const OWNER_KEY = join(SECRETS, "owner-key.txt");
const JOBS_KEY = join(SECRETS, "jobs-key.txt");
const READY = join(DATA, ".ready");
const DB = join(DATA, "app.db");
const UPLOADS = join(DATA, "uploads");
const PUBLIC = join(RUN, "public");
const PORT = Number(process.env.QZHAN_PORT || 3420);
const SETUP_PORT = PORT + 1;
/** 店主上传的图片放的目录（和托管店一样的目录名） */
export const UPLOAD_DIRS = ["logos", "agent-logos", "payment-assets", "agent-assets", "activity-assets", "content-assets"];
const JOBS_SCOPES = ["orders:read", "orders:confirm_paid", "dashboard:read", "settings:write"];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const say = (s: string) => console.error(`[qzhan] ${s}`);
function fail(s: string, code = 1): never {
  say(s);
  process.exit(code);
}
function writePrivate(path: string, text: string) {
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, text, { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, path);
}
export function parseEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m) out[m[1]!] = m[2]!;
  }
  return out;
}
const readText = (p: string) => (existsSync(p) ? readFileSync(p, "utf8").trim() : "");

/** 店的网址：安装时填的域名（compose 里的 QZHAN_DOMAIN） */
export function siteBase(raw = process.env.QZHAN_DOMAIN ?? ""): string {
  const d = raw.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "").replace(/^www\./, "");
  if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(d)) {
    fail("QZHAN_DOMAIN 没填或不是域名（例如 shop.example.com）", 2);
  }
  return `https://${d}`;
}

/** 加密钥匙：只在第一次生成，之后永远不改 */
function ensureKeys(): Record<string, string> {
  mkdirSync(SECRETS, { recursive: true, mode: 0o700 });
  chmodSync(SECRETS, 0o700);
  if (!existsSync(KEYS)) {
    if (existsSync(DB)) fail("数据库在，钥匙文件却不见了。不会生成新钥匙（新钥匙打不开旧数据）：请从备份恢复。", 3);
    const k32 = () => randomBytes(32).toString("base64");
    writePrivate(KEYS, `SA_ENCRYPTION_KEY=${k32()}\nVOUCHER_ENCRYPTION_KEY=${k32()}\nSA_PEPPER_SECRET=${randomBytes(32).toString("hex")}\n`);
    say("已生成加密钥匙（只生成这一次）");
  }
  return parseEnv(readFileSync(KEYS, "utf8"));
}

/** 网站要的页面目录：程序自带的文件 + 数据卷里的上传目录 */
function assemblePublic() {
  const next = `${PUBLIC}.new`;
  rmSync(next, { recursive: true, force: true });
  mkdirSync(next, { recursive: true });
  const src = join(RELEASE, "public");
  for (const f of readdirSync(src)) if (!UPLOAD_DIRS.includes(f)) symlinkSync(join(src, f), join(next, f));
  for (const d of UPLOAD_DIRS) {
    mkdirSync(join(UPLOADS, d), { recursive: true });
    symlinkSync(join(UPLOADS, d), join(next, d));
  }
  rmSync(PUBLIC, { recursive: true, force: true });
  renameSync(next, PUBLIC);
}

function shopEnv(extra: Record<string, string> = {}): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith("QZHAN_ADMIN_")) env[k] = v;
  return {
    ...env,
    ...ensureKeys(),
    PORT: String(PORT),
    SA_HOST: "0.0.0.0",
    SA_DB_PATH: DB,
    SA_PUBLIC_DIR: PUBLIC,
    SA_DRIZZLE_DIR: join(RELEASE, "server", "drizzle"),
    PAY_RETURN_BASE: siteBase(),
    // 单店版 (server/src/core/hosted.ts isSelfHosted): a shop like a hosted one, but no 总控台 and every feature on
    SA_HOSTED_SHOP: "1",
    SA_SELF_HOSTED: "1",
    SA_SHOP_ID: "self",
    SA_FAIL_CLOSED: "1",
    BACKUP_UPLOADS_DIR: UPLOADS,
    ...extra,
  };
}

async function healthz(port: number): Promise<boolean> {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/healthz`, { signal: AbortSignal.timeout(3000) });
    return r.ok && (await r.text()).includes('"ok":true');
  } catch {
    return false;
  }
}
async function action(port: number, name: string, args: Record<string, unknown>): Promise<any> {
  const r = await fetch(`http://127.0.0.1:${port}/actions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: name, args }),
    signal: AbortSignal.timeout(30_000),
  });
  const j = (await r.json().catch(() => null)) as { data?: unknown; error?: string } | null;
  if (j && typeof j === "object" && "data" in j) return j.data;
  throw new Error(`${name}: ${j?.error ?? `HTTP ${r.status}`}`);
}

/** 跑一个子进程，把停止信号转给它，它退出时跟着退出 */
async function runForever(cmd: string[], env: Record<string, string>): Promise<never> {
  const child = Bun.spawn(cmd, { env, stdout: "inherit", stderr: "inherit" });
  for (const sig of ["SIGTERM", "SIGINT"] as const) process.on(sig, () => child.kill(sig));
  process.exit(await child.exited);
}

/** 第一次启动：网站只开在容器里面，领走出厂店主密钥、建定时任务的钥匙，做完才写 .ready */
async function firstRun() {
  if (existsSync(READY)) return;
  say("第一次启动：准备店铺（大约半分钟）");
  const child = Bun.spawn(["bun", join(RELEASE, "server", "dist", "server.js")], {
    env: shopEnv({ PORT: String(SETUP_PORT), SA_HOST: "127.0.0.1" }),
    stdout: "inherit",
    stderr: "inherit",
  });
  try {
    let up = false;
    for (let i = 0; i < 120 && !up; i++) {
      up = await healthz(SETUP_PORT);
      if (!up) await sleep(1000);
    }
    if (!up) fail("网站没有起来，看上面的日志");

    // 店主密钥：先写进 .pending 再领，领到一半断电也不会丢
    const pending = `${OWNER_KEY}.pending`;
    let ownerKey = readText(OWNER_KEY);
    if (!ownerKey) {
      const status = await action(SETUP_PORT, "adminBootstrapStatus", {});
      if (status?.claimAvailable) {
        ownerKey = readText(pending) || `sk-owner-${randomBytes(18).toString("base64url")}`;
        writePrivate(pending, `${ownerKey}\n`);
        const claim = await action(SETUP_PORT, "adminClaimOwnerKey", { newKey: ownerKey });
        if (!claim?.ok) fail(`店主密钥没领到：${String(claim?.reason)}`);
      } else if (readText(pending) && (await action(SETUP_PORT, "adminLogin", { apiKey: readText(pending) }))?.ok) {
        ownerKey = readText(pending); // 上次领到了，只是没来得及改名
      }
      if (ownerKey) {
        writePrivate(OWNER_KEY, `${ownerKey}\n`);
        rmSync(pending, { force: true });
      }
    }

    if (!readText(JOBS_KEY)) {
      if (!ownerKey) fail("这个店已经有主人了，但找不到定时任务的钥匙：请从完整的备份恢复（qzhan restore）。");
      const jobs = await action(SETUP_PORT, "adminCreateKey", { apiKey: ownerKey, name: "定时任务", scopes: JOBS_SCOPES });
      if (!jobs?.ok || typeof jobs.plainKey !== "string") fail(`定时任务的钥匙没建好：${String(jobs?.reason)}`);
      writePrivate(JOBS_KEY, `${jobs.plainKey}\n`);
    }
  } finally {
    child.kill();
    await child.exited;
  }

  // 店名、收提醒的邮箱、要不要让货名单收录（安装时问过的）：只在第一次写，之后店主在后台改
  const db = new Database(DB);
  try {
    db.exec("PRAGMA busy_timeout=5000");
    const put = db.query("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value");
    const name = (process.env.QZHAN_ADMIN_NAME ?? "").trim().slice(0, 40);
    const email = (process.env.QZHAN_ADMIN_EMAIL ?? "").trim().toLowerCase();
    if (name) put.run("site_name", name);
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) put.run("alert_email", email);
    const hmd = (process.env.QZHAN_ADMIN_HMD ?? "").trim(); // 没问过（自己从源码装）就空着，后台首页会问一次
    if (hmd === "1" || hmd === "0") put.run("hmd_listing", hmd);
  } finally {
    db.close();
  }
  writeFileSync(READY, `${new Date().toISOString()}\n`);
  say("店铺准备好了。店主密钥：在服务器上运行 qzhan owner-key 查看");
}

async function backup() {
  if (!existsSync(DB)) fail("这里还没有店，没东西可备份");
  const stage = join(RUN, `backup-${process.pid}`);
  rmSync(stage, { recursive: true, force: true });
  mkdirSync(join(stage, "secrets"), { recursive: true, mode: 0o700 });
  try {
    // 网站开着也能拿到一份完整的数据库（VACUUM INTO 是一次读事务）
    const db = new Database(DB, { readonly: true });
    try {
      db.exec("PRAGMA busy_timeout=10000");
      db.query("VACUUM INTO ?").run(join(stage, "app.db"));
    } finally {
      db.close();
    }
    // 店主密钥文件也带上：还没存好密钥的店主，恢复或升级退回以后照样能用 qzhan owner-key 看到
    for (const f of ["keys.env", "jobs-key.txt", "owner-key.txt"]) if (existsSync(join(SECRETS, f))) writeFileSync(join(stage, "secrets", f), readFileSync(join(SECRETS, f)), { mode: 0o600 });
    chmodSync(join(stage, "app.db"), 0o600);
    writeFileSync(join(stage, "QZHAN-BACKUP"), `version=${process.env.QZHAN_VERSION ?? "dev"}\nat=${new Date().toISOString()}\n`, { mode: 0o600 });
    mkdirSync(UPLOADS, { recursive: true });
    const tar = Bun.spawn(["tar", "-czf", "-", "-C", stage, "QZHAN-BACKUP", "app.db", "secrets", "-C", DATA, "uploads"], { stdout: "inherit", stderr: "inherit" });
    if ((await tar.exited) !== 0) fail("打包失败");
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

async function restore() {
  if (existsSync(DB)) fail("这里已经有一个店了。恢复只往空的数据卷里放（qzhan restore 会先把旧的挪开）。");
  const tar = Bun.spawn(["tar", "-xzf", "-", "-C", DATA, "--no-same-owner", "--no-same-permissions"], { stdin: "inherit", stdout: "inherit", stderr: "inherit" });
  if ((await tar.exited) !== 0) fail("解包失败：文件是不是 qzhan backup 打的？");
  if (!existsSync(join(DATA, "QZHAN-BACKUP")) || !existsSync(DB) || !existsSync(KEYS)) fail("这个包里缺数据库或钥匙，不是完整的备份");
  rmSync(join(DATA, "QZHAN-BACKUP"), { force: true });
  chmodSync(SECRETS, 0o700);
  for (const f of readdirSync(SECRETS)) chmodSync(join(SECRETS, f), 0o600);
  // 有定时任务的钥匙就不用再准备；没有的话下次启动会说清楚
  if (readText(JOBS_KEY)) writeFileSync(READY, `${new Date().toISOString()} restored\n`);
  say("恢复好了，启动网站即可");
}

// 加密的备份（2026-12-18 代码检查：备份里有钥匙，拷到别处就跟着泄露）。
// 格式："QZHANENC1" + 1 字节 log2(N) + 16 字节盐 + 12 字节 IV + AES-256-GCM 密文 + 16 字节校验。
// 钥匙由密码经 scrypt（N = 2^17, r = 8, p = 1）算出；密码不对或文件被改过，最后的校验就对不上。
export const ENC_MAGIC = Buffer.from("QZHANENC1");
const ENC_LOG_N = 17;
const TAG_LEN = 16;
function backupKey(password: string, salt: Buffer, logN: number): Buffer {
  if (logN < 14 || logN > 20) throw new Error("bad_header");
  return scryptSync(password.normalize("NFC"), salt, 32, { N: 2 ** logN, r: 8, p: 1, maxmem: 1024 * 1024 * 1024 });
}
/** 标准输入：第一行密码，然后是数据。逐块交给 onData（第一块之前先交出密码） */
async function readPasswordThen(onPassword: (pw: string) => void, onData: (b: Buffer) => void): Promise<void> {
  let head: Buffer | null = Buffer.alloc(0);
  for await (const chunk of Bun.stdin.stream()) {
    let b = Buffer.from(chunk);
    if (head) {
      head = Buffer.concat([head, b]);
      const nl = head.indexOf(10);
      if (nl < 0) {
        if (head.length > 4096) fail("没收到密码", 2);
        continue;
      }
      const pw = head.subarray(0, nl).toString("utf8").replace(/\r$/, "");
      if (!pw) fail("密码是空的", 2);
      b = head.subarray(nl + 1);
      head = null;
      onPassword(pw);
    }
    if (b.length) onData(b);
  }
  if (head) fail("没收到密码", 2);
}
async function encryptStream() {
  const out = Bun.stdout.writer();
  let cipher: ReturnType<typeof createCipheriv> | null = null;
  await readPasswordThen(
    (pw) => {
      const salt = randomBytes(16), iv = randomBytes(12);
      cipher = createCipheriv("aes-256-gcm", backupKey(pw, salt, ENC_LOG_N), iv);
      out.write(Buffer.concat([ENC_MAGIC, Buffer.from([ENC_LOG_N]), salt, iv]));
    },
    (b) => { out.write(cipher!.update(b)); },
  );
  const c = cipher as ReturnType<typeof createCipheriv> | null;
  if (!c) fail("没收到密码", 2);
  out.write(c.final());
  out.write(c.getAuthTag());
  await out.flush();
}
async function decryptStream() {
  const out = Bun.stdout.writer();
  const HEAD = ENC_MAGIC.length + 1 + 16 + 12;
  let pw = "", pending = Buffer.alloc(0);
  let decipher: ReturnType<typeof createDecipheriv> | null = null;
  await readPasswordThen(
    (p) => { pw = p; },
    (b) => {
      pending = pending.length ? Buffer.concat([pending, b]) : b;
      if (!decipher) {
        if (pending.length < HEAD) return;
        if (!pending.subarray(0, ENC_MAGIC.length).equals(ENC_MAGIC)) fail("这不是加了密码的 Q站 备份", 3);
        const logN = pending[ENC_MAGIC.length]!;
        const salt = pending.subarray(ENC_MAGIC.length + 1, ENC_MAGIC.length + 17), iv = pending.subarray(ENC_MAGIC.length + 17, HEAD);
        try {
          decipher = createDecipheriv("aes-256-gcm", backupKey(pw, salt, logN), iv);
        } catch {
          fail("这不是加了密码的 Q站 备份", 3);
        }
        pending = pending.subarray(HEAD);
      }
      // 最后 16 字节是校验，先留着
      if (pending.length > TAG_LEN) {
        out.write(decipher!.update(pending.subarray(0, pending.length - TAG_LEN)));
        pending = pending.subarray(pending.length - TAG_LEN);
      }
    },
  );
  const d = decipher as ReturnType<typeof createDecipheriv> | null;
  if (!d || pending.length !== TAG_LEN) fail("文件不完整，或者不是加了密码的 Q站 备份", 3);
  d.setAuthTag(pending);
  try {
    out.write(d.final());
  } catch {
    await out.flush();
    fail("密码不对，或者备份文件坏了", 4);
  }
  await out.flush();
}

async function main() {
  const role = process.argv[2] ?? "site";
  switch (role) {
    case "health":
      process.exit(existsSync(READY) && (await healthz(PORT)) ? 0 : 1);
    case "site":
      assemblePublic();
      await firstRun();
      return runForever(["bun", join(RELEASE, "server", "dist", "server.js")], shopEnv());
    case "jobs": {
      for (let i = 0; !(existsSync(READY) && readText(JOBS_KEY)); i++) {
        if (i % 15 === 0) say("等网站第一次启动做完…");
        await sleep(2000);
      }
      assemblePublic();
      return runForever(["bun", join(RELEASE, "server", "dist", "jobs.js")], shopEnv({ JOBS_API_KEY: readText(JOBS_KEY) }));
    }
    case "owner-key": {
      const k = readText(OWNER_KEY);
      if (!k) fail("没有找到第一次生成的店主密钥（可能已经删掉，或店是从备份恢复的）");
      console.log(k);
      return;
    }
    case "forget-owner-key":
      rmSync(OWNER_KEY, { force: true });
      say("服务器上的店主密钥文件已删除（你自己要先存好）");
      return;
    case "backup":
      return backup();
    case "restore":
      return restore();
    case "encrypt":
      return encryptStream();
    case "decrypt":
      return decryptStream();
    default:
      fail(`不认识的命令：${role}（site / jobs / health / owner-key / forget-owner-key / backup / restore / encrypt / decrypt）`, 2);
  }
}

if (import.meta.main) await main();
