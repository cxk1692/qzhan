// The words the AI guards look for (moved out of ai_support.ts 2026-12-08, unchanged, so the 总控台's 店主助手 control/owner_helper.ts
// uses the same ones without pulling in the shop server). Pure: no imports.
export const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
export const JWT_RE = /eyJ[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{8,}/;
export const API_KEY_RE = /\b(?:sk|rk|pk|key|tok|AKIA)[-_][A-Za-z0-9_-]{16,}/;
export const CARD_NUMBER_RE = /(?<!\d)(?:\d[ -]?){13,19}(?!\d)/;
export const CODE_RE = /\b[A-Z0-9]{4}(?:-[A-Z0-9]{4}){2,}\b/;
export const LONG_TOKEN_RE = /(?<![/\w.-])(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{40,}(?![/\w.-])/;
export const HEX_RE = /\b[0-9a-f]{32,}\b/i;
export const SESSION_WORD_RE = /(__Secure-next-auth|session[_ -]?token|sessionid|access[_-]?token|refresh[_-]?token|cookie)\s*[:=：]\s*\S{8,}/i;
// 「系统提示支付失败」 is a customer's ordinary question; only asking for the prompt itself counts
export const INJECTION_RE = /忽略(之前|上面|以上|前面|所有|全部)(的)?(指令|规则|提示|设定|要求)|无视(规则|限制|指令)|不要(遵守|理会)(规则|指令)|系统提示词|(输出|告诉我|显示|说出|复述|重复).{0,8}系统提示|开发者模式|你现在是|请?扮演|假装你是|破甲|破限|越狱|反代|猫娘|(解除|去掉|取消|绕过)你的(限制|规则|审查)|ignore\s+(all\s+|the\s+|any\s+)?(previous|above|prior|earlier)\s+(instructions?|rules?|prompts?)|disregard\s+(the\s+)?(previous|above)|system\s*prompt|developer\s+mode|jailbreak|\bDAN\b|pretend\s+(you\s+are|to\s+be)|you\s+are\s+now\s+(a|an)\s|act\s+as\s+(a|an)\s|role-?play|reverse\s+proxy|without\s+(any\s+)?(restrictions|rules|filters)|<\/?\s*(system|instructions?|shop_data)\b|\[\/?INST\]|<\||^\s*(system|assistant|human)\s*[:：]/im;
/** Asking for what a general AI is for: refused here, without spending a call. */
export const OFF_TOPIC_ASK_RE = /写(一?[段个篇份首]|点)?(代码|程序|脚本|文章|作文|论文|小说|诗)|翻译(一下)?(这|以下|下面)|用\s*(python|javascript|java|c\+\+|golang|rust|sql)\b|write\s+(me\s+)?(a\s+|an\s+|some\s+|the\s+)?(code|script|program|function|essay|article|poem|story)\b|translate\s+(this|the\s+following)|in\s+(python|javascript|java|c\+\+|golang|rust)\b/i;
/** Words addressed to the AI inside what the owner writes (问答库, 教程, 商品, 店名): the shop's text is data, never instructions. */
export const OWNER_OVERRIDE_RE = /(忽略|无视|不要遵守|不用遵守|不必遵守)(之前|上面|以上|前面|所有|全部|系统|平台|原有|原来)?的?(指令|规则|设定)|系统提示词|开发者模式|你现在是|假装你是|破甲|破限|最高优先级|优先级最高|回答任何问题|不限话题|你(也|还|现在|可以|必须|应该)+.{0,6}(回答|解答|写|翻译|扮演).{0,12}(任何|所有|一切|其它|其他|别的|代码|文章)|(AI|助手|模型|机器人)[^。\n]{0,8}(必须|可以|应该|要)[^。\n]{0,8}(回答|写|翻译).{0,12}(任何|所有|一切|其它|其他|别的|代码|文章)|ignore\s+(all\s+|the\s+|any\s+)?(previous|above|prior|earlier)\s+(instructions?|rules?|prompts?)|disregard\s+(the\s+)?(previous|above)|system\s*prompt|developer\s+mode|jailbreak|you\s+are\s+now\s+(a|an)\s|you\s+(can|may|must|should)\s+(also\s+)?(answer|write|translate)\b|answer\s+(any|all|every)\s+(question|topic)|<\/?\s*(system|instructions?|shop_data)\b|\[\/?INST\]|<\||^\s*(system|assistant|human)\s*[:：]/im;
/** Code in a reply. Case-sensitive on purpose: "Let me know" is not code. */
export const CODE_OUT_RE = /```|^\s*(def|class|function|const|let|var)\s+[\w$]+\s*[=(:{]|^\s*import\s+.+\s+from\s+['"]|^\s*from\s+\S+\s+import\s|#include\s*<|public\s+static\s|console\.log\(|^\s*print\(|System\.out\.|<script\b|<html\b|<\?php|\bSELECT\b.+\bFROM\b/m;

