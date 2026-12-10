import { type AttachmentReference } from "../../components/FileAttachments";
import { type ArchiveContextItem } from "../../components/ArchiveBrowser";
import { type ChatMessage } from "../../components/ChatMessage";
import { type AttachmentCandidate } from "../../attachmentResolver";
import { type BackendConfig } from "../../modelRouting";
import { type GenerationMessagePatch } from "../../generation/GenerationManager";

export interface FileTurn {
  chatId: string;
  prompt: string;
  systemPrompt: string;
  backendConfig: BackendConfig;
  baseMessages: ChatMessage[];
  promotedAttachments: AttachmentReference[];
  archiveFiles: ArchiveContextItem[];
  savedUser: { id: string };
  savedAssistant: { id: string };
  userRequestedThinking: boolean;
  shouldUseThinkingChannel: boolean;
  generationController: AbortController;
  updateAssistant: (patch: GenerationMessagePatch) => void;
  onPromptPrepared: (prompt: string) => Promise<void>;
}

export interface AttachmentSource {
  attachment: AttachmentCandidate;
  messageId: string;
  messageOrdinal?: number;
}

export interface EvidenceResult {
  referenceId: string;
  versionNumber: number;
  name: string;
  format: string;
  content: string;
  messageOrdinal?: number;
  kind: "retrieval" | "fallback" | "summary";
}

export interface ContextSection {
  label: string;
  content: string;
  priority?: number;
  kind?: "document-summary";
  preserveWhole?: boolean;
}
