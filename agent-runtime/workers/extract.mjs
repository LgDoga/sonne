// All paths come from the Rust supervisor. Source names and document markup
// are metadata only. Temporary artifacts have opaque, generated names.
import { createReadStream } from "node:fs";
import { open, readFile, writeFile } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { dirname, join, sep } from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const maxChars = 2400;

function* pieces(text) {
  let offset = 0;
  while (offset < text.length) {
    let end = Math.min(text.length, offset + maxChars);
    if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1])) end--;
    yield { text: text.slice(offset, end), offset };
    offset = end;
  }
}

async function artifact(bytes, directory, mime, name, type = "image") {
  const slot = randomUUID();
  const digest = createHash("sha256").update(bytes).digest("hex");
  await writeFile(join(directory, slot), bytes, { flag: "wx" });
  return { slot, digest, size: bytes.length, mime, name, type };
}

// Validate UTF-8 across the whole file before selecting the CP1251 fallback.
// A split multibyte sequence is retained by the streaming decoder.
async function encoding(path) {
  const file = await open(path);
  const prefix = Buffer.alloc(3);
  try { await file.read(prefix, 0, 3, 0); } finally { await file.close(); }
  if (prefix[0] === 255 && prefix[1] === 254) return "utf-16le";
  if (prefix[0] === 254 && prefix[1] === 255) return "utf-16be";
  const utf8 = new TextDecoder("utf-8", { fatal: true });
  try {
    for await (const part of createReadStream(path)) utf8.decode(part, { stream: true });
    utf8.decode();
    return "utf-8";
  } catch (error) {
    if (error.code !== "ERR_ENCODING_INVALID_ENCODED_DATA") throw error;
    return "windows-1251";
  }
}

async function* textUnits(source) {
  const charset = await encoding(source);
  const decoder = new TextDecoder(charset);
  let carry = "";
  let offset = 0;
  for await (const part of createReadStream(source)) {
    carry += decoder.decode(part, { stream: true });
    while (carry.length > maxChars) {
      const end = /[\uD800-\uDBFF]/.test(carry[maxChars - 1]) ? maxChars - 1 : maxChars;
      yield { text: carry.slice(0, end), locator: { offset, encoding: charset } };
      offset += end;
      carry = carry.slice(end);
    }
  }
  carry += decoder.decode();
  if (carry.length) yield { text: carry, locator: { offset, encoding: charset } };
}

async function* delimited(job) {
  const separator = job.extension === "tsv" ? "\t" : ",";
  let row = 1, column = 1, offset = 0;
  let value = "", quoted = false, quotePending = false, skipLF = false, touched = false;
  const unit = () => ({ text: value, locator: { row, column, cell: [row, column], offset } });
  for await (const chunk of textUnits(job.source)) {
    for (const c of chunk.text) {
      if (skipLF) { skipLF = false; if (c === "\n") continue; }
      if (quotePending) {
        quotePending = false;
        if (c === '"') { value += c; continue; }
        quoted = false;
      }
      if (quoted && c === '"') { quotePending = true; continue; }
      if (!quoted && !touched && c === '"') { quoted = touched = true; continue; }
      if (!quoted && (c === separator || c === "\r" || c === "\n")) {
        yield unit();
        value = ""; offset = 0; touched = false;
        if (c === separator) column++;
        else { row++; column = 1; skipLF = c === "\r"; }
        continue;
      }
      touched = true;
      value += c;
      if (value.length >= maxChars) { yield unit(); offset += value.length; value = ""; }
    }
  }
  if (quoted && !quotePending) throw new Error("Unclosed quoted cell");
  if (touched || column > 1) yield unit();
}

