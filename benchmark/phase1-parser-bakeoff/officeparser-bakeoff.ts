import { OfficeParser } from "officeparser";

type GroundTruth = {
  schema_version: number;
  files: Array<{
    file: string;
    format: string;
    required_text?: string[];
    page_markers?: string[];
    sheets?: string[];
    expected_images?: number;
    page_count?: number;
    table_cells?: string[][];
    formulas?: Array<Record<string, unknown>>;
    formula_text?: string[];
    embedded_image_markers?: string[];
  }>;
};

const input = document.querySelector<HTMLInputElement>("#files")!;
const button = document.querySelector<HTMLButtonElement>("#run")!;
const status = document.querySelector<HTMLPreElement>("#status")!;
const PDF_WORKER = "/resources/pdfjs/pdf.worker.min.mjs";
const PDF_CMAPS = "/resources/pdfjs/cmaps/";
const PDF_DECODERS = "/resources/pdfjs/wasm/";
const OCR_WORKER = "/resources/tesseract/worker.min.js";
const OCR_CORE = "/resources/tesseract/core/";
const OCR_LANG = "/resources/tesseract/lang/";

const supported = new Set([
  "pdf", "docx", "xlsx", "pptx", "html", "md", "txt", "csv", "epub",
]);

function normalize(value: string): string {
  return value.normalize("NFKC").replace(/\s+/g, " ").trim().toLocaleLowerCase();
}

type OfficeChunk = {
  text?: string;
  metadata?: {
    sourceType?: string;
    pageNumber?: number;
    slideNumber?: number;
    sheetName?: string;
    [key: string]: unknown;
  };
};

type OfficeAttachment = {
  type?: string;
  name?: string;
  mimeType?: string;
  data?: string;
  ocrText?: string;
};

type ChunkResult = { value?: unknown; messages?: unknown[] };

function inspectAst(root: unknown) {
  const typeCounts: Record<string, number> = {};
  const pageNumbers = new Set<number>();
  const slideNumbers = new Set<number>();
  const sheetNames = new Set<string>();
  let visited = 0;
  const seen = new WeakSet<object>();

  const visit = (value: unknown, depth: number) => {
    if (depth > 80 || value === null || value === undefined) return;
    if (Array.isArray(value)) {
      for (const item of value) visit(item, depth + 1);
      return;
    }
    if (typeof value !== "object") return;
    if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) return;
    if (seen.has(value)) return;
    seen.add(value);
    visited++;
    const node = value as Record<string, unknown>;
    if (typeof node.type === "string") {
      typeCounts[node.type] = (typeCounts[node.type] ?? 0) + 1;
    }
    const metadata = node.metadata;
    if (metadata && typeof metadata === "object") {
      const m = metadata as Record<string, unknown>;
      for (const key of ["page", "pageNumber", "page_number", "pageIndex"]) {
        const n = m[key];
        if (typeof n === "number" && Number.isFinite(n)) pageNumbers.add(n);
      }
      const slide = m.slideNumber;
      if (typeof slide === "number" && Number.isFinite(slide)) slideNumbers.add(slide);
      if (typeof m.sheetName === "string" && m.sheetName.trim()) sheetNames.add(m.sheetName.trim());
    }
    for (const [key, child] of Object.entries(node)) {
      if (["parent", "_parent", "data", "buffer", "image", "bitmap", "raw", "bytes"].includes(key)) continue;
      visit(child, depth + 1);
    }
  };
  visit(root, 0);
  return {
    visitedNodes: visited,
    typeCounts,
    pageNumbers: [...pageNumbers].sort((a, b) => a - b),
    slideNumbers: [...slideNumbers].sort((a, b) => a - b),
    sheetNames: [...sheetNames].sort((a, b) => a.localeCompare(b)),
  };
}

function normalizeChunkList(value: unknown): OfficeChunk[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is OfficeChunk =>
    item !== null && typeof item === "object" &&
    (typeof (item as OfficeChunk).text === "string" || typeof (item as OfficeChunk).metadata === "object")
  );
}

function findChunkMarkerLocations(
  chunks: OfficeChunk[],
  markers: string[],
  locatorKey: "pageNumber" | "slideNumber",
) {
  return markers.map((marker) => {
    const locators = new Set<number>();
    for (const chunk of chunks) {
      const text = typeof chunk.text === "string" ? chunk.text : "";
      const locator = chunk.metadata?.[locatorKey];
      if (text && normalize(text).includes(normalize(marker)) && typeof locator === "number" && Number.isFinite(locator)) {
        locators.add(locator);
      }
    }
    return { marker, locators: [...locators].sort((a, b) => a - b) };
  });
}

