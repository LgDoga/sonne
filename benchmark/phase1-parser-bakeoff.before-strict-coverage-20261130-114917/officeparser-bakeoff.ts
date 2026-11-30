import { OfficeParser } from "officeparser";

type GroundTruth = {
  schema_version: number;
  files: Array<{
    file: string;
    format: string;
    required_text?: string[];
    page_markers?: string[];
    expected_images?: number;
    page_count?: number;
    table_cells?: string[][];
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

function inspectAst(root: unknown) {
  const typeCounts: Record<string, number> = {};
  const pageNumbers = new Set<number>();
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
    }
    for (const [key, child] of Object.entries(node)) {
      if (["parent", "_parent", "data", "buffer", "image", "bitmap", "raw", "bytes"].includes(key)) continue;
      visit(child, depth + 1);
    }
  };
  visit(root, 0);
  return { visitedNodes: visited, typeCounts, pageNumbers: [...pageNumbers].sort((a, b) => a - b) };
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
        let astStats = { visitedNodes: 0, typeCounts: {} as Record<string, number>, pageNumbers: [] as number[] };
        let pageLocations: Array<{ marker: string; pageNumbers: number[] }> = [];
        let parserMessages: unknown[] = [];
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
          astStats = inspectAst((ast as unknown as Record<string, unknown>).content);
          const markersForLocations = record.page_markers ?? record.required_text ?? [];
          pageLocations = findMarkerLocations((ast as unknown as Record<string, unknown>).content, markersForLocations);
          parserMessages = (markdownResult as unknown as { messages?: unknown[] }).messages ?? [];
        }
        const stripped = stripBase64Images(rawMarkdown);
        const normalized = normalize(stripped.sanitized);
        const markers = record.required_text ?? [];
        const markerChecks = markers.map((marker) => ({ marker, found: normalized.includes(normalize(marker)) }));
        const tableCellMarkers = (record.table_cells ?? []).flat().map((marker) => ({
          marker,
          found: normalized.includes(normalize(marker)),
        }));
        const formulaMarkerChecks = (record.formula_text ?? []).map((marker) => ({
          marker,
          found: normalized.includes(normalize(marker)),
        }));
        const embeddedImageMarkerChecks = (record.embedded_image_markers ?? []).map((marker) => ({
          marker,
          found: normalized.includes(normalize(marker)),
        }));
        const pageMarkerChecks = (record.page_markers ?? []).map((marker, index) => {
          const location = pageLocations.find((item) => item.marker === marker);
          const observedPages = location?.pageNumbers ?? [];
          return {
            expectedPage: index + 1,
            marker,
            found: observedPages.length > 0,
            observedPages,
            pageMatches: observedPages.includes(index + 1),
          };
        });
        const countByType = (pattern: RegExp) => Object.entries(astStats.typeCounts)
          .filter(([name]) => pattern.test(name))
          .reduce((sum, [, count]) => sum + count, 0);
        const imageNodeCount = countByType(/image|picture|figure/i);
        const tableNodeCount = countByType(/table/i);
        const tableCellNodeCount = countByType(/cell/i);
        const formulaNodeCount = countByType(/formula|math/i);
        const listNodeCount = countByType(/list|bullet|numbering/i);
        const markdownName = record.file.replace(/[^a-zA-Z0-9._-]/g, "_") + ".md";
        results.push({
          file: record.file,
          format: record.format,
          status: directRead ? "direct-text-read" : "parsed",
          durationMs: Math.round(performance.now() - started),
          outputCharacters: rawMarkdown.length,
          sanitizedCharacters: stripped.sanitized.length,
          base64ImageCharacters: stripped.base64Characters,
          base64ImageRatio: rawMarkdown.length ? Number((stripped.base64Characters / rawMarkdown.length).toFixed(5)) : 0,
          embeddedImageDataUriCount: stripped.dataUriCount,
          imageNodeCount,
          tableNodeCount,
          tableCellNodeCount,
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
