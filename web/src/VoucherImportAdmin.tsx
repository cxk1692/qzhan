import { useMemo, useRef, useState, type ChangeEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";
import { plainSpecLabel } from "./admin/productPayload"; // 只卖一种的商品不显示「标准款」（2026-12-09）

const GOLD = "#c9a227";
const GOLD_HI = "#e3c766";
const MAX_IMPORT_COUNT = 2000;
const SERVER_CHUNK_SIZE = 1000;

type InputMode = "single" | "batch" | "file";
type FormatMode = "auto" | "code" | "account" | "link" | "long_text";
type CodeType = "code" | "account" | "link" | "text";
type PreviewType = Exclude<FormatMode, "auto">;

type PreviewItem = {
  id: number;
  content: string;
  secondaryContent: string;
  type: PreviewType;
};

type ParsedItem = Omit<PreviewItem, "id">;

const FORMAT_OPTIONS: Array<{ value: FormatMode; label: string }> = [
  { value: "auto", label: "自动识别" },
  { value: "code", label: "纯卡密" },
  { value: "account", label: "账号密码" },
  { value: "link", label: "链接" },
  { value: "long_text", label: "长文本" },
];

const TYPE_LABEL: Record<PreviewType, string> = {
  code: "纯卡密",
  account: "账号密码",
  link: "链接",
  long_text: "长文本",
};

function splitAccount(value: string): { content: string; secondaryContent: string } | null {
  const parts = value.trim().split(/[\t ：:]+/u).filter(Boolean);
  if (parts.length !== 2) return null;
  const [content = "", secondaryContent = ""] = parts;
  return content && secondaryContent ? { content, secondaryContent } : null;
}

function parseLine(value: string, format: Exclude<FormatMode, "long_text">): ParsedItem | null {
  const content = value.trim();
  if (!content) return null;

  if (format === "link") return { content, secondaryContent: "", type: "link" };
  if (format === "code") return { content, secondaryContent: "", type: "code" };
  if (format === "account") {
    const pair = splitAccount(content);
    return pair ? { ...pair, type: "account" } : null;
  }
  if (/^https?:\/\//i.test(content)) return { content, secondaryContent: "", type: "link" };
  const pair = splitAccount(content);
  if (pair) return { ...pair, type: "account" };
  return { content, secondaryContent: "", type: "code" };
}

function parseInput(value: string, format: FormatMode): { items: ParsedItem[]; invalidCount: number } {
  if (format === "long_text") {
    const content = value.trim();
    return { items: content ? [{ content, secondaryContent: "", type: "long_text" }] : [], invalidCount: 0 };
  }
  const lines = value.split(/\r?\n/u).map((line) => line.trim()).filter(Boolean);
  const parsed = lines.map((line) => parseLine(line, format));
  return {
    items: parsed.filter((item): item is ParsedItem => item !== null),
    invalidCount: parsed.filter((item) => item === null).length,
  };
}

function importErrorMessage(reason: string): string {
  if (reason.includes("missing or invalid API key") || reason.includes("invalid API key")) return "登录已过期，请重新登录";
  if (reason.includes("requires scope")) return "你这个登录没有放卡密的权限，请店主来放";
  return reason || "没放进去，请稍后再试";
}

export function VoucherImportAdmin() {
  const qc = useQueryClient();
  const nextId = useRef(1);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [poolId, setPoolId] = useState("");
  const [format, setFormat] = useState<FormatMode>("auto");
  const [inputMode, setInputMode] = useState<InputMode>("batch"); // this page is for many at once; one by one is the last tab
  const [singleInput, setSingleInput] = useState("");
  const [batchInput, setBatchInput] = useState("");
  const [fileName, setFileName] = useState("");
  const [preview, setPreview] = useState<PreviewItem[]>([]);
  const [message, setMessage] = useState("");
  const [result, setResult] = useState<{ imported: number; skipped: number } | null>(null);
  const [isImporting, setIsImporting] = useState(false);

  const poolsQ = useQuery({
    queryKey: ["admin-voucher-pools"],
    queryFn: () => api.adminListVoucherPools({}),
  });
  const pools = poolsQ.data?.pools ?? [];
  const selectedPool = useMemo(() => pools.find((pool) => String(pool.id) === poolId) ?? null, [poolId, pools]);

  const addParsedItems = (value: string, replace: boolean) => {
    const parsed = parseInput(value, format);
    const availableSlots = Math.max(0, MAX_IMPORT_COUNT - (replace ? 0 : preview.length));
    const accepted = parsed.items.slice(0, availableSlots).map((item) => ({ ...item, id: nextId.current++ }));
    setPreview((current) => replace ? accepted : [...current, ...accepted]);
    setResult(null);
    const overLimit = parsed.items.length - accepted.length;
    const notices: string[] = [];
    if (accepted.length > 0) notices.push(`${replace ? "认出了" : "加上了"} ${accepted.length} 张，在下面`);
    if (parsed.invalidCount > 0) notices.push(`${parsed.invalidCount} 行不是「账号 密码」的样子，没有算进去`);
    if (overLimit > 0) notices.push(`一次最多 ${MAX_IMPORT_COUNT} 张，多出来的没有算进去，下一次再放`);
    setMessage(notices.join("。") || "没有认出卡密。一行写一张再试试");
    return accepted.length > 0;
  };

  const addSingle = () => {
    if (addParsedItems(singleInput, false)) setSingleInput("");
  };

  const parseBatch = () => {
    addParsedItems(batchInput, true);
  };

  const handleFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    if (!file.name.toLowerCase().endsWith(".txt")) {
      setFileName("");
      setMessage("请选择 .txt 文本文件");
      event.target.value = "";
      return;
    }
    setFileName(file.name);
    setMessage("正在读取文件…");
    try {
      const text = await file.text();
      setBatchInput(text);
      addParsedItems(text, true);
    } catch {
      setMessage("文件读取失败，请换一个文本文件重试");
    }
  };

  const resetInputs = () => {
    setSingleInput("");
    setBatchInput("");
    setFileName("");
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const confirmImport = async () => {
    if (!selectedPool) {
      setMessage("请先选择卡密库存");
      return;
    }
    if (preview.length === 0) {
      setMessage("先在上面贴卡密，点「先看一眼」");
      return;
    }
    if (preview.length > MAX_IMPORT_COUNT) {
      setMessage(`一次最多放 ${MAX_IMPORT_COUNT} 张，分几次放`);
      return;
    }

    const codes = preview.map((item) => ({
      code: item.type === "account" ? `${item.content}\t${item.secondaryContent}` : item.content,
      codeType: (item.type === "long_text" ? "text" : item.type) as CodeType,
    }));
    const chunks: Array<typeof codes> = [];
    for (let index = 0; index < codes.length; index += SERVER_CHUNK_SIZE) chunks.push(codes.slice(index, index + SERVER_CHUNK_SIZE));

    setIsImporting(true);
    setMessage("正在放进去…");
    setResult(null);
    let imported = 0;
    let skipped = 0;
    try {
      for (const chunk of chunks) {
        const response = await api.adminImportVoucherCodes({ specId: selectedPool.specId, poolId: selectedPool.id, codes: chunk });
        if (!response.ok) {
          setMessage(imported > 0 || skipped > 0
            ? `前面 ${imported + skipped} 张处理完了，后面的没放进去：${importErrorMessage(response.reason)}`
            : importErrorMessage(response.reason));
          return;
        }
        imported += response.imported;
        skipped += response.skipped;
      }
      setResult({ imported, skipped });
      setMessage("");
      setPreview([]);
      resetInputs();
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["admin-voucher-pools"] }),
        qc.invalidateQueries({ queryKey: ["admin-voucher-codes"] }),
      ]);
    } catch {
      setMessage(imported > 0 || skipped > 0 ? `前面 ${imported + skipped} 张处理完了，后面的因为网络断了没放进去，请再点一次「放进库存」（已经放过的会自动跳过）` : "没放进去，请检查网络后再试");
    } finally {
      setIsImporting(false);
    }
  };

  const switchInputMode = (nextMode: InputMode) => {
    setInputMode(nextMode);
    setMessage("");
    setResult(null);
  };

  return (
    <section>
      <h1 className="font-display text-[26px] font-black">批量放卡密</h1>
      <p className="mt-1 text-[12.5px] text-white/50">一次要放很多卡密时用这一页：选好放到哪个卡密库存，把卡密贴进来或传文本文件，一行一张。放进去之前可以先看一眼，把不对的删掉。平时在「卡密库存」里点「放卡密、看卡密」就够了。</p>

      {result ? <div role="status" className="mt-4 rounded-[16px] border border-emerald-400/30 bg-emerald-500/10 p-4 text-[13px] font-bold text-emerald-100">放进去了 {result.imported} 张，重复的 {result.skipped} 张没有放</div> : null}
      {message ? <p role="status" aria-live="polite" className="mt-4 rounded-[14px] border border-white/10 bg-white/[0.04] p-3 text-[12.5px] leading-relaxed text-white/75">{message}</p> : null}

      <div className="mt-5 grid gap-4 lg:grid-cols-[minmax(0,0.85fr)_minmax(0,1.15fr)]">
        <div className="rounded-[20px] border border-white/10 bg-white/[0.04] p-4 md:p-5">
          <h2 className="font-display text-[17px] font-black" style={{ color: GOLD_HI }}>放到哪里</h2>
          <label className="mt-4 block">
            <span className="text-[12px] font-bold text-white/70">卡密库存</span>
            <select aria-label="选择卡密库存" value={poolId} disabled={poolsQ.isPending || poolsQ.isError || poolsQ.data?.ok === false} onChange={(event) => { setPoolId(event.target.value); setResult(null); }} className="mt-2 w-full rounded-[14px] border border-white/15 bg-[#17171b] px-3.5 py-3 text-sm text-white disabled:opacity-50">
              <option value="">{poolsQ.isPending ? "正在加载卡密库存…" : "请选择卡密库存"}</option>
              {pools.map((pool) => <option key={pool.id} value={pool.id}>{pool.name === plainSpecLabel(pool.specName) ? pool.name : `${pool.name} · ${plainSpecLabel(pool.specName)}`} · 还剩 {pool.availableCount} 张</option>)}
            </select>
          </label>
          {poolsQ.isError || poolsQ.data?.ok === false ? <div className="mt-2 flex items-center gap-3"><p className="text-[11.5px] text-red-200">卡密库存加载失败</p><button type="button" onClick={() => void poolsQ.refetch()} className="text-[11.5px] font-bold underline">重新加载</button></div> : !poolsQ.isPending && pools.length === 0 ? <p className="mt-2 text-[11.5px] text-[#f3d98a]">还没有卡密库存。先在「商品」里上架一件「自动发卡密」的商品，它的卡密库存会自动建好。</p> : null}
          {selectedPool ? <div className="mt-3 rounded-[12px] bg-black/25 p-3 text-[11.5px] text-white/55"><p className="font-bold text-white/80">{selectedPool.name}</p><p className="mt-1">发给买这个的顾客：{plainSpecLabel(selectedPool.specName)}</p><p className="mt-1">现在还剩：{selectedPool.availableCount} 张</p></div> : null}

          <fieldset className="mt-5">
            <legend className="text-[12px] font-bold text-white/70">卡密是什么样的</legend>
            <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-2 xl:grid-cols-3">
              {FORMAT_OPTIONS.map((option) => <button key={option.value} type="button" aria-pressed={format === option.value} onClick={() => { setFormat(option.value); setMessage(""); setResult(null); }} className={`rounded-full px-3 py-2.5 text-[12px] font-black ${format === option.value ? "bg-[#c9a227] text-black" : "border border-white/15 bg-white/[0.04] text-white/70"}`}>{option.label}</button>)}
            </div>
            <p className="mt-3 text-[11.5px] leading-relaxed text-white/45">一般不用选，系统自己认：http 开头的是链接；一行里有两段（中间隔着空格或冒号）的是账号和密码；别的都当卡密。「长文本」是把整块文字当成一张。</p>
          </fieldset>
        </div>

        <div className="rounded-[20px] border border-white/10 bg-white/[0.04] p-4 md:p-5">
          <h2 className="font-display text-[17px] font-black" style={{ color: GOLD_HI }}>放什么</h2>
          <div className="mt-4 grid grid-cols-3 gap-2" role="tablist" aria-label="录入方式">
            {(["batch", "file", "single"] as InputMode[]).map((mode) => <button key={mode} type="button" role="tab" aria-selected={inputMode === mode} onClick={() => switchInputMode(mode)} className={`rounded-full px-2 py-2.5 text-[12px] font-black ${inputMode === mode ? "bg-[#c9a227] text-black" : "bg-white/[0.08] text-white/65"}`}>{mode === "single" ? "加一张" : mode === "batch" ? "一次贴很多" : "传文本文件"}</button>)}
          </div>

          {inputMode === "single" ? <div className="mt-4"><label className="block"><span className="text-[12px] font-bold text-white/70">{format === "long_text" ? "完整内容" : "一张卡密"}</span>{format === "long_text" ? <textarea aria-label="完整内容" rows={6} value={singleInput} onChange={(event) => setSingleInput(event.target.value)} placeholder="粘贴整块交付内容" className="mt-2 w-full resize-y rounded-[14px] border border-white/15 bg-black/30 px-3.5 py-3 text-sm text-white placeholder:text-white/25" /> : <input aria-label="一张卡密" value={singleInput} onChange={(event) => setSingleInput(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); addSingle(); } }} placeholder={format === "account" ? "账号 密码" : format === "link" ? "https://..." : "把卡密贴在这里"} className="mt-2 w-full rounded-[14px] border border-white/15 bg-black/30 px-3.5 py-3 text-sm text-white placeholder:text-white/25" />}</label><button type="button" onClick={addSingle} disabled={!singleInput.trim() || preview.length >= MAX_IMPORT_COUNT} className="mt-3 w-full rounded-full border border-white/20 py-3 text-[13px] font-black text-white disabled:opacity-40">先看一眼</button></div> : null}

          {inputMode === "batch" ? <div className="mt-4"><label className="block"><span className="text-[12px] font-bold text-white/70">卡密，一行一张</span><textarea aria-label="卡密，一行一张" rows={9} value={batchInput} onChange={(event) => setBatchInput(event.target.value)} placeholder={format === "long_text" ? "整块文字会当成一张" : "一行一张\n空行会自动跳过"} className="mt-2 w-full resize-y rounded-[14px] border border-white/15 bg-black/30 px-3.5 py-3 text-sm leading-relaxed text-white placeholder:text-white/25" /></label><button type="button" onClick={parseBatch} disabled={!batchInput.trim()} className="mt-3 w-full rounded-full border border-white/20 py-3 text-[13px] font-black text-white disabled:opacity-40">先看一眼</button></div> : null}

          {inputMode === "file" ? <div className="mt-4 rounded-[16px] border border-dashed border-white/20 bg-black/20 p-5 text-center"><p className="text-[12.5px] font-bold text-white/70">选择 .txt 文本文件</p><p className="mt-1 text-[11.5px] text-white/40">一行一张，空行会自动跳过。选好以后先在下面看一眼，对了再放进库存。</p><input ref={fileInputRef} aria-label="选文本文件" type="file" accept=".txt,text/plain" onChange={(event) => void handleFile(event)} className="mt-4 block w-full text-[12px] text-white/60 file:mr-3 file:rounded-full file:border-0 file:bg-[#c9a227] file:px-4 file:py-2 file:font-black file:text-black" />{fileName ? <p className="mt-3 break-all text-[11.5px] text-white/55">已读取：{fileName}</p> : null}</div> : null}
        </div>
      </div>

      <div className="mt-4 rounded-[20px] border border-white/10 bg-white/[0.04] p-4 md:p-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div><h2 className="font-display text-[17px] font-black">先看一眼，对了再放进库存</h2><p className="mt-1 text-[11.5px] text-white/50">共 {preview.length} 张，一次最多 {MAX_IMPORT_COUNT} 张。看着没问题，就点「放进库存」。</p></div>
          <button type="button" disabled={isImporting || !selectedPool || preview.length === 0} onClick={() => void confirmImport()} className="rounded-full border-2 border-[#6d5510] px-5 py-3 text-[13px] font-black text-black disabled:cursor-not-allowed disabled:opacity-40" style={{ background: `linear-gradient(180deg, ${GOLD_HI}, ${GOLD})` }}>{isImporting ? "正在放进去…" : "放进库存"}</button>
        </div>

        {preview.length === 0 ? <div className="mt-4 rounded-[14px] border border-dashed border-white/15 p-6 text-center text-[12.5px] text-white/45">还没有内容。在上面贴卡密，或者传一个文本文件。</div> : <div className="mt-4 space-y-2">{preview.map((item, index) => <article key={item.id} className="flex items-start gap-3 rounded-[14px] border border-white/10 bg-black/25 p-3"><span className="flex-none rounded-full bg-white/10 px-2.5 py-1 text-[10.5px] font-black text-white/65">{TYPE_LABEL[item.type]}</span><div className="min-w-0 flex-1"><p className="whitespace-pre-wrap break-all text-[12.5px] font-semibold leading-relaxed text-white/85">{item.content}</p>{item.type === "account" ? <p className="mt-1 break-all text-[11.5px] text-white/55">密码：{item.secondaryContent}</p> : null}</div><button type="button" aria-label={`删掉第 ${index + 1} 张`} onClick={() => { setPreview((current) => current.filter((row) => row.id !== item.id)); setResult(null); }} className="flex-none rounded-full border border-red-300/20 px-3 py-1.5 text-[11.5px] font-bold text-red-200">删除</button></article>)}</div>}
      </div>
    </section>
  );
}
