import { backendFilesEnabled, fileIdentity, fileStage, EXTRACTOR_VERSION } from "./fileRuntime";
import { invoke } from "@tauri-apps/api/core";
import { mapOfficeChunksToIndex } from "./documentChunking";
import { encodeExtractedDocumentBinaryPayload } from "./documentBinaryIpc";
import { OfficeParser } from "officeparser";
import { createWorker } from "tesseract.js";
import { createAstAssetSectionResolver } from "./officeAssetMapping";
import { AbortableQueue } from "./abortableQueue";
import { getReusableSharedOperation, releaseSharedOperationProgress, subscribeToSharedOperation, type SharedOperationEntry, type SharedOperationSubscriber } from "./sharedOperation";

import {
  createBackgroundEmbeddings,
  OLLAMA_HOST,
  reserveInteractiveOllamaSession,
} from "./ollamaClient";
export type SupportedFileType =
  | "text"
  | "pdf"
  | "document"
  | "spreadsheet"
  | "presentation"
  | "epub"
  | "image";

export type ReadFileResult = {
  name: string;
  type: SupportedFileType;
  size: number;
  content: string;
};

const RESOURCE_ROOT = "/resources";

function abortReason(signal: AbortSignal): Error {
  return signal.reason instanceof Error
    ? signal.reason
    : new DOMException("Операцію скасовано", "AbortError");
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw abortReason(signal);
}

function awaitWithAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(abortReason(signal));

  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      cleanup();
      reject(abortReason(signal));
    };
    const cleanup = () => signal.removeEventListener("abort", onAbort);
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => { cleanup(); resolve(value); },
      (error: unknown) => { cleanup(); reject(error); },
    );
  });
}

const PDF_WORKER = `${RESOURCE_ROOT}/pdfjs/pdf.worker.min.mjs`;
const PDF_CMAPS = `${RESOURCE_ROOT}/pdfjs/cmaps/`;
const PDF_DECODERS = `${RESOURCE_ROOT}/pdfjs/wasm/`;

const OCR_WORKER = `${RESOURCE_ROOT}/tesseract/worker.min.js`;
const OCR_CORE = `${RESOURCE_ROOT}/tesseract/core/`;
const OCR_LANG = `${RESOURCE_ROOT}/tesseract/lang/`;

const TEXT_EXTENSIONS = new Set([
  "txt", "md", "markdown", "json", "jsonc", "html", "htm",
  "css", "scss", "sass", "less", "js", "jsx", "mjs", "cjs",
  "ts", "tsx", "py", "java", "c", "cpp", "h", "hpp", "cs",
  "go", "rs", "php", "rb", "swift", "kt", "sql", "xml",
  "yaml", "yml", "toml", "ini", "sh", "bash", "zsh", "env",
  "log", "gitignore", "dockerfile", "vue", "svelte",
  "graphql", "gql", "svg",
]);

const IMAGE_EXTENSIONS = new Set([
  "png", "jpg", "jpeg", "webp", "gif", "bmp",
  "tif", "tiff", "avif", "heic", "heif",
]);

const FILE_TYPES: Readonly<Record<string, SupportedFileType>> = {
  pdf: "pdf",

  docx: "document",
  docm: "document",
  odt: "document",
  rtf: "document",

  xlsx: "spreadsheet",
  xlsm: "spreadsheet",
  ods: "spreadsheet",
  csv: "spreadsheet",
  tsv: "spreadsheet",

  pptx: "presentation",
  pptm: "presentation",
  odp: "presentation",

  epub: "epub",
};

function extensionOf(name: string): string {
  const index = name.lastIndexOf(".");
  return index >= 0
    ? name.slice(index + 1).toLowerCase()
    : name.toLowerCase();
}

export function getFileType(file: File): SupportedFileType {
  const extension = extensionOf(file.name);

  if (FILE_TYPES[extension]) return FILE_TYPES[extension];
  if (IMAGE_EXTENSIONS.has(extension)) return "image";
  if (TEXT_EXTENSIONS.has(extension)) return "text";

  throw new Error(
    `Непідтримуваний формат файлу: ${extension || "unknown"}`,
  );
}

async function readTextFile(file: File): Promise<string> {
  return file.text();
}

async function readOfficeFile(file: File, signal?: AbortSignal): Promise<string> {
  const extension = extensionOf(file.name);
  const bytes = new Uint8Array(await file.arrayBuffer());

  const ast = await OfficeParser.parseOffice(bytes, {
    abortSignal: signal,
    fileType: (extension === "tsv" ? "csv" : extension) as "pdf" | "docx" | "odt" | "rtf" | "xlsx" | "ods" | "csv" | "pptx" | "odp" | "epub",
    allowRemoteAssets: false,

    pdfWorkerSrc: PDF_WORKER,
    pdfCMapUrl: PDF_CMAPS,
    pdfDecoderUrl: PDF_DECODERS,

    ocr: true,
    extractAttachments: true,
    ocrConfig: {
      language: "eng+ukr",
      workerPath: OCR_WORKER,
      corePath: OCR_CORE,
      langPath: OCR_LANG,
      cacheMethod: "write",
      timeout: {
        workerLoad: 30_000,
        recognition: 15_000,
        autoTerminate: 10_000,
      },
      preserveLayout: true,
    },
  });

  const result = await ast.to("md", { includeImages: "ocr-text-only" });

  if (typeof result.value !== "string") {
    throw new Error(
      `Парсер повернув неочікуваний формат результату для "${file.name}".`,
    );
  }

  return result.value;
}

async function readImageFile(file: File, signal?: AbortSignal): Promise<string> {
  throwIfAborted(signal);
  const workerPromise = createWorker("eng+ukr", 1, {
    workerPath: OCR_WORKER,
    corePath: OCR_CORE,
    langPath: OCR_LANG,
    cacheMethod: "write",
  });
  let loadTimedOut = false;
  let loadTimer: ReturnType<typeof setTimeout> | undefined;
  let worker: Awaited<ReturnType<typeof createWorker>>;

  try {
    const loadTimeout = new Promise<never>((_, reject) => {
      loadTimer = setTimeout(() => {
        loadTimedOut = true;
        reject(new Error("OCR worker не завантажився за 30 секунд."));
      }, 30_000);
    });
    worker = await Promise.race([awaitWithAbort(workerPromise, signal), loadTimeout]);
  } catch (error) {
    if (loadTimedOut || signal?.aborted) {
      void workerPromise.then((lateWorker) => lateWorker.terminate()).catch(() => undefined);
    }
    throw error;
  } finally {
    if (loadTimer !== undefined) clearTimeout(loadTimer);
  }

  let recognitionTimer: ReturnType<typeof setTimeout> | undefined;
  let termination: Promise<void> | undefined;
  const terminateWorker = () => termination ??= worker.terminate().then(() => undefined);
  const terminateOnAbort = () => { void terminateWorker(); };
  signal?.addEventListener("abort", terminateOnAbort, { once: true });
  try {
    throwIfAborted(signal);
    const recognitionTimeout = new Promise<never>((_, reject) => {
      recognitionTimer = setTimeout(() => {
        reject(new Error("OCR зображення перевищив ліміт 60 секунд."));
      }, 60_000);
    });
    const result = await Promise.race([awaitWithAbort(worker.recognize(file), signal), recognitionTimeout]);
    return result.data.text;
  } finally {
    if (recognitionTimer !== undefined) clearTimeout(recognitionTimer);
    signal?.removeEventListener("abort", terminateOnAbort);
    await terminateWorker();
  }
}

export async function readFile(file: File, signal?: AbortSignal): Promise<ReadFileResult> {
  const type = getFileType(file);
  let content: string;

  switch (type) {
    case "text":
      content = await readTextFile(file);
      break;

    case "image":
      content = await readImageFile(file, signal);
      break;

    case "pdf":
    case "document":
    case "spreadsheet":
    case "presentation":
    case "epub":
      content = await readOfficeFile(file, signal);
      break;
  }

  if (!content.trim()) {
    throw new Error(
      `Не вдалося отримати текст із файлу "${file.name}".`,
    );
  }

  return {
    name: file.name,
    type,
    size: file.size,
    content,
  };
}

export interface StoredAttachmentInput {
  id: string;
  chatId: string;
  attachmentVersionId: string;
  versionNumber: number;
  fileName: string;
  mimeType: string;
  originalSize: number;
  signal?: AbortSignal;
  onProgress?: (message: string) => void;
}

export const EXTRACTOR_ID = "sonne-unified";
export { EXTRACTOR_VERSION } from "./fileRuntime";
const STORED_READ_CHUNK_SIZE = 4 * 1024 * 1024;
const INDEX_CHUNK_TARGET_TOKENS = 800;
const INDEX_CHUNK_OVERLAP_TOKENS = 120;
const INDEX_CHARS_PER_ESTIMATED_TOKEN = 3;
const INDEX_CHUNK_TARGET_SIZE =
  INDEX_CHUNK_TARGET_TOKENS * INDEX_CHARS_PER_ESTIMATED_TOKEN;
const INDEX_CHUNK_OVERLAP_SIZE =
  INDEX_CHUNK_OVERLAP_TOKENS * INDEX_CHARS_PER_ESTIMATED_TOKEN;
const INDEX_MAX_SECTIONS = 9_000;

type IndexSection = {
  key: string;
  parentKey: string | null;
  sectionType: string;
  title: string | null;
  ordinal: number;
  metadata?: Record<string, unknown>;
};

type IndexChunk = {
  sectionKey: string;
  content: string;
  tokenCount: number;
  startOffset: number | null;
  endOffset: number | null;
  chunkType: string;
  metadata?: Record<string, unknown>;
};

type ExtractedAsset = {
  sectionKey: string | null;
  assetType: "image" | "chart";
  mimeType: string | null;
  fileName: string | null;
  ordinal: number;
  data: Uint8Array;
  metadata: Record<string, unknown> | null;
};

const MAX_DOCUMENT_ASSETS = 1_000;
const MAX_ASSET_BYTES = 16 * 1024 * 1024;
const MAX_DOCUMENT_ASSET_BYTES = 64 * 1024 * 1024;
const MAX_DOCUMENT_CHUNK_TEXT_BYTES = 32 * 1024 * 1024;
const MAX_ASSET_WARNING_MESSAGES = 100;

