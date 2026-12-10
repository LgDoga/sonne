# Generation Manager — Block 1

## Purpose

Interactive generation belongs to a persisted chat turn, not to the currently visible React conversation. The Generation Manager owns the in-memory lifecycle of active turns and exposes snapshots to whichever chat view is currently mounted.

## Ownership

- Rust remains the durable owner of chat turns, streamed output persistence, task cancellation, and Agent Runtime supervision.
- `GenerationManager` is the frontend application coordinator for interactive generation lifecycle and view-independent snapshots.
- `App.tsx` currently starts the existing preparation pipeline and registers the resulting assistant task with the manager. The file/document orchestration is intentionally not moved in this block; it is the next refactoring boundary.
- A React view may detach from a chat without cancelling that chat's task.

## Session identity

Each managed session is keyed by the assistant message/task ID (`taskId`) and records its owning `chatId` and transient React `uiId`. The database task ID is authoritative; `uiId` is only used to reconcile the current in-memory message list.

## Lifecycle

`preparing -> running -> completed | failed`

Cancellation follows:

`preparing | running -> cancelling -> cancelled`

The session's `AbortController` is aborted by the manager. Existing abort-aware File Engine operations receive the same signal; `chatRuntime.generateChat` translates it to the existing native `chat_cancel` command. Rust remains responsible for terminating the Agent Runtime request and persisting the terminal chat result.

## Navigation behavior

- Switching chats does not call Stop.
- The selected chat's `isGenerating` state is derived from manager sessions for that chat.
- A chat view subscribes only to snapshots belonging to its active chat.
- On returning to a chat, the view waits only for an in-flight `start_turn` transaction to become durable (not for generation completion), then loads SQLite messages and overlays the manager's latest in-memory assistant snapshot. This avoids racing the creation of the assistant row while preserving background generation.
- Stop cancels the latest active generation belonging to the selected chat only.

## Retention and isolation

Terminal session snapshots are retained in memory for chat restoration, with a bounded registry of 100 sessions, at most 32 terminal sessions, and an 8 Mi-character retained-content budget. Active sessions are never pruned. Subscriber exceptions are isolated and cannot interrupt generation work.

## Deliberate non-goals of Block 1

- No new backend protocol or Rust command is introduced.
- No change to Ollama Scheduler semantics.
- No move of File Engine, Vision, embeddings, or Map/Reduce into Node in this block.
- No persistence of live generation state across application process restarts; durable chat content remains in SQLite.

## Required validation

- Unit tests for per-chat isolation, cancellation, snapshot retention, event isolation, and pre-aborted registration.
- Manual Tauri regression: switch A -> B -> A during file preparation and during streaming; A must continue and restore its latest partial output.
- Stop from A must not cancel B.
