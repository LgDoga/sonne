import { backendFilesEnabled } from "../fileRuntime";
import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import ArchiveBrowser, { type ArchiveContextItem } from "./ArchiveBrowser";
import { processStoredAttachment, retryStoredAttachmentEmbeddings } from "../fileReader";

export interface AttachmentReference {
  id: string;
  chatId: string;
  messageId: string | null;
  attachmentVersionId: string;
  attachmentId: string;
  versionNumber: number;
  fileName: string;
  extension: string;
  mimeType: string;
  blobSha256: string;
  originalSize: number;
  position: number;
  purpose: string;
  createdAt: string;
}

interface FileAttachmentsProps {
  chatId: string;
  attachments: AttachmentReference[];
  onAttachmentsChange: (attachments: AttachmentReference[]) => void;
  onArchiveContent: (item: ArchiveContextItem) => void;
  onPreviewAttachment: (attachment: AttachmentReference) => void;
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export default function FileAttachments({
  chatId,
  attachments,
  onAttachmentsChange,
  onArchiveContent,
  onPreviewAttachment,
}: FileAttachmentsProps) {
  const [isDragging, setIsDragging] = useState(false);
  const [error, setError] = useState("");
  const [isImporting, setIsImporting] = useState(false);
  const importInProgress = useRef(false);
  const [archiveReferenceId, setArchiveReferenceId] = useState<string | null>(null);

  const viewedArchive = attachments.find(a => a.id === archiveReferenceId);
  const processingReferences = useRef(new Set<string>());

  const [processingStatus, setProcessingStatus] = useState<Record<string, "processing" | "failed" | "embedding-failed" | "completed">>({});
  const [processingDetails, setProcessingDetails] = useState<Record<string, string>>({});

  const activeFiles = useRef(new Map<string, AbortController>());
  useEffect(() => () => {
    for (const controller of activeFiles.current.values()) controller.abort();
    activeFiles.current.clear();
    processingReferences.current.clear();
  }, []);

  useEffect(() => {
    const currentIds = new Set(attachments.map(a => a.id));
    for (const [id, controller] of activeFiles.current) {
      if (!currentIds.has(id)) {
        controller.abort(); activeFiles.current.delete(id); processingReferences.current.delete(id);
      }
    }
    const pending = attachments.filter((attachment) => {
      if (processingReferences.current.has(attachment.id)) return false;

      processingReferences.current.add(attachment.id);
      return true;
    });

    for (const attachment of pending) {
      const controller = new AbortController();
      activeFiles.current.set(attachment.id, controller);
      setProcessingStatus((current) => ({
        ...current,
        [attachment.id]: "processing",
      }));

      void processStoredAttachment({
        id: attachment.id,
        signal: controller.signal,
        chatId: attachment.chatId || chatId,
        attachmentVersionId: attachment.attachmentVersionId,
        versionNumber: attachment.versionNumber,
        fileName: attachment.fileName,
        mimeType: attachment.mimeType,
        originalSize: attachment.originalSize,
        onProgress: (message) => {
          if (controller.signal.aborted) return;
          setProcessingDetails((current) => ({ ...current, [attachment.id]: message }));
          if (message.startsWith("Текст і повнотекстовий пошук доступні; семантичний індекс відкладено:")) {
            processingReferences.current.delete(attachment.id);
            setProcessingStatus((current) => ({ ...current, [attachment.id]: "embedding-failed" }));
          }
        },
      })
        .then(async () => {
          if (controller.signal.aborted) return;
          setProcessingDetails((current) => {
            if (current[attachment.id]?.startsWith("Текст і повнотекстовий пошук доступні; семантичний індекс відкладено:")) {
              return current;
            }
            const next = { ...current };
            delete next[attachment.id];
            return next;
          });
          setProcessingStatus((current) => ({
            ...current,
            [attachment.id]: current[attachment.id] === "embedding-failed" ? "embedding-failed" : "completed",
          }));
          // The composer owns optional indexing until promotion, removal or unmount.
          // Sending the attachment releases this consumer before interactive inference.
          if (await backendFilesEnabled() && !controller.signal.aborted) {
            try {
              await retryStoredAttachmentEmbeddings({
                ...attachment, chatId: attachment.chatId || chatId, signal: controller.signal,
              });
            } catch {
              if (controller.signal.aborted) return;
              processingReferences.current.delete(attachment.id);
              setProcessingStatus(current => ({ ...current, [attachment.id]: "embedding-failed" }));
            }
          }
        })
        .catch((cause) => {
          if (controller.signal.aborted) return;
          processingReferences.current.delete(attachment.id);

          setProcessingDetails((current) => {
            const next = { ...current };
            delete next[attachment.id];
            return next;
          });
          setProcessingStatus((current) => ({
            ...current,
            [attachment.id]: "failed",
          }));

          const message =
            cause instanceof Error
              ? cause.message
              : "Не вдалося обробити вкладення.";
          setError(`${attachment.fileName}: ${message}`);
        });
    }
  }, [attachments, chatId]);

  const editingAttachments = attachments.some(item => item.purpose === "message");
  useEffect(() => {
    let disposed = false;
    let snapshot = 0;
    let unlistenDrop: (() => void) | undefined;
    let unlistenImported: (() => void) | undefined;
    async function refreshComposer() {
      const request = ++snapshot;
      try {
        const current = await invoke<AttachmentReference[]>("list_composer_attachments", { chatId });
        if (!disposed && request === snapshot) onAttachmentsChange(current);
      } catch {
        if (!disposed) setError("Не вдалося оновити вкладення цієї розмови.");
      }
    }

    async function setupListeners() {
      const importedListener = await listen<AttachmentReference[]>(
        "attachments-imported",
        (event) => {
          if (disposed || event.payload.some(item => item.chatId !== chatId)) return;
          // An empty native event has no owner. Read only this chat's composer.
          if (!event.payload.length && !importInProgress.current) return;
          void refreshComposer();
          setError("");
          setIsImporting(false);
          importInProgress.current = false;
        },
      );
      if (disposed) { importedListener(); return; }
      unlistenImported = importedListener;

      const dropListener = await getCurrentWebview().onDragDropEvent(
        (event) => {
          if (disposed) return;

          switch (event.payload.type) {
            case "enter":
            case "over":
              setIsDragging(true);
              break;

            case "leave":
              setIsDragging(false);
              break;

            case "drop": {
              setIsDragging(false);
              const paths = event.payload.paths;

              if (paths.length > 0) {
                void importPaths(paths);
              }
              break;
            }
          }
        },
      );

      if (disposed) {
        dropListener();
        return;
      }

      unlistenDrop = dropListener;
      if (!editingAttachments) void refreshComposer();
    }

    void setupListeners().catch((cause) => {
      if (!disposed) {
        setError(
          cause instanceof Error
            ? cause.message
            : "Не вдалося підключити обробники вкладень.",
        );
      }
    });

    return () => {
      disposed = true;
      unlistenImported?.();
      unlistenDrop?.();
    };
  }, [chatId, editingAttachments, onAttachmentsChange]);
  async function retryAttachment(attachment: AttachmentReference) {
    if (processingReferences.current.has(attachment.id)) return;

    const retryingEmbedding = processingStatus[attachment.id] === "embedding-failed";
    processingReferences.current.add(attachment.id);
    setError("");
    setProcessingStatus((current) => ({ ...current, [attachment.id]: "processing" }));

    const controller = new AbortController();
    activeFiles.current.set(attachment.id, controller);
    const input = {
      signal: controller.signal,
      id: attachment.id,
      chatId: attachment.chatId || chatId,
      attachmentVersionId: attachment.attachmentVersionId,
      versionNumber: attachment.versionNumber,
      fileName: attachment.fileName,
      mimeType: attachment.mimeType,
      originalSize: attachment.originalSize,
      onProgress: (message: string) => {
        setProcessingDetails((current) => ({ ...current, [attachment.id]: message }));
        if (message.startsWith("Текст і повнотекстовий пошук доступні; семантичний індекс відкладено:")) {
          processingReferences.current.delete(attachment.id);
          setProcessingStatus((current) => ({ ...current, [attachment.id]: "embedding-failed" }));
        }
      },
    };

    try {
      if (retryingEmbedding) {
        await retryStoredAttachmentEmbeddings(input);
      } else {
        await processStoredAttachment(input);
      }

      setProcessingDetails((current) => {
        if (current[attachment.id]?.startsWith("Текст і повнотекстовий пошук доступні; семантичний індекс відкладено:")) {
          return current;
        }
        const next = { ...current };
        delete next[attachment.id];
        return next;
      });
      setProcessingStatus((current) => ({
        ...current,
        [attachment.id]: current[attachment.id] === "embedding-failed" ? "embedding-failed" : "completed",
      }));
      processingReferences.current.delete(attachment.id);
    } catch (cause) {
      if (controller.signal.aborted) return;
      processingReferences.current.delete(attachment.id);
      setProcessingDetails((current) => {
        const next = { ...current };
        delete next[attachment.id];
        return next;
      });
      setProcessingStatus((current) => ({
        ...current,
        [attachment.id]: retryingEmbedding ? "embedding-failed" : "failed",
      }));

      const message = cause instanceof Error
        ? cause.message
        : retryingEmbedding
          ? "Не вдалося повторно створити семантичний індекс."
          : "Не вдалося повторно обробити вкладення.";
      setError(`${attachment.fileName}: ${message}`);
    }
  }

  async function importPaths(paths: string[]) {
    if (importInProgress.current || paths.length === 0) return;

    importInProgress.current = true;
    setIsImporting(true);
    setError("");

    try {
      await invoke("import_files", { chatId, paths });
    } catch (cause) {
      importInProgress.current = false;
      setIsImporting(false);
      setError(
        cause instanceof Error ? cause.message : "Не вдалося імпортувати файли.",
      );
    }
  }

  async function openFileDialog() {
    if (importInProgress.current) return;

    setError("");

    try {
      await invoke("import_attachments", { chatId });
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "Не вдалося відкрити діалог вибору файлів.",
      );
    }
  }