export function isArchiveName(name: string): boolean {
  // Keep the UI classifier aligned with the backend's implemented formats.
  // Unsupported RAR/7z/BZip2/XZ/Zstandard/LZ4/LZMA files must fail explicitly,
  // not be silently treated as indexed archives.
  return /\.(zip|tar|gz|tgz|tar\.gz)$/i.test(name);
}

export async function loadStoredAttachment(
  attachment: StoredAttachmentInput,
): Promise<File> {
  if (
    !Number.isSafeInteger(attachment.originalSize) ||
    attachment.originalSize < 0 ||
    attachment.originalSize > 512 * 1024 * 1024
  ) {
    throw new Error(
      `Некоректний або завеликий розмір вкладення "${attachment.fileName}".`,
    );
  }

  const chunks: ArrayBuffer[] = [];
  let offset = 0;

  while (offset < attachment.originalSize) {
    attachment.signal?.throwIfAborted();
    const length = Math.min(
      STORED_READ_CHUNK_SIZE,
      attachment.originalSize - offset,
    );

    const bytes = await invoke<ArrayBuffer>("read_attachment_chunk", {
      chatId: attachment.chatId,
      referenceId: attachment.id,
      attachmentVersionId: attachment.attachmentVersionId,
      versionNumber: attachment.versionNumber,
      offset,
      length,
    });

    if (!(bytes instanceof ArrayBuffer) || bytes.byteLength === 0 || bytes.byteLength > length) {
      throw new Error(
        `Не вдалося прочитати вкладення "${attachment.fileName}" повністю.`,
      );
    }

    // The IPC result is already an ArrayBuffer; keep it without a byte-by-byte JSON conversion.
    chunks.push(bytes);
    offset += bytes.byteLength;
  }

  if (offset !== attachment.originalSize) {
    throw new Error(
      `Розмір прочитаного файлу "${attachment.fileName}" не збігається з оригіналом.`,
    );
  }

  return new File(chunks, attachment.fileName, {
    type: attachment.mimeType || "application/octet-stream",
  });
}

function normalizeSectionType(value: unknown): string {
  const type = typeof value === "string" ? value.toLowerCase() : "";

  if (/page/.test(type)) return "page";
  if (/sheet|worksheet/.test(type)) return "sheet";
  if (/slide/.test(type)) return "slide";
  if (/chapter|epub/.test(type)) return "chapter";
  if (/table|row|cell|grid/.test(type)) return "table";
  if (/header/.test(type)) return "header";
  if (/footer/.test(type)) return "footer";
  if (/note|comment/.test(type)) return "notes";
  if (/paragraph|text|heading|title|list|item/.test(type)) {
    return "paragraph";
  }

  return "paragraph";
}

function collectAstSections(ast: unknown): IndexSection[] {
  const sections: IndexSection[] = [{
    key: "root",
    parentKey: null,
    sectionType: "root",
    title: "Документ",
    ordinal: 0,
  }];

  const root = ast as Record<string, unknown>;
  const content = Array.isArray(root?.content) ? root.content : [];
  let ordinal = 1;
  let generatedKey = 0;

  const visit = (
    value: unknown,
    parentKey: string,
    depth: number,
  ): void => {
    if (sections.length >= INDEX_MAX_SECTIONS || depth > 32) return;

    if (Array.isArray(value)) {
      for (const item of value) {
        visit(item, parentKey, depth + 1);
        if (sections.length >= INDEX_MAX_SECTIONS) break;
      }
      return;
    }

    if (!value || typeof value !== "object") return;

    const node = value as Record<string, unknown>;
    const rawType = typeof node.type === "string" ? node.type : "paragraph";
    const sectionType = normalizeSectionType(rawType);
    const key = `ast-${generatedKey++}`;

    const rawTitle =
      typeof node.title === "string"
        ? node.title
        : typeof node.text === "string"
          ? node.text
          : "";

    const title = rawTitle.trim().slice(0, 300) || null;

    const metadata: Record<string, unknown> = {
      sourceNodeType: rawType.slice(0, 100),
    };

    if (
      node.metadata &&
      typeof node.metadata === "object" &&
      !Array.isArray(node.metadata)
    ) {
      metadata.sourceMetadata = node.metadata;
    }

    sections.push({
      key,
      parentKey,
      sectionType,
      title,
      ordinal: ordinal++,
      metadata,
    });

    if (node.children !== undefined) {
      visit(node.children, key, depth + 1);
    }
  };

  visit(content, "root", 0);
  return sections;
}

function splitIntoChunks(
  content: string,
  sectionKey = "root",
): IndexChunk[] {
  const normalized = content.replace(/\r\n/g, "\n").trim();
  if (!normalized) return [];

  const chunks: IndexChunk[] = [];
  let start = 0;

  const findBoundary = (from: number, hardEnd: number): number => {
    const minimumEnd = from + Math.floor((hardEnd - from) * 0.65);

    const paragraphBreak = normalized.lastIndexOf("\n\n", hardEnd);
    if (paragraphBreak >= minimumEnd) return paragraphBreak + 2;

    const lineBreak = normalized.lastIndexOf("\n", hardEnd);
    if (lineBreak >= minimumEnd) return lineBreak + 1;

    let sentenceBoundary = -1;
    for (const punctuation of [". ", "! ", "? ", "; "]) {
      sentenceBoundary = Math.max(
        sentenceBoundary,
        normalized.lastIndexOf(punctuation, hardEnd),
      );
    }
    if (sentenceBoundary >= minimumEnd) return sentenceBoundary + 1;

    let whitespace = -1;
    for (let i = hardEnd; i >= minimumEnd; i--) {
      if (/\s/.test(normalized[i])) {
        whitespace = i;
        break;
      }
    }
    return whitespace >= minimumEnd ? whitespace : hardEnd;
  };

  while (start < normalized.length) {
    const hardEnd = Math.min(
      start + INDEX_CHUNK_TARGET_SIZE,
      normalized.length,
    );

    const end =
      hardEnd === normalized.length
        ? normalized.length
        : findBoundary(start, hardEnd);

    let contentStart = start;
    let contentEnd = Math.max(end, start + 1);

    while (contentStart < contentEnd && /\s/.test(normalized[contentStart])) {
      contentStart++;
    }
    while (contentEnd > contentStart && /\s/.test(normalized[contentEnd - 1])) {
      contentEnd--;
    }

    const text = normalized.slice(contentStart, contentEnd);

    if (text) {
      chunks.push({
        sectionKey,
        content: text,
        tokenCount: Math.max(
          1,
          Math.ceil(text.length / INDEX_CHARS_PER_ESTIMATED_TOKEN),
        ),
        startOffset: contentStart,
        endOffset: contentEnd,
        chunkType: "text",
      });
    }

    if (end >= normalized.length) break;

    let nextStart = Math.max(
      start + 1,
      contentEnd - INDEX_CHUNK_OVERLAP_SIZE,
    );

    while (nextStart > start && !/\s/.test(normalized[nextStart - 1])) {
      nextStart--;
    }
    while (nextStart < normalized.length && /\s/.test(normalized[nextStart])) {
      nextStart++;
    }

    if (nextStart <= start || nextStart >= end) {
      nextStart = end;
    }

    start = nextStart;
  }

  return chunks;
}

function getAstMetadata(ast: unknown): Record<string, unknown> {
  const root = ast as Record<string, unknown>;
  const metadata = root?.metadata;

  if (
    metadata &&
    typeof metadata === "object" &&
    !Array.isArray(metadata)
  ) {
    return metadata as Record<string, unknown>;
  }

  return {};
}

type OfficeSourceInventory = {
  version: 1;
  format: string;
  complete: boolean;
  visitedNodes: number;
  expected: {
    pages: number; sheets: number; slides: number; tables: number;
    headings: number; images: number; charts: number; rows: number; cells: number; formulas: number;
  };
  observed: {
    pages: number; sheets: number; slides: number; tables: number;
    headings: number; images: number; charts: number; rows: number; cells: number; formulas: number;
  };
  warnings: string[];
};

