import { invoke } from "@tauri-apps/api/core";
import { fileFailure } from "../../fileRuntime";
import { reserveInteractiveOllamaSession } from "../../ollamaClient";
import { generateChat } from "../../chatRuntime";
import { generationManager, type GenerationMessagePatch } from "../../generation/GenerationManager";
import { formatNow } from "../../utils/formatNow";
import { type FileTurn } from "../attachments/contextTypes";
import { prepareAttachmentContext } from "../attachments/prepareAttachmentContext";

type GenerationTurn = Omit<FileTurn, "generationController" | "updateAssistant"> & {
  generationId: number;
  startTime: number;
};

export async function runGeneration(turn: GenerationTurn) {
  const { savedAssistant, chatId, generationId, backendConfig, shouldUseThinkingChannel,
    userRequestedThinking, systemPrompt, startTime } = turn;
  const generationController = new AbortController();
  const activeGeneration = generationManager.register({
    taskId: savedAssistant.id,
    chatId,
    uiId: generationId,
    controller: generationController,
    modelActivity: {
      model: backendConfig.ollamaModel,
      profile: backendConfig.profile,
      backend: backendConfig.backend,
      thinking: shouldUseThinkingChannel,
    },
  });
  function updateAssistant(patch: GenerationMessagePatch) {
    generationManager.patchMessage(savedAssistant.id, patch);
  }
  const releaseInteractiveOllamaSession = reserveInteractiveOllamaSession();
  let terminalStatus: "completed" | "cancelled" | "failed" = "completed";
  try {
    const { images, reportSources, fileScoped, targetedRetrieval } = await prepareAttachmentContext({ ...turn, generationController, updateAssistant });
    generationManager.markRunning(savedAssistant.id);
    const result = await generateChat({
      taskId: savedAssistant.id, systemPrompt, thinking: userRequestedThinking, images, reportSources, fileScoped, targetedRetrieval,
    }, generationController.signal, content => updateAssistant({ content, visionProgress: "" }));
    terminalStatus = result.status;
    updateAssistant({
      content: result.content, timestamp: formatNow(), visionProgress: "",
      durationSec: ((Date.now() - startTime) / 1000).toFixed(1),
      includeInHistory: result.status === "completed",
    });
    if (result.metrics) console.info("[Sonne chat]", { traceId: result.traceId, taskId: savedAssistant.id, ...result.metrics });
  } catch (error) {
    const cancelled = activeGeneration.cancelled;
    terminalStatus = cancelled ? "cancelled" : "failed";
    if (!cancelled) console.warn("[Sonne chat]", { taskId: savedAssistant.id, event: "preparation_failed" });
    const content = cancelled ? "" : fileFailure(error);
    updateAssistant({ content, visionProgress: "", timestamp: formatNow() });
    await invoke("chat_finish_preparation", { taskId: savedAssistant.id, cancelled, content });
  } finally {
    releaseInteractiveOllamaSession();
    generationManager.finish(savedAssistant.id, terminalStatus);
  }
}