function getSheetNamesFromChunks(chunks: OfficeChunk[]): string[] {
  return [...new Set(chunks
    .map((chunk) => chunk.metadata?.sheetName)
    .filter((value): value is string => typeof value === "string" && value.trim().length > 0)
    .map((value) => value.trim()))].sort((a, b) => a.localeCompare(b));
}

function excelAddressToIndexes(address: string): { row: number; col: number } | null {
  const match = /^\$?([A-Z]{1,3})\$?(\d+)$/i.exec(address.trim());
  if (!match) return null;
  let col = 0;
  for (const char of match[1].toUpperCase()) col = col * 26 + char.charCodeAt(0) - 64;
  return { row: Number(match[2]), col };
}

function scalarText(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return "";
}

function inspectXlsxCells(root: unknown, chunks: OfficeChunk[], expected: string[][]) {
  const cells: Array<{
    sheet: string | null;
    row: number | null;
    col: number | null;
    text: string;
  }> = [];
  const seen = new WeakSet<object>();
  const visit = (value: unknown, currentSheet: string | null, depth: number) => {
    if (depth > 80 || value === null || value === undefined) return;
    if (Array.isArray(value)) {
      for (const item of value) visit(item, currentSheet, depth + 1);
      return;
    }
    if (typeof value !== "object" || value instanceof ArrayBuffer || ArrayBuffer.isView(value)) return;
    if (seen.has(value)) return;
    seen.add(value);
    const node = value as Record<string, unknown>;
    const metadata = node.metadata && typeof node.metadata === "object"
      ? node.metadata as Record<string, unknown>
      : {};
    let sheet = currentSheet;
    if (node.type === "sheet") {
      const name = metadata.sheetName ?? node.sheetName ?? metadata.name ?? node.name ?? node.title ?? node.text;
      if (typeof name === "string" && name.trim()) sheet = name.trim();
    }
    if (node.type === "cell") {
      const rowValue = metadata.row;
      const colValue = metadata.col;
      cells.push({
        sheet: typeof metadata.sheetName === "string" ? metadata.sheetName : sheet,
        row: typeof rowValue === "number" && Number.isFinite(rowValue) ? rowValue : null,
        col: typeof colValue === "number" && Number.isFinite(colValue) ? colValue : null,
        text: scalarText(node.text) || scalarText(node.value),
      });
    }
    for (const [key, child] of Object.entries(node)) {
      if (["parent", "_parent", "data", "buffer", "image", "bitmap", "raw", "bytes"].includes(key)) continue;
      visit(child, sheet, depth + 1);
    }
  };
  visit(root, null, 0);

  return expected.map(([sheet, address, expectedValue]) => {
    const indexes = excelAddressToIndexes(address);
    const candidates = cells.filter((cell) =>
      cell.sheet === sheet && normalize(cell.text).includes(normalize(expectedValue))
    );
    // OfficeParser documents row/col as zero-based. Avoid ambiguous one-based matching.
    const matched = indexes ? candidates.find((cell) =>
      cell.row !== null && cell.col !== null &&
      cell.row + 1 === indexes.row && cell.col + 1 === indexes.col
    ) : undefined;
    return {
      sheet,
      address,
      expectedValue,
      sheetFound: chunks.some((chunk) => normalize(chunk.metadata?.sheetName ?? "") === normalize(sheet)),
      valueFoundInSheet: candidates.length > 0,
      sourceCellLocatorFound: Boolean(matched),
      observedCoordinates: candidates.map((cell) => ({ row: cell.row, col: cell.col })),
    };
  });
}