function buildOfficeSourceInventory(
  ast: unknown,
  extension: string,
  sections: IndexSection[],
  chunks: IndexChunk[],
  assets: ExtractedAsset[],
): OfficeSourceInventory {
  const root = ast as Record<string, unknown>;
  const content = Array.isArray(root?.content) ? root.content : [];
  const attachments = Array.isArray(root?.attachments) ? root.attachments : [];
  const pageNumbers = new Set<number>();
  const sheetNames = new Set<string>();
  const slideNumbers = new Set<number>();
  let pageNodes = 0;
  let sheetNodes = 0;
  let slideNodes = 0;
  let tables = 0;
  let headings = 0;
  let rows = 0;
  let cells = 0;
  let formulas = 0;
  let contentImages = 0;
  let contentCharts = 0;
  let visitedNodes = 0;
  let complete = true;
  const seen = new WeakSet<object>();
  const maxNodes = 500_000;
  const maxDepth = 64;

  const visit = (value: unknown, depth: number): void => {
    if (!complete) return;
    if (Array.isArray(value)) {
      for (const child of value) {
        visit(child, depth + 1);
        if (!complete) break;
      }
      return;
    }
    if (!value || typeof value !== "object") return;
    if (seen.has(value)) return;
    seen.add(value);
    visitedNodes++;
    if (visitedNodes > maxNodes || depth > maxDepth) {
      complete = false;
      return;
    }
    const node = value as Record<string, unknown>;
    const type = typeof node.type === "string" ? node.type.toLowerCase() : "";
    const metadata = node.metadata && typeof node.metadata === "object"
      ? node.metadata as Record<string, unknown>
      : {};
    if (type === "page" || type === "pdf_page") pageNodes++;
    if (type === "sheet" || type === "worksheet") sheetNodes++;
    if (type === "slide") slideNodes++;
    if (type === "table") tables++;
    if (type === "heading") headings++;
    if (type === "row") rows++;
    if (type === "cell") {
      cells++;
      if (typeof metadata.formula === "string" && metadata.formula.trim()) formulas++;
    }
    if (type === "image") contentImages++;
    if (type === "chart") contentCharts++;
    const page = metadata.pageNumber;
    if (typeof page === "number" && Number.isSafeInteger(page) && page > 0) pageNumbers.add(page);
    const sheet = metadata.sheetName;
    if (typeof sheet === "string" && sheet.trim()) sheetNames.add(sheet.trim());
    const slide = metadata.slideNumber;
    if (typeof slide === "number" && Number.isSafeInteger(slide) && slide > 0) slideNumbers.add(slide);
    for (const key of ["children", "notes", "comments"]) {
      if (Array.isArray(node[key])) visit(node[key], depth + 1);
    }
  };
  visit(content, 0);

  const auxiliary = root?.auxiliary;
  if (auxiliary && typeof auxiliary === "object") {
    const parts = auxiliary as Record<string, unknown>;
    for (const key of ["headers", "footers", "slideMasters"]) {
      if (Array.isArray(parts[key])) visit(parts[key], 0);
    }
  }

  const nativePages = new Set<number>();
  const nativeSheets = new Set<string>();
  const nativeSlides = new Set<number>();
  let nativeTableChunks = 0;
  const nativeRows = new Set<string>();
  const nativeCells = new Set<string>();
  let nativeFormulas = 0;
  for (const chunk of chunks) {
    const metadata = chunk.metadata ?? {};
    const page = metadata.pageNumber;
    if (typeof page === "number" && Number.isSafeInteger(page) && page > 0) nativePages.add(page);
    const sheet = metadata.sheetName;
    if (typeof sheet === "string" && sheet.trim()) nativeSheets.add(sheet.trim());
    const slide = metadata.slideNumber;
    if (typeof slide === "number" && Number.isSafeInteger(slide) && slide > 0) nativeSlides.add(slide);
    if (metadata.isTableChunk === true || chunk.chunkType === "table") nativeTableChunks++;
    const row = metadata.row;
    const col = metadata.col;
    const sheetName = typeof metadata.sheetName === "string" ? metadata.sheetName : "";
    if (typeof row === "number" && Number.isSafeInteger(row)) {
      nativeRows.add(sheetName + ":" + row);
      if (typeof col === "number" && Number.isSafeInteger(col)) {
        nativeCells.add(sheetName + ":" + row + ":" + col);
      }
    }
    if (typeof metadata.formula === "string" && metadata.formula.trim()) nativeFormulas++;
  }

  const attachmentImages = attachments.filter((item) =>
    !!item && typeof item === "object" &&
    (((item as Record<string, unknown>).type === "image") ||
      (typeof (item as Record<string, unknown>).mimeType === "string" &&
       ((item as Record<string, unknown>).mimeType as string).startsWith("image/"))),
  ).length;
  const attachmentCharts = attachments.filter((item) =>
    !!item && typeof item === "object" && (item as Record<string, unknown>).type === "chart",
  ).length;
  const rootMetadata = root?.metadata && typeof root.metadata === "object"
    ? root.metadata as Record<string, unknown>
    : {};
  const nativeProperties = rootMetadata.nativeProperties && typeof rootMetadata.nativeProperties === "object"
    ? rootMetadata.nativeProperties as Record<string, unknown>
    : {};
  const metadataPageCount = [rootMetadata.pageCount, nativeProperties.pageCount, nativeProperties.Pages, nativeProperties.pages]
    .find((value): value is number => typeof value === "number" && Number.isSafeInteger(value) && value > 0);
  const expected = {
    pages: pageNumbers.size || (pageNodes > 0 ? pageNodes : metadataPageCount ?? 0),
    sheets: sheetNames.size || sheetNodes,
    slides: slideNumbers.size || slideNodes,
    tables,
    headings,
    images: attachmentImages || contentImages,
    charts: attachmentCharts || contentCharts,
    rows,
    cells,
    formulas,
  };
  const observedHeadings = sections.filter((section) =>
    section.metadata?.sourceNodeType === "heading" || section.metadata?.nativeRole === "heading",
  ).length;
  const observed = {
    pages: nativePages.size || sections.filter((section) => section.sectionType === "page").length,
    sheets: nativeSheets.size || sections.filter((section) => section.sectionType === "sheet").length,
    slides: nativeSlides.size || sections.filter((section) => section.sectionType === "slide").length,
    tables: nativeTableChunks,
    headings: observedHeadings,
    images: assets.filter((asset) => asset.assetType === "image").length,
    charts: assets.filter((asset) => asset.assetType === "chart").length,
    rows: nativeRows.size,
    cells: nativeCells.size,
    formulas: nativeFormulas,
  };
  const warnings: string[] = [];
  if (!complete) warnings.push("OfficeParser source inventory exceeded the safe AST traversal budget; inventory is incomplete.");
  for (const kind of ["pages", "sheets", "slides", "headings", "images", "charts"] as const) {
    if (expected[kind] > observed[kind]) {
      warnings.push(kind + ": source inventory expected " + expected[kind] +
        ", but extraction exposed " + observed[kind] + ".");
    }
  }
  if (tables > 0 && nativeTableChunks === 0) {
    warnings.push("tables: source inventory found " + tables +
      " table(s), but no structured table chunks were produced.");
  }
  const isSpreadsheet = ["xlsx", "xlsm", "ods", "csv", "tsv"].includes(extension);
  if (isSpreadsheet && cells > nativeCells.size) {
    warnings.push("spreadsheet cells: source inventory found " + cells +
      " cells, but only " + nativeCells.size + " cells were indexed with coordinates.");
  }
  if (isSpreadsheet && formulas > nativeFormulas) {
    warnings.push("spreadsheet formulas: source inventory found " + formulas +
      " formulas, but extracted chunks exposed " + nativeFormulas + ".");
  }
  return { version: 1, format: extension, complete, visitedNodes, expected, observed, warnings };
}



function spreadsheetColumnLabel(zeroBasedColumn: number): string {
  let value = zeroBasedColumn + 1;
  let label = "";
  while (value > 0) {
    const remainder = (value - 1) % 26;
    label = String.fromCharCode(65 + remainder) + label;
    value = Math.floor((value - 1) / 26);
  }
  return label;
}

type SpreadsheetRangeSummary = {
  sheetName: string;
  range: string;
  minRow: number;
  maxRow: number;
  minColumn: number;
  maxColumn: number;
  cells: number;
  formulas: number;
};

function collectSpreadsheetCellChunks(
  ast: unknown,
  extension: string,
): { chunks: IndexChunk[]; warnings: string[]; ranges: SpreadsheetRangeSummary[] } {
  if (!["xlsx", "xlsm", "ods", "csv", "tsv"].includes(extension)) {
    return { chunks: [], warnings: [], ranges: [] };
  }
  const root = ast as Record<string, unknown>;
  const content = Array.isArray(root?.content) ? root.content : [];
  const chunks: IndexChunk[] = [];
  const warnings: string[] = [];
  const seen = new WeakSet<object>();
  const rangeMap = new Map<string, {
    minRow: number; maxRow: number; minColumn: number; maxColumn: number;
    cells: number; formulas: number;
  }>();
  const maxCellChunks = 100_000;
  const maxCellTextBytes = 12 * 1024 * 1024;
  let totalTextBytes = 0;
  let visited = 0;
  let truncated = false;
  let missingCoordinates = 0;

  const visit = (value: unknown, depth: number, inheritedSheet = ""): void => {
    if (truncated) return;
    if (Array.isArray(value)) {
      for (const child of value) {
        visit(child, depth + 1, inheritedSheet);
        if (truncated) break;
      }
      return;
    }
    if (!value || typeof value !== "object" || seen.has(value)) return;
    seen.add(value);
    visited++;
    if (visited > 500_000 || depth > 64) {
      truncated = true;
      return;
    }
    const node = value as Record<string, unknown>;
    const type = typeof node.type === "string" ? node.type.toLowerCase() : "";
    const metadata = node.metadata && typeof node.metadata === "object"
      ? node.metadata as Record<string, unknown>
      : {};
    const nodeSheet = typeof metadata.sheetName === "string" && metadata.sheetName.trim()
      ? metadata.sheetName.trim()
      : type === "sheet" || type === "worksheet"
        ? (typeof node.name === "string" ? node.name : typeof node.title === "string" ? node.title : inheritedSheet)
        : inheritedSheet;

    if (type === "cell") {
      if (chunks.length >= maxCellChunks) {
        truncated = true;
        return;
      }
      const row = typeof metadata.row === "number" && Number.isSafeInteger(metadata.row) && metadata.row >= 0
        ? metadata.row : null;
      const col = typeof metadata.col === "number" && Number.isSafeInteger(metadata.col) && metadata.col >= 0
        ? metadata.col : null;
      const cellAddress = row !== null && col !== null
        ? spreadsheetColumnLabel(col) + String(row + 1)
        : "cell " + String(chunks.length + 1);
      const formula = typeof metadata.formula === "string" && metadata.formula.trim()
        ? metadata.formula.trim() : "";
      const rawValue = metadata.value;
      const valueText = typeof node.text === "string" && node.text.trim()
        ? node.text.trim()
        : typeof metadata.shownText === "string" && metadata.shownText.trim()
          ? metadata.shownText.trim()
          : typeof rawValue === "string" || typeof rawValue === "number" || typeof rawValue === "boolean"
            ? String(rawValue) : "";
      const formulaText = formula ? (formula.startsWith("=") ? formula : "=" + formula) : "";
      const body = "Spreadsheet cell — sheet: " + (nodeSheet || "unknown") +
        ", cell: " + cellAddress +
        (valueText ? "\nValue: " + valueText : "\nValue: empty or unavailable") +
        (formulaText ? "\nFormula: " + formulaText : "") +
        (typeof metadata.numberFormat === "string" ? "\nNumber format: " + metadata.numberFormat : "");
      const byteLength = new TextEncoder().encode(body).byteLength;
      if (totalTextBytes + byteLength > maxCellTextBytes) {
        truncated = true;
        return;
      }
      totalTextBytes += byteLength;
      chunks.push({
        sectionKey: "root",
        content: body,
        tokenCount: Math.max(1, Math.ceil(body.length / INDEX_CHARS_PER_ESTIMATED_TOKEN)),
        startOffset: null,
        endOffset: null,
        chunkType: formula ? "spreadsheet_formula" : "spreadsheet_cell",
        metadata: {
          source: "officeparser_cell_inventory",
          sheetName: nodeSheet || null,
          row,
          col,
          cellAddress,
          formula: formula || null,
          cachedValue: valueText || null,
          valueType: metadata.valueType ?? null,
          numberFormat: metadata.numberFormat ?? null,
        },
      });

      if (row !== null && col !== null) {
        const key = nodeSheet || "unknown";
        const current = rangeMap.get(key);
        if (current) {
          current.minRow = Math.min(current.minRow, row);
          current.maxRow = Math.max(current.maxRow, row);
          current.minColumn = Math.min(current.minColumn, col);
          current.maxColumn = Math.max(current.maxColumn, col);
          current.cells++;
          if (formula) current.formulas++;
        } else {
          rangeMap.set(key, {
            minRow: row, maxRow: row, minColumn: col, maxColumn: col,
            cells: 1, formulas: formula ? 1 : 0,
          });
        }
      } else {
        missingCoordinates++;
      }
    }
    for (const key of ["children", "notes", "comments"]) {
      if (Array.isArray(node[key])) visit(node[key], depth + 1, nodeSheet);
    }
  };
  visit(content, 0);

  const ranges: SpreadsheetRangeSummary[] = [...rangeMap.entries()].map(([sheetName, range]) => ({
    sheetName,
    ...range,
    range: spreadsheetColumnLabel(range.minColumn) + String(range.minRow + 1) + ":" +
      spreadsheetColumnLabel(range.maxColumn) + String(range.maxRow + 1),
  }));
  for (const item of ranges) {
    const body = "Spreadsheet used range — sheet: " + item.sheetName +
      ", range: " + item.range + ", cells: " + item.cells +
      ", formulas: " + item.formulas;
    chunks.push({
      sectionKey: "root",
      content: body,
      tokenCount: Math.max(1, Math.ceil(body.length / INDEX_CHARS_PER_ESTIMATED_TOKEN)),
      startOffset: null,
      endOffset: null,
      chunkType: "spreadsheet_range",
      metadata: { source: "officeparser_range_inventory", ...item },
    });
  }
  if (truncated) {
    warnings.push("Spreadsheet cell inventory exceeded its bounded 100,000-cell / 12 MiB budget; remaining cells were not indexed.");
  }
  if (missingCoordinates > 0) {
    warnings.push("Spreadsheet source inventory found " + missingCoordinates +
      " cell(s) without row/column coordinates; their exact used range cannot be verified.");
  }
  return { chunks, warnings, ranges };
}

