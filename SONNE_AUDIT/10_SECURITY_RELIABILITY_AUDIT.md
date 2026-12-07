# 10 — Security & Reliability Audit

- **Date:** 2026-12-07
- **Repository:** `LgDoga/sonne`
- **Audit branch:** `audit/sonne-full-project-audit`
- **Audited source branch:** `fix/agent-coverage-integrity-20261202`
- **Pinned source HEAD:** `01672a87985bb4b9a932060cfa4ce68e39a19f9e`
- **Prior audit checkpoint:** `SONNE_AUDIT/CHECKPOINTS/CHECKPOINT_09_PERFORMANCE.md`
- **Status:** Read-only source/configuration review completed. Runtime exploitability, adversarial fixtures, dependency advisory scan and packaged WebView behavior NOT VERIFIED.
- **Scope:** Tauri security configuration and capabilities, IPC boundaries, preview protocol, blob path handling, archive extraction, sidecar process/JSONL framing, privacy defaults, dependency lockfiles, error/recovery boundaries.

## 1. Executive summary

The inspected source contains several meaningful defensive controls:

- Tauri capabilities are explicitly scoped to the main window and currently grant `core:default` and `opener:default`.
- The custom `sonne-file` preview protocol accepts only GET/HEAD, validates two identifier-like path segments, resolves a chat/reference pair through the database, restricts MIME types, limits responses/ranges to 2 MiB, sets `X-Content-Type-Options: nosniff`, and attaches a restrictive per-response CSP.
- Blob storage validates internal relative-path shape, rejects symlinked storage directories and blob targets, checks canonical containment, and hashes content.
- ZIP/TAR extraction rejects traversal-like paths, ZIP symlinks and TAR links/special entries; it uses temporary files created with `create_new`, per-entry and aggregate decompression budgets, an entry-count limit and nested-depth limit.
- The Agent Runtime is spawned directly with `Command::new` and explicit arguments (not through a shell), uses a fixed command protocol, validates command schemas with Zod, scopes host calls to a Rust-assigned task UUID, and disables known Mastra/OpenTelemetry telemetry defaults before importing runtime modules.

One confirmed application-level security hardening gap was found: the main WebView has no configured CSP. Tauri's official v2 documentation states CSP protection is enabled only when set in Tauri configuration and describes it as an important WebView security control. The preview-specific CSP does not compensate for the missing policy on the main application document.

A second resource-exhaustion concern is already tracked as F-027: Rust's `BufRead::lines()` materializes a complete sidecar stdout line before applying the 8 MiB frame check. Source ordering is confirmed; exploitability and practical memory impact remain provisional because no adversarial runtime test was run.

No evidence in this stage establishes a remotely exploitable vulnerability, arbitrary code execution, or data exfiltration. Do not overstate the CSP gap as a demonstrated exploit.

## 2. Tauri configuration and capabilities

### 2.1 Main WebView CSP — confirmed hardening gap

Evidence:
- `src-tauri/tauri.conf.json`: `app.security.csp` is explicitly `null`.
- `src-tauri/capabilities/default.json`: capability `default` is bound to window `main` and grants `core:default`, `opener:default`.
- Official Tauri v2 CSP guidance: https://v2.tauri.app/security/csp/
- Official configuration reference: https://v2.tauri.app/reference/config/#securityconfig

Tauri documents that CSP protection is enabled only if set in the configuration and recommends a restrictive policy. Therefore, the main bundled HTML/WebView currently has no application-defined CSP policy. This reduces defense-in-depth against script injection if an upstream rendering/parser/markdown/preview defect is later found.

The separate preview protocol in `src-tauri/src/storage/preview.rs` sets `Content-Security-Policy: default-src 'none'; sandbox` on preview responses. That is a positive control but applies to the custom file response, not the main app document.

- **Finding:** F-028
- **Severity:** P2 — Medium (security hardening gap; no exploit demonstrated)
- **Status:** CONFIRMED (configuration fact and missing policy)
- **Recommendation:** Design a restrictive production and development CSP from actual resource requirements; explicitly allow only required Tauri IPC/custom scheme/Ollama local endpoints and local assets. Validate packaged and dev builds, including PDF/image preview and model connectivity, before enabling.
- **Do not:** blindly copy a generic policy or add broad `unsafe-eval`, wildcard hosts or unrestricted remote origins.

