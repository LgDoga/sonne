import { useEffect, useState, type Dispatch, type SetStateAction, type RefObject } from "react";
import type { ChatMessage } from "../../components/ChatMessage";
import { generationManager, type GenerationModelActivity } from "../../generation/GenerationManager";
import { applyGenerationPatches } from "../chat/messages";

export function useGenerationView(
  chatId: string,
  activeChatIdRef: RefObject<string>,
  setMessages: Dispatch<SetStateAction<ChatMessage[]>>,
) {
  const [isGenerating, setIsGenerating] = useState<boolean>(false);
  const [modelActivity, setModelActivity] = useState<GenerationModelActivity | null>(null);
  const [elapsedSec, setElapsedSec] = useState<number>(0);

  function syncGeneration(id: string) {
    setIsGenerating(generationManager.hasActiveForChat(id));
    setModelActivity(generationManager.getLatestActiveForChat(id)?.modelActivity ?? null);
  }

  useEffect(() => generationManager.subscribe((event) => {
    const session = event.session;
    if (session.chatId !== activeChatIdRef.current) return;
    setMessages((previous) => applyGenerationPatches(previous, [session]));
    syncGeneration(session.chatId);
  }), [activeChatIdRef, setMessages]);

  useEffect(() => {
    if (!isGenerating) return;

    const start = generationManager.getLatestActiveForChat(chatId)?.createdAt ?? Date.now();

    setElapsedSec(Number(((Date.now() - start) / 1000).toFixed(1)));

    const timer = setInterval(() => {
      setElapsedSec(Number(((Date.now() - start) / 1000).toFixed(1)));
    }, 100);

    return () => clearInterval(timer);
  }, [isGenerating, chatId]);

  function handleStopGeneration() {
    if (chatId) generationManager.cancelLatestForChat(chatId);
  }
  return { isGenerating, modelActivity, elapsedSec, syncGeneration, handleStopGeneration };
}
