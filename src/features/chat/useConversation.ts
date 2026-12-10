import { useGenerationView } from "../generation/useGenerationView";
import { useCallback, useEffect, useRef, useState } from "react";
import { type AttachmentReference } from "../../components/FileAttachments";
import { type ArchiveContextItem } from "../../components/ArchiveBrowser";
import { type ChatMessage } from "../../components/ChatMessage";
import { createChat, listChatSummaries, loadChatConversation, type ChatSummary, type ChatConversation } from "../../services/chat/chatRepository";
import { generationManager } from "../../generation/GenerationManager";
import { readLocalPreference, writeLocalPreference } from "../../utils/preferences";
import { applyGenerationPatches, toChatMessages } from "./messages";

export function useConversation(showAssistant: () => void) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState<string>("");
  const [attachments, setAttachments] = useState<AttachmentReference[]>([]);
  const [selectedAttachmentId, setSelectedAttachmentId] = useState<string | null>(null);
  const [archiveContextFiles, setArchiveContextFiles] = useState<ArchiveContextItem[]>([]);
  const [chatId, setChatId] = useState<string>("");
  const [chatSummaries, setChatSummaries] = useState<ChatSummary[]>([]);
  const [chatRestoreError, setChatRestoreError] = useState<string | null>(null);
  const [chatRestoreAttempt, setChatRestoreAttempt] = useState(0);
  const [sendError, setSendError] = useState<string | null>(null);
  const [isSwitchingChat, setIsSwitchingChat] = useState(false);
  const conversationLoad = useRef<AbortController | null>(null);
  const creatingChat = useRef<Promise<ChatSummary> | null>(null);
  const [editingMessageIndex, setEditingMessageIndex] = useState<number | null>(null);
  const [previewHtml, setPreviewHtml] = useState<string | null>(null);

  const bottomRef = useRef<HTMLDivElement | null>(null);
  const pendingTurnStarts = useRef(new Map<string, Promise<void>>());
  const summariesRequest = useRef(0);
  const retryNavigation = useRef<{ id?: string } | null>(null);
  const chatSessionRef = useRef(0);
  const activeChatIdRef = useRef("");

  const { isGenerating, modelActivity, elapsedSec, syncGeneration, handleStopGeneration } =
    useGenerationView(chatId, activeChatIdRef, setMessages);

  function displayConversation(conversation: ChatConversation) {
    const id = conversation.chat.id;
    activeChatIdRef.current = id;
    setMessages(applyGenerationPatches(toChatMessages(conversation), generationManager.getMessagePatches(id)));
    setAttachments(conversation.composerAttachments);
    syncGeneration(id);
    setChatId(id);
    writeLocalPreference("sonne.activeChatId", id);
  }

  function createConversation() {
    return creatingChat.current ??= createChat().finally(() => { creatingChat.current = null; });
  }

  useEffect(() => {
    let active = true;
    const startupSession = chatSessionRef.current;
    const controller = new AbortController();
    conversationLoad.current = controller;

    async function restoreChat() {
      try {
        let chats = await listChatSummaries();
        if (!active || startupSession !== chatSessionRef.current) return;

        if (chats.length === 0) {
          const created = await createConversation();
          if (!active || startupSession !== chatSessionRef.current) return;
          chats = [created];
        }

        setChatSummaries(chats);
        const preferredChatId = readLocalPreference("sonne.activeChatId", "");
        const selectedChat = chats.find((chat) => chat.id === preferredChatId) ?? chats[0];
        const conversation = await loadChatConversation(selectedChat, controller.signal);

        if (!active || startupSession !== chatSessionRef.current) return;
        displayConversation(conversation);
        setChatRestoreError(null);
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        console.error("Не вдалося відновити історію чату:", error);
        if (active && startupSession === chatSessionRef.current) {
          setChatRestoreError(detail.slice(0, 500));
        }
      }
    }

    void restoreChat();
    return () => { active = false; controller.abort(); };
  }, [chatRestoreAttempt]);
  const viewSession = chatSessionRef.current;
  const receiveAttachments = useCallback((items: AttachmentReference[]) => {
    if (viewSession === chatSessionRef.current && items.every(item => item.chatId === chatId)) {
      setAttachments(items);
    }
  }, [viewSession, chatId]);

  async function refreshChatSummaries() {
    const request = ++summariesRequest.current;
    try {
      const chats = await listChatSummaries();
      if (request === summariesRequest.current) setChatSummaries(chats);
    } catch {
      // A history refresh must not invalidate a turn already stored in SQLite.
      console.warn("[Sonne] Не вдалося оновити історію чатів.");
    }
  }

  async function openConversation(id?: string) {
    showAssistant();
    if (id && id === chatId && !isSwitchingChat) return;
    const session = ++chatSessionRef.current;
    conversationLoad.current?.abort();
    const controller = new AbortController();
    conversationLoad.current = controller;
    retryNavigation.current = { id };
    activeChatIdRef.current = "";
    syncGeneration("");
    setIsSwitchingChat(true);
    setChatId("");
    setMessages([]);
    setInput("");
    setAttachments([]);
    setArchiveContextFiles([]);
    setSelectedAttachmentId(null);
    setEditingMessageIndex(null);
    setPreviewHtml(null);
    setSendError(null);
    setChatRestoreError(null);
    try {
      const chat = id
        ? chatSummaries.find(item => item.id === id) ?? (await listChatSummaries()).find(item => item.id === id)
        : await createConversation();
      if (!chat) throw new Error("Розмову не знайдено в локальній історії.");
      if (!id) void refreshChatSummaries();
      if (session !== chatSessionRef.current) return;
      // Wait only until start_turn is durable, never for the full generation.
      await pendingTurnStarts.current.get(chat.id)?.catch(() => undefined);
      if (session !== chatSessionRef.current) return;
      const conversation = await loadChatConversation(chat, controller.signal);
      if (session !== chatSessionRef.current) return;
      displayConversation(conversation);
      retryNavigation.current = null;
    } catch (error) {
      if (session === chatSessionRef.current) setChatRestoreError(String(error).slice(0, 500));
    } finally {
      if (session === chatSessionRef.current) setIsSwitchingChat(false);
    }
  }
  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, isGenerating]);
  function handleOpenPreview(code: string, lang: string) {
    if (lang === "css") {
      setPreviewHtml(
        `<!DOCTYPE html>
<html>
<head>
<style>${code}</style>
</head>
<body>
<div style="padding:24px;font-family:sans-serif">
CSS підключено
</div>
</body>
</html>`,
      );

      return;
    }

    setPreviewHtml(code);
  }

  function handleEdit(index: number) {
    if (isGenerating) handleStopGeneration();

    const message = messages[index];
    if (!message || message.role !== "user") return;

    const attachmentLabel = message.attachments?.length
      ? `\n\n📎 ${message.attachments.map((file) => file.fileName).join(", ")}`
      : "";

    const editableContent =
      attachmentLabel && message.content.endsWith(attachmentLabel)
        ? message.content.slice(0, -attachmentLabel.length)
        : message.content;

    setInput(editableContent);
    setAttachments([...(message.attachments ?? [])]);
    setEditingMessageIndex(index);
  }

  function addArchiveItem(item: ArchiveContextItem) {
    if (activeChatIdRef.current !== chatId || viewSession !== chatSessionRef.current) return;
    setArchiveContextFiles(current => [
      ...current.filter(entry => entry.referenceId !== item.referenceId || entry.entryId !== item.entryId),
      item,
    ]);
  }

  function retryRestore() {
    if (retryNavigation.current) void openConversation(retryNavigation.current.id);
    else setChatRestoreAttempt(attempt => attempt + 1);
  }
  return {
    messages, setMessages, input, setInput, attachments, setAttachments, selectedAttachmentId,
    setSelectedAttachmentId, archiveContextFiles, setArchiveContextFiles, chatId, chatSummaries,
    chatRestoreError, sendError, setSendError, isSwitchingChat, editingMessageIndex,
    setEditingMessageIndex, isGenerating, modelActivity, elapsedSec, previewHtml, setPreviewHtml,
    bottomRef, addArchiveItem, pendingTurnStarts, chatSessionRef, activeChatIdRef, receiveAttachments,
    refreshChatSummaries, openConversation, retryRestore, handleOpenPreview, handleStopGeneration, handleEdit,
  };
}
