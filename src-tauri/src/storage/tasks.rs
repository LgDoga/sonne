use std::{
    fs::File,
    io::{Read, Seek, SeekFrom},
    sync::Mutex,
    time::{SystemTime, UNIX_EPOCH},
};

use rusqlite::{OptionalExtension, Row, Transaction, params};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use tauri::State;
use uuid::Uuid;

use super::Storage;

const MAX_TASK_JSON_BYTES: usize = 4 * 1024 * 1024;
const MAX_STEP_JSON_BYTES: usize = 1024 * 1024;
const MAX_LOCATOR_JSON_BYTES: usize = 256 * 1024;
const MAX_EVIDENCE_CONTENT_BYTES: usize = 4 * 1024 * 1024;
const MAX_COVERAGE_UNITS_PER_OPERATION: usize = 500;
const MAX_TASK_PAGE_SIZE: i64 = 200;
const MAX_AGENT_ASSET_CHUNK_BYTES: usize = 256 * 1024;
const MAX_AGENT_ASSET_BYTES: u64 = 16 * 1024 * 1024;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentTaskRecord {
    pub id: String,
    pub chat_id: String,
    pub message_id: Option<String>,
    pub task_type: String,
    pub status: String,
    pub plan_version: i64,
    pub model_name: Option<String>,
    pub runtime_name: String,
    pub runtime_run_id: Option<String>,
    pub request: Value,
    pub plan: Option<Value>,
    pub progress_expected: i64,
    pub progress_processed: i64,
    pub progress_failed: i64,
    pub cancel_requested: bool,
    pub error_code: Option<String>,
    pub error_message: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
    pub started_at: Option<i64>,
    pub completed_at: Option<i64>,
}

#[derive(Debug)]
struct TaskRow {
    id: String,
    chat_id: String,
    message_id: Option<String>,
    task_type: String,
    status: String,
    plan_version: i64,
    model_name: Option<String>,
    runtime_name: String,
    runtime_run_id: Option<String>,
    request_json: String,
    plan_json: Option<String>,
    progress_expected: i64,
    progress_processed: i64,
    progress_failed: i64,
    cancel_requested: bool,
    error_code: Option<String>,
    error_message: Option<String>,
    created_at: i64,
    updated_at: i64,
    started_at: Option<i64>,
    completed_at: Option<i64>,
}

impl TaskRow {
    fn from_row(row: &Row<'_>) -> rusqlite::Result<Self> {
        Ok(Self {
            id: row.get(0)?,
            chat_id: row.get(1)?,
            message_id: row.get(2)?,
            task_type: row.get(3)?,
            status: row.get(4)?,
            plan_version: row.get(5)?,
            model_name: row.get(6)?,
            runtime_name: row.get(7)?,
            runtime_run_id: row.get(8)?,
            request_json: row.get(9)?,
            plan_json: row.get(10)?,
            progress_expected: row.get(11)?,
            progress_processed: row.get(12)?,
            progress_failed: row.get(13)?,
            cancel_requested: row.get::<_, i64>(14)? != 0,
            error_code: row.get(15)?,
            error_message: row.get(16)?,
            created_at: row.get(17)?,
            updated_at: row.get(18)?,
            started_at: row.get(19)?,
            completed_at: row.get(20)?,
        })
    }

    fn into_record(self) -> Result<AgentTaskRecord, String> {
        let request = serde_json::from_str(&self.request_json)
            .map_err(|error| format!("Stored task request is invalid JSON: {error}"))?;
        let plan = self
            .plan_json
            .map(|json| serde_json::from_str(&json))
            .transpose()
            .map_err(|error| format!("Stored task plan is invalid JSON: {error}"))?;

        Ok(AgentTaskRecord {
            id: self.id,
            chat_id: self.chat_id,
            message_id: self.message_id,
            task_type: self.task_type,
            status: self.status,
            plan_version: self.plan_version,
            model_name: self.model_name,
            runtime_name: self.runtime_name,
            runtime_run_id: self.runtime_run_id,
            request,
            plan,
            progress_expected: self.progress_expected,
            progress_processed: self.progress_processed,
            progress_failed: self.progress_failed,
            cancel_requested: self.cancel_requested,
            error_code: self.error_code,
            error_message: self.error_message,
            created_at: self.created_at,
            updated_at: self.updated_at,
            started_at: self.started_at,
            completed_at: self.completed_at,
        })
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CoverageStatusCount {
    pub unit_kind: String,
    pub status: String,
    pub count: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocumentCoverageSummary {
    pub expected: i64,
    pub processed: i64,
    pub verified: i64,
    pub failed: i64,
    pub unsupported: i64,
    pub pending: i64,
    pub by_kind_and_status: Vec<CoverageStatusCount>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CoverageUnitInput {
    pub unit_key: String,
    pub unit_kind: String,
    pub source_locator: Value,
    #[serde(default = "default_required")]
    pub required: bool,
}

fn default_required() -> bool {
    true
}

fn now_timestamp() -> Result<i64, String> {
    let duration = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|error| format!("System clock error: {error}"))?;
    i64::try_from(duration.as_millis()).map_err(|error| format!("Timestamp overflow: {error}"))
}

fn validate_token(value: &str, label: &str, max_length: usize) -> Result<(), String> {
    if value.is_empty()
        || value.len() > max_length
        || !value.bytes().all(|byte| {
            byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b':' | b'/')
        })
    {
        return Err(format!("Invalid {label}"));
    }
    Ok(())
}

fn serialize_bounded(value: &Value, label: &str, max_bytes: usize) -> Result<String, String> {
    let serialized = serde_json::to_string(value)
        .map_err(|error| format!("Cannot serialize {label}: {error}"))?;
    if serialized.len() > max_bytes {
        return Err(format!("{label} exceeds the per-operation size limit"));
    }
    Ok(serialized)
}

fn validate_sha256(value: &str, label: &str) -> Result<(), String> {
    if value.len() != 64 || !value.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err(format!("{label} must be a 64-character SHA-256 hex digest"));
    }
    Ok(())
}

const TASK_SELECT: &str = "
    SELECT id, chat_id, message_id, task_type, status, plan_version,
           model_name, runtime_name, runtime_run_id, request_json, plan_json,
           progress_expected, progress_processed, progress_failed,
           cancel_requested, error_code, error_message, created_at,
           updated_at, started_at, completed_at
    FROM agent_tasks";

fn query_task(
    connection: &rusqlite::Connection,
    task_id: &str,
) -> Result<Option<AgentTaskRecord>, String> {
    let sql = format!("{TASK_SELECT} WHERE id = ?1");
    let row = connection
        .query_row(&sql, [task_id], TaskRow::from_row)
        .optional()
        .map_err(|error| format!("Cannot read agent task: {error}"))?;
    row.map(TaskRow::into_record).transpose()
}

fn append_event(
    connection: &rusqlite::Connection,
    task_id: &str,
    step_id: Option<&str>,
    event_type: &str,
    payload: &Value,
    timestamp: i64,
) -> Result<(), String> {
    let payload_json = serde_json::to_string(payload)
        .map_err(|error| format!("Cannot serialize agent task event: {error}"))?;
    connection
        .execute(
            "INSERT INTO agent_task_events
            (id, task_id, step_id, event_type, payload_json, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![
                Uuid::new_v4().to_string(),
                task_id,
                step_id,
                event_type,
                payload_json,
                timestamp
            ],
        )
        .map_err(|error| format!("Cannot append agent task event: {error}"))?;
    Ok(())
}

fn task_transition_allowed(current: &str, next: &str) -> bool {
    if current == next {
        return true;
    }
    matches!(
        (current, next),
        ("queued", "planning" | "running" | "cancelled" | "failed")
            | (
                "planning",
                "running" | "waiting_for_tool" | "paused" | "failed" | "cancelled"
            )
            | (
                "running",
                "waiting_for_tool" | "verifying" | "paused" | "failed" | "cancelled"
            )
            | (
                "waiting_for_tool",
                "running" | "verifying" | "failed" | "cancelled"
            )
            | (
                "verifying",
                "running" | "completed" | "failed" | "cancelled"
            )
            | ("paused", "queued" | "running" | "failed" | "cancelled")
            | ("failed", "queued")
    )
}

fn step_transition_allowed(current: &str, next: &str) -> bool {
    if current == next {
        return true;
    }
    matches!(
        (current, next),
        ("queued", "running" | "cancelled" | "failed" | "skipped")
            | (
                "running",
                "waiting_for_tool" | "verifying" | "completed" | "failed" | "cancelled" | "skipped"
            )
            | (
                "waiting_for_tool",
                "running" | "verifying" | "failed" | "cancelled"
            )
            | (
                "verifying",
                "running" | "completed" | "failed" | "cancelled"
            )
            | ("failed", "queued")
    )
}

fn refresh_progress(
    connection: &rusqlite::Connection,
    task_id: &str,
    timestamp: i64,
) -> Result<(), String> {
    connection
        .execute(
            "UPDATE agent_tasks
         SET progress_expected = (
                SELECT COUNT(*) FROM document_coverage_units
                WHERE task_id = ?1 AND required = 1
             ),
             progress_processed = (
                SELECT COUNT(*) FROM document_coverage_units
                WHERE task_id = ?1 AND required = 1
                  AND status IN ('processed', 'verified')
             ),
             progress_failed = (
                SELECT COUNT(*) FROM document_coverage_units
                WHERE task_id = ?1 AND required = 1
                  AND status IN ('failed', 'unsupported')
             ),
             updated_at = ?2
         WHERE id = ?1",
            params![task_id, timestamp],
        )
        .map_err(|error| format!("Cannot refresh task progress counters: {error}"))?;
    Ok(())
}

fn task_document_ids(
    connection: &rusqlite::Connection,
    task_id: &str,
) -> Result<Vec<String>, String> {
    let mut statement = connection.prepare(
        "WITH RECURSIVE docs(id, depth) AS (
            SELECT d.id, 0 FROM agent_tasks t
            JOIN messages m ON m.id=t.message_id AND m.chat_id=t.chat_id AND m.role='user'
            JOIN attachment_references r ON r.message_id=m.id AND r.chat_id=m.chat_id AND r.purpose='message'
            JOIN attachment_versions v ON v.id=r.attachment_version_id
            JOIN extracted_documents d ON d.id=(SELECT d2.id FROM extracted_documents d2
              WHERE d2.blob_sha256=v.blob_sha256 AND d2.status='completed'
                AND d2.extractor=json_extract(t.request_json,'$.extractor')
                AND d2.extractor_version=json_extract(t.request_json,'$.extractorVersion')
              ORDER BY d2.updated_at DESC LIMIT 1)
            WHERE t.id=?1
              AND (
                json_extract(t.request_json,'$.sourceAttachmentIds') IS NULL
                OR EXISTS (
                  SELECT 1 FROM json_each(json_extract(t.request_json,'$.sourceAttachmentIds')) source_id
                  WHERE source_id.value IN (r.id, v.id, v.attachment_id)
                )
              )
            UNION SELECT ae.nested_document_id, docs.depth+1 FROM archive_entries ae
            JOIN docs ON docs.id=ae.document_id WHERE ae.nested_document_id IS NOT NULL AND docs.depth<32
        ) SELECT DISTINCT id FROM docs ORDER BY id"
    ).map_err(|e|format!("Prepare task documents: {e}"))?;
    let rows = statement
        .query_map([task_id], |r| r.get::<_, String>(0))
        .map_err(|e| format!("Query task documents: {e}"))?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("Read task documents: {e}"))
}
fn ensure_task_is_mutable(connection: &rusqlite::Connection, task_id: &str) -> Result<(), String> {
    let status: Option<String> = connection
        .query_row(
            "SELECT status FROM agent_tasks WHERE id = ?1",
            [task_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| format!("Cannot read task before coverage mutation: {error}"))?;
    let status = status.ok_or_else(|| "Agent task not found".to_string())?;
    if matches!(status.as_str(), "completed" | "failed" | "cancelled") {
        return Err(format!(
            "Cannot modify document coverage for terminal task status: {status}"
        ));
    }
    Ok(())
}

fn ensure_task_document_linked(
    connection: &rusqlite::Connection,
    task_id: &str,
    document_id: &str,
) -> Result<(), String> {
    ensure_task_is_mutable(connection, task_id)?;
    let document_ids = task_document_ids(connection, task_id)?;
    if document_ids.iter().any(|id| id == document_id) {
        Ok(())
    } else {
        Err("Extracted document is not linked to this task message".into())
    }
}

fn validate_task_coverage_document_membership(
    connection: &rusqlite::Connection,
    task_id: &str,
) -> Result<(), String> {
    let linked_documents = task_document_ids(connection, task_id)?;
    let required_documents = {
        let mut statement = connection
            .prepare(
                "SELECT DISTINCT document_id FROM document_coverage_units
                 WHERE task_id = ?1 AND required = 1 ORDER BY document_id",
            )
            .map_err(|error| format!("Prepare task coverage document validation: {error}"))?;
        let rows = statement
            .query_map([task_id], |row| row.get::<_, String>(0))
            .map_err(|error| format!("Query task coverage documents: {error}"))?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|error| format!("Read task coverage documents: {error}"))?
    };
    if let Some(document_id) = required_documents
        .iter()
        .find(|document_id| !linked_documents.contains(*document_id))
    {
        return Err(format!(
            "Required coverage document {document_id} is not linked to this task message"
        ));
    }
    Ok(())
}

fn persist_task_coverage_evidence(
    tx: &Transaction<'_>,
    task_id: &str,
    document_id: &str,
    source_hash: &str,
    unit_key: &str,
    unit_kind: &str,
    locator: &Value,
    evidence_kind: &str,
    text: Option<&str>,
    structured: Option<&Value>,
    terminal: Option<(&str, &str, &str)>,
    timestamp: i64,
) -> Result<(), String> {
    validate_token(unit_key, "coverage unit key", 256)?;
    validate_token(unit_kind, "coverage unit kind", 64)?;
    validate_token(evidence_kind, "evidence kind", 64)?;
    if text.is_some_and(|value| value.len() > MAX_EVIDENCE_CONTENT_BYTES) {
        return Err("Worker evidence exceeds size limit".into());
    }

    let locator_json = serialize_bounded(locator, "Coverage locator", MAX_LOCATOR_JSON_BYTES)?;
    let structured_json = structured
        .map(|value| {
            serialize_bounded(
                value,
                "Structured worker evidence",
                MAX_EVIDENCE_CONTENT_BYTES,
            )
        })
        .transpose()?;
    if text.is_none() && structured_json.is_none() {
        return Err("Evidence is empty".into());
    }

    tx.execute(
        "INSERT INTO document_coverage_units (
            id, task_id, document_id, unit_key, unit_kind,
            source_locator_json, required, status, created_at, updated_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 1, 'expected', ?7, ?7)
         ON CONFLICT(task_id, document_id, unit_key) DO UPDATE SET
            unit_kind = excluded.unit_kind,
            source_locator_json = excluded.source_locator_json,
            required = 1, status = 'expected', evidence_id = NULL,
            error_code = NULL, error_message = NULL,
            completed_at = NULL, updated_at = excluded.updated_at",
        params![
            Uuid::new_v4().to_string(),
            task_id,
            document_id,
            unit_key,
            unit_kind,
            locator_json,
            timestamp
        ],
    )
    .map_err(|error| format!("Cannot upsert task coverage: {error}"))?;

    let mut hasher = Sha256::new();
    if let Some(value) = text {
        hasher.update(value.as_bytes());
    }
    if let Some(value) = structured_json.as_deref() {
        hasher.update(value.as_bytes());
    }
    let content_hash = hasher
        .finalize()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect::<String>();

    tx.execute(
        "INSERT INTO document_evidence (
            id, task_id, document_id, unit_key, evidence_kind,
            source_blob_sha256, source_locator_json, content_text,
            structured_content_json, content_sha256, asset_blob_sha256, created_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, NULL, ?11)
         ON CONFLICT(document_id, evidence_kind, source_locator_json, content_sha256)
         DO UPDATE SET task_id = excluded.task_id, unit_key = excluded.unit_key,
            source_blob_sha256 = excluded.source_blob_sha256,
            content_text = excluded.content_text,
            structured_content_json = excluded.structured_content_json",
        params![
            Uuid::new_v4().to_string(),
            task_id,
            document_id,
            unit_key,
            evidence_kind,
            source_hash,
            locator_json,
            text,
            structured_json,
            content_hash,
            timestamp
        ],
    )
    .map_err(|error| format!("Cannot persist task evidence: {error}"))?;

    let evidence_id: String = tx
        .query_row(
            "SELECT id FROM document_evidence
             WHERE document_id = ?1 AND evidence_kind = ?2
               AND source_locator_json = ?3 AND content_sha256 = ?4",
            params![document_id, evidence_kind, locator_json, content_hash],
            |row| row.get(0),
        )
        .map_err(|error| format!("Cannot resolve persisted task evidence: {error}"))?;

    // Inventory proves that source metadata and bytes were persisted; it does not prove
    // that a worker independently inspected the content. Keep ordinary units
    // processed until an explicit verification step promotes them to verified.
    let (status, error_code, error_message) = terminal.unwrap_or(("processed", "", ""));
    tx.execute(
        "UPDATE document_coverage_units
         SET status = ?4, evidence_id = ?5, error_code = ?6, error_message = ?7,
             completed_at = ?8, updated_at = ?8
         WHERE task_id = ?1 AND document_id = ?2 AND unit_key = ?3",
        params![
            task_id,
            document_id,
            unit_key,
            status,
            evidence_id,
            if error_code.is_empty() {
                None
            } else {
                Some(error_code)
            },
            if error_message.is_empty() {
                None
            } else {
                Some(error_message)
            },
            timestamp
        ],
    )
    .map_err(|error| format!("Cannot link task evidence to coverage: {error}"))?;
    Ok(())
}

