export type AttachmentCandidate = {
  id: string;
  chatId: string;
  messageId: string | null;
  attachmentVersionId: string;
  versionNumber: number;
  fileName: string;
  extension: string;
  mimeType: string;
  originalSize: number;
  purpose: string;
  position: number;
};

export type HistoricalMessageLike = {
  dbId?: string;
  role: string;
  content?: string;
  attachments?: readonly AttachmentCandidate[];
};

export type HistoricalAttachmentReference = {
  attachment: AttachmentCandidate;
  messageId: string;
  messageOrdinal: number;
};

export type HistoricalAttachmentResolution = {
  status: "none" | "resolved" | "ambiguous" | "not-found";
  references: HistoricalAttachmentReference[];
  candidates: HistoricalAttachmentReference[];
  reason: string | null;
  omittedCount: number;
};

// Default shortlist for non-comprehensive references; explicit "all" requests bypass it.
const MAX_REFERENCED_ATTACHMENTS = 8;

function normalize(value: string): string {
  return value
    .normalize("NFKC")
    .toLocaleLowerCase("uk-UA")
    .replace(/[’'`]/gu, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function fileExtension(file: AttachmentCandidate): string {
  const extension = file.extension.trim().replace(/^\./u, "").toLocaleLowerCase("uk-UA");
  if (extension) return extension;
  const match = file.fileName.match(/\.([^.]+)$/u);
  return match?.[1]?.toLocaleLowerCase("uk-UA") ?? "";
}

function isArchive(file: AttachmentCandidate): boolean {
  return /^(zip|tar|gz|tgz)$/u.test(fileExtension(file)) ||
    /\.(?:tar\.gz)$/iu.test(file.fileName);
}

function matchesFileType(prompt: string, file: AttachmentCandidate): boolean {
  const extension = fileExtension(file);
  const checks: Array<{ pattern: RegExp; extensions: string[] }> = [
    { pattern: /(?:\bpdf\b|пдф)/iu, extensions: ["pdf"] },
    { pattern: /(?:\bdocx?\b|ворд|word)/iu, extensions: ["doc", "docx", "rtf", "odt"] },
    { pattern: /(?:\bxlsx?\b|ексель|excel|таблиц)/iu, extensions: ["xls", "xlsx", "ods", "csv"] },
    { pattern: /(?:\bpptx?\b|презентац|powerpoint)/iu, extensions: ["ppt", "pptx", "odp"] },
    { pattern: /(?:\btxt\b|текстовий файл|текстовий документ)/iu, extensions: ["txt", "md", "markdown", "log"] },
    { pattern: /(?:зображенн|картинк|фото|скріншот|screenshot|\bimage\b|\bphoto\b)/iu, extensions: ["png", "jpg", "jpeg", "webp", "gif", "bmp", "tif", "tiff"] },
  ];
  const requested = checks.filter((check) => check.pattern.test(prompt));
  const archiveRequested = /(?:архів\p{L}*|archive\p{L}*|\bzip\b|\btar\b|\bgzip\b)/iu.test(prompt);
  if (requested.length === 0 && !archiveRequested) return true;
  return (
    (archiveRequested && isArchive(file)) ||
    requested.some((check) =>
      check.extensions.includes(extension) ||
      (check.extensions.includes("png") && file.mimeType.toLocaleLowerCase("en-US").startsWith("image/")),
    )
  );
}

export function filenameMentioned(prompt: string, fileName: string): boolean {
  const normalizedPrompt = normalize(prompt);
  const normalizedName = normalize(fileName);
  if (!normalizedName) return false;
  if (normalizedPrompt.includes(normalizedName)) return true;
  const stem = normalize(fileName.replace(/\.[^.]+$/u, ""));
  return stem.length >= 7 && normalizedPrompt.includes(stem);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function removeMentionedFilenames(
  prompt: string,
  files: readonly HistoricalAttachmentReference[],
): string {
  return files.reduce((result, file) => {
    const escaped = escapeRegExp(file.attachment.fileName);
    return escaped ? result.replace(new RegExp(escaped, "giu"), " ") : result;
  }, prompt);
}

function userReferenceIntent(prompt: string): boolean {
  const previousCue = /(?:попередн\p{L}*|раніш\p{L}*|минул\p{L}*\s+(?:повідомлен\p{L}*|раз\p{L}*)|вище|останн\p{L}*|перш\p{L}*|друг\p{L}*|previous\p{L}*|earlier|prior|above|last\s+(?:file|document|attachment)|first\s+(?:file|document|attachment))/iu.test(prompt);
  const fileNoun = /(?:файл\p{L}*|документ\p{L}*|вкладенн\p{L}*|архів\p{L}*|archive\p{L}*|\bpdf\b|пдф|\bdocx?\b|\bxlsx?\b|\bpptx?\b|зображенн\p{L}*|картинк\p{L}*|скріншот\p{L}*|\bfile\b|\bdocument\b|\battachment\b|\bimage\b|\bscreenshot\b)/iu.test(prompt);
  const sentEarlier = /(?:надсилав\p{L}*|надсилал\p{L}*|прикріпив\p{L}*|додав\p{L}*|завантажив\p{L}*|sent\s+(?:earlier|before)|attached\s+(?:earlier|before))/iu.test(prompt);
  const referredPronoun = /(?:тим|того|той|нею|ним|його|її|that\s+one|the\s+one)/iu.test(prompt);
  return previousCue && (fileNoun || sentEarlier || referredPronoun);
}

function requestsMultipleFileTypes(prompt: string): boolean {
  const typePatterns = [
    /(?:\bpdf\b|пдф)/iu,
    /(?:\bdocx?\b|ворд|word)/iu,
    /(?:\bxlsx?\b|ексель|excel|таблиц)/iu,
    /(?:\bpptx?\b|презентац|powerpoint)/iu,
    /(?:\btxt\b|текстовий файл|текстовий документ)/iu,
    /(?:зображенн|картинк|фото|скріншот|screenshot|\bimage\b|\bphoto\b)/iu,
  ];
  return typePatterns.filter((pattern) => pattern.test(prompt)).length > 1;
}

function isFirstRequest(prompt: string): boolean {
  return /(?:перш\p{L}*\s*(?:файл\p{L}*|документ\p{L}*|вкладенн\p{L}*|pdf|повідомленн\p{L}*)|first\s+(?:file|document|attachment|pdf|message))/iu.test(prompt);
}

function isSecondRequest(prompt: string): boolean {
  return /(?:друг\p{L}*\s*(?:файл\p{L}*|документ\p{L}*|вкладенн\p{L}*|pdf|повідомленн\p{L}*)|second\s+(?:file|document|attachment|pdf|message))/iu.test(prompt);
}

function isAllRequest(prompt: string): boolean {
  return /(?:усі|всі|кожн\p{L}*|all|every|обидва|обидві|both)\s*(?:(?:попередн\p{L}*|earlier|previous)\s*)?(?:файл\p{L}*|документ\p{L}*|вкладенн\p{L}*|архів\p{L}*|archives?|attachments?|pdf(?:-файл\p{L}*)?|docx?|xlsx?|pptx?)/iu.test(prompt);
}

/** Optional immutable attachment version explicitly identified in a file request. */
export function requestedAttachmentVersions(prompt: string): number[] {
  return [...new Set(Array.from(prompt.matchAll(/(?:версі[яюї]|version)\s*(?:№|#)?\s*(\d+)\b/giu), m => Number(m[1])))];
}

export function matchesAttachmentVersion(prompt: string, name: string, version: number, names: string[]): boolean {
  const versions = requestedAttachmentVersions(prompt);
  if (!versions.length) return true;
  const mentioned = [...new Set(names.filter(n => filenameMentioned(prompt, n)))];
  if (mentioned.length && !mentioned.includes(name)) return false;
  if (versions.length === 1 || mentioned.length <= 1) return versions.includes(version);
  // Bind each number to its own named file. Ambiguous multi-file expressions
  // require clarification instead of broadening to all combinations.
  const file = escapeRegExp(name);
  const token = "(?:версі[яюї]|version)\\s*(?:№|#)?\\s*" + version + "(?![0-9])";
  return new RegExp(file + "[\\s,(–-]*" + token + "|" + token + "\\s+(?:of\\s+)?" + file, "iu").test(prompt);
}

function emptyResolution(): HistoricalAttachmentResolution {
  return { status: "none", references: [], candidates: [], reason: null, omittedCount: 0 };
}

/**
 * Resolve only explicit references to files attached to earlier user messages.
 * Composer references, assistant messages, malformed ownership pairs and
 * attachments from other chats are never candidates.
 */
export function resolveConversationAttachmentReferences(input: {
  prompt: string;
  chatId: string;
  history: readonly HistoricalMessageLike[];
  maxResults?: number;
  currentNames?: readonly string[];
}): HistoricalAttachmentResolution {
  const prompt = input.prompt.trim();
  if (!prompt || !input.chatId) return emptyResolution();

  const versions = requestedAttachmentVersions(prompt);
  const candidates: HistoricalAttachmentReference[] = [];
  const allRequested = isAllRequest(prompt);
  let messageOrdinal = 0;

  for (const message of input.history) {
    if (message.role !== "user") continue;
    messageOrdinal += 1;
    if (!message.dbId) continue;

    const attachments = [...(message.attachments ?? [])]
      .filter((attachment) =>
        attachment.chatId === input.chatId &&
        attachment.messageId === message.dbId &&
        attachment.purpose === "message" &&
        Boolean(attachment.id) &&
        Boolean(attachment.attachmentVersionId) &&
        Number.isInteger(attachment.versionNumber) &&
        attachment.versionNumber > 0,
      )
      .sort((left, right) => left.position - right.position);

    for (const attachment of attachments) {
      candidates.push({ attachment, messageId: message.dbId, messageOrdinal });
    }
  }

  const current = input.currentNames ?? [];
  // Page/image ordinals describe content, not an earlier upload.
  const historical = /(?:попередн|раніш|надсила|минул|previous|earlier|prior|first (?:file|document)|last (?:file|document))/iu.test(prompt) || isFirstRequest(prompt) || isSecondRequest(prompt);
  const named = candidates.filter(({ attachment }) => filenameMentioned(prompt, attachment.fileName) &&
    (historical || versions.length > 1 || !current.some(name => normalize(name) === normalize(attachment.fileName))));
  if (current.length && !named.length && !historical) return emptyResolution();
  const followUp = !current.length && /(?:у цьому (?:файлі|документі)|(?:проаналізуй|перевір|прочитай)\s+(?:цей|прикріплений|весь|увесь)\s+(?:файл|документ|pdf|docx)|(?:проаналізуй|прочитай)\s+(?:pdf|docx)\b|цього (?:файла|файлу|документа)|у ньому|у ній|(?:кожн\p{L}*|усі|всі)\s+(?:сторін|зображенн)|(?:повтори|нагадай|знайди|яке)\s+(?:контрольн\p{L}*\s+)?(?:число|код|значення)|this (?:file|document)|each page|each image)/iu.test(prompt);
  if (candidates.length === 0) {
    return userReferenceIntent(prompt)
      ? { status: "not-found", references: [], candidates: [], reason: "У цьому чаті немає доступних попередніх вкладень, що відповідають запиту.", omittedCount: 0 }
      : emptyResolution();
  }

  const hasReferenceIntent = versions.length > 0 || userReferenceIntent(prompt) || followUp || (!current.length && allRequested);
  if (named.length === 0 && !hasReferenceIntent) return emptyResolution();

  const fileTypePrompt = allRequested ? removeMentionedFilenames(prompt, named) : prompt;
  const contentRequest = /(?:сторін|pages?|ілюстрац|зображенн.+(?:вкладенн|документ|файл|pdf|docx)|(?:вкладенн|документ|файл|pdf|docx).+зображенн)/iu.test(prompt);
  const scopePrompt = contentRequest ? prompt.replace(/зображенн\p{L}*|картинк\p{L}*|images?\b/giu, "") : prompt;
  const matches = allRequested
    ? candidates.filter((candidate) => matchesFileType(fileTypePrompt, candidate.attachment))
    : named.length > 0
      ? named
      : candidates.filter((candidate) => matchesFileType(scopePrompt, candidate.attachment));

  const names = [...current, ...candidates.map(s => s.attachment.fileName)];
  const pool = matches.filter(s => matchesAttachmentVersion(prompt, s.attachment.fileName, s.attachment.versionNumber, names));
  if (pool.length === 0) {
    return {
      status: "not-found",
      references: [],
      candidates: [],
      reason: "У цьому чаті не знайдено попереднього вкладення потрібного типу або з указаною назвою.",
      omittedCount: 0,
    };
  }

  if (followUp && !named.length && !historical && !allRequested) {
    // An intervening turn can switch back to a named, older document.
    // Only a user message may establish that scope.
    let ordinal = messageOrdinal;
    for (let i = input.history.length - 1; i >= 0; i--) {
      const turn = input.history[i];
      if (!turn || turn.role !== "user") continue;
      const own = candidates.filter(source => source.messageOrdinal === ordinal);
      const active = own.length ? own : candidates.filter(source => source.messageOrdinal < ordinal &&
        filenameMentioned(turn.content ?? "", source.attachment.fileName));
      ordinal--;
      if (active.length) {
        const latestByName = new Map(active.map(source => [normalize(source.attachment.fileName), source]));
        const scoped = pool.filter(source => latestByName.get(normalize(source.attachment.fileName)) === source);
        if (scoped.length === 1) return { ...emptyResolution(), status: "resolved", references: scoped };
        break;
      }
    }
  }
  const latestMessageOrdinal = pool[pool.length - 1].messageOrdinal;
  const latestMessageCandidates = pool.filter((candidate) => candidate.messageOrdinal === latestMessageOrdinal);
  let selected: HistoricalAttachmentReference[];

  if (versions.length && versions.some(v => !pool.some(s => s.attachment.versionNumber === v)) && !current.length) {
    return { ...emptyResolution(), status: "not-found", reason: "Запитано недоступну версію вкладення." };
  }
  if (isAllRequest(prompt)) {
    selected = pool;
  } else if (named.length > 0) {
    const byName = new Map(pool.map(source => [normalize(source.attachment.fileName) + (versions.length ? "/" + source.attachment.attachmentVersionId : ""), source]));
    selected = [...byName.values()];
  } else if (requestsMultipleFileTypes(scopePrompt) && pool.length > 1) {
    return {
      status: "ambiguous",
      references: [],
      candidates: pool,
      reason: "Запит згадує кілька типів файлів, але не уточнює, чи всі вони мають бути взяті з попередніх повідомлень. Уточни, які саме історичні вкладення потрібно використати.",
      omittedCount: 0,
    };
  } else if (isFirstRequest(prompt)) {
    selected = [pool[0]];
  } else if (isSecondRequest(prompt)) {
    selected = pool.length >= 2 ? [pool[1]] : [];
  } else if (latestMessageCandidates.length === 1) {
    selected = latestMessageCandidates;
  } else {
    return {
      status: "ambiguous",
      references: [],
      candidates: latestMessageCandidates,
      reason: "У попередньому повідомленні є кілька вкладень, і запит не визначає, яке саме потрібно використати.",
      omittedCount: 0,
    };
  }

  if (selected.length === 0) {
    return {
      status: "not-found",
      references: [],
      candidates: [],
      reason: "У чаті немає вкладення з таким порядковим номером.",
      omittedCount: 0,
    };
  }

  // An explicit "all previous files" request is not silently cut to the
  // ordinary conversational shortlist. Keep the small default only for
  // non-comprehensive reference resolution; explicit limits remain honored.
  const defaultLimit = allRequested ? selected.length : MAX_REFERENCED_ATTACHMENTS;
  const safeMaxResults = Number.isFinite(input.maxResults)
    ? Math.max(1, Math.floor(input.maxResults as number))
    : Math.max(1, defaultLimit);
  const omittedCount = Math.max(0, selected.length - safeMaxResults);
  selected = selected.slice(0, safeMaxResults);

  return {
    status: "resolved",
    references: selected,
    candidates: [],
    reason: null,
    omittedCount,
  };
}

/** Detect complete comparison/review requests that require full-document coverage. */
export function isFullAttachmentComparisonRequest(prompt: string): boolean {
  const explicitComparison = /(?:порівня\p{L}*|зістав\p{L}*|compare)/iu.test(prompt);
  const reviewIntent = /(?:перевір\p{L}*|оцін\p{L}*|відповідн\p{L}*|review|verify|assess|check\s+against)/iu.test(prompt);
  const completeScope = /(?:кожн\p{L}*|усі|всі|повн\p{L}*|детальн\p{L}*|цілков\p{L}*|вимог\p{L}*|пункт\p{L}*|all|every|complete|entire|full|requirements?|criteria)/iu.test(prompt);
  return explicitComparison || (reviewIntent && completeScope);
}
