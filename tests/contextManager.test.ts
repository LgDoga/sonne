import { test } from "node:test";
import assert from "node:assert/strict";
import {
  type ContextBudget,
  type ContextMessage,
  estimateMessageTokens,
  estimateTokens,
  resolveContextBudget,
  selectHistory,
} from "../src/contextManager.ts";

const budgetOf = (inputBudget: number): ContextBudget => ({
  contextWindow: inputBudget * 2,
  windowSource: "request-options",
  outputReserve: 0,
  safetyMargin: 0,
  inputBudget,
});

// 40 Latin letters -> 13 tokens + overhead 4 = 17 per message.
const msg = (role: "user" | "assistant", tag: string): ContextMessage => ({
  role,
  content: tag.padEnd(40, "x"),
});
const COST = estimateMessageTokens(msg("user", "u0-")); // all test messages share this shape
const SYSTEM = "sys";
const USER = "now";
const FIXED = estimateMessageTokens({ content: SYSTEM }) + estimateMessageTokens({ content: USER });

function turns(n: number): ContextMessage[] {
  const out: ContextMessage[] = [];
  for (let i = 0; i < n; i++) out.push(msg("user", `u${i}-`), msg("assistant", `a${i}-`));
  return out;
}
const run = (history: ContextMessage[], inputBudget: number) =>
  selectHistory(history, { systemPrompt: SYSTEM, userPrompt: USER, budget: budgetOf(inputBudget) });

test("history below budget is unchanged", () => {
  const history = turns(3);
  const result = run(history, FIXED + COST * 6);
  assert.deepEqual(result.history, history);
  assert.equal(result.stats.status, "within-budget");
  assert.equal(result.stats.optimized, false);
  assert.equal(result.stats.omittedHistoryMessages, 0);
});

test("empty history works", () => {
  const result = run([], 1000);
  assert.deepEqual(result.history, []);
  assert.equal(result.stats.status, "within-budget");
  assert.equal(result.stats.estOriginalHistoryTokens, 0);
});

test("oldest messages are removed first; order and roles preserved", () => {
  const history = turns(4); // 8 messages
  const result = run(history, FIXED + COST * 4); // room for 2 turns
  assert.deepEqual(result.history, history.slice(4));
  assert.deepEqual(result.history.map((m) => m.role), ["user", "assistant", "user", "assistant"]);
  assert.equal(result.stats.status, "trimmed");
  assert.equal(result.stats.optimized, true);
});

test("stats are calculated correctly", () => {
  const result = run(turns(4), FIXED + COST * 4);
  const s = result.stats;
  assert.equal(s.totalHistoryMessages, 8);
  assert.equal(s.selectedHistoryMessages, 4);
  assert.equal(s.omittedHistoryMessages, 4);
  assert.equal(s.estOriginalHistoryTokens, COST * 8);
  assert.equal(s.estSelectedHistoryTokens, COST * 4);
  assert.equal(s.estRemovedHistoryTokens, COST * 4);
  assert.equal(s.estFixedTokens, FIXED);
  assert.equal(s.estInputTokens, FIXED + COST * 4);
  assert.ok(s.estInputTokens <= s.inputBudget);
});

test("whole turns only: no orphaned leading assistant message", () => {
  // Room for 3 messages: the 4th-from-last turn is cut whole, not split.
  const result = run(turns(3), FIXED + COST * 3);
  assert.equal(result.history.length, 2);
  assert.equal(result.history[0].role, "user");
});

test("original history and its objects are not modified", () => {
  const history = turns(4);
  const snapshot = JSON.stringify(history);
  const result = run(history, FIXED + COST * 2);
  assert.equal(JSON.stringify(history), snapshot);
  assert.equal(history.length, 8);
  assert.notEqual(result.history[0], history[history.length - 2]);
});

test("a single oversized history message stops the walk safely", () => {
  const history = [
    ...turns(1),
    { role: "user" as const, content: "x".repeat(5000) },
    msg("assistant", "a9-"),
    ...turns(1),
  ];
  const result = run(history, FIXED + COST * 3);
  // Only the newest small turn fits; the oversized turn and everything older are omitted.
  assert.equal(result.history.length, 2);
  assert.equal(result.history[0].content.startsWith("u0-"), true);
  assert.equal(result.stats.status, "trimmed");
});

