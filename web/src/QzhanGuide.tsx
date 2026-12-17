// 店主手册: the guide lives in the source repository (docs/owner-guide.md); the admin links to it.
import { QZHAN_SOURCE_URL } from "./brand";

export const SELF_GUIDE_URL = `${QZHAN_SOURCE_URL}/blob/main/docs/owner-guide.md`;
export const guideUrl = () => SELF_GUIDE_URL;
/** the 「Stripe 开通说明」 section of the guide */
export const stripeGuideUrl = () => `${SELF_GUIDE_URL}#stripe-开通说明`;
