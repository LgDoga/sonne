import { estimateMessageTokens, estimateTokens } from "./contextManager.ts";

/**
 * Split text into bounded pieces without dropping characters or splitting a
 * UTF-16 surrogate pair. Preferred boundaries are paragraphs, lines, and
 * whitespace; a hard boundary is used only when a single run is too long.
 */
export function splitTextIntoTokenBoundedChunks(
  text: string,
  maxTokens: number,
): string[] {
  if (!text) return [];
  if (!Number.isFinite(maxTokens) || maxTokens < 1) {
    throw new Error("Text chunk token budget must be at least one token.");
  }

  const chunks: string[] = [];
  let start = 0;

  const safeEnd = (position: number): number => {
    let end = Math.max(start, Math.min(position, text.length));
    if (end > start && end < text.length) {
      const previous = text.charCodeAt(end - 1);
      const next = text.charCodeAt(end);
      if (previous >= 0xd800 && previous <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) {
        end -= 1;
      }
    }
    return end;
  };

  while (start < text.length) {
    if (estimateTokens(text.slice(start)) <= maxTokens) {
      chunks.push(text.slice(start));
      break;
    }

    let low = start + 1;
    let high = text.length;
    let best = start;

    while (low <= high) {
      const middle = Math.floor((low + high) / 2);
      const end = safeEnd(middle);
      if (end > start && estimateTokens(text.slice(start, end)) <= maxTokens) {
        best = end;
        low = middle + 1;
      } else {
        high = middle - 1;
      }
    }

    if (best <= start) {
      throw new Error("A single text character exceeds the configured token budget.");
    }

    const minimumBoundary = start + Math.floor((best - start) * 0.65);
    const candidates = [
      text.lastIndexOf("\n\n", best - 1) + 2,
      text.lastIndexOf("\n", best - 1) + 1,
      text.lastIndexOf(" ", best - 1) + 1,
      text.lastIndexOf("\t", best - 1) + 1,
    ].filter((position) => position >= minimumBoundary && position <= best);
    const boundary = candidates.length > 0 ? Math.max(...candidates) : best;
    const end = safeEnd(boundary);

    if (end <= start || estimateTokens(text.slice(start, end)) > maxTokens) {
      throw new Error("Unable to split text within the requested token budget.");
    }

    chunks.push(text.slice(start, end));
    start = end;
  }

  if (chunks.join("") !== text) {
    throw new Error("Token-bounded text splitting did not preserve the source content.");
  }

  return chunks;
}

/**
 * Greedily pack ordered items into deterministic prompt groups. The renderer
 * must include all fixed prompt text and separators so the estimator checks
 * the same user-message shape that will be sent to the model.
 */
export function packItemsByEstimatedTokens<T>(
  items: readonly T[],
  maxUserMessageTokens: number,
  render: (group: readonly T[]) => string,
  maxItemsPerGroup = Number.POSITIVE_INFINITY,
): T[][] {
  if (!Number.isFinite(maxUserMessageTokens) || maxUserMessageTokens < 1) {
    throw new Error("Prompt token budget must be at least one token.");
  }
  if (!Number.isFinite(maxItemsPerGroup) && maxItemsPerGroup !== Number.POSITIVE_INFINITY) {
    throw new Error("Maximum group size must be a positive number.");
  }
  if (maxItemsPerGroup < 1) {
    throw new Error("Maximum group size must be at least one item.");
  }

  const groups: T[][] = [];
  let current: T[] = [];

  const fits = (group: readonly T[]) =>
    estimateMessageTokens({ content: render(group) }) <= maxUserMessageTokens;

  for (const item of items) {
    const candidate = [...current, item];
    if (candidate.length <= maxItemsPerGroup && fits(candidate)) {
      current = candidate;
      continue;
    }

    if (current.length > 0) {
      groups.push(current);
      current = [];
    }

    if (!fits([item])) {
      throw new Error("A single document summary part exceeds the model input budget.");
    }
    current = [item];
  }

  if (current.length > 0) groups.push(current);
  return groups;
}

/** Detect a truncated model response across Ollama versions. */
export function reachedSummaryOutputLimit(
  doneReason: string | undefined,
  evalCount: number | undefined,
  maxOutputTokens: number,
): boolean {
  if (doneReason === "length" || doneReason === "max_tokens") return true;
  return !doneReason &&
    typeof evalCount === "number" &&
    Number.isFinite(evalCount) &&
    evalCount >= maxOutputTokens;
}
