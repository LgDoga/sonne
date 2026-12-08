import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { runVisionWorker } from "../src/workers/vision.js";
import type { HostBridgeClient, HostMethod } from "../src/host-bridge.js";

test("Vision worker reads an image in bounded chunks, verifies its hash and persists evidence", async () => {
  const bytes = Uint8Array.from({ length: 300_000 }, (_, index) => index % 251);
  const digest = createHash("sha256").update(bytes).digest("hex");
  const calls: Array<{ method: HostMethod; params: Record<string, unknown> }> = [];
  const offsets: number[] = [];
  const bridge = {
    async request<T>(method: HostMethod, params: Record<string, unknown>): Promise<T> {
      calls.push({ method, params });
      if (method === "ollama_scheduler_acquire") return "vision-lease" as T;
      if (
        method === "ollama_scheduler_renew" ||
        method === "ollama_scheduler_release" ||
        method === "ollama_scheduler_cancel"
      ) return true as T;
      if (method === "read_task_document_asset_chunk") {
        const offset = Number(params.offset);
        offsets.push(offset);
        const end = Math.min(offset + 256 * 1024, bytes.length);
        return {
          documentId: "doc-1", assetId: "asset-1", offset, totalBytes: bytes.length,
          nextOffset: end, hasMore: end < bytes.length, mimeType: "image/png",
          assetBlobSha256: digest, bytes: Array.from(bytes.subarray(offset, end)),
        } as T;
      }
      if (method === "save_document_evidence") return { evidenceId: "evidence-1" } as T;
      throw new Error("Unexpected host method: " + method);
    },
  } as HostBridgeClient;
  const previousFetch = globalThis.fetch;
  let postedBody: Record<string, unknown> | undefined;
  globalThis.fetch = async (_input, init) => {
    postedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return new Response(JSON.stringify({ message: { content: "Опис зображення." } }), {
      status: 200, headers: { "content-type": "application/json" },
    });
  };
  try {
    const progress: Array<Record<string, unknown>> = [];
    const result = await runVisionWorker({
      documents: [{
        documentId: "doc-1",
        imageAssetCount: 1,
        imageAssets: [{
          assetId: "asset-1", mimeType: "image/png", fileName: "diagram.png",
          ordinal: 0, metadata: null, assetBlobSha256: digest, sizeBytes: bytes.length,
        }],
      }],
      hostBridge: bridge,
      onProgress: async (value) => { progress.push(value); },
    });
    assert.equal(result.expected, 1);
    assert.equal(result.analyzed, 1);
    assert.deepEqual(offsets, [0, 256 * 1024]);
    assert.equal(calls.filter((call) => call.method === "save_document_evidence").length, 1);
    assert.equal(calls.filter((call) => call.method === "ollama_scheduler_acquire").length, 1);
    assert.equal(calls.filter((call) => call.method === "ollama_scheduler_release").length, 1);
    assert.equal((calls.find((call) => call.method === "save_document_evidence")?.params).unitKey, "asset-asset-1");
    assert.equal(progress.length, 1);
    assert.equal((postedBody?.model), process.env.SONNE_VISION_MODEL ?? "sonne-gemma:latest");
    const messages = postedBody?.messages as Array<{ images: string[] }>;
    assert.equal(Buffer.from(messages[0]!.images[0]!, "base64").length, bytes.length);
  } finally {
    globalThis.fetch = previousFetch;
  }
});

test("Vision worker rejects image data whose SHA-256 does not match the manifest", async () => {
  const bridge = {
    async request<T>(_method: HostMethod): Promise<T> {
      return {
        documentId: "doc-1", assetId: "asset-1", offset: 0, totalBytes: 1,
        nextOffset: 1, hasMore: false, mimeType: "image/png",
        assetBlobSha256: "0".repeat(64), bytes: [1],
      } as T;
    },
  } as HostBridgeClient;
  await assert.rejects(runVisionWorker({
    documents: [{
      documentId: "doc-1", imageAssetCount: 1,
      imageAssets: [{
        assetId: "asset-1", mimeType: "image/png", fileName: null,
        ordinal: 0, metadata: null, assetBlobSha256: "0".repeat(64), sizeBytes: 1,
      }],
    }],
    hostBridge: bridge,
  }), /SHA-256/);
});

test("Vision worker returns a clean skip when the canonical inventory contains no images", async () => {
  const result = await runVisionWorker({
    documents: [{ documentId: "doc-1", imageAssetCount: 0, imageAssets: [] }],
    hostBridge: {} as HostBridgeClient,
  });
  assert.deepEqual(result, { expected: 0, analyzed: 0, reused: 0, descriptions: [] });
});
