import { invoke } from "@tauri-apps/api/core";
import { EXTRACTOR_ID, EXTRACTOR_VERSION, processStoredAttachment, readStoredAttachment } from "../../fileReader";
import { generateDocumentSummary } from "../../documentSummaries";
import { type HistoricalAttachmentReference } from "../../attachmentResolver";
import { awaitWithAbort } from "../../sharedOperation";
import { type FileTurn, type EvidenceResult } from "./contextTypes";

export async function collectDocumentEvidence(turn: FileTurn, options: {
  fullDocumentSummaryRequest: boolean;
  imageOnlyAnalysisRequest: boolean;
  historicalAttachmentSources: HistoricalAttachmentReference[];
  searchVectors: () => Promise<number[][]>;
}): Promise<EvidenceResult[]> {
  const { chatId, prompt, backendConfig, generationController, savedUser, promotedAttachments, updateAssistant } = turn;
  const { fullDocumentSummaryRequest, imageOnlyAnalysisRequest, historicalAttachmentSources, searchVectors } = options;
  const attachmentResults: EvidenceResult[] = [];
  if (promotedAttachments.length > 0) {
    const processedDocuments = new Map<string, string>();
    const processingFailures: string[] = [];
    // start_turn has now assigned these references to savedUser.id. Wait
    // for each exact immutable version before embedding/searching the prompt.
    // processStoredAttachment is single-flight, so this awaits the same job
    // already started by FileAttachments rather than launching a duplicate.
    await Promise.all(promotedAttachments.map(async (file) => {
      try {
        if (generationController?.signal.aborted) {
          throw new DOMException("Операцію скасовано", "AbortError");
        }
        const processingSignal = generationController
          ? AbortSignal.any([generationController.signal, AbortSignal.timeout(180_000)])
          : AbortSignal.timeout(180_000);
        const processing = await awaitWithAbort(
          processStoredAttachment({
            id: file.id,
            chatId: file.chatId || chatId,
            attachmentVersionId: file.attachmentVersionId,
            versionNumber: file.versionNumber,
            fileName: file.fileName,
            mimeType: file.mimeType,
            originalSize: file.originalSize,
            signal: processingSignal,
          }),
          processingSignal,
        );
        if (processing.status === "completed" && processing.documentId) {
          processedDocuments.set(file.id, processing.documentId);
        } else {
          processingFailures.push(`${file.fileName}: extraction status ${processing.status}`);
        }
      } catch (error) {
        if (generationController?.signal.aborted) {
          throw new DOMException("Операцію скасовано", "AbortError");
        }
        const message = error instanceof Error ? error.message : String(error);
        processingFailures.push(`${file.fileName}: ${message}`);
        console.warn(`[Sonne] Індексація ${file.fileName} не завершилася:`, error);
      }
    }));

    if (processedDocuments.size !== promotedAttachments.length || processingFailures.length > 0) {
      throw new Error(
        "Аналіз не запущено: не всі прикріплені файли успішно оброблені.\n" +
        (processingFailures.length > 0
          ? processingFailures.join("\n")
          : `Успішно оброблено ${processedDocuments.size} із ${promotedAttachments.length} файлів.`),
      );
    }

    if (!imageOnlyAnalysisRequest && !fullDocumentSummaryRequest) {
      try {
        let queryEmbedding: number[] | null = null;
        if (new TextEncoder().encode(prompt).byteLength <= 512) {
          try {
            const queryVectors = await searchVectors();
            const candidate = queryVectors[0];
            if (candidate?.length === 768 && candidate.every(Number.isFinite)) {
              queryEmbedding = candidate;
            } else {
              console.warn("[Sonne] Некоректний embedding запиту; виконую FTS5-пошук.");
            }
          } catch (error) {
            console.warn("[Sonne] Embedding запиту недоступний; виконую FTS5-пошук:", error);
          }
        } else {
          console.info("[Sonne] Довгий запит: використовую обмежений FTS5-пошук без embedding.");
        }

        const searchResults = await invoke<Array<{
          chunkId: string;
          referenceId: string;
          attachmentVersionId: string;
          versionNumber: number;
          fileName: string;
          documentId: string;
          sectionId: string | null;
          sectionTitle: string | null;
          ordinal: number;
          chunkType: string;
          detectedFormat: string | null;
          content: string;
        }>>("search_attachment_documents", {
          chatId,
          messageId: savedUser.id,
          referenceId: null,
          attachmentVersionId: null,
          versionNumber: null,
          extractor: EXTRACTOR_ID,
          extractorVersion: EXTRACTOR_VERSION,
          query: prompt,
          queryEmbedding,
          limit: 12,
        });

        attachmentResults.push(
          ...searchResults.map((result) => ({
            referenceId: result.referenceId,
            versionNumber: result.versionNumber,
            name: result.fileName || "Документ",
            format: result.detectedFormat || "невідомий формат",
            content: [
              `[Джерело: ${result.fileName || "Документ"}; версія: ${result.versionNumber}]`,
              result.sectionTitle ? `Розділ: ${result.sectionTitle}` : "",
              `Фрагмент #${result.ordinal + 1} · тип: ${result.chunkType}`,
              result.content || "",
            ].filter(Boolean).join("\n"),
            kind: "retrieval" as const,
          })),
        );
      } catch (error) {
        console.warn(
          "[Sonne] Гібридний пошук недоступний, використовую резервне читання:",
          error,
        );
      }

      const searchedReferenceIds = new Set(
        attachmentResults.map((result) => result.referenceId),
      );
      const fallbackAttachments = promotedAttachments.filter(
        (file) => !searchedReferenceIds.has(file.id),
      );
      const totalFallbackBudget = 2 * 1024 * 1024;
      const fallbackBudget = fallbackAttachments.length > 0
        ? Math.max(1, Math.floor(totalFallbackBudget / fallbackAttachments.length))
        : 0;

      // A hit for one file must not suppress fallback for another. Handle
      // each missing file independently so one parser failure cannot abort
      // the rest of the message's attachment context.
      for (const file of fallbackAttachments) {
        const identity = {
          id: file.id,
          chatId: file.chatId || chatId,
          attachmentVersionId: file.attachmentVersionId,
          versionNumber: file.versionNumber,
          fileName: file.fileName,
          mimeType: file.mimeType,
          originalSize: file.originalSize,
        };

        try {
          const document = await invoke<{
            documentId: string;
            fileName: string;
            detectedFormat: string | null;
            language: string | null;
            metadata: unknown;
            content: string;
            truncated: boolean;
          }>("get_attachment_document_context", {
            chatId: file.chatId || chatId,
            messageId: savedUser.id,
            referenceId: file.id,
            attachmentVersionId: file.attachmentVersionId,
            versionNumber: file.versionNumber,
            extractor: EXTRACTOR_ID,
            extractorVersion: EXTRACTOR_VERSION,
            maxBytes: fallbackBudget,
          });

          if (document.content.trim()) {
            attachmentResults.push({
              referenceId: file.id,
              versionNumber: file.versionNumber,
              name: document.fileName || file.fileName,
              format: document.detectedFormat || file.mimeType || "невідомий формат",
              content: document.content,
              kind: "fallback",
            });
            continue;
          }
          throw new Error("Індекс повернув порожній текстовий вміст.");
        } catch (indexError) {
          try {
            // Last-resort local read: do not widen SQL scope or silently
            // substitute another same-named attachment from this chat.
            const direct = await readStoredAttachment(identity);
            const directContent = direct.content.slice(0, fallbackBudget);
            if (!directContent.trim()) {
              throw new Error("Локальний витяг не містить тексту.");
            }
            attachmentResults.push({
              referenceId: file.id,
              versionNumber: file.versionNumber,
              name: file.fileName,
              format: file.extension || file.mimeType || "невідомий формат",
              content: directContent,
              kind: "fallback",
            });
          } catch (directError) {
            const indexMessage = indexError instanceof Error
              ? indexError.message
              : String(indexError);
            const directMessage = directError instanceof Error
              ? directError.message
              : String(directError);
            attachmentResults.push({
              referenceId: file.id,
              versionNumber: file.versionNumber,
              name: file.fileName,
              format: file.extension || file.mimeType || "невідомий формат",
              content: `[Вміст саме цієї версії файлу не вдалося прочитати. Індекс: ${indexMessage}. Локальне читання: ${directMessage}.]`,
              kind: "fallback",
            });
          }
        }
      }

    }

    if (fullDocumentSummaryRequest && !imageOnlyAnalysisRequest) {
      if (!backendConfig) {
        throw new Error("Не вдалося визначити локальну модель для повного аналізу вкладень.");
      }

      const summaryFailures: string[] = [];
      for (const [summaryIndex, file] of promotedAttachments.entries()) {
        updateAssistant({
          visionProgress: `Повний аналіз: формую доказовий підсумок ${summaryIndex + 1}/${promotedAttachments.length} · ${file.fileName}…`,
        });
        const documentId = processedDocuments.get(file.id);
        if (!documentId) {
          summaryFailures.push(`${file.fileName}: документ не пройшов повну обробку або не має document ID`);
          continue;
        }

        try {
          const summary = await generateDocumentSummary(
            documentId,
            backendConfig.ollamaModel,
            backendConfig.options,
            generationController?.signal,
          );

          if (!summary.trim()) {
            summaryFailures.push(`${file.fileName}: Map-Reduce повернув порожнє резюме`);
            continue;
          }

          attachmentResults.push({
            referenceId: file.id,
            versionNumber: file.versionNumber,
            name: file.fileName,
            format: "Map-Reduce summary",
            content: summary,
            kind: "summary",
          });
          updateAssistant({
            visionProgress: `Повний аналіз: підсумок ${summaryIndex + 1}/${promotedAttachments.length} готовий · ${file.fileName}`,
          });
        } catch (error) {
          if (generationController?.signal.aborted) {
            throw new DOMException("Операцію скасовано", "AbortError");
          }
          const message = error instanceof Error ? error.message : String(error);
          summaryFailures.push(`${file.fileName}: ${message}`);
          console.warn(
            `[Sonne] Не вдалося створити повний підсумок для ${file.fileName}:`,
            error,
          );
        }
      }

      if (summaryFailures.length > 0) {
        throw new Error(
          "Повний аналіз не запущено: не вдалося побудувати повний підсумок для кожного вкладення.\n" +
          summaryFailures.join("\n"),
        );
      }
    }
  }

  // Explicit historical references are resolved separately from the current
  // message-wide search. Each read is authorized by the original message ID,
  // exact reference ID and immutable version; the SQL scope is never widened.
  if (historicalAttachmentSources.length > 0) {
    let historicalQueryEmbedding: number[] | null = null;
    if (
      !fullDocumentSummaryRequest &&
      !imageOnlyAnalysisRequest &&
      new TextEncoder().encode(prompt).byteLength <= 512
    ) {
      try {
        const vectors = await searchVectors();
        const vector = vectors[0];
        if (vector?.length === 768 && vector.every(Number.isFinite)) {
          historicalQueryEmbedding = vector;
        }
      } catch (error) {
        console.warn("[Sonne] Embedding історичного запиту недоступний; використовую FTS5:", error);
      }
    }

    for (const source of historicalAttachmentSources) {
      const file = source.attachment;
      if (generationController?.signal.aborted) {
        throw new DOMException("Операцію скасовано", "AbortError");
      }

      try {
        updateAssistant({
          visionProgress: `Підключаю попередній файл: ${file.fileName} · повідомлення ${source.messageOrdinal}…`,
        });

        const processing = await awaitWithAbort(
          processStoredAttachment({
            id: file.id,
            chatId: file.chatId,
            attachmentVersionId: file.attachmentVersionId,
            versionNumber: file.versionNumber,
            fileName: file.fileName,
            mimeType: file.mimeType,
            originalSize: file.originalSize,
            signal: generationController?.signal ?? undefined,
          }),
          generationController?.signal,
        );

        if (processing.status !== "completed" || !processing.documentId) {
          throw new Error("Повний текстовий індекс цього вкладення недоступний.");
        }

        if (fullDocumentSummaryRequest && backendConfig && !imageOnlyAnalysisRequest) {
          const summary = await generateDocumentSummary(
            processing.documentId,
            backendConfig.ollamaModel,
            backendConfig.options,
            generationController?.signal,
          );
          if (!summary.trim()) throw new Error("Map-Reduce не повернув повного резюме документа.");

          attachmentResults.push({
            referenceId: file.id,
            versionNumber: file.versionNumber,
            name: file.fileName,
            format: "повне Map-Reduce резюме",
            content: `[Джерело: ${file.fileName}; попереднє повідомлення №${source.messageOrdinal}; версія ${file.versionNumber}. Резюме сформовано проходом по всіх текстових чанках документа.]\n\n${summary}`,
            messageOrdinal: source.messageOrdinal,
            kind: "summary",
          });
          continue;
        }

        if (imageOnlyAnalysisRequest) continue;

        let historicalSearchResults: Array<{
          chunkId: string;
          referenceId: string;
          attachmentVersionId: string;
          versionNumber: number;
          fileName: string;
          documentId: string;
          sectionTitle: string | null;
          ordinal: number;
          chunkType: string;
          detectedFormat: string | null;
          content: string;
        }> = [];

        {
          historicalSearchResults = await invoke<Array<{
            chunkId: string;
            referenceId: string;
            attachmentVersionId: string;
            versionNumber: number;
            fileName: string;
            documentId: string;
            sectionTitle: string | null;
            ordinal: number;
            chunkType: string;
            detectedFormat: string | null;
            content: string;
          }>>("search_attachment_documents", {
            chatId: file.chatId,
            messageId: source.messageId,
            referenceId: file.id,
            attachmentVersionId: file.attachmentVersionId,
            versionNumber: file.versionNumber,
            extractor: EXTRACTOR_ID,
            extractorVersion: EXTRACTOR_VERSION,
            query: prompt,
            queryEmbedding: historicalQueryEmbedding,
            limit: 12,
          });
        }

        if (historicalSearchResults.length > 0) {
          attachmentResults.push(...historicalSearchResults.map((result) => ({
            referenceId: result.referenceId,
            versionNumber: result.versionNumber,
            name: result.fileName || file.fileName,
            format: result.detectedFormat || file.mimeType || "невідомий формат",
            content: [
              `[Джерело: ${result.fileName || file.fileName}; попереднє повідомлення №${source.messageOrdinal}; версія ${result.versionNumber}]`,
              result.sectionTitle ? `Розділ: ${result.sectionTitle}` : "",
              `Фрагмент #${result.ordinal + 1} · тип: ${result.chunkType}`,
              result.content || "",
            ].filter(Boolean).join("\n"),
            messageOrdinal: source.messageOrdinal,
            kind: "retrieval" as const,
          })));
          continue;
        }

        const document = await invoke<{
          fileName: string;
          detectedFormat: string | null;
          content: string;
          truncated: boolean;
        }>("get_attachment_document_context", {
          chatId: file.chatId,
          messageId: source.messageId,
          referenceId: file.id,
          attachmentVersionId: file.attachmentVersionId,
          versionNumber: file.versionNumber,
          extractor: EXTRACTOR_ID,
          extractorVersion: EXTRACTOR_VERSION,
          maxBytes: 2 * 1024 * 1024,
        });

        if (!document.content.trim()) {
          throw new Error("Індекс попереднього вкладення не містить доступного тексту.");
        }

        attachmentResults.push({
          referenceId: file.id,
          versionNumber: file.versionNumber,
          name: document.fileName || file.fileName,
          format: document.detectedFormat || file.mimeType || "невідомий формат",
          content: document.content + (document.truncated
            ? "\n\n[УВАГА: прямий витяг обмежено 2 MiB; це НЕ повний текст документа.]"
            : ""),
          messageOrdinal: source.messageOrdinal,
          kind: "fallback",
        });
      } catch (error) {
        if (generationController?.signal.aborted) {
          throw new DOMException("Операцію скасовано", "AbortError");
        }
        const detail = error instanceof Error ? error.message : String(error);
        console.warn(`[Sonne] Не вдалося отримати попередній файл ${file.fileName}:`, error);
        if (fullDocumentSummaryRequest) {
          throw new Error(
            `Повний аналіз перервано: історичне вкладення ${file.fileName} не пройшло повну обробку. ${detail}`,
          );
        }
        attachmentResults.push({
          referenceId: file.id,
          versionNumber: file.versionNumber,
          name: file.fileName,
          format: file.extension || file.mimeType || "невідомий формат",
          content: `[Не вдалося отримати вміст саме цього історичного вкладення з повідомлення №${source.messageOrdinal}. Причина: ${detail}. Не роби висновків про його вміст.]`,
          messageOrdinal: source.messageOrdinal,
          kind: "fallback",
        });
      }
    }
  }
  return attachmentResults;
}