### 2.2 Capability scope

The checked capability file is small and scoped to `main`; no filesystem or shell plugin permission is present in this capability. The Rust backend itself exposes application commands through `generate_handler!`, so the capability file alone is not a complete authorization audit. Need inspect all capability files and command/plugin permission semantics in a later integration/security pass if the tree changes.

The application initializes the dialog plugin and uses `DialogExt` from Rust. The reviewed capability does not show broad filesystem access. No evidence of an enabled Tauri asset protocol scope was found in the reviewed configuration.

**NOT VERIFIED:** all platform-specific capability files, generated permission manifests, release bundle runtime permissions and plugin permission behavior under macOS/Windows.

## 3. IPC and trust boundaries

### 3.1 Tauri command boundary

Evidence:
- `src-tauri/src/lib.rs`: command registration is explicit; application commands are registered individually.
- Storage commands accept typed Rust parameters and route file operations through storage functions.
- `src-tauri/src/storage/processing.rs`: document-asset reads validate extractor/version and authorize the asset through the exact chat/message/reference/attachment-version relationship before opening the blob.
- `src-tauri/src/agent_runtime.rs`: host requests require a registered method, object params, an active task UUID and equality between requested and assigned task IDs.

Positive controls:
- No generic arbitrary filesystem command or shell execution command was identified in the registered command list.
- SQL uses parameterized rusqlite queries in inspected paths.
- Asset reads are bound to a validated attachment reference and have a 16 MiB read cap.
- Outgoing Rust-to-Node frames are serialized and checked against 8 MiB before writing.
- Agent host bridge methods use a Zod enum; responses have discriminated schemas; scoped host bridge prevents a model-supplied `taskId` override.

**NOT VERIFIED:** exhaustive parameter-length/type validation for every registered storage command; malicious renderer/IPC fuzzing; command allowlist behavior in compiled builds.

### 3.2 Agent Runtime frame reader — F-027 carry-forward

Evidence:
- `src-tauri/src/agent_runtime.rs`: `BufReader::lines()` yields a fully materialized `String`; only afterward is `line.len() > MAX_IPC_FRAME_BYTES` checked.
- `MAX_IPC_FRAME_BYTES` is 8 MiB.
- `agent-runtime/src/index.ts` also checks incoming line byte length after Node's readline `line` event has materialized the string.
- `agent-runtime/src/protocol.ts` adds a 1 MiB command parser check, also after receiving the line.

This is a confirmed validation-order/resource-boundary weakness, but the current finding remains PROVISIONAL for practical impact because the sidecar is a locally spawned process and no oversized/no-newline test was run. It must not be described as a confirmed exploitable vulnerability.

Recommendation: use bounded incremental byte framing on both sides, define oversized-frame drain/close behavior, and test no-newline streams and invalid UTF-8.

## 4. Filesystem and blob path safety

Evidence:
- `src-tauri/src/storage/blobs.rs`:
  - storage root and child directories are inspected with `symlink_metadata`;
  - symlinked or non-directory storage roots/subdirectories are rejected;
  - child directories are canonicalized and required to remain directly beneath their expected parent;
  - blob relative paths must have exactly `blobs/<2-hex-prefix>/<64-lowercase-hex>.blob`;
  - blob targets that are symlinks or non-regular files are rejected;
  - resolved blob paths are checked against canonical storage roots.
- `src-tauri/src/storage/archive.rs`: archive blob lookup rejects non-normal path components, symlink targets and canonical paths outside the blobs directory.
- `src-tauri/src/storage/preview.rs`: the URL path is not treated as a filesystem path; it is parsed as two constrained identifiers and resolved via an authorized database reference.

Assessment: strong lexical and canonical-path controls are present in the inspected blob and preview paths.

**NOT VERIFIED:** race testing against concurrent symlink replacement between validation and open; macOS APFS/Windows reparse-point behavior; permission/ownership hardening of app-data directories; malicious filesystem actor model. Canonicalize-then-open sequences should be stress-tested if the threat model includes another local process able to mutate Sonne's private storage directories.

## 5. Archive bombs, decompression and traversal