  async function removeAttachment(referenceId: string) {
    setError("");

    try {
      await invoke("remove_attachment_reference", {
        referenceId,
      });

      const updated = await invoke<AttachmentReference[]>(
        "list_composer_attachments",
        { chatId },
      );

      onAttachmentsChange(updated);
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "Не вдалося видалити вкладення.",
      );
    }
  }

  return (
    <div className={`file-attachments ${isDragging ? "is-dragging" : ""}`}>
      <button
        type="button"
        className="file-attach-btn"
        onClick={() => void openFileDialog()}
        disabled={isImporting}
        title="Додати файли"
      >
        <span aria-hidden="true">＋</span> Додати файли
      </button>

      {attachments.length > 0 && (
        <div className="file-attachments-list">
          {attachments.map((attachment) => (
            <div className="file-attachment" key={attachment.id}>
              <div className="file-attachment-preview">
                <span className="file-attachment-name">
                  {attachment.fileName}
                </span>
                <span className="file-attachment-size">
                  {formatFileSize(attachment.originalSize)}
                </span>
                {(processingStatus[attachment.id] === "processing" || processingDetails[attachment.id]) && (
                  <span className="file-attachments-status">
                    {processingDetails[attachment.id] || "Обробка..."}
                  </span>
                )}
                {(processingStatus[attachment.id] === "failed" || processingStatus[attachment.id] === "embedding-failed") && (
                  <>
                    <span className="file-attachments-error">
                      {processingStatus[attachment.id] === "embedding-failed" ? "Помилка семантичної індексації" : "Помилка обробки"}
                    </span>
                    <button
                      type="button"
                      className="file-attachment-open"
                      onClick={() => void retryAttachment(attachment)}
                    >
                      {processingStatus[attachment.id] === "embedding-failed" ? "Повторити індексацію" : "Повторити"}
                    </button>
                  </>
                )}

                {!/\.(zip|tar|gz|tgz)$/i.test(attachment.fileName) && (
                  <button
                    type="button"
                    className="file-attachment-open"
                    onClick={() => onPreviewAttachment(attachment)}
                    title="Попередній перегляд файлу"
                    aria-label={`Переглянути ${attachment.fileName}`}
                  >
                    Переглянути
                  </button>
                )}
                {/\.(zip|tar|gz|tgz)$/i.test(attachment.fileName) && (
                  <button
                    type="button"
                    className="file-attachment-open"
                    onClick={() => setArchiveReferenceId(attachment.id)}
                    title="Переглянути вміст архіву"
                    aria-label={`Переглянути архів ${attachment.fileName}`}
                  >
                    Переглянути
                  </button>
                )}
              </div>

              <button
                type="button"
                className="file-attachment-remove"
                onClick={() => void removeAttachment(attachment.id)}
                aria-label={`Видалити ${attachment.fileName}`}
                title="Видалити файл"
              >
                ×
              </button>
            </div>
          ))}
        </div>
      )}

      {archiveReferenceId && viewedArchive && (
        <ArchiveBrowser
          key={`${chatId}:${archiveReferenceId}`}
          chatId={chatId}
          referenceId={archiveReferenceId}
          attachmentVersionId={viewedArchive.attachmentVersionId}
          versionNumber={viewedArchive.versionNumber}
          onClose={() => setArchiveReferenceId(null)}
    onAddToContext={onArchiveContent}
        />
      )}

      {isImporting && (
        <div className="file-attachments-status">Імпорт файлів...</div>
      )}

      {error && (
        <div className="file-attachments-error" role="alert">
          {error}
        </div>
      )}

      {isDragging && (
        <div className="file-drop-overlay">
          Відпусти файли, щоб додати їх
        </div>
      )}
    </div>
  );
}
