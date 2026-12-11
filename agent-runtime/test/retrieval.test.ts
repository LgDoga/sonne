import assert from "node:assert/strict";
import { test } from "node:test";
import { fuse, retrieve, evidenceText } from "../src/files/retrieval.js";

const source = { documentId: "a", referenceId: "r", attachmentVersionId: "v", versionNumber: 1,
  name: "a.pdf", chatId: "chat", messageId: "message", through: 20, archiveEntryId: null };
const hit = (id: string, doc = "a", score = 0.1, content = "evidence") => ({
  chunkId: id, documentId: doc, ordinal: 1, kind: "text", content,
  sectionId: "section", sectionTitle: "page", locator: { page: 2 }, sectionLocator: null,
  startOffset: 0, endOffset: 8, sources: [{ ...source, documentId: doc }], passage: [], score,
});
const index = (doc: string, valid: number, eligible = 1) => ({
  documentId: doc, through: 20, valid, eligible, reason: null,
  state: valid === eligible ? "complete" : valid ? "partial" : "not-indexed",
  sources: [{ ...source, documentId: doc }], config: "nomic-768-v1", model: "nomic-embed-text:latest",
  coverage: { extraction: "completed", ocr: "partial", vision: "unfinished" },
});
const batch = (hits: ReturnType<typeof hit>[], available = true) => ({
  hits, indexes: [...new Set(hits.map(h => h.documentId))].map(d => index(d, Number(available))),
  omitted: 0, candidateLimit: 40,
});
const signal = new AbortController().signal;

test("RRF ranks shared hits globally and does not count duplicates twice", () => {
  const a = hit("a"), b = hit("b", "b"), c = hit("c", "c");
  const ranked = fuse([a, a, b], [c, b]);
  assert.equal(ranked[0]?.chunkId, "b");
  assert.equal(ranked.find(row => row.chunkId === "a")?.rrf, 1 / 61);
  assert.equal(ranked[0]?.sources[0]?.documentId, "b");
});

test("missing vectors never triggers inference and lexical evidence remains", async () => {
  let embeds = 0;
  const result = await retrieve({ query: "value", signal, tokenBudget: 2000,
    request: async () => batch([hit("a")], false),
    embed: async () => { embeds++; return []; } });
  assert.equal(embeds, 0);
  assert.equal(result.vectorStatus, "not-indexed");
  assert.equal(result.hits.length, 1);
  assert.match(evidenceText(result.hits[0]!), /"page":2/);
});

test("gateway failure falls back to fresh lexical scope; cancellation propagates", async () => {
  let reads = 0;
  const result = await retrieve({ query: "value", signal, tokenBudget: 2000,
    request: async () => { reads++; return batch([hit("a")]); },
    embed: async () => { throw new Error("offline"); } });
  assert.equal(reads, 2);
  assert.equal(result.vectorStatus, "unavailable");
  assert.equal(result.hits.length, 1);
  const controller = new AbortController();
  await assert.rejects(retrieve({ query: "value", signal: controller.signal, tokenBudget: 2000,
    request: async () => batch([hit("a")]),
    embed: async () => { controller.abort(new Error("stop")); throw new Error("offline"); } }), /stop/);
});

test("distance gate, budget and result cap do not truncate original evidence", async () => {
  const result = await retrieve({ query: "value", signal, tokenBudget: 850, limit: 1,
    request: async input => input.mode === "lexical"
      ? batch([hit("oversized", "a", 0, "x".repeat(10000)), hit("small")])
      : batch([hit("irrelevant", "b", 0.9), hit("small")]),
    embed: async () => Array(768).fill(1) });
  assert.equal(result.hits.length, 1);
  assert.equal(result.hits[0]?.chunkId, "small");
  assert.equal(result.hits[0]?.content, "evidence");
  assert.equal(result.omitted, 1);
  assert.equal(result.exhaustive, false);
});

