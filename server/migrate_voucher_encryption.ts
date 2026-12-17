// 卡券码加密数据迁移：把现有明文 code 加密为 enc:v1: 格式，并填充 code_hash。
// 运行方式（生产服务器）：
//   VOUCHER_ENCRYPTION_KEY=<32字节base64> bun migrate_voucher_encryption.ts
// 幂等：已加密且有 hash 的行跳过。

import { Database } from "bun:sqlite";
import { encryptVoucherCode, decryptVoucherCode, hashVoucherCode, isVoucherCodeEncrypted } from "./src/voucher_crypto";

const DB_PATH = process.env.VOUCHER_MIGRATE_DB ?? "/data/starry-ai-v2/app.db";

async function main() {
  if (!process.env.VOUCHER_ENCRYPTION_KEY) {
    console.error("VOUCHER_ENCRYPTION_KEY not set");
    process.exit(1);
  }
  const db = new Database(DB_PATH);

  // 确保 code_hash 列存在（幂等）
  const cols = db.query("PRAGMA table_info(voucher_codes)").all() as { name: string }[];
  if (!cols.some((c) => c.name === "code_hash")) {
    db.exec("ALTER TABLE voucher_codes ADD COLUMN code_hash TEXT NOT NULL DEFAULT ''");
    console.log("added code_hash column");
  }

  const rows = db.query("SELECT id, code, code_hash FROM voucher_codes").all() as { id: number; code: string; code_hash: string }[];
  console.log(`total rows: ${rows.length}`);

  let encrypted = 0;
  let hashFilled = 0;
  let skipped = 0;
  let failed = 0;

  const updateBoth = db.prepare("UPDATE voucher_codes SET code = ?, code_hash = ? WHERE id = ?");
  const updateHash = db.prepare("UPDATE voucher_codes SET code_hash = ? WHERE id = ?");

  for (const row of rows) {
    try {
      const plain = await decryptVoucherCode(row.code);
      if (!plain) {
        console.error(`row ${row.id}: decrypt failed, skipping`);
        failed++;
        continue;
      }
      const hash = await hashVoucherCode(plain);
      const needEncrypt = !isVoucherCodeEncrypted(row.code);
      const needHash = !row.code_hash;

      if (!needEncrypt && !needHash) {
        skipped++;
        continue;
      }
      if (needEncrypt) {
        const enc = await encryptVoucherCode(plain);
        updateBoth.run(enc, hash, row.id);
        encrypted++;
      } else {
        updateHash.run(hash, row.id);
        hashFilled++;
      }
    } catch (e) {
      console.error(`row ${row.id} failed: ${e instanceof Error ? e.message : String(e)}`);
      failed++;
    }
  }

  console.log(`done: encrypted=${encrypted}, hashFilled=${hashFilled}, skipped=${skipped}, failed=${failed}`);
  db.close();
  if (failed > 0) process.exit(1);
}

main();
