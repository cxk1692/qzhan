// Minimal ustar (POSIX tar) writer / reader for the weekly upload archive
// (2026-10-22). No dependency: the archive holds a few thousand small image
// files at most, and `tar -xf` on any Linux box opens what this writes.
// Long names (> 100 bytes) use the GNU "././@LongLink" entry, which tar reads.
import { closeSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, statSync, writeFileSync, writeSync } from "node:fs";
import { dirname, join, relative } from "node:path";

const BLOCK = 512;

function header(name: string, size: number, mtime: number, type: "0" | "5" | "L"): Buffer {
  const h = Buffer.alloc(BLOCK, 0);
  h.write(name.slice(0, 100), 0, "utf8");
  h.write("0000644\0", 100);
  h.write("0000000\0", 108);
  h.write("0000000\0", 116);
  h.write(size.toString(8).padStart(11, "0") + "\0", 124);
  h.write(Math.max(0, Math.floor(mtime / 1000)).toString(8).padStart(11, "0") + "\0", 136);
  h.write("        ", 148); // checksum placeholder: 8 spaces
  h.write(type, 156);
  h.write("ustar\0", 257);
  h.write("00", 263);
  let sum = 0;
  for (let i = 0; i < BLOCK; i++) sum += h[i]!;
  h.write(sum.toString(8).padStart(6, "0") + "\0 ", 148);
  return h;
}

function entry(name: string, body: Buffer, mtime: number, type: "0" | "5"): Buffer[] {
  const parts: Buffer[] = [];
  if (Buffer.byteLength(name, "utf8") > 100) {
    const n = Buffer.from(name + "\0", "utf8");
    parts.push(header("././@LongLink", n.length, mtime, "L"), n, Buffer.alloc((BLOCK - (n.length % BLOCK)) % BLOCK));
  }
  parts.push(header(name, body.length, mtime, type));
  if (body.length) parts.push(body, Buffer.alloc((BLOCK - (body.length % BLOCK)) % BLOCK));
  return parts;
}

export type TarFile = { name: string; body: Buffer; mtime?: number };

export type UploadFile = { name: string; path: string; size: number; mtime: number };

/**
 * The regular files under the given sub-directories of root, with their sizes (nothing is read). Symlinked
 * directories are followed one level, as the deploy links public/<dir> → shared/uploads/<dir>.
 */
export function listDirectories(root: string, dirs: string[]): { files: UploadFile[]; bytes: number; missing: string[] } {
  const files: UploadFile[] = [];
  const missing: string[] = [];
  let bytes = 0;
  const walk = (abs: string, rel: string) => {
    let names: string[];
    try { names = readdirSync(abs).sort(); } catch { missing.push(rel); return; }
    for (const n of names) {
      const p = join(abs, n);
      let st;
      try { st = lstatSync(p); } catch { continue; }
      if (st.isSymbolicLink()) {
        // a linked directory is the shared upload folder; a linked file is not ours
        try { if (!statSync(p).isDirectory()) continue; } catch { continue; }
        walk(p, `${rel}/${n}`);
      } else if (st.isDirectory()) walk(p, `${rel}/${n}`);
      else if (st.isFile()) {
        files.push({ name: `${rel}/${n}`, path: p, size: st.size, mtime: st.mtimeMs });
        bytes += st.size;
      }
    }
  };
  for (const d of dirs) walk(join(root, d), d);
  return { files, bytes, missing };
}

/** Write those files into a new tar at dst (0600, must not exist), one file in memory at a time (边读边传, 2026-11-20).
 *  A file removed since it was listed is left out. Returns what went in. */
export function tarFilesToFile(list: UploadFile[], dst: string): { files: number; bytes: number } {
  let files = 0, bytes = 0;
  const fd = openSync(dst, "wx", 0o600);
  const write = (b: Buffer) => { for (let off = 0; off < b.length; ) off += writeSync(fd, b, off, b.length - off); };
  try {
    for (const f of list) {
      let body: Buffer;
      try { body = readFileSync(f.path); } catch { continue; }
      bytes += body.length;
      files++;
      for (const part of entry(f.name, body, f.mtime, "0")) write(part);
    }
    write(Buffer.alloc(BLOCK * 2));
  } finally {
    closeSync(fd);
  }
  return { files, bytes };
}

/** Read a tar made by tarFilesToFile (or by GNU/BSD tar: ustar, GNU long names). */
export function untar(tar: Uint8Array): TarFile[] {
  const buf = Buffer.from(tar);
  const files: TarFile[] = [];
  let off = 0;
  let longName: string | null = null;
  while (off + BLOCK <= buf.length) {
    const h = buf.subarray(off, off + BLOCK);
    if (h.every((b) => b === 0)) break;
    const cstr = (a: number, b: number) => { const s = h.subarray(a, b); const z = s.indexOf(0); return (z >= 0 ? s.subarray(0, z) : s).toString("utf8"); };
    const size = parseInt(cstr(124, 136).trim() || "0", 8);
    const mtime = parseInt(cstr(136, 148).trim() || "0", 8) * 1000;
    const type = String.fromCharCode(h[156]!);
    const prefix = cstr(345, 500);
    let name = (prefix ? prefix + "/" : "") + cstr(0, 100);
    const body = buf.subarray(off + BLOCK, off + BLOCK + size);
    off += BLOCK + Math.ceil(size / BLOCK) * BLOCK;
    if (type === "L") { longName = body.toString("utf8").replace(/\0+$/, ""); continue; }
    if (longName) { name = longName; longName = null; }
    if (type === "0" || type === "\0") files.push({ name, body: Buffer.from(body), mtime });
  }
  return files;
}

/** Write the archive's files under outDir (paths are kept relative; ".." is refused). */
export function extractTar(tar: Uint8Array, outDir: string): number {
  let n = 0;
  for (const f of untar(tar)) {
    const rel = f.name.replace(/\\/g, "/").replace(/^\/+/, "");
    if (!rel || rel.split("/").includes("..")) continue;
    const abs = join(outDir, rel);
    if (relative(outDir, abs).startsWith("..")) continue;
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, f.body);
    n++;
  }
  return n;
}