impl Storage {
    fn get_task_document_chunks_record(
        &self,
        task_id: &str,
        document_id: &str,
        offset: i64,
        limit: i64,
    ) -> Result<Value, String> {
        if offset < 0 || !(1..=50).contains(&limit) {
            return Err(
                "Document chunk page requires offset >= 0 and limit between 1 and 50".into(),
            );
        }
        if !task_document_ids(&self.connection, task_id)?
            .iter()
            .any(|id| id == document_id)
        {
            return Err("Document is not assigned to this task".into());
        }
        let total: i64 = self
            .connection
            .query_row(
                "SELECT COUNT(*) FROM document_chunks WHERE document_id = ?1",
                [document_id],
                |row| row.get(0),
            )
            .map_err(|error| format!("Count task document chunks: {error}"))?;
        let chunks = {
            let mut statement = self
                .connection
                .prepare(
                    "SELECT c.id, c.ordinal, c.chunk_type, c.content, c.metadata_json, s.title
                 FROM document_chunks c
                 LEFT JOIN document_sections s ON s.id = c.section_id
                 WHERE c.document_id = ?1
                 ORDER BY c.ordinal, c.id LIMIT ?2 OFFSET ?3",
                )
                .map_err(|error| format!("Prepare task document chunks: {error}"))?;
            let rows = statement.query_map(params![document_id, limit, offset], |row| {
                let metadata: Option<String> = row.get(4)?;
                Ok(serde_json::json!({
                    "chunkId": row.get::<_, String>(0)?,
                    "ordinal": row.get::<_, i64>(1)?,
                    "chunkType": row.get::<_, String>(2)?,
                    "content": row.get::<_, String>(3)?,
                    "metadata": metadata.and_then(|value| serde_json::from_str::<Value>(&value).ok()),
                    "sectionTitle": row.get::<_, Option<String>>(5)?
                }))
            }).map_err(|error| format!("Query task document chunks: {error}"))?;
            rows.collect::<Result<Vec<_>, _>>()
                .map_err(|error| format!("Read task document chunks: {error}"))?
        };
        Ok(serde_json::json!({
            "documentId": document_id,
            "offset": offset,
            "limit": limit,
            "total": total,
            "hasMore": offset + (chunks.len() as i64) < total,
            "chunks": chunks
        }))
    }

