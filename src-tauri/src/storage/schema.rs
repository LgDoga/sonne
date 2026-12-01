pub const SCHEMA_VERSION: i64 = 8;

pub const INITIAL_SCHEMA: &str = r#"
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS chats (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY,
    chat_id TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'system')),
    content TEXT NOT NULL DEFAULT '',
    prompt_content TEXT,
    model_used TEXT,
    mode_used TEXT,
    created_at INTEGER NOT NULL,
    FOREIGN KEY (chat_id) REFERENCES chats(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_messages_chat_created
ON messages(chat_id, created_at);

-- One physical file per SHA-256 hash.
CREATE TABLE IF NOT EXISTS blobs (
    sha256 TEXT PRIMARY KEY,
    relative_path TEXT NOT NULL UNIQUE,
    original_size INTEGER NOT NULL CHECK (original_size >= 0),
    stored_size INTEGER NOT NULL CHECK (stored_size >= 0),
    storage_state TEXT NOT NULL DEFAULT 'original'
        CHECK (storage_state IN ('original', 'compressed', 'processing')),
    compression_format TEXT,
    created_at INTEGER NOT NULL,
    last_accessed_at INTEGER NOT NULL,
    verified_at INTEGER
);

CREATE TABLE IF NOT EXISTS attachments (
    id TEXT PRIMARY KEY,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS attachment_versions (
    id TEXT PRIMARY KEY,
    attachment_id TEXT NOT NULL,
    version_number INTEGER NOT NULL CHECK (version_number > 0),
    blob_sha256 TEXT NOT NULL,
    file_name TEXT NOT NULL,
    extension TEXT NOT NULL DEFAULT '',
    mime_type TEXT NOT NULL DEFAULT 'application/octet-stream',
    created_at INTEGER NOT NULL,
    UNIQUE (attachment_id, version_number),
    FOREIGN KEY (attachment_id) REFERENCES attachments(id) ON DELETE CASCADE,
    FOREIGN KEY (blob_sha256) REFERENCES blobs(sha256) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_attachment_versions_blob
ON attachment_versions(blob_sha256);

-- A reference may belong to a composer draft or a sent message.
-- Chat ownership allows safe cleanup when a chat is permanently deleted.
CREATE TABLE IF NOT EXISTS attachment_references (
    id TEXT PRIMARY KEY,
    chat_id TEXT NOT NULL,
    attachment_version_id TEXT NOT NULL,
    message_id TEXT,
    purpose TEXT NOT NULL CHECK (purpose IN ('composer', 'message')),
    position INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    FOREIGN KEY (chat_id) REFERENCES chats(id) ON DELETE CASCADE,
    FOREIGN KEY (message_id) REFERENCES messages(id) ON DELETE CASCADE,
    FOREIGN KEY (attachment_version_id)
        REFERENCES attachment_versions(id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_attachment_refs_chat
ON attachment_references(chat_id, purpose, position);

CREATE INDEX IF NOT EXISTS idx_attachment_refs_version
ON attachment_references(attachment_version_id);

CREATE INDEX IF NOT EXISTS idx_attachment_refs_message
ON attachment_references(message_id);

-- Extraction results are reusable for identical physical files.
CREATE TABLE IF NOT EXISTS extracted_documents (
    id TEXT PRIMARY KEY,
    blob_sha256 TEXT NOT NULL,
    extractor TEXT NOT NULL,
    extractor_version TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'processing', 'completed', 'failed')),
    language TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    UNIQUE (blob_sha256, extractor, extractor_version),
    FOREIGN KEY (blob_sha256) REFERENCES blobs(sha256) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS document_chunks (
    id TEXT PRIMARY KEY,
    document_id TEXT NOT NULL,
    ordinal INTEGER NOT NULL CHECK (ordinal >= 0),
    content TEXT NOT NULL,
    token_count INTEGER,
    start_offset INTEGER,
    end_offset INTEGER,
    UNIQUE (document_id, ordinal),
    FOREIGN KEY (document_id) REFERENCES extracted_documents(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_document_chunks_document
ON document_chunks(document_id, ordinal);

-- Embeddings are versioned by model name; vectors are stored as float32 BLOBs.
CREATE TABLE IF NOT EXISTS embeddings (
    chunk_id TEXT NOT NULL,
    model_name TEXT NOT NULL,
    dimensions INTEGER NOT NULL CHECK (dimensions > 0),
    vector BLOB NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (chunk_id, model_name),
    FOREIGN KEY (chunk_id) REFERENCES document_chunks(id) ON DELETE CASCADE
);

-- Full-text search is kept in sync with document_chunks.
CREATE VIRTUAL TABLE IF NOT EXISTS chunk_search USING fts5(
    chunk_id UNINDEXED,
    content,
    tokenize = 'unicode61 remove_diacritics 2'
);

CREATE TRIGGER IF NOT EXISTS document_chunks_ai
AFTER INSERT ON document_chunks
BEGIN
    INSERT INTO chunk_search(chunk_id, content)
    VALUES (new.id, new.content);
END;

CREATE TRIGGER IF NOT EXISTS document_chunks_ad
AFTER DELETE ON document_chunks
BEGIN
    DELETE FROM chunk_search WHERE chunk_id = old.id;
END;

CREATE TRIGGER IF NOT EXISTS document_chunks_au
AFTER UPDATE OF content ON document_chunks
BEGIN
    DELETE FROM chunk_search WHERE chunk_id = old.id;
    INSERT INTO chunk_search(chunk_id, content)
    VALUES (new.id, new.content);
END;

-- Crash-safe journal for filesystem operations.
CREATE TABLE IF NOT EXISTS storage_operations (
    id TEXT PRIMARY KEY,
    operation_type TEXT NOT NULL,
    blob_sha256 TEXT,
    source_path TEXT,
    target_path TEXT,
    state TEXT NOT NULL
        CHECK (state IN (
            'PENDING',
            'PROCESSING',
            'VERIFYING',
            'COMMITTING',
            'COMPLETED',
            'FAILED'
        )),
    metadata_json TEXT,
    error_message TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    FOREIGN KEY (blob_sha256) REFERENCES blobs(sha256) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_storage_operations_state
ON storage_operations(state, updated_at);

CREATE TABLE IF NOT EXISTS storage_metadata (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

INSERT OR IGNORE INTO storage_metadata(key, value)
VALUES ('schema_version', '1');
"#;

pub const MIGRATION_2_TO_3: &str = r#"
CREATE VIRTUAL TABLE IF NOT EXISTS document_vectors_nomic USING vec0(
    chunk_id TEXT PRIMARY KEY,
    embedding float[768] distance_metric=cosine
);
"#;

pub const MIGRATION_1_TO_2: &str = r#"
ALTER TABLE extracted_documents ADD COLUMN detected_format TEXT;
ALTER TABLE extracted_documents ADD COLUMN metadata_json TEXT;
ALTER TABLE extracted_documents ADD COLUMN content_relative_path TEXT;
ALTER TABLE extracted_documents ADD COLUMN preview_relative_path TEXT;
ALTER TABLE extracted_documents ADD COLUMN error_code TEXT;
ALTER TABLE extracted_documents ADD COLUMN error_message TEXT;
ALTER TABLE extracted_documents ADD COLUMN processed_at INTEGER;
ALTER TABLE extracted_documents ADD COLUMN source_size INTEGER;

CREATE TABLE document_sections (
    id TEXT PRIMARY KEY,
    document_id TEXT NOT NULL,
    parent_id TEXT,
    section_type TEXT NOT NULL CHECK (
        section_type IN (
            'root', 'page', 'sheet', 'slide', 'chapter', 'table',
            'paragraph', 'header', 'footer', 'notes', 'archive_entry'
        )
    ),
    title TEXT,
    ordinal INTEGER NOT NULL DEFAULT 0,
    metadata_json TEXT,
    created_at INTEGER NOT NULL,
    FOREIGN KEY (document_id) REFERENCES extracted_documents(id) ON DELETE CASCADE,
    FOREIGN KEY (parent_id) REFERENCES document_sections(id) ON DELETE CASCADE
);

CREATE INDEX idx_document_sections_document
ON document_sections(document_id, ordinal);

CREATE INDEX idx_document_sections_parent
ON document_sections(parent_id, ordinal);

ALTER TABLE document_chunks ADD COLUMN section_id TEXT REFERENCES document_sections(id) ON DELETE SET NULL;
ALTER TABLE document_chunks ADD COLUMN chunk_type TEXT NOT NULL DEFAULT 'text';
ALTER TABLE document_chunks ADD COLUMN metadata_json TEXT;

CREATE INDEX idx_document_chunks_section
ON document_chunks(section_id, ordinal);

CREATE TABLE document_assets (
    id TEXT PRIMARY KEY,
    document_id TEXT NOT NULL,
    section_id TEXT,
    blob_sha256 TEXT,
    asset_type TEXT NOT NULL,
    mime_type TEXT,
    file_name TEXT,
    metadata_json TEXT,
    ordinal INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    FOREIGN KEY (document_id) REFERENCES extracted_documents(id) ON DELETE CASCADE,
    FOREIGN KEY (section_id) REFERENCES document_sections(id) ON DELETE SET NULL,
    FOREIGN KEY (blob_sha256) REFERENCES blobs(sha256) ON DELETE SET NULL
);

CREATE INDEX idx_document_assets_document
ON document_assets(document_id, ordinal);

CREATE TABLE archive_entries (
    id TEXT PRIMARY KEY,
    document_id TEXT NOT NULL,
    parent_id TEXT,
    entry_path TEXT NOT NULL,
    entry_name TEXT NOT NULL,
    entry_type TEXT NOT NULL CHECK (
        entry_type IN ('file', 'directory', 'archive', 'unsupported')
    ),
    nested_depth INTEGER NOT NULL DEFAULT 0 CHECK (nested_depth BETWEEN 0 AND 2),
    compression_method TEXT,
    compressed_size INTEGER,
    uncompressed_size INTEGER,
    blob_sha256 TEXT,
    nested_document_id TEXT,
    extraction_status TEXT NOT NULL DEFAULT 'pending',
    error_message TEXT,
    ordinal INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    FOREIGN KEY (document_id) REFERENCES extracted_documents(id) ON DELETE CASCADE,
    FOREIGN KEY (parent_id) REFERENCES archive_entries(id) ON DELETE CASCADE,
    FOREIGN KEY (blob_sha256) REFERENCES blobs(sha256) ON DELETE SET NULL,
    FOREIGN KEY (nested_document_id) REFERENCES extracted_documents(id) ON DELETE SET NULL
);

CREATE INDEX idx_archive_entries_document
ON archive_entries(document_id, ordinal);

CREATE INDEX idx_archive_entries_parent
ON archive_entries(parent_id, ordinal);

UPDATE storage_metadata SET value = '2' WHERE key = 'schema_version';
"#;

pub const MIGRATION_3_TO_4: &str = r#"

CREATE TABLE IF NOT EXISTS document_summaries (
    document_id TEXT PRIMARY KEY,
    summary TEXT NOT NULL DEFAULT '',
    model_name TEXT NOT NULL,
    summarizer_version TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'processing', 'completed', 'failed')),
    source_chunk_count INTEGER NOT NULL DEFAULT 0,
    error_message TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    FOREIGN KEY (document_id) REFERENCES extracted_documents(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_document_summaries_status
ON document_summaries(status, updated_at);

CREATE TABLE IF NOT EXISTS document_summary_parts (
    document_id TEXT NOT NULL,
    stage INTEGER NOT NULL CHECK (stage BETWEEN 0 AND 32),
    ordinal INTEGER NOT NULL CHECK (ordinal >= 0),
    content TEXT NOT NULL,
    source_chunk_count INTEGER NOT NULL DEFAULT 0,
    model_name TEXT NOT NULL,
    summarizer_version TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (document_id, stage, ordinal),
    FOREIGN KEY (document_id) REFERENCES extracted_documents(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_document_summary_parts_stage
ON document_summary_parts(document_id, stage, ordinal);

"#;

pub const MIGRATION_4_TO_5: &str = r#"
-- The operation journal must retain immutable blob hashes after blob metadata
-- is deleted. A foreign key with ON DELETE SET NULL destroys the recovery key.
CREATE TABLE storage_operations_v5 (
    id TEXT PRIMARY KEY,
    operation_type TEXT NOT NULL,
    blob_sha256 TEXT,
    source_path TEXT,
    target_path TEXT,
    state TEXT NOT NULL
        CHECK (state IN (
            'PENDING',
            'PROCESSING',
            'VERIFYING',
            'COMMITTING',
            'COMPLETED',
            'FAILED'
        )),
    metadata_json TEXT,
    error_message TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);

INSERT INTO storage_operations_v5 (
    id, operation_type, blob_sha256, source_path, target_path,
    state, metadata_json, error_message, created_at, updated_at
)
SELECT
    id, operation_type, blob_sha256, source_path, target_path,
    state, metadata_json, error_message, created_at, updated_at
FROM storage_operations;

DROP TABLE storage_operations;
ALTER TABLE storage_operations_v5 RENAME TO storage_operations;

CREATE INDEX idx_storage_operations_state
ON storage_operations(state, updated_at);

UPDATE storage_metadata SET value = '5' WHERE key = 'schema_version';
"#;

pub const MIGRATION_5_TO_6: &str = r#"
ALTER TABLE extracted_documents ADD COLUMN processing_token TEXT;
UPDATE storage_metadata SET value = '6' WHERE key = 'schema_version';
"#;

pub const MIGRATION_6_TO_7: &str = r#"
-- Extraction is now independently complete before semantic embeddings are built.
-- Keep the existing extracted_documents.status as the extraction state and store
-- the per-model semantic indexing lifecycle in its own durable table.
CREATE TABLE document_embedding_jobs (
    document_id TEXT NOT NULL,
    model_name TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'processing', 'completed', 'failed')),
    processing_token TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    completed_at INTEGER,
    error_code TEXT,
    error_message TEXT,
    PRIMARY KEY (document_id, model_name),
    FOREIGN KEY (document_id) REFERENCES extracted_documents(id) ON DELETE CASCADE
);

CREATE INDEX idx_document_embedding_jobs_status
ON document_embedding_jobs(status, updated_at);

-- Historical successful documents are already fully indexed. Failed embedding
-- jobs retain their failure diagnostic but become extraction-ready immediately.
INSERT INTO document_embedding_jobs (
    document_id, model_name, status, created_at, updated_at,
    completed_at, error_code, error_message
)
SELECT
    d.id,
    'nomic-embed-text:latest',
    CASE
        WHEN d.status = 'failed' AND d.error_code = 'embedding_failed'
            THEN 'failed'
        WHEN d.status = 'completed'
         AND (SELECT COUNT(*) FROM document_chunks c WHERE c.document_id = d.id) > 0
         AND (SELECT COUNT(*) FROM embeddings e
              JOIN document_chunks c ON c.id = e.chunk_id
              WHERE c.document_id = d.id
                AND e.model_name = 'nomic-embed-text:latest')
             = (SELECT COUNT(*) FROM document_chunks c WHERE c.document_id = d.id)
         AND (SELECT COUNT(*) FROM document_vectors_nomic v
              JOIN document_chunks c ON c.id = v.chunk_id
              WHERE c.document_id = d.id)
             = (SELECT COUNT(*) FROM document_chunks c WHERE c.document_id = d.id)
            THEN 'completed'
        ELSE 'pending'
    END,
    d.created_at,
    d.updated_at,
    CASE
        WHEN d.status = 'completed'
         AND (SELECT COUNT(*) FROM document_chunks c WHERE c.document_id = d.id) > 0
         AND (SELECT COUNT(*) FROM embeddings e
              JOIN document_chunks c ON c.id = e.chunk_id
              WHERE c.document_id = d.id
                AND e.model_name = 'nomic-embed-text:latest')
             = (SELECT COUNT(*) FROM document_chunks c WHERE c.document_id = d.id)
         AND (SELECT COUNT(*) FROM document_vectors_nomic v
              JOIN document_chunks c ON c.id = v.chunk_id
              WHERE c.document_id = d.id)
             = (SELECT COUNT(*) FROM document_chunks c WHERE c.document_id = d.id)
            THEN COALESCE(d.processed_at, d.updated_at)
        ELSE NULL
    END,
    CASE WHEN d.status = 'failed' AND d.error_code = 'embedding_failed'
         THEN d.error_code ELSE NULL END,
    CASE WHEN d.status = 'failed' AND d.error_code = 'embedding_failed'
         THEN d.error_message ELSE NULL END
FROM extracted_documents d
WHERE d.status = 'completed'
   OR (d.status = 'failed'
       AND d.error_code = 'embedding_failed'
       AND EXISTS (SELECT 1 FROM document_chunks c WHERE c.document_id = d.id));

UPDATE extracted_documents
SET status = 'completed',
    processing_token = NULL,
    processed_at = COALESCE(processed_at, updated_at),
    error_code = NULL,
    error_message = NULL
WHERE status = 'failed'
  AND error_code = 'embedding_failed'
  AND EXISTS (SELECT 1 FROM document_chunks c WHERE c.document_id = extracted_documents.id);

UPDATE storage_metadata SET value = '7' WHERE key = 'schema_version';
"#;

pub const MIGRATION_7_TO_8: &str = r#"
-- Rust/SQLite remains the authoritative store for Sonne task state and evidence.
-- Mastra's separate database contains runtime snapshots only.
CREATE TABLE agent_tasks (
    id TEXT PRIMARY KEY,
    chat_id TEXT NOT NULL,
    message_id TEXT,
    task_type TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'queued'
        CHECK (status IN (
            'queued', 'planning', 'running', 'waiting_for_tool',
            'verifying', 'paused', 'completed', 'failed', 'cancelled'
        )),
    plan_version INTEGER NOT NULL DEFAULT 1 CHECK (plan_version > 0),
    model_name TEXT,
    runtime_name TEXT NOT NULL DEFAULT 'mastra',
    runtime_run_id TEXT,
    request_json TEXT NOT NULL,
    plan_json TEXT,
    progress_expected INTEGER NOT NULL DEFAULT 0 CHECK (progress_expected >= 0),
    progress_processed INTEGER NOT NULL DEFAULT 0 CHECK (progress_processed >= 0),
    progress_failed INTEGER NOT NULL DEFAULT 0 CHECK (progress_failed >= 0),
    cancel_requested INTEGER NOT NULL DEFAULT 0 CHECK (cancel_requested IN (0, 1)),
    error_code TEXT,
    error_message TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    started_at INTEGER,
    completed_at INTEGER,
    FOREIGN KEY (chat_id) REFERENCES chats(id) ON DELETE CASCADE,
    FOREIGN KEY (message_id) REFERENCES messages(id) ON DELETE SET NULL
);

CREATE INDEX idx_agent_tasks_chat_created
ON agent_tasks(chat_id, created_at DESC);

CREATE INDEX idx_agent_tasks_status_updated
ON agent_tasks(status, updated_at);

CREATE TABLE agent_task_steps (
    id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL,
    step_key TEXT NOT NULL,
    worker_kind TEXT NOT NULL,
    ordinal INTEGER NOT NULL CHECK (ordinal >= 0),
    status TEXT NOT NULL DEFAULT 'queued'
        CHECK (status IN (
            'queued', 'running', 'waiting_for_tool', 'verifying',
            'completed', 'failed', 'cancelled', 'skipped'
        )),
    dependencies_json TEXT NOT NULL DEFAULT '[]',
    idempotency_key TEXT NOT NULL,
    input_json TEXT,
    output_json TEXT,
    checkpoint_json TEXT,
    attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
    max_attempts INTEGER NOT NULL DEFAULT 3 CHECK (max_attempts > 0),
    lease_owner TEXT,
    lease_expires_at INTEGER,
    error_code TEXT,
    error_message TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    started_at INTEGER,
    completed_at INTEGER,
    UNIQUE (task_id, step_key),
    UNIQUE (task_id, idempotency_key),
    FOREIGN KEY (task_id) REFERENCES agent_tasks(id) ON DELETE CASCADE
);

CREATE INDEX idx_agent_task_steps_task_ordinal
ON agent_task_steps(task_id, ordinal);

CREATE INDEX idx_agent_task_steps_status_lease
ON agent_task_steps(status, lease_expires_at);

CREATE TABLE agent_task_events (
    id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL,
    step_id TEXT,
    event_type TEXT NOT NULL,
    payload_json TEXT NOT NULL DEFAULT '{}',
    created_at INTEGER NOT NULL,
    FOREIGN KEY (task_id) REFERENCES agent_tasks(id) ON DELETE CASCADE,
    FOREIGN KEY (step_id) REFERENCES agent_task_steps(id) ON DELETE SET NULL
);

CREATE INDEX idx_agent_task_events_task_created
ON agent_task_events(task_id, created_at);

-- Evidence is independent of summaries and retains source coordinates/content.
CREATE TABLE document_evidence (
    id TEXT PRIMARY KEY,
    task_id TEXT,
    document_id TEXT NOT NULL,
    unit_key TEXT,
    evidence_kind TEXT NOT NULL,
    source_blob_sha256 TEXT NOT NULL,
    source_locator_json TEXT NOT NULL,
    content_text TEXT,
    structured_content_json TEXT,
    content_sha256 TEXT NOT NULL,
    asset_blob_sha256 TEXT,
    created_at INTEGER NOT NULL,
    UNIQUE (document_id, evidence_kind, source_locator_json, content_sha256),
    FOREIGN KEY (task_id) REFERENCES agent_tasks(id) ON DELETE SET NULL,
    FOREIGN KEY (document_id) REFERENCES extracted_documents(id) ON DELETE CASCADE,
    FOREIGN KEY (source_blob_sha256) REFERENCES blobs(sha256) ON DELETE RESTRICT,
    FOREIGN KEY (asset_blob_sha256) REFERENCES blobs(sha256) ON DELETE RESTRICT
);

CREATE INDEX idx_document_evidence_document
ON document_evidence(document_id, evidence_kind, created_at);

CREATE INDEX idx_document_evidence_task
ON document_evidence(task_id, created_at);

CREATE TABLE document_coverage_units (
    id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL,
    document_id TEXT NOT NULL,
    unit_key TEXT NOT NULL,
    unit_kind TEXT NOT NULL,
    source_locator_json TEXT NOT NULL,
    required INTEGER NOT NULL DEFAULT 1 CHECK (required IN (0, 1)),
    status TEXT NOT NULL DEFAULT 'expected'
        CHECK (status IN (
            'expected', 'queued', 'processing', 'processed',
            'verified', 'failed', 'unsupported'
        )),
    evidence_id TEXT,
    error_code TEXT,
    error_message TEXT,
    attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    completed_at INTEGER,
    UNIQUE (task_id, document_id, unit_key),
    FOREIGN KEY (task_id) REFERENCES agent_tasks(id) ON DELETE CASCADE,
    FOREIGN KEY (document_id) REFERENCES extracted_documents(id) ON DELETE CASCADE,
    FOREIGN KEY (evidence_id) REFERENCES document_evidence(id) ON DELETE SET NULL
);

CREATE INDEX idx_document_coverage_task_status
ON document_coverage_units(task_id, status, required);

CREATE INDEX idx_document_coverage_document
ON document_coverage_units(document_id, unit_kind, status);

UPDATE storage_metadata SET value = '8' WHERE key = 'schema_version';
"#;

#[cfg(test)]
mod orchestration_migration_tests {
    use super::MIGRATION_7_TO_8;
    use rusqlite::Connection;

    #[test]
    fn migration_7_to_8_creates_task_coverage_and_evidence_records() {
        let connection = Connection::open_in_memory().unwrap();
        connection
            .execute_batch(
                "PRAGMA foreign_keys = ON;
             CREATE TABLE chats (id TEXT PRIMARY KEY);
             CREATE TABLE messages (
                id TEXT PRIMARY KEY,
                chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE
             );
             CREATE TABLE blobs (sha256 TEXT PRIMARY KEY);
             CREATE TABLE extracted_documents (
                id TEXT PRIMARY KEY,
                blob_sha256 TEXT NOT NULL REFERENCES blobs(sha256)
             );
             CREATE TABLE storage_metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);
             INSERT INTO storage_metadata(key, value) VALUES ('schema_version', '7');
             INSERT INTO chats(id) VALUES ('chat-1');
             INSERT INTO messages(id, chat_id) VALUES ('message-1', 'chat-1');
             INSERT INTO blobs(sha256) VALUES (
                'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
             );
             INSERT INTO extracted_documents(id, blob_sha256) VALUES (
                'document-1',
                'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
             );",
            )
            .unwrap();

        connection.execute_batch(MIGRATION_7_TO_8).unwrap();

        let table_count: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master
             WHERE type = 'table' AND name IN (
                'agent_tasks', 'agent_task_steps', 'agent_task_events',
                'document_evidence', 'document_coverage_units'
             )",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(table_count, 5);

        connection
            .execute(
                "INSERT INTO agent_tasks (
                id, chat_id, message_id, task_type, request_json, created_at, updated_at
             ) VALUES ('task-1', 'chat-1', 'message-1', 'document-analysis', '{}', 1, 1)",
                [],
            )
            .unwrap();

        connection
            .execute(
                "INSERT INTO document_evidence (
                id, task_id, document_id, unit_key, evidence_kind, source_blob_sha256,
                source_locator_json, content_text, content_sha256, created_at
             ) VALUES (
                'evidence-1', 'task-1', 'document-1', 'page:1', 'page',
                'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
                '{\"page\":1}', 'Original page', 
                'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', 1
             )",
                [],
            )
            .unwrap();

        connection
            .execute(
                "INSERT INTO document_coverage_units (
                id, task_id, document_id, unit_key, unit_kind, source_locator_json,
                status, evidence_id, created_at, updated_at
             ) VALUES (
                'coverage-1', 'task-1', 'document-1', 'page:1', 'page',
                '{\"page\":1}', 'processed', 'evidence-1', 1, 1
             )",
                [],
            )
            .unwrap();

        let coverage_status: String = connection
            .query_row(
                "SELECT status FROM document_coverage_units WHERE id = 'coverage-1'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(coverage_status, "processed");

        let version: String = connection
            .query_row(
                "SELECT value FROM storage_metadata WHERE key = 'schema_version'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(version, "8");
    }

    #[test]
    fn migration_7_to_8_rejects_unknown_task_states() {
        let connection = Connection::open_in_memory().unwrap();
        connection
            .execute_batch(
                "PRAGMA foreign_keys = ON;
             CREATE TABLE chats (id TEXT PRIMARY KEY);
             CREATE TABLE messages (id TEXT PRIMARY KEY);
             CREATE TABLE blobs (sha256 TEXT PRIMARY KEY);
             CREATE TABLE extracted_documents (id TEXT PRIMARY KEY);
             CREATE TABLE storage_metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);
             INSERT INTO storage_metadata(key, value) VALUES ('schema_version', '7');
             INSERT INTO chats(id) VALUES ('chat-1');",
            )
            .unwrap();
        connection.execute_batch(MIGRATION_7_TO_8).unwrap();

        let result = connection.execute(
            "INSERT INTO agent_tasks (
                id, chat_id, task_type, status, request_json, created_at, updated_at
             ) VALUES ('bad-task', 'chat-1', 'document-analysis', 'almost-done', '{}', 1, 1)",
            [],
        );
        assert!(result.is_err());
    }
}

#[cfg(test)]
mod migration_tests {
    use super::{MIGRATION_5_TO_6, MIGRATION_6_TO_7};
    use rusqlite::Connection;

    #[test]
    fn migration_5_to_6_adds_processing_token() {
        let connection = Connection::open_in_memory().unwrap();
        connection
            .execute_batch(
                "CREATE TABLE extracted_documents (id TEXT PRIMARY KEY);
                 CREATE TABLE storage_metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);
                 INSERT INTO storage_metadata(key, value) VALUES ('schema_version', '5');",
            )
            .unwrap();

        connection.execute_batch(MIGRATION_5_TO_6).unwrap();

        let columns = connection
            .prepare("PRAGMA table_info(extracted_documents)")
            .unwrap()
            .query_map([], |row| row.get::<_, String>(1))
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap();

        assert!(columns.iter().any(|column| column == "processing_token"));

        let version: String = connection
            .query_row(
                "SELECT value FROM storage_metadata WHERE key = 'schema_version'",
                [],
                |row| row.get(0),
            )
            .unwrap();

        assert_eq!(version, "6");
    }

    #[test]
    fn migration_6_to_7_separates_extraction_and_embedding_states() {
        let connection = Connection::open_in_memory().unwrap();
        connection.execute_batch(
            "CREATE TABLE extracted_documents (
                id TEXT PRIMARY KEY, status TEXT NOT NULL,
                processing_token TEXT, processed_at INTEGER,
                updated_at INTEGER NOT NULL, created_at INTEGER NOT NULL,
                error_code TEXT, error_message TEXT
             );
             CREATE TABLE document_chunks (id TEXT PRIMARY KEY, document_id TEXT NOT NULL);
             CREATE TABLE embeddings (chunk_id TEXT NOT NULL, model_name TEXT NOT NULL);
             CREATE TABLE document_vectors_nomic (chunk_id TEXT PRIMARY KEY);
             CREATE TABLE storage_metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);
             INSERT INTO storage_metadata(key, value) VALUES ('schema_version', '6');
             INSERT INTO extracted_documents VALUES
                ('complete', 'completed', NULL, 900, 900, 100, NULL, NULL),
                ('embedding-failed', 'failed', NULL, 800, 800, 100, 'embedding_failed', 'local model failed'),
                ('extract-failed', 'failed', NULL, 700, 700, 100, 'extraction_failed', 'parser failed'),
                ('partial', 'completed', NULL, 600, 600, 100, NULL, NULL);
             INSERT INTO document_chunks VALUES
                ('c1', 'complete'), ('c2', 'complete'),
                ('c3', 'embedding-failed'), ('c4', 'partial');
             INSERT INTO embeddings VALUES
                ('c1', 'nomic-embed-text:latest'), ('c2', 'nomic-embed-text:latest');
             INSERT INTO document_vectors_nomic VALUES ('c1'), ('c2');"
        ).unwrap();

        connection.execute_batch(MIGRATION_6_TO_7).unwrap();

        let complete: String = connection
            .query_row(
                "SELECT status FROM document_embedding_jobs WHERE document_id = 'complete'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        let failed: (String, Option<String>) = connection.query_row(
            "SELECT status, error_code FROM document_embedding_jobs WHERE document_id = 'embedding-failed'",
            [], |row| Ok((row.get(0)?, row.get(1)?)),
        ).unwrap();
        let extraction_status: (String, Option<String>, Option<String>) = connection.query_row(
            "SELECT status, processing_token, error_code FROM extracted_documents WHERE id = 'embedding-failed'",
            [], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        ).unwrap();
        let partial: String = connection
            .query_row(
                "SELECT status FROM document_embedding_jobs WHERE document_id = 'partial'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        let extraction_failed_jobs: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM document_embedding_jobs WHERE document_id = 'extract-failed'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        let version: String = connection
            .query_row(
                "SELECT value FROM storage_metadata WHERE key = 'schema_version'",
                [],
                |row| row.get(0),
            )
            .unwrap();

        assert_eq!(complete, "completed");
        assert_eq!(failed, ("failed".into(), Some("embedding_failed".into())));
        assert_eq!(extraction_status, ("completed".into(), None, None));
        assert_eq!(partial, "pending");
        assert_eq!(extraction_failed_jobs, 0);
        assert_eq!(version, "7");
    }
}