test("overlapping page windows keep each original fragment once", async () => {
  const first = { ...hit("a"), passage: [{
    chunkId: "b", ordinal: 2, content: "neighbor", sectionId: "section",
    locator: { page: 2 }, startOffset: 8, endOffset: 16,
  }] };
  const result = await retrieve({ query: "value", signal, tokenBudget: 3000,
    request: async () => ({ ...batch([hit("a")], false), hits: [first, hit("b")] }),
    embed: async () => { throw new Error("not expected"); } });
  assert.equal(result.hits.length, 1);
  assert.equal(result.hits[0]?.passage[0]?.chunkId, "b");
  assert.equal(result.coveredByPassage, 1);
  assert.equal(result.omitted, 0);
});

test("adaptive scoped candidates survive domination and bounded report batches", async () => {
  const popular = Array.from({length:40}, (_,i) => hit("a-"+i));
  const indexes = ["a","b","c","unrelated"].map(d => index(d, 0));
  const result = await retrieve({ query: "price", signal, tokenBudget: 500, limit: 1, multi: true, batch: true,
    request: async input => ({ ...batch([], false), indexes, hits: input.documentId === undefined ? popular :
      input.documentId === "unrelated" ? [] : [hit(String(input.documentId), String(input.documentId))] }),
    embed: async () => { throw new Error("no valid vectors"); } });
  assert.deepEqual(result.batches.map(rows => rows.map(h => h.documentId)), [["a"],["b"],["c"]]);
  assert.equal(result.coverage.find(i => i.documentId === "unrelated")?.selected, 0);
  assert.equal(result.diagnostics.limitExcluded, 39);
});

test("partial index searches both channels and retains extraction coverage", async () => {
  const result = await retrieve({ query:"price", signal, tokenBudget:2000,
    request: async input => ({ ...batch(input.mode === "lexical" ? [hit("unembedded")] : []), indexes:[index("a",1,2)] }),
    embed:async () => Array(768).fill(1) });
  assert.equal(result.vectorStatus,"used");
  assert.equal(result.hits[0]?.chunkId,"unembedded");
  assert.equal(result.coverage[0]?.coverage.ocr,"partial");
  assert.equal(result.coverage[0]?.coverage.vision,"unfinished");
});

test("candidate cannot change an immutable version and abort errors never retry lexical", async () => {
  await assert.rejects(retrieve({query:"price",signal,tokenBudget:2000,authorize:s=>s.versionNumber === 2,
    request: async () => batch([hit("old")]), embed:async()=>[]}),/Unauthorized/);
  let reads = 0;
  await assert.rejects(retrieve({query:"price",signal,tokenBudget:2000,
    request:async()=>{reads++; return batch([hit("a")]);},
    embed:async()=>{throw Object.assign(new Error("cancelled"),{name:"AbortError"});}}),/cancelled/);
  assert.equal(reads,1);
});

test("distinct aliases on repeated canonical hits survive without an extra vote", () => {
  const a = hit("same");
  const alias = {...a, sources:[{...source,referenceId:"historical-alias",attachmentVersionId:"version-2",versionNumber:2}]};
  const ranked = fuse([a, alias], [alias]);
  assert.equal(ranked.length,1);
  assert.equal(ranked[0]?.rrf,2/61);
  assert.deepEqual(ranked[0]?.sources.map(s=>s.referenceId),["r","historical-alias"]);
});


test("irrelevant complete index is reported as no match while missing embeddings remain incomplete", async () => {
  const indexes = [index("a",1),index("b",1),index("c",0)];
  const result = await retrieve({ query:"price",signal,tokenBudget:2000,multi:true,
    request:async input=>({...batch([]),indexes,hits:input.mode === "lexical" ? [hit("one")] : [hit("far","b",0.95)]}),
    embed:async()=>Array(768).fill(1) });
  assert.deepEqual(result.coverage.map(s=>s.outcome),["evidence","no-match","search-incomplete"]);
  assert.equal(result.diagnostics.distanceExcluded,1);
});
