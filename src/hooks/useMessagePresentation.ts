import { useEffect } from "react";
import { copyText } from "../clipboard";
import "prismjs";

const Prism = (
  globalThis as unknown as {
    Prism?: {
      languages?: Record<string, unknown>;
      highlight?: (code: string, grammar: unknown, lang: string) => string;
    };
  }
).Prism;

export function highlightCode(code: string, lang: string): string {
  const normalized =
    lang === "html" || lang === "xml" || lang === "svg"
      ? "markup"
      : lang === "js"
        ? "javascript"
        : lang === "ts"
          ? "typescript"
          : lang === "py"
            ? "python"
            : lang;

  const grammar = Prism?.languages?.[normalized];

  if (grammar && typeof Prism?.highlight === "function") {
    return Prism.highlight(code, grammar, normalized);
  }

  return code
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

export function useMessagePresentation() {
  useEffect(() => {
    void Promise.all([
      import("prismjs/components/prism-markup"),
      import("prismjs/components/prism-css"),
      import("prismjs/components/prism-javascript"),
      import("prismjs/components/prism-json"),
      import("prismjs/components/prism-typescript"),
      import("prismjs/components/prism-java"),
      import("prismjs/components/prism-c"),
      import("prismjs/components/prism-python"),
    ]).catch(() => {
      // Some Prism languages may fail to load.
    });
  }, []);
  async function handleCopy(content: string) {
    try {
      await copyText(content);
    } catch (error) {
      console.error("[Sonne] Не вдалося скопіювати повідомлення:", error);
    }
  }
  return { highlightCode, handleCopy };
}
