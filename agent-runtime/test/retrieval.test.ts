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
const batch = (hits: ReturnType<typeof hit>[], vectorAvailable = true) =>
  ({ hits, vectorAvailable, omitted: 0, candidateLimit: 40 });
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
    request: async () => ({ hits: [first, hit("b")], vectorAvailable: false, omitted: 0, candidateLimit: 40 }),
    embed: async () => { throw new Error("not expected"); } });
  assert.equal(result.hits.length, 1);
  assert.equal(result.hits[0]?.passage[0]?.chunkId, "b");
  assert.equal(result.coveredByPassage, 1);
  assert.equal(result.omitted, 0);
});