function inspectXlsxFormulas(root: unknown, expectedFormulas: Array<Record<string, unknown>>) {
  const cells: Array<{
    sheet: string | null;
    row: number | null;
    col: number | null;
    formula: string | null;
    cachedValue: string;
  }> = [];
  const seen = new WeakSet<object>();
  const visit = (value: unknown, currentSheet: string | null, depth: number) => {
    if (depth > 80 || value === null || value === undefined) return;
    if (Array.isArray(value)) {
      for (const item of value) visit(item, currentSheet, depth + 1);
      return;
    }
    if (typeof value !== "object" || value instanceof ArrayBuffer || ArrayBuffer.isView(value)) return;
    if (seen.has(value)) return;
    seen.add(value);
    const node = value as Record<string, unknown>;
    const metadata = node.metadata && typeof node.metadata === "object"
      ? node.metadata as Record<string, unknown>
      : {};
    let sheet = currentSheet;
    if (node.type === "sheet") {
      const name = metadata.sheetName ?? node.sheetName ?? metadata.name ?? node.name ?? node.title ?? node.text;
      if (typeof name === "string" && name.trim()) sheet = name.trim();
    }
    if (node.type === "cell") {
      const formula = metadata.formula ?? node.formula;
      if (typeof formula === "string") {
        cells.push({
          sheet: typeof metadata.sheetName === "string" ? metadata.sheetName : sheet,
          row: typeof metadata.row === "number" ? metadata.row : null,
          col: typeof metadata.col === "number" ? metadata.col : null,
          formula: formula.replace(/^=/, ""),
          // OfficeParser exposes text/value as the last cached result, not a recalculation.
          cachedValue: scalarText(node.text) || scalarText(node.value),
        });
      }
    }
    for (const [key, child] of Object.entries(node)) {
      if (["parent", "_parent", "data", "buffer", "image", "bitmap", "raw", "bytes"].includes(key)) continue;
      visit(child, sheet, depth + 1);
    }
  };
  visit(root, null, 0);

  return expectedFormulas.map((expected) => {
    const location = String(expected.cell ?? "");
    const separator = location.lastIndexOf("!");
    const sheet = separator >= 0 ? location.slice(0, separator) : "Summary";
    const address = separator >= 0 ? location.slice(separator + 1) : location;
    const indexes = excelAddressToIndexes(address);
    const expectedFormula = String(expected.formula ?? "").replace(/^=/, "");
    const candidate = cells.find((cell) =>
      cell.sheet === sheet && indexes !== null &&
      cell.row !== null && cell.col !== null &&
      cell.row + 1 === indexes.row && cell.col + 1 === indexes.col
    );
    const formulaMatches = Boolean(
      candidate?.formula && normalize(candidate.formula) === normalize(expectedFormula)
    );
    const expectedCached = scalarText(expected.cached_value);
    const cachedValueMatches = Boolean(
      candidate && normalize(candidate.cachedValue) === normalize(expectedCached)
    );
    return {
      sheet,
      cell: address,
      expectedFormula,
      actualFormula: candidate?.formula ?? null,
      expectedCachedValue: expected.cached_value ?? null,
      actualCachedValue: candidate?.cachedValue ?? null,
      sourceCellLocatorFound: Boolean(candidate),
      formulaMatches,
      cachedValueMatches,
    };
  });
}

function inspectDocxTableStructure(root: unknown, expectedRows: string[][]) {
  const tables: Array<{ rows: number; columns: number; cellCount: number }> = [];
  const seen = new WeakSet<object>();
  const visit = (value: unknown, depth: number) => {
    if (depth > 80 || value === null || value === undefined) return;
    if (Array.isArray(value)) {
      for (const item of value) visit(item, depth + 1);
      return;
    }
    if (typeof value !== "object" || value instanceof ArrayBuffer || ArrayBuffer.isView(value)) return;
    if (seen.has(value)) return;
    seen.add(value);
    const node = value as Record<string, unknown>;
    if (node.type === "table" && Array.isArray(node.children)) {
      const rows = (node.children as unknown[]).filter((child) =>
        child !== null && typeof child === "object" && (child as Record<string, unknown>).type === "row"
      ) as Array<Record<string, unknown>>;
      const columnCounts = rows.map((row) => Array.isArray(row.children)
        ? (row.children as unknown[]).filter((cell) =>
            cell !== null && typeof cell === "object" && (cell as Record<string, unknown>).type === "cell"
          ).length
        : 0);
      tables.push({
        rows: rows.length,
        columns: columnCounts.length ? Math.max(...columnCounts) : 0,
        cellCount: columnCounts.reduce((sum, count) => sum + count, 0),
      });
    }
    for (const [key, child] of Object.entries(node)) {
      if (["parent", "_parent", "data", "buffer", "image", "bitmap", "raw", "bytes"].includes(key)) continue;
      visit(child, depth + 1);
    }
  };
  visit(root, 0);

  const expectedRowCount = expectedRows.length;
  const expectedColumnCount = Math.max(0, ...expectedRows.map((row) => row.length));
  const shapeChecks = expectedRows.length ? tables.map((table, index) => ({
    table: index + 1,
    actualRows: table.rows,
    expectedRows: expectedRowCount,
    actualColumns: table.columns,
    expectedColumns: expectedColumnCount,
    matches: table.rows === expectedRowCount && table.columns === expectedColumnCount,
  })) : [];
  return {
    tables,
    tableCount: tables.length,
    rowNodeCount: tables.reduce((sum, table) => sum + table.rows, 0),
    cellNodeCount: tables.reduce((sum, table) => sum + table.cellCount, 0),
    shapeChecks,
    shapeMatches: expectedRows.length === 0 || shapeChecks.some((check) => check.matches),
  };
}

