-- 卡券码静态加密：加 code_hash 列（SHA-256 hex，用于去重；code 列存 enc:v1: 加密值）
-- 幂等：列已存在时跳过（SQLite 无 IF NOT EXISTS ADD COLUMN，用 pragma 检查由迁移器处理，此处保持简单幂等风格）
ALTER TABLE voucher_codes ADD COLUMN code_hash TEXT NOT NULL DEFAULT '';