async function* pdfUnits(job) {
  const { getDocument, OPS } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const root = dirname(require.resolve("pdfjs-dist/package.json"));
  const task = getDocument({
    data: new Uint8Array(await readFile(job.source)), useSystemFonts: false, isEvalSupported: false,
    useWorkerFetch: false, cMapUrl: join(root, "cmaps") + sep, cMapPacked: true,
    standardFontDataUrl: join(root, "standard_fonts") + sep, wasmUrl: join(root, "wasm") + sep,
    stopAtErrors: true,
  });
  try {
    const doc = await task.promise;
    for (let number = job.firstPage ?? 1; number <= doc.numPages; number++) {
      const page = await doc.getPage(number);
      try {
        const content = await page.getTextContent();
        for (const item of content.items) {
          if (item.str?.trim()) {
            for (const part of pieces(item.str)) yield {
              text: part.text, locator: { page: number, transform: item.transform, width: item.width, height: item.height, offset: part.offset },
            };
          }
        }
        const ops = await page.getOperatorList();
        const viewport = page.getViewport({ scale: 1 });
        const scale = Math.min(2, 2400 / Math.max(viewport.width, viewport.height));
        const view = page.getViewport({ scale });
        const factory = doc.canvasFactory;
        const surface = factory.create(Math.ceil(view.width), Math.ceil(view.height));
        try {
          await page.render({ canvas: surface.canvas, canvasContext: surface.context, viewport: view }).promise;
          const png = await surface.canvas.toBuffer("image/png");
          yield { asset: await artifact(png, job.scratch, "image/png", "page-" + number + ".png"),
            locator: { page: number, role: "rendered-page", scale, width: viewport.width, height: viewport.height } };
        } finally { factory.destroy(surface); }
        for (const [i, op] of ops.fnArray.entries()) {
          if ([OPS.paintImageXObject, OPS.paintInlineImageXObject, OPS.paintImageMaskXObject, OPS.paintImageXObjectRepeat, OPS.paintImageMaskXObjectRepeat, OPS.paintInlineImageXObjectGroup, OPS.paintImageMaskXObjectGroup, OPS.paintSolidColorImageMask].includes(op)) {
            const args = ops.argsArray[i];
            const positions = op === OPS.paintImageXObjectRepeat ? args[3] : op === OPS.paintImageMaskXObjectRepeat ? args[5] : undefined;
            const group = op === OPS.paintInlineImageXObjectGroup ? args[1] : op === OPS.paintImageMaskXObjectGroup ? args[0] : undefined;
            const repeats = group?.length ?? (positions ? positions.length / 2 : 1);
            for (let occurrence = 0; occurrence < repeats; occurrence++) yield {
              locator: { page: number, operator: i, occurrence, role: "raster-occurrence", representation: "rendered-page", localTransform: group?.[occurrence]?.transform, translation: positions && [positions[2*occurrence],positions[2*occurrence+1]] },
            };
          }
        }
        yield { locator: { page: number, role: "page-end", needsOcr: !content.items.some(item => item.str?.trim()) } };
      } finally { page.cleanup(); }
    }
  } finally { await task.destroy(); }
}

