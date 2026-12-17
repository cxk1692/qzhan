// 单店版 (open source): the shop's pages say 「由 Q站 搭建」 with a link to the project, and a redistributor must keep it
// (ADDITIONAL-TERMS.md 1, GPL-3.0 section 7(b)). A shop we host keeps its old line. One component for every footer.
import { isHostedShop, isSelfHosted, QZHAN_PROJECT_URL } from "./brand";

export function BuiltWith({ lang = "zh", className }: { lang?: string; className?: string }) {
  if (isSelfHosted()) {
    return <a href={QZHAN_PROJECT_URL} target="_blank" rel="noopener" className={className} data-built-with="">{lang === "en" ? "Built with Q站" : "由 Q站 搭建"}</a>;
  }
  if (isHostedShop()) return <span className={className}>{lang === "en" ? "Technical service by Q站" : "Q站提供技术服务支持"}</span>;
  return null;
}