test("oversized current message and system prompt are never truncated", () => {
  const big = "я".repeat(5000);
  const history = turns(2);
  const result = selectHistory(history, {
    systemPrompt: SYSTEM,
    userPrompt: big,
    budget: budgetOf(500),
  });
  assert.equal(result.stats.status, "fixed-content-exceeds-budget");
  assert.deepEqual(result.history, []);
  assert.equal(result.stats.omittedHistoryMessages, 4);
  assert.ok(result.stats.estFixedTokens > 500);
});

test("system prompt and current message are accounted for before history", () => {
  const long = "a".repeat(300);
  const small = selectHistory(turns(3), {
    systemPrompt: long,
    userPrompt: USER,
    budget: budgetOf(FIXED + COST * 6),
  });
  assert.ok(small.history.length < 6);
});

test("unknown model uses the conservative fallback", () => {
  const budget = resolveContextBudget({ ollamaModel: "something-unknown:1b" }, false);
  assert.equal(budget.windowSource, "fallback");
  assert.equal(budget.contextWindow, 4096);
  assert.ok(budget.inputBudget > 0 && budget.inputBudget < budget.contextWindow);
});

test("request-level num_ctx is used and output is reserved", () => {
  const budget = resolveContextBudget(
    { ollamaModel: "m", options: { num_ctx: 12288, num_predict: 8192 } },
    false,
  );
  assert.equal(budget.windowSource, "request-options");
  assert.equal(budget.contextWindow, 12288);
  assert.equal(budget.inputBudget, 12288 - budget.outputReserve - budget.safetyMargin);
  assert.ok(budget.outputReserve >= 512);
  const thinking = resolveContextBudget(
    { ollamaModel: "m", options: { num_ctx: 12288, num_predict: 8192 } },
    true,
  );
  assert.ok(thinking.inputBudget < budget.inputBudget);
});


test("document context is fitted inside the model budget without changing the user request", async () => {
  const { buildBoundedContextPrompt } = await import("../src/contextManager.ts");
  const budget = budgetOf(900);
  const result = buildBoundedContextPrompt({
    systemPrompt: "system instructions",
    userPrompt: "Що описано у файлі?",
    sections: [{
      label: "Вкладений файл: report.pdf",
      content: ("Розділ документа з важливими даними. ").repeat(500),
    }],
    budget,
  });

  assert.equal(result.prompt.startsWith("Що описано у файлі?"), true);
  assert.ok(result.prompt.includes("Вкладений файл: report.pdf"));
  assert.ok(result.prompt.toLocaleLowerCase("uk-UA").includes("контексту моделі"));
  assert.equal(result.stats.status, "truncated");
  assert.ok(
    estimateMessageTokens({ content: "system instructions" }) +
      estimateMessageTokens({ content: result.prompt }) <= budget.inputBudget,
  );
});

test("document context is shared across multiple files and never exceeds budget", async () => {
  const { buildBoundedContextPrompt } = await import("../src/contextManager.ts");
  const budget = budgetOf(1000);
  const result = buildBoundedContextPrompt({
    systemPrompt: SYSTEM,
    userPrompt: USER,
    sections: [
      { label: "file-a.pdf", content: "A. ".repeat(1000), priority: 10 },
      { label: "file-b.pdf", content: "B. ".repeat(1000), priority: 10 },
    ],
    budget,
  });

  assert.ok(result.prompt.includes("file-a.pdf"));
  assert.ok(result.prompt.includes("file-b.pdf"));
  assert.ok(result.stats.truncatedSections >= 1);
  assert.ok(
    estimateMessageTokens({ content: SYSTEM }) +
      estimateMessageTokens({ content: result.prompt }) <= budget.inputBudget,
  );
});

test("fixed system prompt and user request are never truncated", async () => {
  const { buildBoundedContextPrompt } = await import("../src/contextManager.ts");
  const result = buildBoundedContextPrompt({
    systemPrompt: "я".repeat(2000),
    userPrompt: "Збережи цей запит повністю",
    sections: [{ label: "file.pdf", content: "document data" }],
    budget: budgetOf(100),
  });

  assert.equal(result.stats.status, "fixed-content-exceeds-budget");
  assert.equal(result.prompt, "Збережи цей запит повністю");
});

