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

export const GPT_PLATFORMS: readonly GptPlatformDef[] = [
  {
    key: "orbitcard",
    name: "OrbitCard",
    hosts: ["orbitcard.cc"],
    baseUrl: "https://orbitcard.cc",
    kind: "own_cards",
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
