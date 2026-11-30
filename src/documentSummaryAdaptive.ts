export class SummaryOutputLimitError extends Error {
  constructor(message = "The model truncated its summary output.") {
    super(message);
    this.name = "SummaryOutputLimitError";
  }
}

const MAX_ADAPTIVE_DEPTH = 24;
const MAX_ADAPTIVE_OUTPUT_PARTS = 256;

/**
 * Generate a full-coverage summary. A truncated call is retried with half of
 * its input; a single oversized item is split by the caller. Results remain
 * separate so callers can either persist a bounded composite or continue
 * reducing them at a later hierarchy level.
 */
export async function generateAdaptiveSummaryParts<T>(
  items: readonly T[],
  render: (group: readonly T[]) => string,
  generate: (prompt: string) => Promise<string>,
  splitSingleItem: (item: T) => T[],
  depth = 0,
): Promise<string[]> {
  if (items.length === 0) {
    throw new Error("Cannot summarize an empty adaptive group.");
  }

  try {
    const result = (await generate(render(items))).trim();
    if (!result) throw new Error("The model returned an empty summary.");
    return [result];
  } catch (error) {
    if (!(error instanceof SummaryOutputLimitError)) throw error;
    if (depth >= MAX_ADAPTIVE_DEPTH) {
      throw new Error("Adaptive summary retry reached its maximum split depth.", { cause: error });
    }

    let smaller: T[];
    if (items.length === 1) {
      smaller = splitSingleItem(items[0]);
      if (smaller.length < 2) {
        throw new Error("A truncated summary input could not be split any further.", { cause: error });
      }
    } else {
      const midpoint = Math.floor(items.length / 2);
      smaller = [...items];
      const left = await generateAdaptiveSummaryParts(
        items.slice(0, midpoint), render, generate, splitSingleItem, depth + 1,
      );
      const right = await generateAdaptiveSummaryParts(
        items.slice(midpoint), render, generate, splitSingleItem, depth + 1,
      );
      const combined = [...left, ...right];
      if (combined.length > MAX_ADAPTIVE_OUTPUT_PARTS) {
        throw new Error("Adaptive summary produced too many continuation parts.", { cause: error });
      }
      return combined;
    }

    const midpoint = Math.floor(smaller.length / 2);
    if (midpoint < 1 || midpoint >= smaller.length) {
      throw new Error("Adaptive summary split did not make progress.", { cause: error });
    }
    const left = await generateAdaptiveSummaryParts(
      smaller.slice(0, midpoint), render, generate, splitSingleItem, depth + 1,
    );
    const right = await generateAdaptiveSummaryParts(
      smaller.slice(midpoint), render, generate, splitSingleItem, depth + 1,
    );
    const combined = [...left, ...right];
    if (combined.length > MAX_ADAPTIVE_OUTPUT_PARTS) {
      throw new Error("Adaptive summary produced too many continuation parts.", { cause: error });
    }
    return combined;
  }
}

export async function generateAdaptiveSummary<T>(
  items: readonly T[],
  render: (group: readonly T[]) => string,
  generate: (prompt: string) => Promise<string>,
  splitSingleItem: (item: T) => T[],
): Promise<string> {
  const parts = await generateAdaptiveSummaryParts(
    items, render, generate, splitSingleItem,
  );
  return parts.length === 1
    ? parts[0]
    : parts.map((part, index) =>
        `### Продовження резюме ${index + 1}/${parts.length}\n\n${part}`,
      ).join("\n\n");
}