test("only explicit full-document requests trigger expensive Map-Reduce summaries", async () => {
  const { isFullDocumentSummaryRequest } = await import("../src/contextManager.ts");
  assert.equal(isFullDocumentSummaryRequest("А цей про що?"), false);
  assert.equal(isFullDocumentSummaryRequest("А це шо таке?"), false);
  assert.equal(isFullDocumentSummaryRequest("Це?"), false);
  assert.equal(isFullDocumentSummaryRequest("Переглянь про що цей файл"), false);
  assert.equal(isFullDocumentSummaryRequest("Зроби повний огляд усього документа"), true);
  assert.equal(isFullDocumentSummaryRequest("Create a full document summary"), true);
  assert.equal(isFullDocumentSummaryRequest("Знайди суму ПДВ у таблиці"), false);
});

test("all-attached-file analysis uses per-document full coverage even when images are mentioned", async () => {
  const {
    isExplicitImageAnalysisRequest,
    isFullAttachmentAnalysisRequest,
    isImageOnlyAnalysisRequest,
  } = await import("../src/contextManager.ts");

  const multiFilePrompt = "Проаналізуй усі прикріплені до цього повідомлення файли. Це перевірка коректності одночасного імпорту та передачі кількох вкладень. Спочатку перевір самі вкладення, потім проаналізуй кожен файл окремо, включно з усіма вбудованими зображеннями.";
  assert.equal(isExplicitImageAnalysisRequest(multiFilePrompt), true);
  assert.equal(isFullAttachmentAnalysisRequest(multiFilePrompt), true);
  assert.equal(isImageOnlyAnalysisRequest(multiFilePrompt), false);

  const documentWithImages = "Виконай детальний аналіз прикріпленого DOCX-документа, включно з усіма вбудованими зображеннями. Опиши кожне зображення окремо.";
  assert.equal(isExplicitImageAnalysisRequest(documentWithImages), true);
  assert.equal(isFullAttachmentAnalysisRequest(documentWithImages), false);
  assert.equal(isImageOnlyAnalysisRequest(documentWithImages), false);

  const imageOnlyPrompt = "Проаналізуй прикріплене зображення та розпізнай текст.";
  assert.equal(isExplicitImageAnalysisRequest(imageOnlyPrompt), true);
  assert.equal(isFullAttachmentAnalysisRequest(imageOnlyPrompt), false);
  assert.equal(isImageOnlyAnalysisRequest(imageOnlyPrompt), true);
  assert.equal(
    isImageOnlyAnalysisRequest("Проаналізуй зображення у прикріпленому файлі."),
    false,
  );
  assert.equal(
    isFullAttachmentAnalysisRequest("Проаналізуй усі вбудовані зображення у цьому документі."),
    false,
  );
  assert.equal(
    isFullAttachmentAnalysisRequest("Analyze all attached files and documents."),
    true,
  );
});

test("estimator is non-zero, monotonic and heavier for Cyrillic than Latin", () => {
  assert.equal(estimateTokens(""), 0);
  assert.ok(estimateTokens("привіт світе") > estimateTokens("hello world"));
  assert.ok(estimateTokens("a".repeat(100)) > estimateTokens("a".repeat(10)));
});


test("oversized newest turn is retained in a bounded form instead of dropping all history", () => {
  const userContent = "Поясни, чому виникла ця помилка, і врахуй попередній контекст.";
  const history: ContextMessage[] = [
    { role: "user", content: userContent },
    { role: "assistant", content: ("Детальна попередня відповідь з аргументами. ").repeat(500) },
  ];
  const result = run(history, FIXED + estimateMessageTokens({ content: userContent }) + 90);

  assert.equal(result.history[0]?.role, "user");
  assert.equal(result.history[0]?.content, userContent);
  assert.equal(result.history.at(-1)?.role, "assistant");
  assert.ok(result.history.at(-1)?.content.includes("скорочено через ліміт контексту"));
  assert.equal(result.stats.status, "trimmed");
  assert.equal(result.stats.optimized, true);
  assert.ok(result.stats.estInputTokens <= result.stats.inputBudget);
});

test("document summary splitting preserves every character and stays inside token budgets", async () => {
  const { splitTextIntoTokenBoundedChunks } = await import("../src/documentSummaryBudget.ts");
  const source = [
    "Перший абзац із датою 2026-11-30 та сумою 1250 грн.",
    "Другий абзац містить довший опис і важливі умови.",
    "Третій абзац має emoji 🧠 та кирилицю.",
  ].join("\n\n").repeat(30);
  const chunks = splitTextIntoTokenBoundedChunks(source, 90);

  assert.ok(chunks.length > 1);
  assert.equal(chunks.join(""), source);
  assert.ok(chunks.every((chunk) => estimateTokens(chunk) <= 90));
  assert.ok(chunks.every((chunk) => chunk.length > 0));
});

