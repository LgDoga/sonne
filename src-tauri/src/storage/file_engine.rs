// The application never upgrades a live v8 database to v9. A copy can
// opt in by applying migrations/009_file_stages.sql in one transaction.
use super::Storage;
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    fs::File,
    path::{Path, PathBuf},
};
use uuid::Uuid;

fn digest_to_hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

pub const VERSION: &str = "file-v2-office8.9-pdf6.5-text1";
pub const EXTRACTOR: &str = "sonne-unified";
pub fn config(stage: &str) -> Result<&'static str, String> {
    match stage {
        "extraction" | "import" | "preview" | "textIndex" => Ok(VERSION),
        "ocr" => Ok("tesseract7-eng-ukr-v1"),
        "vision" => Ok("gemma-native-v1"),
        "vectorIndex" => Ok("nomic-768-v1"),
        _ => Err("Unknown file stage".into()),
    }
}
pub fn schema(db: &Storage) -> Result<i64, String> {
    db.connection
        .pragma_query_value(None, "user_version", |r| r.get(0))
        .map_err(|e| e.to_string())
}
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Identity {
    pub chat_id: String,
    pub archive_entry_id: Option<String>,
    pub reference_id: String,
    pub attachment_version_id: String,
    pub version_number: i64,
}
pub struct Source {
    pub document: String,
    pub hash: String,
    pub path: PathBuf,
    pub name: String,
    pub mime: String,
    pub extension: String,
}
impl Identity {
    pub fn resolve(&self, db: &Storage) -> Result<Source, String> {
        if schema(db)? != 9 {
            return Err("File stages require a prepared v9 database".into());
        }
        let mut blob = db.get_preview_blob_exact(
            &self.chat_id,
            &self.reference_id,
            &self.attachment_version_id,
            self.version_number,
        )?;
        let mut hash: String = db
            .connection
            .query_row(
                "SELECT blob_sha256 FROM attachment_versions WHERE id=?1",
                [&self.attachment_version_id],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;
        if let Some(entry) = &self.archive_entry_id {
            // Resolve the leaf against the current native archive index. An entry ID
            // from another root cannot grant access to its immutable blob.
            let member = db.connection.query_row("WITH RECURSIVE tree(id,prefix,depth) AS (
                SELECT id,'',0 FROM extracted_documents WHERE blob_sha256=?1 AND extractor='archive' AND extractor_version='1:root' AND status='completed'
                UNION ALL SELECT e.nested_document_id,t.prefix||e.entry_path||'!/',t.depth+1 FROM archive_entries e JOIN tree t ON e.document_id=t.id
                WHERE e.nested_document_id IS NOT NULL AND e.extraction_status='completed' AND t.depth<?3)
                SELECT b.sha256,b.relative_path,b.original_size,t.prefix||e.entry_path FROM archive_entries e
                JOIN blobs b ON b.sha256=e.blob_sha256 JOIN tree t ON t.id=e.document_id
                WHERE e.id=?2 AND e.entry_type='file' AND e.extraction_status='completed'",
                params![hash,entry,super::archive::MAX_NESTED_ARCHIVE_DEPTH], |r| Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?,r.get::<_,i64>(2)?,r.get::<_,String>(3)?)))
                .optional().map_err(|e|e.to_string())?.ok_or("Запис недоступний у цьому архіві.")?;
            let root_name = blob.file_name;
            (hash, blob.relative_path, blob.original_size, blob.file_name) = member;
            blob.file_name = format!("{root_name}!/{}", blob.file_name);
            blob.mime_type = match Path::new(&blob.file_name)
                .extension()
                .and_then(|x| x.to_str())
                .unwrap_or("")
                .to_ascii_lowercase()
                .as_str()
            {
                "jpg" | "jpeg" => "image/jpeg",
                "png" => "image/png",
                "webp" => "image/webp",
                "gif" => "image/gif",
                _ => "application/octet-stream",
            }
            .into();
        }
        let path = db.resolve_blob_path(&blob.relative_path)?;
        let suffix = Path::new(&blob.file_name)
            .extension()
            .and_then(|x| x.to_str())
            .unwrap_or_else(|| blob.file_name.trim_start_matches('.'))
            .to_ascii_lowercase();
        let extension: String = match suffix.as_str() {
            "jpeg" => "jpg".into(),
            "tiff" => "tif".into(),
            "markdown" => "md".into(),
            _ => suffix,
        };
        // The first v9 extractor stopped archive traversal at depth two. Reuse
        // shallow caches; isolate only the inventories that could be truncated.
        let deep_archive = matches!(extension.as_str(),"zip"|"gz"|"tgz"|"tar") &&
            db.connection.query_row("SELECT EXISTS(SELECT 1 FROM extracted_documents root
                JOIN archive_entries a ON a.document_id=root.id
                JOIN archive_entries b ON b.document_id=a.nested_document_id
                JOIN archive_entries c ON c.document_id=b.nested_document_id
                WHERE root.blob_sha256=?1 AND root.extractor='archive' AND root.extractor_version='1:root'
                AND c.nested_document_id IS NOT NULL)", [&hash], |row|row.get::<_,bool>(0)).map_err(|e|e.to_string())?;
        let extractor_version = if deep_archive {
            "file-v2-archive-native-depth-v2"
        } else {
            VERSION
        };
        let lookup = || {
            db.connection.query_row(
            "SELECT id,detected_format FROM extracted_documents WHERE blob_sha256=?1 AND extractor=?2 AND extractor_version=?3",
            params![hash,EXTRACTOR,extractor_version],|r| Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?))).optional().map_err(|e|e.to_string())
        };
        let (document, format) = match lookup()? {
            Some(record) => record,
            None => {
                db.connection.execute("INSERT OR IGNORE INTO extracted_documents(id,blob_sha256,extractor,extractor_version,created_at,updated_at,source_size,detected_format)
                    VALUES(?1,?2,?3,?4,unixepoch()*1000,unixepoch()*1000,?5,?6)",params![Uuid::new_v4().to_string(),hash,EXTRACTOR,extractor_version,blob.original_size,extension]).map_err(|e|e.to_string())?;
                lookup()?.ok_or("Attachment was removed while opening the file")?
            }
        };
        if format != extension {
            return Err("Conflicting format for identical file contents".into());
        }
        Ok(Source {
            document,
            hash,
            path,
            name: blob.file_name,
            mime: blob.mime_type,
            extension,
        })
    }
}

