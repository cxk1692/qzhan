#!/usr/bin/env python3
"""Q站 官网的标题字（思源宋体 / Noto Serif SC 粗体，SIL OFL 1.1）切片生成器。

为什么自己托管：国内打不开 Google Fonts。为什么切片：整套字 10MB 以上，浏览器只下页面用到的那几片。
留下的字：GB2312 一级常用字 3755 个 + 官网和开店页面用到的所有字 + 常用标点和英文数字。
来源：npm 包 @fontsource/noto-serif-sc 5.3.1 的 700 粗体切片（它本身就按 Google 的方式切好了），
每片再去掉不常用的字，重新算 unicode-range。

用法（要 python3、fonttools、brotli；在 app/ 下运行）：
  npm pack @fontsource/noto-serif-sc@5.3.1 && tar xzf fontsource-noto-serif-sc-5.3.1.tgz
  python3 web/fonts-src/qz-serif.py package
它会重写 web/public/fonts/qz-serif/ 和 web/src/qzFont.ts 里的文件名（文件名带内容哈希，可以放心长期缓存）。
官网加了生僻字、标题里出现方框或别的字体时，重跑一次就行。
"""
import glob, hashlib, io, os, re, shutil, sys

from fontTools.subset import Options, Subsetter
from fontTools.ttLib import TTFont

pkg = sys.argv[1] if len(sys.argv) > 1 else "package"
here = os.path.dirname(os.path.abspath(__file__))
web = os.path.dirname(here)
out = os.path.join(web, "public", "fonts", "qz-serif")

want = set(range(0x20, 0x7F)) | set(range(0xA0, 0x100)) | set(range(0x2000, 0x2070)) | set(range(0x3000, 0x3040)) | set(range(0xFF00, 0xFFF0)) | {0x00D7, 0x2192, 0x2190, 0x2193, 0x2191, 0x2715, 0x2713}
for hi in range(0xB0, 0xD8):
    for lo in range(0xA1, 0xFF):
        try:
            want.add(ord(bytes([hi, lo]).decode("gb2312")))
        except UnicodeDecodeError:
            pass
for f in glob.glob(os.path.join(web, "src", "Qzhan*.tsx")) + [os.path.join(web, "src", "qzPromo.ts")]:
    want |= {ord(c) for c in open(f, encoding="utf8").read() if ord(c) >= 0x20}


def ranges(cps):
    cps = sorted(cps)
    out, start, prev = [], cps[0], cps[0]
    for c in cps[1:] + [None]:
        if c is not None and c == prev + 1:
            prev = c
            continue
        out.append(f"U+{start:x}" if start == prev else f"U+{start:x}-{prev:x}")
        if c is not None:
            start = prev = c
    return ",".join(out)


def parse(r):
    s = set()
    for part in r.split(","):
        part = part.strip()[2:]
        if "-" in part:
            a, b = part.split("-")
            s |= set(range(int(a, 16), int(b, 16) + 1))
        else:
            s.add(int(part, 16))
    return s


# each slice only answers for its own unicode-range (the font files also hold a space and a few shared glyphs;
# if those went into every range, the browser would download every slice for a page with a space on it)
slice_range = {os.path.basename(f): parse(r) for f, r in re.findall(r"url\(\./files/([^)]+\.woff2)\)[^;]*;\s*unicode-range:\s*([^;]+);", open(os.path.join(pkg, "700.css"), encoding="utf8").read())}

shutil.rmtree(out, ignore_errors=True)
os.makedirs(out)
rules, total, n = [], 0, 0
for src in sorted(glob.glob(os.path.join(pkg, "files", "noto-serif-sc-*-700-normal.woff2"))):
    if "vietnamese" in src or "cyrillic" in src or "latin-ext" in src:
        continue
    font = TTFont(src)
    keep = sorted(set(font.getBestCmap()) & want & slice_range.get(os.path.basename(src), set()))
    if not keep:
        continue
    opts = Options()
    opts.flavor = "woff2"
    opts.layout_features = ["*"]
    opts.name_IDs = ["*"]
    opts.notdef_outline = True
    sub = Subsetter(opts)
    sub.populate(unicodes=keep)
    sub.subset(font)
    buf = io.BytesIO()
    font.flavor = "woff2"
    font.save(buf)
    data = buf.getvalue()
    name = f"s{n:02d}.{hashlib.sha256(data).hexdigest()[:10]}.woff2"
    open(os.path.join(out, name), "wb").write(data)
    rules.append("@font-face{font-family:\"Q Serif\";font-style:normal;font-weight:700;font-display:swap;"
                 f"src:url(./{name}) format(\"woff2\");unicode-range:{ranges(keep)}}}")
    total += len(data)
    n += 1

css = "/* 思源宋体 / Noto Serif SC 粗体切片，SIL OFL 1.1（见 OFL.txt）。由 web/fonts-src/qz-serif.py 生成，别手改。 */\n" + "\n".join(rules) + "\n"
css_name = f"qz-serif.{hashlib.sha256(css.encode()).hexdigest()[:10]}.css"
open(os.path.join(out, css_name), "w", encoding="utf8").write(css)
shutil.copy(os.path.join(pkg, "LICENSE"), os.path.join(out, "OFL.txt"))

ts = os.path.join(web, "src", "qzFont.ts")
src = open(ts, encoding="utf8").read()
src = re.sub(r'/fonts/qz-serif/qz-serif\.[0-9a-f]+\.css', f"/fonts/qz-serif/{css_name}", src)
open(ts, "w", encoding="utf8").write(src)
print(f"{n} slices, {total / 1024:.0f} KB, {len(want)} code points wanted -> {css_name}")