    fn get_task_execution_manifest_record(&self, task_id: &str) -> Result<Value, String> {
        let task = query_task(&self.connection, task_id)?
            .ok_or_else(|| "Agent task not found".to_string())?;
        let mut sources = Vec::new();
        {
            let mut s=self.connection.prepare("SELECT r.id,r.attachment_version_id,v.version_number,v.file_name,
            v.extension,v.mime_type,b.original_size,(SELECT d.id FROM extracted_documents d WHERE
            d.blob_sha256=v.blob_sha256 AND d.status='completed'
              AND d.extractor=json_extract((SELECT request_json FROM agent_tasks WHERE id=?3),'$.extractor')
              AND d.extractor_version=json_extract((SELECT request_json FROM agent_tasks WHERE id=?3),'$.extractorVersion')
            ORDER BY d.updated_at DESC LIMIT 1)
            FROM messages m JOIN attachment_references r ON r.message_id=m.id AND r.chat_id=m.chat_id
            AND r.purpose='message' JOIN attachment_versions v ON v.id=r.attachment_version_id
            JOIN blobs b ON b.sha256=v.blob_sha256 WHERE m.id=?1 AND m.chat_id=?2 AND m.role='user'
            ORDER BY r.position,r.created_at").map_err(|e|format!("Prepare sources: {e}"))?;
            let rows = s
                .query_map(
                    params![
                        task.message_id.as_deref().unwrap_or(""),
                        task.chat_id,
                        task_id
                    ],
                    |r| {
                        Ok(serde_json::json!({
            "referenceId":r.get::<_,String>(0)?,"attachmentVersionId":r.get::<_,String>(1)?,
            "versionNumber":r.get::<_,i64>(2)?,"fileName":r.get::<_,String>(3)?,
            "extension":r.get::<_,String>(4)?,"mimeType":r.get::<_,String>(5)?,
            "originalSize":r.get::<_,i64>(6)?,"documentId":r.get::<_,Option<String>>(7)?}))
                    },
                )
                .map_err(|e| format!("Query sources: {e}"))?;
            sources = rows
                .collect::<Result<Vec<_>, _>>()
                .map_err(|e| format!("Read sources: {e}"))?;
        }
        let ids = task_document_ids(&self.connection, task_id)?;
        let mut documents = Vec::new();
        for id in ids {
            let m:(String,Option<String>,Option<String>,i64,i64,i64,i64,i64,i64,i64,i64,i64)=self.connection.query_row(
            "SELECT d.blob_sha256,d.detected_format,d.metadata_json,
             (SELECT COUNT(*) FROM document_sections s WHERE s.document_id=d.id AND s.section_type='table'),
             (SELECT COUNT(*) FROM document_chunks c WHERE c.document_id=d.id),
             (SELECT COUNT(*) FROM document_chunks c WHERE c.document_id=d.id AND
               (lower(c.chunk_type) LIKE '%table%' OR lower(c.chunk_type) LIKE '%row%' OR
                lower(c.chunk_type) LIKE '%cell%' OR lower(c.chunk_type) LIKE '%chart%')),
             (SELECT COUNT(*) FROM document_assets a WHERE a.document_id=d.id),
             (SELECT COUNT(*) FROM document_assets a WHERE a.document_id=d.id AND a.asset_type='image'),
             (SELECT COUNT(*) FROM document_assets a WHERE a.document_id=d.id AND a.asset_type='image'
               AND (a.metadata_json LIKE '%visionDescription%' OR a.metadata_json LIKE '%ocrText%' OR a.metadata_json LIKE '%altText%')),
             (SELECT COUNT(*) FROM document_assets a WHERE a.document_id=d.id AND a.asset_type='image'
               AND (a.metadata_json LIKE '%visionDescription%' OR EXISTS (
                 SELECT 1 FROM document_evidence e
                 WHERE e.task_id = ?2 AND e.document_id = d.id
                   AND e.unit_key = 'asset-' || a.id
                   AND e.evidence_kind = 'vision_description'
               ))),
              (SELECT COUNT(*) FROM archive_entries a WHERE a.document_id=d.id),
              (SELECT COUNT(*) FROM archive_entries a WHERE a.document_id=d.id AND
               (a.extraction_status IN ('failed','pending','processing') OR a.entry_type='unsupported'))
             FROM extracted_documents d WHERE d.id=?1 AND d.status='completed'",params![&id, task_id],
             |r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?,r.get(5)?,r.get(6)?,r.get(7)?,r.get(8)?,r.get(9)?,r.get(10)?,r.get(11)?)))
             .map_err(|e|format!("Inspect document {id}: {e}"))?;
            let metadata =
                m.2.as_deref()
                    .and_then(|value| serde_json::from_str::<Value>(value).ok())
                    .unwrap_or(Value::Null);
            let read_warnings = |key: &str| -> Vec<String> {
                metadata
                    .get(key)
                    .and_then(Value::as_array)
                    .map(|values| {
                        values
                            .iter()
                            .filter_map(Value::as_str)
                            .map(str::to_owned)
                            .collect()
                    })
                    .unwrap_or_default()
            };
            let parser_warnings = read_warnings("parserWarnings");
            let ocr_warnings = parser_warnings
                .iter()
                .cloned()
                .filter(|warning| {
                    let lower = warning.to_ascii_lowercase();
                    lower.contains("ocr")
                        || lower.contains("tesseract")
                        || lower.contains("recognition")
                        || lower.contains("timeout")
                })
                .collect::<Vec<_>>();
            let asset_warnings = read_warnings("assetExtractionWarnings");
            let source_inventory_warnings = read_warnings("sourceInventoryWarnings");
            let mut archive_warnings = read_warnings("archiveWarnings");
            let archive_warnings_omitted = metadata
                .get("archiveWarningsOmitted")
                .and_then(Value::as_i64)
                .unwrap_or(0);
            if archive_warnings_omitted > 0 {
                archive_warnings.push(format!(
                    "{archive_warnings_omitted} additional archive warnings were omitted"
                ));
            }
            let mut image_assets = Vec::new();
            {
                let mut assets = self
                    .connection
                    .prepare(
                        "SELECT a.id, a.mime_type, a.file_name, a.ordinal, a.metadata_json,
                            b.sha256, b.original_size,
                            (SELECT e.content_text FROM document_evidence e
                             WHERE e.task_id = ?2 AND e.document_id = a.document_id
                               AND e.unit_key = 'asset-' || a.id
                               AND e.evidence_kind = 'vision_description'
                             ORDER BY e.created_at DESC LIMIT 1),
                            (SELECT e.structured_content_json FROM document_evidence e
                             WHERE e.task_id = ?2 AND e.document_id = a.document_id
                               AND e.unit_key = 'asset-' || a.id
                               AND e.evidence_kind = 'vision_description'
                             ORDER BY e.created_at DESC LIMIT 1)
                     FROM document_assets a
                     JOIN blobs b ON b.sha256 = a.blob_sha256
                     WHERE a.document_id = ?1 AND a.asset_type = 'image'
                     ORDER BY a.ordinal, a.id",
                    )
                    .map_err(|error| format!("Prepare task image assets: {error}"))?;
                let rows = assets
                    .query_map(params![&id, task_id], |row| {
                        let metadata_json: Option<String> = row.get(4)?;
                        let mut metadata = metadata_json
                            .as_deref()
                            .and_then(|value| serde_json::from_str::<Value>(value).ok())
                            .filter(Value::is_object)
                            .unwrap_or_else(|| Value::Object(serde_json::Map::new()));
                        if let Some(description) = row.get::<_, Option<String>>(7)? {
                            if let Some(object) = metadata.as_object_mut() {
                                object
                                    .insert("visionDescription".into(), Value::String(description));
                                if let Some(structured) = row
                                    .get::<_, Option<String>>(8)?
                                    .as_deref()
                                    .and_then(|value| serde_json::from_str::<Value>(value).ok())
                                {
                                    if let Some(model) = structured.get("model") {
                                        object.insert("visionModel".into(), model.clone());
                                    }
                                    if let Some(version) = structured.get("promptVersion") {
                                        object
                                            .insert("visionPromptVersion".into(), version.clone());
                                    }
                                }
                            }
                        }
                        Ok(serde_json::json!({
                            "assetId": row.get::<_, String>(0)?,
                            "mimeType": row.get::<_, Option<String>>(1)?,
                            "fileName": row.get::<_, Option<String>>(2)?,
                            "ordinal": row.get::<_, i64>(3)?,
                            "metadata": metadata,
                            "assetBlobSha256": row.get::<_, String>(5)?,
                            "sizeBytes": row.get::<_, i64>(6)?
                        }))
                    })
                    .map_err(|error| format!("Query task image assets: {error}"))?;
                image_assets = rows
                    .collect::<Result<Vec<_>, _>>()
                    .map_err(|error| format!("Read task image assets: {error}"))?;
            }
            documents.push(
                serde_json::json!({"documentId":id,"blobSha256":m.0,"detectedFormat":m.1,
            "tableCount":m.3,"chunkCount":m.4,"tableChunkCount":m.5,"assetCount":m.6,
            "imageAssetCount":m.7,"describedImageAssetCount":m.8,"visionDescribedImageAssetCount":m.9,"archiveEntryCount":m.10,"archiveIncompleteCount":m.11,
            "imageAssets":image_assets,
            "sourceInventory":metadata.get("sourceInventory").cloned().unwrap_or(Value::Null),
            "spreadsheetRanges":metadata.get("spreadsheetRanges").cloned().unwrap_or(Value::Null),
            "ocrWarnings":ocr_warnings,"parserWarnings":parser_warnings,"assetExtractionWarnings":asset_warnings,"sourceInventoryWarnings":source_inventory_warnings,"archiveWarnings":archive_warnings}),
            );
        }
        let mut steps = Vec::new();
        {
            let mut s=self.connection.prepare("SELECT id,step_key,worker_kind,ordinal,status,
            dependencies_json,input_json,output_json,checkpoint_json,attempt_count,max_attempts FROM agent_task_steps WHERE task_id=?1 ORDER BY ordinal,created_at")
            .map_err(|e|format!("Prepare steps: {e}"))?;
            let rows = s
                .query_map([task_id], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, i64>(3)?,
                        r.get::<_, String>(4)?,
                        r.get::<_, String>(5)?,
                        r.get::<_, Option<String>>(6)?,
                        r.get::<_, Option<String>>(7)?,
                        r.get::<_, Option<String>>(8)?,
                        r.get::<_, i64>(9)?,
                        r.get::<_, i64>(10)?,
                    ))
                })
                .map_err(|e| format!("Query steps: {e}"))?;
            for row in rows {
                let (
                    id,
                    key,
                    kind,
                    ordinal,
                    status,
                    deps,
                    input,
                    output,
                    checkpoint,
                    attempt_count,
                    max_attempts,
                ) = row.map_err(|e| format!("Read step: {e}"))?;
                steps.push(serde_json::json!({"stepId":id,"stepKey":key,"workerKind":kind,"ordinal":ordinal,
              "status":status,"dependencies":serde_json::from_str::<Value>(&deps).unwrap_or(Value::Null),
              "input":input.and_then(|v|serde_json::from_str::<Value>(&v).ok()),
              "output":output.and_then(|v|serde_json::from_str::<Value>(&v).ok()),"checkpoint":checkpoint.and_then(|v|serde_json::from_str::<Value>(&v).ok()),"attemptCount":attempt_count,"maxAttempts":max_attempts}));
            }
        }
        let coverage = Storage::read_document_coverage_summary(&self.connection, task_id)?;
        Ok(
            serde_json::json!({"task":task,"sources":sources,"documents":documents,"steps":steps,"coverage":coverage}),
        )
    }
    fn verify_task_document_coverage_record(&mut self, task_id: &str) -> Result<Value, String> {
        let timestamp = now_timestamp()?;
        let tx = self
            .connection
            .transaction()
            .map_err(|error| format!("Begin coverage verification: {error}"))?;
        ensure_task_is_mutable(&tx, task_id)?;
        validate_task_coverage_document_membership(&tx, task_id)?;
        let units = {
            let mut statement = tx
                .prepare(
                    "SELECT c.document_id, c.unit_key, c.unit_kind, c.evidence_id,
                        d.blob_sha256, e.source_blob_sha256, e.content_text,
                        e.structured_content_json, e.content_sha256, e.asset_blob_sha256
                 FROM document_coverage_units c
                 JOIN extracted_documents d ON d.id = c.document_id
                 LEFT JOIN document_evidence e ON e.id = c.evidence_id
                 WHERE c.task_id = ?1 AND c.required = 1 AND c.status IN ('processed', 'verified')
                 ORDER BY c.document_id, c.unit_key",
                )
                .map_err(|error| format!("Prepare coverage verification: {error}"))?;
            let rows = statement
                .query_map([task_id], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                        row.get::<_, Option<String>>(3)?,
                        row.get::<_, String>(4)?,
                        row.get::<_, Option<String>>(5)?,
                        row.get::<_, Option<String>>(6)?,
                        row.get::<_, Option<String>>(7)?,
                        row.get::<_, Option<String>>(8)?,
                        row.get::<_, Option<String>>(9)?,
                    ))
                })
                .map_err(|error| format!("Query coverage verification: {error}"))?;
            rows.collect::<Result<Vec<_>, _>>()
                .map_err(|error| format!("Read coverage verification: {error}"))?
        };

        let mut verified = 0_i64;
        let mut failed = 0_i64;
        for (
            document_id,
            unit_key,
            unit_kind,
            evidence_id,
            source_hash,
            evidence_source_hash,
            content_text,
            structured_json,
            content_hash,
            asset_hash,
        ) in units
        {
            let mut failure: Option<(&str, String)> = None;
            if evidence_id.is_none()
                || evidence_source_hash.as_deref() != Some(source_hash.as_str())
            {
                failure = Some((
                    "evidence_source_mismatch",
                    "Evidence is missing or belongs to a different source blob".into(),
                ));
            } else if content_text.is_none() && structured_json.is_none() {
                failure = Some(("evidence_empty", "Evidence has no persisted content".into()));
            } else {
                let mut hasher = Sha256::new();
                if let Some(value) = content_text.as_deref() {
                    hasher.update(value.as_bytes());
                }
                if let Some(value) = structured_json.as_deref() {
                    hasher.update(value.as_bytes());
                }
                if let Some(value) = asset_hash.as_deref() {
                    hasher.update(value.as_bytes());
                }
                let calculated = hasher
                    .finalize()
                    .iter()
                    .map(|byte| format!("{byte:02x}"))
                    .collect::<String>();
                if content_hash.as_deref() != Some(calculated.as_str()) {
                    failure = Some((
                        "evidence_hash_mismatch",
                        "Persisted evidence content hash does not match its content".into(),
                    ));
                }
            }

            if failure.is_none() {
                let (prefix, source_id) = unit_key
                    .split_once('-')
                    .ok_or_else(|| format!("Invalid coverage unit key: {unit_key}"))?;
                let structured = structured_json
                    .as_deref()
                    .and_then(|value| serde_json::from_str::<Value>(value).ok())
                    .unwrap_or(Value::Null);
                let source_matches = match prefix {
                    "chunk" => tx.query_row(
                        "SELECT content FROM document_chunks WHERE id = ?1 AND document_id = ?2",
                        params![source_id, document_id], |row| row.get::<_, String>(0)
                    ).optional().map_err(|error| format!("Verify source chunk: {error}"))?
                        .is_some_and(|source| content_text.as_deref() == Some(source.as_str())),
                    "section" => tx.query_row(
                        "SELECT title FROM document_sections WHERE id = ?1 AND document_id = ?2",
                        params![source_id, document_id], |row| row.get::<_, Option<String>>(0)
                    ).optional().map_err(|error| format!("Verify source section: {error}"))?
                        .is_some_and(|title| content_text.as_deref() == title.as_deref()
                            && structured.get("sectionId").and_then(Value::as_str) == Some(source_id)),
                    "asset" => tx.query_row(
                        "SELECT asset_type, file_name, blob_sha256 FROM document_assets WHERE id = ?1 AND document_id = ?2",
                        params![source_id, document_id], |row| Ok((
                            row.get::<_, String>(0)?, row.get::<_, Option<String>>(1)?,
                            row.get::<_, Option<String>>(2)?
                        ))
                    ).optional().map_err(|error| format!("Verify source asset: {error}"))?
                        .is_some_and(|(kind, name, hash)| {
                            structured.get("assetId").and_then(Value::as_str) == Some(source_id)
                                && structured.get("assetType").and_then(Value::as_str) == Some(kind.as_str())
                                && content_text.as_deref() == name.as_deref()
                                && structured.get("assetBlobSha256").and_then(Value::as_str) == hash.as_deref()
                        }),
                    "archive" => tx.query_row(
                        "SELECT entry_path, extraction_status, entry_type FROM archive_entries WHERE id = ?1 AND document_id = ?2",
                        params![source_id, document_id], |row| Ok((
                            row.get::<_, String>(0)?, row.get::<_, String>(1)?, row.get::<_, String>(2)?
                        ))
                    ).optional().map_err(|error| format!("Verify archive entry: {error}"))?
                        .is_some_and(|(path, status, kind)| {
                            content_text.as_deref() == Some(path.as_str())
                                && status == "completed" && kind != "unsupported"
                                && structured.get("entryId").and_then(Value::as_str) == Some(source_id)
                        }),
                    _ => false,
                };
                if !source_matches {
                    failure = Some((
                        "source_evidence_mismatch",
                        format!("Evidence does not match canonical source for {unit_key}"),
                    ));
                }
            }

            let (status, error_code, error_message) = match failure {
                Some((code, message)) => {
                    failed += 1;
                    ("failed", Some(code), Some(message))
                }
                None => {
                    verified += 1;
                    ("verified", None, None)
                }
            };
            tx.execute(
                "UPDATE document_coverage_units
                 SET status = ?4, error_code = ?5, error_message = ?6,
                     completed_at = ?7, updated_at = ?7
                 WHERE task_id = ?1 AND document_id = ?2 AND unit_key = ?3 AND status IN ('processed', 'verified')",
                params![task_id, document_id, unit_key, status, error_code, error_message, timestamp],
            ).map_err(|error| format!("Persist coverage verification: {error}"))?;
            append_event(
                &tx,
                task_id,
                None,
                "coverage.unit-verified",
                &serde_json::json!({"documentId":document_id,"unitKey":unit_key,"status":status,"errorCode":error_code}),
                timestamp,
            )?;
        }
        refresh_progress(&tx, task_id, timestamp)?;
        tx.commit()
            .map_err(|error| format!("Commit coverage verification: {error}"))?;
        let summary = Storage::read_document_coverage_summary(&self.connection, task_id)?;
        Ok(serde_json::json!({"verifiedNow":verified,"failedNow":failed,"summary":summary}))
    }

    fn inventory_task_document_coverage_record(&mut self, task_id: &str) -> Result<Value, String> {
        let timestamp = now_timestamp()?;
        let tx = self
            .connection
            .transaction()
            .map_err(|e| format!("Begin inventory: {e}"))?;
        ensure_task_is_mutable(&tx, task_id)?;
        let ids = task_document_ids(&tx, task_id)?;
        if ids.is_empty() {
            return Err("No completed extracted documents linked to this task message".into());
        }
        let mut count = 0_i64;
        for doc in &ids {
            let source_hash:String=tx.query_row("SELECT blob_sha256 FROM extracted_documents WHERE id=?1 AND status='completed'",
          [doc],|r|r.get(0)).map_err(|e|format!("Missing extracted document: {e}"))?;
            {
                let mut s = tx
                    .prepare(
                        "SELECT id,section_type,title,ordinal,metadata_json FROM document_sections
            WHERE document_id=?1 AND section_type<>'root' ORDER BY ordinal,id",
                    )
                    .map_err(|e| format!("Prepare sections: {e}"))?;
                let rows = s
                    .query_map([doc], |r| {
                        Ok((
                            r.get::<_, String>(0)?,
                            r.get::<_, String>(1)?,
                            r.get::<_, Option<String>>(2)?,
                            r.get::<_, i64>(3)?,
                            r.get::<_, Option<String>>(4)?,
                        ))
                    })
                    .map_err(|e| format!("Query sections: {e}"))?;
                for row in rows {
                    let (id, kind, title, ord, meta) =
                        row.map_err(|e| format!("Read section: {e}"))?;
                    let metadata = meta.and_then(|v| serde_json::from_str::<Value>(&v).ok());
                    let loc = serde_json::json!({"source":"document_section","sectionId":id,"ordinal":ord,"sectionType":kind});
                    let data = serde_json::json!({"sectionId":id,"sectionType":kind,"title":title,"ordinal":ord,"metadata":metadata});
                    persist_task_coverage_evidence(
                        &tx,
                        task_id,
                        doc,
                        &source_hash,
                        &format!("section-{id}"),
                        &kind,
                        &loc,
                        "document_section",
                        title.as_deref(),
                        Some(&data),
                        None,
                        timestamp,
                    )?;
                    count += 1;
                }
            }
            {
                let mut s=tx.prepare("SELECT id,ordinal,content,chunk_type,section_id,metadata_json FROM document_chunks
            WHERE document_id=?1 ORDER BY ordinal").map_err(|e|format!("Prepare chunks: {e}"))?;
                let rows = s
                    .query_map([doc], |r| {
                        Ok((
                            r.get::<_, String>(0)?,
                            r.get::<_, i64>(1)?,
                            r.get::<_, String>(2)?,
                            r.get::<_, String>(3)?,
                            r.get::<_, Option<String>>(4)?,
                            r.get::<_, Option<String>>(5)?,
                        ))
                    })
                    .map_err(|e| format!("Query chunks: {e}"))?;
                for row in rows {
                    let (id, ord, content, kind, section, meta) =
                        row.map_err(|e| format!("Read chunk: {e}"))?;
                    let metadata = meta.and_then(|v| serde_json::from_str::<Value>(&v).ok());
                    let loc = serde_json::json!({"source":"document_chunk","chunkId":id,"ordinal":ord,"sectionId":section,"chunkType":kind});
                    let data = serde_json::json!({"chunkId":id,"ordinal":ord,"chunkType":kind,"sectionId":section,"metadata":metadata});
                    persist_task_coverage_evidence(
                        &tx,
                        task_id,
                        doc,
                        &source_hash,
                        &format!("chunk-{id}"),
                        &kind,
                        &loc,
                        "document_chunk",
                        Some(&content),
                        Some(&data),
                        None,
                        timestamp,
                    )?;
                    count += 1;
                }
            }
            {
                let mut s = tx
                    .prepare(
                        "SELECT id,asset_type,mime_type,file_name,ordinal,metadata_json,blob_sha256
            FROM document_assets WHERE document_id=?1 ORDER BY ordinal",
                    )
                    .map_err(|e| format!("Prepare assets: {e}"))?;
                let rows = s
                    .query_map([doc], |r| {
                        Ok((
                            r.get::<_, String>(0)?,
                            r.get::<_, String>(1)?,
                            r.get::<_, Option<String>>(2)?,
                            r.get::<_, Option<String>>(3)?,
                            r.get::<_, i64>(4)?,
                            r.get::<_, Option<String>>(5)?,
                            r.get::<_, Option<String>>(6)?,
                        ))
                    })
                    .map_err(|e| format!("Query assets: {e}"))?;
                for row in rows {
                    let (id, kind, mime, name, ord, meta, hash) =
                        row.map_err(|e| format!("Read asset: {e}"))?;
                    let metadata = meta.and_then(|v| serde_json::from_str::<Value>(&v).ok());
                    let loc =
                        serde_json::json!({"source":"document_asset","assetId":id,"ordinal":ord});
                    let data = serde_json::json!({"assetId":id,"assetType":kind,"mimeType":mime,"fileName":name,
              "ordinal":ord,"metadata":metadata,"assetBlobSha256":hash});
                    persist_task_coverage_evidence(
                        &tx,
                        task_id,
                        doc,
                        &source_hash,
                        &format!("asset-{id}"),
                        &format!("asset_{kind}"),
                        &loc,
                        "document_asset",
                        name.as_deref(),
                        Some(&data),
                        None,
                        timestamp,
                    )?;
                    count += 1;
                }
            }
            {
                let mut s = tx
                    .prepare(
                        "SELECT id,entry_path,entry_name,entry_type,nested_depth,compressed_size,
            uncompressed_size,blob_sha256,nested_document_id,extraction_status,error_message,ordinal
            FROM archive_entries WHERE document_id=?1 ORDER BY ordinal,entry_path",
                    )
                    .map_err(|e| format!("Prepare archive: {e}"))?;
                let rows = s
                    .query_map([doc], |r| {
                        Ok((
                            r.get::<_, String>(0)?,
                            r.get::<_, String>(1)?,
                            r.get::<_, String>(2)?,
                            r.get::<_, String>(3)?,
                            r.get::<_, i64>(4)?,
                            r.get::<_, Option<i64>>(5)?,
                            r.get::<_, Option<i64>>(6)?,
                            r.get::<_, Option<String>>(7)?,
                            r.get::<_, Option<String>>(8)?,
                            r.get::<_, String>(9)?,
                            r.get::<_, Option<String>>(10)?,
                            r.get::<_, i64>(11)?,
                        ))
                    })
                    .map_err(|e| format!("Query archive: {e}"))?;
                for row in rows {
                    let (
                        id,
                        path,
                        name,
                        kind,
                        depth,
                        compressed,
                        size,
                        hash,
                        nested,
                        status,
                        error,
                        ord,
                    ) = row.map_err(|e| format!("Read archive: {e}"))?;
                    let loc = serde_json::json!({"source":"archive_entry","entryId":id,"entryPath":path,"ordinal":ord});
                    let data = serde_json::json!({"entryId":id,"entryPath":path,"entryName":name,"entryType":kind,
              "nestedDepth":depth,"compressedSize":compressed,"uncompressedSize":size,"blobSha256":hash,
              "nestedDocumentId":nested,"extractionStatus":status,"errorMessage":error,"ordinal":ord});
                    let unsupported = kind == "unsupported" || status == "unsupported";
                    let failed = !unsupported && kind != "directory" && status != "completed";
                    let terminal = if unsupported {
                        Some((
                            "unsupported",
                            "unsupported_archive_entry",
                            "Unsupported archive entry",
                        ))
                    } else if failed {
                        Some((
                            "failed",
                            "archive_entry_incomplete",
                            "Archive entry not extracted",
                        ))
                    } else {
                        None
                    };
                    persist_task_coverage_evidence(
                        &tx,
                        task_id,
                        doc,
                        &source_hash,
                        &format!("archive-{id}"),
                        "archive_entry",
                        &loc,
                        "archive_entry",
                        Some(&path),
                        Some(&data),
                        terminal,
                        timestamp,
                    )?;
                    count += 1;
                }
            }
        }
        if count == 0 {
            return Err("No sections, chunks, assets or archive entries found".into());
        }
        refresh_progress(&tx, task_id, timestamp)?;
        append_event(
            &tx,
            task_id,
            None,
            "coverage.inventory-completed",
            &serde_json::json!({"documents":ids.len(),"units":count}),
            timestamp,
        )?;
        tx.commit()
            .map_err(|e| format!("Commit coverage inventory: {e}"))?;
        serde_json::to_value(Storage::read_document_coverage_summary(
            &self.connection,
            task_id,
        )?)
        .map_err(|e| format!("Serialize coverage summary: {e}"))
    }

    fn create_agent_task_record(
        &mut self,
        chat_id: &str,
        message_id: Option<&str>,
        task_type: &str,
        request: &Value,
        model_name: Option<&str>,
    ) -> Result<AgentTaskRecord, String> {
        validate_token(task_type, "task type", 64)?;
        if model_name.is_some_and(|value| value.trim().is_empty() || value.len() > 200) {
            return Err("Invalid model name".into());
        }
        let request_json = serialize_bounded(request, "Task request", MAX_TASK_JSON_BYTES)?;
        let timestamp = now_timestamp()?;
        let task_id = Uuid::new_v4().to_string();

        let chat_exists: bool = self
            .connection
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM chats WHERE id = ?1)",
                [chat_id],
                |row| row.get(0),
            )
            .map_err(|error| format!("Cannot validate task chat: {error}"))?;
        if !chat_exists {
            return Err("Cannot create a task for an unknown chat".into());
        }

        if let Some(message_id) = message_id {
            let message_matches: bool = self
                .connection
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM messages WHERE id = ?1 AND chat_id = ?2)",
                    params![message_id, chat_id],
                    |row| row.get(0),
                )
                .map_err(|error| format!("Cannot validate task message: {error}"))?;
            if !message_matches {
                return Err("Task message does not belong to the specified chat".into());
            }
        }

        let tx = self
            .connection
            .transaction()
            .map_err(|error| format!("Cannot begin agent task transaction: {error}"))?;
        tx.execute(
            "INSERT INTO agent_tasks (
                id, chat_id, message_id, task_type, status, model_name,
                runtime_name, request_json, created_at, updated_at
             ) VALUES (?1, ?2, ?3, ?4, 'queued', ?5, 'mastra', ?6, ?7, ?7)",
            params![
                task_id,
                chat_id,
                message_id,
                task_type,
                model_name,
                request_json,
                timestamp
            ],
        )
        .map_err(|error| format!("Cannot create agent task: {error}"))?;
        append_event(
            &tx,
            &task_id,
            None,
            "task.created",
            &serde_json::json!({}),
            timestamp,
        )?;
        tx.commit()
            .map_err(|error| format!("Cannot commit agent task: {error}"))?;

        query_task(&self.connection, &task_id)?
            .ok_or_else(|| "Created agent task could not be read back".into())
    }

    fn set_agent_task_status_record(
        &mut self,
        task_id: &str,
        next_status: &str,
        error_code: Option<&str>,
        error_message: Option<&str>,
    ) -> Result<AgentTaskRecord, String> {
        if !matches!(
            next_status,
            "queued"
                | "planning"
                | "running"
                | "waiting_for_tool"
                | "verifying"
                | "paused"
                | "completed"
                | "failed"
                | "cancelled"
        ) {
            return Err("Invalid agent task status".into());
        }
        if error_code.is_some_and(|value| value.len() > 128)
            || error_message.is_some_and(|value| value.len() > 2048)
        {
            return Err("Task error details exceed the allowed size".into());
        }

        if next_status == "completed" {
            let should_revalidate_coverage = self
                .connection
                .query_row(
                    "SELECT status, task_type FROM agent_tasks WHERE id = ?1",
                    [task_id],
                    |row| {
                        let current: String = row.get(0)?;
                        let task_type: String = row.get(1)?;
                        Ok(task_transition_allowed(&current, next_status)
                            && matches!(
                                task_type.as_str(),
                                "document-analysis" | "file-analysis" | "document-indexing"
                            ))
                    },
                )
                .optional()
                .map_err(|error| format!("Cannot preflight task completion: {error}"))?
                .unwrap_or(false);
            if should_revalidate_coverage {
                self.verify_task_document_coverage_record(task_id)?;
            }
        }

        let timestamp = now_timestamp()?;
        let tx = self
            .connection
            .transaction()
            .map_err(|error| format!("Cannot begin task status transaction: {error}"))?;
        let (current, task_type): (String, String) = tx
            .query_row(
                "SELECT status, task_type FROM agent_tasks WHERE id = ?1",
                [task_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()
            .map_err(|error| format!("Cannot read task status: {error}"))?
            .ok_or_else(|| "Agent task not found".to_string())?;

        if !task_transition_allowed(&current, next_status) {
            return Err(format!(
                "Invalid agent task transition: {current} -> {next_status}"
            ));
        }

        if next_status == "completed"
            && matches!(
                task_type.as_str(),
                "document-analysis" | "file-analysis" | "document-indexing"
            )
        {
            validate_task_coverage_document_membership(&tx, task_id)?;
            let (expected, not_verified): (i64, i64) = tx
                .query_row(
                    "SELECT
                    COUNT(*) FILTER (WHERE required = 1),
                    COUNT(*) FILTER (WHERE required = 1 AND status <> 'verified')
                 FROM document_coverage_units
                 WHERE task_id = ?1",
                    [task_id],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )
                .map_err(|error| {
                    format!("Cannot validate task coverage before completion: {error}")
                })?;
            if expected == 0 || not_verified != 0 {
                return Err(format!(
                    "Cannot complete document task: {not_verified} of {expected} required coverage units are not verified"
                ));
            }
        }

        tx.execute(
            "UPDATE agent_tasks
             SET status = ?2, error_code = ?3, error_message = ?4,
                 started_at = CASE WHEN ?2 IN ('planning', 'running')
                                   THEN COALESCE(started_at, ?5) ELSE started_at END,
                 completed_at = CASE WHEN ?2 IN ('completed', 'failed', 'cancelled')
                                     THEN ?5 ELSE NULL END,
                 updated_at = ?5
             WHERE id = ?1",
            params![task_id, next_status, error_code, error_message, timestamp],
        )
        .map_err(|error| format!("Cannot update agent task status: {error}"))?;

        append_event(
            &tx,
            task_id,
            None,
            "task.status-changed",
            &serde_json::json!({"from": current, "to": next_status, "errorCode": error_code}),
            timestamp,
        )?;
        tx.commit()
            .map_err(|error| format!("Cannot commit task status: {error}"))?;

        query_task(&self.connection, task_id)?
            .ok_or_else(|| "Updated agent task could not be read back".into())
    }

    fn save_agent_task_plan_record(&mut self, task_id: &str, plan: &Value) -> Result<(), String> {
        let plan_json = serialize_bounded(plan, "Task plan", MAX_TASK_JSON_BYTES)?;
        let timestamp = now_timestamp()?;
        let tx = self
            .connection
            .transaction()
            .map_err(|error| format!("Cannot begin task plan transaction: {error}"))?;
        let status: String = tx
            .query_row(
                "SELECT status FROM agent_tasks WHERE id = ?1",
                [task_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(|error| format!("Cannot read task before saving plan: {error}"))?
            .ok_or_else(|| "Agent task not found".to_string())?;
        if !matches!(status.as_str(), "queued" | "planning") {
            return Err(format!("Cannot replace a task plan while task is {status}"));
        }

        tx.execute(
            "UPDATE agent_tasks
             SET plan_json = ?2, status = 'planning', updated_at = ?3
             WHERE id = ?1",
            params![task_id, plan_json, timestamp],
        )
        .map_err(|error| format!("Cannot save agent task plan: {error}"))?;
        append_event(
            &tx,
            task_id,
            None,
            "task.plan-saved",
            &serde_json::json!({}),
            timestamp,
        )?;
        tx.commit()
            .map_err(|error| format!("Cannot commit task plan: {error}"))?;
        Ok(())
    }

    fn set_agent_task_runtime_run_record(
        &mut self,
        task_id: &str,
        run_id: &str,
    ) -> Result<(), String> {
        validate_token(run_id, "Mastra workflow run ID", 128)?;
        let timestamp = now_timestamp()?;
        let tx = self
            .connection
            .transaction()
            .map_err(|error| format!("Cannot begin runtime-link transaction: {error}"))?;
        let changed = tx
            .execute(
                "UPDATE agent_tasks SET runtime_run_id = ?2, updated_at = ?3 WHERE id = ?1",
                params![task_id, run_id, timestamp],
            )
            .map_err(|error| format!("Cannot link Mastra workflow run: {error}"))?;
        if changed != 1 {
            return Err("Agent task not found".into());
        }
        append_event(
            &tx,
            task_id,
            None,
            "task.runtime-linked",
            &serde_json::json!({"runId": run_id}),
            timestamp,
        )?;
        tx.commit()
            .map_err(|error| format!("Cannot commit runtime link: {error}"))?;
        Ok(())
    }

    fn upsert_agent_task_step_record(
        &mut self,
        task_id: &str,
        step_key: &str,
        worker_kind: &str,
        ordinal: i64,
        idempotency_key: &str,
        dependencies: &[String],
        input: Option<&Value>,
        max_attempts: i64,
    ) -> Result<String, String> {
        validate_token(step_key, "task step key", 128)?;
        validate_token(worker_kind, "worker kind", 64)?;
        validate_token(idempotency_key, "idempotency key", 256)?;
        if ordinal < 0 || !(1..=100).contains(&max_attempts) || dependencies.len() > 500 {
            return Err("Invalid task step ordinal or retry/dependency limits".into());
        }
        for dependency in dependencies {
            validate_token(dependency, "dependency step key", 128)?;
            if dependency == step_key {
                return Err("A task step cannot depend on itself".into());
            }
        }
        let dependencies_json = serde_json::to_string(dependencies)
            .map_err(|error| format!("Cannot serialize step dependencies: {error}"))?;
        let input_json = input
            .map(|value| serialize_bounded(value, "Task step input", MAX_STEP_JSON_BYTES))
            .transpose()?;
        let timestamp = now_timestamp()?;

        let tx = self
            .connection
            .transaction()
            .map_err(|error| format!("Cannot begin task step transaction: {error}"))?;
        let task_exists: bool = tx
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM agent_tasks WHERE id = ?1)",
                [task_id],
                |row| row.get(0),
            )
            .map_err(|error| format!("Cannot validate task for step: {error}"))?;
        if !task_exists {
            return Err("Agent task not found".into());
        }

        let existing: Option<(String, String, String)> = tx
            .query_row(
                "SELECT id, idempotency_key, status FROM agent_task_steps
             WHERE task_id = ?1 AND step_key = ?2",
                params![task_id, step_key],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .optional()
            .map_err(|error| format!("Cannot inspect existing task step: {error}"))?;

        let step_id = if let Some((id, existing_key, existing_status)) = existing {
            if existing_key != idempotency_key {
                return Err("Step key already exists with a different idempotency key".into());
            }
            if existing_status != "completed" {
                tx.execute(
                    "UPDATE agent_task_steps
                     SET worker_kind = ?3, ordinal = ?4, dependencies_json = ?5,
                         input_json = COALESCE(?6, input_json),
                         max_attempts = ?7, updated_at = ?8
                     WHERE id = ?1 AND task_id = ?2",
                    params![
                        id,
                        task_id,
                        worker_kind,
                        ordinal,
                        dependencies_json,
                        input_json,
                        max_attempts,
                        timestamp
                    ],
                )
                .map_err(|error| format!("Cannot update existing task step: {error}"))?;
            }
            id
        } else {
            // Verify all dependency keys exist in the same task before persisting the step.
            for dependency in dependencies {
                let exists: bool = tx.query_row(
                    "SELECT EXISTS(SELECT 1 FROM agent_task_steps WHERE task_id = ?1 AND step_key = ?2)",
                    params![task_id, dependency],
                    |row| row.get(0),
                ).map_err(|error| format!("Cannot validate task step dependency: {error}"))?;
                if !exists {
                    return Err(format!("Unknown task step dependency: {dependency}"));
                }
            }

            let id = Uuid::new_v4().to_string();
            tx.execute(
                "INSERT INTO agent_task_steps (
                    id, task_id, step_key, worker_kind, ordinal, status,
                    dependencies_json, idempotency_key, input_json,
                    max_attempts, created_at, updated_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, 'queued', ?6, ?7, ?8, ?9, ?10, ?10)",
                params![
                    id,
                    task_id,
                    step_key,
                    worker_kind,
                    ordinal,
                    dependencies_json,
                    idempotency_key,
                    input_json,
                    max_attempts,
                    timestamp
                ],
            )
            .map_err(|error| format!("Cannot insert task step: {error}"))?;
            id
        };

        append_event(
            &tx,
            task_id,
            Some(&step_id),
            "task.step-upserted",
            &serde_json::json!({"stepKey": step_key, "workerKind": worker_kind}),
            timestamp,
        )?;
        tx.commit()
            .map_err(|error| format!("Cannot commit task step: {error}"))?;
        Ok(step_id)
    }

    fn claim_agent_task_step_record(
        &mut self,
        task_id: &str,
        step_id: &str,
        lease_owner: &str,
        lease_duration_ms: i64,
    ) -> Result<bool, String> {
        validate_token(lease_owner, "task step lease token", 128)?;
        if !(5_000..=300_000).contains(&lease_duration_ms) {
            return Err("Task step lease duration must be between 5 and 300 seconds".into());
        }
        let tx = self
            .connection
            .transaction()
            .map_err(|error| format!("Cannot begin task step claim: {error}"))?;
        let timestamp = now_timestamp()?;
        let expires_at = timestamp
            .checked_add(lease_duration_ms)
            .ok_or_else(|| "Task step lease expiry overflow".to_string())?;
        let cancelled: bool = tx
            .query_row(
                "SELECT cancel_requested FROM agent_tasks WHERE id = ?1",
                [task_id],
                |row| Ok(row.get::<_, i64>(0)? != 0),
            )
            .optional()
            .map_err(|error| format!("Cannot inspect task cancellation: {error}"))?
            .ok_or_else(|| "Agent task not found".to_string())?;
        if cancelled {
            return Err("Cannot claim a step for a task with cancellation requested".into());
        }
        let changed = tx
            .execute(
                "UPDATE agent_task_steps
             SET lease_owner = ?3, lease_expires_at = ?4, updated_at = ?5
             WHERE id = ?1 AND task_id = ?2
               AND status IN ('queued', 'failed', 'running', 'waiting_for_tool', 'verifying')
               AND (lease_owner = ?3 OR lease_owner IS NULL
                    OR lease_expires_at IS NULL OR lease_expires_at <= ?5)",
                params![step_id, task_id, lease_owner, expires_at, timestamp],
            )
            .map_err(|error| format!("Cannot claim task step: {error}"))?;
        if changed == 1 {
            append_event(
                &tx,
                task_id,
                Some(step_id),
                "task.step-lease-claimed",
                &serde_json::json!({"leaseExpiresAt": expires_at}),
                timestamp,
            )?;
        }
        tx.commit()
            .map_err(|error| format!("Cannot commit task step claim: {error}"))?;
        Ok(changed == 1)
    }

    fn renew_agent_task_step_lease_record(
        &mut self,
        task_id: &str,
        step_id: &str,
        lease_owner: &str,
        lease_duration_ms: i64,
    ) -> Result<bool, String> {
        validate_token(lease_owner, "task step lease token", 128)?;
        if !(5_000..=300_000).contains(&lease_duration_ms) {
            return Err("Task step lease duration must be between 5 and 300 seconds".into());
        }
        let timestamp = now_timestamp()?;
        let expires_at = timestamp
            .checked_add(lease_duration_ms)
            .ok_or_else(|| "Task step lease expiry overflow".to_string())?;
        let changed = self
            .connection
            .execute(
                "UPDATE agent_task_steps
             SET lease_expires_at = ?4, updated_at = ?5
             WHERE id = ?1 AND task_id = ?2 AND lease_owner = ?3
               AND lease_expires_at > ?5
               AND status IN ('queued', 'running', 'waiting_for_tool', 'verifying', 'failed')",
                params![step_id, task_id, lease_owner, expires_at, timestamp],
            )
            .map_err(|error| format!("Cannot renew task step lease: {error}"))?;
        Ok(changed == 1)
    }

    fn release_agent_task_step_lease_record(
        &mut self,
        task_id: &str,
        step_id: &str,
        lease_owner: &str,
    ) -> Result<bool, String> {
        validate_token(lease_owner, "task step lease token", 128)?;
        let timestamp = now_timestamp()?;
        let tx = self
            .connection
            .transaction()
            .map_err(|error| format!("Cannot begin task step lease release: {error}"))?;
        let changed = tx
            .execute(
                "UPDATE agent_task_steps
             SET lease_owner = NULL, lease_expires_at = NULL, updated_at = ?4
             WHERE id = ?1 AND task_id = ?2 AND lease_owner = ?3",
                params![step_id, task_id, lease_owner, timestamp],
            )
            .map_err(|error| format!("Cannot release task step lease: {error}"))?;
        if changed == 1 {
            append_event(
                &tx,
                task_id,
                Some(step_id),
                "task.step-lease-released",
                &serde_json::json!({}),
                timestamp,
            )?;
        }
        tx.commit()
            .map_err(|error| format!("Cannot commit task step lease release: {error}"))?;
        Ok(changed == 1)
    }

    fn set_agent_task_step_status_record(
        &mut self,
        task_id: &str,
        step_id: &str,
        next_status: &str,
        output: Option<&Value>,
        checkpoint: Option<&Value>,
        error_code: Option<&str>,
        error_message: Option<&str>,
        lease_owner: &str,
    ) -> Result<(), String> {
        if !matches!(
            next_status,
            "queued"
                | "running"
                | "waiting_for_tool"
                | "verifying"
                | "completed"
                | "failed"
                | "cancelled"
                | "skipped"
        ) {
            return Err("Invalid task step status".into());
        }
        if error_code.is_some_and(|value| value.len() > 128)
            || error_message.is_some_and(|value| value.len() > 2048)
        {
            return Err("Task step error details exceed the allowed size".into());
        }
        let output_json = output
            .map(|value| serialize_bounded(value, "Task step output", MAX_STEP_JSON_BYTES))
            .transpose()?;
        let checkpoint_json = checkpoint
            .map(|value| serialize_bounded(value, "Task step checkpoint", MAX_STEP_JSON_BYTES))
            .transpose()?;
        let tx = self
            .connection
            .transaction()
            .map_err(|error| format!("Cannot begin task step status transaction: {error}"))?;
        let timestamp = now_timestamp()?;
        let (current, current_owner, lease_expires_at): (String, Option<String>, Option<i64>) = tx
            .query_row(
                "SELECT status, lease_owner, lease_expires_at
                 FROM agent_task_steps WHERE id = ?1 AND task_id = ?2",
                params![step_id, task_id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .optional()
            .map_err(|error| format!("Cannot read task step status: {error}"))?
            .ok_or_else(|| "Task step not found".to_string())?;
        if current_owner.as_deref() != Some(lease_owner) {
            return Err("Task step lease is not owned by this runtime".into());
        }
        if current_owner.is_some() && lease_expires_at.is_none_or(|expiry| expiry <= timestamp) {
            return Err("Task step lease expired before the status update".into());
        }
        if !step_transition_allowed(&current, next_status) {
            return Err(format!(
                "Invalid task step transition: {current} -> {next_status}"
            ));
        }

        tx.execute(
            "UPDATE agent_task_steps
             SET status = ?3,
                 output_json = COALESCE(?4, output_json),
                 checkpoint_json = COALESCE(?5, checkpoint_json),
                 error_code = ?6, error_message = ?7,
                 attempt_count = attempt_count + CASE
                    WHEN ?3 = 'running' AND status <> 'running' THEN 1 ELSE 0 END,
                 started_at = CASE WHEN ?3 = 'running'
                                   THEN COALESCE(started_at, ?8) ELSE started_at END,
                 completed_at = CASE WHEN ?3 IN ('completed', 'failed', 'cancelled', 'skipped')
                                     THEN ?8 ELSE NULL END,
                 lease_owner = CASE WHEN ?3 IN ('completed', 'cancelled', 'skipped')
                                    THEN NULL ELSE lease_owner END,
                 lease_expires_at = CASE WHEN ?3 IN ('completed', 'cancelled', 'skipped')
                                         THEN NULL ELSE lease_expires_at END,
                 updated_at = ?8
             WHERE id = ?1 AND task_id = ?2
               AND lease_owner = ?9 AND lease_expires_at > ?8",
            params![
                step_id,
                task_id,
                next_status,
                output_json,
                checkpoint_json,
                error_code,
                error_message,
                timestamp,
                lease_owner
            ],
        )
        .map_err(|error| format!("Cannot update task step: {error}"))?;
        if tx.changes() != 1 {
            return Err("Task step lease changed during the status update".into());
        }

        append_event(
            &tx,
            task_id,
            Some(step_id),
            "task.step-status-changed",
            &serde_json::json!({"from": current, "to": next_status}),
            timestamp,
        )?;
        tx.commit()
            .map_err(|error| format!("Cannot commit task step status: {error}"))?;
        Ok(())
    }

    fn request_agent_task_cancel_record(&mut self, task_id: &str) -> Result<(), String> {
        let timestamp = now_timestamp()?;
        let tx = self
            .connection
            .transaction()
            .map_err(|error| format!("Cannot begin cancellation transaction: {error}"))?;
        let changed = tx
            .execute(
                "UPDATE agent_tasks SET cancel_requested = 1, updated_at = ?2
             WHERE id = ?1 AND status NOT IN ('completed', 'failed', 'cancelled')",
                params![task_id, timestamp],
            )
            .map_err(|error| format!("Cannot request task cancellation: {error}"))?;
        if changed == 0 {
            let exists: bool = tx
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM agent_tasks WHERE id = ?1)",
                    [task_id],
                    |row| row.get(0),
                )
                .map_err(|error| format!("Cannot verify agent task: {error}"))?;
            if !exists {
                return Err("Agent task not found".into());
            }
        } else {
            append_event(
                &tx,
                task_id,
                None,
                "task.cancellation-requested",
                &serde_json::json!({}),
                timestamp,
            )?;
        }
        tx.commit()
            .map_err(|error| format!("Cannot commit cancellation request: {error}"))?;
        Ok(())
    }

    fn upsert_document_coverage_units_record(
        &mut self,
        task_id: &str,
        document_id: &str,
        units: &[CoverageUnitInput],
    ) -> Result<DocumentCoverageSummary, String> {
        if units.is_empty() || units.len() > MAX_COVERAGE_UNITS_PER_OPERATION {
            return Err(format!(
                "Coverage inventory operation must contain 1 to {MAX_COVERAGE_UNITS_PER_OPERATION} units; continue larger inventories in sequential batches"
            ));
        }
        let timestamp = now_timestamp()?;
        let tx = self
            .connection
            .transaction()
            .map_err(|error| format!("Cannot begin coverage inventory transaction: {error}"))?;

        ensure_task_document_linked(&tx, task_id, document_id)?;

        for unit in units {
            validate_token(&unit.unit_key, "coverage unit key", 256)?;
            validate_token(&unit.unit_kind, "coverage unit kind", 64)?;
            let locator_json = serialize_bounded(
                &unit.source_locator,
                "Coverage source locator",
                MAX_LOCATOR_JSON_BYTES,
            )?;
            tx.execute(
                "INSERT INTO document_coverage_units (
                    id, task_id, document_id, unit_key, unit_kind,
                    source_locator_json, required, status, created_at, updated_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'expected', ?8, ?8)
                 ON CONFLICT(task_id, document_id, unit_key) DO UPDATE SET
                    status = CASE
                        WHEN unit_kind IS NOT excluded.unit_kind
                          OR source_locator_json IS NOT excluded.source_locator_json
                        THEN 'expected' ELSE status END,
                    evidence_id = CASE
                        WHEN unit_kind IS NOT excluded.unit_kind
                          OR source_locator_json IS NOT excluded.source_locator_json
                        THEN NULL ELSE evidence_id END,
                    error_code = CASE
                        WHEN unit_kind IS NOT excluded.unit_kind
                          OR source_locator_json IS NOT excluded.source_locator_json
                        THEN NULL ELSE error_code END,
                    error_message = CASE
                        WHEN unit_kind IS NOT excluded.unit_kind
                          OR source_locator_json IS NOT excluded.source_locator_json
                        THEN NULL ELSE error_message END,
                    completed_at = CASE
                        WHEN unit_kind IS NOT excluded.unit_kind
                          OR source_locator_json IS NOT excluded.source_locator_json
                        THEN NULL ELSE completed_at END,
                    unit_kind = excluded.unit_kind,
                    source_locator_json = excluded.source_locator_json,
                    required = excluded.required,
                    updated_at = excluded.updated_at",
                params![
                    Uuid::new_v4().to_string(),
                    task_id,
                    document_id,
                    unit.unit_key,
                    unit.unit_kind,
                    locator_json,
                    if unit.required { 1_i64 } else { 0_i64 },
                    timestamp
                ],
            )
            .map_err(|error| format!("Cannot upsert document coverage unit: {error}"))?;
        }

        refresh_progress(&tx, task_id, timestamp)?;
        append_event(
            &tx,
            task_id,
            None,
            "coverage.inventory-upserted",
            &serde_json::json!({"documentId": document_id, "batchSize": units.len()}),
            timestamp,
        )?;
        tx.commit()
            .map_err(|error| format!("Cannot commit coverage inventory: {error}"))?;
        Self::read_document_coverage_summary(&self.connection, task_id)
    }

    fn save_document_evidence_record(
        &mut self,
        task_id: &str,
        document_id: &str,
        unit_key: &str,
        evidence_kind: &str,
        content_text: Option<&str>,
        structured_content: Option<&Value>,
        asset_blob_sha256: Option<&str>,
    ) -> Result<String, String> {
        validate_token(unit_key, "evidence unit key", 256)?;
        validate_token(evidence_kind, "evidence kind", 64)?;
        if content_text.is_some_and(|text| text.len() > MAX_EVIDENCE_CONTENT_BYTES) {
            return Err("Evidence text exceeds the per-operation size limit".into());
        }
        if content_text.is_none() && structured_content.is_none() && asset_blob_sha256.is_none() {
            return Err(
                "Evidence must contain text, structured data, or an asset reference".into(),
            );
        }
        if let Some(asset_hash) = asset_blob_sha256 {
            validate_sha256(asset_hash, "Asset blob hash")?;
        }
        let structured_json = structured_content
            .map(|value| {
                serialize_bounded(value, "Structured evidence", MAX_EVIDENCE_CONTENT_BYTES)
            })
            .transpose()?;

        let timestamp = now_timestamp()?;
        let tx = self
            .connection
            .transaction()
            .map_err(|error| format!("Cannot begin evidence transaction: {error}"))?;
        ensure_task_document_linked(&tx, task_id, document_id)?;
        let (locator_json, source_blob_sha256): (String, String) = tx
            .query_row(
                "SELECT c.source_locator_json, d.blob_sha256
             FROM document_coverage_units c
             JOIN extracted_documents d ON d.id = c.document_id
             WHERE c.task_id = ?1 AND c.document_id = ?2 AND c.unit_key = ?3",
                params![task_id, document_id, unit_key],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()
            .map_err(|error| format!("Cannot resolve evidence source identity: {error}"))?
            .ok_or_else(|| "Evidence does not match an inventoried coverage unit".to_string())?;
        if let Some(asset_hash) = asset_blob_sha256 {
            let asset_exists: bool = tx
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM blobs WHERE sha256 = ?1)",
                    [asset_hash],
                    |row| row.get(0),
                )
                .map_err(|error| format!("Cannot validate evidence asset blob: {error}"))?;
            if !asset_exists {
                return Err("Evidence asset blob is not registered in storage".into());
            }
        }

        let mut hasher = Sha256::new();
        if let Some(text) = content_text {
            hasher.update(text.as_bytes());
        }
        if let Some(json) = structured_json.as_deref() {
            hasher.update(json.as_bytes());
        }
        if let Some(asset_hash) = asset_blob_sha256 {
            hasher.update(asset_hash.as_bytes());
        }
        let content_hash = hasher
            .finalize()
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect::<Vec<_>>()
            .join("");

        let existing: Option<String> = tx
            .query_row(
                "SELECT id FROM document_evidence
             WHERE document_id = ?1 AND evidence_kind = ?2
               AND source_locator_json = ?3 AND content_sha256 = ?4",
                params![document_id, evidence_kind, locator_json, content_hash],
                |row| row.get(0),
            )
            .optional()
            .map_err(|error| format!("Cannot inspect existing evidence: {error}"))?;

        let evidence_id = if let Some(id) = existing {
            tx.execute(
                "UPDATE document_evidence
                 SET task_id = ?2, unit_key = ?3, source_blob_sha256 = ?4,
                     content_text = ?5, structured_content_json = ?6,
                     asset_blob_sha256 = ?7
                 WHERE id = ?1",
                params![
                    id,
                    task_id,
                    unit_key,
                    source_blob_sha256,
                    content_text,
                    structured_json,
                    asset_blob_sha256
                ],
            )
            .map_err(|error| format!("Cannot refresh document evidence: {error}"))?;
            id
        } else {
            let id = Uuid::new_v4().to_string();
            tx.execute(
                "INSERT INTO document_evidence (
                    id, task_id, document_id, unit_key, evidence_kind,
                    source_blob_sha256, source_locator_json, content_text,
                    structured_content_json, content_sha256, asset_blob_sha256, created_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
                params![
                    id,
                    task_id,
                    document_id,
                    unit_key,
                    evidence_kind,
                    source_blob_sha256,
                    locator_json,
                    content_text,
                    structured_json,
                    content_hash,
                    asset_blob_sha256,
                    timestamp
                ],
            )
            .map_err(|error| format!("Cannot save document evidence: {error}"))?;
            id
        };

        tx.execute(
            "UPDATE document_coverage_units
             SET status = 'processed',
                 evidence_id = ?4, error_code = NULL, error_message = NULL,
                 completed_at = ?5, updated_at = ?5
             WHERE task_id = ?1 AND document_id = ?2 AND unit_key = ?3",
            params![task_id, document_id, unit_key, evidence_id, timestamp],
        )
        .map_err(|error| format!("Cannot link evidence to coverage unit: {error}"))?;

        refresh_progress(&tx, task_id, timestamp)?;
        append_event(
            &tx,
            task_id,
            None,
            "evidence.saved",
            &serde_json::json!({
                "documentId": document_id,
                "unitKey": unit_key,
                "evidenceId": evidence_id,
            }),
            timestamp,
        )?;
        tx.commit()
            .map_err(|error| format!("Cannot commit document evidence: {error}"))?;
        Ok(evidence_id)
    }

    fn update_document_coverage_unit_record(
        &mut self,
        task_id: &str,
        document_id: &str,
        unit_key: &str,
        next_status: &str,
        error_code: Option<&str>,
        error_message: Option<&str>,
    ) -> Result<(), String> {
        if next_status == "verified" {
            return Err(
                "Verified coverage status can only be assigned by canonical document coverage verification".into(),
            );
        }
        if !matches!(
            next_status,
            "queued" | "processing" | "failed" | "unsupported"
        ) {
            return Err("Invalid document coverage status".into());
        }
        if error_code.is_some_and(|value| value.len() > 128)
            || error_message.is_some_and(|value| value.len() > 2048)
        {
            return Err("Coverage error details exceed the allowed size".into());
        }

        let timestamp = now_timestamp()?;
        let tx = self
            .connection
            .transaction()
            .map_err(|error| format!("Cannot begin coverage status transaction: {error}"))?;
        ensure_task_document_linked(&tx, task_id, document_id)?;
        let current: Option<String> = tx
            .query_row(
                "SELECT status, evidence_id FROM document_coverage_units
             WHERE task_id = ?1 AND document_id = ?2 AND unit_key = ?3",
                params![task_id, document_id, unit_key],
                |row| row.get(0),
            )
            .optional()
            .map_err(|error| format!("Cannot read coverage unit status: {error}"))?;
        let current_status =
            current.ok_or_else(|| "Document coverage unit not found".to_string())?;

        let allowed = match (current_status.as_str(), next_status) {
            (same, next) if same == next => true,
            ("expected", "queued" | "processing" | "failed" | "unsupported") => true,
            ("queued", "processing" | "failed" | "unsupported") => true,
            ("processing", "queued" | "failed" | "unsupported") => true,
            ("processed", "failed") => true,
            ("failed" | "unsupported", "queued") => true,
            _ => false,
        };
        if !allowed {
            return Err(format!(
                "Invalid coverage transition: {current_status} -> {next_status}"
            ));
        }
        tx.execute(
            "UPDATE document_coverage_units
             SET status = ?4, error_code = ?5, error_message = ?6,
                 attempt_count = attempt_count + CASE WHEN ?4 = 'processing' AND status <> 'processing' THEN 1 ELSE 0 END,
                 completed_at = CASE WHEN ?4 IN ('failed', 'unsupported')
                                     THEN ?7 ELSE NULL END,
                 updated_at = ?7
             WHERE task_id = ?1 AND document_id = ?2 AND unit_key = ?3",
            params![task_id, document_id, unit_key, next_status, error_code, error_message, timestamp],
        ).map_err(|error| format!("Cannot update coverage unit: {error}"))?;

        refresh_progress(&tx, task_id, timestamp)?;
        append_event(
            &tx,
            task_id,
            None,
            "coverage.unit-status-changed",
            &serde_json::json!({
                "documentId": document_id,
                "unitKey": unit_key,
                "from": current_status,
                "to": next_status,
            }),
            timestamp,
        )?;
        tx.commit()
            .map_err(|error| format!("Cannot commit coverage status: {error}"))?;
        Ok(())
    }

    fn read_document_coverage_summary(
        connection: &rusqlite::Connection,
        task_id: &str,
    ) -> Result<DocumentCoverageSummary, String> {
        let (expected, processed, verified, failed, unsupported): (i64, i64, i64, i64, i64) =
            connection
                .query_row(
                    "SELECT
                    COUNT(*) FILTER (WHERE required = 1),
                    COUNT(*) FILTER (WHERE required = 1 AND status = 'processed'),
                    COUNT(*) FILTER (WHERE required = 1 AND status = 'verified'),
                    COUNT(*) FILTER (WHERE required = 1 AND status = 'failed'),
                    COUNT(*) FILTER (WHERE required = 1 AND status = 'unsupported')
                 FROM document_coverage_units WHERE task_id = ?1",
                    [task_id],
                    |row| {
                        Ok((
                            row.get(0)?,
                            row.get(1)?,
                            row.get(2)?,
                            row.get(3)?,
                            row.get(4)?,
                        ))
                    },
                )
                .map_err(|error| format!("Cannot calculate coverage totals: {error}"))?;

        let by_kind_and_status = {
            let mut statement = connection
                .prepare(
                    "SELECT unit_kind, status, COUNT(*)
                 FROM document_coverage_units
                 WHERE task_id = ?1 AND required = 1
                 GROUP BY unit_kind, status
                 ORDER BY unit_kind, status",
                )
                .map_err(|error| format!("Cannot prepare coverage summary: {error}"))?;
            let rows = statement
                .query_map([task_id], |row| {
                    Ok(CoverageStatusCount {
                        unit_kind: row.get(0)?,
                        status: row.get(1)?,
                        count: row.get(2)?,
                    })
                })
                .map_err(|error| format!("Cannot query coverage summary: {error}"))?;
            rows.collect::<Result<Vec<_>, _>>()
                .map_err(|error| format!("Cannot read coverage summary: {error}"))?
        };

        Ok(DocumentCoverageSummary {
            expected,
            processed,
            verified,
            failed,
            unsupported,
            pending: expected - processed - verified - failed - unsupported,
            by_kind_and_status,
        })
    }
}