async function* officeUnits(job) {
  const { OfficeParser } = await import("officeparser");
  const data = await readFile(job.source);
  const ext = ({ docm: "docx", pptm: "pptx", xlsm: "xlsx" })[job.extension] ?? job.extension;
  let ast;
  try {
    ast = await OfficeParser.parseOffice(data, { fileType: ext, ocr: false, extractAttachments: true, allowRemoteAssets: false });
  } catch (error) {
    if (ext !== "docx") throw error;
    const { extractRawText } = require("mammoth");
    const result = await extractRawText({ buffer: data }, { externalFileAccess: false });
    for (const part of pieces(result.value)) yield { text: part.text, locator: { offset: part.offset, source: "mammoth" } };
    yield { status: "unsupported", locator: { reason: "Mammoth text fallback; structure and asset coverage unknown" } };
    return;
  }
  const occurrences = new Map();
  let ordinal = 0;
  function* walk(nodes, parent = {}) {
    for (const node of nodes ?? []) {
      const meta = node.metadata ?? {};
      const locator = { ...parent, paragraph: ordinal++, type: node.type };
      for (const key of ["pageNumber", "slideNumber", "sheetName", "row", "col", "column", "cellReference", "formula", "numberFormat"]) {
        if (["string", "number"].includes(typeof meta[key])) locator[key] = meta[key];
      }
      if (node.type === "cell" && Number.isInteger(meta.row) && Number.isInteger(meta.col)) {
        locator.cell = [meta.row + 1, meta.col + 1];
        const value = node.text || String(meta.shownText ?? meta.value ?? "");
        const content = [value, meta.formula].filter(Boolean).join("\n");
        for (const part of pieces(content)) yield { text: part.text, locator: { ...locator, offset: part.offset } };
        continue;
      }
      const name = meta.attachmentName ?? node.attachmentName;
      if (name) {
        const list = occurrences.get(name) ?? [];
        list.push(locator);
        occurrences.set(name, list);
      }
      if (!node.children?.length && typeof node.text === "string") {
        for (const part of pieces(node.text)) yield { text: part.text, locator: { ...locator, offset: part.offset } };
      }
      yield* walk(node.children, locator);
    }
  }
  yield* walk(ast.content);
  for (const [part, nodes] of Object.entries(ast.auxiliary ?? {})) {
    if (Array.isArray(nodes)) yield* walk(nodes, { part });
  }
  const seen = new Map();
  for (const item of ast.attachments) {
    const index = seen.get(item.name) ?? 0;
    seen.set(item.name, index + 1);
    const refs = occurrences.get(item.name) ?? [];
    const bytes = Buffer.from(item.data.replace(/^data:[^,]*;base64,/, ""), "base64");
    const locator = refs[index] ?? { attachment: item.name, occurrence: index };
    if (!bytes.length) {
      yield { status: "unsupported", locator: { ...locator, reason: "missing embedded bytes" } };
      continue;
    }
    const emitAsset = async (where) => ({
      asset: await artifact(bytes, job.scratch, item.mimeType, item.name, item.type),
      text: item.altText || undefined, locator: where,
    });
    yield await emitAsset(locator);
    if (item.chartData) {
      for (const part of pieces(JSON.stringify(item.chartData))) yield { text: part.text, locator: { ...locator, role: "chart-data", offset: part.offset } };
    } else if (item.type === "chart") yield { status: "unsupported", locator: { ...locator, reason: "Chart has no structured representation" } };
    // Some producers expose one resource for several drawing nodes.
    if (index === 0 && refs.length > 1 && ast.attachments.filter(a => a.name === item.name).length === 1) {
      for (const where of refs.slice(1)) yield await emitAsset(where);
    }
  }
  for (const [name, refs] of occurrences) {
    if (!seen.has(name)) for (const locator of refs) yield { status: "unsupported", locator: { ...locator, reason: "unresolved asset" } };
  }
  if (ast.warnings?.length) yield { status: "unsupported", locator: { reason: "parser reported incomplete coverage", warnings: ast.warnings.length } };
}

export async function* extract(job) {
  if (job.kind === "text") yield* textUnits(job.source);
  else if (job.kind === "delimited") yield* delimited(job);
  else if (job.kind === "office") yield* officeUnits(job);
  else if (job.kind === "pdf") yield* pdfUnits(job);
  else if (job.kind === "image") yield {
    text: "Зображення: " + job.name, asset: job.entry ? await artifact(await readFile(job.source), job.scratch, job.mime, job.name) : { original: true, mime: job.mime, name: job.name, type: "image" },
    locator: { image: 1, role: "original" },
  };
  else throw new Error("Unsupported extraction adapter");
}

export async function recognize(image, languageDir, reuse) {
  if (!reuse.worker) {
    const { createWorker } = require("tesseract.js");
    reuse.worker = await createWorker("eng+ukr", 1, {
      langPath: languageDir, gzip: true, cacheMethod: "none",
      workerPath: require.resolve("tesseract.js/src/worker-script/node/index.js"),
      corePath: dirname(require.resolve("tesseract.js-core/package.json")),
    });
  }
  return (await reuse.worker.recognize(image)).data.text;
}
