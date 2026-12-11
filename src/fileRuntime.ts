import { Channel, invoke } from "@tauri-apps/api/core";

export let EXTRACTOR_VERSION = "officeparser-8.9.0_tesseract-7.0.0_assets-v6-occurrence-abort";
let schema: Promise<boolean> | undefined;

export function backendFilesEnabled(): Promise<boolean> {
  return schema ??= invoke<number>("files_schema").then(version => {
    if (version === 9) EXTRACTOR_VERSION = "file-v2-office8.9-pdf6.5-text1";
    else if (version !== 8) throw new Error("Непідтримувана версія сховища файлів");
    return version === 9;
  }).catch(error => { schema = undefined; throw error; });
}

type Attachment = {
  id: string; chatId: string; attachmentVersionId: string; versionNumber: number;
  archiveEntryId?: string; signal?: AbortSignal; onProgress?: (message: string) => void;
};
export function fileIdentity(a: Attachment) {
  return { archiveEntryId: a.archiveEntryId, chatId: a.chatId, referenceId: a.id, attachmentVersionId: a.attachmentVersionId, versionNumber: a.versionNumber };
}

type Stage = "extraction" | "ocr" | "vision" | "vectorIndex";
interface Status { status: string; processed: number; expected?: number; error?: string; documentId: string }
export function fileFailure(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  if (/database is (?:locked|busy)|SQLITE_BUSY/i.test(message)) return "Сховище зайняте іншим записом. Повторіть запит.";
  if (/password|encrypted/i.test(message)) return "Файл захищено паролем.";
  if (/timeout|timed out|deadline/i.test(message)) return "Час очікування локального обробника вичерпано.";
  if (/unsupported|unknown format/i.test(message)) return "Цей формат файла не підтримується для вибраної операції.";
  if (/archive inventory/i.test(message)) return "Індекс архіву недоступний. Перевірте статус імпорту архіву.";
  if (/ollama|fetch failed/i.test(message)) return "Локальна модель недоступна. Перевірте стан Ollama.";
  if (/^[А-ЯІЇЄҐа-яіїєґ]/u.test(message)) return message;
  return "Не вдалося завершити локальну обробку. Повторіть запит.";
}

function pause(signal?: AbortSignal) {
  signal?.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => { signal?.removeEventListener("abort", abort); resolve(); }, 350);
    const abort = () => { clearTimeout(timer); reject(signal?.reason); };
    signal?.addEventListener("abort", abort, { once: true });
  });
}

export async function fileStage(a: Attachment, stage: Stage, priority: "required" | "background" = "required") {
  const identity = fileIdentity(a);
  const consumer = crypto.randomUUID();
  let taskId: string | undefined;
  try {
    for (;;) {
      a.signal?.throwIfAborted();
      if (!taskId) {
        const start = await invoke<{ taskId?: string; completed?: boolean; documentId?: string; waiting?: boolean }>(
          "files_start", { identity, stage, priority, consumer });
        taskId = start.taskId;
        a.signal?.throwIfAborted();
        if (start.completed && start.documentId) return start.documentId;
        if (start.waiting) { await pause(a.signal); continue; }
        if (!taskId) throw new Error("Не отримано ідентифікатор завдання файлу");
      }
      const state = await invoke<Status>("files_status", { identity, stage });
      if (state.status === "completed") return state.documentId;
      if (!["queued", "running", "pending"].includes(state.status)) {
        throw new Error(fileFailure(state.error || state.status));
      }
      a.onProgress?.(`${stage} · ${state.processed}/${state.expected ?? "?"}`);
      await pause(a.signal);
    }
  } finally {
    if (taskId) await invoke("files_detach", { taskId, consumer });
  }
}

export async function fileModel<T>(input: Record<string, unknown>, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const taskId = crypto.randomUUID();
  const started = new Channel<void>();
  let queued = false;
  const abort = () => {
    if (queued) void invoke("files_cancel_model", { taskId }).catch(console.warn);
  };
  started.onmessage = () => { queued = true; if (signal?.aborted) abort(); };
  signal?.addEventListener("abort", abort, { once: true });
  try {
    const result = await invoke<T>("files_model", { input: { ...input, taskId }, started });
    signal?.throwIfAborted();
    return result;
  } finally { signal?.removeEventListener("abort", abort); }
}

export async function fileTextForChat(attachment: Attachment, allowPartialOcr = false) {
  try { await fileStage(attachment, "extraction"); }
  catch (error) {
    attachment.signal?.throwIfAborted();
    if (!allowPartialOcr) throw error;
    const extraction = await invoke<Status>("files_status", { identity: fileIdentity(attachment), stage: "extraction" });
    if (extraction.status !== "failed" && extraction.status !== "unsupported") throw error;
    return { needsOcr: false, hasVisuals: false, incompleteExtraction: true };
  }
  const state = await invoke<{ needsOcr?: boolean; hasVisuals?: boolean }>("files_status", { identity: fileIdentity(attachment), stage: "extraction" });
  if (state.needsOcr) {
    try { await fileStage(attachment, "ocr"); }
    catch (error) {
      attachment.signal?.throwIfAborted();
      if (!allowPartialOcr) throw error;
      // Committed page observations remain available. The native report includes the stage outcome.
    }
  }
  return state;
}