fn lock_storage<'a>(
    state: &'a State<'_, Mutex<Storage>>,
) -> Result<std::sync::MutexGuard<'a, Storage>, String> {
    state
        .lock()
        .map_err(|_| "Storage lock is poisoned".to_string())
}

#[tauri::command]
pub fn create_agent_task(
    state: State<'_, Mutex<Storage>>,
    chat_id: String,
    message_id: Option<String>,
    task_type: String,
    request: Value,
    model_name: Option<String>,
) -> Result<AgentTaskRecord, String> {
    let mut storage = lock_storage(&state)?;
    storage.create_agent_task_record(
        &chat_id,
        message_id.as_deref(),
        &task_type,
        &request,
        model_name.as_deref(),
    )
}

#[tauri::command]
pub fn list_recoverable_agent_tasks(
    state: State<'_, Mutex<Storage>>,
    limit: Option<i64>,
) -> Result<Vec<AgentTaskRecord>, String> {
    let limit = limit.unwrap_or(50);
    if !(1..=100).contains(&limit) {
        return Err("Recoverable task page size must be between 1 and 100".into());
    }
    let storage = lock_storage(&state)?;
    let ids = {
        let mut statement = storage
            .connection
            .prepare(
                "SELECT id FROM agent_tasks
             WHERE runtime_name='mastra' AND task_type IN ('document-analysis','file-analysis','document-indexing') AND status IN ('queued', 'planning', 'running', 'verifying')
               AND cancel_requested = 0
               AND (status = 'queued' OR plan_json IS NOT NULL)
             ORDER BY updated_at ASC LIMIT ?1",
            )
            .map_err(|error| format!("Prepare recoverable task list: {error}"))?;
        let rows = statement
            .query_map([limit], |row| row.get::<_, String>(0))
            .map_err(|error| format!("Query recoverable task list: {error}"))?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|error| format!("Read recoverable task list: {error}"))?
    };
    ids.iter()
        .map(|id| query_task(&storage.connection, id))
        .collect::<Result<Vec<_>, _>>()
        .map(|tasks| tasks.into_iter().flatten().collect())
}

