import assert from "node:assert/strict";
import test from "node:test";
import { mapOfficeChunksToIndex } from "../src/documentChunking.ts";
import { encodeExtractedDocumentBinaryPayload } from "../src/documentBinaryIpc.ts";
import { createAstAssetSectionResolver } from "../src/officeAssetMapping.ts";
import { AbortableQueue } from "../src/abortableQueue.ts";
import { getReusableSharedOperation, releaseSharedOperationProgress, subscribeToSharedOperation, type SharedOperationEntry } from "../src/sharedOperation.ts";

test("OfficeParser chunks retain page and heading provenance", () => {
  const result = mapOfficeChunksToIndex([{ text: "Revenue increased.", metadata: { pageNumber: 2, closestHeading: "Results" }, startIndex: 12, endIndex: 31 }]);
  assert.equal(result.chunks.length, 1);
  assert.deepEqual(result.sections.map(section => section.sectionType), ["root", "page", "paragraph"]);
  assert.equal(result.chunks[0].metadata?.pageNumber, 2);
  assert.equal(result.chunks[0].startOffset, 12);
});

test("OfficeParser chunks retain spreadsheet and slide provenance", () => {
  const result = mapOfficeChunksToIndex([
    { text: "A1: Revenue", metadata: { sheetName: "FY2026", isTableChunk: true } },
    { text: "Slide notes", metadata: { slideNumber: 4 } },
  ]);
  assert.deepEqual(result.sections.map(section => section.sectionType), ["root", "sheet", "slide"]);
  assert.equal(result.chunks[0].chunkType, "table");
  assert.equal(result.chunks[1].metadata?.slideNumber, 4);
});

test("binary IPC stores raw asset bytes outside JSON header", () => {
  const payload = encodeExtractedDocumentBinaryPayload({ chatId: "c1", assets: [{ fileName: "x.png", data: new Uint8Array([1, 2, 255]) }] });
  assert.equal(new TextDecoder().decode(payload.subarray(0, 4)), "SNDA");
  const length = new DataView(payload.buffer).getUint32(4, false);
  const header = JSON.parse(new TextDecoder().decode(payload.subarray(8, 8 + length)));
  assert.deepEqual(header.assetByteLengths, [3]);
  assert.equal("data" in header.input.assets[0], false);
  assert.deepEqual(Array.from(payload.subarray(8 + length)), [1, 2, 255]);
});

test("binary IPC enforces per-asset, aggregate, and asset-count limits", () => {
  assert.throws(
    () => encodeExtractedDocumentBinaryPayload({
      assets: [{ data: new Uint8Array(16 * 1024 * 1024 + 1) }],
    }),
    /invalid size/,
  );
  assert.throws(
    () => encodeExtractedDocumentBinaryPayload({
      assets: Array.from({ length: 5 }, () => ({
        data: new Uint8Array(16 * 1024 * 1024),
      })),
    }),
    /64 MiB/,
  );
  assert.throws(
    () => encodeExtractedDocumentBinaryPayload({
      assets: Array.from({ length: 1001 }, () => ({ data: new Uint8Array([1]) })),
    }),
    /1,000/,
  );
});

test("same heading on different pages gets distinct parent-scoped sections", () => {
  const result = mapOfficeChunksToIndex([
    { text: "Page one", metadata: { pageNumber: 1, closestHeading: "Summary" } },
    { text: "Page two", metadata: { pageNumber: 2, closestHeading: "Summary" } },
  ]);
  const headings = result.sections.filter(section => section.sectionType === "paragraph");
  assert.equal(headings.length, 2);
  assert.notEqual(headings[0].parentKey, headings[1].parentKey);
});


test("repeated Office attachment names resolve to distinct section occurrences", () => {
  const resolveSection = createAstAssetSectionResolver({
    content: [
      { metadata: { attachmentName: "duplicate.png" }, children: [] },
      { metadata: { attachmentName: "duplicate.png" }, children: [] },
    ],
  });
  assert.equal(resolveSection("duplicate.png"), "ast-0");
  assert.equal(resolveSection("duplicate.png"), "ast-1");
  assert.equal(resolveSection("duplicate.png"), null);
});


