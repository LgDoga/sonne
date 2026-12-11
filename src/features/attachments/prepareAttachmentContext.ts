import { backendFilesEnabled, fileStage, fileTextForChat } from "../../fileRuntime";
import { isFullAttachmentComparisonRequest, matchesAttachmentVersion, filenameMentioned, requestedAttachmentVersions, resolveConversationAttachmentReferences } from "../../attachmentResolver";
import { createEmbeddings, OLLAMA_HOST } from "../../ollamaClient";
import { documentCoverageRequest, documentCountRequest, isFullDocumentSummaryRequest, isFullAttachmentAnalysisRequest, isExplicitImageAnalysisRequest, isImageOnlyAnalysisRequest, requiresOrderedReport } from "../../contextManager";
import { type ImageRef } from "../../chatRuntime";
import { type FileTurn, type ContextSection } from "./contextTypes";
import { collectDocumentEvidence } from "./collectDocumentEvidence";
import { collectLegacyVision } from "./collectLegacyVision";
import { collectAgentEvidence } from "./collectAgentEvidence";
import { buildDocumentPrompt } from "./buildDocumentPrompt";

export async function prepareAttachmentContext(turn: FileTurn) {
  const { chatId, prompt, baseMessages, savedUser, savedAssistant, backendConfig,
    archiveFiles, generationController, updateAssistant } = turn;
  const versions = requestedAttachmentVersions(prompt);
  const names = [...turn.promotedAttachments.map(a => a.fileName), ...baseMessages.flatMap(m => (m.attachments ?? []).map(a => a.fileName))];
  const named = names.filter(name => filenameMentioned(prompt, name));
  const promotedAttachments = turn.promotedAttachments.filter(a =>
    matchesAttachmentVersion(prompt, a.fileName, a.versionNumber, names) &&
    (!named.length || named.includes(a.fileName) || isFullAttachmentComparisonRequest(prompt)));
  const reportSources: ImageRef[] = [];
  const historicalAttachmentResolution = resolveConversationAttachmentReferences({
    prompt, chatId, history: baseMessages, currentNames: promotedAttachments.map(a => a.fileName),
  });
  if (versions.length && (turn.promotedAttachments.length || historicalAttachmentResolution.references.length || archiveFiles.length)) {
    const resolved = [...promotedAttachments, ...historicalAttachmentResolution.references.map(s => s.attachment), ...archiveFiles];
    if (archiveFiles.some(f => !versions.includes(f.versionNumber)) || versions.some(v => !resolved.some(s => s.versionNumber === v))) {
      throw new Error("Не знайдено всіх запитаних версій вкладень.");
    }
  }
  if (!promotedAttachments.length && !archiveFiles.length && historicalAttachmentResolution.status === "none") return { fileScoped: false, reportSources, images: [], targetedRetrieval: false };
  const historicalAttachmentSources = historicalAttachmentResolution.references;
  const explicitImageAnalysis = isExplicitImageAnalysisRequest(prompt);
  const imageOnlyAnalysisRequest = isImageOnlyAnalysisRequest(prompt);
  const v2Files = await backendFilesEnabled();
  const coverage = v2Files ? documentCoverageRequest(prompt) : null;
  const fullDocumentSummaryRequest =
    (promotedAttachments.length > 0 || historicalAttachmentSources.length > 0) &&
    (v2Files ? requiresOrderedReport(prompt) : isFullDocumentSummaryRequest(prompt) ||
      isFullAttachmentAnalysisRequest(prompt) || (historicalAttachmentSources.length > 0 && isFullAttachmentComparisonRequest(prompt)));
  if (fullDocumentSummaryRequest && historicalAttachmentResolution.omittedCount > 0) {
    throw new Error(
      `Повний аналіз не запущено: історичний вибір вкладень обмежився ${historicalAttachmentSources.length} файлами, ` +
      `ще ${historicalAttachmentResolution.omittedCount} не підключено. Не можна стверджувати, що перевірено всі файли. ` +
      "Вибери конкретну підмножину або розбий аналіз на кілька запитів.",
    );
  }
  if (fullDocumentSummaryRequest && historicalAttachmentSources.length > 0 && !backendConfig) {
    throw new Error("Повний аналіз історичних документів потребує доступної локальної моделі для Map-Reduce.");
  }

  // File Engine + retrieval remain the canonical document path. The current
  // Agent Runtime worker gates only validate metadata/coverage; they are not
  // real document-analysis workers and must not block a user response.
  const contextAttachmentSources = [
    ...promotedAttachments.map((attachment) => ({
      attachment,
      messageId: savedUser.id,
      messageOrdinal: undefined as number | undefined,
    })),
    ...historicalAttachmentSources
      .map((source) => ({
        attachment: source.attachment,
        messageId: source.messageId,
        messageOrdinal: source.messageOrdinal,
      })),
  ].filter((source, index, all) =>
    all.findIndex((candidate) =>
      candidate.attachment.id === source.attachment.id &&
      candidate.attachment.attachmentVersionId === source.attachment.attachmentVersionId &&
      candidate.attachment.versionNumber === source.attachment.versionNumber &&
      candidate.messageId === source.messageId,
    ) === index,
  );

  const fileScoped = v2Files && (contextAttachmentSources.length > 0 || archiveFiles.length > 0);
  const isNativeImage = (a: (typeof contextAttachmentSources)[number]["attachment"]) =>
    /^image\/(png|jpeg|webp)$/i.test(a.mimeType) || /\.(png|jpe?g|webp)$/i.test(a.fileName);
  if (v2Files && backendConfig.backend === "gemma" && !archiveFiles.length &&
      ["none", "resolved"].includes(historicalAttachmentResolution.status) && !historicalAttachmentResolution.omittedCount && contextAttachmentSources.length > 0 &&
      contextAttachmentSources.length <= 512 && contextAttachmentSources.every(({ attachment: a }) => isNativeImage(a) && a.originalSize > 0) &&
      contextAttachmentSources.reduce((total, { attachment }) => total + attachment.originalSize, 0) <= 20 * 1024 * 1024) {
    const images = contextAttachmentSources.map(({ attachment: a }) => ({
      referenceId: a.id, attachmentVersionId: a.attachmentVersionId, versionNumber: a.versionNumber,
    }));
    return { fileScoped, images, reportSources, targetedRetrieval: false };
  }

  if (v2Files && ["ambiguous", "not-found"].includes(historicalAttachmentResolution.status)) {
    throw new Error(historicalAttachmentResolution.reason || "Уточни назву вкладення в цьому чаті.");
  }
  // The backend budgets canonical evidence, including decompressed archive members.
  const targetedRetrieval = v2Files && contextAttachmentSources.length > 0 && !archiveFiles.length &&
    !fullDocumentSummaryRequest && !coverage && !explicitImageAnalysis && !documentCountRequest(prompt) &&
    !contextAttachmentSources.some(({ attachment }) => /\.(?:tar|zip|gz|tgz)$/i.test(attachment.fileName) || isNativeImage(attachment)) &&
    Boolean(prompt.trim());
  if (targetedRetrieval && historicalAttachmentResolution.omittedCount > 0) {
    throw new Error("Вибір історичних вкладень неповний. Звузьте запит до конкретних файлів.");
  }
  if (v2Files && (archiveFiles.length || contextAttachmentSources.length)) {
    const selectedRoots = new Set(archiveFiles.map(member => member.referenceId));
    const documents = [
      ...contextAttachmentSources.filter(({ attachment }) => !selectedRoots.has(attachment.id)).map(({ attachment }) => ({
        id: attachment.id, attachmentVersionId: attachment.attachmentVersionId, versionNumber: attachment.versionNumber,
        archiveEntryId: undefined as string | undefined, nativeImage: isNativeImage(attachment),
      })),
      ...archiveFiles.map(member => ({ id: member.referenceId, attachmentVersionId: member.attachmentVersionId,
        versionNumber: member.versionNumber, archiveEntryId: member.entryId, nativeImage: /\.(png|jpe?g|webp)$/i.test(member.name) })),
    ];
    for (const attachment of documents) {
      const input = { ...attachment, chatId, signal: generationController.signal,
        onProgress: (message: string) => updateAssistant({ visionProgress: message }) };
      if (targetedRetrieval) {
        await fileTextForChat(input, true);
      } else if (documentCountRequest(prompt)) {
        await fileStage(input, "extraction");
      } else {
        const facts = await fileTextForChat(input, true);
        const analyzeVisuals = (fullDocumentSummaryRequest && facts.hasVisuals) || explicitImageAnalysis ||
          coverage === "images" || attachment.nativeImage;
        if (analyzeVisuals) {
          for (const stage of ["ocr", "vision"] as const) {
            if (stage === "ocr" && facts.needsOcr) continue;
            try { await fileStage(input, stage); }
            catch {
              generationController.signal.throwIfAborted();
              console.warn("[Sonne file]", { stage, taskId: savedAssistant.id, status: "partial" });
            }
          }
        }
      }
      reportSources.push({ ...(attachment.archiveEntryId ? { archiveEntryId: attachment.archiveEntryId } : {}), referenceId: attachment.id, attachmentVersionId: attachment.attachmentVersionId, versionNumber: attachment.versionNumber });
    }
    return { fileScoped, images: [], reportSources, targetedRetrieval };
  }

  // Legacy v8 path only. V9 uses the native chat scope and Node Retrieval Service.
  const searchVectors = () => createEmbeddings(OLLAMA_HOST, [prompt], generationController.signal);
  let visionContextText = "";
  const attachmentResults = await collectDocumentEvidence(turn, {
    fullDocumentSummaryRequest, imageOnlyAnalysisRequest, historicalAttachmentSources, searchVectors,
  });
  // Overview requests use the cached/generated document summary instead of
  // sending both the same document's 12 retrieval chunks and its full summary.
  // Targeted questions use semantic retrieval only; they do not trigger a
  // full Map-Reduce pass for every follow-up.
  const preferredAttachmentResults = attachmentResults.filter((item) => {
    if (!fullDocumentSummaryRequest) return item.kind !== "summary";
    if (item.kind === "summary") return true;
    return !attachmentResults.some(
      (candidate) =>
        candidate.kind === "summary" &&
        candidate.referenceId === item.referenceId &&
        candidate.versionNumber === item.versionNumber &&
        candidate.messageOrdinal === item.messageOrdinal,
    );
  });

  const groupedAttachmentContext = new Map<string, {
    name: string;
    versionNumber: number;
    format: string;
    messageOrdinal?: number;
    kind: "retrieval" | "fallback" | "summary";
    content: string[];
  }>();
  for (const result of preferredAttachmentResults) {
    const groupKey = `${result.referenceId}:${result.versionNumber}:${result.messageOrdinal ?? "current"}`;
    const current = groupedAttachmentContext.get(groupKey) ?? {
      name: result.name,
      versionNumber: result.versionNumber,
      format: result.format,
      messageOrdinal: result.messageOrdinal,
      kind: result.kind,
      content: [],
    };
    current.content.push(result.content || "Текстовий вміст не знайдено в індексі.");
    groupedAttachmentContext.set(groupKey, current);
  }

  const contextSections: ContextSection[] = [];
  for (const group of groupedAttachmentContext.values()) {
    const sourceLabel = `${group.name} · версія ${group.versionNumber} (${group.format})${group.messageOrdinal ? ` · попереднє повідомлення ${group.messageOrdinal}` : ""}`;
    contextSections.push({
      label: group.kind === "summary"
        ? `Вкладений файл: ${sourceLabel} — повний підсумок`
        : group.kind === "retrieval"
          ? `Вкладений файл: ${sourceLabel} — релевантні фрагменти семантичного пошуку; це не повний текст документа`
          : `Вкладений файл: ${sourceLabel} — резервний витяг документа`,
      content: group.content.join("\n\n--- Фрагмент документа ---\n\n"),
      priority: 100,
      ...(group.kind === "summary" ? { kind: "document-summary" as const } : {}),
    });
  }
  if (historicalAttachmentResolution.status === "ambiguous") {
    const choices = historicalAttachmentResolution.candidates
      .map((candidate) => `• ${candidate.attachment.fileName} — повідомлення №${candidate.messageOrdinal}`)
      .join("\n");
    contextSections.push({
      label: "Потрібне уточнення щодо попереднього вкладення",
      content: `${historicalAttachmentResolution.reason || "Не вдалося однозначно визначити файл."}\n${choices}\nПопроси користувача назвати точний файл. Не використовуй жоден із кандидатів навмання.`,
      priority: 110,
    });
  } else if (historicalAttachmentResolution.status === "not-found") {
    contextSections.push({
      label: "Попереднє вкладення не знайдено",
      content: `${historicalAttachmentResolution.reason || "Попередній файл недоступний."} Пошук обмежено поточним чатом; не підмінюй файл документом з іншого чату або лише схожою назвою. Попроси користувача прикріпити його ще раз.`,
      priority: 110,
    });
  }
  if (historicalAttachmentResolution.omittedCount > 0) {
    contextSections.push({
      label: "Обмеження вибору історичних вкладень",
      content: `Запит явно охоплює більше файлів, ніж безпечно підключити за один прохід. Додано перші ${historicalAttachmentSources.length}; ще ${historicalAttachmentResolution.omittedCount} файл(ів) не підключено. Повідом про часткове охоплення та запропонуй розбити аналіз на етапи.`,
      priority: 110,
    });
  }

  for (const file of archiveFiles) {
    contextSections.push({
      label: `Вміст архіву: ${file.name}`,
      content: file.content,
      priority: 80,
    });
  }


  // Explicit image analysis: enumerate every image from current and explicitly
  // resolved historical attachments, keyed by exact message/reference/version.
  if (!v2Files && (explicitImageAnalysis || (fullDocumentSummaryRequest && !imageOnlyAnalysisRequest)) && contextAttachmentSources.length > 0) {
    visionContextText += await collectLegacyVision(turn, contextAttachmentSources);
  }
  if (visionContextText.trim()) {
    contextSections.push({
      label: "Локальний аналіз зображень",
      content: visionContextText,
      priority: 120,
    });
  }

  // Gemma 3 supports native image input. Qwen 3 remains OCR-only.
  const visionImages: Array<{ referenceId: string; attachmentVersionId: string; versionNumber: number }> = [];
  const maxVisionBytes = 20 * 1024 * 1024;
  let visionBytes = 0;

  if (backendConfig.backend === "gemma") {
    for (const source of contextAttachmentSources) {
      const attachment = source.attachment;
      if (visionBytes >= maxVisionBytes) break;

      const supportedImage =
        /^image\/(png|jpeg|webp)$/i.test(attachment.mimeType) ||
        /\.(png|jpe?g|webp)$/i.test(attachment.fileName);

      if (
        !supportedImage ||
        attachment.originalSize <= 0 ||
        attachment.originalSize > maxVisionBytes ||
        visionBytes + attachment.originalSize > maxVisionBytes
      ) continue;

      visionImages.push({ referenceId: attachment.id, attachmentVersionId: attachment.attachmentVersionId,
        versionNumber: attachment.versionNumber });
      visionBytes += attachment.originalSize;
    }
  }

  if (!v2Files && fullDocumentSummaryRequest && !imageOnlyAnalysisRequest && promotedAttachments.length > 0) {
    await collectAgentEvidence(turn, contextSections);
  }
  const modelPrompt = await buildDocumentPrompt(turn, {
    attachmentResults, contextSections, sourceCount: contextAttachmentSources.length,
    imageCount: visionImages.length, fullDocumentSummaryRequest, imageOnlyAnalysisRequest,
  });
  if (modelPrompt !== prompt) await turn.onPromptPrepared(modelPrompt);
  return { fileScoped, images: visionImages, reportSources, targetedRetrieval: false };
}
