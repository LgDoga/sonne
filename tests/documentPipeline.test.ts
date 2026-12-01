import assert from "node:assert/strict";
import test from "node:test";
import { mapOfficeChunksToIndex } from "../src/documentChunking.ts";
import { encodeExtractedDocumentBinaryPayload } from "../src/documentBinaryIpc.ts";
import { createAstAssetSectionResolver } from "../src/officeAssetMapping.ts";
import { AbortableQueue } from "../src/abortableQueue.ts";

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
  await assert.rejects(second, /Операцію скасовано/);
  assert.equal(queue.pendingCount, 0);
  assert.equal(secondStarted, false);

  releaseFirst();
  await first;
  assert.equal(queue.activeCount, 0);
});
