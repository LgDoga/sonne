# Third-party dependency license review

Direct dependency licenses at the time this spike was authored:

| Package | Pinned version | License | Role |
|---|---:|---|---|
| `@mastra/core` | 1.86.0 | Apache-2.0 for the open-source framework; excludes source modules under Mastra's `ee/` directories | Agent and workflow runtime |
| `@mastra/libsql` | 1.32.0 | Apache-2.0 | Local file-backed workflow snapshots |
| `@ai-sdk/openai-compatible` | 3.0.96 | Apache-2.0 | OpenAI-compatible local Ollama transport |
| `zod` | 4.6.7 | MIT | Runtime input/output validation |

The implementation must not import Mastra Enterprise Edition modules (any module documented as residing under an `ee/` path). No Mastra hosted platform feature is configured.

This direct-dependency table is not a complete transitive-license audit. Before shipping, generate and review a complete production dependency/license inventory, including optional platform binaries, fonts, OCR assets, model weights, and Python wheels. Keep the result in the repository's unified third-party notices.
