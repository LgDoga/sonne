import type { ModeOption, ResolvedMode, RouteResult } from "./modelRouting";
import { Channel, invoke } from "@tauri-apps/api/core";

export type ImageRef = { archiveEntryId?: string; referenceId: string; attachmentVersionId: string; versionNumber: number };
type ChatSnapshot = { taskId: string; traceId: string; sequence: number; content: string };
type ChatResult = {
  status: "completed" | "cancelled" | "failed";
  content: string;
  traceId: string;
  metrics?: { queueMs: number; elapsedMs: number; ttftMs: number | null };
};

export async function generateChat(
  input: { taskId: string; systemPrompt: string; thinking: boolean; images: ImageRef[]; fileScoped?: boolean; reportSources?: ImageRef[]; targetedRetrieval?: boolean },
  signal: AbortSignal, onSnapshot: (content: string) => void,
) {
  signal.throwIfAborted();
  const events = new Channel<ChatSnapshot>();
  let sequence = 0;
  let finished = false;
  events.onmessage = event => {
    if (finished || signal.aborted || event.taskId !== input.taskId || event.sequence <= sequence) return;
    sequence = event.sequence;
    onSnapshot(event.content);
  };
  const cancel = () => {
    void invoke("chat_cancel", { taskId: input.taskId }).catch(error => console.error("Chat cancellation failed", error));
  };
  signal.addEventListener("abort", cancel, { once: true });
  try {
    return await invoke<ChatResult>("chat_generate", { input, onEvent: events });
  } finally {
    finished = true;
    signal.removeEventListener("abort", cancel);
  }
}


export function prepareChat(input: {
  prompt: string; modeSetting: ModeOption; selectedModel: string; models: string[]; allowThinking: boolean;
}) {
  return invoke<{ resolvedMode: ResolvedMode; route: RouteResult | null; systemPrompt: string }>("chat_prepare", { input });
}