#[tauri::command]
pub fn get_agent_task(
    state: State<'_, Mutex<Storage>>,
    task_id: String,
) -> Result<Option<AgentTaskRecord>, String> {
    query_task(&lock_storage(&state)?.connection, &task_id)
}

#[tauri::command]
pub fn list_agent_tasks(
    state: State<'_, Mutex<Storage>>,
    chat_id: String,
    limit: Option<i64>,
) -> Result<Vec<AgentTaskRecord>, String> {
    let limit = limit.unwrap_or(50);
    if !(1..=MAX_TASK_PAGE_SIZE).contains(&limit) {
        return Err(format!(
            "Task page size must be between 1 and {MAX_TASK_PAGE_SIZE}"
        ));
    }
    let storage = lock_storage(&state)?;
    let ids = {
        let mut statement = storage
            .connection
            .prepare(
                "SELECT id FROM agent_tasks WHERE chat_id = ?1
             ORDER BY created_at DESC LIMIT ?2",
            )
            .map_err(|error| format!("Cannot prepare task list: {error}"))?;
        let rows = statement
            .query_map(params![chat_id, limit], |row| row.get::<_, String>(0))
            .map_err(|error| format!("Cannot query task list: {error}"))?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|error| format!("Cannot read task list: {error}"))?
    };
    ids.iter()
        .map(|id| {
            query_task(&storage.connection, id)?
                .ok_or_else(|| "Task disappeared while listing".into())
        })
        .collect()
}

#[tauri::command]
pub fn set_agent_task_status(
    state: State<'_, Mutex<Storage>>,
    task_id: String,
    status: String,
    error_code: Option<String>,
    error_message: Option<String>,
) -> Result<AgentTaskRecord, String> {
    lock_storage(&state)?.set_agent_task_status_record(
        &task_id,
        &status,
        error_code.as_deref(),
        error_message.as_deref(),
    )
}

#[tauri::command]
pub fn save_agent_task_plan(
    state: State<'_, Mutex<Storage>>,
    task_id: String,
    plan: Value,
) -> Result<(), String> {
    lock_storage(&state)?.save_agent_task_plan_record(&task_id, &plan)
}

#[tauri::command]
pub fn set_agent_task_runtime_run(
    state: State<'_, Mutex<Storage>>,
    task_id: String,
    run_id: String,
) -> Result<(), String> {
    lock_storage(&state)?.set_agent_task_runtime_run_record(&task_id, &run_id)
}

#[tauri::command]
pub fn upsert_agent_task_step(
    state: State<'_, Mutex<Storage>>,
    task_id: String,
    step_key: String,
    worker_kind: String,
    ordinal: i64,
    idempotency_key: String,
    dependencies: Vec<String>,
    input: Option<Value>,
    max_attempts: Option<i64>,
) -> Result<String, String> {
    lock_storage(&state)?.upsert_agent_task_step_record(
        &task_id,
        &step_key,
        &worker_kind,
        ordinal,
        &idempotency_key,
        &dependencies,
        input.as_ref(),
        max_attempts.unwrap_or(3),
    )
}

