// A small ZIP writer (deflate, UTF-8 names) for files made in memory: the owner's data export opens with a
// double click on Windows and macOS. No ZIP64 (exports stay far below 4 GB). readZipFile reads one file back out of such a ZIP
// (or one a desktop tool made again from it): stored or deflate only, CRC checked.
import { deflateRawSync, inflateRawSync } from "node:zlib";

export type ZipFile = { name: string; data: Uint8Array | string };

function dosTime(d: Date): { time: number; date: number } {
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2),
    date: ((Math.max(d.getFullYear(), 1980) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

export function zipFiles(files: ZipFile[], at = new Date()): Buffer {
  const { time, date } = dosTime(at);
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const f of files) {
    const name = Buffer.from(f.name, "utf8");
    const raw = typeof f.data === "string" ? Buffer.from(f.data, "utf8") : Buffer.from(f.data);
    const packed = deflateRawSync(raw);
    const crc = Bun.hash.crc32(raw) >>> 0;
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(20, 4);
    head.writeUInt16LE(0x0800, 6); // names are UTF-8
    head.writeUInt16LE(8, 8); // deflate
    head.writeUInt16LE(time, 10);
    head.writeUInt16LE(date, 12);
    head.writeUInt32LE(crc, 14);
    head.writeUInt32LE(packed.length, 18);
    head.writeUInt32LE(raw.length, 22);
    head.writeUInt16LE(name.length, 26);
    head.writeUInt16LE(0, 28);
    locals.push(head, name, packed);
    const dir = Buffer.alloc(46);
    dir.writeUInt32LE(0x02014b50, 0);
    dir.writeUInt16LE(20, 4);
    dir.writeUInt16LE(20, 6);
    dir.writeUInt16LE(0x0800, 8);
    dir.writeUInt16LE(8, 10);
    dir.writeUInt16LE(time, 12);
    dir.writeUInt16LE(date, 14);
    dir.writeUInt32LE(crc, 16);
    dir.writeUInt32LE(packed.length, 20);
    dir.writeUInt32LE(raw.length, 24);
    dir.writeUInt16LE(name.length, 28);
    dir.writeUInt32LE(offset, 42);
    central.push(dir, name);
    offset += head.length + name.length + packed.length;
  }
  const dirSize = central.reduce((n, b) => n + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(dirSize, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...central, end]);
}

/** Every file of a ZIP, as name → bytes (read lazily). null when the ZIP is not one we can read. Stored or deflate only, CRC checked. */
export function zipEntries(zip: Buffer, maxBytes = 64 * 1024 * 1024): Map<string, () => Buffer | null> | null {
  let end = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 22 - 65_535); i--) if (zip.readUInt32LE(i) === 0x06054b50) { end = i; break; }
  if (end < 0) return null;
  const out = new Map<string, () => Buffer | null>();
  const count = zip.readUInt16LE(end + 10);
  let p = zip.readUInt32LE(end + 16);
  for (let n = 0; n < count; n++) {
    if (p + 46 > zip.length || zip.readUInt32LE(p) !== 0x02014b50) return null;
    const method = zip.readUInt16LE(p + 10), crc = zip.readUInt32LE(p + 16), packedLen = zip.readUInt32LE(p + 20), rawLen = zip.readUInt32LE(p + 24);
    const nameLen = zip.readUInt16LE(p + 28), extraLen = zip.readUInt16LE(p + 30), commentLen = zip.readUInt16LE(p + 32), local = zip.readUInt32LE(p + 42);
    const fileName = zip.subarray(p + 46, p + 46 + nameLen).toString("utf8");
    p += 46 + nameLen + extraLen + commentLen;
    out.set(fileName, () => {
      if (rawLen > maxBytes || local + 30 > zip.length || zip.readUInt32LE(local) !== 0x04034b50) return null;
      const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
      const packed = zip.subarray(start, start + packedLen);
      let raw: Buffer;
      try {
        raw = method === 0 ? Buffer.from(packed) : method === 8 ? inflateRawSync(packed, { maxOutputLength: maxBytes }) : Buffer.alloc(0);
      } catch {
        return null;
      }
      return (method === 0 || method === 8) && raw.length === rawLen && (Bun.hash.crc32(raw) >>> 0) === crc ? raw : null;
    });
  }
  return out;
}

/** One file of a ZIP by its name (or the first whose name ends with /name, for a ZIP re-made with a folder around the files). */
export function readZipFile(zip: Buffer, name: string, maxBytes = 64 * 1024 * 1024): Buffer | null {
  const all = zipEntries(zip, maxBytes);
  if (!all) return null;
  const hit = all.get(name) ?? [...all.entries()].find(([k]) => k.endsWith(`/${name}`))?.[1];
  return hit ? hit() : null;
}
