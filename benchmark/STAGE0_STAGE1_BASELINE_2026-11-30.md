# Sonne Stage 0 / Stage 1 — baseline and acceptance record

Captured against the local project snapshot `2026-11-30 12:04:08`, branch
`audit/file-system-snapshot`, HEAD `b7b28baab6a9d1e0522f8aa12af0eebaeef8cb97`.
The snapshot already contained local modifications; this record does not replace them.

## Baseline evidence (before Stage 0/1 edits)

| Area | Observed baseline | Impact |
|---|---|---|
| OfficeParser benchmark | `ast.to("chunks", { strategy, splitBy, ... })` passed chunk options at the wrong level | OfficeParser 8.9.0 warns that those options are unrecognized; chunk/locator metrics are not trustworthy |
| Attachment reads | 256 KiB chunks returned as JSON `number[]` | A 512 MiB attachment requires 2,048 IPC calls, plus byte-array JSON serialization/deserialization |
| Archive entry reads | 256 KiB JSON `number[]` chunks | An 8 MiB archive preview requires up to 32 IPC calls |
| Clipboard import | `Array.from(Uint8Array)` sent as an object property | Every byte becomes a JSON number instead of using Tauri's raw-body IPC path |
| Storage contention | Long file imports run while holding the app-wide `Mutex<Storage>` | Reads and unrelated commands wait behind file hashing/copying and archive indexing |
| SQLite | One primary connection, WAL, `busy_timeout=10s`; schema v7 | SQLite itself is suitable; contention is amplified by the global mutex |
| Parser coverage tests | 18 Python regression tests passed before edits | Existing strict coverage gates provide a valid quality baseline |

These are static/measured call-count facts. No throughput or end-to-end wall-clock performance claim is made here; a true before/after benchmark must run on the target Mac with the actual app and representative corpus.

## Changes in this stage

- Nested OfficeParser options under `chunksConfig`.
- Added nine dedicated regression guards for the cross-language IPC, import-ordering, and DB contracts (27 Python tests total, including the 18 pre-existing tests).
- Moved 41 of 43 storage handlers off the WebView main thread. The two remaining synchronous
  wrappers only open the native file picker or enqueue the import worker. The separate
  `get_runtime_instructions` command also runs off the main thread; the trivial `greet` sample
  remains synchronous. Short synchronous handlers use Tauri 2's `#[tauri::command(async)]`;
  blocking file reads and long persistence operations use async handlers plus `spawn_blocking`.
- Added a separate worker SQLite connection for import and extracted-document persistence.
  It opens only an existing, schema-current WAL database, checks `sqlite-vec`, and rejects
  SQLite runtimes older than 3.54.0. The exact locked dependency (`rusqlite 0.43.0` /
  `libsqlite3-sys 0.40.0`, bundled) includes SQLite 3.54.1. The runtime guard also fails closed
  if a different runtime is ever linked; 3.54.0 is the patched floor for CVE-2026-119375.
- Preserved serialization among attachment imports with a dedicated import gate, while
  removing long import work from the app-wide storage mutex. Composer mutations (send/start
  turn, reference add/remove/promotion, rewind, and chat deletion) share a FIFO async gate.
  Tauri commands await it without blocking runtime threads; blocking import workers use its
  blocking lock only inside `spawn_blocking`, so imports cannot race attachment positions or
  cause a just-finished import to miss a send.
- Returned attachment, archive-entry, and document-asset bytes as Tauri binary `Response`s.
- Raised attachment/archive read chunks from 256 KiB to 4 MiB. For a 512 MiB attachment,
  the maximum read invocation count drops from 2,048 to 128 (16x fewer calls).
- Switched clipboard upload to Tauri raw binary request body plus two metadata headers.
- Opened file descriptors while the storage lock still protects blob resolution, released the
  lock before reading, and moved the actual disk reads onto Tauri's blocking pool.
- Added a WAL integration test that keeps a worker write transaction open while the primary
  connection performs a read, then verifies the committed row becomes visible.

## Explicitly bounded work (not a claim that all SQLite contention is gone)

The primary `Mutex<Storage>` still serializes short database-only commands. This patch removes
long file reads, import hashing/copying, archive indexing and extracted-document persistence
from that global critical section, and moves command execution away from the WebView main
thread. It does not yet replace the primary connection with a full DB actor or introduce a
read pool. That larger change should be justified by the target-Mac contention benchmark and
must preserve the WAL/version constraints before adding more concurrent connections.

## Known remaining Stage 2 work

`save_extracted_document` still accepts `assets[].data` as JSON number arrays, up to the
existing 64 MiB aggregate limit. This stage moves the save operation to a worker connection,
but does not yet redesign the extracted-asset upload protocol. Stage 2 should introduce a
journaled per-asset binary staging API and only then remove `number[]` asset payloads; doing
that safely requires lifecycle/recovery coverage, not a one-off endpoint.

## Verification commands

```bash
python3 -m unittest discover -s benchmark/phase1-parser-bakeoff/scripts -p 'test_*py' -v
npm test
npm run build
cargo fmt --manifest-path src-tauri/Cargo.toml -- --check
cargo test --manifest-path src-tauri/Cargo.toml
cargo check --manifest-path src-tauri/Cargo.toml
```

The Python regression suite is intentionally separate from `npm run check`; it checks the
parser benchmark and cross-language source contracts. Full frontend and Rust compilation
must run with the repository's supported local toolchain (Node >=24.12, Rust toolchain, and
normal Tauri platform dependencies). The current analysis container has Node 22.16, no
`node_modules`, and no Rust toolchain, so it cannot provide those native build results.
