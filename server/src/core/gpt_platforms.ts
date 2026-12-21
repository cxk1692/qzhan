// GPT 代充平台.
//
// Every platform a shop can use for GPT 自动代充 is one row here. We write the code that talks to it (modules/gpt_auto.ts GPT_ENGINES,
// (「运营 › 代充平台」, the signed state's gptPlatforms) and pastes their own key. Plain data, no imports: the 总控台 and the tests read it too.
//
// every shop that has the 功能挂件 gpt_auto.
export type GptPlatformDef = {
  /** = api_instances.type and the engine's key */
  key: string;
  name: string;
  /** where its API is; the only hosts the 中转 passes for it */
  hosts: string[];
  baseUrl: string;
  /** own_cards: the owner's own cards on the platform pay (more to look after); balance: the platform pays from the owner's balance there */
  kind: "own_cards" | "balance";
  /** short labels beside the name, for what an owner compares platforms by; only what the platform itself says today ([] = none) */
  tags: string[];
  /** said beside the name while nobody has reported a real order that went through; "" once someone has */
  unproven: string;
  /** one line for the owner and the 总控台 */
  desc: string;
  /** what the owner pastes (the second may be "" for a platform with one key) */
  keyLabel: string;
  secretLabel: string;
  /** where the owner gets the key, step by step, in plain words */
  howTo: string[];
  site: string;
  /** where an owner without an account signs up: the project author's invite link ("" = the platform has none) */
  signup: string;
  /** the invite code that link carries, shown so it can be typed in when the sign-up page doesn't fill it in ("" = none) */
  inviteCode: string;
};

/** OrbitCard only takes sign-ups with an invite code: this is the project author's. */
export const ORBITCARD_INVITE_CODE = "JZSCL6U8UE";
export const ORBITCARD_SIGNUP_URL = `https://orbitcard.cc/register/${ORBITCARD_INVITE_CODE}`;

/** ZovoCard: the project author's invite code. */
export const ZOVOCARD_INVITE_CODE = "RSR37VBR";
export const ZOVOCARD_SIGNUP_URL = `https://zovocard.com/register?invite=${ZOVOCARD_INVITE_CODE}`;

/**
 * Offered first on the GPT page, and picked beforehand for a product, until the owner makes another one the default (gpt_default_platform).
 * ZovoCard: its deposits start small, which is easier for a new shop. Only an offer: any platform can be connected, swapped or removed at any time.
 */
export const GPT_DEFAULT_PLATFORM = "zovocard";

export const GPT_PLATFORMS: readonly GptPlatformDef[] = [
  {
    key: "zovocard",
    name: "ZovoCard",
    hosts: ["zovocard.com"],
    baseUrl: "https://zovocard.com/openapi/v1",
    kind: "balance",
    tags: ["支持小额充值"], // its 充值 page: 10 USDT / USDC at least (2026-12)
    unproven: "新接入，未经真单验证", // written from its API doc, tested against a stand-in only
    desc: "从你在 ZovoCard 的账户余额扣款，用你名下的 ZovoCard 卡付款开通。充值可以从小额开始，单笔最低 10 USDT",
    keyLabel: "App Secret（sk_ 开头）",
    secretLabel: "",
    howTo: [
      `还没有 ZovoCard 账户：点下面的「注册 ZovoCard」，链接里已经带上了邀请码 ${ZOVOCARD_INVITE_CODE}。`,
      "登录 zovocard.com，在「充值」页充 USDT 或 USDC。可以从小额开始，单笔最低 10 USDT（以充值页写的为准）。第一次要充够办一单的钱：套餐价格，再加开卡费、服务费和汇率的零头。",
      "申请 GPT 直充 API 的权限：在 ZovoCard 提交「工单」，写明要用 API 做 GPT 直充，等对方开通（会员等级到了「超级 SVIP」会自动开通）。没开通之前，这里的测试连接通不过。",
      "在 ZovoCard 开一张卡。系统不会替你开卡，只从你账户里状态正常的卡里挑一张付款：一张卡同时只办一单，能办的单数也有限，单多就多开几张。你自己要用的卡别放在这个账户里。",
      "打开「开发者」页面创建密钥：「IP 白名单」填你这台服务器的公网 IP（在租服务器的网站上能看到），「消费限额」填一个你能接受的数。App Secret 只显示一次，复制下来贴到下面，点「保存并测试连接」。",
      "打开总开关以后，先用自己的 ChatGPT 账号买一单试试，办成了再卖给顾客。",
    ],
    site: "https://zovocard.com",
    signup: ZOVOCARD_SIGNUP_URL,
    inviteCode: ZOVOCARD_INVITE_CODE,
  },
  {
    key: "orbitcard",
    name: "OrbitCard",
    hosts: ["orbitcard.cc"],
    baseUrl: "https://orbitcard.cc",
    kind: "own_cards",
    tags: [],
    unproven: "",
    desc: "用你在 OrbitCard 上的虚拟卡付款开通。你要先往 OrbitCard 商户账户里充钱，系统自动开卡、按每单差多少给卡补钱",
    keyLabel: "API Key",
    secretLabel: "Secret",
    howTo: [
      `还没有 OrbitCard 账户：点下面的「注册 OrbitCard」。OrbitCard 注册必须填邀请码，链接里已经带上了邀请码 ${ORBITCARD_INVITE_CODE}。`,
      "登录 orbitcard.cc，打开「开发者」页面，点「创建 API Key」。",
      "权限勾这几项：account:read、products:read、cards:create、cards:read、cards:manage、cards:fund、transactions:read、subscriptions:read、subscriptions:create。不要勾 cards:sensitive（看完整卡号用不到）。",
      "IP 白名单留空：Q站 的请求从中转出去，出口地址不固定，填了会连不上。",
      "创建后 Secret 只显示一次：把 API Key 和 Secret 都复制下来，贴到下面，点「保存并测试连接」。",
      "在 OrbitCard 商户账户里先充一点钱（比如 $50），自己下一单试试，跑通了再打开总开关。",
    ],
    site: "https://orbitcard.cc",
    signup: ORBITCARD_SIGNUP_URL,
    inviteCode: ORBITCARD_INVITE_CODE,
  },
];

export const gptPlatformDef = (key: string): GptPlatformDef | undefined => GPT_PLATFORMS.find((p) => p.key === key);
/** the platform whose API lives at this host ("" = none) */
export function gptPlatformOfHost(host: string): string {
  const h = host.trim().toLowerCase();
  return GPT_PLATFORMS.find((p) => p.hosts.some((x) => h === x || h.endsWith(`.${x}`)))?.key ?? "";
}
/** the instance the GPT page keeps for a platform (one per platform in a shop) */
export const gptInstanceKey = (platform: string) => `gpt-${platform}`;