type OfficeAssetExtraction = {
  assets: ExtractedAsset[];
  warnings: string[];
};

function extractOfficeAssets(ast: unknown): OfficeAssetExtraction {
  const root = ast as Record<string, unknown>;
  const attachments = Array.isArray(root?.attachments)
    ? root.attachments
    : [];

  const resolveAstAssetSectionKey = createAstAssetSectionResolver(ast);
  const assets: ExtractedAsset[] = [];
  const warnings: string[] = [];
  let totalBytes = 0;
  let omittedWarnings = 0;

  const warn = (message: string): void => {
    if (warnings.length < MAX_ASSET_WARNING_MESSAGES - 1) {
      warnings.push(message);
    } else {
      omittedWarnings += 1;
    }
  };

  for (let index = 0; index < attachments.length; index++) {
    const raw = attachments[index];

    if (!raw || typeof raw !== "object") {
      warn(`Вкладення OfficeParser №${index + 1} пропущено: некоректний запис.`);
      continue;
    }

    const attachment = raw as Record<string, unknown>;
    const assetType = attachment.type;

    if (assetType !== "image" && assetType !== "chart") {
      continue;
    }

    if (assets.length >= MAX_DOCUMENT_ASSETS) {
      warn(
        `Вкладення OfficeParser №${index + 1} пропущено: досягнуто ліміт ${MAX_DOCUMENT_ASSETS} assets.`,
      );
      continue;
    }

    if (typeof attachment.data !== "string" || !attachment.data.trim()) {
      warn(
        `Вкладення OfficeParser №${index + 1} пропущено: парсер не повернув дані.`,
      );
      continue;
    }

    let base64 = attachment.data.trim();
    let dataUriMime: string | null = null;

    if (base64.startsWith("data:")) {
      const comma = base64.indexOf(",");
      if (comma < 0 || !base64.slice(0, comma).includes(";base64")) {
        warn(
          `Вкладення OfficeParser №${index + 1} пропущено: некоректний Base64 data URI.`,
        );
        continue;
      }

      const header = base64.slice(5, comma);
      dataUriMime = header.split(";")[0] || null;
      base64 = base64.slice(comma + 1);
    }

    base64 = base64.replace(/\s/g, "");

    if (
      !base64 ||
      base64.length % 4 !== 0 ||
      !/^[A-Za-z0-9+/]*={0,2}$/.test(base64)
    ) {
      warn(
        `Вкладення OfficeParser №${index + 1} пропущено: некоректне Base64-кодування.`,
      );
      continue;
    }

    const estimatedSize =
      (base64.length * 3) / 4 -
      (base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0);

    if (
      !Number.isSafeInteger(estimatedSize) ||
      estimatedSize <= 0 ||
      estimatedSize > MAX_ASSET_BYTES
    ) {
      warn(
        `Вкладення OfficeParser №${index + 1} пропущено: порожнє або перевищує ліміт ${MAX_ASSET_BYTES / 1024 / 1024} MiB.`,
      );
      continue;
    }

    let binary: string;
    try {
      binary = atob(base64);
    } catch {
      warn(
        `Вкладення OfficeParser №${index + 1} пропущено: не вдалося декодувати Base64.`,
      );
      continue;
    }

    const bytes = new Uint8Array(binary.length);
    for (let byteIndex = 0; byteIndex < binary.length; byteIndex++) {
      bytes[byteIndex] = binary.charCodeAt(byteIndex);
    }

    const name =
      typeof attachment.name === "string" ? attachment.name : null;
    const rawMimeType =
      typeof attachment.mimeType === "string"
        ? attachment.mimeType
        : dataUriMime;
    const mimeType = rawMimeType || null;

    if (name && name.length > 512) {
      warn(`Вкладення OfficeParser №${index + 1} пропущено: назва задовга.`);
      continue;
    }

    if (mimeType !== null && (mimeType.length === 0 || mimeType.length > 128)) {
      warn(`Вкладення OfficeParser №${index + 1} пропущено: некоректний MIME-тип.`);
      continue;
    }

    const metadata: Record<string, unknown> = {};
    if (name) metadata.attachmentName = name;
    const altText = typeof attachment.altText === "string"
      ? attachment.altText
      : typeof attachment.description === "string"
        ? attachment.description
        : null;
    if (altText?.trim()) metadata.altText = altText.trim().slice(0, 8000);

    if (typeof attachment.ocrText === "string" && attachment.ocrText) {
      metadata.ocrText = attachment.ocrText;
    }

    if (
      typeof attachment.chartData === "object" &&
      attachment.chartData !== null
    ) {
      metadata.chartData = attachment.chartData;
    }

    const astSectionKey = name ? resolveAstAssetSectionKey(name) : null;
    if (astSectionKey) metadata.astSectionKey = astSectionKey;

    let metadataJson: string;
    try {
      metadataJson = JSON.stringify(metadata);
    } catch {
      warn(
        `Вкладення OfficeParser №${index + 1} пропущено: не вдалося серіалізувати метадані.`,
      );
      continue;
    }

    if (
      new TextEncoder().encode(metadataJson).byteLength >
      256 * 1024
    ) {
      warn(
        `Вкладення OfficeParser №${index + 1} пропущено: метадані перевищують 256 KiB.`,
      );
      continue;
    }

    const nextTotal = totalBytes + bytes.byteLength;
    if (!Number.isSafeInteger(nextTotal) || nextTotal > MAX_DOCUMENT_ASSET_BYTES) {
      warn(
        `Вкладення OfficeParser №${index + 1} пропущено: було б перевищено сумарний ліміт ${MAX_DOCUMENT_ASSET_BYTES / 1024 / 1024} MiB.`,
      );
      continue;
    }

    assets.push({
      sectionKey: astSectionKey,
      assetType,
      mimeType,
      fileName: name,
      ordinal: index,
      data: bytes,
      metadata: Object.keys(metadata).length ? metadata : null,
    });
    totalBytes = nextTotal;
  }

  if (omittedWarnings > 0) {
    warnings.push(
      `Ще ${omittedWarnings} попереджень про вкладення не показано через ліміт діагностики.`,
    );
  }

  return { assets, warnings };
}


type ArchiveEntryRecord = {
  id: string;
  documentId: string;
  parentId: string | null;
  entryPath: string;
  entryName: string;
  entryType: "file" | "directory" | "archive" | "unsupported";
  nestedDepth: number;
  compressionMethod: string | null;
  compressedSize: number | null;
  uncompressedSize: number | null;
  blobSha256: string | null;
  nestedDocumentId: string | null;
  extractionStatus: string;
  errorMessage: string | null;
  ordinal: number;
  createdAt: number;
};

const MAX_ARCHIVE_ENTRY_BYTES = 512 * 1024 * 1024;
const MAX_ARCHIVE_TEXT_BYTES = 30 * 1024 * 1024;
const MAX_ARCHIVE_SECTION_COUNT = 9_000;
const MAX_ARCHIVE_CHUNK_COUNT = 48_000;
const MAX_ARCHIVE_WARNING_COUNT = 100;

