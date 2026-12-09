# Research record
Baseline branch fix/ollama-global-scheduler-20261208 at 65a37d0. Inspected manifests and selected source: App.tsx 3032 lines, fileReader.ts 2395, ollamaClient.ts 514, Rust scheduler 609, agent local-gateway 266. UI owns substantial orchestration; multiple queues/leases; observed photo blocked by embedding wait while ollama ps became empty. Root cause of stale claim and actual resource overload not established. F-016 heartbeat fix c2f9eb4 automated checks passed per report; real concurrent smoke remains open.
## Reference architectures
- https://github.com/Mintplex-Labs/anything-llm — separate collector and application logic.
- https://github.com/open-webui/open-webui — configurable extraction/retrieval and direct context.
- https://github.com/janhq/jan — Tauri/React/Rust modular desktop.
- https://lmstudio.ai/docs/developer — model residency principles; internals not audited.
- https://github.com/nomic-ai/gpt4all — LocalDocs and independent indexing.
## Technology references for revalidation
https://docs.ollama.com/faq ; https://v2.tauri.app/develop/sidecar/ ; https://mastra.ai/docs ; https://github.com/harshankur/officeParser ; https://github.com/docling-project/docling ; https://github.com/microsoft/markitdown ; https://github.com/huggingface/transformers.js ; https://github.com/asg017/sqlite-vec ; https://duckdb.org/docs/ ; https://docs.sheetjs.com/
These are reference links, not a complete source audit or benchmark. Earlier discussion compared alternatives; selected stack favors reuse, fewer runtimes, adaptive pipelines. No measured speedup or verified cross-platform packaging yet.
