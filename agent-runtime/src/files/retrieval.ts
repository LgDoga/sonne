import { z } from "zod";
import type { HostBridge } from "../host-bridge.js";
import { estimateTokens } from "../shared/contextManager.js";
import { fileModel } from "./runtime.js";
import { randomUUID } from "node:crypto";

const Source = z.object({
  documentId: z.string(), referenceId: z.string(), attachmentVersionId: z.string(),
  versionNumber: z.number().int().positive(), name: z.string(), through: z.number().int(),
  archiveEntryId: z.string().nullable(), chatId: z.string(), messageId: z.string(),
});
const Hit = z.object({
  chunkId: z.string(), documentId: z.string(), ordinal: z.number().int().nonnegative(),
  kind: z.string(), content: z.string(), sectionId: z.string().nullable(),
  sectionTitle: z.string().nullable(), locator: z.unknown(), sectionLocator: z.unknown(),
  startOffset: z.number().int().nullable(), endOffset: z.number().int().nullable(),
  passage: z.array(z.object({ chunkId: z.string(), ordinal: z.number().int(), content: z.string(),
    sectionId: z.string().nullable(), locator: z.unknown(), startOffset: z.number().int().nullable(),
    endOffset: z.number().int().nullable() })).max(25).default([]),
  score: z.number().finite(), sources: z.array(Source).min(1),
});
const Stage = z.enum(["completed", "partial", "failed", "unfinished", "not-applicable", "unsupported", "unknown"]);
export const Coverage = z.object({ extraction: Stage, ocr: Stage, vision: Stage });
const Index = z.object({
  documentId: z.string(), through: z.number().int(), eligible: z.number().int().nonnegative(),
  valid: z.number().int().nonnegative().nullable(), state: z.enum(["complete", "partial", "not-indexed", "error"]),
  reason: z.string().nullable(), model: z.string(), config: z.string(), sources: z.array(Source).min(1), coverage: Coverage,
});
const Candidates = z.object({
  hits: z.array(Hit).max(128), indexes: z.array(Index),
  omitted: z.number().int().nonnegative(), candidateLimit: z.number().int().positive(),
});
type Hit = z.infer<typeof Hit>;
export type RetrievalRequest = (input: Record<string, unknown>) => Promise<unknown>;
type Ranked = Hit & { rrf: number; lexicalRank?: number; vectorRank?: number };

// Rank once per canonical chunk per channel; aliases remain attached. Never
// compare raw BM25 and cosine distance (their scales are incompatible).
export function fuse(lexical: Hit[], vector: Hit[]): Ranked[] {
  const map = new Map<string, Ranked>();
  for (const [channel, hits] of [["lexical", lexical], ["vector", vector]] as const) {
    const seen = new Set<string>();
    for (const hit of hits) {
      const old = map.get(hit.chunkId) ?? { ...hit, sources: [...hit.sources], rrf: 0 };
      if (old.documentId !== hit.documentId || old.ordinal !== hit.ordinal || old.content !== hit.content) {
        throw new Error("Inconsistent canonical evidence revision");
      }
      for (const source of hit.sources) {
        if (!old.sources.some(s => s.referenceId === source.referenceId && s.attachmentVersionId === source.attachmentVersionId &&
            s.archiveEntryId === source.archiveEntryId)) old.sources.push(source);
      }
      if (seen.has(hit.chunkId)) continue;
      seen.add(hit.chunkId);
      const rank = seen.size;
      old.rrf += 1 / (60 + rank);
      if (channel === "lexical") old.lexicalRank = rank;
      else old.vectorRank = rank;
      map.set(hit.chunkId, old);
    }
  }
  return [...map.values()].sort((a, b) => b.rrf - a.rrf ||
    a.documentId.localeCompare(b.documentId) || a.ordinal - b.ordinal || a.chunkId.localeCompare(b.chunkId));
}

