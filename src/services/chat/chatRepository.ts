import type { ResolvedMode } from "../../modelRouting";
import { invoke } from "@tauri-apps/api/core";
import type { AttachmentReference } from "../../components/FileAttachments";

export interface ChatSummary {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
}

export interface StoredChatMessage {
  id: string;
  chatId: string;
  role: "user" | "assistant" | "system";
  content: string;
  promptContent: string | null;
  modelUsed: string | null;
  modeUsed: string | null;
  createdAt: number;
  attachments: AttachmentReference[];
}

export interface ChatConversation {
  chat: ChatSummary;
  messages: StoredChatMessage[];
  composerAttachments: AttachmentReference[];
}

export async function listChatSummaries(): Promise<ChatSummary[]> {
  return invoke<ChatSummary[]>("list_chats");
}

export async function createChat(title = "Новий чат"): Promise<ChatSummary> {
  return invoke<ChatSummary>("create_chat", { title });
}

export async function loadChatConversation(chat: ChatSummary, signal?: AbortSignal): Promise<ChatConversation> {
  signal?.throwIfAborted();
  const [storedMessages, composerAttachments] = await Promise.all([
    invoke<Omit<StoredChatMessage, "attachments">[]>("list_messages", {
      chatId: chat.id,
    }),
    invoke<AttachmentReference[]>("list_composer_attachments", {
      chatId: chat.id,
    }),
  ]);

  signal?.throwIfAborted();
  if (storedMessages.some(message => message.chatId !== chat.id) ||
      composerAttachments.some(item => item.chatId !== chat.id || item.purpose !== "composer")) {
    throw new Error("Не вдалося підтвердити належність даних розмові.");
  }

  const messages: StoredChatMessage[] = [];
  for (let start = 0; start < storedMessages.length; start += 16) {
    const batch = await Promise.all(storedMessages.slice(start, start + 16).map(async message => {
      const attachments = message.role !== "system" ? await invoke<AttachmentReference[]>(
        "list_message_attachments", { messageId: message.id },
      ) : [];
      if (attachments.some(item => item.chatId !== chat.id || item.messageId !== message.id || item.purpose !== "message")) {
        throw new Error("Не вдалося підтвердити належність вкладення повідомленню.");
      }
      return { ...message, attachments };
    }));
    signal?.throwIfAborted();
    messages.push(...batch);
  }

  return {
    chat,
    messages,
    composerAttachments,
  };
}

export function startTurn(input: {
  chatId: string;
  rewindMessageId: string | null;
  userContent: string;
  promptContent: string;
  assistantContent: string;
  assistantModel: string | null;
  assistantMode: ResolvedMode;
}) {
  return invoke<{
    userMessage: { id: string };
    assistantMessage: { id: string };
    attachments: AttachmentReference[];
  }>("start_turn", input);
}

export function persistTurnPrompt(messageId: string, content: string, promptContent: string, modeUsed: ResolvedMode) {
  return invoke<void>("update_message", { messageId, content, promptContent, modelUsed: null, modeUsed });
}
