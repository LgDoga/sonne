export type IndexSection = { key: string; parentKey: string | null; sectionType: string; title: string | null; ordinal: number; metadata?: Record<string, unknown> };
export type IndexChunk = { sectionKey: string; content: string; tokenCount: number; startOffset: number | null; endOffset: number | null; chunkType: string; metadata?: Record<string, unknown> };

type NativeChunk = { text?: unknown; metadata?: unknown; startIndex?: unknown; endIndex?: unknown };
const MAX_SECTIONS = 900;

function safeMetadata(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const result: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (!/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/.test(key)) continue;
    if (typeof item === "string") result[key] = item.slice(0, 2000);
    else if (typeof item === "number" && Number.isFinite(item)) result[key] = item;
    else if (typeof item === "boolean") result[key] = item;
  }
  return result;
}

/** Preserve OfficeParser page/sheet/slide/heading provenance as section links. */
export function mapOfficeChunksToIndex(values: unknown[]): { sections: IndexSection[]; chunks: IndexChunk[] } {
  const sections: IndexSection[] = [{ key: "root", parentKey: null, sectionType: "root", title: "Документ", ordinal: 0 }];
  const lookup = new Map<string, string>();
  const ensure = (type: string, title: string, metadata: Record<string, unknown>): string => {
    const identity = JSON.stringify([type, title]);
    const previous = lookup.get(identity);
    if (previous) return previous;
    if (sections.length > MAX_SECTIONS) return "root";
    const key = `office-${sections.length}`;
    sections.push({ key, parentKey: "root", sectionType: type, title: title.slice(0, 300), ordinal: sections.length, metadata: { source: "officeparser", ...metadata } });
    lookup.set(identity, key);
    return key;
  };
  const chunks: IndexChunk[] = [];
  for (const raw of values) {
    if (!raw || typeof raw !== "object") continue;
    const chunk = raw as NativeChunk;
    const content = typeof chunk.text === "string" ? chunk.text.trim() : "";
    if (!content) continue;
    const metadata = safeMetadata(chunk.metadata);
    let sectionKey = "root";
    const page = metadata.pageNumber;
    if (typeof page === "number" && Number.isSafeInteger(page) && page > 0) sectionKey = ensure("page", `Сторінка ${page}`, { pageNumber: page });
    const sheet = metadata.sheetName;
    if (typeof sheet === "string" && sheet.trim()) sectionKey = ensure("sheet", sheet.trim(), { sheetName: sheet.trim().slice(0, 300) });
    const slide = metadata.slideNumber;
    if (typeof slide === "number" && Number.isSafeInteger(slide) && slide > 0) sectionKey = ensure("slide", `Слайд ${slide}`, { slideNumber: slide });
    const heading = metadata.closestHeading;
    if (typeof heading === "string" && heading.trim()) sectionKey = ensure("paragraph", heading.trim(), { nativeRole: "heading", closestHeading: heading.trim().slice(0, 300) });
    const start = typeof chunk.startIndex === "number" && Number.isSafeInteger(chunk.startIndex) && chunk.startIndex >= 0 ? chunk.startIndex : null;
    const end = typeof chunk.endIndex === "number" && Number.isSafeInteger(chunk.endIndex) && chunk.endIndex >= 0 ? chunk.endIndex : null;
    const invalid = start !== null && end !== null && end < start;
    chunks.push({ sectionKey, content, tokenCount: Math.max(1, Math.ceil(content.length / 3)), startOffset: invalid ? null : start, endOffset: invalid ? null : end, chunkType: metadata.isTableChunk === true ? "table" : "text", metadata: { source: "officeparser", ...metadata } });
  }
  return { sections, chunks };
}
