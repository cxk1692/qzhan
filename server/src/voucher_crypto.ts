// 卡券码静态加密（AES-256-GCM）：防数据库泄露导致批量被盗。
// 密钥来自服务端环境变量 VOUCHER_ENCRYPTION_KEY（32 字节，base64 或 hex）。
// 存储格式与现有 encryptSecret 一致："enc:v1:<base64(iv+ciphertext)>"；
// 无密钥时回退 "plain:<原文>" 并告警（与现有行为一致）。
// 去重用 SHA-256 hex（code_hash 列），避免解密全表比对。

const VOUCHER_KEY_B64 = process.env.VOUCHER_ENCRYPTION_KEY ?? "";
if (!VOUCHER_KEY_B64) console.warn("[security] VOUCHER_ENCRYPTION_KEY not set, voucher AES encryption disabled");

async function getVoucherAesKey(): Promise<CryptoKey | null> {
  if (!VOUCHER_KEY_B64) return null;
  try {
    const raw = /^[0-9a-fA-F]{64}$/.test(VOUCHER_KEY_B64.trim())
      ? Buffer.from(VOUCHER_KEY_B64.trim(), "hex")
      : Buffer.from(VOUCHER_KEY_B64.trim(), "base64");
    if (raw.length !== 32) {
      console.warn("[security] VOUCHER_ENCRYPTION_KEY must be 32 bytes");
      return null;
    }
    return await crypto.subtle.importKey("raw", raw, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  } catch {
    return null;
  }
}

// 加密：返回 "enc:v1:<base64>"；无密钥时返回 "plain:<原文>"
export async function encryptVoucherCode(plain: string): Promise<string> {
  const key = await getVoucherAesKey();
  if (!key) {
    console.warn("[security] encryptVoucherCode without VOUCHER_ENCRYPTION_KEY, storing plaintext");
    return "plain:" + plain;
  }
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(plain));
  const combined = Buffer.concat([Buffer.from(iv), Buffer.from(ct)]);
  return "enc:v1:" + combined.toString("base64");
}

// 解密：支持 enc:v1: / plain: 前缀；无前缀视为历史明文直接返回；失败返回 null
export async function decryptVoucherCode(stored: string | null | undefined): Promise<string | null> {
  if (!stored) return null;
  if (stored.startsWith("plain:")) return stored.slice(6);
  if (!stored.startsWith("enc:v1:")) return stored; // 历史明文（迁移前数据）
  const key = await getVoucherAesKey();
  if (!key) {
    console.warn("[security] decryptVoucherCode without VOUCHER_ENCRYPTION_KEY");
    return null;
  }
  try {
    const combined = Buffer.from(stored.slice(7), "base64");
    const iv = combined.subarray(0, 12);
    const ct = combined.subarray(12);
    const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, ct);
    return new TextDecoder().decode(pt);
  } catch {
    return null;
  }
}

// 是否已加密（enc:v1: 前缀）
export function isVoucherCodeEncrypted(stored: string | null | undefined): boolean {
  return !!stored && stored.startsWith("enc:v1:");
}

// 去重哈希：SHA-256 hex（与加密无关，迁移前后一致）
export async function hashVoucherCode(plain: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(plain));
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
}
