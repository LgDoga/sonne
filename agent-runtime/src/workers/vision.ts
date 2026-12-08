import { createHash } from "node:crypto";
import { createSchedulerFetch } from "../local-gateway.js";
import type { HostBridgeClient } from "../host-bridge.js";

type ImageAsset = {
  assetId: string;
  mimeType: string | null;
  fileName: string | null;
  ordinal: number;
  metadata: Record<string, unknown> | null;
  assetBlobSha256: string;
  sizeBytes: number;
};

type VisionDocument = {
  documentId: string;
  imageAssetCount: number;
  imageAssets: ImageAsset[];
};

type VisionWorkerOptions = {
  documents: VisionDocument[];
  hostBridge: HostBridgeClient;
  signal?: AbortSignal | undefined;
  onProgress?: ((progress: Record<string, unknown>) => Promise<void>) | undefined;
};

const OLLAMA_CHAT_URL = "http://127.0.0.1:11434/api/chat";
const DEFAULT_VISION_MODEL = "sonne-gemma:latest";
const MAX_IMAGE_BYTES = 16 * 1024 * 1024;
const READ_CHUNK_BYTES = 256 * 1024;
const PROMPT_VERSION = 1;

function visionModelName(): string {
  const name = (process.env.SONNE_VISION_MODEL ?? DEFAULT_VISION_MODEL).trim();
  if (!name || name.length > 200 || /[\r\n\0]/.test(name) || /(?:[:\-])cloud$/i.test(name)) {
    throw new Error("SONNE_VISION_MODEL is invalid or cloud-backed.");
  }
  return name;
}

function abortIfNeeded(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw signal.reason instanceof Error ? signal.reason : new Error("Vision analysis cancelled.");
  }
}

async function readImage(
  host: HostBridgeClient,
  documentId: string,
  asset: ImageAsset,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  if (!Number.isSafeInteger(asset.sizeBytes) || asset.sizeBytes <= 0 || asset.sizeBytes > MAX_IMAGE_BYTES) {
    throw new Error("Image " + asset.assetId + " exceeds the configured 16 MiB Vision asset budget.");
  }
  const bytes = new Uint8Array(asset.sizeBytes);
  let offset = 0;
  while (offset < asset.sizeBytes) {
    abortIfNeeded(signal);
    const part = await host.request<{
      documentId: string; assetId: string; offset: number; totalBytes: number;
      nextOffset: number; hasMore: boolean; mimeType: string | null;
      assetBlobSha256: string; bytes: number[];
    }>("read_task_document_asset_chunk", { documentId, assetId: asset.assetId, offset });
    if (part.documentId !== documentId || part.assetId !== asset.assetId ||
        part.offset !== offset || part.totalBytes !== asset.sizeBytes ||
        part.assetBlobSha256 !== asset.assetBlobSha256 ||
        !Array.isArray(part.bytes) || part.bytes.length === 0 ||
        part.bytes.length > READ_CHUNK_BYTES ||
        part.nextOffset !== offset + part.bytes.length ||
        part.hasMore !== (part.nextOffset < asset.sizeBytes)) {
      throw new Error("Image asset chunk metadata failed integrity validation.");
    }
    bytes.set(part.bytes, offset);
    offset = part.nextOffset;
  }
  const digest = createHash("sha256").update(bytes).digest("hex");
  if (digest !== asset.assetBlobSha256) {
    throw new Error("Image asset SHA-256 does not match its registered blob.");
  }
  return bytes;
}

async function describeImage(
  model: string,
  bytes: Uint8Array,
  hostBridge: HostBridgeClient,
  signal?: AbortSignal,
): Promise<string> {
  abortIfNeeded(signal);
  const controller = new AbortController();
  const relay = () => controller.abort(signal?.reason);
  signal?.addEventListener("abort", relay, { once: true });
  const timeout = setTimeout(() => controller.abort(new Error("Vision request timed out after 120 seconds.")), 120_000);
  try {
    const response = await createSchedulerFetch(hostBridge)(OLLAMA_CHAT_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      signal: controller.signal,
      body: JSON.stringify({
        model,
        stream: false,
        messages: [{
          role: "user",
          content: [
            "Опиши лише те, що достовірно видно на зображенні. Не вигадуй даних,",
            "не роби припущень про причини, наслідки чи призначення зображення.",
            "Збережи всі чітко читабельні написи, числа, одиниці та зв'язки.",
            "Для нерозбірливого вкажи, що текст невідомий. Відповідай українською",
            "стисло у форматі: Тип зображення; Видимий текст; Структура й дані; Невизначеність.",
          ].join(" "),
          images: [Buffer.from(bytes).toString("base64")],
        }],
        options: { temperature: 0, num_predict: 384 },
        keep_alive: "5m",
      }),
    });
    if (!response.ok) {
      const detail = (await response.text()).slice(0, 1000);
      throw new Error("Local Ollama Vision request failed: HTTP " + response.status + " " + detail);
    }
    const payload = await response.json() as { message?: { content?: unknown }; error?: string };
    if (payload.error) throw new Error("Local Ollama Vision error: " + payload.error);
    const description = typeof payload.message?.content === "string" ? payload.message.content.trim() : "";
    if (!description) throw new Error("Local Vision model returned an empty image description.");
    return description;
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener("abort", relay);
  }
}

export async function runVisionWorker(options: VisionWorkerOptions) {
  const assets = options.documents.flatMap((document) =>
    document.imageAssets.map((asset) => ({ documentId: document.documentId, asset })),
  );
  const expected = options.documents.reduce((sum, document) => sum + document.imageAssetCount, 0);
  if (assets.length !== expected) {
    throw new Error("Canonical image asset inventory is inconsistent with document image counts.");
  }
  if (expected === 0) return { expected: 0, analyzed: 0, reused: 0, descriptions: [] };

  const model = visionModelName();
  const descriptions: Array<{ documentId: string; assetId: string; description: string }> = [];
  let analyzed = 0;
  let reused = 0;

  for (const { documentId, asset } of assets) {
    abortIfNeeded(options.signal);
    const metadata = asset.metadata ?? {};
    const previous = typeof metadata.visionDescription === "string" ? metadata.visionDescription.trim() : "";
    if (previous && metadata.visionModel === model && metadata.visionPromptVersion === PROMPT_VERSION) {
      reused++;
      descriptions.push({ documentId, assetId: asset.assetId, description: previous });
      continue;
    }

    const bytes = await readImage(options.hostBridge, documentId, asset, options.signal);
    const description = await describeImage(model, bytes, options.hostBridge, options.signal);
    const saved = await options.hostBridge.request<{ evidenceId: string }>("save_document_evidence", {
      documentId,
      unitKey: "asset-" + asset.assetId,
      evidenceKind: "vision_description",
      contentText: description,
      structuredContent: {
        assetId: asset.assetId,
        assetBlobSha256: asset.assetBlobSha256,
        mimeType: asset.mimeType,
        fileName: asset.fileName,
        ordinal: asset.ordinal,
        model,
        promptVersion: PROMPT_VERSION,
      },
      assetBlobSha256: asset.assetBlobSha256,
    });
    if (!saved.evidenceId) throw new Error("Vision evidence was not persisted.");
    descriptions.push({ documentId, assetId: asset.assetId, description });
    analyzed++;
    await options.onProgress?.({
      worker: "vision",
      processed: analyzed + reused,
      expected,
      currentDocumentId: documentId,
      currentAssetId: asset.assetId,
    });
  }
  return { expected, analyzed, reused, descriptions, model, promptVersion: PROMPT_VERSION };
}