test("aborting a queued extraction removes it without blocking the FIFO queue", async () => {
  const queue = new AbortableQueue(1);
  let releaseFirst!: () => void;
  let secondStarted = false;
  const first = queue.run(() => new Promise<void>((resolve) => { releaseFirst = resolve; }));
  const controller = new AbortController();
  const second = queue.run(async () => { secondStarted = true; }, controller.signal);
  assert.equal(queue.activeCount, 1);
  assert.equal(queue.pendingCount, 1);

  controller.abort();
  await assert.rejects(second, /aborted/i);
  assert.equal(queue.pendingCount, 0);
  assert.equal(secondStarted, false);

  releaseFirst();
  await first;
  assert.equal(queue.activeCount, 0);
});


function sharedEntry<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  const entry: SharedOperationEntry<T> = {
    controller: new AbortController(),
    promise,
    subscribers: new Set(),
    progressSubscribers: new Map(),
    settled: false,
  };
  return { entry, resolve };
}

test("one shared attachment subscriber can abort while another continues", async () => {
  const { entry, resolve } = sharedEntry<string>();
  const firstController = new AbortController();
  const secondController = new AbortController();
  const first = subscribeToSharedOperation(entry, { signal: firstController.signal });
  const second = subscribeToSharedOperation(entry, { signal: secondController.signal });

  firstController.abort(new DOMException("First consumer left", "AbortError"));
  await assert.rejects(first, /First consumer left/);
  assert.equal(entry.controller.signal.aborted, false);
  assert.equal(entry.subscribers.size, 1);

  entry.settled = true;
  resolve("processed");
  assert.equal(await second, "processed");
  assert.equal(entry.controller.signal.aborted, false);
  assert.equal(entry.subscribers.size, 0);
});

test("shared extraction keeps progress subscribers through background embedding", async () => {
  const { entry, resolve } = sharedEntry<string>();
  const messages: string[] = [];
  const subscriber = { onProgress: (message: string) => messages.push(message) };
  const result = subscribeToSharedOperation(entry, subscriber);

  entry.settled = true;
  resolve("extracted");
  assert.equal(await result, "extracted");
  assert.equal(entry.subscribers.size, 0);
  assert.equal(entry.progressSubscribers.size, 1);

  for (const listener of entry.progressSubscribers.keys()) listener.onProgress?.("Embedding batch 1");
  assert.deepEqual(messages, ["Embedding batch 1"]);

  releaseSharedOperationProgress(entry);
  assert.equal(entry.progressSubscribers.size, 0);
  for (const listener of entry.progressSubscribers.keys()) listener.onProgress?.("late update");
  assert.deepEqual(messages, ["Embedding batch 1"]);
});

test("cancelling after extraction stops progress callbacks without cancelling completed work", async () => {
  const { entry, resolve } = sharedEntry<string>();
  const controller = new AbortController();
  const messages: string[] = [];
  const result = subscribeToSharedOperation(entry, {
    signal: controller.signal,
    onProgress: (message) => messages.push(message),
  });

  entry.settled = true;
  resolve("extracted");
  assert.equal(await result, "extracted");
  controller.abort();
  assert.equal(entry.controller.signal.aborted, false);
  assert.equal(entry.progressSubscribers.size, 0);
});

test("shared attachment work aborts when every subscriber leaves", async () => {
  const { entry } = sharedEntry<string>();
  const firstController = new AbortController();
  const secondController = new AbortController();
  const first = subscribeToSharedOperation(entry, { signal: firstController.signal });
  const second = subscribeToSharedOperation(entry, { signal: secondController.signal });

  firstController.abort();
  assert.equal(entry.controller.signal.aborted, false);
  secondController.abort();
  await assert.rejects(first, /Операцію скасовано|aborted/i);
  await assert.rejects(second, /Операцію скасовано|aborted/i);
  assert.equal(entry.controller.signal.aborted, true);
});

test("a late subscriber replaces an aborted shared attachment entry", async () => {
  const registry = new Map<string, SharedOperationEntry<string>>();
  const { entry: stale } = sharedEntry<string>();
  registry.set("same-file-version", stale);
  stale.controller.abort();

  assert.equal(getReusableSharedOperation(registry, "same-file-version"), undefined);
  assert.equal(registry.has("same-file-version"), false);

  const { entry: fresh } = sharedEntry<string>();
  registry.set("same-file-version", fresh);
  assert.equal(getReusableSharedOperation(registry, "same-file-version"), fresh);
  assert.notEqual(fresh, stale);
});