async function readArchiveEntryFile(
  attachment: StoredAttachmentInput,
  entry: ArchiveEntryRecord,
): Promise<File> {
  const size = entry.uncompressedSize;
  if (!Number.isSafeInteger(size) || size === null || size <= 0 || size > MAX_ARCHIVE_ENTRY_BYTES) {
    throw new Error(`Некоректний або завеликий розмір елемента архіву: ${entry.entryPath}`);
  }

  const parts: ArrayBuffer[] = [];
  let offset = 0;
  while (offset < size) {
    const length = Math.min(STORED_READ_CHUNK_SIZE, size - offset);
    const bytes = await invoke<ArrayBuffer>("read_archive_entry_chunk", {
      chatId: attachment.chatId,
      referenceId: attachment.id,
      entryId: entry.id,
      offset,
      length,
    });
    if (!(bytes instanceof ArrayBuffer) || bytes.byteLength !== length) {
      throw new Error(`Не вдалося повністю прочитати елемент архіву: ${entry.entryPath}`);
    }
    parts.push(bytes);
    offset += bytes.byteLength;
  }

  return new File(parts, entry.entryName, { type: "application/octet-stream" });
}

/**
 * Builds one searchable document from all supported files inside an indexed
 * archive. The archive's original attachment reference remains the ownership
 * boundary, so the existing processing, summary, and embedding leases apply.
 */
