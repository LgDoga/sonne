import { useRef } from "react";
import { startTurn, persistTurnPrompt } from "../../services/chat/chatRepository";
import { prepareChat } from "../../chatRuntime";
import { formatNow } from "../../utils/formatNow";
import { runGeneration } from "../generation/runGeneration";
import type { useConversation } from "./useConversation";
import type { useModelSettings } from "../models/useModelSettings";

export function useSendMessage(chat: ReturnType<typeof useConversation>, settings: ReturnType<typeof useModelSettings>) {
  const { chatId, isSwitchingChat, chatSessionRef, activeChatIdRef, pendingTurnStarts, setSendError, refreshChatSummaries,
    editingMessageIndex, messages, attachments, archiveContextFiles, input, isGenerating, setMessages,
    setInput, setAttachments, setArchiveContextFiles, setEditingMessageIndex } = chat;
  const { modelsLoaded, modeSetting, selectedModel, models, allowThinking } = settings;
  const pendingTurns = useRef(new Map<string, Promise<void>>());
  const generationIdRef = useRef(0);

  async function handleSend() {
    if (!chatId || isSwitchingChat || pendingTurns.current.has(chatId)) return;
    const session = chatSessionRef.current;
    setSendError(null);
    let resolveTurnStarted!: () => void;
    const turnStarted = new Promise<void>((resolve) => { resolveTurnStarted = resolve; });
    pendingTurnStarts.current.set(chatId, turnStarted);
    const turn = handleSendInternal(() => resolveTurnStarted());
    pendingTurns.current.set(chatId, turn);
    try {
      await turn;
    } catch (error) {
      if (session === chatSessionRef.current) setSendError(String(error).slice(0, 500));
    } finally {
      resolveTurnStarted();
      pendingTurns.current.delete(chatId);
      if (pendingTurnStarts.current.get(chatId) === turnStarted) pendingTurnStarts.current.delete(chatId);
      void refreshChatSummaries();
    }
  }

  async function handleSendInternal(onTurnStarted: () => void = () => undefined) {
    const isEditing = editingMessageIndex !== null;
    const baseMessages = isEditing
      ? messages.slice(0, editingMessageIndex)
      : messages;
    const attachmentFiles = [...attachments];
    const archiveFiles = [...archiveContextFiles];
    const prompt = input.trim() || (attachmentFiles.length || archiveFiles.length
      ? "Проаналізуй прикріплені файли та вибраний вміст архівів і надай змістовну відповідь."
      : "");

    if (!prompt || isGenerating) return;

    const userTime = formatNow();
    const startTime = Date.now();

    if (!modelsLoaded) return;
    const { route, resolvedMode, systemPrompt } = await prepareChat({
      prompt, modeSetting, selectedModel, models, allowThinking,
    });

    const unavailable = route && !route.ok ? route : null;
    const backendConfig = route && route.ok ? route.backend : null;
    const needsInference = resolvedMode !== "image" && !unavailable;
    if (needsInference && !backendConfig) return;
    const generationId = needsInference ? ++generationIdRef.current : undefined;
    const rewindMessageId = editingMessageIndex === null ? null : messages[editingMessageIndex]?.dbId;
    if (isEditing && !rewindMessageId) throw new Error("Не вдалося визначити повідомлення для редагування.");

    const contextLabels = [...attachmentFiles.map(file => file.fileName), ...archiveFiles.map(file => file.name)];
    const userContent = prompt + (contextLabels.length ? `\n\n📎 ${contextLabels.join(", ")}` : "");
    const assistantContent = unavailable?.message ?? (resolvedMode === "image"
      ? "Режим генерації зображень поки не підключений. Запит збережено; реальну генерацію додамо після інтеграції рушія."
      : "");
    const assistantModel = needsInference && backendConfig ? backendConfig.ollamaModel : null;
    const { userMessage: savedUser, assistantMessage: savedAssistant, attachments: promotedAttachments } = await startTurn({
      chatId, rewindMessageId: rewindMessageId ?? null, userContent, promptContent: prompt,
      assistantContent, assistantModel, assistantMode: resolvedMode,
    });
    onTurnStarted();
    if (activeChatIdRef.current === chatId) {
      setMessages([
        ...baseMessages,
        {
          role: "user",
          dbId: savedUser.id,
          content: userContent,
          promptContent: prompt,
          attachments: promotedAttachments,
          timestamp: userTime,
          turnId: generationId,
        },
        {
          id: generationId,
          dbId: savedAssistant.id,
          turnId: generationId,
          role: "assistant",
          content: assistantContent,
          modeUsed: resolvedMode,
          modelUsed: assistantModel ?? undefined,
          timestamp: userTime,
        },
      ]);
      setInput("");
      setAttachments([]);
      setArchiveContextFiles([]);
      setEditingMessageIndex(null);
    }


    if (generationId === undefined || !backendConfig || !route?.ok) return;
    await runGeneration({
      chatId, generationId, startTime, prompt, systemPrompt, backendConfig, savedUser, savedAssistant,
      baseMessages, promotedAttachments, archiveFiles, userRequestedThinking: route.userRequestedThinking,
      shouldUseThinkingChannel: route.think,
      async onPromptPrepared(modelPrompt) {
        await persistTurnPrompt(savedUser.id, userContent, modelPrompt, resolvedMode);
        if (activeChatIdRef.current === chatId) {
          setMessages(previous => previous.map(message => message.dbId === savedUser.id
            ? { ...message, promptContent: modelPrompt } : message));
        }
      },
    });
  }
  return handleSend;
}
