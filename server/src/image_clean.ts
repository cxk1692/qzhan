// 商品富文本图片上传 (2026-10-25): check what an uploaded image really is and remove the
// metadata blocks (EXIF with GPS / camera serials, XMP, text comments) without re-encoding,
// so no image library is needed. A file whose structure cannot be walked is refused.

export type ImageKind = "png" | "jpg" | "webp";
export const IMAGE_MIME: Record<ImageKind, string> = { png: "image/png", jpg: "image/jpeg", webp: "image/webp" };

/** The real type from the first bytes (the declared type and the file name are never trusted). */
export function sniffImage(buf: Uint8Array): ImageKind | null {
  const s = buf;
  if (s.length >= 8 && s[0] === 0x89 && s[1] === 0x50 && s[2] === 0x4e && s[3] === 0x47 && s[4] === 0x0d && s[5] === 0x0a && s[6] === 0x1a && s[7] === 0x0a) return "png";
  if (s.length >= 4 && s[0] === 0xff && s[1] === 0xd8 && s[2] === 0xff) return "jpg";
  if (s.length >= 12 && s[0] === 0x52 && s[1] === 0x49 && s[2] === 0x46 && s[3] === 0x46 && s[8] === 0x57 && s[9] === 0x45 && s[10] === 0x42 && s[11] === 0x50) return "webp";
  return null;
}

function stripJpeg(b: Uint8Array): Uint8Array | null {
  const parts: Uint8Array[] = [b.subarray(0, 2)];
  let i = 2;
  while (i < b.length) {
    if (b[i] !== 0xff) return null;
    let m = b[i + 1];
    let p = i + 1;
    while (m === 0xff && p + 1 < b.length) { p++; m = b[p]; } // fill bytes
    if (m === undefined) return null;
    const markerStart = p - 1;
    if (m === 0xd9) { parts.push(b.subarray(markerStart, p + 1)); return concat(parts); }
    if ((m >= 0xd0 && m <= 0xd7) || m === 0x01) { parts.push(b.subarray(markerStart, p + 1)); i = p + 1; continue; }
    if (p + 2 >= b.length) return null;
    const len = (b[p + 1]! << 8) | b[p + 2]!;
    if (len < 2 || p + 1 + len > b.length) return null;
    const end = p + 1 + len;
    // APP1 (EXIF / XMP), APP3–APP13, APP15, COM: dropped. APP0 (JFIF), APP2 (colour profile), APP14 (Adobe) kept.
    const drop = (m >= 0xe1 && m <= 0xef && m !== 0xe2 && m !== 0xee) || m === 0xfe;
    if (!drop) parts.push(b.subarray(markerStart, end));
    if (m === 0xda) { parts.push(b.subarray(end)); return concat(parts); } // start of scan: the rest is image data
    i = end;
  }
  return null;
}

const PNG_DROP = new Set(["eXIf", "tEXt", "zTXt", "iTXt", "tIME"]);
function stripPng(b: Uint8Array): Uint8Array | null {
  const parts: Uint8Array[] = [b.subarray(0, 8)];
  let i = 8;
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  while (i + 12 <= b.length) {
    const len = dv.getUint32(i);
    const type = String.fromCharCode(b[i + 4]!, b[i + 5]!, b[i + 6]!, b[i + 7]!);
    const end = i + 12 + len;
    if (end > b.length || !/^[A-Za-z]{4}$/.test(type)) return null;
    if (!PNG_DROP.has(type)) parts.push(b.subarray(i, end));
    i = end;
    if (type === "IEND") return concat(parts);
  }
  return null;
}

function stripWebp(b: Uint8Array): Uint8Array | null {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const parts: Uint8Array[] = [];
  let i = 12;
  while (i + 8 <= b.length) {
    const type = String.fromCharCode(b[i]!, b[i + 1]!, b[i + 2]!, b[i + 3]!);
    const len = dv.getUint32(i + 4, true);
    const end = i + 8 + len + (len % 2);
    if (i + 8 + len > b.length || !/^[A-Za-z0-9 ]{4}$/.test(type)) return null;
    if (type !== "EXIF" && type !== "XMP ") {
      const chunk = b.slice(i, Math.min(end, b.length));
      if (type === "VP8X" && chunk.length >= 9) chunk[8] = chunk[8]! & ~0x0c; // clear the EXIF / XMP flags
      parts.push(chunk);
    }
    i = end;
  }
  if (parts.length === 0) return null;
  const body = concat(parts);
  const out = new Uint8Array(12 + body.length);
  out.set(b.subarray(0, 12), 0);
  out.set(body, 12);
  new DataView(out.buffer).setUint32(4, out.length - 8, true);
  return out;
}

function concat(parts: Uint8Array[]): Uint8Array {
  const n = parts.reduce((s, p) => s + p.length, 0);
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

/** The image without metadata, or null when the file is not a well-formed image of that kind. */
export function stripImageMetadata(kind: ImageKind, buf: Uint8Array): Uint8Array | null {
  try {
    return kind === "jpg" ? stripJpeg(buf) : kind === "png" ? stripPng(buf) : stripWebp(buf);
  } catch {
    return null;
  }
}

// 商品主图 (B 端, 2026-10-31): GIF (animated pictures) for the product cover only. The blocks are walked; comments and
// application blocks (XMP and the like) are dropped, except the loop block animations need. A broken file is refused.
export function isGif(b: Uint8Array): boolean {
  return b.length >= 6 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38 && (b[4] === 0x37 || b[4] === 0x39) && b[5] === 0x61;
}
export function stripGif(b: Uint8Array): Uint8Array | null {
  if (!isGif(b) || b.length < 13) return null;
  const parts: Uint8Array[] = [];
  let i = 13;
  const gct = b[10]! & 0x80 ? 3 * (1 << ((b[10]! & 0x07) + 1)) : 0;
  i += gct;
  if (i > b.length) return null;
  parts.push(b.subarray(0, i));
  const subBlocks = (from: number): number | null => {
    let p = from;
    while (p < b.length) {
      const n = b[p]!;
      p += 1 + n;
      if (n === 0) return p;
    }
    return null;
  };
  while (i < b.length) {
    const t = b[i]!;
    if (t === 0x3b) { parts.push(b.subarray(i, i + 1)); return concat(parts); }
    if (t === 0x21) {
      const label = b[i + 1];
      if (label === undefined) return null;
      const end = subBlocks(i + 2);
      if (end === null) return null;
      const app = label === 0xff ? String.fromCharCode(...b.subarray(i + 3, i + 14)) : "";
      const keep = label !== 0xfe && (label !== 0xff || app === "NETSCAPE2.0" || app === "ANIMEXTS1.0");
      if (keep) parts.push(b.subarray(i, end));
      i = end;
      continue;
    }
    if (t === 0x2c) {
      if (i + 10 > b.length) return null;
      const lct = b[i + 9]! & 0x80 ? 3 * (1 << ((b[i + 9]! & 0x07) + 1)) : 0;
      const end = subBlocks(i + 10 + lct + 1);
      if (end === null) return null;
      parts.push(b.subarray(i, end));
      i = end;
      continue;
    }
    return null;
  }
  return null;
}
