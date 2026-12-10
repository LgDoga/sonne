import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { type ModeOption, isSupportedModelName } from "../../modelRouting";

export function useModelSettings() {
  const [models, setModels] = useState<string[]>([]);
  const [modelsLoaded, setModelsLoaded] = useState<boolean>(false);
  const [selectedModel, setSelectedModel] = useState<string>("auto");
  const [modeSetting, setModeSetting] = useState<ModeOption>("auto");
  const [allowThinking, setAllowThinking] = useState<boolean>(false);
  useEffect(() => {
    async function loadModels() {
      try {
        const health = await invoke<{ models: string[] }>("agent_runtime_health");
        const names = health.models.filter(isSupportedModelName);
        setModels(names);
      } catch {
        // Ollama is offline or unavailable.
      } finally {
        setModelsLoaded(true);
      }
    }

    void loadModels();
  }, []);

  return { models, modelsLoaded, selectedModel, setSelectedModel, modeSetting,
    setModeSetting, allowThinking, setAllowThinking };
}