/// This lock is shared by admission and restart reconciliation. The lock file
/// remains in place so two processes cannot lock different inodes for one job.
pub(crate) fn try_own(root: &Path, document: &str, stage: &str) -> Result<Option<File>, String> {
    let id = Uuid::parse_str(document).map_err(|_| "Invalid file document ID")?;
    if !matches!(stage, "extraction" | "ocr" | "vision" | "vectorIndex") {
        return Err("Invalid file stage".into());
    }
    let file = std::fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(root.join("temp").join(format!("file-{id}-{stage}.lock")))
        .map_err(|e| e.to_string())?;
    match file.try_lock() {
        Ok(()) => Ok(Some(file)),
        Err(std::fs::TryLockError::WouldBlock) => Ok(None),
        Err(error) => Err(error.to_string()),
    }
}

pub(crate) fn recover_stages(db: &Connection, root: &Path) -> Result<(), String> {
    let rows = {
        let mut stmt=db.prepare("SELECT document_id,stage,config,generation FROM document_processing_stages WHERE status='running'").map_err(|e|e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, i64>(3)?,
                ))
            })
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?
    };
    for (doc, stage, config, generation) in rows {
        let Some(_owner) = try_own(root, &doc, &stage)? else {
            continue;
        };
        db.execute("UPDATE document_processing_stages SET status='interrupted',error='File worker owner exited',updated_at=unixepoch()*1000
            WHERE document_id=?1 AND stage=?2 AND config=?3 AND generation=?4 AND status='running'",params![doc,stage,config,generation]).map_err(|e|e.to_string())?;
    }
    Ok(())
}

