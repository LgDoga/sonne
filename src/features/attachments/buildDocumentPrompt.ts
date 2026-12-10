import { synthesizeDocumentSummaries } from "../../documentSummaries";
import { buildBoundedContextPrompt, estimateMessageTokens, estimateTokens, resolveContextBudget } from "../../contextManager";
import { type FileTurn, type EvidenceResult, type ContextSection } from "./contextTypes";

export async function buildDocumentPrompt(turn: FileTurn, evidence: {
  attachmentResults: EvidenceResult[];
  contextSections: ContextSection[];
  sourceCount: number;
  imageCount: number;
  fullDocumentSummaryRequest: boolean;
  imageOnlyAnalysisRequest: boolean;
}) {
  const { backendConfig, shouldUseThinkingChannel, baseMessages, systemPrompt, prompt, updateAssistant, generationController } = turn;
  const { attachmentResults, sourceCount, imageCount, fullDocumentSummaryRequest, imageOnlyAnalysisRequest } = evidence;
  let { contextSections } = evidence;
  const baseContextBudget = resolveContextBudget(
    backendConfig,
    shouldUseThinkingChannel,
  );
  const contextBudget = {
    ...baseContextBudget,
    inputBudget: Math.max(0, baseContextBudget.inputBudget - imageCount * 512),
  };

  const historyReserveTokens = baseMessages.some(message => message.includeInHistory)
    ? Math.min(768, Math.floor(contextBudget.inputBudget * 0.12))
    : 0;
  const summaryResults = attachmentResults.filter((item) => item.kind === "summary");
  const summarySources = summaryResults.filter((item, index, all) =>
    all.findIndex((candidate) =>
      candidate.referenceId === item.referenceId &&
      candidate.versionNumber === item.versionNumber &&
      candidate.messageOrdinal === item.messageOrdinal,
    ) === index,
  );
  const summarySections = contextSections.filter((section) => section.kind === "document-summary");

  if (
    fullDocumentSummaryRequest &&
    !imageOnlyAnalysisRequest &&
    sourceCount > 0 &&
    summarySources.length !== sourceCount
  ) {
    throw new Error(
      `Повний аналіз перервано: повні резюме сформовано для ${summarySources.length} із ${sourceCount} вибраних документів. Необхідне повне охоплення кожного джерела.`,
    );
  }

  if (fullDocumentSummaryRequest && !imageOnlyAnalysisRequest && summarySources.length > 0) {
    if (summarySections.length !== summarySources.length) {
      throw new Error(
        "Повний аналіз перервано: кількість сформованих підсумків не збігається з кількістю джерел. Перевірку повноти не пройдено.",
      );
    }

    const consolidatedLabel =
      `Зведений контекст усіх ${summarySources.length} документів · повний Map-Reduce-прохід кожного джерела`;
    const fixedTokens =
      estimateMessageTokens({ content: systemPrompt }) +
      estimateMessageTokens({ content: prompt });
    const otherContextTokens = contextSections
      .filter((section) => section.kind !== "document-summary")
      .reduce((sum, section) =>
        sum + estimateTokens(`\n\n--- ${section.label.trim()} ---\n${section.content}`), 0);
    const summaryHeaderTokens = estimateTokens(`\n\n--- ${consolidatedLabel} ---\n`);
    const availableSummaryTokens = Math.floor(
      contextBudget.inputBudget - fixedTokens - historyReserveTokens -
      otherContextTokens - summaryHeaderTokens - 64,
    );
    const availableTotalSummaryTokens = availableSummaryTokens + summaryHeaderTokens;
    const originalSummarySectionTokens = summarySections.reduce(
      (sum, section) =>
        sum + estimateTokens(`\n\n--- ${section.label.trim()} ---\n${section.content}`),
      0,
    );
    // Keep every individual full summary when all of them fit. Only invoke
    // a second model pass when their combined sections exceed the actual
    // space remaining after the user's prompt, history, and other evidence.
    const needsConsolidation = originalSummarySectionTokens > availableTotalSummaryTokens;

    if (needsConsolidation) {
      if (availableSummaryTokens < 192) {
        throw new Error(
          "Повний аналіз не запущено: після системних інструкцій, запиту, історії та інших доказів не залишилося достатнього бюджету для зведення всіх документів. " +
          "Спробуй окремий запит без попередньої історії або розбий документи на менші групи.",
        );
      }
      if (!backendConfig) {
        throw new Error("Не визначено локальну модель для міждокументного зведення.");
      }

      updateAssistant({
        visionProgress: `Зіставляю повні резюме ${summarySources.length} документів у межах контексту моделі…`,
      });
      const consolidatedSummary = await synthesizeDocumentSummaries(
        summarySources.map((source) => ({
          name: source.name,
          versionNumber: source.versionNumber,
          messageOrdinal: source.messageOrdinal,
          content: source.content,
        })),
        prompt,
        backendConfig.ollamaModel,
        backendConfig.options,
        Math.min(contextBudget.outputReserve - 128, availableSummaryTokens),
        generationController?.signal,
      );

      contextSections = contextSections.filter((section) => section.kind !== "document-summary");
      contextSections.push({
        label: consolidatedLabel,
        content: consolidatedSummary,
        priority: 130,
        kind: "document-summary",
      });
      console.info("[Sonne context] multi-document summaries consolidated", {
        sourceCount: summarySources.length,
        inputSummaryTokens: originalSummarySectionTokens,
        outputSummaryTokens: estimateTokens(consolidatedSummary),
        availableSummaryTokens,
      });
    }
  }

  if (fullDocumentSummaryRequest) {
    contextSections = contextSections.map((section) => ({
      ...section,
      // Full coverage is all-or-nothing: do not spread a full-document
      // summary into equal shares that can silently truncate it.
      preserveWhole: true,
      priority: section.kind === "document-summary" ? 130 : section.priority,
    }));
  }

  const contextPack = buildBoundedContextPrompt({
    systemPrompt,
    userPrompt: prompt,
    sections: contextSections,
    budget: contextBudget,
    historyReserveTokens,
  });

  if (contextPack.stats.status === "fixed-content-exceeds-budget") {
    throw new Error(
      `Системні інструкції та саме запитання потребують приблизно ${contextPack.stats.fixedTokens} токенів, ` +
      `але доступний бюджет — ${contextBudget.inputBudget}. Скороти запит або вибери модель із більшим контекстом.`,
    );
  }
  if (contextSections.length > 0 && contextPack.stats.includedSections === 0) {
    throw new Error(
      "Не вдалося вмістити жодного фрагмента вкладення в доступний контекст моделі. " +
      "Спробуй меншу кількість файлів або модель із більшим контекстом.",
    );
  }
  if (
    fullDocumentSummaryRequest &&
    (contextPack.stats.truncatedSections > 0 || contextPack.stats.omittedSections > 0)
  ) {
    throw new Error(
      "Повний аналіз не запущено: зведення одного або кількох документів не повністю вмістилися в контекст моделі. " +
      "Жоден файл не позначатиметься як повністю перевірений. Вибери модель із більшим контекстом або попроси перевірити документи окремо.",
    );
  }

  const modelPrompt = contextPack.prompt;
  if (
    contextPack.stats.truncatedSections > 0 ||
    contextPack.stats.omittedSections > 0
  ) {
    console.info("[Sonne context] document context bounded to model budget", {
      status: contextPack.stats.status,
      inputBudget: contextPack.stats.inputBudget,
      fixedTokens: contextPack.stats.fixedTokens,
      availableContextTokens: contextPack.stats.availableContextTokens,
      usedContextTokens: contextPack.stats.usedContextTokens,
      historyReserveTokens: contextPack.stats.historyReserveTokens,
      includedSections: contextPack.stats.includedSections,
      truncatedSections: contextPack.stats.truncatedSections,
      omittedSections: contextPack.stats.omittedSections,
    });
  }

  return modelPrompt;
}
