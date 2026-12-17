-- 2026-10-21 前端改版：邮件跟着订单语言。顾客用英文下的单，邮件用这里的英文字段
--（后台「邮箱」里可改）；英文字段留空的模板照旧发中文。给代理和店主的邮件只有中文。
ALTER TABLE `email_templates` ADD COLUMN `subject_en` text NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE `email_templates` ADD COLUMN `preheader_en` text NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE `email_templates` ADD COLUMN `chip_en` text NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE `email_templates` ADD COLUMN `title_en` text NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE `email_templates` ADD COLUMN `body_en` text NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE `email_templates` ADD COLUMN `button_label_en` text NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE `email_templates` ADD COLUMN `notice_en` text NOT NULL DEFAULT '';
--> statement-breakpoint
UPDATE email_templates SET
  subject_en = CASE key
    WHEN 'order_delivered' THEN 'Paid and delivered · Order {{order_id}}'
    WHEN 'order_backfill' THEN 'Your back-ordered item has arrived · Order {{order_id}}'
    WHEN 'order_paid' THEN 'Payment received, we are on it · Order {{order_id}}'
    WHEN 'order_in_review' THEN 'Payment received, order under review · Order {{order_id}}'
    WHEN 'order_processing_reminder' THEN 'Your order is still being processed · Order {{order_id}}'
    WHEN 'refund_arrived' THEN 'Refund of ¥{{amount}} sent · Order {{order_id}}'
    WHEN 'card_delivered' THEN 'Your card is active, ending {{card_last4}}'
    WHEN 'recharge_done' THEN 'Card top-up received · ending {{card_last4}}'
    WHEN 'gpt_subscription_succeeded' THEN 'ChatGPT top-up done · Order {{order_id}}'
    WHEN 'gpt_subscription_failed' THEN 'ChatGPT top-up did not go through · Order {{order_id}}'
    WHEN 'gpt_captcha_required' THEN 'We need your help with a verification · Order {{order_id}}'
    WHEN 'order_email_changed' THEN 'The email on your order was changed · Order {{order_id}}'
  END,
  preheader_en = CASE key
    WHEN 'order_delivered' THEN '{{summary}}'
    WHEN 'order_backfill' THEN 'The item that was out of stock has been sent'
    WHEN 'order_paid' THEN '{{spec_name}}: we will email you again when it is done'
    WHEN 'order_in_review' THEN 'Usually done within a few hours'
    WHEN 'order_processing_reminder' THEN 'We have not forgotten your order'
    WHEN 'refund_arrived' THEN 'Returned to: {{method}}'
    WHEN 'card_delivered' THEN 'See the full card details on the site'
    WHEN 'recharge_done' THEN 'Top-up ${{amount}}, balance now ${{balance}}'
    WHEN 'gpt_subscription_succeeded' THEN '{{plan_name}} is active'
    WHEN 'gpt_subscription_failed' THEN 'We will contact you shortly'
    WHEN 'gpt_captcha_required' THEN 'We continue once the verification is done'
    WHEN 'order_email_changed' THEN 'The order email is now {{new_email_masked}}'
  END,
  chip_en = CASE key
    WHEN 'order_delivered' THEN '{{progress}}'
    WHEN 'order_backfill' THEN '{{progress}}'
    WHEN 'order_paid' THEN 'In progress'
    WHEN 'order_in_review' THEN 'Under review'
    WHEN 'order_processing_reminder' THEN 'In progress'
    WHEN 'refund_arrived' THEN 'Refunded'
    WHEN 'card_delivered' THEN 'Active'
    WHEN 'recharge_done' THEN 'Received'
    WHEN 'gpt_subscription_succeeded' THEN 'Done'
    WHEN 'gpt_subscription_failed' THEN 'Not done'
    WHEN 'gpt_captcha_required' THEN 'Needs you'
    WHEN 'order_email_changed' THEN 'Security notice'
  END,
  title_en = CASE key
    WHEN 'order_delivered' THEN 'Paid and delivered'
    WHEN 'order_backfill' THEN 'Back in stock and sent to you'
    WHEN 'order_paid' THEN 'Payment received, we are on it'
    WHEN 'order_in_review' THEN 'Payment received, order under review'
    WHEN 'order_processing_reminder' THEN 'Your order is still being processed'
    WHEN 'refund_arrived' THEN 'Refund sent'
    WHEN 'card_delivered' THEN 'Your card is active'
    WHEN 'recharge_done' THEN 'Top-up received'
    WHEN 'gpt_subscription_succeeded' THEN 'Top-up done'
    WHEN 'gpt_subscription_failed' THEN 'This top-up did not go through'
    WHEN 'gpt_captcha_required' THEN 'We need your help with a verification'
    WHEN 'order_email_changed' THEN 'The email on your order was changed'
  END,
  body_en = CASE key
    WHEN 'order_delivered' THEN 'Thank you for your purchase. Below is what this payment has delivered; please use it soon or keep it safe.'
    WHEN 'order_backfill' THEN 'The item in order {{order_id}} that was out of stock has now been sent.'
    WHEN 'order_paid' THEN 'This item takes a little time to process. We will send another email when it is done; there is no need to order again.'
    WHEN 'order_in_review' THEN 'To keep your payment safe, this order needs a quick manual check, usually done within a few hours. We will email you when it is done; there is no need to order again.'
    WHEN 'order_processing_reminder' THEN '{{spec_name}} is taking longer than usual. We are following up and will email you as soon as it is done; there is no need to order again.'
    WHEN 'refund_arrived' THEN 'This refund has been returned. It usually arrives at once; some banks take 1 to 3 business days to show it.'
    WHEN 'card_delivered' THEN 'The card number, expiry and CVV never appear in any email. Tap the button below and use the cardholder name and the ID number you gave when applying to view them. The CVV is shown only once and is deleted 7 days after the card is opened.'
    WHEN 'recharge_done' THEN 'Your card top-up has been credited.'
    WHEN 'gpt_subscription_succeeded' THEN '{{plan_name}} is now active on {{account}}. Sign in to ChatGPT again to see it.'
    WHEN 'gpt_subscription_failed' THEN '{{plan_name}} could not be completed this time. We will sort it out shortly (retry or refund); you can also contact support on the site.'
    WHEN 'gpt_captcha_required' THEN 'Setting up {{plan_name}} for {{account}} needs a one-time manual verification. Go back to Track order on the site and follow the steps; we continue as soon as it is done.'
    WHEN 'order_email_changed' THEN 'The delivery email for order {{order_id}} was just changed to {{new_email_masked}}; later emails go to the new address. If you did not ask for this, contact support on the site right away.'
  END,
  button_label_en = CASE key
    WHEN 'order_delivered' THEN 'View order on the site'
    WHEN 'order_backfill' THEN 'View order on the site'
    WHEN 'order_paid' THEN 'View progress'
    WHEN 'order_in_review' THEN 'View order'
    WHEN 'order_processing_reminder' THEN 'View progress'
    WHEN 'refund_arrived' THEN 'View order'
    WHEN 'card_delivered' THEN 'View full card details'
    WHEN 'gpt_subscription_succeeded' THEN 'View order'
    WHEN 'gpt_subscription_failed' THEN 'View order'
    WHEN 'gpt_captcha_required' THEN 'Complete verification'
    ELSE ''
  END,
  notice_en = CASE key
    WHEN 'order_delivered' THEN 'Codes are as good as cash: do not forward them or share screenshots. We will never ask you for your codes.'
    WHEN 'order_backfill' THEN 'Codes are as good as cash: do not forward them or share screenshots.'
    WHEN 'card_delivered' THEN 'We will never ask for your card number or CVV by email, phone or chat. Card details are as good as cash: do not forward them or share screenshots.'
    WHEN 'order_email_changed' THEN 'Codes and details are sent only to the order email.'
    ELSE ''
  END
WHERE key IN ('order_delivered', 'order_backfill', 'order_paid', 'order_in_review', 'order_processing_reminder', 'refund_arrived', 'card_delivered', 'recharge_done',
  'gpt_subscription_succeeded', 'gpt_subscription_failed', 'gpt_captcha_required', 'order_email_changed');
