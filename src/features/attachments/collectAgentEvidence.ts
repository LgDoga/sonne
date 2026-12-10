import { invoke } from "@tauri-apps/api/core";
import { EXTRACTOR_ID, EXTRACTOR_VERSION } from "../../fileReader";
import { type FileTurn, type ContextSection } from "./contextTypes";

export async function collectAgentEvidence(turn: FileTurn, contextSections: ContextSection[]) {
  const { chatId, prompt, savedUser, backendConfig, promotedAttachments, generationController, updateAssistant } = turn;
  if (!backendConfig || !generationController) {
    throw new Error("Повний аналіз через локального агента потребує доступної локальної моделі та активної сесії.");
  }
  updateAssistant({
    visionProgress: "Локальний агент: створюю план аналізу та запускаю перевірку доказів…",
  });
  const agentTask = await invoke<{ id: string }>("create_agent_task", {
    chatId,
    messageId: savedUser.id,
    taskType: "document-analysis",
    request: {
      prompt,
      extractor: EXTRACTOR_ID,
      extractorVersion: EXTRACTOR_VERSION,
      sourceAttachmentIds: promotedAttachments.map((attachment) => attachment.id),
    },
    modelName: backendConfig.ollamaModel,
  });
  const cancelAgentTask = () => {
    void invoke("request_agent_task_cancel", { taskId: agentTask.id }).catch((error) => {
      console.warn("[Sonne Agent] Не вдалося передати скасування задачі:", error);
    });
  };
  generationController.signal.addEventListener("abort", cancelAgentTask, { once: true });
  if (generationController.signal.aborted) cancelAgentTask();
  let progressPolling = true;
  const progressPoll = (async () => {
    while (progressPolling && !generationController.signal.aborted) {
      await new Promise((resolve) => setTimeout(resolve, 1200));
      if (!progressPolling || generationController.signal.aborted) break;
      try {
        const manifest = await invoke<{
          task: {
            status: string;
            progressExpected: number;
            progressProcessed: number;
            progressFailed: number;
          };
          steps: Array<{ stepKey: string; status: string; checkpoint: unknown }>;
        }>("get_task_execution_manifest", { taskId: agentTask.id });
        const activeStep = manifest.steps.find((step) => step.status === "running");
        const checkpoint = activeStep?.checkpoint && typeof activeStep.checkpoint === "object"
          ? activeStep.checkpoint as Record<string, unknown>
          : null;
        const chunkProgress = checkpoint &&
          typeof checkpoint.chunksProcessed === "number" &&
          typeof checkpoint.chunksTotal === "number"
          ? ` · фрагменти ${checkpoint.chunksProcessed}/${checkpoint.chunksTotal}`
          : "";
        updateAssistant({
          visionProgress: `Локальний агент: ${manifest.task.status}${activeStep ? ` · ${activeStep.stepKey}` : ""}${chunkProgress} · докази ${manifest.task.progressProcessed}/${manifest.task.progressExpected} · помилки ${manifest.task.progressFailed}`,
        });
      } catch (error) {
        console.warn("[Sonne Agent] Не вдалося оновити прогрес:", error);
        break;
      }
    }
  })();
  try {
    await invoke("agent_runtime_start_task_planning", { taskId: agentTask.id });
    const execution = await invoke<{
      taskId: string;
      status: string;
      outputs: Array<{ worker: string; stepKey: string; status: string; output: unknown }>;
    }>("agent_runtime_execute_task", { taskId: agentTask.id });
    if (execution.status !== "completed") {
      throw new Error("Локальний агент не завершив повний цикл аналізу.");
    }
    const agentAnalyses: string[] = [];
    for (const worker of execution.outputs) {
      if (worker.worker !== "document" && worker.worker !== "data") continue;
      const output = worker.output && typeof worker.output === "object"
        ? worker.output as Record<string, unknown>
        : {};
      const batches = Array.isArray(output.batches) ? output.batches : [];
      for (const batchValue of batches) {
        if (!batchValue || typeof batchValue !== "object") continue;
        const batch = batchValue as Record<string, unknown>;
        if (typeof batch.analysis !== "string" || !batch.analysis.trim()) continue;
        agentAnalyses.push(
          `[Локальний агент · ${worker.worker} · документ ${String(batch.documentId || "невідомий")} · фрагменти ${String(batch.firstOrdinal ?? "?")}–${String(batch.lastOrdinal ?? "?")}]
${batch.analysis.trim()}`,
        );
      }
    }
    if (agentAnalyses.length === 0) {
      throw new Error("Локальний агент не повернув жодного аналізу з посиланнями на джерельні фрагменти.");
    }
    contextSections.push({
      label: "Доказовий аналіз локального агента",
      content: agentAnalyses.join("\n\n"),
      priority: 135,
    });
    updateAssistant({
      visionProgress: `Локальний агент: завершено · проаналізовано ${agentAnalyses.length} пакетів джерельних фрагментів · формую відповідь…`,
    });
  } finally {
    progressPolling = false;
    generationController.signal.removeEventListener("abort", cancelAgentTask);
    await progressPoll;
  }
}
