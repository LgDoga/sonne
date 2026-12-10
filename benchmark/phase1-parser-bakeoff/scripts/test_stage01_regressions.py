"""Source-level regression guards for the Stage 0/1 parser and storage boundaries.

These checks complement the Rust and TypeScript test suites. They guard the cross-language
contracts (Tauri raw IPC, binary responses, worker DB policy) that otherwise fail only at runtime.
"""

from pathlib import Path
import re
import unittest

ROOT = Path(__file__).resolve().parents[3]


def read(relative: str) -> str:
    return (ROOT / relative).read_text(encoding="utf-8")


class Stage01RegressionTests(unittest.TestCase):
    def test_officeparser_chunks_config_is_nested_under_chunks_config(self):
        source = read("benchmark/phase1-parser-bakeoff/officeparser-bakeoff.ts")
        match = re.search(
            r'\.to\("chunks",\s*\{(?P<body>.*?)\n\s*\}\);', source, re.DOTALL
        )
        self.assertIsNotNone(match, "OfficeParser locator chunk call must exist")
        body = match.group("body")
        self.assertRegex(body, r"chunksConfig\s*:\s*\{")
        for option in ("strategy", "splitBy", "maxChunkSize", "includeMetadata"):
            self.assertRegex(body, rf"chunksConfig\s*:\s*\{{[\s\S]*?\b{option}\s*:")

    def test_attachment_and_archive_chunk_reads_use_binary_responses(self):
        attachment_rust = read("src-tauri/src/storage/attachments.rs")
        archive_rust = read("src-tauri/src/storage/archive.rs")
        file_reader = read("src/fileReader.ts")
        archive_ui = read("src/components/ArchiveBrowser.tsx")

        self.assertIn("Result<tauri::ipc::Response, String>", attachment_rust)
        self.assertIn("Result<tauri::ipc::Response, String>", archive_rust)
        self.assertIn("tauri::ipc::Response::new(buffer)", attachment_rust)
        self.assertIn("tauri::ipc::Response::new(buffer)", archive_rust)
        self.assertIn('invoke<ArrayBuffer>("read_attachment_chunk"', file_reader)
        self.assertIn('invoke<ArrayBuffer>("read_archive_entry_chunk"', archive_ui)
        self.assertIn("const STORED_READ_CHUNK_SIZE = 4 * 1024 * 1024", file_reader)
        self.assertIn("const CHUNK_SIZE = 4 * 1024 * 1024", archive_ui)
        self.assertNotIn('invoke<number[]>("read_attachment_chunk"', file_reader)
        self.assertNotIn('invoke<number[]>("read_archive_entry_chunk"', archive_ui)
        self.assertIn("bytes.byteLength < requestedLength", archive_ui)
        self.assertNotIn("bytes.length < requestedLength", archive_ui)
        for source, command in (
            (attachment_rust, "read_attachment_chunk"),
            (archive_rust, "read_archive_entry_chunk"),
        ):
            self.assertRegex(
                source,
                rf"(?s)#\[tauri::command\]\s*pub async fn {command}\(.*?spawn_blocking",
            )

    def test_clipboard_image_uses_raw_request_body_and_headers(self):
        rust = read("src-tauri/src/storage/import.rs")
        frontend = read("src/components/ChatInput.tsx")
        self.assertIn("request: Request<'_>", rust)
        self.assertIn("InvokeBody::Raw(bytes)", rust)
        self.assertIn('.headers()\n            .get(name)', rust)
        self.assertIn('"x-sonne-chat-id": chatId', frontend)
        self.assertIn('"x-sonne-mime-type": file.type', frontend)
        self.assertIn('const data = new Uint8Array(await file.arrayBuffer())', frontend)
        self.assertNotIn("Array.from(new Uint8Array(await file.arrayBuffer()))", frontend)

    def test_worker_connection_requires_wal_supported_sqlite_and_current_schema(self):
        rust = read("src-tauri/src/storage/mod.rs")
        self.assertIn("pub fn open_worker(&self) -> Result<Self, String>", rust)
        self.assertIn('"PRAGMA journal_mode"', rust)
        self.assertIn('sqlite_version_at_least(&sqlite_version, (3, 54, 0))', rust)
        self.assertIn("schema_version != SCHEMA_VERSION", rust)
        self.assertIn("fn opens_a_worker_connection_without_reinitializing_the_database()", rust)

    def test_file_imports_and_extracted_document_saves_release_global_mutex_before_work(self):
        importer = read("src-tauri/src/storage/import.rs")
        processing = read("src-tauri/src/storage/processing.rs")
        self.assertIn("static IMPORT_GATE: tauri::async_runtime::Mutex<()>", importer)
        self.assertIn("tauri::async_runtime::Mutex::const_new(())", importer)
        self.assertIn("let mut worker = storage.open_worker()?;", importer)
        self.assertIn("drop(storage);\n\n            worker.import_selected_paths", importer)
        self.assertIn("storage.open_worker()?", processing)
        self.assertIn("save_extracted_document_with_storage(worker, input)", processing)
        self.assertIn("tauri::async_runtime::spawn_blocking", processing)
        self.assertRegex(
            processing,
            r"#\[tauri::command\]\s*pub async fn read_attachment_document_asset\([\s\S]*?spawn_blocking",
        )

    def test_composer_mutations_are_serialized_with_import_jobs(self):
        commands = read("src-tauri/src/storage/commands.rs")
        attachments = read("src-tauri/src/storage/attachments.rs")
        importer = read("src-tauri/src/storage/import.rs")
        self.assertIn("pub(super) async fn with_import_gate", importer)
        self.assertIn("IMPORT_GATE.blocking_lock()", importer)
        for function in (
            "start_turn", "delete_chat", "add_attachment_reference",
            "remove_attachment_reference", "rewind_chat",
        ):
            match = re.search(
                rf"pub async fn {function}\([\s\S]*?\n\}}", commands
            )
            self.assertIsNotNone(match, f"command {function} must exist")
            self.assertIn("with_import_gate(||", match.group(0), function)
        promote = re.search(
            r"#\[tauri::command\]\s*pub async fn promote_composer_attachments\([\s\S]*?\n\}",
            attachments,
        )
        self.assertIsNotNone(promote)
        self.assertIn("with_import_gate(||", promote.group(0))

    def test_storage_commands_do_not_execute_synchronously_on_webview_main_thread(self):
        storage_root = ROOT / "src-tauri/src/storage"
        annotations = []
        for path in storage_root.rglob("*.rs"):
            source = path.read_text(encoding="utf-8")
            annotations.extend(re.findall(r"#\[tauri::command(?:[^]]*)\]", source))
        self.assertGreaterEqual(len(annotations), 40)
        synchronous_handlers = []
        asynchronous_handlers = []
        for path in storage_root.rglob("*.rs"):
            source = path.read_text(encoding="utf-8")
            synchronous_handlers.extend(
                re.findall(r"#\[tauri::command\]\s*pub fn\s+(\w+)", source)
            )
            asynchronous_handlers.extend(
                re.findall(r"#\[tauri::command\]\s*pub async fn\s+(\w+)", source)
            )
        self.assertEqual(set(synchronous_handlers), {"import_attachments", "import_files"})
        self.assertIn("save_extracted_document", asynchronous_handlers)
        self.assertGreaterEqual(annotations.count("#[tauri::command(async)]"), 30)
        self.assertIn("import_clipboard_image", asynchronous_handlers)
        self.assertIn("read_attachment_chunk", asynchronous_handlers)
        self.assertIn("read_archive_entry_chunk", asynchronous_handlers)
        self.assertIn("read_attachment_document_asset", asynchronous_handlers)
        for command in (
            "start_turn", "delete_chat", "add_attachment_reference",
            "remove_attachment_reference", "rewind_chat",
        ):
            self.assertIn(command, asynchronous_handlers)
        # The only synchronous storage wrappers merely open the native picker or schedule work.
        importer = read("src-tauri/src/storage/import.rs")
        self.assertIn("#[tauri::command]\npub fn import_attachments", importer)
        self.assertIn("#[tauri::command]\npub fn import_files", importer)
        self.assertIn("pub async fn import_clipboard_image", importer)
        self.assertIn("pub async fn save_extracted_document", read("src-tauri/src/storage/processing.rs"))

    def test_runtime_instruction_command_does_not_run_on_webview_main_thread(self):
        source = read("src-tauri/src/lib.rs")
        self.assertRegex(
            source,
            r"#\[tauri::command\(async\)\]\s*fn get_runtime_instructions\(",
        )

    def test_binary_read_commands_scope_storage_guards_before_await(self):
        cases = (
            ("src-tauri/src/storage/attachments.rs", "read_attachment_chunk"),
            ("src-tauri/src/storage/archive.rs", "read_archive_entry_chunk"),
            ("src-tauri/src/storage/processing.rs", "read_attachment_document_asset"),
        )
        for relative, command in cases:
            source = read(relative)
            match = re.search(
                rf"pub async fn {command}\([\s\S]*?\n\}}", source
            )
            self.assertIsNotNone(match, f"{command} must exist")
            body = match.group(0)
            self.assertRegex(
                body,
                r"let file = \{[\s\S]*?\n    \};\s*\n\s*tauri::async_runtime::spawn_blocking",
            )
            code_without_comments = re.sub(r"(?m)//.*$", "", body)
            self.assertNotIn("drop(storage)", code_without_comments)
            self.assertIn("let mut file = file;", body)

    def test_mixed_multi_file_image_prompt_does_not_skip_document_retrieval(self):
        app = read("src/features/attachments/prepareAttachmentContext.ts") + "\n" + read("src/features/attachments/collectDocumentEvidence.ts")
        context = read("src/contextManager.ts")
        self.assertIn("const imageOnlyAnalysisRequest = isImageOnlyAnalysisRequest(prompt);", app)
        self.assertIn("isFullAttachmentAnalysisRequest(prompt)", app)
        self.assertIn("if (!imageOnlyAnalysisRequest && !fullDocumentSummaryRequest)", app)
        self.assertIn("if (!v2Files && (explicitImageAnalysis || (fullDocumentSummaryRequest && !imageOnlyAnalysisRequest)) && contextAttachmentSources.length > 0)", app)
        self.assertIn("if (imageOnlyAnalysisRequest) continue;", app)
        self.assertIn("summaryFailures.length > 0", app)
        self.assertIn("export function isFullAttachmentAnalysisRequest", context)
        self.assertIn("export function isImageOnlyAnalysisRequest", context)

    def test_vision_embedding_reuses_the_claim_token_worker(self):
        app = read("src/features/attachments/collectLegacyVision.ts")
        reader = read("src/fileReader.ts")
        rust = read("src-tauri/src/storage/processing.rs")
        self.assertIn("await retryStoredAttachmentEmbeddings(attachment)", app)
        self.assertNotIn('"get_document_embedding_batch",\n                  { documentId, limit: 64 }', app)
        self.assertIn("await existing", reader)
        declaration = app.index("const visionAttachmentByDocument = new Map")
        asset_iteration = app.index("for (const asset of assets)")
        self.assertLess(declaration, asset_iteration, "Vision attachment map must exist before assets are enumerated")
        self.assertIn("reset_document_embedding_job(&transaction, &document_id, timestamp)?", rust)
        self.assertIn("reopen_completed_embedding_job_if_incomplete(connection, document_id, timestamp)?", rust)
        self.assertIn("LEFT JOIN document_vectors_nomic v", rust)
        self.assertIn("completed_embedding_job_with_missing_chunk_vectors_is_reopened_and_claimed", rust)
        self.assertIn("completed_embedding_job_with_missing_vector_index_row_is_reopened_and_claimed", rust)

    def test_document_asset_reads_use_binary_response(self):
        rust = read("src-tauri/src/storage/processing.rs")
        app = read("src/features/attachments/collectLegacyVision.ts")
        self.assertIn("Result<tauri::ipc::Response, String>", rust)
        self.assertIn("tauri::ipc::Response::new(bytes)", rust)
        self.assertIn('invoke<ArrayBuffer>("read_attachment_document_asset"', app)
        self.assertIn("new Uint8Array(bytes)", app)
        self.assertIn("bytes: bytes.byteLength", app)
        self.assertNotIn("bytes: bytes.length", app)

    def test_document_summary_map_reduce_uses_token_bounded_groups_and_checks_ollama_completion(self):
        summaries = read("src/documentSummaries.ts")
        budget = read("src/documentSummaryBudget.ts")
        self.assertIn('const SUMMARY_VERSION = "sonne-map-reduce-v2-context-bounded"', summaries)
        self.assertIn("packItemsByEstimatedTokens(", summaries)
        self.assertIn("resolveSummaryInputBudget(modelName, options)", summaries)
        self.assertIn("MAX_MAP_GROUP_SIZE", summaries)
        self.assertIn("MAX_REDUCE_GROUP_SIZE", summaries)
        self.assertIn("terminal.done_reason", summaries)
        self.assertIn("reachedSummaryOutputLimit(doneReason, evalCount, effectiveOutputTokens)", summaries)
        self.assertIn("splitTextIntoTokenBoundedChunks", budget)
        self.assertIn('chunks.join("") !== text', budget)

    def test_full_multidocument_analysis_consolidates_sources_and_fails_closed(self):
        app = read("src/features/attachments/buildDocumentPrompt.ts")
        summaries = read("src/documentSummaries.ts")
        self.assertIn("synthesizeDocumentSummaries", app)
        self.assertIn("summarySources.length !== sourceCount", app)
        self.assertIn("contextSections.filter((section) => section.kind !== \"document-summary\")", app)
        self.assertIn("expectedSegmentIds", summaries)
        self.assertIn("coveredSegments", summaries)
        self.assertIn("sourcePartCounts", summaries)
        self.assertIn("sourceIndexes", summaries)
        self.assertIn("preserveWhole: true", app)
        self.assertIn("section.preserveWhole", read("src/contextManager.ts"))
        self.assertIn("reachedSummaryOutputLimit", summaries)

    def test_explicit_all_historical_attachments_are_not_silently_capped(self):
        resolver = read("src/attachmentResolver.ts")
        app = read("src/features/attachments/prepareAttachmentContext.ts") + "\n" + read("src/features/attachments/collectDocumentEvidence.ts")
        self.assertIn("const defaultLimit = allRequested ? selected.length", resolver)
        self.assertIn("historicalAttachmentResolution.omittedCount > 0", app)
        self.assertIn("Повний аналіз не запущено", app)
        self.assertIn("Повний аналіз перервано: історичне вкладення", app)


if __name__ == "__main__":
    unittest.main()
