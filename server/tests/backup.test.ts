// Daily encrypted off-site backup (2026-10-21, risk plan phase 1): the server
// encrypts to a public key, only the offline private key opens it; the S3
// request is signed with AWS SigV4.
import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { createHash, generateKeyPairSync } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PRIVATE_TREE } from "./helpers";
import { backupHeader, backupWorkDir, databaseBytes, freeDiskBytes, openBackup, runFilesBackup, runOffsiteBackup, sealBackup, sealBackupFile, signS3Put, sweepBackupLeftovers, vacuumInto, type PutFn } from "../src/jobs/backup";

const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048, publicKeyEncoding: { type: "spki", format: "pem" }, privateKeyEncoding: { type: "pkcs8", format: "pem" } });

test("a sealed backup opens only with the private key and comes back byte for byte", () => {
  const db = new TextEncoder().encode("SQLite format 3\0" + "x".repeat(5000));
  const sealed = sealBackup(db, Buffer.from(publicKey).toString("base64"));
  expect(sealed.includes(Buffer.from("xxxxxxxx"))).toBe(false);
  expect(Buffer.from(openBackup(sealed, privateKey))).toEqual(Buffer.from(db));
  const other = generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
  expect(() => openBackup(sealed, other.privateKey)).toThrow();
  const tampered = Buffer.from(sealed); tampered[tampered.length - 20] ^= 1;
  expect(() => openBackup(tampered, privateKey)).toThrow();
});

test("the S3 upload is signed with SigV4 and asks for server-side encryption", () => {
  const r = signS3Put({ bucket: "b", key: "backups/app-1.db.gz.enc", region: "ap-southeast-1", body: new Uint8Array([1, 2, 3]), creds: { accessKeyId: "AKIDEXAMPLE", secretAccessKey: "secret" }, at: new Date("2026-10-21T03:00:00Z") });
  expect(r.url).toBe("https://b.s3.ap-southeast-1.amazonaws.com/backups/app-1.db.gz.enc");
  expect(r.headers["x-amz-date"]).toBe("20261021T030000Z");
  expect(r.headers["x-amz-server-side-encryption"]).toBe("AES256");
  expect(r.headers.authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\/20261021\/ap-southeast-1\/s3\/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date;x-amz-server-side-encryption, Signature=[0-9a-f]{64}$/);
});

