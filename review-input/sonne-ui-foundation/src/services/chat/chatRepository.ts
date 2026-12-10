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

export async function loadChatConversation(chat: ChatSummary): Promise<ChatConversation> {
  const [storedMessages, composerAttachments] = await Promise.all([
    invoke<Omit<StoredChatMessage, "attachments">[]>("list_messages", {
      chatId: chat.id,
    }),
    invoke<AttachmentReference[]>("list_composer_attachments", {
      chatId: chat.id,
    }),
  ]);

  const messages = await Promise.all(
    storedMessages.map(async (message): Promise<StoredChatMessage> => ({
      ...message,
      attachments: message.role === "system"
        ? []
        : await invoke<AttachmentReference[]>("list_message_attachments", {
            messageId: message.id,
          }),
    })),
  );

  return {
    chat,
    messages,
    composerAttachments,
  };
}