export function evidenceText(hit: Ranked) {
  // Preserve the original body without normalization or slicing.
  return JSON.stringify({
    citation: "[chunk:" + hit.chunkId + "]", documentId: hit.documentId, ordinal: hit.ordinal,
    kind: hit.kind, sectionId: hit.sectionId, sectionTitle: hit.sectionTitle,
    locator: hit.locator, sectionLocator: hit.sectionLocator, startOffset: hit.startOffset,
    endOffset: hit.endOffset, sources: hit.sources, content: hit.content, passage: hit.passage,
  });
}

export async function retrieve(options: {
  query: string; request: RetrievalRequest; embed: (query: string, signal: AbortSignal) => Promise<number[]>;
  signal: AbortSignal; tokenBudget: number; limit?: number; multi?: boolean; batch?: boolean;
  authorize?: (source: z.infer<typeof Source>) => boolean;
}) {
  const { query, request, embed, signal, tokenBudget } = options;
  const started = performance.now();
  async function read(input: Record<string, unknown>) {
    signal.throwIfAborted();
    const result = Candidates.parse(await request(input));
    signal.throwIfAborted();
    for (const index of result.indexes) {
      for (const source of index.sources) {
        if (index.documentId !== source.documentId || index.through !== source.through ||
            (options.authorize && !options.authorize(source))) throw new Error("Unauthorized retrieval revision");
      }
    }
    for (const hit of result.hits) {
      if (!hit.sources.every(source => source.documentId === hit.documentId && hit.ordinal <= source.through &&
        hit.passage.every(p => p.ordinal <= source.through) && result.indexes.some(i =>
          i.sources.some(s => JSON.stringify(s) === JSON.stringify(source))))) throw new Error("Evidence outside source revision");
    }
    return result;
  }
  async function channel(input: Record<string, unknown>) {
    const result = await read(input);
    // Only supplement a missing physical document. BM25 and distances use the
    // same native index in both queries, so restore each channel's global order.
    const represented = new Set(result.hits.filter(h => input.mode !== "vector" || (h.score >= 0 && h.score <= 0.65)).map(h => h.documentId));
    let added = false;
    let supplementalExcluded = 0;
    if (options.multi && (result.hits.length >= result.candidateLimit || result.omitted > 0)) for (const doc of new Set(result.indexes.map(i => i.documentId))) {
      if (represented.has(doc)) continue;
      const local = await read({ ...input, documentId: doc });
      result.hits.push(...local.hits.slice(0, 1));
      supplementalExcluded += Math.max(0, local.hits.length-1);
      result.omitted += local.omitted;
      added ||= local.hits.length > 0;
    }
    if (added) result.hits.sort((a,b) => a.score - b.score || a.chunkId.localeCompare(b.chunkId));
    return { ...result, supplementalExcluded };
  }
  let lexical = await channel({ mode: "lexical", query });
  let vector: Awaited<ReturnType<typeof channel>> | undefined;
  let vectorStatus = lexical.indexes.some(i => (i.valid ?? 0) > 0) ? "unavailable" :
    lexical.indexes.some(i => i.state === "error") ? "index-error" : "not-indexed";
  let fallback: string | undefined = vectorStatus === "index-error" ? "index-read-or-job-error" : vectorStatus === "not-indexed" ? "missing-embeddings" : undefined;
  if (vectorStatus === "unavailable") {
    let phase = "embedding-gateway";
    try {
      const embedding = await embed(query, signal);
      signal.throwIfAborted();
      phase = "vector-read";
      vector = await channel({ mode: "vector", vector: embedding });
      vectorStatus = "used";
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof Error && error.name === "AbortError") throw error;
      fallback = phase;
      lexical = await channel({ mode: "lexical", query });
    }
  }
  const relevant = (vector?.hits ?? []).filter(hit => hit.score >= 0 && hit.score <= 0.65);
  const ranked = fuse(lexical.hits, relevant);
  const first = new Map<string, Ranked>();
  if (options.multi || options.batch) for (const hit of ranked) if (!first.has(hit.documentId)) first.set(hit.documentId, hit);
  const mandatory = new Set(first.values());
  const selected: Ranked[] = [];
  const batches: Ranked[][] = [];
  let batch: Ranked[] = [], cost = 0, usedTokens = 0, coveredCount = 0, budgetExcluded = 0, limitExcluded = 0;
  const covered = new Set<string>();
  const limit = Math.max(1, Math.min(20, options.limit ?? 12));
  for (const hit of [...mandatory, ...ranked.filter(h => !mandatory.has(h))]) {
    if (covered.has(hit.chunkId)) { coveredCount++; continue; }
    const candidate = { ...hit, passage: hit.passage.filter(row => row.chunkId !== hit.chunkId && !covered.has(row.chunkId)) };
    const size = Math.max(estimateTokens(evidenceText(candidate)), estimateTokens(JSON.stringify(candidate))) + 8;
    if (options.batch && mandatory.has(hit) && batch.length && (cost + size > tokenBudget || batch.length >= limit)) {
      batches.push(batch); batch = []; cost = 0;
    }
    if (batch.length >= limit) { limitExcluded++; continue; }
    // Report can split a single mandatory source row on character boundaries.
    if (cost + size > tokenBudget && !(options.batch && mandatory.has(hit))) { budgetExcluded++; continue; }
    selected.push(candidate); batch.push(candidate);
    covered.add(hit.chunkId);
    for (const row of candidate.passage) covered.add(row.chunkId);
    cost += size; usedTokens += size;
  }
  if (batch.length) batches.push(batch);
  const coverage = lexical.indexes.map(i => {
    const count = selected.filter(h => h.documentId === i.documentId && h.ordinal <= i.through).length;
    return { ...i, selected: count, outcome: count ? "evidence" : ranked.some(h => h.documentId === i.documentId)
      ? "budget-excluded" : i.state === "complete" && vectorStatus === "used" && !lexical.omitted && !vector?.omitted ? "no-match" : "search-incomplete" };
  });
  const diagnostics = { strategy: options.multi ? "multi-document" : "targeted", authorizedSources: coverage.reduce((n,i) => n+i.sources.length,0),
    lexicalCandidates: lexical.hits.length, vectorCandidates: vector?.hits.length ?? 0, distanceExcluded: (vector?.hits.length ?? 0)-relevant.length,
    supplementalExcluded: lexical.supplementalExcluded + (vector?.supplementalExcluded ?? 0),
    budgetExcluded, limitExcluded, frameExcluded: lexical.omitted+(vector?.omitted ?? 0), coveredByPassage: coveredCount,
    tokenBudget, usedTokens, batches: batches.length, retrievalMs: performance.now()-started, fallback,
    sources: coverage.map(({documentId, state, eligible, valid, reason, selected, outcome, coverage}) =>
      ({ documentId, state, eligible, valid, reason, selected, outcome, coverage })) };
  return {
    hits: selected, batches, coverage, diagnostics, vectorStatus, candidateLimit: lexical.candidateLimit,
    omitted: ranked.length - selected.length - coveredCount + lexical.omitted + (vector?.omitted ?? 0),
    coveredByPassage: coveredCount, rankedCount: ranked.length, usedTokens,
    lexicalQueryBounded: Array.from(query).length > 4096 || query.trim().split(/\s+/u).length > 32 ||
      query.trim().split(/\s+/u).some(term => Array.from(term).length > 128),
    exhaustive: false as const,
  };
}

export function queryEmbedder(host: HostBridge, taskId: string = randomUUID()) {
  return async (query: string, signal: AbortSignal): Promise<number[]> => {
    // Existing gateway + query cache; no indexing request or separate queue.
    const value = await fileModel({ kind: "query", taskId, text: query },
      host, AbortSignal.any([signal, AbortSignal.timeout(15_000)]));
    return z.array(z.array(z.number().finite()).length(768)).length(1).parse(value)[0]!;
  };
}
