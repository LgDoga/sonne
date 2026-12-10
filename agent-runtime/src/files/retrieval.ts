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
const Candidates = z.object({
  hits: z.array(Hit).max(40), vectorAvailable: z.boolean(),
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
      if (seen.has(hit.chunkId)) continue;
      seen.add(hit.chunkId);
      const rank = seen.size;
      const old = map.get(hit.chunkId) ?? { ...hit, rrf: 0 };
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
  signal: AbortSignal; tokenBudget: number; limit?: number;
}) {
  const { query, request, embed, signal, tokenBudget } = options;
  signal.throwIfAborted();
  const lexical = Candidates.parse(await request({ mode: "lexical", query }));
  signal.throwIfAborted();
  let vector: z.infer<typeof Candidates> | undefined;
  let vectorStatus = lexical.vectorAvailable ? "unavailable" : "not-indexed";
  if (lexical.vectorAvailable) {
    try {
      const embedding = await embed(query, signal);
      signal.throwIfAborted();
      vector = Candidates.parse(await request({ mode: "vector", vector: embedding }));
      vectorStatus = "used";
    } catch {
      signal.throwIfAborted();
      // Authorization is revalidated for each channel. Never use stale
      // lexical evidence if the native vector request rejected the scope.
      // Re-fetch lexical candidates after any failure before returning.
      const fresh = Candidates.parse(await request({ mode: "lexical", query }));
      lexical.hits = fresh.hits;
      lexical.omitted = fresh.omitted;
    }
  }
  signal.throwIfAborted();
  // Cosine distance <= 0.65 means similarity >= 0.35. This is a
  // conservative initial relevance gate, not a calibrated benchmark.
  const ranked = fuse(lexical.hits, (vector?.hits ?? []).filter(hit => hit.score >= 0 && hit.score <= 0.65));
  const selected: Ranked[] = [];
  let cost = 0, coveredCount = 0;
  const covered = new Set<string>();
  const limit = Math.max(1, Math.min(20, options.limit ?? 12));
  for (const hit of ranked) {
    if (covered.has(hit.chunkId)) { coveredCount++; continue; }
    // Repeated PDF windows share physical chunks. Keep their identities once.
    const candidate = { ...hit, passage: hit.passage.filter(row => row.chunkId !== hit.chunkId && !covered.has(row.chunkId)) };
    const size = Math.max(estimateTokens(evidenceText(candidate)), estimateTokens(JSON.stringify(candidate))) + 8;
    if (selected.length >= limit || cost + size > tokenBudget) continue;
    selected.push(candidate);
    covered.add(hit.chunkId);
    for (const row of candidate.passage) covered.add(row.chunkId);
    cost += size;
  }
  return {
    hits: selected, vectorStatus, candidateLimit: lexical.candidateLimit,
    omitted: ranked.length - selected.length - coveredCount + lexical.omitted + (vector?.omitted ?? 0),
    coveredByPassage: coveredCount,
    rankedCount: ranked.length, usedTokens: cost,
    lexicalQueryBounded: Array.from(query).length > 4096 || query.trim().split(/\s+/u).length > 32 ||
      query.trim().split(/\s+/u).some(term => Array.from(term).length > 128),
    exhaustive: false as const,
  };
}

export function queryEmbedder(host: HostBridge) {
  return async (query: string, signal: AbortSignal): Promise<number[]> => {
    // Existing gateway + query cache; no indexing request or separate queue.
    const value = await fileModel({ kind: "query", taskId: randomUUID(), text: query },
      host, AbortSignal.any([signal, AbortSignal.timeout(15_000)]));
    return z.array(z.array(z.number().finite()).length(768)).length(1).parse(value)[0]!;
  };
}
