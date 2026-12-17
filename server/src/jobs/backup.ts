// Daily encrypted off-site backup (2026-10-21, risk plan phase 1).
//
// The deploy snapshot sits on the same disk as the database and is only taken
// on deploy. This job, once a day: snapshot → gzip → encrypt → upload to S3.
// 边读边传: the snapshot is a file on disk (VACUUM INTO), sealed a chunk
// at a time into a second file, and the upload streams that file. The old way held the
// database, its gzip and its ciphertext in memory at once, so a jobs process jumped by a
// few times the database size every day (a 110 MB test database: +275 MB; now +10 MB).
// Encryption is to a PUBLIC key (RSA-OAEP wraps a fresh AES-256-GCM key), so
// the server can write backups but not read them; the private key stays
// deploy/restore-backup.ts opens a backup).
//
// Settings (environment, nothing secret in the repo):
//   BACKUP_PUBLIC_KEY   the public key (PEM, or base64 of the PEM)
//   BACKUP_S3_BUCKET    bucket; BACKUP_S3_PREFIX (default "backups/"); AWS_REGION (default ap-southeast-1)
//   credentials: BACKUP_AWS_ACCESS_KEY_ID / BACKUP_AWS_SECRET_ACCESS_KEY, else the instance role
// Keep-how-long is an S3 lifecycle rule on the bucket.
import type { Database } from "bun:sqlite";
import { constants, createCipheriv, createDecipheriv, createHash, createHmac, privateDecrypt, publicEncrypt, randomBytes } from "node:crypto";
import { closeSync, createReadStream, mkdtempSync, openSync, readdirSync, rmSync, statfsSync, statSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { createGzip, gunzipSync, gzipSync } from "node:zlib";
import { listDirectories, tarFilesToFile } from "./tar";

const MAGIC = "AIQQBK1\n";

function publicKeyPem(raw: string): string {
  const s = raw.trim().replace(/\\n/g, "\n");
  return s.startsWith("-----") ? s : Buffer.from(s, "base64").toString("utf8");
}

/** a fresh AES key wrapped to the public key, its cipher, and the file's first bytes (MAGIC + the JSON header line) */
function sealStart(publicKey: string, meta: Record<string, unknown>) {
  const key = randomBytes(32);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const wrapped = publicEncrypt({ key: publicKeyPem(publicKey), padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" }, key);
  const header = JSON.stringify({ v: 1, alg: "RSA-OAEP-256+A256GCM+gzip", key: wrapped.toString("base64"), iv: iv.toString("base64"), ...meta });
  return { cipher, head: Buffer.from(MAGIC + header + "\n") };
}

/** Encrypted file: MAGIC, one JSON header line, then AES-256-GCM ciphertext followed by its 16-byte tag. */
export function sealBackup(plain: Uint8Array, publicKey: string, meta: Record<string, unknown> = {}): Buffer {
  const { cipher: c, head } = sealStart(publicKey, meta);
  return Buffer.concat([head, c.update(gzipSync(plain)), c.final(), c.getAuthTag()]);
}

/** sealBackup from a file on disk into a new file (made 0600, must not exist), 64 KB at a time: the same format, so
 *  openBackup and deploy/restore-backup.ts open both. Returns the sealed size and its sha256 (for the S3 signature). */
export async function sealBackupFile(src: string, dst: string, publicKey: string, meta: Record<string, unknown> = {}): Promise<{ bytes: number; sha256: string }> {
  const { cipher, head } = sealStart(publicKey, meta);
  const hash = createHash("sha256");
  const fd = openSync(dst, "wx", 0o600);
  let bytes = 0;
  const write = (b: Uint8Array) => {
    if (!b.length) return;
    hash.update(b);
    for (let off = 0; off < b.length; ) off += writeSync(fd, b, off, b.length - off);
    bytes += b.length;
  };
  try {
    write(head);
    await pipeline(createReadStream(src, { highWaterMark: 1 << 16 }), createGzip(), async (gz: AsyncIterable<Buffer>) => {
      for await (const chunk of gz) write(cipher.update(chunk));
    });
    write(cipher.final());
    write(cipher.getAuthTag());
  } finally {
    closeSync(fd);
  }
  return { bytes, sha256: hash.digest("hex") };
}

/** A consistent copy of the database written to `path` (which must not exist) by SQLite itself, page by page. Writers are
 *  not blocked (WAL). The copy keeps its written pages in memory up to the connection's cache_spill (20000 pages, ~80 MB,
 *  measured 2026-11-20), so that is lowered to 1 MB for the copy and put back after. */
export function vacuumInto(db: Database, path: string): void {
  const spill = Number((db.query("PRAGMA cache_spill").get() as { cache_spill?: number } | null)?.cache_spill ?? 0);
  db.run("PRAGMA cache_spill = 256");
  try {
    db.query("VACUUM INTO ?").run(path);
  } finally {
    db.run(`PRAGMA cache_spill = ${Math.max(0, Math.floor(spill))}`);
  }
}

/** The plain JSON header of a sealed file (kind "files" = weekly upload archive; no kind = database). */
export function backupHeader(file: Uint8Array): Record<string, unknown> {
  const buf = Buffer.from(file);
  if (buf.subarray(0, MAGIC.length).toString() !== MAGIC) throw new Error("not an aiqq backup");
  return JSON.parse(buf.subarray(MAGIC.length, buf.indexOf(0x0a, MAGIC.length)).toString());
}

export function openBackup(file: Uint8Array, privateKeyPem: string): Buffer {
  const buf = Buffer.from(file);
  if (buf.subarray(0, MAGIC.length).toString() !== MAGIC) throw new Error("not an aiqq backup");
  const nl = buf.indexOf(0x0a, MAGIC.length);
  const header = JSON.parse(buf.subarray(MAGIC.length, nl).toString()) as { key: string; iv: string };
  const body = buf.subarray(nl + 1);
  const key = privateDecrypt({ key: privateKeyPem, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" }, Buffer.from(header.key, "base64"));
  const d = createDecipheriv("aes-256-gcm", key, Buffer.from(header.iv, "base64"));
  d.setAuthTag(body.subarray(body.length - 16));
  return gunzipSync(Buffer.concat([d.update(body.subarray(0, body.length - 16)), d.final()]));
}

// ---- S3 upload (SigV4, no SDK) -------------------------------------------
type Creds = { accessKeyId: string; secretAccessKey: string; sessionToken?: string };
async function credentials(): Promise<Creds | null> {
  const id = process.env.BACKUP_AWS_ACCESS_KEY_ID || process.env.AWS_ACCESS_KEY_ID || "";
  const secret = process.env.BACKUP_AWS_SECRET_ACCESS_KEY || process.env.AWS_SECRET_ACCESS_KEY || "";
  if (id && secret) return { accessKeyId: id, secretAccessKey: secret, sessionToken: process.env.AWS_SESSION_TOKEN || undefined };
  // the EC2 instance role (IMDSv2)
  try {
    const base = "http://169.254.169.254/latest";
    const token = await (await fetch(`${base}/api/token`, { method: "PUT", headers: { "X-aws-ec2-metadata-token-ttl-seconds": "300" }, signal: AbortSignal.timeout(2000) })).text();
    const h = { "X-aws-ec2-metadata-token": token };
    const role = (await (await fetch(`${base}/meta-data/iam/security-credentials/`, { headers: h, signal: AbortSignal.timeout(2000) })).text()).split("\n")[0]?.trim();
    if (!role) return null;
    const c = (await (await fetch(`${base}/meta-data/iam/security-credentials/${role}`, { headers: h, signal: AbortSignal.timeout(2000) })).json()) as { AccessKeyId: string; SecretAccessKey: string; Token: string };
    return { accessKeyId: c.AccessKeyId, secretAccessKey: c.SecretAccessKey, sessionToken: c.Token };
  } catch {
    return null;
  }
}
const sha256hex = (b: string | Uint8Array) => createHash("sha256").update(b).digest("hex");
const hmac = (k: string | Buffer, s: string) => createHmac("sha256", k).update(s).digest();

/** body, or (for a file that is streamed) its sha256 in hex */
export function signS3Put(o: { bucket: string; key: string; region: string; body?: Uint8Array; bodySha256?: string; creds: Creds; at?: Date; host?: string; extraHeaders?: Record<string, string> }): { url: string; headers: Record<string, string> } {
  const host = o.host ?? `${o.bucket}.s3.${o.region}.amazonaws.com`;
  const amzDate = (o.at ?? new Date()).toISOString().replace(/[:-]|\.\d{3}/g, "");
  const day = amzDate.slice(0, 8);
  const uri = "/" + o.key.split("/").map(encodeURIComponent).join("/");
  const headers: Record<string, string> = {
    host, "x-amz-content-sha256": o.bodySha256 ?? sha256hex(o.body ?? new Uint8Array()), "x-amz-date": amzDate,
    ...(o.extraHeaders ?? { "x-amz-server-side-encryption": "AES256" }),
    ...(o.creds.sessionToken ? { "x-amz-security-token": o.creds.sessionToken } : {}),
  };
  const names = Object.keys(headers).sort();
  const canonical = ["PUT", uri, "", names.map((n) => `${n}:${headers[n]}\n`).join(""), names.join(";"), headers["x-amz-content-sha256"]].join("\n");
  const scope = `${day}/${o.region}/s3/aws4_request`;
  const toSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256hex(canonical)].join("\n");
  const kSigning = hmac(hmac(hmac(hmac(`AWS4${o.creds.secretAccessKey}`, day), o.region), "s3"), "aws4_request");
  const signature = createHmac("sha256", kSigning).update(toSign).digest("hex");
  headers.authorization = `AWS4-HMAC-SHA256 Credential=${o.creds.accessKeyId}/${scope}, SignedHeaders=${names.join(";")}, Signature=${signature}`;
  return { url: `https://${host}${uri}`, headers };
}

// ---- weekly archive of user uploads (2026-10-22) ---------------------------
// The DB backup has the rows but not the files they point at (shop logos,
// agent logos and posters, payment QR codes, activity images). Once a week:
// tar the upload folders → seal (same public key; sealBackup gzips) → upload
// under backups/files/. deploy/restore-backup.ts opens it (--extract <dir>).
// The deploy keeps uploads in <APP_DIR>/shared/uploads/<dir> (remote-install.sh
// UPLOAD_DIRS); BACKUP_UPLOADS_DIR overrides, else SA_PUBLIC_DIR (dev / tests).
export const UPLOAD_DIRS = ["logos", "agent-logos", "payment-assets", "agent-assets", "activity-assets", "content-assets"]; // content-assets: 商品富文本和横幅图片 (phase5-rich-content.md)
export function uploadsRoot(): string {
  return process.env.BACKUP_UPLOADS_DIR || process.env.SA_PUBLIC_DIR || "/opt/starry-ai-v2/shared/uploads";
}
/** The upload. The body is the sealed file read as a stream, with its Content-Length in the headers: over HTTPS Bun's fetch
 *  reads a whole Bun.file body into memory first (twice its size, measured 2026-11-20), a stream it sends as it reads. */
export type PutFn = (url: string, init: { method: string; headers: Record<string, string>; body: ReadableStream<Uint8Array>; signal?: AbortSignal; duplex?: "half" }) => Promise<Response>;
const fileBody = (path: string, bytes: number, headers: Record<string, string>) =>
  ({ headers: { ...headers, "content-length": String(bytes) }, body: Bun.file(path).stream(), duplex: "half" as const });

const WORK_PREFIX = ".offsite-backup-";
/** Removes every .offsite-backup-* folder in dir. A run killed half-way (OOM, restart, release) skips its finally and leaves
 * an unencrypted copy of the database there. Backups never overlap within a process (the jobs runner's busy flag,
 * the 总控台's backup_last_at taken before it starts) and each database has its own folder, so none of these is in use.
 * Called before every backup and when the jobs process and the 总控台 start. Returns how many went. */
export function sweepBackupLeftovers(dir: string): number {
  let n = 0;
  let names: string[] = [];
  try { names = readdirSync(dir); } catch { return 0; }
  for (const name of names) {
    if (!name.startsWith(WORK_PREFIX)) continue;
    try { rmSync(join(dir, name), { recursive: true, force: true }); n++; } catch { /* gone already */ }
  }
  return n;
}
/** free bytes for this user on the disk that holds dir (Infinity when the system does not say) */
export function freeDiskBytes(dir: string): number {
  try { const s = statfsSync(dir); return Number(s.bavail) * Number(s.bsize); } catch { return Infinity; }
}
/** the database's size as SQLite sees it (the WAL's changes included), what a copy of it takes on disk at most */
export function databaseBytes(db: Database): number {
  const n = (sql: string) => Number(Object.values((db.query(sql).get() as Record<string, number> | null) ?? {})[0] ?? 0);
  return n("PRAGMA page_count") * n("PRAGMA page_size");
}
type DiskCheck = { freeBytes?: (dir: string) => number };
/** Leftovers out; then, unless the disk has room for twice what the backup writes (the copy and its sealed file), why not. */
function prepare(dir: string, need: number, opts: DiskCheck): string {
  sweepBackupLeftovers(dir);
  const free = (opts.freeBytes ?? freeDiskBytes)(dir);
  return free < need * 2 ? `硬盘不够：${dir} 所在的盘只剩 ${mb(free)} MB，这次要 ${mb(need)} MB 的两倍，没有备份` : "";
}
/** where a backup of this database works: its own folder (BACKUP_WORK_DIR overrides); an in-memory database uses the temp folder */
export function backupWorkDir(dbFile: string): string {
  if (process.env.BACKUP_WORK_DIR) return process.env.BACKUP_WORK_DIR;
  return dbFile && dbFile !== ":memory:" ? dirname(dbFile) : tmpdir();
}
const mb = (n: number) => (n / 1048576).toFixed(1);

export async function runFilesBackup(opts: { root?: string; dirs?: string[]; put?: PutFn; at?: Date; workDir?: string } & DiskCheck = {}): Promise<{ status: "ok" | "noop" | "error"; summary: string; key?: string }> {
  const publicKey = process.env.BACKUP_PUBLIC_KEY ?? "";
  const bucket = process.env.BACKUP_S3_BUCKET ?? "";
  if (!publicKey || !bucket) return { status: "noop", summary: "上传文件归档未配置（缺 BACKUP_PUBLIC_KEY 或 BACKUP_S3_BUCKET）" };
  const root = opts.root ?? uploadsRoot();
  const dirs = opts.dirs ?? UPLOAD_DIRS;
  let work = "";
  try {
    const list = listDirectories(root, dirs);
    if (list.files.length === 0 && list.missing.length === dirs.length) return { status: "error", summary: `上传文件归档失败：${root} 下找不到任何上传目录` };
    const creds = await credentials();
    if (!creds) return { status: "error", summary: "上传文件归档失败：没有可用的 AWS 凭证" };
    const dir = opts.workDir ?? process.env.BACKUP_WORK_DIR ?? tmpdir();
    const full = prepare(dir, list.bytes + 1024 * (list.files.length + 2), opts); // a tar adds a 512-byte header (and padding) per file
    if (full) return { status: "error", summary: `上传文件归档跳过：${full}` };
    work = mkdtempSync(join(dir, WORK_PREFIX));
    const at = opts.at ?? new Date();
    const tarPath = join(work, "uploads.tar"), sealedPath = join(work, "uploads.tar.gz.enc");
    const { files, bytes } = tarFilesToFile(list.files, tarPath);
    const sealed = await sealBackupFile(tarPath, sealedPath, publicKey, { kind: "files", created: at.toISOString(), files, bytes });
    rmSync(tarPath, { force: true });
    const key = `${(process.env.BACKUP_S3_PREFIX ?? "backups/").replace(/^\/+/, "")}files/uploads-${at.toISOString().replace(/[:.]/g, "-")}.tar.gz.enc`;
    const req = signS3Put({ bucket, key, region: process.env.AWS_REGION || "ap-southeast-1", bodySha256: sealed.sha256, creds, at });
    const res = await (opts.put ?? fetch)(req.url, { method: "PUT", ...fileBody(sealedPath, sealed.bytes, req.headers), signal: AbortSignal.timeout(300_000) });
    if (!res.ok) return { status: "error", summary: `上传文件归档上传失败：HTTP ${res.status} ${(await res.text()).slice(0, 200)}` };
    const miss = list.missing.length ? `；没有找到 ${list.missing.join("、")}` : "";
    return { status: "ok", key, summary: `已上传加密文件归档 ${key}（${files} 个文件，${mb(bytes)} MB，加密后 ${mb(sealed.bytes)} MB${miss}）` };
  } catch (e) {
    return { status: "error", summary: `上传文件归档失败：${e instanceof Error ? e.message : String(e)}` };
  } finally {
    if (work) rmSync(work, { recursive: true, force: true });
  }
}

/** snapshotTo writes a consistent copy of the database to the path it is given (vacuumInto); workDir is where (backupWorkDir);
 *  dbBytes is how big that copy gets (databaseBytes), for the disk check. */
export async function runOffsiteBackup(snapshotTo: (path: string) => void, opts: { workDir?: string; dbBytes?: number; put?: PutFn; at?: Date } & DiskCheck = {}): Promise<{ status: "ok" | "noop" | "error"; summary: string }> {
  const publicKey = process.env.BACKUP_PUBLIC_KEY ?? "";
  const bucket = process.env.BACKUP_S3_BUCKET ?? "";
  if (!publicKey || !bucket) return { status: "noop", summary: "异地备份未配置（缺 BACKUP_PUBLIC_KEY 或 BACKUP_S3_BUCKET）" };
  const creds = await credentials();
  if (!creds) return { status: "error", summary: "异地备份失败：没有可用的 AWS 凭证" };
  const at = opts.at ?? new Date();
  let work = "";
  try {
    const dir = opts.workDir ?? process.env.BACKUP_WORK_DIR ?? tmpdir();
    const full = prepare(dir, opts.dbBytes ?? 0, opts);
    if (full) return { status: "error", summary: `异地备份跳过：${full}` };
    work = mkdtempSync(join(dir, WORK_PREFIX));
    const dbPath = join(work, "snapshot.db"), sealedPath = join(work, "snapshot.db.gz.enc");
    snapshotTo(dbPath);
    const size = statSync(dbPath).size;
    const sealed = await sealBackupFile(dbPath, sealedPath, publicKey, { created: at.toISOString(), bytes: size });
    rmSync(dbPath, { force: true });
    const key = `${(process.env.BACKUP_S3_PREFIX ?? "backups/").replace(/^\/+/, "")}app-${at.toISOString().replace(/[:.]/g, "-")}.db.gz.enc`;
    const req = signS3Put({ bucket, key, region: process.env.AWS_REGION || "ap-southeast-1", bodySha256: sealed.sha256, creds, at });
    const res = await (opts.put ?? fetch)(req.url, { method: "PUT", ...fileBody(sealedPath, sealed.bytes, req.headers), signal: AbortSignal.timeout(120_000) });
    if (!res.ok) return { status: "error", summary: `异地备份上传失败：HTTP ${res.status} ${(await res.text()).slice(0, 200)}` };
    return { status: "ok", summary: `已上传加密备份 ${key}（原库 ${mb(size)} MB，加密后 ${mb(sealed.bytes)} MB）` };
  } catch (e) {
    return { status: "error", summary: `异地备份失败：${e instanceof Error ? e.message : String(e)}` };
  } finally {
    if (work) rmSync(work, { recursive: true, force: true });
  }
}