test("SigV4 matches AWS's published PUT Object example", () => {
  // https://docs.aws.amazon.com/AmazonS3/latest/API/sig-v4-header-based-auth.html (Example: PUT Object)
  const r = signS3Put({
    bucket: "examplebucket", host: "examplebucket.s3.amazonaws.com", key: "test$file.text", region: "us-east-1",
    body: new TextEncoder().encode("Welcome to Amazon S3."), at: new Date("2013-05-24T00:00:00Z"),
    creds: { accessKeyId: "AKIAIOSFODNN7EXAMPLE", secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY" },
    extraHeaders: { date: "Fri, 24 May 2013 00:00:00 GMT", "x-amz-storage-class": "REDUCED_REDUNDANCY" },
  });
  expect(r.headers["x-amz-content-sha256"]).toBe("44ce7dd67c959e0d3524ffac1771dfbba87d2b6b4b4e99e42034a8b803f8b072");
  expect(r.headers.authorization).toBe("AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, SignedHeaders=date;host;x-amz-content-sha256;x-amz-date;x-amz-storage-class, Signature=98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd");
});

test("without its settings the job does nothing and says so", async () => {
  const r = await runOffsiteBackup(() => { throw new Error("not called"); });
  expect(r.status).toBe("noop");
});

// 边读边传: the jobs processes jumped by a few times the database size at every daily backup (the whole
// database, its gzip and its ciphertext were in memory at once). Now SQLite writes the copy to disk, it is sealed 64 KB at a
// time into a second file, and the upload streams that file.
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
const pubB64 = Buffer.from(publicKey).toString("base64");
type Put = { url: string; headers: Record<string, string>; body: Uint8Array; streamed: boolean };
const recorder = (puts: Put[], status = 200): PutFn => async (url, init) => {
  // the sealed file comes as a stream with its length (a Uint8Array or a whole Bun.file would be in memory)
  const body = new Uint8Array(await new Response(init.body).arrayBuffer());
  puts.push({ url, headers: init.headers, body, streamed: init.body instanceof ReadableStream && init.headers["content-length"] === String(body.length) });
  return new Response(status === 200 ? "" : "denied", { status });
};
async function withBackupEnv<T>(fn: () => Promise<T>): Promise<T> {
  const env = { ...process.env };
  process.env.BACKUP_PUBLIC_KEY = pubB64;
  process.env.BACKUP_S3_BUCKET = "test-bucket";
  process.env.BACKUP_AWS_ACCESS_KEY_ID = "AKIDTEST";
  process.env.BACKUP_AWS_SECRET_ACCESS_KEY = "secret";
  delete process.env.BACKUP_WORK_DIR;
  try { return await fn(); } finally { process.env = env; }
}

test("a file sealed a chunk at a time is the same format: openBackup gets it back byte for byte", async () => {
  const dir = mkdtempSync(join(tmpdir(), "aiqq-seal-"));
  try {
    // 3.5 MB: several read chunks and gzip blocks; half of it hard to compress
    const plain = Buffer.concat([Buffer.from("SQLite format 3\0"), Buffer.alloc(2 << 20, "ab"), Buffer.from(Array.from({ length: 1536 << 10 }, (_, i) => (i * 7919) % 251))]);
    writeFileSync(join(dir, "in.db"), plain);
    const r = await sealBackupFile(join(dir, "in.db"), join(dir, "out.enc"), pubB64, { created: "x", bytes: plain.length });
    const sealed = readFileSync(join(dir, "out.enc"));
    expect(r.bytes).toBe(sealed.length);
    expect(r.sha256).toBe(sha(sealed));
    expect(statSync(join(dir, "out.enc")).mode & 0o777).toBe(0o600);
    expect(backupHeader(sealed)).toMatchObject({ v: 1, created: "x", bytes: plain.length });
    expect(sealed.includes(Buffer.from("abababababab"))).toBe(false);
    expect(Buffer.from(openBackup(sealed, privateKey)).equals(plain)).toBe(true);
    const tampered = Buffer.from(sealed); tampered[tampered.length - 100] ^= 1;
    expect(() => openBackup(tampered, privateKey)).toThrow();
    // it never writes over a file that is there
    await expect(sealBackupFile(join(dir, "in.db"), join(dir, "out.enc"), pubB64)).rejects.toThrow();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the daily backup: SQLite copies the database to disk, the sealed file is streamed up, nothing is left behind", async () => {
  const dir = mkdtempSync(join(tmpdir(), "aiqq-offsite-"));
  try {
    const db = new Database(join(dir, "app.db"));
    db.run("PRAGMA journal_mode = WAL");
    db.run("CREATE TABLE orders (id TEXT PRIMARY KEY, note TEXT)");
    for (let i = 0; i < 300; i++) db.query("INSERT INTO orders VALUES (?, ?)").run(`O${i}`, "备注".repeat(200));
    db.query("INSERT INTO orders VALUES ('LAST', 'still in the WAL')").run(); // not checkpointed: the copy must have it
    expect(backupWorkDir(db.filename)).toBe(dir);
    // folders killed runs left (an unencrypted copy inside, finally never ran) go before the backup starts, however new
    mkdirSync(join(dir, ".offsite-backup-old"));
    writeFileSync(join(dir, ".offsite-backup-old", "snapshot.db"), "x");
    utimesSync(join(dir, ".offsite-backup-old"), new Date(Date.now() - 7 * 3600_000), new Date(Date.now() - 7 * 3600_000));
    mkdirSync(join(dir, ".offsite-backup-new"));
    writeFileSync(join(dir, ".offsite-backup-new", "snapshot.db"), "y");
    writeFileSync(join(dir, ".offsite-backup-is-a-file"), "z");
    const puts: Put[] = [];
    const spill = (db.query("PRAGMA cache_spill").get() as { cache_spill: number }).cache_spill;
    const r = await withBackupEnv(() => runOffsiteBackup((p) => vacuumInto(db, p), { workDir: dir, dbBytes: databaseBytes(db), put: recorder(puts), at: new Date("2026-11-20T11:00:00Z") }));
    expect(r.status).toBe("ok");
    // the copy runs with a small spill size (so its pages do not pile up in memory); the connection gets its own back
    expect((db.query("PRAGMA cache_spill").get() as { cache_spill: number }).cache_spill).toBe(spill);
    expect(r.summary).toContain("backups/app-2026-11-20T11-00-00-000Z.db.gz.enc");
    expect(puts).toHaveLength(1);
    expect(puts[0]!.streamed).toBe(true);
    expect(puts[0]!.url).toBe("https://test-bucket.s3.ap-southeast-1.amazonaws.com/backups/app-2026-11-20T11-00-00-000Z.db.gz.enc");
    // the signature covers the bytes that went up
    expect(puts[0]!.headers["x-amz-content-sha256"]).toBe(sha(puts[0]!.body));
    expect(puts[0]!.headers.authorization).toStartWith("AWS4-HMAC-SHA256 Credential=AKIDTEST/");
    writeFileSync(join(dir, "restored.db"), openBackup(puts[0]!.body, privateKey));
    const copy = new Database(join(dir, "restored.db"), { readonly: true });
    expect((copy.query("SELECT COUNT(*) n FROM orders").get() as { n: number }).n).toBe(301);
    expect((copy.query("SELECT note FROM orders WHERE id = 'LAST'").get() as { note: string }).note).toBe("still in the WAL");
    copy.close();
    const left = () => readdirSync(dir).filter((n) => n.startsWith(".offsite-backup-")).sort();
    expect(left()).toEqual([]);
    // a refused upload is an error (the job alerts) and still cleans up
    const bad = await withBackupEnv(() => runOffsiteBackup((p) => vacuumInto(db, p), { workDir: dir, put: recorder([], 403) }));
    expect(bad).toMatchObject({ status: "error" });
    expect(bad.summary).toContain("HTTP 403");
    expect(left()).toEqual([]);
    // a snapshot that fails is an error too, not a crash of the jobs process
    const broken = await withBackupEnv(() => runOffsiteBackup(() => { throw new Error("disk full"); }, { workDir: dir, put: recorder([]) }));
    expect(broken).toEqual({ status: "error", summary: "异地备份失败：disk full" });
    expect(left()).toEqual([]);
    // not room for twice the database: no copy is made, nothing goes up, and the job says why (it alerts on "error")
    const need = databaseBytes(db);
    const tight: Put[] = [];
    mkdirSync(join(dir, ".offsite-backup-killed"));
    let asked = "";
    const skipped = await withBackupEnv(() => runOffsiteBackup(() => { throw new Error("must not copy"); }, { workDir: dir, dbBytes: need, put: recorder(tight), freeBytes: (d) => { asked = d; return need * 2 - 1; } }));
    expect(skipped.status).toBe("error");
    expect(skipped.summary).toStartWith("异地备份跳过：硬盘不够");
    expect(asked).toBe(dir);
    expect(tight).toHaveLength(0);
    expect(left()).toEqual([]); // the leftover still went
    // exactly twice is enough
    expect((await withBackupEnv(() => runOffsiteBackup((p) => vacuumInto(db, p), { workDir: dir, dbBytes: need, put: recorder(tight), freeBytes: () => need * 2 }))).status).toBe("ok");
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the size a copy takes, the free disk, and the sweep of unfinished folders", () => {
  const dir = mkdtempSync(join(tmpdir(), "aiqq-size-"));
  try {
    const db = new Database(join(dir, "app.db"));
    db.run("PRAGMA journal_mode = WAL");
    db.run("CREATE TABLE t (x TEXT)");
    for (let i = 0; i < 50; i++) db.query("INSERT INTO t VALUES (?)").run("x".repeat(3000));
    // the WAL's pages count too (the file alone is behind until a checkpoint)
    expect(databaseBytes(db)).toBeGreaterThanOrEqual(150_000);
    expect(databaseBytes(db)).toBeGreaterThanOrEqual(statSync(join(dir, "app.db")).size);
    db.close();
    expect(freeDiskBytes(dir)).toBeGreaterThan(0);
    expect(freeDiskBytes(join(dir, "nope"))).toBe(Infinity);
    mkdirSync(join(dir, ".offsite-backup-a", "deep"), { recursive: true });
    writeFileSync(join(dir, ".offsite-backup-b"), "");
    writeFileSync(join(dir, "offsite-backup-keep"), "");
    expect(sweepBackupLeftovers(dir)).toBe(2);
    expect(readdirSync(dir).filter((n) => n.includes("offsite")).sort()).toEqual(["offsite-backup-keep"]);
    expect(sweepBackupLeftovers(join(dir, "nope"))).toBe(0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// size), one that is an exact multiple of it, an empty one, and real databases; one AES-GCM stream per file (one fresh key and
// one 12-byte nonce in the header, one tag at the end), so no nonce is used twice, within a file or across backups.
test.skipIf(!PRIVATE_TREE)("restore-backup.ts opens what sealBackupFile writes: over 64 KB, a multiple of 64 KB, empty, and real databases", async () => {
  const dir = mkdtempSync(join(tmpdir(), "aiqq-roundtrip-"));
  try {
    const pem = join(dir, "k.pem");
    writeFileSync(pem, privateKey);
    const restore = (enc: string, out: string) => Bun.spawnSync(["bun", join(import.meta.dir, "../../deploy/restore-backup.ts"), enc, pem, out]);
    const bytes = (n: number) => Buffer.from(Array.from({ length: n }, (_, i) => (i * 2654435761) % 256));
    const cases: [string, Buffer][] = [["over-64k", bytes(3 * 65536 + 1234)], ["exact-64k-multiple", bytes(4 * 65536)], ["one-chunk", bytes(65536)], ["empty", Buffer.alloc(0)]];
    for (const [name, plain] of cases) {
      writeFileSync(join(dir, `${name}.in`), plain);
      await sealBackupFile(join(dir, `${name}.in`), join(dir, `${name}.enc`), pubB64, { bytes: plain.length });
      const p = restore(join(dir, `${name}.enc`), join(dir, `${name}.out`));
      expect(p.exitCode).toBe(0);
      expect(readFileSync(join(dir, `${name}.out`)).equals(plain)).toBe(true);
    }
    // an empty database (no tables) and a real one, copied by SQLite, restored and opened
    const empty = new Database(join(dir, "empty.db"));
    vacuumInto(empty, join(dir, "empty.copy"));
    empty.close();
    const full = new Database(join(dir, "full.db"));
    full.run("CREATE TABLE orders (id INTEGER PRIMARY KEY, note TEXT)");
    for (let i = 0; i < 400; i++) full.query("INSERT INTO orders (note) VALUES (?)").run(`订单 ${i} ` + "备注".repeat(50));
    vacuumInto(full, join(dir, "full.copy"));
    full.close();
    for (const name of ["empty", "full"]) {
      await sealBackupFile(join(dir, `${name}.copy`), join(dir, `${name}.copy.enc`), pubB64);
      expect(restore(join(dir, `${name}.copy.enc`), join(dir, `${name}.restored.db`)).exitCode).toBe(0);
      expect(readFileSync(join(dir, `${name}.restored.db`)).equals(readFileSync(join(dir, `${name}.copy`)))).toBe(true);
      const back = new Database(join(dir, `${name}.restored.db`), { readonly: true });
      const tables = back.query("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[];
      expect(tables.map((t) => t.name)).toEqual(name === "empty" ? [] : ["orders"]);
      if (name === "full") expect((back.query("SELECT COUNT(*) n FROM orders").get() as { n: number }).n).toBe(400);
      back.close();
    }
    // the same file sealed twice: a different key and nonce each time, and the nonce is GCM's 12 bytes
    await sealBackupFile(join(dir, "over-64k.in"), join(dir, "again.enc"), pubB64);
    const h1 = backupHeader(readFileSync(join(dir, "over-64k.enc"))) as { iv: string; key: string };
    const h2 = backupHeader(readFileSync(join(dir, "again.enc"))) as { iv: string; key: string };
    expect(Buffer.from(h1.iv, "base64")).toHaveLength(12);
    expect(h1.iv).not.toBe(h2.iv);
    expect(h1.key).not.toBe(h2.key);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 60_000);

test("an in-memory database works in the temp folder; BACKUP_WORK_DIR overrides", () => {
  const env = { ...process.env };
  try {
    delete process.env.BACKUP_WORK_DIR;
    expect(backupWorkDir(":memory:")).toBe(tmpdir());
    expect(backupWorkDir("")).toBe(tmpdir());
    expect(backupWorkDir("/data/shops/demo/app.db")).toBe("/data/shops/demo");
    process.env.BACKUP_WORK_DIR = "/var/tmp/bk";
    expect(backupWorkDir("/data/shops/demo/app.db")).toBe("/var/tmp/bk");
  } finally {
    process.env = env;
  }
});

// Weekly upload archive (2026-10-22): the upload folders go into the same
// sealed format under backups/files/, and deploy/restore-backup.ts opens it.
test.skipIf(!PRIVATE_TREE)("the weekly files backup tars the upload folders, seals them and puts them under backups/files/", async () => {
  const root = mkdtempSync(join(tmpdir(), "aiqq-uploads-"));
  const work = mkdtempSync(join(tmpdir(), "aiqq-restore-"));
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, ...Array.from({ length: 3000 }, (_, i) => i % 251)]);
  const longName = `${"p".repeat(120)}.webp`;
  mkdirSync(join(root, "agent-logos"), { recursive: true });
  mkdirSync(join(root, "payment-assets", "sub"), { recursive: true });
  writeFileSync(join(root, "agent-logos", "a1.png"), png);
  writeFileSync(join(root, "payment-assets", "sub", longName), "qr");
  writeFileSync(join(root, "index.html"), "not an upload");
  const env = { ...process.env };
  process.env.BACKUP_PUBLIC_KEY = Buffer.from(publicKey).toString("base64");
  process.env.BACKUP_S3_BUCKET = "test-bucket";
  process.env.BACKUP_AWS_ACCESS_KEY_ID = "AKIDTEST";
  process.env.BACKUP_AWS_SECRET_ACCESS_KEY = "secret";
  const puts: Put[] = [];
  try {
    const r = await runFilesBackup({ root, workDir: work, at: new Date("2026-10-25T04:30:00Z"), put: recorder(puts) });
    expect(r.status).toBe("ok");
    expect(puts).toHaveLength(1);
    expect(puts[0]!.streamed).toBe(true);
    expect(puts[0]!.headers["x-amz-content-sha256"]).toBe(sha(puts[0]!.body));
    expect(readdirSync(work)).toEqual([]); // the tar and the sealed file are gone
    expect(puts[0]!.url).toBe("https://test-bucket.s3.ap-southeast-1.amazonaws.com/backups/files/uploads-2026-10-25T04-30-00-000Z.tar.gz.enc");
    expect(puts[0]!.headers.authorization).toStartWith("AWS4-HMAC-SHA256 Credential=AKIDTEST/");
    expect(Buffer.from(puts[0]!.body).includes(png.subarray(0, 64))).toBe(false);
    expect(backupHeader(puts[0]!.body)).toMatchObject({ kind: "files", files: 2 });
    const enc = join(work, "u.tar.gz.enc"), pem = join(work, "k.pem"), out = join(work, "out");
    writeFileSync(enc, puts[0]!.body); writeFileSync(pem, privateKey);
    const p = Bun.spawnSync(["bun", join(import.meta.dir, "../../deploy/restore-backup.ts"), enc, pem, "--extract", out]);
    expect(p.exitCode).toBe(0);
    expect(Buffer.from(readFileSync(join(out, "agent-logos", "a1.png")))).toEqual(png);
    expect(readFileSync(join(out, "payment-assets", "sub", longName), "utf8")).toBe("qr");
    expect(existsSync(join(out, "index.html"))).toBe(false);
    // a failed upload is an error (the job alerts)
    const bad = await runFilesBackup({ root, workDir: work, put: recorder([], 403) });
    expect(bad.status).toBe("error");
    // not room for twice the uploads: skipped with a reason, nothing goes up
    const none: Put[] = [];
    const skipped = await runFilesBackup({ root, workDir: work, put: recorder(none), freeBytes: () => 1000 });
    expect(skipped.status).toBe("error");
    expect(skipped.summary).toStartWith("上传文件归档跳过：硬盘不够");
    expect(none).toHaveLength(0);
    expect(readdirSync(work).filter((n) => n.startsWith(".offsite-backup-"))).toEqual([]);
  } finally {
    process.env = env;
    rmSync(root, { recursive: true, force: true }); rmSync(work, { recursive: true, force: true });
  }
  expect((await runFilesBackup({ root })).status).toBe("noop");
});