#[tauri::command]
pub fn claim_agent_task_step(
    state: State<'_, Mutex<Storage>>,
    task_id: String,
    step_id: String,
    lease_token: String,
    lease_duration_ms: Option<i64>,
) -> Result<bool, String> {
    lock_storage(&state)?.claim_agent_task_step_record(
        &task_id,
        &step_id,
        &lease_token,
        lease_duration_ms.unwrap_or(90_000),
    )
}

#[tauri::command]
pub fn renew_agent_task_step_lease(
    state: State<'_, Mutex<Storage>>,
    task_id: String,
    step_id: String,
    lease_token: String,
    lease_duration_ms: Option<i64>,
) -> Result<bool, String> {
    lock_storage(&state)?.renew_agent_task_step_lease_record(
        &task_id,
        &step_id,
        &lease_token,
        lease_duration_ms.unwrap_or(90_000),
    )
}

#[tauri::command]
pub fn release_agent_task_step_lease(
    state: State<'_, Mutex<Storage>>,
    task_id: String,
    step_id: String,
    lease_token: String,
) -> Result<bool, String> {
    lock_storage(&state)?.release_agent_task_step_lease_record(&task_id, &step_id, &lease_token)
}

#[tauri::command]
pub fn set_agent_task_step_status(
    state: State<'_, Mutex<Storage>>,
    task_id: String,
    step_id: String,
    status: String,
    output: Option<Value>,
    checkpoint: Option<Value>,
    error_code: Option<String>,
    error_message: Option<String>,
    lease_token: String,
) -> Result<(), String> {
    lock_storage(&state)?.set_agent_task_step_status_record(
        &task_id,
        &step_id,
        &status,
        output.as_ref(),
        checkpoint.as_ref(),
        error_code.as_deref(),
        error_message.as_deref(),
        &lease_token,
    )
}

#[tauri::command]
pub fn request_agent_task_cancel(
    state: State<'_, Mutex<Storage>>,
    task_id: String,
) -> Result<(), String> {
    lock_storage(&state)?.request_agent_task_cancel_record(&task_id)
}

#[tauri::command]
pub fn upsert_document_coverage_units(
    state: State<'_, Mutex<Storage>>,
    task_id: String,
    document_id: String,
    units: Vec<CoverageUnitInput>,
) -> Result<DocumentCoverageSummary, String> {
    lock_storage(&state)?.upsert_document_coverage_units_record(&task_id, &document_id, &units)
}

#[tauri::command]
pub fn save_document_evidence(
    state: State<'_, Mutex<Storage>>,
    task_id: String,
    document_id: String,
    unit_key: String,
    evidence_kind: String,
    content_text: Option<String>,
    structured_content: Option<Value>,
    asset_blob_sha256: Option<String>,
) -> Result<String, String> {
    lock_storage(&state)?.save_document_evidence_record(
        &task_id,
        &document_id,
        &unit_key,
        &evidence_kind,
        content_text.as_deref(),
        structured_content.as_ref(),
        asset_blob_sha256.as_deref(),
    )
}

#[tauri::command]
pub fn set_document_coverage_unit_status(
    state: State<'_, Mutex<Storage>>,
    task_id: String,
    document_id: String,
    unit_key: String,
    status: String,
    error_code: Option<String>,
    error_message: Option<String>,
) -> Result<(), String> {
    lock_storage(&state)?.update_document_coverage_unit_record(
        &task_id,
        &document_id,
        &unit_key,
        &status,
        error_code.as_deref(),
        error_message.as_deref(),
    )
}

#[tauri::command]
pub fn get_document_coverage_summary(
    state: State<'_, Mutex<Storage>>,
    task_id: String,
) -> Result<DocumentCoverageSummary, String> {
    let storage = lock_storage(&state)?;
    Storage::read_document_coverage_summary(&storage.connection, &task_id)
}

fn host_required_string<'a>(params: &'a Value, key: &str) -> Result<&'a str, String> {
    params
        .get(key)
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
        .ok_or_else(|| format!("Missing or invalid host RPC parameter: {key}"))
}

fn host_optional_string<'a>(params: &'a Value, key: &str) -> Result<Option<&'a str>, String> {
    match params.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(value) => value
            .as_str()
            .map(Some)
            .ok_or_else(|| format!("Invalid host RPC parameter: {key}")),
    }
}

fn host_optional_value<'a>(params: &'a Value, key: &str) -> Option<&'a Value> {
    params.get(key).filter(|value| !value.is_null())
}

fn host_required_i64(params: &Value, key: &str) -> Result<i64, String> {
    params
        .get(key)
        .and_then(Value::as_i64)
        .ok_or_else(|| format!("Missing or invalid host RPC parameter: {key}"))
}

