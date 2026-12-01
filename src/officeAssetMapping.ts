const INDEX_MAX_SECTIONS = 9_000;

/**
 * Resolves each attachment occurrence to its corresponding AST section.
 * Names are not unique in Office documents, so each occurrence is consumed
 * in document order rather than collapsed into a single name -> section map.
 */
export function createAstAssetSectionResolver(ast: unknown): (attachmentName: string) => string | null {
  const occurrences = new Map<string, string[]>();
  const root = ast as Record<string, unknown>;
  const content = Array.isArray(root?.content) ? root.content : [];
  let generatedKey = 0;
  let visited = 1;

  const visit = (value: unknown, depth: number): void => {
    if (visited >= INDEX_MAX_SECTIONS || depth > 32) return;
    if (Array.isArray(value)) {
      for (const item of value) {
        visit(item, depth + 1);
        if (visited >= INDEX_MAX_SECTIONS) break;
      }
      return;
    }
    if (!value || typeof value !== "object") return;

    const node = value as Record<string, unknown>;
    const key = `ast-${generatedKey++}`;
    visited++;
    const metadata = node.metadata && typeof node.metadata === "object" && !Array.isArray(node.metadata)
      ? node.metadata as Record<string, unknown>
      : {};
    const attachmentName = typeof metadata.attachmentName === "string"
      ? metadata.attachmentName
      : typeof node.attachmentName === "string" ? node.attachmentName : null;

    if (attachmentName) {
      const keys = occurrences.get(attachmentName) ?? [];
      keys.push(key);
      occurrences.set(attachmentName, keys);
    }
    if (node.children !== undefined) visit(node.children, depth + 1);
  };

  visit(content, 0);
  const indexes = new Map<string, number>();
  return (attachmentName: string): string | null => {
    const index = indexes.get(attachmentName) ?? 0;
    indexes.set(attachmentName, index + 1);
    return occurrences.get(attachmentName)?.[index] ?? null;
  };
}