function inspectImageAttachments(value: unknown) {
  const attachments = Array.isArray(value) ? value as OfficeAttachment[] : [];
  const images = attachments.filter((item) =>
    item && (item.type === "image" || String(item.mimeType ?? "").toLowerCase().startsWith("image/"))
  );
  const checks = images.map((item) => {
    const raw = typeof item.data === "string"
      ? item.data.replace(/^data:[^,]*,/, "").replace(/\s/g, "")
      : "";
    let byteLength = 0;
    let signature = "unknown";
    let decodeError: string | null = null;
    try {
      const binary = atob(raw);
      byteLength = binary.length;
      const bytes = Array.from(binary.slice(0, 12), (char) => char.charCodeAt(0));
      if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) signature = "png";
      else if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) signature = "jpeg";
      else if (String.fromCharCode(...bytes.slice(0, 3)) === "GIF") signature = "gif";
      else if (String.fromCharCode(...bytes.slice(0, 2)) === "BM") signature = "bmp";
      else if (String.fromCharCode(...bytes.slice(0, 4)) === "RIFF" && String.fromCharCode(...bytes.slice(8, 12)) === "WEBP") signature = "webp";
      else if (bytes[0] === 0x49 && bytes[1] === 0x49 && bytes[2] === 0x2a && bytes[3] === 0x00) signature = "tiff";
      else if (bytes[0] === 0x4d && bytes[1] === 0x4d && bytes[2] === 0x00 && bytes[3] === 0x2a) signature = "tiff";
    } catch (error) {
      decodeError = error instanceof Error ? error.message : String(error);
    }
    const mime = String(item.mimeType ?? "").toLowerCase();
    const expectedSignature = mime.includes("jpeg") ? "jpeg" : mime.split("/")[1]?.replace("x-", "") ?? "";
    const signatureMatches = Boolean(signature !== "unknown" && (
      expectedSignature === signature || (expectedSignature === "jpg" && signature === "jpeg")
    ));
    return {
      name: item.name ?? null,
      mimeType: item.mimeType ?? null,
      byteLength,
      signature,
      signatureMatches,
      valid: byteLength > 0 && signatureMatches && decodeError === null,
      ocrText: typeof item.ocrText === "string" ? item.ocrText : "",
      decodeError,
    };
  });
  return {
    imageAttachmentCount: images.length,
    validImageAttachmentCount: checks.filter((item) => item.valid).length,
    checks,
    ocrText: checks.map((item) => item.ocrText).filter(Boolean).join("\n"),
  };
}

function stripBase64Images(markdown: string) {
  let base64Characters = 0;
  let dataUriCount = 0;
  const sanitized = markdown.replace(
    /data:image\/[a-zA-Z0-9.+-]+;base64,([A-Za-z0-9+/=\r\n]+)/g,
    (_whole, payload: string) => {
      dataUriCount++;
      base64Characters += payload.replace(/\s/g, "").length;
      return `[IMAGE_DATA_REMOVED_${dataUriCount}]`;
    },
  );
  return { sanitized, base64Characters, dataUriCount };
}

function getExtension(name: string): string {
  return name.toLowerCase().split(".").pop() ?? "";
}

function findMarkerLocations(root: unknown, markers: string[]) {
  const found = new Map<string, Set<number>>();
  for (const marker of markers) found.set(marker, new Set<number>());
  const seen = new WeakSet<object>();
  const visit = (value: unknown, inheritedPage: number | null, depth: number) => {
    if (depth > 80 || value === null || value === undefined) return;
    if (Array.isArray(value)) {
      for (const item of value) visit(item, inheritedPage, depth + 1);
      return;
    }
    if (typeof value !== "object") return;
    if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) return;
    if (seen.has(value)) return;
    seen.add(value);
    const node = value as Record<string, unknown>;
    const metadata = node.metadata && typeof node.metadata === "object"
      ? node.metadata as Record<string, unknown>
      : {};
    let page = inheritedPage;
    for (const key of ["page", "pageNumber", "page_number", "pageIndex"]) {
      const candidate = metadata[key] ?? node[key];
      if (typeof candidate === "number" && Number.isFinite(candidate)) {
        page = candidate;
        break;
      }
    }
    const ownText = ["text", "value", "content", "title", "alt", "description", "markdown"]
      .map((key) => node[key])
      .filter((item): item is string => typeof item === "string")
      .join(" ");
    if (ownText && !/^data:image\//i.test(ownText)) {
      const normalized = normalize(ownText);
      for (const marker of markers) {
        if (normalized.includes(normalize(marker)) && page !== null) {
          found.get(marker)?.add(page);
        }
      }
    }
    for (const [key, child] of Object.entries(node)) {
      if (["parent", "_parent", "data", "buffer", "image", "bitmap", "raw", "bytes"].includes(key)) continue;
      visit(child, page, depth + 1);
    }
  };
  visit(root, null, 0);
  return markers.map((marker) => ({ marker, pageNumbers: [...(found.get(marker) ?? [])].sort((a, b) => a - b) }));
}