/// Dispatches a narrowly allowlisted Node/Mastra host request against the
/// canonical Rust-owned SQLite store. The assigned task ID is injected by the
/// host context and cannot be changed by model-generated tool arguments.
pub fn dispatch_agent_host_request(
    storage: &mut Storage,
    assigned_task_id: &str,
    method: &str,
    params: Value,
) -> Result<Value, String> {
    validate_token(assigned_task_id, "assigned task ID", 128)?;
    let serialized = serde_json::to_vec(&params)
        .map_err(|error| format!("Cannot serialize host RPC parameters: {error}"))?;
    if serialized.len() > MAX_TASK_JSON_BYTES {
        return Err("Host RPC parameters exceed the per-operation size limit".into());
    }

    if !params.is_object() {
        return Err("Host RPC parameters must be a JSON object".into());
    }

    let requested_task_id = host_required_string(&params, "taskId")?;
    validate_token(requested_task_id, "host RPC task ID", 128)?;
    if requested_task_id != assigned_task_id {
        return Err("Host RPC task scope violation".into());
    }

    let result = match method {
        "get_task_execution_manifest" => {
            storage.get_task_execution_manifest_record(assigned_task_id)?
        }
        "task_retrieval" => {
            let task =
                query_task(&storage.connection, assigned_task_id)?.ok_or("Agent task not found")?;
            if task.cancel_requested
                || matches!(task.status.as_str(), "completed" | "failed" | "cancelled")
            {
                return Err("Agent task is no longer active".into());
            }
            let mut statement = storage.connection.prepare(
                "SELECT d.id,r.id,v.id,v.version_number,v.file_name,
                 COALESCE((SELECT max(c.ordinal) FROM document_chunks c WHERE c.document_id=d.id),-1),t.chat_id,m.id
                 FROM agent_tasks t JOIN messages m ON m.id=t.message_id AND m.chat_id=t.chat_id AND m.role='user'
                 JOIN attachment_references r ON r.message_id=m.id AND r.chat_id=m.chat_id AND r.purpose='message'
                 JOIN attachment_versions v ON v.id=r.attachment_version_id
                 JOIN extracted_documents d ON d.id=(SELECT d2.id FROM extracted_documents d2
                    WHERE d2.blob_sha256=v.blob_sha256 AND d2.status='completed'
                    AND d2.extractor=json_extract(t.request_json,'$.extractor')
                    AND d2.extractor_version=json_extract(t.request_json,'$.extractorVersion')
                    ORDER BY d2.updated_at DESC LIMIT 1)
                 WHERE t.id=?1 AND (json_extract(t.request_json,'$.sourceAttachmentIds') IS NULL OR EXISTS
                    (SELECT 1 FROM json_each(json_extract(t.request_json,'$.sourceAttachmentIds')) x
                     WHERE x.value IN (r.id,v.id,v.attachment_id)))"
            ).map_err(|e|e.to_string())?;
            let sources = statement.query_map([assigned_task_id], |r| Ok(serde_json::json!({
                "documentId":r.get::<_,String>(0)?,"referenceId":r.get::<_,String>(1)?,
                "attachmentVersionId":r.get::<_,String>(2)?,"versionNumber":r.get::<_,i64>(3)?,
                "name":r.get::<_,String>(4)?,"through":r.get::<_,i64>(5)?,"archiveEntryId":null,
                "chatId":r.get::<_,String>(6)?,"messageId":r.get::<_,String>(7)?
            }))).map_err(|e|e.to_string())?.collect::<Result<Vec<_>,_>>().map_err(|e|e.to_string())?;
            super::retrieval::candidates(&storage.connection, &sources, &params)?
        }
        "get_task_document_chunks" => storage.get_task_document_chunks_record(
            assigned_task_id,
            host_required_string(&params, "documentId")?,
            params.get("offset").and_then(Value::as_i64).unwrap_or(0),
            params.get("limit").and_then(Value::as_i64).unwrap_or(20),
        )?,
        "read_task_document_asset_chunk" => {
            let document_id = host_required_string(&params, "documentId")?;
            let asset_id = host_required_string(&params, "assetId")?;
            let offset = params.get("offset").and_then(Value::as_u64).unwrap_or(0);
            let allowed_documents = task_document_ids(&storage.connection, assigned_task_id)?;
            if !allowed_documents.iter().any(|id| id == document_id) {
                return Err("Image asset is outside the assigned task document scope".into());
            }
            let (relative_path, mime_type, expected_size, asset_hash): (
                String,
                Option<String>,
                u64,
                String,
            ) = storage
                .connection
                .query_row(
                    "SELECT b.relative_path, a.mime_type, b.original_size, b.sha256
                     FROM document_assets a
                     JOIN extracted_documents d ON d.id = a.document_id
                     JOIN blobs b ON b.sha256 = a.blob_sha256
                     WHERE a.id = ?1 AND a.document_id = ?2
                       AND a.asset_type = 'image' AND d.status = 'completed'",
                    params![asset_id, document_id],
                    |row| {
                        Ok((
                            row.get(0)?,
                            row.get(1)?,
                            row.get::<_, i64>(2)? as u64,
                            row.get(3)?,
                        ))
                    },
                )
                .map_err(|error| format!("Cannot resolve task image asset: {error}"))?;
            if expected_size == 0 || expected_size > MAX_AGENT_ASSET_BYTES {
                return Err(format!(
                    "Image asset size {expected_size} is outside the supported 1..={MAX_AGENT_ASSET_BYTES} byte range"
                ));
            }
            if offset >= expected_size {
                return Err("Image asset read offset is at or beyond end of file".into());
            }
            let path = storage.resolve_blob_path(&relative_path)?;
            let mut file = File::open(path)
                .map_err(|error| format!("Cannot open task image asset: {error}"))?;
            let actual_size = file
                .metadata()
                .map_err(|error| format!("Cannot inspect task image asset: {error}"))?
                .len();
            if actual_size != expected_size {
                return Err("Image asset size differs from its registered blob metadata".into());
            }
            file.seek(SeekFrom::Start(offset))
                .map_err(|error| format!("Cannot seek task image asset: {error}"))?;
            let remaining = (expected_size - offset) as usize;
            let mut bytes = vec![0_u8; remaining.min(MAX_AGENT_ASSET_CHUNK_BYTES)];
            let read = file
                .read(&mut bytes)
                .map_err(|error| format!("Cannot read task image asset: {error}"))?;
            bytes.truncate(read);
            if bytes.is_empty() {
                return Err("Image asset read returned an empty chunk before EOF".into());
            }
            serde_json::json!({
                "documentId": document_id,
                "assetId": asset_id,
                "offset": offset,
                "totalBytes": expected_size,
                "nextOffset": offset + bytes.len() as u64,
                "hasMore": (offset + bytes.len() as u64) < expected_size,
                "mimeType": mime_type,
                "assetBlobSha256": asset_hash,
                "bytes": bytes
            })
        }

        "inventory_task_document_coverage" => {
            storage.inventory_task_document_coverage_record(assigned_task_id)?
        }
        "verify_task_document_coverage" => {
            storage.verify_task_document_coverage_record(assigned_task_id)?
        }
        "get_agent_task" => {
            serde_json::to_value(query_task(&storage.connection, assigned_task_id)?)
                .map_err(|error| format!("Cannot serialize agent task: {error}"))?
        }

        "set_agent_task_status" => {
            let record = storage.set_agent_task_status_record(
                assigned_task_id,
                host_required_string(&params, "status")?,
                host_optional_string(&params, "errorCode")?,
                host_optional_string(&params, "errorMessage")?,
            )?;
            serde_json::to_value(record)
                .map_err(|error| format!("Cannot serialize updated task: {error}"))?
        }

        "save_agent_task_plan" => {
            let plan = params
                .get("plan")
                .ok_or_else(|| "Missing host RPC parameter: plan".to_string())?;
            storage.save_agent_task_plan_record(assigned_task_id, plan)?;
            serde_json::json!({"saved": true})
        }

        "set_agent_task_runtime_run" => {
            storage.set_agent_task_runtime_run_record(
                assigned_task_id,
                host_required_string(&params, "runId")?,
            )?;
            serde_json::json!({"saved": true})
        }

        "upsert_agent_task_step" => {
            let dependencies: Vec<String> = match params.get("dependencies") {
                None | Some(Value::Null) => Vec::new(),
                Some(value) => serde_json::from_value(value.clone())
                    .map_err(|error| format!("Invalid host RPC dependencies: {error}"))?,
            };
            let step_id = storage.upsert_agent_task_step_record(
                assigned_task_id,
                host_required_string(&params, "stepKey")?,
                host_required_string(&params, "workerKind")?,
                host_required_i64(&params, "ordinal")?,
                host_required_string(&params, "idempotencyKey")?,
                &dependencies,
                host_optional_value(&params, "input"),
                params
                    .get("maxAttempts")
                    .and_then(Value::as_i64)
                    .unwrap_or(3),
            )?;
            serde_json::json!({"stepId": step_id})
        }

        "claim_agent_task_step" => {
            let claimed = storage.claim_agent_task_step_record(
                assigned_task_id,
                host_required_string(&params, "stepId")?,
                host_required_string(&params, "leaseToken")?,
                params
                    .get("leaseDurationMs")
                    .and_then(Value::as_i64)
                    .unwrap_or(90_000),
            )?;
            serde_json::json!({"claimed": claimed})
        }

        "renew_agent_task_step_lease" => {
            let renewed = storage.renew_agent_task_step_lease_record(
                assigned_task_id,
                host_required_string(&params, "stepId")?,
                host_required_string(&params, "leaseToken")?,
                params
                    .get("leaseDurationMs")
                    .and_then(Value::as_i64)
                    .unwrap_or(90_000),
            )?;
            serde_json::json!({"renewed": renewed})
        }

        "release_agent_task_step_lease" => {
            let released = storage.release_agent_task_step_lease_record(
                assigned_task_id,
                host_required_string(&params, "stepId")?,
                host_required_string(&params, "leaseToken")?,
            )?;
            serde_json::json!({"released": released})
        }

        "set_agent_task_step_status" => {
            storage.set_agent_task_step_status_record(
                assigned_task_id,
                host_required_string(&params, "stepId")?,
                host_required_string(&params, "status")?,
                host_optional_value(&params, "output"),
                host_optional_value(&params, "checkpoint"),
                host_optional_string(&params, "errorCode")?,
                host_optional_string(&params, "errorMessage")?,
                &host_required_string(&params, "leaseToken")?,
            )?;
            serde_json::json!({"saved": true})
        }

        "request_agent_task_cancel" => {
            storage.request_agent_task_cancel_record(assigned_task_id)?;
            serde_json::json!({"cancelRequested": true})
        }

        "upsert_document_coverage_units" => {
            let document_id = host_required_string(&params, "documentId")?;
            let units: Vec<CoverageUnitInput> = serde_json::from_value(
                params
                    .get("units")
                    .cloned()
                    .ok_or_else(|| "Missing host RPC parameter: units".to_string())?,
            )
            .map_err(|error| format!("Invalid host coverage inventory: {error}"))?;
            let summary = storage.upsert_document_coverage_units_record(
                assigned_task_id,
                document_id,
                &units,
            )?;
            serde_json::to_value(summary)
                .map_err(|error| format!("Cannot serialize coverage summary: {error}"))?
        }

        "save_document_evidence" => {
            let document_id = host_required_string(&params, "documentId")?;
            let unit_key = host_required_string(&params, "unitKey")?;
            let evidence_kind = host_required_string(&params, "evidenceKind")?;
            let evidence_id = storage.save_document_evidence_record(
                assigned_task_id,
                document_id,
                unit_key,
                evidence_kind,
                host_optional_string(&params, "contentText")?,
                host_optional_value(&params, "structuredContent"),
                host_optional_string(&params, "assetBlobSha256")?,
            )?;
            serde_json::json!({"evidenceId": evidence_id})
        }

        "set_document_coverage_unit_status" => {
            storage.update_document_coverage_unit_record(
                assigned_task_id,
                host_required_string(&params, "documentId")?,
                host_required_string(&params, "unitKey")?,
                host_required_string(&params, "status")?,
                host_optional_string(&params, "errorCode")?,
                host_optional_string(&params, "errorMessage")?,
            )?;
            serde_json::json!({"saved": true})
        }

        "get_document_coverage_summary" => {
            let summary =
                Storage::read_document_coverage_summary(&storage.connection, assigned_task_id)?;
            serde_json::to_value(summary)
                .map_err(|error| format!("Cannot serialize coverage summary: {error}"))?
        }

        _ => return Err(format!("Host RPC method is not allowlisted: {method}")),
    };

    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, path::PathBuf};

    struct TestDirectory(PathBuf);

    impl Drop for TestDirectory {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn test_storage() -> (TestDirectory, Storage) {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let directory = TestDirectory(
            std::env::temp_dir().join(format!("sonne-agent-tasks-{}-{nonce}", std::process::id())),
        );
        fs::create_dir_all(&directory.0).unwrap();
        let storage = Storage::initialize(&directory.0).unwrap();
        storage
            .connection
            .execute(
                "INSERT INTO chats (id, title, created_at, updated_at)
             VALUES ('chat-task-test', 'Task Test', 1, 1)",
                [],
            )
            .unwrap();
        (directory, storage)
    }

    fn create_task_with_attached_document(
        storage: &mut Storage,
        document_id: &str,
        blob_hash: &str,
        extractor: &str,
        extractor_version: &str,
    ) -> AgentTaskRecord {
        let message_id = format!("message-{document_id}");
        let attachment_id = format!("attachment-{document_id}");
        let version_id = format!("version-{document_id}");
        let reference_id = format!("reference-{document_id}");
        let relative_path = format!("{}/{}.blob", &blob_hash[..2], blob_hash);

        storage.connection.execute(
            "INSERT INTO blobs (sha256,relative_path,original_size,stored_size,created_at,last_accessed_at)
             VALUES (?1,?2,32,32,1,1)",
            rusqlite::params![blob_hash, relative_path],
        ).unwrap();
        storage
            .connection
            .execute(
                "INSERT INTO messages (id,chat_id,role,content,created_at)
             VALUES (?1,'chat-task-test','user','analyze attached source',2)",
                [&message_id],
            )
            .unwrap();
        storage
            .connection
            .execute(
                "INSERT INTO attachments (id,created_at,updated_at) VALUES (?1,1,1)",
                [&attachment_id],
            )
            .unwrap();
        storage
            .connection
            .execute(
                "INSERT INTO attachment_versions
             (id,attachment_id,version_number,blob_sha256,file_name,extension,mime_type,created_at)
             VALUES (?1,?2,1,?3,'source.bin','bin','application/octet-stream',1)",
                rusqlite::params![version_id, attachment_id, blob_hash],
            )
            .unwrap();
        storage
            .connection
            .execute(
                "INSERT INTO attachment_references
             (id,chat_id,attachment_version_id,message_id,purpose,position,created_at)
             VALUES (?1,'chat-task-test',?2,?3,'message',0,2)",
                rusqlite::params![reference_id, version_id, message_id],
            )
            .unwrap();
        storage
            .connection
            .execute(
                "INSERT INTO extracted_documents
             (id,blob_sha256,extractor,extractor_version,status,created_at,updated_at)
             VALUES (?1,?2,?3,?4,'completed',3,3)",
                rusqlite::params![document_id, blob_hash, extractor, extractor_version],
            )
            .unwrap();

        let request = serde_json::json!({
            "extractor": extractor,
            "extractorVersion": extractor_version,
            "sourceAttachmentIds": [reference_id]
        });
        storage
            .create_agent_task_record(
                "chat-task-test",
                Some(&message_id),
                "document-analysis",
                &request,
                None,
            )
            .unwrap()
    }

    #[test]
    fn task_state_transitions_and_completion_require_verified_document_coverage() {
        let (_directory, mut storage) = test_storage();
        let task = storage
            .create_agent_task_record(
                "chat-task-test",
                None,
                "document-analysis",
                &serde_json::json!({"prompt": "inspect source"}),
                Some("sonne-pro-ai:latest"),
            )
            .unwrap();

        assert_eq!(task.status, "queued");
        assert!(
            storage
                .set_agent_task_status_record(&task.id, "completed", None, None)
                .is_err()
        );

        let running = storage
            .set_agent_task_status_record(&task.id, "running", None, None)
            .unwrap();
        assert_eq!(running.status, "running");
        assert!(
            storage
                .set_agent_task_status_record(&task.id, "queued", None, None)
                .is_err()
        );
    }

    #[test]
    fn task_steps_are_idempotent_and_reject_dependency_cycles_by_self_reference() {
        let (_directory, mut storage) = test_storage();
        let task = storage
            .create_agent_task_record(
                "chat-task-test",
                None,
                "document-analysis",
                &serde_json::json!({}),
                None,
            )
            .unwrap();

        let first = storage
            .upsert_agent_task_step_record(
                &task.id,
                "extract-doc-1",
                "document",
                0,
                "extract-doc-1-v1",
                &[],
                None,
                3,
            )
            .unwrap();
        let second = storage
            .upsert_agent_task_step_record(
                &task.id,
                "extract-doc-1",
                "document",
                0,
                "extract-doc-1-v1",
                &[],
                None,
                3,
            )
            .unwrap();
        assert_eq!(first, second);

        assert!(
            storage
                .upsert_agent_task_step_record(
                    &task.id,
                    "self-dependent",
                    "document",
                    1,
                    "self-v1",
                    &["self-dependent".into()],
                    None,
                    3,
                )
                .is_err()
        );

        assert!(
            storage
                .upsert_agent_task_step_record(
                    &task.id,
                    "extract-doc-1",
                    "document",
                    0,
                    "different-idempotency-key",
                    &[],
                    None,
                    3,
                )
                .is_err()
        );
    }

    #[test]
    fn task_step_leases_prevent_concurrent_claims_and_reject_stale_owners() {
        let (_directory, mut storage) = test_storage();
        let task = storage
            .create_agent_task_record(
                "chat-task-test",
                None,
                "document-analysis",
                &serde_json::json!({}),
                None,
            )
            .unwrap();
        let step_id = storage
            .upsert_agent_task_step_record(
                &task.id,
                "leased-step",
                "document",
                0,
                "leased-step-v1",
                &[],
                None,
                3,
            )
            .unwrap();

        assert!(
            storage
                .claim_agent_task_step_record(&task.id, &step_id, "runtime-a", 90_000)
                .unwrap()
        );
        assert!(
            !storage
                .claim_agent_task_step_record(&task.id, &step_id, "runtime-b", 90_000)
                .unwrap()
        );
        assert!(
            storage
                .renew_agent_task_step_lease_record(&task.id, &step_id, "runtime-a", 90_000)
                .unwrap(),
            "the owner must be able to renew while the step is still queued"
        );

        storage
            .set_agent_task_step_status_record(
                &task.id,
                &step_id,
                "running",
                None,
                None,
                None,
                None,
                "runtime-a",
            )
            .unwrap();
        assert!(
            storage
                .renew_agent_task_step_lease_record(&task.id, &step_id, "runtime-a", 90_000)
                .unwrap()
        );
        storage
            .set_agent_task_step_status_record(
                &task.id,
                &step_id,
                "failed",
                None,
                None,
                Some("transient"),
                Some("retry"),
                "runtime-a",
            )
            .unwrap();
        storage
            .set_agent_task_step_status_record(
                &task.id,
                &step_id,
                "queued",
                None,
                None,
                None,
                None,
                "runtime-a",
            )
            .unwrap();
        assert!(
            storage
                .set_agent_task_step_status_record(
                    &task.id,
                    &step_id,
                    "completed",
                    None,
                    None,
                    None,
                    None,
                    "runtime-b"
                )
                .is_err()
        );
        storage
            .set_agent_task_step_status_record(
                &task.id,
                &step_id,
                "running",
                None,
                None,
                None,
                None,
                "runtime-a",
            )
            .unwrap();
        storage
            .set_agent_task_step_status_record(
                &task.id,
                &step_id,
                "completed",
                None,
                None,
                None,
                None,
                "runtime-a",
            )
            .unwrap();
        assert!(
            !storage
                .renew_agent_task_step_lease_record(&task.id, &step_id, "runtime-a", 90_000)
                .unwrap()
        );
    }

    #[test]
    fn expired_task_step_lease_can_be_reclaimed_but_old_owner_cannot_write() {
        let (_directory, mut storage) = test_storage();
        let task = storage
            .create_agent_task_record(
                "chat-task-test",
                None,
                "document-analysis",
                &serde_json::json!({}),
                None,
            )
            .unwrap();
        let step_id = storage
            .upsert_agent_task_step_record(
                &task.id,
                "recoverable-step",
                "document",
                0,
                "recoverable-step-v1",
                &[],
                None,
                3,
            )
            .unwrap();

        assert!(
            storage
                .claim_agent_task_step_record(&task.id, &step_id, "runtime-old", 90_000)
                .unwrap()
        );
        storage
            .connection
            .execute(
                "UPDATE agent_task_steps SET lease_expires_at = 0 WHERE id = ?1",
                [&step_id],
            )
            .unwrap();
        assert!(
            storage
                .claim_agent_task_step_record(&task.id, &step_id, "runtime-new", 90_000)
                .unwrap()
        );
        assert!(
            storage
                .set_agent_task_step_status_record(
                    &task.id,
                    &step_id,
                    "running",
                    None,
                    None,
                    None,
                    None,
                    "runtime-old"
                )
                .is_err()
        );
        storage
            .set_agent_task_step_status_record(
                &task.id,
                &step_id,
                "running",
                None,
                None,
                None,
                None,
                "runtime-new",
            )
            .unwrap();
    }

    #[test]
    fn canonical_verification_rejects_evidence_that_no_longer_matches_source() {
        let (_directory, mut storage) = test_storage();
        let blob_hash = "d".repeat(64);
        let task = create_task_with_attached_document(
            &mut storage,
            "doc-verify-source",
            &blob_hash,
            "test",
            "1",
        );
        storage.connection.execute(
            "INSERT INTO document_chunks
             (id,document_id,ordinal,content,chunk_type,metadata_json)
             VALUES ('chunk-verify-source','doc-verify-source',0,'Original source text','text','{}')",
            [],
        ).unwrap();
        storage.upsert_document_coverage_units_record(
            &task.id,
            "doc-verify-source",
            &[CoverageUnitInput {
                unit_key: "chunk-chunk-verify-source".into(),
                unit_kind: "text".into(),
                source_locator: serde_json::json!({"source":"document_chunk","chunkId":"chunk-verify-source"}),
                required: true,
            }],
        ).unwrap();
        storage
            .save_document_evidence_record(
                &task.id,
                "doc-verify-source",
                "chunk-chunk-verify-source",
                "document_chunk",
                Some("Original source text"),
                Some(&serde_json::json!({"chunkId":"chunk-verify-source"})),
                None,
            )
            .unwrap();
        storage.connection.execute(
            "UPDATE document_chunks SET content='Changed source text' WHERE id='chunk-verify-source'", []
        ).unwrap();

        let result = storage
            .verify_task_document_coverage_record(&task.id)
            .unwrap();
        assert_eq!(result["verifiedNow"], 0);
        assert_eq!(result["failedNow"], 1);
        assert_eq!(result["summary"]["verified"], 0);
        assert_eq!(result["summary"]["failed"], 1);
    }

    #[test]
    fn coverage_evidence_and_verification_are_reconciled_without_summaries() {
        let (_directory, mut storage) = test_storage();
        let blob_hash = "a".repeat(64);
        let task = create_task_with_attached_document(
            &mut storage,
            "doc-coverage-test",
            &blob_hash,
            "test",
            "1",
        );
        storage.connection.execute(
            "INSERT INTO document_chunks
             (id,document_id,ordinal,content,chunk_type,metadata_json)
             VALUES ('chunk-coverage-test','doc-coverage-test',0,'Original page content','text','{}')",
            [],
        ).unwrap();
        let summary = storage
            .upsert_document_coverage_units_record(
                &task.id,
                "doc-coverage-test",
                &[CoverageUnitInput {
                    unit_key: "chunk-chunk-coverage-test".into(),
                    unit_kind: "text".into(),
                    source_locator: serde_json::json!({"source":"document_chunk","chunkId":"chunk-coverage-test"}),
                    required: true,
                }],
            )
            .unwrap();
        assert_eq!(summary.expected, 1);

        let evidence_id = storage
            .save_document_evidence_record(
                &task.id,
                "doc-coverage-test",
                "chunk-chunk-coverage-test",
                "document_chunk",
                Some("Original page content"),
                Some(&serde_json::json!({"chunkId":"chunk-coverage-test"})),
                None,
            )
            .unwrap();
        assert!(!evidence_id.is_empty());

        let direct_verification = storage.update_document_coverage_unit_record(
            &task.id,
            "doc-coverage-test",
            "chunk-chunk-coverage-test",
            "verified",
            None,
            None,
        );
        assert!(
            direct_verification.is_err(),
            "generic status updates must not bypass canonical verification"
        );
        let verification = storage
            .verify_task_document_coverage_record(&task.id)
            .unwrap();
        assert_eq!(verification["verifiedNow"], 1);
        assert_eq!(verification["failedNow"], 0);

        let summary =
            Storage::read_document_coverage_summary(&storage.connection, &task.id).unwrap();
        assert_eq!(summary.expected, 1);
        assert_eq!(summary.verified, 1);
        assert_eq!(summary.failed, 0);

        storage
            .set_agent_task_status_record(&task.id, "running", None, None)
            .unwrap();
        storage
            .set_agent_task_status_record(&task.id, "verifying", None, None)
            .unwrap();
        let completed = storage
            .set_agent_task_status_record(&task.id, "completed", None, None)
            .unwrap();
        assert_eq!(completed.status, "completed");
        assert_eq!(completed.progress_expected, 1);
        assert_eq!(completed.progress_processed, 1);
    }

    #[test]
    fn updating_evidence_invalidates_previous_coverage_verification() {
        let (_directory, mut storage) = test_storage();
        let blob_hash = "f".repeat(64);
        let task = create_task_with_attached_document(
            &mut storage,
            "doc-evidence-reset",
            &blob_hash,
            "test",
            "1",
        );
        storage
            .connection
            .execute(
                "INSERT INTO document_chunks
             (id,document_id,ordinal,content,chunk_type,metadata_json)
             VALUES ('chunk-evidence-reset','doc-evidence-reset',0,'Original content','text','{}')",
                [],
            )
            .unwrap();
        storage.upsert_document_coverage_units_record(
            &task.id,
            "doc-evidence-reset",
            &[CoverageUnitInput {
                unit_key: "chunk-chunk-evidence-reset".into(),
                unit_kind: "text".into(),
                source_locator: serde_json::json!({"source":"document_chunk","chunkId":"chunk-evidence-reset"}),
                required: true,
            }],
        ).unwrap();
        storage
            .save_document_evidence_record(
                &task.id,
                "doc-evidence-reset",
                "chunk-chunk-evidence-reset",
                "document_chunk",
                Some("Original content"),
                Some(&serde_json::json!({"chunkId":"chunk-evidence-reset"})),
                None,
            )
            .unwrap();

        let first_verification = storage
            .verify_task_document_coverage_record(&task.id)
            .unwrap();
        assert_eq!(first_verification["verifiedNow"], 1);
        assert_eq!(first_verification["summary"]["verified"], 1);

        storage.upsert_document_coverage_units_record(
            &task.id,
            "doc-evidence-reset",
            &[CoverageUnitInput {
                unit_key: "chunk-chunk-evidence-reset".into(),
                unit_kind: "text".into(),
                source_locator: serde_json::json!({"source":"document_chunk","chunkId":"chunk-evidence-reset","revision":2}),
                required: true,
            }],
        ).unwrap();
        let after_definition_change =
            Storage::read_document_coverage_summary(&storage.connection, &task.id).unwrap();
        assert_eq!(after_definition_change.processed, 0);
        assert_eq!(after_definition_change.verified, 0);
        let stale_evidence: Option<String> = storage.connection.query_row(
            "SELECT evidence_id FROM document_coverage_units WHERE task_id=?1 AND document_id='doc-evidence-reset' AND unit_key='chunk-chunk-evidence-reset'",
            [&task.id],
            |row| row.get(0),
        ).unwrap();
        assert!(
            stale_evidence.is_none(),
            "changing the source definition must detach old evidence"
        );

        storage
            .save_document_evidence_record(
                &task.id,
                "doc-evidence-reset",
                "chunk-chunk-evidence-reset",
                "document_chunk",
                Some("Original content"),
                Some(&serde_json::json!({"chunkId":"chunk-evidence-reset"})),
                None,
            )
            .unwrap();
        let reverified = storage
            .verify_task_document_coverage_record(&task.id)
            .unwrap();
        assert_eq!(reverified["verifiedNow"], 1);

        storage
            .save_document_evidence_record(
                &task.id,
                "doc-evidence-reset",
                "chunk-chunk-evidence-reset",
                "document_chunk",
                Some("Changed evidence content"),
                Some(&serde_json::json!({"chunkId":"chunk-evidence-reset"})),
                None,
            )
            .unwrap();
        let after_update =
            Storage::read_document_coverage_summary(&storage.connection, &task.id).unwrap();
        assert_eq!(after_update.processed, 1);
        assert_eq!(after_update.verified, 0);

        let second_verification = storage
            .verify_task_document_coverage_record(&task.id)
            .unwrap();
        assert_eq!(second_verification["verifiedNow"], 0);
        assert_eq!(second_verification["failedNow"], 1);
        assert_eq!(second_verification["summary"]["verified"], 0);
        assert_eq!(second_verification["summary"]["failed"], 1);
    }

    #[test]
    fn legacy_verified_coverage_is_revalidated_before_task_completion() {
        let (_directory, mut storage) = test_storage();
        let blob_hash = "e".repeat(64);
        let task = create_task_with_attached_document(
            &mut storage,
            "doc-legacy-verified",
            &blob_hash,
            "test",
            "1",
        );
        storage.connection.execute(
            "INSERT INTO document_chunks
             (id,document_id,ordinal,content,chunk_type,metadata_json)
             VALUES ('chunk-legacy-verified','doc-legacy-verified',0,'Canonical source text','text','{}')",
            [],
        ).unwrap();

        let unit_key = "chunk-chunk-legacy-verified";
        storage
            .upsert_document_coverage_units_record(
                &task.id,
                "doc-legacy-verified",
                &[CoverageUnitInput {
                    unit_key: unit_key.into(),
                    unit_kind: "text".into(),
                    source_locator: serde_json::json!({
                        "source":"document_chunk",
                        "chunkId":"chunk-legacy-verified"
                    }),
                    required: true,
                }],
            )
            .unwrap();
        storage
            .save_document_evidence_record(
                &task.id,
                "doc-legacy-verified",
                unit_key,
                "document_chunk",
                Some("Stale evidence text"),
                Some(&serde_json::json!({"chunkId":"chunk-legacy-verified"})),
                None,
            )
            .unwrap();

        // Simulate a persisted row written by the old generic setter.
        storage
            .connection
            .execute(
                "UPDATE document_coverage_units
             SET status='verified', completed_at=5
             WHERE task_id=?1 AND document_id='doc-legacy-verified' AND unit_key=?2",
                rusqlite::params![task.id, unit_key],
            )
            .unwrap();

        storage
            .set_agent_task_status_record(&task.id, "running", None, None)
            .unwrap();
        storage
            .set_agent_task_status_record(&task.id, "verifying", None, None)
            .unwrap();
        let completion = storage.set_agent_task_status_record(&task.id, "completed", None, None);
        assert!(
            completion.unwrap_err().contains("not verified"),
            "stale legacy verification must not permit task completion"
        );

        let summary =
            Storage::read_document_coverage_summary(&storage.connection, &task.id).unwrap();
        assert_eq!(summary.verified, 0);
        assert_eq!(summary.failed, 1);
        let status: String = storage
            .connection
            .query_row(
                "SELECT status FROM document_coverage_units
             WHERE task_id=?1 AND document_id='doc-legacy-verified' AND unit_key=?2",
                rusqlite::params![task.id, unit_key],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(status, "failed");
    }

    #[test]
    fn completed_tasks_reject_coverage_mutations() {
        let (_directory, mut storage) = test_storage();
        let blob_hash = "c".repeat(64);
        let task = create_task_with_attached_document(
            &mut storage,
            "doc-terminal-coverage",
            &blob_hash,
            "test",
            "1",
        );
        storage.connection.execute(
            "INSERT INTO document_chunks
             (id,document_id,ordinal,content,chunk_type,metadata_json)
             VALUES ('chunk-terminal-coverage','doc-terminal-coverage',0,'Terminal source text','text','{}')",
            [],
        ).unwrap();

        let inventory = storage
            .inventory_task_document_coverage_record(&task.id)
            .unwrap();
        assert_eq!(inventory["processed"], 1);
        let verification = storage
            .verify_task_document_coverage_record(&task.id)
            .unwrap();
        assert_eq!(verification["verifiedNow"], 1);

        storage
            .set_agent_task_status_record(&task.id, "running", None, None)
            .unwrap();
        storage
            .set_agent_task_status_record(&task.id, "verifying", None, None)
            .unwrap();
        let completed = storage
            .set_agent_task_status_record(&task.id, "completed", None, None)
            .unwrap();
        assert_eq!(completed.status, "completed");

        let unit_key = "chunk-chunk-terminal-coverage";
        let mutation_input = CoverageUnitInput {
            unit_key: unit_key.into(),
            unit_kind: "text".into(),
            source_locator: serde_json::json!({
                "source":"document_chunk",
                "chunkId":"chunk-terminal-coverage"
            }),
            required: true,
        };
        let upsert = storage.upsert_document_coverage_units_record(
            &task.id,
            "doc-terminal-coverage",
            &[mutation_input],
        );
        assert!(upsert.unwrap_err().contains("terminal task"));

        let evidence = storage.save_document_evidence_record(
            &task.id,
            "doc-terminal-coverage",
            unit_key,
            "document_chunk",
            Some("Changed after completion"),
            Some(&serde_json::json!({"chunkId":"chunk-terminal-coverage"})),
            None,
        );
        assert!(evidence.unwrap_err().contains("terminal task"));

        let status = storage.update_document_coverage_unit_record(
            &task.id,
            "doc-terminal-coverage",
            unit_key,
            "failed",
            Some("late_update"),
            Some("late update after completion"),
        );
        assert!(status.unwrap_err().contains("terminal task"));

        let late_inventory = storage.inventory_task_document_coverage_record(&task.id);
        assert!(late_inventory.unwrap_err().contains("terminal task"));
        let late_verification = storage.verify_task_document_coverage_record(&task.id);
        assert!(late_verification.unwrap_err().contains("terminal task"));

        let summary =
            Storage::read_document_coverage_summary(&storage.connection, &task.id).unwrap();
        assert_eq!(summary.verified, 1);
        assert_eq!(summary.failed, 0);
    }

    #[test]
    fn coverage_rejects_documents_not_attached_to_the_task_and_rolls_back_batches() {
        let (_directory, mut storage) = test_storage();
        let linked_hash = "a".repeat(64);
        let task = create_task_with_attached_document(
            &mut storage,
            "doc-linked-only",
            &linked_hash,
            "test",
            "1",
        );
        let foreign_hash = "b".repeat(64);
        storage.connection.execute(
            "INSERT INTO blobs (sha256,relative_path,original_size,stored_size,created_at,last_accessed_at)
             VALUES (?1,'bb/foreign.blob',32,32,1,1)",
            [&foreign_hash],
        ).unwrap();
        storage
            .connection
            .execute(
                "INSERT INTO extracted_documents
             (id,blob_sha256,extractor,extractor_version,status,created_at,updated_at)
             VALUES ('doc-not-attached',?1,'test','1','completed',4,4)",
                [&foreign_hash],
            )
            .unwrap();

        let foreign_unit = CoverageUnitInput {
            unit_key: "chunk-foreign".into(),
            unit_kind: "text".into(),
            source_locator: serde_json::json!({"source":"document_chunk","chunkId":"foreign"}),
            required: true,
        };
        let foreign_upsert = storage.upsert_document_coverage_units_record(
            &task.id,
            "doc-not-attached",
            &[foreign_unit],
        );
        assert!(foreign_upsert.unwrap_err().contains("not linked"));

        let foreign_evidence = storage.save_document_evidence_record(
            &task.id,
            "doc-not-attached",
            "chunk-foreign",
            "document_chunk",
            Some("foreign content"),
            Some(&serde_json::json!({"chunkId":"foreign"})),
            None,
        );
        assert!(foreign_evidence.unwrap_err().contains("not linked"));

        let foreign_status = storage.update_document_coverage_unit_record(
            &task.id,
            "doc-not-attached",
            "chunk-foreign",
            "failed",
            Some("test_failure"),
            Some("foreign document"),
        );
        assert!(foreign_status.unwrap_err().contains("not linked"));

        let partial_batch = storage.upsert_document_coverage_units_record(
            &task.id,
            "doc-linked-only",
            &[
                CoverageUnitInput {
                    unit_key: "chunk-first-valid".into(),
                    unit_kind: "text".into(),
                    source_locator: serde_json::json!({"source":"document_chunk","chunkId":"first"}),
                    required: true,
                },
                CoverageUnitInput {
                    unit_key: "x".repeat(257),
                    unit_kind: "text".into(),
                    source_locator: serde_json::json!({"source":"document_chunk","chunkId":"second"}),
                    required: true,
                },
            ],
        );
        assert!(partial_batch.is_err());
        let coverage_count: i64 = storage
            .connection
            .query_row(
                "SELECT COUNT(*) FROM document_coverage_units WHERE task_id=?1",
                [&task.id],
                |row| row.get(0),
            )
            .unwrap();
        let evidence_count: i64 = storage
            .connection
            .query_row(
                "SELECT COUNT(*) FROM document_evidence WHERE task_id=?1",
                [&task.id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(
            coverage_count, 0,
            "failed batch must roll back earlier inserts"
        );
        assert_eq!(evidence_count, 0, "foreign evidence must not be persisted");

        storage.connection.execute(
            "INSERT INTO document_coverage_units
             (id,task_id,document_id,unit_key,unit_kind,source_locator_json,required,status,created_at,updated_at)
             VALUES ('legacy-foreign-unit',?1,'doc-not-attached','chunk-legacy-foreign','text','{}',1,'verified',5,5)",
            [&task.id],
        ).unwrap();
        let verification = storage.verify_task_document_coverage_record(&task.id);
        assert!(verification.unwrap_err().contains("not linked"));
        storage
            .set_agent_task_status_record(&task.id, "running", None, None)
            .unwrap();
        storage
            .set_agent_task_status_record(&task.id, "verifying", None, None)
            .unwrap();
        let completion = storage.set_agent_task_status_record(&task.id, "completed", None, None);
        assert!(completion.unwrap_err().contains("not linked"));
    }

    #[test]
    fn evidence_cannot_be_saved_without_an_inventoried_source_unit() {
        let (_directory, mut storage) = test_storage();
        let blob_hash = "b".repeat(64);
        let task = create_task_with_attached_document(
            &mut storage,
            "doc-no-unit",
            &blob_hash,
            "test",
            "1",
        );
        let result = storage.save_document_evidence_record(
            &task.id,
            "doc-no-unit",
            "page:999",
            "page",
            Some("orphan text"),
            None,
            None,
        );
        assert!(result.is_err());
    }

    #[test]
    fn task_inventory_links_exact_message_version_and_preserves_unsupported_archive_evidence() {
        let (_directory, mut storage) = test_storage();
        let hash = "c".repeat(64);
        storage.connection.execute(
            "INSERT INTO blobs (sha256,relative_path,original_size,stored_size,created_at,last_accessed_at)
             VALUES (?1,'cc/task.blob',128,128,1,1)", [&hash]
        ).unwrap();
        storage
            .connection
            .execute(
                "INSERT INTO messages (id,chat_id,role,content,created_at)
             VALUES ('message-task-test','chat-task-test','user','analyze attached source',2)",
                [],
            )
            .unwrap();
        storage.connection.execute(
            "INSERT INTO attachments (id,created_at,updated_at) VALUES ('attachment-task-test',1,1)", []
        ).unwrap();
        storage
            .connection
            .execute(
                "INSERT INTO attachment_versions
             (id,attachment_id,version_number,blob_sha256,file_name,extension,mime_type,created_at)
             VALUES ('version-task-test','attachment-task-test',1,?1,'report.docx','docx',
                     'application/vnd.openxmlformats-officedocument.wordprocessingml.document',1)",
                [&hash],
            )
            .unwrap();
        storage
            .connection
            .execute(
                "INSERT INTO attachment_references
             (id,chat_id,attachment_version_id,message_id,purpose,position,created_at)
             VALUES ('reference-task-test','chat-task-test','version-task-test',
                     'message-task-test','message',0,2)",
                [],
            )
            .unwrap();
        storage
            .connection
            .execute(
                r#"INSERT INTO extracted_documents
             (id,blob_sha256,extractor,extractor_version,status,metadata_json,created_at,updated_at)
             VALUES ('document-task-test',?1,'sonne-unified','test-version','completed',
                     '{"parserWarnings":["OCR_FAILED: OCR timed out"],"assetExtractionWarnings":["asset skipped"],"archiveWarnings":["archive truncated"]}',3,3)"#,
                [&hash],
            )
            .unwrap();
        storage
            .connection
            .execute(
                "INSERT INTO extracted_documents
             (id,blob_sha256,extractor,extractor_version,status,created_at,updated_at)
             VALUES ('document-other-extractor',?1,'other-extractor','1','completed',4,4)",
                [&hash],
            )
            .unwrap();
        storage
            .connection
            .execute(
                "INSERT INTO document_sections
             (id,document_id,section_type,title,ordinal,created_at)
             VALUES ('section-task-test','document-task-test','page','Page 1',0,3)",
                [],
            )
            .unwrap();
        storage
            .connection
            .execute(
                "INSERT INTO document_chunks
             (id,document_id,ordinal,content,section_id,chunk_type,metadata_json)
             VALUES ('chunk-task-test','document-task-test',0,'Page evidence',
                     'section-task-test','text','{}')",
                [],
            )
            .unwrap();
        storage
            .connection
            .execute(
                "INSERT INTO document_assets
             (id,document_id,asset_type,mime_type,file_name,metadata_json,ordinal,created_at)
             VALUES ('asset-task-test','document-task-test','image','image/png','chart.png',
                     '{\"visionDescription\":\"A bar chart\"}',0,3)",
                [],
            )
            .unwrap();
        storage.connection.execute(
            "INSERT INTO archive_entries
             (id,document_id,entry_path,entry_name,entry_type,extraction_status,error_message,ordinal,created_at)
             VALUES ('archive-task-test','document-task-test','unsupported.bin','unsupported.bin',
                     'unsupported','unsupported','Unsupported format',0,3)", []
        ).unwrap();

        let task = storage
            .create_agent_task_record(
                "chat-task-test",
                Some("message-task-test"),
                "document-analysis",
                &serde_json::json!({
                    "prompt":"Analyze the attached report",
                    "extractor":"sonne-unified",
                    "extractorVersion":"test-version",
                    "sourceAttachmentIds":["reference-task-test"]
                }),
                None,
            )
            .unwrap();

        let coverage = storage
            .inventory_task_document_coverage_record(&task.id)
            .unwrap();
        assert_eq!(coverage["expected"], 4);
        assert_eq!(coverage["processed"], 3);
        assert_eq!(coverage["verified"], 0);
        assert_eq!(coverage["unsupported"], 1);
        assert_eq!(coverage["failed"], 0);
        let evidence_count: i64 = storage
            .connection
            .query_row(
                "SELECT COUNT(*) FROM document_evidence WHERE task_id = ?1",
                [&task.id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(evidence_count, 4);

        let repeated = storage
            .inventory_task_document_coverage_record(&task.id)
            .unwrap();
        assert_eq!(repeated["expected"], 4);
        assert_eq!(repeated["processed"], 3);
        assert_eq!(repeated["verified"], 0);
        let repeated_evidence_count: i64 = storage
            .connection
            .query_row(
                "SELECT COUNT(*) FROM document_evidence WHERE task_id = ?1",
                [&task.id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(repeated_evidence_count, 4);

        let verification = storage
            .verify_task_document_coverage_record(&task.id)
            .unwrap();
        assert_eq!(verification["verifiedNow"], 3);
        assert_eq!(verification["failedNow"], 0);
        assert_eq!(verification["summary"]["verified"], 3);
        assert_eq!(verification["summary"]["unsupported"], 1);

        let manifest = storage
            .get_task_execution_manifest_record(&task.id)
            .unwrap();
        assert_eq!(manifest["documents"].as_array().unwrap().len(), 1);
        assert_eq!(manifest["documents"][0]["documentId"], "document-task-test");
        assert_eq!(manifest["documents"][0]["imageAssetCount"], 1);
        assert_eq!(manifest["documents"][0]["describedImageAssetCount"], 1);
        assert_eq!(
            manifest["documents"][0]["visionDescribedImageAssetCount"],
            1
        );
        assert_eq!(manifest["documents"][0]["archiveEntryCount"], 1);
        assert_eq!(manifest["documents"][0]["archiveIncompleteCount"], 1);
        assert_eq!(
            manifest["documents"][0]["parserWarnings"][0],
            "OCR_FAILED: OCR timed out"
        );
        assert_eq!(
            manifest["documents"][0]["assetExtractionWarnings"][0],
            "asset skipped"
        );
        assert_eq!(
            manifest["documents"][0]["archiveWarnings"][0],
            "archive truncated"
        );
        assert_eq!(manifest["sources"].as_array().unwrap().len(), 1);

        let chunk_page = storage
            .get_task_document_chunks_record(&task.id, "document-task-test", 0, 10)
            .unwrap();
        assert_eq!(chunk_page["total"], 1);
        assert_eq!(chunk_page["chunks"][0]["chunkId"], "chunk-task-test");
        assert_eq!(chunk_page["chunks"][0]["content"], "Page evidence");
        assert!(
            storage
                .get_task_document_chunks_record(&task.id, "document-other-extractor", 0, 10)
                .is_err()
        );
    }

    #[test]
    fn host_dispatch_is_allowlisted_and_cannot_cross_assigned_task_scope() {
        let (_directory, mut storage) = test_storage();
        let first = storage
            .create_agent_task_record(
                "chat-task-test",
                None,
                "document-analysis",
                &serde_json::json!({}),
                None,
            )
            .unwrap();
        let second = storage
            .create_agent_task_record(
                "chat-task-test",
                None,
                "document-analysis",
                &serde_json::json!({}),
                None,
            )
            .unwrap();

        let own_task = dispatch_agent_host_request(
            &mut storage,
            &first.id,
            "get_agent_task",
            serde_json::json!({"taskId": first.id}),
        )
        .unwrap();
        assert_eq!(own_task["id"], first.id);

        let cross_task = dispatch_agent_host_request(
            &mut storage,
            &first.id,
            "get_agent_task",
            serde_json::json!({"taskId": second.id}),
        );
        assert!(cross_task.unwrap_err().contains("scope violation"));

        let unknown = dispatch_agent_host_request(
            &mut storage,
            &first.id,
            "filesystem.read",
            serde_json::json!({"taskId": first.id}),
        );
        assert!(unknown.unwrap_err().contains("not allowlisted"));
    }

    #[test]
    fn host_dispatch_persists_plans_only_for_the_assigned_task() {
        let (_directory, mut storage) = test_storage();
        let task = storage
            .create_agent_task_record(
                "chat-task-test",
                None,
                "document-analysis",
                &serde_json::json!({}),
                None,
            )
            .unwrap();

        let saved = dispatch_agent_host_request(
            &mut storage,
            &task.id,
            "save_agent_task_plan",
            serde_json::json!({
                "taskId": task.id,
                "plan": {"steps": [{"key": "extract", "worker": "document"}]}
            }),
        )
        .unwrap();
        assert_eq!(saved["saved"], true);

        let updated = dispatch_agent_host_request(
            &mut storage,
            &task.id,
            "get_agent_task",
            serde_json::json!({"taskId": task.id}),
        )
        .unwrap();
        assert_eq!(updated["status"], "planning");
        assert_eq!(updated["plan"]["steps"][0]["key"], "extract");
    }
}
