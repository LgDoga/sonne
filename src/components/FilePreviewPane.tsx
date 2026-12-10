import { backendFilesEnabled, fileModel } from "../fileRuntime";
import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  EXTRACTOR_ID,
  EXTRACTOR_VERSION,
  loadStoredAttachment,
  readStoredAttachment,
} from "../fileReader";
import { createEmbeddings, OLLAMA_HOST } from "../ollamaClient";
import type { AttachmentReference } from "./FileAttachments";

interface DocumentSearchResult {
  chunkId: string;
  fileName: string;
  detectedFormat: string | null;
  content: string;
}

interface FilePreviewPaneProps {
  attachment: AttachmentReference;
  onClose: () => void;
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export default function FilePreviewPane({
  attachment,
  onClose,
}: FilePreviewPaneProps) {
  const [content, setContent] = useState("");
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<DocumentSearchResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState("");

  const searchRequest = useRef<AbortController | null>(null);
  useEffect(() => () => searchRequest.current?.abort(), [attachment.chatId, attachment.id]);

  async function searchDocuments() {
    const query = searchQuery.trim();
    if (!query || searching) return;

    const controller = new AbortController();
    searchRequest.current = controller;
    const { signal } = controller;
    setSearching(true);
    setSearchError("");
    setSearchResults([]);

    try {
      let queryEmbedding: number[] | null = null;
      try {
        const vectors = await backendFilesEnabled() ? await fileModel<number[][]>({ kind: "query", text: query }, signal) : await createEmbeddings(OLLAMA_HOST, [query], signal);
        const candidate = vectors[0];
        if (candidate?.length === 768 && candidate.every(Number.isFinite)) {
          queryEmbedding = candidate;
        } else {
          console.warn("[Sonne Preview] Некоректний embedding; виконую FTS5-пошук.");
        }
      } catch (cause) {
        console.warn("[Sonne Preview] Embedding недоступний; виконую FTS5-пошук:", cause);
      }
      signal.throwIfAborted();
      const results = await invoke<DocumentSearchResult[]>(
        "search_attachment_documents",
        {
          chatId: attachment.chatId,
          messageId: attachment.messageId,
          referenceId: attachment.id,
          attachmentVersionId: attachment.attachmentVersionId,
          versionNumber: attachment.versionNumber,
          extractor: EXTRACTOR_ID,
          extractorVersion: EXTRACTOR_VERSION,
          query,
          queryEmbedding,
          limit: 30,
        },
      );
      if (signal.aborted) return;
      setSearchResults(results);
      if (results.length === 0) setSearchError("Нічого не знайдено.");
    } catch (cause) {
      if (signal.aborted) return;
      setSearchError(
        cause instanceof Error ? cause.message : "Не вдалося виконати пошук.",
      );
    } finally {
      if (!signal.aborted) setSearching(false);
    }
  }

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    let objectUrl: string | null = null;

    setContent("");
    setImageUrl(null);
    setError("");
    setLoading(true);

    const input = {
      signal: controller.signal,
      id: attachment.id,
      chatId: attachment.chatId,
      attachmentVersionId: attachment.attachmentVersionId,
      versionNumber: attachment.versionNumber,
      fileName: attachment.fileName,
      mimeType: attachment.mimeType,
      originalSize: attachment.originalSize,
    };

    async function loadPreview() {
      try {
        const isImage =
          attachment.mimeType.toLowerCase().startsWith("image/") ||
          /\.(png|jpe?g|webp|gif|bmp|tiff?|avif|heic|heif)$/i.test(
            attachment.fileName,
          );

        if (isImage) {
          const file = await loadStoredAttachment(input);
          if (cancelled) return;
          objectUrl = URL.createObjectURL(file);
          setImageUrl(objectUrl);
        } else {
          const result = await readStoredAttachment(input);
          if (!cancelled) {
            setContent(
              result.content.trim()
                ? result.content
                : "Для цього файлу не вдалося отримати текстовий вміст.",
            );
          }
        }
      } catch (cause) {
        if (!cancelled) {
          setError(
            cause instanceof Error
              ? cause.message
              : "Не вдалося відкрити попередній перегляд файлу.",
          );
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    void loadPreview();

    return () => {
      cancelled = true;
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [
    attachment.id,
    attachment.chatId,
    attachment.fileName,
    attachment.mimeType,
    attachment.originalSize,
  ]);

  return (
    <aside className="file-preview-pane" aria-label="Попередній перегляд файлу">
      <div className="file-preview-header">
        <span className="file-preview-title" title={attachment.fileName}>
          {attachment.fileName}
        </span>
        <button
          type="button"
          className="file-preview-close"
          onClick={onClose}
          aria-label="Закрити попередній перегляд"
          title="Закрити"
        >
          ×
        </button>
      </div>
      <div className="file-preview-meta">
        {attachment.mimeType || "Невідомий формат"} · {formatSize(attachment.originalSize)}
      </div>
      <form
        className="file-preview-search"
        onSubmit={(event) => {
          event.preventDefault();
          void searchDocuments();
        }}
      >
        <input
          type="search"
          value={searchQuery}
          onChange={(event) => setSearchQuery(event.target.value)}
          placeholder="Пошук у цьому файлі…"
          aria-label="Пошук у цьому файлі"
          maxLength={512}
        />
        <button type="submit" disabled={searching || !searchQuery.trim()}>
          {searching ? "…" : "Знайти"}
        </button>
      </form>
      {(searchResults.length > 0 || searchError) && (
        <div className="file-preview-search-results" aria-live="polite">
          {searchError && <p className="file-preview-message">{searchError}</p>}
          {searchResults.map((result) => (
            <article className="file-preview-search-result" key={result.chunkId}>
              <strong title={result.fileName}>{result.fileName}</strong>
              <p>{result.content}</p>
            </article>
          ))}
        </div>
      )}
      <div className="file-preview-content">
        {loading ? (
          <p className="file-preview-message">Завантаження попереднього перегляду…</p>
        ) : error ? (
          <p className="file-preview-message" role="alert">{error}</p>
        ) : imageUrl ? (
          <img src={imageUrl} alt={attachment.fileName} />
        ) : (
          <pre>{content}</pre>
        )}
      </div>
    </aside>
  );
}