Evidence from `src-tauri/src/storage/archive.rs`:
- `MAX_ARCHIVE_ENTRIES = 10,000`.
- `MAX_ARCHIVE_TOTAL_SIZE = 1 GiB` across the shared recursive `ArchiveBudget`.
- `MAX_ARCHIVE_ENTRY_SIZE = 512 MiB`.
- nested archive depth is limited to 32.
- extracted data is streamed to a uniquely named temporary file using `create_new`, bounded by `entry_limit + 1`, and rejected if it exceeds the limit.
- ZIP entry paths reject traversal; ZIP symlinks and entries without an enclosed name are marked unsupported.
- TAR symlinks, hard links and special filesystem entries are not extracted.
- path validation rejects absolute paths, backslashes, NUL, parent components, drive-like colon components and control characters.
- encrypted ZIP entries are recorded unsupported rather than extracted.

Assessment: meaningful archive-bomb and path traversal defenses exist. The shared budget is passed recursively, which is important: limits are not reset for every nested archive.

**NOT VERIFIED:** malformed archive fuzzing; CPU/time limits for pathological compression streams; memory/CPU behavior near the 1 GiB extraction ceiling; ZIP64 edge cases; duplicate/case-colliding paths; filesystem race tests; crash cleanup of temporary files and partially created archive records. Resource caps reduce exposure but do not prove parser robustness.

## 6. Preview/WebView content handling

Evidence from `src-tauri/src/storage/preview.rs`:
- only GET/HEAD accepted;
- path consists of exactly two segments, each limited to ASCII alphanumeric and hyphen;
- reference must resolve for the supplied chat through `get_preview_blob`;
- response MIME allowlist is limited to PDF and common image/text types; all other types become `application/octet-stream`;
- filename is reduced to a conservative ASCII character set;
- `X-Content-Type-Options: nosniff`;
- `Content-Security-Policy: default-src 'none'; sandbox`;
- single byte ranges only, maximum response/range size 2 MiB;
- large files require bounded range requests.

Assessment: this preview handler is substantially more defensive than directly exposing arbitrary blob paths or trusting file-provided MIME types.

**NOT VERIFIED:** frontend rendering/sanitization of extracted HTML/Markdown; PDF.js sandbox behavior; whether any document-derived HTML is inserted using unsafe HTML APIs; cross-origin behavior of the custom scheme; browser-specific handling across WebKit/WebView2.

## 7. External process execution and local network

### 7.1 Node sidecar

Evidence:
- `src-tauri/src/agent_runtime.rs` invokes `Command::new(&node_binary)`, passes the entrypoint as an argument, sets a controlled working directory and explicit environment variables, and pipes stdin/stdout/stderr.
- It does not construct a shell command string or invoke a shell.
- Production runtime path is resolved from packaged sidecar/resource candidates; development can use `SONNE_DEV_NODE` or PATH.
- `SONNE_AGENT_MODEL` is length-limited, rejects control characters and cloud-suffixed model names.
- Mastra/OpenTelemetry telemetry flags are set to disabled.
- `agent-runtime/src/privacy.ts` enforces telemetry opt-outs before dynamic imports.

Assessment: no shell-injection path was identified in the inspected process launch. Development PATH and environment overrides are trusted local developer configuration; release packaging must ensure the sidecar path is the expected signed/bundled executable.

### 7.2 Local network / Ollama

The runtime is configured for local model use and rejects model names with cloud suffixes. This does not by itself prove every network request is loopback-only. Ollama endpoint configuration and all HTTP clients must be reviewed in Stage 13/Stage 12, and runtime network monitoring is required to prove no unexpected outbound traffic.

**NOT VERIFIED:** firewall-level network behavior, DNS/HTTP traffic capture, custom endpoint override behavior, model-provider transitive telemetry, release environment inheritance.

## 8. Dependency and supply-chain security

Lockfiles are present:
- root `package-lock.json`;
- `agent-runtime/package-lock.json` (presence to be confirmed in repository tree);
- `src-tauri/Cargo.lock`.

The root lockfile records exact resolved package versions and integrity hashes. Cargo.lock is committed. Lockfiles improve reproducibility but do not establish that dependencies are free of known vulnerabilities.

**NOT VERIFIED:**
- `npm audit` / OSV / GitHub Dependabot advisory scan at the pinned commit;
- `cargo audit` / RustSec advisory scan;
- transitive dependency reachability and exploitability;
- license policy and provenance review (covered in Stage 12);
- sidecar binary provenance/signature verification;
- SBOM generation.

