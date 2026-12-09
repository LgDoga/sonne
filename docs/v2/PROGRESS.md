# V2 progress
2026-12-09: architecture and stack proposal documented; no V2 implementation or benchmarks yet. Baseline 65a37d0a44d1560aa1a9ba0a2d6e8337fcc4fcda. Historical F-016 fix c2f9eb4; automated checks reported passing, real concurrent frontend/agent/vision smoke not performed. Photo embedding wait observed; exact cause unresolved. Research based on selected code and documentation, not exhaustive audit.
Block 1–4: not started. Next: inspect exact current schema/runtime, resolve core ADRs, implement cohesive Block 1 with tests. Record each checkpoint: commit, files, commands/results, manual checks, blockers, next step. Do not claim completion from code presence.

## Block 1 checkpoint — 2026-12-09

**Implementation present, acceptance pending.** The working tree began clean at `0fb90d92b7e2b6765145ea0207f5a92e401d773f` on `feat/sonne-v2`. Changes are local and uncommitted. The baseline snapshot is in `/private/tmp/sonne-block1.GUWQsg` on the development machine. Dependencies, lockfiles, model definitions, SQLite schema and Tauri permissions were preserved. Automated storage checks used disposable databases.

### Code at the checkpoint

- The existing Rust supervisor starts the existing Node sidecar on demand, negotiates the protocol, correlates requests, supervises deadlines, reaps a stopped child and obtains a fresh process for the next caller. Native worker threads handle IPC waits. The Rust scheduler still grants each individual model request its lease. Chat uses interactive priority and Mastra uses agent priority.
- The Node chat engine routes manual and automatic requests, selects history from the persisted conversation, assembles the request, reads the Ollama stream and returns sequenced visible snapshots plus final output. Diagnostics include task and request/trace IDs, queue wait, first token, total time and Ollama load/decode counters. The existing context and routing implementations live under `agent-runtime/src/shared`.
- Rust creates the task and message pair in one transaction. Checkpoints and terminal writes are fenced to the assistant message and execution attempt. Startup reconciles interrupted chat attempts using native session ownership. Only eligible Mastra document work enters automatic recovery.
- React retains the composer, model picker, rendering and attachment preprocessing. Ordinary turns bypass file preparation when no attachment context applies. All final chat generations go through the same backend. Raw Vision originals reach Node through scoped, bounded native reads.

### Recorded checks before the user paused validation

All results below are from intermediate working-tree snapshots on macOS ARM64, Node v24.22.3 and rustc 1.100.0. None is a full gate on the final checkpoint.

| Command | Observed result |
| --- | --- |
| `npm run build` and `npm run build --prefix agent-runtime` | Both exited 0 after moving routing and startup recovery. Vite warned about the size of the application bundle. Later edits to the attachment fast path and gate scripts remain unchecked. |
| `cargo check --manifest-path src-tauri/Cargo.toml` | Exited 0 on an earlier snapshot. The final native recovery changes have not run through this gate. |
| `cargo test --manifest-path src-tauri/Cargo.toml backend_v2 -- --nocapture` | 4 passed, 0 failed, 1 ignored. Real native supervisor, compiled Node, scheduler and temporary SQLite exercised with a fixture transport. Covered streaming/persistence, duplicate admission, active/queued cancellation, process death, follow-up generation, live-owner protection and stale-write rejection. The subsequent hung-child/invalid-command test has not run. |
| `cargo test --manifest-path src-tauri/Cargo.toml backend_v2::real_ollama_chat -- --ignored --nocapture` | 1 passed, 0 failed. Synthetic text generated through Rust, Node and installed `sonne-gemma:latest`; at least one nonempty content snapshot and successful terminal result. One run emitted 3 tokens, 4563 ms to first token and 4618 ms total. |
| `cd agent-runtime && node_modules/.bin/tsx --test test/chat-engine.test.ts` | 6 passed, 0 failed using mock inference. Covered four manual model/thinking combinations, byte bounds/truncated frames, and a real Mastra tool invoking a nested model through the shared gateway. |

### Resume here

Run the commands below from the repository root. The dedicated backend gate builds the sidecar consumed by Cargo. Root and nested full gates have not run on this checkpoint. Inspect any failures before committing or pushing.

```sh
npm run check:backend-v2
npm run check --prefix agent-runtime
npm run check
cargo test --manifest-path src-tauri/Cargo.toml backend_v2::real_ollama_chat -- --ignored --nocapture
```

Start the desktop smoke with `npm run tauri -- dev`. Check manual Gemma and Pro AI with thinking on/off, Stop during active generation and queue wait, chat switch/edit during generation, restart with partial output, image input and a mixed document/agent turn. Confirm actual server-side cancellation under contention and UI responsiveness manually. An IPC response during generation was observed in the fixture. Desktop latency, real Pro AI/thinking, real Vision contention, complete safe document-task recovery after the native startup refactor, packaged sidecar behavior and Windows remain unverified. F-016 remains open.

## Block 1 — user verification (2026-12-09)

- Frontend/Core: 205 passed.
- Node Runtime/Mastra: 42 passed.
- Rust: 95 passed plus 1 real Ollama integration test passed.
- Total unique tests: 343 passed, 0 failed.
- TypeScript, Vite, Rust formatting and cargo check: passed.
- Manual smoke: 9 passed, 0 failed, 1 N/A.
- Chat switching deferred: current UI has no chat history navigation.
- Vision after Pro AI: passed in manual smoke.
- Real Ollama TTFT: 2283.42 ms.
- Real Ollama queue: 1.22 ms.
- Real Ollama total: 2338.82 ms for 3 generated tokens.
- Non-blocking warnings: Rust unused code and large Vite bundle.
- Packaged builds, Windows and real concurrent inference remain unverified.
- Commit, push and independent source review remain pending.
