export type VoucherType = "code" | "account" | "link" | "long_text";

export type VoucherPreviewItem = {
  localId: number;
  contentType: VoucherType;
  content: string;
  secondaryContent: string;
};

const CJK_TEXT = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/u;

function parseIndependentLine(line: string, localId: number): VoucherPreviewItem | null {
  const value = line.trim();
  if (!value) return null;

  if (/^https?:\/\//i.test(value)) {
    return { localId, contentType: "link", content: value, secondaryContent: "" };
  }

  const colonPair = value.match(/^([^\s:：]+)\s*[:：]\s*([^\s:：]+)$/u);
  const whitespacePair = value.match(/^(\S+)[ \t]+(\S+)$/u);
  const pair = colonPair ?? whitespacePair;
  if (pair?.[1] && pair[2]) {
    return { localId, contentType: "account", content: pair[1], secondaryContent: pair[2] };
  }

  if (!/\s/u.test(value) && !CJK_TEXT.test(value)) {
    return { localId, contentType: "code", content: value, secondaryContent: "" };
  }

  return null;
}

export function parseBatch(value: string): VoucherPreviewItem[] {
  const lines = value
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (lines.length === 0) return [];

  let localId = Date.now();
  const parsed = lines.map((line) => parseIndependentLine(line, localId++));

  if (parsed.every((item): item is VoucherPreviewItem => item !== null)) {
    return parsed;
  }

  if (lines.length > 1) {
    return [{ localId: Date.now(), contentType: "long_text", content: lines.join("\n"), secondaryContent: "" }];
  }

  return [{ localId: Date.now(), contentType: "code", content: lines[0] ?? "", secondaryContent: "" }];
}