pub(crate) fn fence_cancel(
    db: &Connection,
    doc: &str,
    stage: &str,
    generation: i64,
) -> Result<(), String> {
    db.execute("UPDATE document_processing_stages SET error='Cancellation requested',updated_at=unixepoch()*1000
        WHERE document_id=?1 AND stage=?2 AND config=?3 AND generation=?4 AND status='running'",params![doc,stage,config(stage)?,generation]).map_err(|e|e.to_string())?;
    Ok(())
}

pub fn inspect(db: &Connection, doc: &str, stage: &str) -> Result<Value, String> {
    let key = config(stage)?;
    let state=db.query_row("SELECT status,generation,expected,checkpoint,error,
        (SELECT count(*) FROM document_processing_units u WHERE u.document_id=s.document_id AND u.stage=s.stage AND u.config=s.config AND status='failed'),
        (SELECT count(*) FROM document_processing_units u WHERE u.document_id=s.document_id AND u.stage=s.stage AND u.config=s.config AND status='unsupported')
        FROM document_processing_stages s WHERE document_id=?1 AND stage=?2 AND config=?3",params![doc,stage,key], |r|{
        let processed:i64=r.get(3)?; let failed:i64=r.get(5)?;let unsupported:i64=r.get(6)?;
        Ok(json!({"status":r.get::<_,String>(0)?,"generation":r.get::<_,i64>(1)?,"expected":r.get::<_,Option<i64>>(2)?,"processed":processed,"completed":processed-failed-unsupported,"failed":failed,"unsupported":unsupported,"error":r.get::<_,Option<String>>(4)?}))
    }).optional().map_err(|e|e.to_string())?;
    Ok(state.unwrap_or_else(|| json!({"status":"pending","processed":0,"expected":null})))
}
pub fn claim(db: &mut Storage, doc: &str, stage: &str) -> Result<(i64, i64), String> {
    let key = config(stage)?;
    let tx = db
        .connection
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    for initial in ["import"] {
        tx.execute("INSERT OR IGNORE INTO document_processing_stages(document_id,stage,config,status,expected,checkpoint,updated_at) VALUES(?1,?2,?3,'completed',1,1,unixepoch()*1000)",params![doc,initial,VERSION]).map_err(|e|e.to_string())?;
    }
    let (generation,checkpoint):(i64,i64)=tx.query_row("INSERT INTO document_processing_stages(document_id,stage,config,status,generation,updated_at)
        VALUES(?1,?2,?3,'running',1,unixepoch()*1000) ON CONFLICT(document_id,stage,config) DO UPDATE SET
        status='running',generation=generation+1,error=NULL,updated_at=excluded.updated_at WHERE status!='completed' RETURNING generation,checkpoint",params![doc,stage,key],|r|Ok((r.get(0)?,r.get(1)?))).map_err(|e|e.to_string())?;
    let resume = if matches!(stage, "ocr" | "vision") {
        tx.query_row("SELECT COALESCE(min(ordinal),?4) FROM document_processing_units WHERE document_id=?1 AND stage=?2 AND config=?3 AND status='failed'",params![doc,stage,key,checkpoint],|r|r.get(0)).map_err(|e|e.to_string())?
    } else {
        checkpoint
    };
    tx.commit().map_err(|e| e.to_string())?;
    Ok((generation, resume))
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Asset {
    #[serde(default)]
    original: bool,
    slot: Option<String>,
    digest: Option<String>,
    size: Option<u64>,
    mime: String,
    name: String,
    #[serde(rename = "type")]
    kind: String,
}
#[derive(Deserialize, Serialize)]
pub struct Unit {
    pub(crate) ordinal: i64,
    text: Option<String>,
    locator: Value,
    status: Option<String>,
    asset: Option<Asset>,
}

fn asset_hash(
    db: &mut Storage,
    source: &Source,
    scratch: &Path,
    asset: &Asset,
) -> Result<String, String> {
    if !matches!(asset.kind.as_str(), "image" | "chart")
        || asset.name.len() > 1024
        || asset.mime.len() > 200
    {
        return Err("Invalid file asset metadata".into());
    }
    if asset.original {
        return Ok(source.hash.clone());
    }
    let slot = Uuid::parse_str(asset.slot.as_deref().unwrap_or(""))
        .map_err(|_| "Invalid temporary asset ID")?;
    let path = scratch.join(slot.to_string());
    let metadata = path.symlink_metadata().map_err(|e| e.to_string())?;
    if !metadata.is_file()
        || Some(metadata.len()) != asset.size
        || metadata.len() > 64 * 1024 * 1024
    {
        return Err("Invalid temporary asset size or type".into());
    }
    let mut file = File::open(&path).map_err(|e| e.to_string())?;
    let mut hasher = Sha256::new();
    let mut buffer = [0u8; 65536];
    loop {
        let n = std::io::Read::read(&mut file, &mut buffer).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        hasher.update(&buffer[..n]);
    }
    if asset.digest.as_deref() != Some(digest_to_hex(&hasher.finalize()).as_str()) {
        return Err("Temporary file digest mismatch".into());
    }
    std::io::Seek::rewind(&mut file).map_err(|e| e.to_string())?;
    let record = db.store_blob_with_limit(file, 64 * 1024 * 1024)?;
    std::fs::remove_file(path).map_err(|e| e.to_string())?;
    if Some(&record.sha256) != asset.digest.as_ref() {
        return Err("Temporary file digest mismatch".into());
    }
    Ok(record.sha256)
}

pub fn commit_batch(
    db: &mut Storage,
    source: &Source,
    stage: &str,
    generation: i64,
    scratch: &Path,
    units: Vec<Unit>,
) -> Result<(), String> {
    if units.is_empty() || units.len() > 128 {
        return Err("Invalid batch length".into());
    }
    let doc = &source.document;
    let key = config(stage)?;
    let cursor:i64=db.connection.query_row("SELECT checkpoint FROM document_processing_stages WHERE document_id=?1 AND stage=?2 AND config=?3 AND generation=?4 AND status='running' AND error IS NULL",params![doc,stage,key,generation],|r|r.get(0)).map_err(|_|"Stale file processing attempt")?;
    let mut records = Vec::with_capacity(units.len());
    for unit in units {
        if unit.ordinal < 0
            || !unit.locator.is_object()
            || unit.text.as_ref().is_some_and(|s| s.len() > 1024 * 1024)
        {
            return Err("Invalid extraction unit".into());
        }
        let hash = match &unit.asset {
            Some(a) if unit.ordinal < cursor => Some(if a.original {
                source.hash.clone()
            } else {
                a.digest.clone().ok_or("Missing replay digest")?
            }),
            Some(a) => Some(asset_hash(db, source, scratch, a)?),
            None => None,
        };
        let digest = digest_to_hex(&Sha256::digest(
            serde_json::to_vec(&json!([
                unit.text,
                unit.locator,
                unit.status,
                hash,
                unit.asset.as_ref().map(|a| (&a.name, &a.kind, &a.mime))
            ]))
            .map_err(|e| e.to_string())?,
        ));
        records.push((unit, hash, digest));
    }
    let tx = db
        .connection
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    let mut next:i64=tx.query_row("SELECT checkpoint FROM document_processing_stages WHERE document_id=?1 AND stage=?2 AND config=?3 AND status='running' AND error IS NULL AND generation=?4",params![doc,stage,key,generation],|r|r.get(0)).map_err(|_|"Stale file processing attempt")?;
    for (mut unit, hash, digest) in records {
        let repair=matches!(stage,"ocr"|"vision") && unit.ordinal<next && tx.query_row(
            "SELECT status='failed' FROM document_processing_units WHERE document_id=?1 AND stage=?2 AND config=?3 AND ordinal=?4",
            params![doc,stage,key,unit.ordinal],|r|r.get::<_,bool>(0)).map_err(|e|e.to_string())?;
        if unit.ordinal < next && !repair {
            let stored:String=tx.query_row("SELECT digest FROM document_processing_units WHERE document_id=?1 AND stage=?2 AND config=?3 AND ordinal=?4",params![doc,stage,key,unit.ordinal],|r|r.get(0)).map_err(|e|e.to_string())?;
            if stored != digest {
                return Err("Conflicting duplicate file batch".into());
            }
            continue;
        }
        if unit.ordinal != next && !repair {
            return Err("Gap in file checkpoint".into());
        }
        if matches!(stage, "ocr" | "vision") {
            let provenance:String=tx.query_row("SELECT s.metadata_json FROM document_assets a JOIN document_sections s ON s.id=a.section_id WHERE a.id=?1 AND a.document_id=?2",
                params![unit.locator["assetId"].as_str(),doc],|r|r.get(0)).map_err(|_|"Image outside document scope")?;
            unit.locator["source"] =
                serde_json::from_str(&provenance).map_err(|_| "Invalid source locator")?;
        }
        let locator = unit.locator.to_string();
        let status = unit.status.as_deref().unwrap_or("completed");
        tx.execute("INSERT INTO document_processing_units VALUES(?1,?2,?3,?4,?5,?6,?7) ON CONFLICT(document_id,stage,config,ordinal) DO UPDATE SET digest=excluded.digest,status=excluded.status,locator_json=excluded.locator_json",params![doc,stage,key,unit.ordinal,locator,status,digest]).map_err(|e|e.to_string())?;
        let id = format!("{doc}:{stage}:{}", unit.ordinal);
        let section_type = if unit.locator.get("page").is_some() {
            "page"
        } else if unit.locator.get("sheetName").is_some() {
            "sheet"
        } else if unit.locator.get("slideNumber").is_some() {
            "slide"
        } else {
            "paragraph"
        };
        tx.execute("INSERT INTO document_sections(id,document_id,section_type,title,ordinal,metadata_json,created_at) VALUES(?1,?2,?3,?4,?5,?6,unixepoch()*1000) ON CONFLICT(id) DO UPDATE SET metadata_json=excluded.metadata_json",params![id,doc,section_type,section_type,unit.ordinal,locator]).map_err(|e|e.to_string())?;
        if let Some(asset) = unit.asset {
            tx.execute("INSERT INTO document_assets(id,document_id,section_id,blob_sha256,asset_type,mime_type,file_name,metadata_json,ordinal,created_at) VALUES(?1,?2,?1,?3,?4,?5,?6,?7,?8,unixepoch()*1000)",params![id,doc,hash,asset.kind,asset.mime,asset.name,locator,next]).map_err(|e|e.to_string())?;
        }
        if let Some(text) = unit.text.filter(|s| !s.trim().is_empty()) {
            let chunk_type = match stage {
                "ocr" => "image_ocr",
                "vision" => "image_description",
                _ if unit.locator.get("cell").is_some() => "table",
                _ => "text",
            };
            let mut remaining = text.as_str();
            let mut part = 0;
            while !remaining.is_empty() {
                let split = remaining
                    .char_indices()
                    .nth(2400)
                    .map_or(remaining.len(), |(i, _)| i);
                let (piece, tail) = remaining.split_at(split);
                let chunk_id = if part == 0 {
                    id.clone()
                } else {
                    format!("{id}:{part}")
                };
                tx.execute("INSERT INTO document_chunks(id,document_id,ordinal,content,section_id,chunk_type,metadata_json)
                    SELECT ?1,?2,COALESCE(max(ordinal)+1,0),?3,?4,?5,?6 FROM document_chunks WHERE document_id=?2",
                    params![chunk_id,doc,piece,id,chunk_type,locator]).map_err(|e|e.to_string())?;
                remaining = tail;
                part += 1;
            }
            if matches!(stage, "ocr" | "vision") {
                tx.execute("UPDATE document_processing_stages SET status='pending',expected=NULL WHERE document_id=?1 AND stage='vectorIndex' AND status='completed'",[doc]).map_err(|e|e.to_string())?;
                tx.execute("DELETE FROM document_summaries WHERE document_id=?1", [doc])
                    .map_err(|e| e.to_string())?;
                tx.execute(
                    "DELETE FROM document_summary_parts WHERE document_id=?1",
                    [doc],
                )
                .map_err(|e| e.to_string())?;
                let field = if stage == "ocr" {
                    "$.ocrText"
                } else {
                    "$.visionDescription"
                };
                let updated=tx.execute("UPDATE document_assets SET metadata_json=json_set(COALESCE(metadata_json,'{}'),?3,?4) WHERE document_id=?1 AND id=?2",params![doc,unit.locator["assetId"].as_str(),field,text]).map_err(|e|e.to_string())?;
                if updated != 1 {
                    return Err("Enrichment asset no longer exists".into());
                }
            }
        }
        if !repair {
            next += 1;
        }
    }
    tx.execute("UPDATE document_processing_stages SET checkpoint=?4,updated_at=unixepoch()*1000 WHERE document_id=?1 AND stage=?2 AND config=?3",params![doc,stage,key,next]).map_err(|e|e.to_string())?;
    tx.commit().map_err(|e| e.to_string())
}

pub fn finish(
    db: &mut Storage,
    doc: &str,
    stage: &str,
    generation: i64,
    expected: Option<i64>,
    outcome: &str,
    reason: Option<&str>,
) -> Result<(), String> {
    let key = config(stage)?;
    let tx = db
        .connection
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    let state = inspect(&tx, doc, stage)?;
    if state["generation"] != generation || state["status"] != "running" {
        return Err("Stale finalize attempt".into());
    }
    let mut status = outcome;
    let mut error = reason;
    if status == "completed"
        && (expected.is_none()
            || state["processed"].as_i64() != expected
            || state["failed"] != 0
            || state["unsupported"] != 0)
    {
        status = "failed";
        error = Some("Partial coverage: inventory and completed units do not reconcile");
    }
    if stage == "vectorIndex" {
        let chunks: i64 = tx
            .query_row(
                "SELECT count(*) FROM document_chunks WHERE document_id=?1",
                [doc],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;
        if status == "completed" && expected != Some(chunks) {
            status = "interrupted";
            error = Some("Enrichment appended new source chunks");
        }
        tx.execute("INSERT INTO document_embedding_jobs(document_id,model_name,status,created_at,updated_at) VALUES(?1,'nomic-embed-text:latest',?2,unixepoch()*1000,unixepoch()*1000)
            ON CONFLICT(document_id,model_name) DO UPDATE SET status=excluded.status,updated_at=excluded.updated_at,error_message=?3",
            params![doc,if status=="completed"{"completed"}else{"failed"},error]).map_err(|e|e.to_string())?;
    }
    tx.execute("UPDATE document_processing_stages SET status=?4,error=?5,expected=?6,updated_at=unixepoch()*1000 WHERE document_id=?1 AND stage=?2 AND config=?3",params![doc,stage,key,status,error,expected]).map_err(|e|e.to_string())?;
    if stage == "extraction" {
        tx.execute("INSERT OR REPLACE INTO document_processing_stages(document_id,stage,config,status,generation,expected,checkpoint,error,updated_at) VALUES(?1,'preview',?2,?3,?4,?5,?6,?7,unixepoch()*1000)",params![doc,key,status,generation,expected,state["processed"].as_i64(),error]).map_err(|e|e.to_string())?;
        tx.execute("UPDATE extracted_documents SET status=?2,error_message=?3,processed_at=unixepoch()*1000,updated_at=unixepoch()*1000 WHERE id=?1",params![doc,if status=="completed"{"completed"}else{"failed"},error]).map_err(|e|e.to_string())?;
        tx.execute("INSERT OR REPLACE INTO document_processing_stages(document_id,stage,config,status,generation,expected,checkpoint,error,updated_at) VALUES(?1,'textIndex',?2,?3,?4,?5,?6,?7,unixepoch()*1000)",params![doc,key,status,generation,expected,state["processed"].as_i64(),error]).map_err(|e|e.to_string())?;
    }
    tx.commit().map_err(|e| e.to_string())
}

pub fn commit_vector(
    db: &mut Storage,
    doc: &str,
    generation: i64,
    ordinal: i64,
    chunk: &str,
    vector: &[f32],
) -> Result<(), String> {
    if vector.len() != 768 || !vector.iter().all(|v| v.is_finite()) {
        return Err("Invalid embedding dimensions or values".into());
    }
    let bytes: Vec<u8> = vector.iter().flat_map(|v| v.to_le_bytes()).collect();
    let digest = digest_to_hex(&Sha256::digest(&bytes));
    let key = config("vectorIndex")?;
    let tx = db
        .connection
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    let n=tx.execute("UPDATE document_processing_stages SET checkpoint=checkpoint+1,updated_at=unixepoch()*1000 WHERE document_id=?1 AND stage='vectorIndex' AND config=?2 AND status='running' AND error IS NULL AND generation=?3 AND checkpoint=?4",params![doc,key,generation,ordinal]).map_err(|e|e.to_string())?;
    if n != 1 {
        return Err("Stale embedding attempt or sequence".into());
    }
    tx.execute(
        "INSERT INTO document_processing_units VALUES(?1,'vectorIndex',?2,?3,?4,'completed',?5)",
        params![
            doc,
            key,
            ordinal,
            json!({"chunkId":chunk}).to_string(),
            digest
        ],
    )
    .map_err(|e| e.to_string())?;
    tx.execute("INSERT OR REPLACE INTO embeddings(chunk_id,model_name,dimensions,vector,created_at) VALUES(?1,'nomic-embed-text:latest',768,?2,unixepoch()*1000)",params![chunk,bytes]).map_err(|e|e.to_string())?;
    tx.execute(
        "DELETE FROM document_vectors_nomic WHERE chunk_id=?1",
        [chunk],
    )
    .map_err(|e| e.to_string())?;
    tx.execute(
        "INSERT INTO document_vectors_nomic(chunk_id,embedding) VALUES(?1,?2)",
        params![chunk, bytes],
    )
    .map_err(|e| e.to_string())?;
    tx.commit().map_err(|e| e.to_string())
}

#[cfg(test)]
pub(crate) mod tests;
