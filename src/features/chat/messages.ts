import type { ChatMessage } from "../../components/ChatMessage";
import type { ChatConversation } from "../../services/chat/chatRepository";
import type { ResolvedMode } from "../../modelRouting";
import type { GenerationSessionSnapshot } from "../../generation/GenerationManager";

export function toChatMessages(conversation: ChatConversation): ChatMessage[] {
  return conversation.messages
    .filter((message) => message.role !== "system")
    .map((message) => ({
      dbId: message.id,
      role: message.role as "user" | "assistant",
      content: message.content,
      promptContent: message.promptContent ?? undefined,
      modelUsed: message.modelUsed ?? undefined,
      modeUsed: (message.modeUsed ?? undefined) as ResolvedMode | undefined,
      attachments: message.attachments,
      timestamp: new Date(message.createdAt).toLocaleTimeString("uk-UA", {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      }),
      includeInHistory: true,
    }));
}

export function applyGenerationPatches(messages: ChatMessage[], patches: readonly GenerationSessionSnapshot[]): ChatMessage[] {
  return patches.reduce((current, session) => current.map((message) => {
    if (message.dbId === session.taskId || message.id === session.uiId) {
      return { ...message, ...session.messagePatch };
    }
    if (
      session.messagePatch.includeInHistory === true &&
      message.role === "user" &&
      message.turnId === session.uiId
    ) {
      return { ...message, includeInHistory: true };
    }
    return message;
  }), messages);
}