test("document summary splitting never breaks a UTF-16 surrogate pair", async () => {
  const { splitTextIntoTokenBoundedChunks } = await import("../src/documentSummaryBudget.ts");
  const source = ("A🧠B ").repeat(100);
  const chunks = splitTextIntoTokenBoundedChunks(source, 8);

  assert.equal(chunks.join(""), source);
  for (const chunk of chunks) {
    assert.equal(/[\uD800-\uDBFF]$/u.test(chunk), false);
    assert.equal(/^[\uDC00-\uDFFF]/u.test(chunk), false);
  }
});

test("summary groups preserve item order and never exceed the rendered prompt budget", async () => {
  const { packItemsByEstimatedTokens } = await import("../src/documentSummaryBudget.ts");
  const items = Array.from({ length: 12 }, (_, index) => ({
    id: index,
    content: `Документ ${index + 1}: ${(String(index) + " фактичний текст ").repeat(24)}`,
  }));
  const render = (group: typeof items) =>
    `Завдання зведення\n${group.map((item) => item.content).join("\n---\n")}`;
  const maxUserTokens = 420;
  const groups = packItemsByEstimatedTokens(items, maxUserTokens, render, 4);
  const flattened = groups.flat();

  assert.deepEqual(flattened.map((item) => item.id), items.map((item) => item.id));
  assert.ok(groups.length > 1);
  assert.ok(groups.every((group) => estimateMessageTokens({ content: render(group) }) <= maxUserTokens));
  assert.ok(groups.every((group) => group.length <= 4));
});

test("summary group packing rejects one item that cannot fit on its own", async () => {
  const { packItemsByEstimatedTokens } = await import("../src/documentSummaryBudget.ts");
  assert.throws(
    () => packItemsByEstimatedTokens(
      ["x".repeat(10_000)],
      20,
      (group) => group.join(""),
    ),
    /single document summary part exceeds/i,
  );
});


test("preserveWhole sections are kept intact when the total evidence fits", async () => {
  const { buildBoundedContextPrompt } = await import("../src/contextManager.ts");
  const budget = budgetOf(1200);
  const primary = "Ключове повне резюме. ".repeat(50);
  const vision = "Опис зображень та OCR. ".repeat(35);
  const result = buildBoundedContextPrompt({
    systemPrompt: SYSTEM,
    userPrompt: USER,
    sections: [
      { label: "Повне резюме документів", content: primary, priority: 130, preserveWhole: true },
      { label: "Повний Vision-контекст", content: vision, priority: 120, preserveWhole: true },
    ],
    budget,
  });

  assert.ok(result.prompt.includes(primary));
  assert.ok(result.prompt.includes(vision));
  assert.equal(result.stats.truncatedSections, 0);
  assert.equal(result.stats.omittedSections, 0);
});

test("preserveWhole sections are marked truncated instead of silently treated as complete", async () => {
  const { buildBoundedContextPrompt } = await import("../src/contextManager.ts");
  const budget = budgetOf(300);
  const primary = "Ключове повне резюме. ".repeat(400);
  const result = buildBoundedContextPrompt({
    systemPrompt: SYSTEM,
    userPrompt: USER,
    sections: [{ label: "Повне резюме документів", content: primary, priority: 130, preserveWhole: true }],
    budget,
  });

  assert.equal(result.stats.truncatedSections, 1);
  assert.equal(result.stats.status, "truncated");
  assert.equal(result.prompt.includes(primary), false);
});


test("Ollama summary completion detects output-limit truncation with or without done_reason", async () => {
  const { reachedSummaryOutputLimit } = await import("../src/documentSummaryBudget.ts");
  assert.equal(reachedSummaryOutputLimit("length", 500, 1024), true);
  assert.equal(reachedSummaryOutputLimit("max_tokens", undefined, 1024), true);
  assert.equal(reachedSummaryOutputLimit(undefined, 1024, 1024), true);
  assert.equal(reachedSummaryOutputLimit(undefined, 512, 512), true);
  assert.equal(reachedSummaryOutputLimit(undefined, 511, 512), false);
  assert.equal(reachedSummaryOutputLimit(undefined, 1023, 1024), false);
  assert.equal(reachedSummaryOutputLimit("stop", 1024, 1024), false);
  assert.equal(reachedSummaryOutputLimit(undefined, undefined, 1024), false);
});
