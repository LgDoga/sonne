import { invoke } from "@tauri-apps/api/core";
import { EXTRACTOR_ID, EXTRACTOR_VERSION, retryStoredAttachmentEmbeddings } from "../../fileReader";
import { createVisionDescription, VISION_PROMPT_VERSION, VISION_CONFIG, OLLAMA_HOST } from "../../ollamaClient";
import { type FileTurn, type AttachmentSource } from "./contextTypes";

export async function collectLegacyVision(turn: FileTurn, contextAttachmentSources: AttachmentSource[]) {
  const { chatId, generationController, updateAssistant } = turn;
  let visionContextText = "";
  type VisionAsset = {
    assetId: string;
    assetType: string;
    mimeType: string | null;
    fileName: string | null;
    ordinal: number;
    metadataJson: string | null;
    documentId: string;
    sectionTitle: string | null;
    attachmentName: string;
    chatId: string;
    messageId: string;
    referenceId: string;
    attachmentVersionId: string;
    versionNumber: number;
  };

  const formatVisionEvidence = (
    asset: VisionAsset,
    description: string,
    metadata: Record<string, unknown>,
  ) => {
    const lines = [
      `[Файл: ${asset.attachmentName}; зображення: ${asset.fileName || `зображення ${asset.ordinal + 1}`}; ` +
      `розділ: ${asset.sectionTitle || "не визначений"}]`,
      `Vision-опис: ${description}`,
    ];
    const altText = typeof metadata.altText === "string" ? metadata.altText.trim() : "";
    const ocrText = typeof metadata.ocrText === "string" ? metadata.ocrText.trim() : "";
    if (altText) lines.push(`Alt text з документа: ${altText}`);
    if (ocrText) {
      const boundedOcr = ocrText.slice(0, 8000);
      lines.push(`OCR-текст, витягнутий під час індексації:\n${boundedOcr}`);
      if (ocrText.length > boundedOcr.length) {
        lines.push("OCR-текст скорочено для обмеження контексту.");
      }
    }
    return lines.join("\n");
  };

  const visionStartedAt = performance.now();
  updateAssistant({ visionProgress: "Vision (Gemma 3): шукаю вбудовані зображення…" });
  const visionAssets: VisionAsset[] = [];
  const enumerationErrors: string[] = [];
  const seenAssetIds = new Set<string>();
  const visionAttachmentByDocument = new Map<
    string,
    (typeof contextAttachmentSources)[number]["attachment"]
  >();

  for (const source of contextAttachmentSources) {
    const attachment = source.attachment;
    if (generationController.signal.aborted) {
      throw new DOMException("Generation cancelled", "AbortError");
    }
    try {
      const assets = await invoke<Array<{
        assetId: string;
        assetType: string;
        mimeType: string | null;
        fileName: string | null;
        ordinal: number;
        metadataJson: string | null;
        documentId: string;
        sectionTitle: string | null;
      }>>("list_attachment_document_assets", {
        chatId: attachment.chatId || chatId,
        messageId: source.messageId,
        referenceId: attachment.id,
        attachmentVersionId: attachment.attachmentVersionId,
        versionNumber: attachment.versionNumber,
        extractor: EXTRACTOR_ID,
        extractorVersion: EXTRACTOR_VERSION,
      });

      for (const asset of assets) {
        if (asset.assetType !== "image" || seenAssetIds.has(asset.assetId)) continue;
        seenAssetIds.add(asset.assetId);
        visionAttachmentByDocument.set(asset.documentId, attachment);
        visionAssets.push({
          ...asset,
          attachmentName: attachment.fileName,
          chatId: attachment.chatId || chatId,
          messageId: source.messageId,
          referenceId: attachment.id,
          attachmentVersionId: attachment.attachmentVersionId,
          versionNumber: attachment.versionNumber,
        });
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      enumerationErrors.push(`${attachment.fileName}: ${message}`);
      console.warn("[Sonne Vision] Не вдалося отримати список assets:", error);
    }
  }

  const total = visionAssets.length;
  const descriptions: string[] = [];
  const failures: string[] = [...enumerationErrors];
  const perAssetTimings: Array<{
    file: string;
    source: "cache" | "vision" | "failed";
    durationMs: number;
    readMs?: number;
    visionMs?: number;
    persistMs?: number;
    bytes?: number;
  }> = [];
  const pendingVisionEmbeddings = new Map<string, Set<string>>();
  const indexingErrors: string[] = [];
  let completed = 0;
  let cached = 0;
  let analyzed = 0;

  updateAssistant({
    visionProgress: total > 0
      ? `Vision (Gemma 3): підготовка ${total} зображень…`
      : "Vision (Gemma 3): у прикріплених документах не знайдено вбудованих зображень.",
  });

  for (const asset of visionAssets) {
      if (generationController.signal.aborted) {
        throw new DOMException("Generation cancelled", "AbortError");
      }

      const assetStartedAt = performance.now();
      const displayName = asset.fileName || `зображення ${asset.ordinal + 1}`;
      let metadata: Record<string, unknown> = {};
      try {
        metadata = asset.metadataJson
          ? JSON.parse(asset.metadataJson) as Record<string, unknown>
          : {};
      } catch {
        metadata = {};
      }

      const cachedDescription =
        metadata.visionPromptVersion === VISION_PROMPT_VERSION &&
        typeof metadata.visionDescription === "string"
          ? metadata.visionDescription.trim()
          : "";

      if (cachedDescription) {
        descriptions.push(formatVisionEvidence(asset, cachedDescription, metadata));
        cached += 1;
        completed += 1;
        perAssetTimings.push({
          file: displayName,
          source: "cache",
          durationMs: Math.round(performance.now() - assetStartedAt),
        });
        updateAssistant({
          visionProgress: `Vision (Gemma 3): ${completed}/${total} · кеш: ${cached} · новий аналіз: ${analyzed} · помилки: ${failures.length}`,
        });

        // Queue missing vectors for one batch after all Vision calls finish.
        const cachedChunkId = typeof metadata.visionChunkId === "string"
          ? metadata.visionChunkId
          : "";
        if (cachedChunkId) {
          const chunkIds = pendingVisionEmbeddings.get(asset.documentId) ?? new Set<string>();
          chunkIds.add(cachedChunkId);
          pendingVisionEmbeddings.set(asset.documentId, chunkIds);
        }
        continue;
      }

      updateAssistant({
        visionProgress: `Vision (Gemma 3): ${completed}/${total} · аналізую ${displayName} · кеш: ${cached} · помилки: ${failures.length}`,
      });

      try {
        const readStartedAt = performance.now();
        const bytes = await invoke<ArrayBuffer>("read_attachment_document_asset", {
          chatId: asset.chatId,
          messageId: asset.messageId,
          referenceId: asset.referenceId,
          attachmentVersionId: asset.attachmentVersionId,
          versionNumber: asset.versionNumber,
          extractor: EXTRACTOR_ID,
          extractorVersion: EXTRACTOR_VERSION,
          assetId: asset.assetId,
        });
        const readMs = Math.round(performance.now() - readStartedAt);

        if (!(bytes instanceof ArrayBuffer) || bytes.byteLength === 0) {
          throw new Error("Порожній файл зображення або некоректна binary-відповідь.");
        }
        if (bytes.byteLength > VISION_CONFIG.maxAssetBytes) {
          throw new Error("Зображення перевищує ліміт 16 MiB.");
        }

        const visionCallStartedAt = performance.now();
        const description = await createVisionDescription(
          OLLAMA_HOST,
          new Uint8Array(bytes),
          generationController.signal,
        );
        const visionMs = Math.round(performance.now() - visionCallStartedAt);
        if (generationController.signal.aborted) {
          throw new DOMException("Generation cancelled", "AbortError");
        }
        if (!description) throw new Error("Vision-модель повернула порожній опис.");

        // Persist immediately, before moving to the next image. This makes the
        // batch resumable and creates an FTS/vector-search chunk for the asset.
        const persistStartedAt = performance.now();
        const saved = await invoke<{ documentId: string; chunkId: string }>(
          "save_attachment_document_asset_vision_description",
          {
            chatId: asset.chatId,
            messageId: asset.messageId,
            referenceId: asset.referenceId,
            attachmentVersionId: asset.attachmentVersionId,
            versionNumber: asset.versionNumber,
            extractor: EXTRACTOR_ID,
            extractorVersion: EXTRACTOR_VERSION,
            assetId: asset.assetId,
            description,
            modelName: "sonne-gemma:latest",
            promptVersion: VISION_PROMPT_VERSION,
          },
        );
        const persistMs = Math.round(performance.now() - persistStartedAt);
        const chunkIds = pendingVisionEmbeddings.get(saved.documentId) ?? new Set<string>();
        chunkIds.add(saved.chunkId);
        pendingVisionEmbeddings.set(saved.documentId, chunkIds);

        descriptions.push(formatVisionEvidence(asset, description, metadata));
        analyzed += 1;
        completed += 1;
        perAssetTimings.push({
          file: displayName,
          source: "vision",
          durationMs: Math.round(performance.now() - assetStartedAt),
          readMs,
          visionMs,
          persistMs,
          bytes: bytes.byteLength,
        });
      } catch (error) {
        if (generationController.signal.aborted ||
            (error instanceof DOMException && error.name === "AbortError")) {
          throw new DOMException("Generation cancelled", "AbortError");
        }
        const message = error instanceof Error ? error.message : String(error);
        if (/timed out after 120 seconds/i.test(message)) {
          throw new Error(`${asset.attachmentName} / ${displayName}: ${message}`);
        }
        failures.push(`${asset.attachmentName} / ${displayName}: ${message}`);
        completed += 1;
        perAssetTimings.push({
          file: displayName,
          source: "failed",
          durationMs: Math.round(performance.now() - assetStartedAt),
        });
        console.warn(`[Sonne Vision] Помилка зображення ${displayName}:`, error);
      }

      updateAssistant({
        visionProgress: `Vision (Gemma 3): ${completed}/${total} · кеш: ${cached} · новий аналіз: ${analyzed} · помилки: ${failures.length}`,
      });
  }

  const visionDurationMs = Math.round(performance.now() - visionStartedAt);
  let embeddingBatchMs = 0;
  if (pendingVisionEmbeddings.size > 0) {
    const embeddingStartedAt = performance.now();
    const pendingCount = [...pendingVisionEmbeddings.values()]
      .reduce((totalCount, chunkIds) => totalCount + chunkIds.size, 0);
    updateAssistant({
      visionProgress: `Vision (Gemma 3): зображення проаналізовано; індексую ${pendingCount} описів через спільний worker…`,
    });

    for (const documentId of pendingVisionEmbeddings.keys()) {
      if (generationController.signal.aborted) {
        throw new DOMException("Generation cancelled", "AbortError");
      }
      const attachment = visionAttachmentByDocument.get(documentId);
      if (!attachment) {
        indexingErrors.push(`${documentId}: не знайдено точне вкладення для повторної індексації`);
        continue;
      }
      try {
        await retryStoredAttachmentEmbeddings(attachment);
      } catch (error) {
        if (generationController.signal.aborted) {
          throw new DOMException("Generation cancelled", "AbortError");
        }
        const message = error instanceof Error ? error.message : String(error);
        indexingErrors.push(`${attachment.fileName}: ${message}`);
        console.warn(
          `[Sonne Vision] Описи ${attachment.fileName} збережено, але embedding-індекс неповний:`,
          error,
        );
      }
    }
    embeddingBatchMs = Math.round(performance.now() - embeddingStartedAt);
  }

  console.info("[Sonne Vision] Batch performance", {
    totalImages: total,
    cachedImages: cached,
    newlyAnalyzedImages: analyzed,
    failedImages: failures.length,
    durationMs: visionDurationMs,
    embeddingBatchMs,
    assets: perAssetTimings,
    errors: failures,
    indexingErrors,
  });

  if (total === 0) {
    visionContextText +=
      "\n\nУВАГА: локальна система не повернула жодного вбудованого image asset. " +
      "Не стверджуй, що зображення були переглянуті або проаналізовані. Повідом, що доступних зображень для Vision-аналізу не знайдено.";
  }

  if (descriptions.length > 0) {
    visionContextText +=
      `\n\nРЕЗУЛЬТАТИ ЛОКАЛЬНОГО VISION-АНАЛІЗУ (${descriptions.length}/${total} зображень):\n` +
      `${descriptions.join("\n\n")}\n\n` +
      "Правила використання візуальних доказів: Vision-опис, Alt text і OCR наведені окремо; " +
      "OCR може містити помилки розпізнавання, тому не вважай його безпомилковим. " +
      "Описи Vision — джерело фактичних даних про видимий вміст. " +
      "Не вигадуй числові значення, підписи, одиниці, легенди або деталі, яких немає в описі. " +
      "Не називай приблизні значення точними. Не приписуй зображенню причин, наслідків чи бізнес-висновків без доказів. " +
      "Зв'язок із розділом документа вказуй лише за переданою назвою розділу; якщо її немає — напиши, що зв'язок не визначений. " +
      "Не вигадуй хід обробки або прогрес. Якщо кількість успішних описів менша за кількість знайдених зображень, прямо вкажи, що аналіз частковий.";
  }

  if (failures.length > 0) {
    visionContextText += `\n\nНе вдалося проаналізувати (${failures.length}):\n${failures.join("\n")}`;
  }
  if (indexingErrors.length > 0) {
    visionContextText += `\n\nVision-описи збережено, але не всі потрапили до пошукового індексу: ${indexingErrors.join("; ")}`;
  }

  updateAssistant({
    visionProgress: `Vision (Gemma 3): завершено ${completed}/${total} · кеш: ${cached} · новий аналіз: ${analyzed} · помилки: ${failures.length}. Формую відповідь…`,
  });
  return visionContextText;
}
