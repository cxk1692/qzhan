-- GPT 代充：存人机验证链接（AES 加密）（幂等）
ALTER TABLE gpt_subscriptions ADD COLUMN captcha_url_enc TEXT;