async function downloadReport(report: unknown) {
  const blob = new Blob([JSON.stringify(report, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "officeparser-bakeoff-results.json";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

button.addEventListener("click", async () => {
  const selected = Array.from(input.files ?? []);
  const corpusFile = selected.find((file) => /ground-truth\/corpus\.json$/i.test(file.webkitRelativePath || file.name));
  if (!corpusFile) {
    status.textContent = "Не знайдено ground-truth/corpus.json. Обери кореневу папку всього corpus v2, а не лише source.";
    return;
  }

  let ground: GroundTruth;
  try {
    ground = JSON.parse(await corpusFile.text()) as GroundTruth;
  } catch (error) {
    status.textContent = `Не вдалося прочитати ground-truth: ${String(error)}`;
    return;
  }

  const records = ground.files.filter((record) => supported.has(record.file.toLowerCase().split(".").pop() ?? ""));
  if (!records.length) {
    status.textContent = "Ground-truth не містить підтримуваних файлів.";
    return;
  }

  button.disabled = true;
  const results: Array<Record<string, unknown>> = [];
  try {
    for (let index = 0; index < records.length; index++) {
      const record = records[index];
      const sourceFile = selected.find((file) => (file.webkitRelativePath || "").replace(/\\/g, "/").endsWith(`/source/${record.file}`));
      if (!sourceFile) {
        results.push({ file: record.file, status: "missing-source-file" });
        continue;
      }
      status.textContent = `OfficeParser ${index + 1}/${records.length}: ${record.file}`;
      const started = performance.now();
      try {
        const extension = getExtension(record.file);
        const directRead = ["txt", "md", "html"].includes(extension);
        let rawMarkdown: string;
        let astRoot: unknown = null;
        let astStats = {
          visitedNodes: 0,
          typeCounts: {} as Record<string, number>,
          pageNumbers: [] as number[],
          slideNumbers: [] as number[],
          sheetNames: [] as string[],
        };
        let pageLocations: Array<{ marker: string; pageNumbers: number[] }> = [];
        let slideLocations: Array<{ marker: string; slideNumbers: number[] }> = [];
        let locatorChunks: OfficeChunk[] = [];
        let chunkMessages: unknown[] = [];
        let parserMessages: unknown[] = [];
        let imageAttachmentAudit = {
          imageAttachmentCount: 0,
          validImageAttachmentCount: 0,
          checks: [] as Array<Record<string, unknown>>,
          ocrText: "",
        };
        let xlsxFormulaChecks: ReturnType<typeof inspectXlsxFormulas> = [];
        let docxTableStructure = {
          tables: [] as Array<{ rows: number; columns: number; cellCount: number }>,
          tableCount: 0,
          rowNodeCount: 0,
          cellNodeCount: 0,
          shapeChecks: [] as Array<Record<string, unknown>>,
          shapeMatches: true,
        };
        if (directRead) {
          // These formats follow Sonne's current direct text path, not
          // OfficeParser. Keep that baseline faithful to the production code.
          rawMarkdown = (await sourceFile.text()).replace(/^\uFEFF/, "");
        } else {
          const ast = await OfficeParser.parseOffice(await sourceFile.arrayBuffer(), {
            fileType: extension,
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
              preserveLayout: true,
            },
          } as never);
          const markdownResult = await ast.to("md", { includeImages: "ocr-text-only" });
          rawMarkdown = typeof markdownResult.value === "string" ? markdownResult.value : String(markdownResult.value ?? "");
          astRoot = (ast as unknown as Record<string, unknown>).content;
          astStats = inspectAst(astRoot);
          imageAttachmentAudit = inspectImageAttachments((ast as unknown as Record<string, unknown>).attachments);
          const markersForLocations = record.page_markers ?? record.required_text ?? [];
          const chunksSplitBy = extension === "pptx" ? "slide" : extension === "xlsx" ? "sheet" : "page";
          if (["pdf", "pptx", "xlsx"].includes(extension)) {
            try {
              const chunkResult = await (ast as unknown as {
                to: (format: string, config?: unknown) => Promise<ChunkResult>
              }).to("chunks", {
                chunksConfig: {
                  strategy: "document-structure",
                  splitBy: chunksSplitBy,
                  maxChunkSize: 100000,
                  includeMetadata: true,
                },
              });
              locatorChunks = normalizeChunkList(chunkResult.value);
              chunkMessages = chunkResult.messages ?? [];
            } catch (chunkError) {
              chunkMessages = [{ type: "error", message: `Chunk locator extraction failed: ${String(chunkError)}` }];
            }
          }
          if (extension === "pdf") {
            const locations = findChunkMarkerLocations(locatorChunks, markersForLocations, "pageNumber");
            pageLocations = locations.map((item) => ({ marker: item.marker, pageNumbers: item.locators }));
            if (!locatorChunks.length || pageLocations.every((item) => !item.pageNumbers.length)) {
              pageLocations = findMarkerLocations(astRoot, markersForLocations);
            }
          } else if (extension === "pptx") {
            slideLocations = findChunkMarkerLocations(locatorChunks, markersForLocations, "slideNumber")
              .map((item) => ({ marker: item.marker, slideNumbers: item.locators }));
          }
          parserMessages = [
            ...((markdownResult as unknown as { messages?: unknown[] }).messages ?? []),
            ...chunkMessages,
          ];
        }
        const stripped = stripBase64Images(rawMarkdown);
        const normalized = normalize(stripped.sanitized);
        const markers = record.required_text ?? [];
        const observedSheetNames = extension === "xlsx" ? getSheetNamesFromChunks(locatorChunks) : [];
        const markerChecks = markers.map((marker: string) => {
          const isSheetMarker = extension === "xlsx" && (record.sheets ?? []).some((sheet: string) => normalize(sheet) === normalize(marker));
          return {
            marker,
            found: isSheetMarker
              ? observedSheetNames.some((sheet) => normalize(sheet) === normalize(marker))
              : normalized.includes(normalize(marker)),
            source: isSheetMarker ? "officeparser_chunk_metadata.sheetName" : "document_text",
          };
        });
        const tableCellMarkers = extension === "xlsx" ? [] : (record.table_cells ?? []).flat().map((marker) => ({
          marker,
          found: normalized.includes(normalize(marker)),
        }));
        const xlsxCellChecks: ReturnType<typeof inspectXlsxCells> = extension === "xlsx"
          ? inspectXlsxCells(astRoot, locatorChunks, record.table_cells ?? [])
          : [];
        xlsxFormulaChecks = extension === "xlsx"
          ? inspectXlsxFormulas(astRoot, (record.formulas ?? []) as Array<Record<string, unknown>>)
          : [];
        docxTableStructure = extension === "docx"
          ? inspectDocxTableStructure(astRoot, record.table_cells ?? [])
          : docxTableStructure;
        const sheetNameChecks: Array<{ sheet: string; found: boolean }> = extension === "xlsx"
          ? (record.sheets ?? []).map((sheet: string) => ({
              sheet,
              found: observedSheetNames.some((value) => normalize(value) === normalize(sheet)),
            }))
          : [];
        const formulaMarkerChecks = (record.formula_text ?? []).map((marker) => ({
          marker,
          found: normalized.includes(normalize(marker)),
        }));
        const normalizedImageOcr = normalize(imageAttachmentAudit.ocrText);
        const embeddedImageMarkerChecks = (record.embedded_image_markers ?? []).map((marker) => ({
          marker,
          found: normalized.includes(normalize(marker)) || normalizedImageOcr.includes(normalize(marker)),
          source: normalized.includes(normalize(marker)) ? "rendered_document_text" : normalizedImageOcr.includes(normalize(marker)) ? "attachment_ocr_text" : "not_found",
        }));
        const pageMarkerChecks = extension === "pdf" ? (record.page_markers ?? []).map((marker, index) => {
          const location = pageLocations.find((item) => item.marker === marker);
          const observedPages = location?.pageNumbers ?? [];
          return {
            expectedPage: index + 1,
            marker,
            found: observedPages.length > 0,
            observedPages,
            pageMatches: observedPages.includes(index + 1),
          };
        }) : [];
        const slideMarkerChecks = extension === "pptx" ? (record.page_markers ?? []).map((marker, index) => {
          const location = slideLocations.find((item) => item.marker === marker);
          const observedSlides = location?.slideNumbers ?? [];
          return {
            expectedSlide: index + 1,
            marker,
            found: observedSlides.length > 0,
            observedSlides,
            slideMatches: observedSlides.includes(index + 1),
          };
        }) : [];
        const countByType = (pattern: RegExp) => Object.entries(astStats.typeCounts)
          .filter(([name]) => pattern.test(name))
          .reduce((sum, [, count]) => sum + count, 0);
        const imageNodeCount = countByType(/image|picture|figure/i);
        const tableNodeCount = countByType(/table/i);
        const tableCellNodeCount = countByType(/cell/i);
        const formulaNodeCount = countByType(/formula|math/i);
        const listNodeCount = countByType(/list|bullet|numbering/i);
        const pageCount = extension === "pdf"
          ? new Set(locatorChunks.map((chunk) => chunk.metadata?.pageNumber).filter((n): n is number => typeof n === "number")).size
          : null;
        const slideCount = extension === "pptx"
          ? new Set(locatorChunks.map((chunk) => chunk.metadata?.slideNumber).filter((n): n is number => typeof n === "number")).size
          : null;
        const coverageFailures: string[] = [];
        if (!directRead && !astRoot) coverageFailures.push("parser_ast_unavailable");
        if (markerChecks.some((item) => !item.found)) coverageFailures.push("required_text_missing");
        if (extension === "pdf") {
          if (pageMarkerChecks.some((item) => !item.pageMatches)) coverageFailures.push("pdf_page_provenance_incomplete");
          if (typeof record.page_count === "number" && pageCount !== record.page_count) coverageFailures.push(`pdf_page_count_mismatch:${pageCount}/${record.page_count}`);
        }
        if (extension === "pptx") {
          if (slideMarkerChecks.some((item) => !item.slideMatches)) coverageFailures.push("pptx_slide_provenance_incomplete");
          if (typeof record.page_count === "number" && slideCount !== record.page_count) coverageFailures.push(`pptx_slide_count_mismatch:${slideCount}/${record.page_count}`);
        }
        if (extension === "xlsx") {
          if (sheetNameChecks.some((item) => !item.found)) coverageFailures.push("xlsx_sheet_metadata_incomplete");
          if (xlsxCellChecks.some((item) => !item.sourceCellLocatorFound)) coverageFailures.push("xlsx_cell_address_provenance_incomplete");
          if (xlsxFormulaChecks.some((item) => !item.sourceCellLocatorFound || !item.formulaMatches || !item.cachedValueMatches)) coverageFailures.push("xlsx_formula_or_cached_value_incomplete");
        }
        if (extension === "docx" && record.table_cells?.length && !docxTableStructure.shapeMatches) {
          coverageFailures.push("docx_table_shape_incomplete");
        }
        if (tableCellMarkers.some((item) => !item.found)) coverageFailures.push("table_cell_marker_missing");
        if (formulaMarkerChecks.some((item) => !item.found)) coverageFailures.push("formula_marker_missing");
        if (embeddedImageMarkerChecks.some((item) => !item.found)) coverageFailures.push("embedded_image_ocr_incomplete");
        if (["docx", "pptx"].includes(extension) && typeof record.expected_images === "number") {
          if (imageNodeCount !== record.expected_images) coverageFailures.push(`image_node_count_mismatch:${imageNodeCount}/${record.expected_images}`);
          if (imageAttachmentAudit.imageAttachmentCount !== record.expected_images || imageAttachmentAudit.validImageAttachmentCount !== record.expected_images) {
            coverageFailures.push(`image_attachment_integrity_mismatch:${imageAttachmentAudit.validImageAttachmentCount}/${record.expected_images}`);
          }
        }
        const parserCoverageStatus = coverageFailures.length ? "partial" : "full";
        const markdownName = record.file.replace(/[^a-zA-Z0-9._-]/g, "_") + ".md";
        results.push({
          file: record.file,
          format: record.format,
          status: directRead ? "direct-text-read" : "parsed",
          coverageStatus: parserCoverageStatus,
          coverageFailures,
          locatorKind: extension === "pdf" ? "page" : extension === "pptx" ? "slide" : extension === "xlsx" ? "sheet" : null,
          pageCount,
          expectedPageCount: extension === "pdf" ? record.page_count ?? null : null,
          slideCount,
          expectedSlideCount: extension === "pptx" ? record.page_count ?? null : null,
          sheetNamesObserved: observedSheetNames,
          sheetNameChecks,
          xlsxCellChecks,
          xlsxFormulaChecks,
          docxTableStructure,
          imageAttachmentCount: imageAttachmentAudit.imageAttachmentCount,
          validImageAttachmentCount: imageAttachmentAudit.validImageAttachmentCount,
          imageAttachmentChecks: imageAttachmentAudit.checks,
          slideMarkerChecks,
          slideMarkersMatchingExpectedLocation: slideMarkerChecks.filter((item) => item.slideMatches).length,
          slideMarkersTotal: slideMarkerChecks.length,
          durationMs: Math.round(performance.now() - started),
          outputCharacters: rawMarkdown.length,
          sanitizedCharacters: stripped.sanitized.length,
          base64ImageCharacters: stripped.base64Characters,
          base64ImageRatio: rawMarkdown.length ? Number((stripped.base64Characters / rawMarkdown.length).toFixed(5)) : 0,
          embeddedImageDataUriCount: stripped.dataUriCount,
          imageNodeCount,
          tableNodeCount,
          tableCellNodeCount,
          tableRowNodeCount: docxTableStructure.rowNodeCount,
          formulaNodeCount,
          listNodeCount,
          expectedImageCount: record.expected_images ?? null,
          pageMarkerChecks,
          pageMarkersMatchingExpectedLocation: pageMarkerChecks.filter((item) => item.pageMatches).length,
          pageMarkersTotal: pageMarkerChecks.length,
          tableCellChecks: tableCellMarkers,
          tableCellChecksPassed: tableCellMarkers.filter((item) => item.found).length,
          tableCellChecksTotal: tableCellMarkers.length,
          formulaMarkerChecks,
          formulaMarkersFound: formulaMarkerChecks.filter((item) => item.found).length,
          formulaMarkersTotal: formulaMarkerChecks.length,
          embeddedImageMarkerChecks,
          embeddedImageMarkersFound: embeddedImageMarkerChecks.filter((item) => item.found).length,
          embeddedImageMarkersTotal: embeddedImageMarkerChecks.length,
          requiredTextCount: markerChecks.length,
          requiredTextFound: markerChecks.filter((item) => item.found).length,
          requiredTextMissing: markerChecks.filter((item) => !item.found).map((item) => item.marker),
          markerChecks,
          pageMarkerLocations: pageLocations,
          slideMarkerLocations: slideLocations,
          locatorChunkCount: locatorChunks.length,
          ast: astStats,
          sanitizedMarkdown: stripped.sanitized,
          messages: parserMessages,
          markdownName,
        });
      } catch (error) {
        results.push({
          file: record.file,
          format: record.format,
          status: "error",
          durationMs: Math.round(performance.now() - started),
          error: error instanceof Error ? error.stack ?? error.message : String(error),
        });
      }
    }

    const summary = {
      engine: "OfficeParser",
      packageVersion: "8.9.0 (locked in Sonne package-lock at snapshot)",
      createdAt: new Date().toISOString(),
      corpusSchemaVersion: ground.schema_version,
      totalEligibleFiles: records.length,
      parsed: results.filter((result) => result.status === "parsed").length,
      directReads: results.filter((result) => result.status === "direct-text-read").length,
      failedOrMissing: results.filter((result) => ["error", "missing-source-file"].includes(String(result.status))).length,
      fullCoverage: results.filter((result) => result.coverageStatus === "full").length,
      partialCoverage: results.filter((result) => result.coverageStatus === "partial").length,
      requiredMarkers: results.reduce((sum, result) => sum + Number(result.requiredTextCount ?? 0), 0),
      requiredMarkersFound: results.reduce((sum, result) => sum + Number(result.requiredTextFound ?? 0), 0),
      totalBase64ImageCharacters: results.reduce((sum, result) => sum + Number(result.base64ImageCharacters ?? 0), 0),
      results,
    };
    await downloadReport(summary);
    status.textContent = JSON.stringify({
      engine: summary.engine,
      parsed: summary.parsed,
      directReads: summary.directReads,
      failedOrMissing: summary.failedOrMissing,
      requiredMarkers: `${summary.requiredMarkersFound}/${summary.requiredMarkers}`,
      totalBase64ImageCharacters: summary.totalBase64ImageCharacters,
      perFile: results.map((result) => ({
        file: result.file,
        status: result.status,
        coverage: result.coverageStatus,
        coverageFailures: result.coverageFailures,
        durationMs: result.durationMs,
        markers: `${result.requiredTextFound ?? 0}/${result.requiredTextCount ?? 0}`,
        base64Chars: result.base64ImageCharacters ?? 0,
      })),
      note: "Завантажений JSON містить sanitized markdown для аудиту. Base64 payload не включено.",
    }, null, 2);
  } finally {
    button.disabled = false;
  }
});