No vulnerability IDs or vulnerable packages are asserted in this report because no advisory database scan was run.

## 9. Reliability and data integrity

Reliability concerns already registered in earlier stages remain relevant:
- F-002/F-021/F-022: assistant response durability and UI/database disagreement.
- F-009/F-017: timeout does not stop underlying agent execution and task host scope can be cleared while work continues.
- F-013/F-014: archive cleanup/depth consistency.
- F-015: missing vector index repair path.
- F-018/F-019: task recovery and reuse of worker results.
- F-027: sidecar frame allocation before size enforcement.

The archive and blob layers include explicit size limits, journaling, temporary-file creation and recovery mechanisms. However, this stage did not run crash injection, filesystem fault injection, SQLite corruption tests or cancellation race tests.

## 10. Findings

### F-028 — Main Tauri WebView has no configured Content Security Policy

- **Category:** Security / WebView hardening
- **Component:** Tauri main application WebView
- **Severity:** P2 — Medium
- **Status:** CONFIRMED
- **Evidence level:** source/configuration confirmed; no exploit demonstrated.
- **Affected files and locations:**
  - `src-tauri/tauri.conf.json`: `app.security.csp = null`.
  - `src-tauri/src/storage/preview.rs`: preview-only CSP is set on custom file responses.
- **Technical evidence:** The main app config explicitly sets CSP to null. Tauri v2 official documentation says CSP protection is enabled only when configured and recommends a restrictive policy. The preview handler independently adds `default-src 'none'; sandbox`, but that header applies to preview responses rather than the main app document.
- **Trigger / reproduction conditions:** Static configuration inspection; confirm effective packaged response headers in a built WebView before claiming runtime behavior.
- **Mechanism:** The primary application document does not receive an application-defined CSP from Tauri configuration, reducing defense-in-depth against script injection.
- **Root cause:** Main WebView security policy was left unset.
- **System impact:** If an XSS or unsafe document-rendering flaw exists elsewhere, the absence of CSP removes an important containment layer.
- **Potential consequences:** Greater impact from a future or undiscovered script-injection path; no such exploit was established in this stage.
- **Recommended direction:** Define a least-privilege CSP for production and a separately constrained dev CSP. Allow only required local assets, Tauri IPC, custom scheme and explicitly required local Ollama endpoints. Validate build output and runtime behavior.
- **Dependencies / related findings:** F-001 architecture coupling; F-007 preview lifecycle; Stage 11 release tests; Stage 12 dependency review; Stage 13 integration.
- **Acceptance criteria:** Packaged WebView receives the intended CSP; scripts/styles/assets/IPC/model requests needed by the app continue to work; remote/untrusted origins and inline execution are blocked unless explicitly justified; preview remains isolated.
- **Discovered during:** Stage 10 — Security & Reliability.

## 11. NOT VERIFIED / required security validation

1. Run dependency advisory scans against both npm lockfiles and Cargo.lock at the pinned source SHA.
2. Build and inspect effective CSP headers for dev and packaged macOS builds; repeat Windows if supported.
3. Fuzz ZIP/TAR/GZIP path and decompression edge cases, including ZIP64 and malformed headers.
4. Test symlink and reparse-point races in private storage directories.
5. Feed the Rust and Node IPC readers oversized frames, huge no-newline streams, invalid UTF-8 and malformed JSON while measuring bounded memory.
6. Exercise malicious/untrusted document content through Markdown, HTML and PDF preview.
7. Capture network traffic during startup, chat, embedding, Vision and Agent Runtime operations to verify local-only behavior.
8. Run crash/cancellation fault injection during import, archive extraction, embedding persistence and agent task execution.
9. Verify packaged sidecar binary provenance, permissions and runtime path resolution.
10. Audit every registered Tauri command's parameter bounds and authorization assumptions.

## 12. Stage conclusion

The inspected implementation has substantial defensive work in blob path validation, archive extraction limits, preview response handling, task-scoped host calls and direct sidecar process invocation. The most material confirmed security gap in this stage is the missing main-WebView CSP (F-028). The oversized sidecar frame issue (F-027) remains provisional in exploitability and requires adversarial runtime validation. No code, dependencies, configuration, migrations or user data were changed.

**Stage 10 is complete as a source/configuration audit, not as a runtime security certification.**