async function extractStoredArchive(
  attachment: StoredAttachmentInput,
  signal?: AbortSignal,
): Promise<{
  type: SupportedFileType;
  content: string;
  sections: IndexSection[];
  chunks: IndexChunk[];
  assets: ExtractedAsset[];
  metadata: Record<string, unknown>;
}> {
  const sections: IndexSection[] = [{
    key: "root",
    parentKey: null,
    sectionType: "root",
    title: attachment.fileName,
    ordinal: 0,
    metadata: { source: "archive", fileName: attachment.fileName },
  }];
  const chunks: IndexChunk[] = [];
  const assets: ExtractedAsset[] = [];
  const contentParts: string[] = [];
  const warnings: string[] = [];
  let omittedWarnings = 0;
  let entryCount = 0;
  let totalTextBytes = 0;
  let totalAssetBytes = 0;
  let stop = false;

  const warn = (message: string): void => {
    if (warnings.length < MAX_ARCHIVE_WARNING_COUNT) warnings.push(message.slice(0, 1000));
    else omittedWarnings += 1;
  };

  const visit = async (
    nestedEntryId: string | null,
    parentSectionKey: string,
    parentPath: string,
    depth: number,
  ): Promise<void> => {
    throwIfAborted(signal);
    if (stop) return;
    if (depth > 32) {
      warn(`Перевищено глибину вкладених архівів: ${parentPath || attachment.fileName}`);
      return;
    }

    const entries = await invoke<ArchiveEntryRecord[]>("list_archive_entries", {
      chatId: attachment.chatId,
      referenceId: attachment.id,
      nestedEntryId,
    });

    for (const entry of entries) {
      throwIfAborted(signal);
      if (stop) break;
      if (entry.entryType === "directory") continue;

      const displayPath = parentPath
        ? `${parentPath}/${entry.entryPath}`
        : entry.entryPath;
      entryCount += 1;

      if (entry.entryType === "archive") {
        const sectionKey = `archive-entry-${entry.id}`;
        sections.push({
          key: sectionKey,
          parentKey: parentSectionKey,
          sectionType: "archive_entry",
          title: displayPath.slice(0, 300),
          ordinal: sections.length,
          metadata: {
            source: "archive",
            archiveEntryId: entry.id,
            archiveEntryPath: displayPath,
            nestedDepth: entry.nestedDepth,
          },
        });
        if (entry.nestedDocumentId && entry.extractionStatus === "completed") {
          await visit(entry.id, sectionKey, displayPath, depth + 1);
        } else {
          warn(`Вкладений архів не вдалося проіндексувати: ${displayPath}${entry.errorMessage ? ` — ${entry.errorMessage}` : ""}`);
        }
        continue;
      }

      if (entry.entryType !== "file" || entry.extractionStatus !== "completed") {
        warn(`Елемент архіву недоступний або не підтримується: ${displayPath}${entry.errorMessage ? ` — ${entry.errorMessage}` : ""}`);
        continue;
      }

      if (
        !Number.isSafeInteger(entry.uncompressedSize) ||
        entry.uncompressedSize === null ||
        entry.uncompressedSize <= 0 ||
        entry.uncompressedSize > MAX_ARCHIVE_ENTRY_BYTES
      ) {
        warn(`Елемент пропущено через некоректний розмір: ${displayPath}`);
        continue;
      }

      const extension = extensionOf(entry.entryName).toLowerCase();
      if (
        !FILE_TYPES[extension] &&
        !IMAGE_EXTENSIONS.has(extension) &&
        !TEXT_EXTENSIONS.has(extension)
      ) {
        warn(`Формат елемента архіву не підтримується: ${displayPath}`);
        continue;
      }

      const entrySectionKey = `archive-entry-${entry.id}`;
      try {
        const entryFile = await readArchiveEntryFile(attachment, entry);
        throwIfAborted(signal);
        const extracted = await extractStoredFile(entryFile, signal);
        const textBytes = extracted.chunks.reduce(
          (total, chunk) => total + new TextEncoder().encode(chunk.content).byteLength,
          0,
        );
        if (totalTextBytes + textBytes > MAX_ARCHIVE_TEXT_BYTES) {
          warn(`Подальші файли архіву не додано: досягнуто ліміт текстового індексу 30 MiB біля ${displayPath}`);
          stop = true;
          continue;
        }
        if (sections.length + extracted.sections.length > MAX_ARCHIVE_SECTION_COUNT) {
          warn(`Подальші файли архіву не додано: досягнуто ліміт секцій біля ${displayPath}`);
          stop = true;
          continue;
        }
        if (chunks.length + extracted.chunks.length > MAX_ARCHIVE_CHUNK_COUNT) {
          warn(`Подальші файли архіву не додано: досягнуто ліміт фрагментів біля ${displayPath}`);
          stop = true;
          continue;
        }

        sections.push({
          key: entrySectionKey,
          parentKey: parentSectionKey,
          sectionType: "archive_entry",
          title: displayPath.slice(0, 300),
          ordinal: sections.length,
          metadata: {
            source: "archive",
            archiveEntryId: entry.id,
            archiveEntryPath: displayPath,
            fileName: entry.entryName,
            detectedFormat: extensionOf(entry.entryName),
          },
        });

        const keyMap = new Map<string, string>([["root", entrySectionKey]]);
        for (const section of extracted.sections) {
          if (section.key === "root") continue;
          const key = `${entrySectionKey}-${section.key}`;
          keyMap.set(section.key, key);
          sections.push({
            ...section,
            key,
            parentKey: section.parentKey
              ? keyMap.get(section.parentKey) ?? entrySectionKey
              : entrySectionKey,
            ordinal: sections.length,
            metadata: {
              ...(section.metadata ?? {}),
              archiveEntryPath: displayPath,
            },
          });
        }

        for (const chunk of extracted.chunks) {
          chunks.push({
            ...chunk,
            sectionKey: keyMap.get(chunk.sectionKey) ?? entrySectionKey,
            metadata: {
              ...(chunk.metadata ?? {}),
              archiveEntryId: entry.id,
              archiveEntryPath: displayPath,
              sourceFileName: entry.entryName,
            },
          });
        }

        for (const asset of extracted.assets) {
          const size = asset.data.byteLength;
          if (
            assets.length >= MAX_DOCUMENT_ASSETS ||
            totalAssetBytes + size > MAX_DOCUMENT_ASSET_BYTES
          ) {
            warn(`Вбудований asset пропущено через сумарний ліміт сховища: ${displayPath}`);
            continue;
          }
          totalAssetBytes += size;
          assets.push({
            ...asset,
            sectionKey: asset.sectionKey
              ? keyMap.get(asset.sectionKey) ?? entrySectionKey
              : entrySectionKey,
            fileName: (asset.fileName
              ? `${displayPath} · ${asset.fileName}`
              : displayPath).slice(0, 512),
            ordinal: assets.length,
            metadata: {
              ...(asset.metadata ?? {}),
              archiveEntryId: entry.id,
              archiveEntryPath: displayPath,
            },
          });
        }

        totalTextBytes += textBytes;
        if (extracted.content.trim()) {
          contentParts.push(`## ${displayPath}\n\n${extracted.content}`);
        }
        for (const diagnostic of [
          ...(Array.isArray(extracted.metadata.parserWarnings) ? extracted.metadata.parserWarnings : []),
          ...(Array.isArray(extracted.metadata.chunkingWarnings) ? extracted.metadata.chunkingWarnings : []),
          ...(Array.isArray(extracted.metadata.assetExtractionWarnings) ? extracted.metadata.assetExtractionWarnings : []),
        ]) {
          if (typeof diagnostic === "string") warn(`${displayPath}: ${diagnostic}`);
        }
      } catch (error) {
        warn(`Не вдалося обробити ${displayPath}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  };

  await visit(null, "root", "", 0);

  if (chunks.length === 0) {
    const manifest = [
      `Архів: ${attachment.fileName}`,
      `Перевірено елементів: ${entryCount}`,
      ...warnings.slice(0, 40).map((warning) => `Попередження: ${warning}`),
    ].join("\n");
    chunks.push({
      sectionKey: "root",
      content: manifest,
      tokenCount: Math.max(1, Math.ceil(manifest.length / INDEX_CHARS_PER_ESTIMATED_TOKEN)),
      startOffset: null,
      endOffset: null,
      chunkType: "archive_manifest",
      metadata: { source: "archive_manifest" },
    });
  }

  if (omittedWarnings > 0 && warnings.length < MAX_ARCHIVE_WARNING_COUNT) {
    warnings.push(`Ще ${omittedWarnings} попереджень не показано.`);
  }
  if (warnings.length > 0 && chunks.length < MAX_ARCHIVE_CHUNK_COUNT) {
    const diagnostics = [
      `Діагностика індексації архіву ${attachment.fileName}`,
      `Оброблено елементів: ${entryCount}`,
      ...warnings.map((warning) => `- ${warning}`),
    ].join("\n");
    chunks.push({
      sectionKey: "root",
      content: diagnostics,
      tokenCount: Math.max(1, Math.ceil(diagnostics.length / INDEX_CHARS_PER_ESTIMATED_TOKEN)),
      startOffset: null,
      endOffset: null,
      chunkType: "archive_diagnostics",
      metadata: { source: "archive_diagnostics" },
    });
  }

  return {
    type: "document",
    content: contentParts.join("\n\n") || `Архів ${attachment.fileName}: текстові файли для індексації не знайдено.`,
    sections,
    chunks,
    assets,
    metadata: {
      fileName: attachment.fileName,
      mimeType: attachment.mimeType,
      extraction: "archive-officeparser",
      archiveEntryCount: entryCount,
      archiveWarnings: warnings,
      archiveWarningsOmitted: omittedWarnings,
    },
  };
}

async function extractStoredFile(
  file: File,
  signal?: AbortSignal,
): Promise<{
  type: SupportedFileType;
  content: string;
  sections: IndexSection[];
  chunks: IndexChunk[];
  assets: ExtractedAsset[];
  metadata: Record<string, unknown>;
}> {
  const type = getFileType(file);

  if (
    type === "pdf" ||
    type === "document" ||
    type === "spreadsheet" ||
    type === "presentation" ||
    type === "epub"
  ) {
    const extension = extensionOf(file.name);
    const bytes = new Uint8Array(await file.arrayBuffer());

    const ast = await OfficeParser.parseOffice(bytes, {
      abortSignal: signal,
      fileType: (extension === "tsv" ? "csv" : extension) as "pdf" | "docx" | "odt" | "rtf" | "xlsx" | "ods" | "csv" | "pptx" | "odp" | "epub",
      allowRemoteAssets: false,
      pdfWorkerSrc: PDF_WORKER,
      pdfCMapUrl: PDF_CMAPS,
      pdfDecoderUrl: PDF_DECODERS,
      ocr: true,
      extractAttachments: true,
      ocrConfig: {
        language: "eng+ukr",
        workerPath: OCR_WORKER,
        corePath: OCR_CORE,
        langPath: OCR_LANG,
        cacheMethod: "write",
        timeout: {
          workerLoad: 30_000,
          recognition: 15_000,
          autoTerminate: 10_000,
        },
        preserveLayout: true,
      },
    });

    const result = await ast.to("md", { includeImages: "ocr-text-only" });
    if (typeof result.value !== "string" || !result.value.trim()) {
      throw new Error(
        `Не вдалося отримати текст із файлу "${file.name}".`,
      );
    }

    const sections = collectAstSections(ast);
    const assetExtraction = extractOfficeAssets(ast);
    const metadata = getAstMetadata(ast);
    const parserWarnings: string[] = [];
    const addParserWarnings = (value: unknown, source: string): void => {
      if (!Array.isArray(value)) return;
      for (const warning of value) {
        const message = typeof warning === "string"
          ? warning
          : warning && typeof warning === "object" && "message" in warning && typeof warning.message === "string"
            ? warning.message
            : String(warning);
        const code = warning && typeof warning === "object" && "code" in warning
          && typeof warning.code === "string" ? `${warning.code}: ` : "";
        if (parserWarnings.length < MAX_ASSET_WARNING_MESSAGES) {
          parserWarnings.push(`${source}: ${code}${message.slice(0, 1000)}`);
        }
      }
    };
    addParserWarnings((ast as unknown as Record<string, unknown>).warnings, "OfficeParser");
    addParserWarnings((result as unknown as Record<string, unknown>).messages, "OfficeParser conversion");
    const splitBy = extension === "pdf" ? "page"
      : ["xlsx", "xlsm", "ods", "csv", "tsv"].includes(extension) ? "sheet"
        : ["pptx", "pptm", "odp"].includes(extension) ? "slide"
          : ["docx", "docm", "odt", "rtf"].includes(extension) ? "heading"
            : "paragraph";
    const nativeWarnings: string[] = [];
    let nativeChunks: IndexChunk[] = [];
    let nativeSections: IndexSection[] = [];
    try {
      const chunkResult = await (ast as unknown as {
        to: (format: "chunks", config: unknown) => Promise<{ value: unknown; messages?: unknown }>;
      }).to("chunks", {
        chunksConfig: {
          strategy: "document-structure",
          splitBy,
          maxChunkSize: INDEX_CHUNK_TARGET_SIZE,
          tableSplitStrategy: "row",
          includeMetadata: true,
          addStartIndex: true,
        },
      });
      addParserWarnings(chunkResult.messages, "OfficeParser chunks");
      const mapped = mapOfficeChunksToIndex(Array.isArray(chunkResult.value) ? chunkResult.value : []);
      nativeChunks = mapped.chunks;
      if (!nativeChunks.length) {
        nativeWarnings.push("OfficeParser не повернув структурованих фрагментів; застосовано резервне розбиття Markdown.");
        nativeChunks = splitIntoChunks(result.value);
      }
      nativeSections = mapped.sections
        .filter((section) => section.key !== "root")
        .map((section) => ({
          ...section,
          ordinal: sections.length + section.ordinal - 1,
        }));

    } catch (error) {
      nativeWarnings.push(`Структуроване розбиття OfficeParser не вдалося: ${error instanceof Error ? error.message : String(error)}`);
    }

    if (!nativeChunks.length) nativeChunks = splitIntoChunks(result.value);
    const cellExtraction = collectSpreadsheetCellChunks(ast, extension);
    nativeChunks.push(...cellExtraction.chunks);
    nativeWarnings.push(...cellExtraction.warnings);

    if (parserWarnings.length) metadata.parserWarnings = parserWarnings;
    if (nativeWarnings.length) metadata.chunkingWarnings = nativeWarnings;
    if (assetExtraction.warnings.length) metadata.assetExtractionWarnings = assetExtraction.warnings;

    const indexedSections = [...sections, ...nativeSections];
    const indexedChunks = nativeChunks.length ? nativeChunks : splitIntoChunks(result.value);
    const sourceInventory = buildOfficeSourceInventory(
      ast, extension, indexedSections, indexedChunks, assetExtraction.assets,
    );
    sourceInventory.warnings.push(...cellExtraction.warnings);
    if (cellExtraction.ranges.length) {
      metadata.spreadsheetRanges = cellExtraction.ranges;
    }
    metadata.sourceInventory = sourceInventory;
    if (sourceInventory.warnings.length) {
      metadata.sourceInventoryWarnings = sourceInventory.warnings;
    }

    return {
      type,
      content: result.value,
      sections: indexedSections,
      chunks: indexedChunks,
      assets: assetExtraction.assets,
      metadata,
    };
  }

  if (type === "image") {
    // Keep OCR text even when the original image is too large to embed as an asset.
    const ocrText = await readImageFile(file, signal);
    const assets: ExtractedAsset[] = [];
    const metadata: Record<string, unknown> = {
      fileName: file.name,
      mimeType: file.type,
      extraction: "tesseract-ocr",
    };

    if (file.size > MAX_ASSET_BYTES) {
      metadata.assetExtractionWarnings = [
        `Зображення "${file.name}" не збережено як asset: перевищено ліміт ${MAX_ASSET_BYTES / 1024 / 1024} MiB. OCR-текст збережено.`,
      ];
    } else if (file.size > 0) {
      const bytes = new Uint8Array(await file.arrayBuffer());
      assets.push({
        sectionKey: "root",
        assetType: "image",
        mimeType: file.type || null,
        fileName: file.name,
        ordinal: 0,
        data: bytes,
        metadata: ocrText.trim() ? { ocrText: ocrText.trim() } : null,
      });
    } else {
      metadata.assetExtractionWarnings = [
        `Зображення "${file.name}" не збережено як asset: файл порожній.`,
      ];
    }

    return {
      type,
      content: ocrText.trim() || `Зображення: ${file.name}`,
      sections: [{
        key: "root",
        parentKey: null,
        sectionType: "root",
        title: file.name,
        ordinal: 0,
      }],
      chunks: splitIntoChunks(ocrText.trim() || `Зображення: ${file.name}`),
      assets,
      metadata,
    };
  }

  const result = await readFile(file, signal);
  if (!result.content.trim()) {
    throw new Error(`Файл "${file.name}" не містить доступного тексту.`);
  }

  return {
    type: result.type,
    content: result.content,
    sections: [{
      key: "root",
      parentKey: null,
      sectionType: "root",
      title: file.name,
      ordinal: 0,
    }],
    chunks: splitIntoChunks(result.content),
    assets: [],
    metadata: {
      fileName: file.name,
      mimeType: file.type,
      extraction: "plain-text",
    },
  };
}

export async function readStoredAttachment(
  attachment: StoredAttachmentInput,
): Promise<ReadFileResult> {
  if (await backendFilesEnabled()) {
    const identity = fileIdentity(attachment);
    const preview = () => invoke<string>("files_preview", { identity });
    let content = await preview();
    if (!content) {
      await fileStage(attachment, "extraction");
      content = await preview();
    }
    return { name: attachment.fileName, size: attachment.originalSize,
      type: isArchiveName(attachment.fileName) ? "text" : getFileType(new File([], attachment.fileName)), content };
  }
  const file = await loadStoredAttachment(attachment);
  return readFile(file, attachment.signal);
}


function flattenChartData(value: unknown): string {
  const lines: string[] = [];
  let visited = 0;

  const visit = (current: unknown, path: string, depth: number): void => {
    if (visited >= 10000 || depth > 10 || lines.join("\n").length >= 180000) {
      return;
    }

    if (current === null || current === undefined) {
      return;
    }

    if (Array.isArray(current)) {
      current.forEach((item, index) => {
        if (visited < 10000) {
          visit(item, path ? `${path}[${index}]` : `[${index}]`, depth + 1);
        }
      });
      return;
    }

    if (typeof current === "object") {
      for (const [key, item] of Object.entries(current as Record<string, unknown>)) {
        if (visited >= 10000) break;
        visit(item, path ? `${path}.${key}` : key, depth + 1);
      }
      return;
    }

    if (
      typeof current === "string" ||
      typeof current === "number" ||
      typeof current === "boolean"
    ) {
      const text = String(current).slice(0, 180000);
      lines.push(path ? `${path}: ${text}` : text);
      visited += 1;
    }
  };

  visit(value, "", 0);
  return lines.join("\n").slice(0, 180000);
}


function createAssetIndexChunks(assets: ExtractedAsset[]): IndexChunk[] {
  const result: IndexChunk[] = [];

  for (const asset of assets) {
    const metadata = asset.metadata ?? {};
    const lines: string[] = [];

    lines.push(asset.assetType === "chart" ? "Embedded chart" : "Embedded image");

    if (asset.fileName) {
      lines.push(`File name: ${asset.fileName}`);
    }

    const altText = metadata.altText;
    if (typeof altText === "string" && altText.trim()) {
      lines.push(`Description: ${altText.trim()}`);
    }

    const visionDescription = metadata.visionDescription;
    if (
      asset.assetType === "image" &&
      typeof visionDescription === "string" &&
      visionDescription.trim()
    ) {
      lines.push(`Vision description: ${visionDescription.trim()}`);
    }
    const ocrText = metadata.ocrText;
    if (typeof ocrText === "string" && ocrText.trim()) {
      lines.push(`OCR text:\n${ocrText.trim()}`);
    }

    if (asset.assetType === "chart" && metadata.chartData !== undefined) {
      const chartText = flattenChartData(metadata.chartData);
      if (chartText) {
        lines.push(`Chart data:\n${chartText}`);
      }
    }

    const searchableText = lines.join("\n").trim();
    if (!searchableText) continue;

    const chunks = splitIntoChunks(searchableText, asset.sectionKey ?? "root");

    chunks.forEach((chunk) => {
      result.push({
        ...chunk,
        chunkType: asset.assetType === "chart" ? "chart_data" : "image_ocr",
        metadata: {
          source: "embedded_asset",
          assetType: asset.assetType,
          assetOrdinal: asset.ordinal,
          fileName: asset.fileName,
        },
      });
    });
  }

  return result;
}

type StoredAttachmentProcessingResult = {
  status: "completed" | "skipped";
  documentId?: string;
};

const MAX_PARALLEL_STORED_EXTRACTIONS = 1;
const storedExtractionQueue = new AbortableQueue(MAX_PARALLEL_STORED_EXTRACTIONS);

const inFlightAttachmentProcessing = new Map<string, SharedOperationEntry<StoredAttachmentProcessingResult>>();

function notifyStoredAttachmentProgress(
  entry: SharedOperationEntry<StoredAttachmentProcessingResult>,
  message: string,
): void {
  for (const subscriber of entry.progressSubscribers.keys()) {
    try {
      subscriber.onProgress?.(message);
    } catch (error) {
      console.warn("[Sonne] Attachment progress subscriber failed:", error);
    }
  }
}

function storedAttachmentProcessingKey(attachment: StoredAttachmentInput): string {
  return [
    attachment.chatId,
    attachment.id,
    attachment.attachmentVersionId,
    String(attachment.versionNumber),
  ].join("\u0000");
}

/**
 * Share one processing operation between the composer background effect and
 * the send pipeline. The reference and immutable version are both part of the
 * key, so a later file version can never reuse an earlier processing promise.
 */
export async function processStoredAttachment(
  attachment: StoredAttachmentInput,
): Promise<StoredAttachmentProcessingResult> {
  if (await backendFilesEnabled()) {
    const documentId = await fileStage(attachment, "extraction", attachment.onProgress ? "background" : "required");
    return { status: "completed", documentId };
  }
  try {
    throwIfAborted(attachment.signal);
  } catch (error) {
    return Promise.reject(error);
  }
  const key = storedAttachmentProcessingKey(attachment);
  const existing = getReusableSharedOperation(inFlightAttachmentProcessing, key);
  if (existing) {
    return subscribeToSharedOperation(existing, {
      signal: attachment.signal,
      onProgress: attachment.onProgress,
    });
  }

  const controller = new AbortController();
  const entry: SharedOperationEntry<StoredAttachmentProcessingResult> = {
    controller,
    promise: Promise.resolve<StoredAttachmentProcessingResult>({ status: "skipped" }),
    subscribers: new Set<SharedOperationSubscriber>(),
    progressSubscribers: new Map<SharedOperationSubscriber, () => void>(),
    settled: false,
  };
  inFlightAttachmentProcessing.set(key, entry);

  const sharedAttachment: StoredAttachmentInput = {
    ...attachment,
    signal: controller.signal,
    onProgress: (message) => notifyStoredAttachmentProgress(entry, message),
  };
  const releaseExtractionSession = reserveInteractiveOllamaSession();
  let extractionSessionReleased = false;
  const releaseSessionOnce = () => {
    if (extractionSessionReleased) return;
    extractionSessionReleased = true;
    releaseExtractionSession();
  };
  const operation = storedExtractionQueue.run(
    () => processStoredAttachmentOnce(sharedAttachment),
    controller.signal,
    () => notifyStoredAttachmentProgress(entry, "Очікування черги обробки документа…"),
  ).then((result) => {
    releaseSessionOnce();
    if (result.status === "completed" && result.documentId) {
      // Extraction subscribers own cancellation only until the extracted document is persisted.
      // Semantic indexing is background work and must not be aborted when the final extraction
      // subscriber detaches after receiving the completed extraction result.
      const embeddingAttachment: StoredAttachmentInput = {
        ...sharedAttachment,
        signal: undefined,
      };
      void processStoredAttachmentEmbeddings(embeddingAttachment).then(() => {
        notifyStoredAttachmentProgress(entry, "");
      }).catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        notifyStoredAttachmentProgress(entry, `Текст і повнотекстовий пошук доступні; семантичний індекс відкладено: ${message}`);
        console.warn(`[Sonne] Фонове embedding-індексування ${attachment.fileName} не завершилося:`, error);
      }).finally(() => {
        releaseSharedOperationProgress(entry);
      });
    } else {
      releaseSharedOperationProgress(entry);
    }
    return result;
  }).finally(() => {
    releaseSessionOnce();
    entry.settled = true;
    if (inFlightAttachmentProcessing.get(key) === entry) {
      inFlightAttachmentProcessing.delete(key);
    }
  });
  entry.promise = operation;
  return subscribeToSharedOperation(entry, {
    signal: attachment.signal,
    onProgress: attachment.onProgress,
  });
}


const inFlightAttachmentEmbedding = new Map<string, Promise<void>>();

function attachmentEmbeddingKey(attachment: StoredAttachmentInput): string {
  return storedAttachmentProcessingKey(attachment);
}

async function processStoredAttachmentEmbeddingsOnce(
  attachment: StoredAttachmentInput,
): Promise<void> {
  const statusArgs = {
    chatId: attachment.chatId,
    referenceId: attachment.id,
    attachmentVersionId: attachment.attachmentVersionId,
    versionNumber: attachment.versionNumber,
    extractor: EXTRACTOR_ID,
    extractorVersion: EXTRACTOR_VERSION,
  };
  const extracted = await invoke<{
    documentId: string | null;
    status: string | null;
    embeddingStatus: string | null;
  }>("get_attachment_processing_status", statusArgs);

  if (extracted.status !== "completed" || !extracted.documentId) return;
  const documentId = extracted.documentId;
  attachment.onProgress?.("Підготовка фонового семантичного індексу…");

  let started: {
    documentId: string;
    status: string;
    claimToken: string | null;
  } | null = null;

  // A previous app instance may have crashed while holding the embedding
  // lease. Wait for that lease to expire (or for its owner to finish) rather
  // than immediately turning a recoverable job into a visible failure.
  for (let attempt = 0; attempt <= 135; attempt += 1) {
    started = await invoke<{
      documentId: string;
      status: string;
      claimToken: string | null;
    }>("begin_document_embedding_index", statusArgs);
    if (started.documentId !== documentId) {
      throw new Error("ID документа змінився під час отримання embedding lease.");
    }
    if (started.status === "completed") return;
    if (started.claimToken) break;
    if (started.status !== "processing") {
      throw new Error(`Не вдалося отримати embedding lease (стан: ${started.status}).`);
    }

    attachment.onProgress?.("Очікування завершення або відновлення іншого embedding-процесу…");
    const latest = await invoke<{
      status: string | null;
      embeddingStatus: string | null;
    }>("get_attachment_processing_status", statusArgs);
    if (latest.status === "completed" && latest.embeddingStatus === "completed") return;
    if (attempt < 135) await new Promise((resolve) => setTimeout(resolve, 1_000));
  }

  if (!started?.claimToken) {
    throw new Error("Не вдалося отримати embedding lease після очікування власника або завершення його lease.");
  }

  const embeddingDocumentId = started.documentId;
  const embeddingToken = started.claimToken;
  let heartbeat: ReturnType<typeof setInterval> | null = null;
  let heartbeatInFlight = false;
  let claimLost = false;

  const renew = async (): Promise<void> => {
    if (claimLost) throw new Error("Embedding lease втрачено; повторіть індексацію.");
    const result = await invoke<boolean>("renew_document_embedding_claim", {
      documentId: embeddingDocumentId,
      embeddingToken,
    });
    if (!result) {
      claimLost = true;
      throw new Error("Embedding lease більше не належить цьому процесу.");
    }
  };

  heartbeat = setInterval(() => {
    if (heartbeatInFlight || claimLost) return;
    heartbeatInFlight = true;
    void invoke<boolean>("renew_document_embedding_claim", { documentId: embeddingDocumentId, embeddingToken })
      .then((renewed) => { if (!renewed) claimLost = true; })
      .catch((error: unknown) => console.warn("Не вдалося оновити embedding lease:", error))
      .finally(() => { heartbeatInFlight = false; });
  }, 30_000);

  try {
    let completedBatches = 0;
    while (true) {
      await renew();
      const batch = await invoke<Array<{ chunkId: string; content: string }>>(
        "get_document_embedding_batch",
        { documentId: embeddingDocumentId, embeddingToken, limit: 16 },
      );
      if (batch.length === 0) break;

      // The worker submits only one small batch per FIFO lease. If any
      // interactive Ollama work is active/queued, it yields without queueing
      // another background request and checks again after a short pause.
      const vectors = await createBackgroundEmbeddings(
        OLLAMA_HOST,
        batch.map((chunk) => chunk.content),
      );
      if (vectors === null) {
        await new Promise((resolve) => setTimeout(resolve, 500));
        continue;
      }
      if (
        vectors.length !== batch.length ||
        vectors.some((vector) => vector.length !== 768 || vector.some((value) => !Number.isFinite(value)))
      ) {
        throw new Error("Embedding-модель повернула некоректний векторний batch.");
      }

      await renew();
      await invoke("save_document_embedding_batch", {
        documentId: embeddingDocumentId,
        embeddingToken,
        embeddings: batch.map((chunk, index) => ({ chunkId: chunk.chunkId, vector: vectors[index] })),
      });
      completedBatches += 1;
      attachment.onProgress?.(`Фоновий семантичний індекс: збережено batch ${completedBatches}.`);
      // Give pending UI events a chance to enqueue interactive work before the
      // next background batch attempts to acquire the FIFO lease.
      await new Promise((resolve) => setTimeout(resolve, 500));
    }

    await renew();
    await invoke("finalize_document_embedding_index", { documentId: embeddingDocumentId, embeddingToken });
    attachment.onProgress?.("Семантичний індекс успішно завершено.");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!claimLost) {
      try {
        await invoke("mark_document_embedding_failed", {
          documentId: embeddingDocumentId,
          embeddingToken,
          errorCode: "embedding_failed",
          errorMessage: message,
        });
      } catch {
        // Preserve the original error and let startup lease recovery handle it.
      }
    }
    throw error;
  } finally {
    if (heartbeat !== null) clearInterval(heartbeat);
  }
}

function processStoredAttachmentEmbeddings(
  attachment: StoredAttachmentInput,
): Promise<void> {
  const key = attachmentEmbeddingKey(attachment);
  const existing = inFlightAttachmentEmbedding.get(key);
  if (existing) return existing;
  const operation = processStoredAttachmentEmbeddingsOnce(attachment).finally(() => {
    if (inFlightAttachmentEmbedding.get(key) === operation) {
      inFlightAttachmentEmbedding.delete(key);
    }
  });
  inFlightAttachmentEmbedding.set(key, operation);
  return operation;
}

/**
 * Retry semantic indexing from persisted chunks without re-running extraction.
 * Vision may append/replace asset chunks while the initial background worker is
 * active. Wait for that worker to settle (its lease is invalidated transactionally
 * when the asset chunk changes), then claim a fresh job over the current chunks.
 */
export async function retryStoredAttachmentEmbeddings(
  attachment: StoredAttachmentInput,
): Promise<void> {
  if (await backendFilesEnabled()) {
    await fileStage(attachment, "vectorIndex", "background");
    return;
  }
  const key = attachmentEmbeddingKey(attachment);
  const existing = inFlightAttachmentEmbedding.get(key);
  if (existing) {
    try {
      await existing;
    } catch {
      // A prior claim can be intentionally invalidated by a newly persisted Vision chunk.
      // The next call below re-reads durable job state and acquires a fresh lease.
    }
  }
  await processStoredAttachmentEmbeddings(attachment);
}

async function processStoredAttachmentOnce(
  attachment: StoredAttachmentInput,
): Promise<StoredAttachmentProcessingResult> {
  const signal = attachment.signal;
  throwIfAborted(signal);
  const onProgress = attachment.onProgress;
  onProgress?.("Витягування тексту, структури та зображень…");

  const statusArgs = {
    chatId: attachment.chatId,
    referenceId: attachment.id,
    attachmentVersionId: attachment.attachmentVersionId,
    versionNumber: attachment.versionNumber,
    extractor: EXTRACTOR_ID,
    extractorVersion: EXTRACTOR_VERSION,
  };

  let documentId: string | null = null;
  let processingToken: string | null = null;
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  let heartbeatInFlight = false;
  let claimLost = false;

  const renewClaim = async (): Promise<void> => {
    if (!processingToken) return;

    if (!documentId || claimLost) {
      throw new Error("Обробка документа більше не має активного права запису.");
    }

    const renewed = await invoke<boolean>(
      "renew_attachment_processing_claim",
      { documentId, processingToken },
    );

    if (!renewed) {
      claimLost = true;
      throw new Error(
        "Часове право обробки документа втрачено. Повторіть обробку.",
      );
    }
  };

  const startHeartbeat = (): void => {
    if (!documentId || !processingToken) return;

    heartbeatTimer = setInterval(() => {
      if (heartbeatInFlight || claimLost || !documentId || !processingToken) {
        return;
      }

      heartbeatInFlight = true;

      void invoke<boolean>("renew_attachment_processing_claim", {
        documentId,
        processingToken,
      })
        .then((renewed) => {
          if (!renewed) claimLost = true;
        })
        .catch((error: unknown) => {
          console.warn("Не вдалося оновити lease обробки документа:", error);
        })
        .finally(() => {
          heartbeatInFlight = false;
        });
    }, 30_000);
  };

  try {
    const existing = await invoke<{
      documentId: string | null;
      status: string | null;
    }>("get_attachment_processing_status", statusArgs);

    let documentCompleted =
      existing.status === "completed" && Boolean(existing.documentId);
    documentId = documentCompleted ? existing.documentId : null;

    if (!documentId) {
      const started = await invoke<{
        status: {
          documentId: string | null;
          status: string | null;
        };
        claimToken: string | null;
      }>("begin_attachment_processing", statusArgs);

      documentId = started.status.documentId;
      processingToken = started.claimToken;
      documentCompleted = started.status.status === "completed";

      if (!documentCompleted && !processingToken) {
        if (started.status.status === "processing") {
          // Another app window/process owns the lease. Wait for that exact
          // blob+extractor job instead of failing the send while it is indexing.
          for (let attempt = 0; attempt < 120; attempt += 1) {
            await new Promise((resolve) => setTimeout(resolve, 500));
            const latest = await invoke<{
              documentId: string | null;
              status: string | null;
            }>("get_attachment_processing_status", statusArgs);

            if (latest.status === "completed" && latest.documentId) {
              onProgress?.("Обробку документа завершено в іншому процесі.");
              return { status: "completed", documentId: latest.documentId };
            }
            if (latest.status === "failed") {
              throw new Error("Індексація вкладення завершилася помилкою в іншому процесі.");
            }
          }
          throw new Error("Не дочекалися завершення індексації вкладення в іншому процесі.");
        }

        throw new Error("Не вдалося отримати право на обробку документа.");
      }
    }

    if (!documentId) {
      throw new Error("Не вдалося отримати ID документа.");
    }

    startHeartbeat();

    if (!documentCompleted) {
      if (!processingToken) {
        throw new Error("Не вдалося підтвердити право на обробку документа.");
      }

      await renewClaim();

      throwIfAborted(signal);
      const extracted = isArchiveName(attachment.fileName)
        ? await extractStoredArchive(attachment, signal)
        : await extractStoredFile(await loadStoredAttachment(attachment), signal);
      // Parser workers are not always cooperatively cancellable. Never persist
      // their result after the owning operation has been cancelled.
      throwIfAborted(signal);
      // Image bytes and OCR/alt-text metadata are persisted immediately.
      // Expensive Gemma Vision is reserved for explicit image-analysis requests.
      const visionAssets = extracted.assets;

      await renewClaim();

      onProgress?.("Підготовка пошукових фрагментів…");

      const chunks = [
        ...extracted.chunks,
        ...createAssetIndexChunks(visionAssets),
      ];

      if (!chunks.length) {
        throw new Error("Не вдалося отримати текстові фрагменти документа.");
      }

      if (chunks.length > 50000) {
        throw new Error("Документ перевищує ліміт у 50000 фрагментів.");
      }
      const chunkTextBytes = chunks.reduce(
        (total, chunk) => total + new TextEncoder().encode(chunk.content).byteLength,
        0,
      );
      if (chunkTextBytes > MAX_DOCUMENT_CHUNK_TEXT_BYTES) {
        throw new Error("Текстові фрагменти документа перевищують ліміт сховища 32 MiB.");
      }

      await renewClaim();
      throwIfAborted(signal);

      const binaryPayload = encodeExtractedDocumentBinaryPayload({
        ...statusArgs,
        processingToken,
        detectedFormat: extensionOf(attachment.fileName),
        language: "eng+ukr",
        metadata: {
          ...extracted.metadata,
          fileName: attachment.fileName,
          mimeType: attachment.mimeType,
          parserType: "officeparser",
        },
        sourceSize: attachment.originalSize,
        sections: extracted.sections,
        chunks,
        assets: visionAssets,
      });
      const saved = await invoke<{
        documentId: string;
        assetCount: number;
        assetWarningCount: number;
        assetWarnings: string[];
        assetWarningsOmitted: number;
      }>("save_extracted_document_binary", binaryPayload);

      if (saved.assetWarningCount > 0) {
        onProgress?.(
          `Збережено assets: ${saved.assetCount}; попереджень: ${saved.assetWarningCount}.`,
        );
        for (const warning of saved.assetWarnings.slice(0, 5)) {
          onProgress?.(`Asset: ${warning}`);
        }
        if (saved.assetWarningCount > saved.assetWarnings.length) {
          onProgress?.(
            `Ще ${saved.assetWarningCount - saved.assetWarnings.length} попереджень не показано.`,
          );
        }
      }

      documentId = saved.documentId;
    }

    if (!documentId) {
      throw new Error("Не вдалося отримати ID документа.");
    }

    onProgress?.("Текст, структура, assets і FTS-індекс збережено.");
    return { status: "completed", documentId };
  } catch (error) {
    const message =
      error instanceof Error ? error.message : String(error);
    const cancellationReason = signal?.reason;
    const errorCode = signal?.aborted
      ? cancellationReason && typeof cancellationReason === "object" && "name" in cancellationReason
        && cancellationReason.name === "TimeoutError" ? "extraction_timeout" : "cancelled"
      : "extraction_failed";

    if (processingToken) {
      try {
        await invoke("mark_attachment_processing_failed", {
          ...statusArgs,
          processingToken,
          errorCode,
          errorMessage: message,
        });
      } catch {
        // Preserve the original processing error.
      }
    }

    throw error;
  } finally {
    if (heartbeatTimer !== null) {
      clearInterval(heartbeatTimer);
    }
  }
}
