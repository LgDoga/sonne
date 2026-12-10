use super::*;
use crate::storage::file_engine::{self as ledger, Identity, Source, Unit};
use rusqlite::{OptionalExtension, params};
use serde::Deserialize;
use std::{
    collections::HashSet,
    fs::File,
    io::{Seek, SeekFrom},
    time::Instant,
};

pub(super) struct Job {
    token: String,
    source: Source,
    stage: String,
    generation: i64,
    checkpoint: i64,
    consumers: Mutex<HashSet<String>>,
    cancelled: AtomicBool,
    stop_parser: AtomicBool,
    parser: Mutex<ParserState>,
    reaped: std::sync::Condvar,
    _ownership: File,
}
#[derive(Clone, Copy, PartialEq, Eq)]
enum ParserState {
    Idle,
    Active,
    Stopped,
}

/// The supervisor waits for this guard before finalizing a failed attempt.
/// Worker-owned child and scratch guards drop inside worker() before this one.
struct ParserAttempt<'a>(&'a Job);
impl Drop for ParserAttempt<'_> {
    fn drop(&mut self) {
        *self.0.parser.lock().unwrap_or_else(|e| e.into_inner()) = ParserState::Stopped;
        self.0.reaped.notify_all();
    }
}

type Jobs = Mutex<HashMap<String, Arc<Job>>>;
pub(super) struct FileRuntime {
    jobs: Jobs,
    models: Mutex<HashSet<String>>,
    node: PathBuf,
    worker: PathBuf,
    languages: PathBuf,
}
impl FileRuntime {
    pub fn new(node: PathBuf, entry: &Path) -> Self {
        let root = entry
            .parent()
            .and_then(Path::parent)
            .unwrap_or(Path::new("."));
        let packaged = root.join("resources/tesseract/lang");
        let languages = if packaged.is_dir() {
            packaged
        } else {
            root.join("../public/resources/tesseract/lang")
        };
        Self {
            jobs: Mutex::default(),
            models: Mutex::default(),
            node,
            worker: root.join("workers/file-worker.mjs"),
            languages,
        }
    }
}
fn db(shared: &RuntimeShared) -> Result<Storage, String> {
    shared
        .storage
        .lock()
        .map_err(|_| "Storage lock poisoned")?
        .open_worker()
}
fn check(job: &Job, shared: &RuntimeShared) -> Result<(), String> {
    if shared.closed.load(Ordering::Acquire)
        || job.cancelled.load(Ordering::Acquire)
        || job.stop_parser.load(Ordering::Acquire)
    {
        return Err("File attempt cancelled".into());
    }
    Ok(())
}

#[tauri::command(async)]
pub fn files_schema(storage: tauri::State<'_, Mutex<Storage>>) -> Result<i64, String> {
    let storage = storage.lock().map_err(|_| "Storage lock poisoned")?;
    ledger::schema(&storage)
}

#[tauri::command(async)]
pub fn files_status(
    storage: tauri::State<'_, Mutex<Storage>>,
    identity: Identity,
    stage: String,
    measure_text: Option<bool>,
) -> Result<Value, String> {
    let storage = storage
        .lock()
        .map_err(|_| "Storage lock poisoned")?
        .open_worker()?;
    let source = identity.resolve(&storage)?;
    let mut result = ledger::inspect(storage.connection(), &source.document, &stage)?;
    if stage == "extraction" && result["status"] == "completed" {
        let scanned:bool=storage.connection().query_row("SELECT EXISTS(SELECT 1 FROM document_processing_units WHERE document_id=?1 AND stage='extraction' AND json_extract(locator_json,'$.needsOcr')=1)",[&source.document],|r|r.get(0)).map_err(|e|e.to_string())?;
        if measure_text == Some(true) {
            let characters:i64=storage.connection().query_row("SELECT COALESCE(sum(length(content)),0) FROM document_chunks WHERE document_id=?1",
                [&source.document],|r|r.get(0)).map_err(|e|e.to_string())?;
            result["textCharacters"] = json!(characters);
        }
        result["needsOcr"] = json!(scanned);
        let visual:bool=storage.connection().query_row("SELECT EXISTS(SELECT 1 FROM document_assets
            WHERE document_id=?1 AND asset_type='image' AND COALESCE(json_extract(metadata_json,'$.role'),'')!='rendered-page')
            OR EXISTS(SELECT 1 FROM document_processing_units WHERE document_id=?1 AND stage='extraction' AND json_extract(locator_json,'$.role')='raster-occurrence')",
            [&source.document],|r|r.get(0)).map_err(|e|e.to_string())?;
        result["hasVisuals"] = json!(visual);
    }
    result["documentId"] = json!(source.document);
    Ok(result)
}

#[tauri::command(async)]
pub fn files_preview(
    storage: tauri::State<'_, Mutex<Storage>>,
    identity: Identity,
    entry_id: Option<String>,
) -> Result<String, String> {
    let db = storage
        .lock()
        .map_err(|_| "Storage lock poisoned")?
        .open_worker()?;
    let source = identity.resolve(&db)?;
    let mut stmt=db.connection().prepare("SELECT content FROM document_chunks WHERE document_id=?1 AND (?2 IS NULL OR json_extract(metadata_json,'$.archiveEntryId')=?2 OR json_extract(metadata_json,'$.source.archiveEntryId')=?2) ORDER BY ordinal").map_err(|e|e.to_string())?;
    let rows = stmt
        .query_map(params![source.document, entry_id], |r| {
            r.get::<_, String>(0)
        })
        .map_err(|e| e.to_string())?;
    let mut text = String::new();
    for row in rows {
        let chunk = row.map_err(|e| e.to_string())?;
        if text.len() + chunk.len() > 192 * 1024 {
            text.push_str("\n[Показано частину документа]");
            break;
        }
        text.push_str(&chunk);
        text.push('\n');
    }
    Ok(text)
}

#[tauri::command(async)]
pub fn files_evidence(
    storage: tauri::State<'_, Mutex<Storage>>,
    identity: Identity,
    after: i64,
) -> Result<Vec<Value>, String> {
    let db = storage
        .lock()
        .map_err(|_| "Storage lock poisoned")?
        .open_worker()?;
    let source = identity.resolve(&db)?;
    let mut stmt=db.connection().prepare("SELECT c.ordinal,c.content,c.chunk_type,a.file_name FROM document_chunks c
        JOIN document_assets a ON a.document_id=c.document_id AND a.id=json_extract(c.metadata_json,'$.assetId')
        WHERE c.document_id=?1 AND c.ordinal>?2 AND c.chunk_type IN ('image_ocr','image_description') ORDER BY c.ordinal LIMIT 32").map_err(|e|e.to_string())?;
    stmt.query_map(params![source.document,after],|r|Ok(json!({"ordinal":r.get::<_,i64>(0)?,"content":r.get::<_,String>(1)?,"kind":r.get::<_,String>(2)?,"name":r.get::<_,Option<String>>(3)?})))
        .map_err(|e|e.to_string())?.collect::<Result<Vec<_>,_>>().map_err(|e|e.to_string())
}

#[tauri::command]
pub async fn files_start(
    app: AppHandle,
    identity: Identity,
    stage: String,
    priority: String,
    consumer: String,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        Uuid::parse_str(&consumer).map_err(|_| "Invalid file consumer")?;
        if !matches!(
            stage.as_str(),
            "extraction" | "ocr" | "vision" | "vectorIndex"
        ) || !matches!(priority.as_str(), "required" | "background")
        {
            return Err("Invalid file stage request".into());
        }
        let service = app.state::<RuntimeSupervisor>().current(&app)?;
        start(service, identity, stage, priority, consumer)
    })
    .await
    .map_err(|e| e.to_string())?
}

fn start(
    service: AgentRuntimeService,
    identity: Identity,
    stage: String,
    priority: String,
    consumer: String,
) -> Result<Value, String> {
    let mut storage = db(&service.shared)?;
    let source = identity.resolve(&storage)?;
    let mut jobs = service
        .shared
        .files
        .jobs
        .lock()
        .map_err(|_| "File registry lock poisoned")?;
    if let Some(job) = jobs
        .values()
        .find(|j| j.source.document == source.document && j.stage == stage)
    {
        if job.cancelled.load(Ordering::Acquire) {
            return Ok(json!({"waiting":true}));
        }
        job.consumers
            .lock()
            .map_err(|_| "Consumer lock poisoned")?
            .insert(consumer);
        return Ok(json!({"taskId":job.token}));
    }
    let state = ledger::inspect(storage.connection(), &source.document, &stage)?;
    if state["status"] == "completed" {
        return Ok(json!({"completed":true,"documentId":source.document}));
    }
    if stage != "extraction"
        && ledger::inspect(storage.connection(), &source.document, "extraction")?["status"]
            != "completed"
    {
        return Err("Extraction inventory must be complete before enrichment".into());
    }
    if jobs.len() >= 64 {
        return Err("File queue capacity reached".into());
    }
    // An advisory lock is released by the OS on process death. Keep it through
    // worker reaping and finalization. Never steal a claim based on wall time.
    let Some(ownership) = ledger::try_own(storage.root_dir(), &source.document, &stage)? else {
        return Ok(json!({"waiting":true}));
    };
    if ledger::inspect(storage.connection(), &source.document, &stage)?["status"] == "completed" {
        return Ok(json!({"completed":true,"documentId":source.document}));
    }
    let (generation, checkpoint) = ledger::claim(&mut storage, &source.document, &stage)?;
    let token = Uuid::new_v4().to_string();
    let job = Arc::new(Job {
        token: token.clone(),
        source,
        stage,
        generation,
        checkpoint,
        consumers: Mutex::new(HashSet::from([consumer])),
        cancelled: AtomicBool::new(false),
        stop_parser: AtomicBool::new(false),
        parser: Mutex::new(ParserState::Idle),
        reaped: std::sync::Condvar::new(),
        _ownership: ownership,
    });
    jobs.insert(token.clone(), job.clone());
    drop(jobs);
    thread::spawn(move || {
        let command = json!({"taskId":job.token,"stage":job.stage,"checkpoint":checkpoint,"priority":priority});
        let began = Instant::now();
        let result = service
            .request_notifying(
                "files.run",
                Some(command),
                Duration::from_secs(30 * 60),
                || {
                    if job.cancelled.load(Ordering::Acquire) {
                        let _ = service.control_cancel(&job.token);
                    }
                },
            )
            .and_then(|v| {
                v["expected"]
                    .as_i64()
                    .ok_or_else(|| "File worker did not declare a final inventory".to_string())
            });
        // Close admission even if a host request was already read from stdout.
        // Never hold the process registry mutex while waiting for a child.
        {
            let state = job.parser.lock().unwrap_or_else(|e| e.into_inner());
            if result.is_err() && *state == ParserState::Active {
                // Runtime loss must stop a parser even when no UI detached.
                job.stop_parser.store(true, Ordering::Release);
            }
            let mut state = job
                .reaped
                .wait_while(state, |s| *s == ParserState::Active)
                .unwrap_or_else(|e| e.into_inner());
            *state = ParserState::Stopped;
        }
        let mut registry = service
            .shared
            .files
            .jobs
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let status = if job.cancelled.load(Ordering::Acquire) {
            "cancelled"
        } else if service.shared.closed.load(Ordering::Acquire) {
            "interrupted"
        } else if result.is_err() {
            "failed"
        } else {
            "completed"
        };
        if result.is_err() {
            job.cancelled.store(true, Ordering::Release);
        }
        let error = result.as_ref().err().map(String::as_str);
        let finished = ledger::finish(
            &mut storage,
            &job.source.document,
            &job.stage,
            generation,
            result.as_ref().ok().copied(),
            status,
            error,
        );
        let recorded = finished
            .and_then(|()| ledger::inspect(storage.connection(), &job.source.document, &job.stage));
        eprintln!(
            "{}",
            json!({"event":"file_stage","taskId":job.token,"stage":job.stage,
            "status":recorded.as_ref().ok().and_then(|s|s["status"].as_str()).unwrap_or("storage_error"),
            "elapsedMs":began.elapsed().as_millis() as u64})
        );

        registry.remove(&job.token);
        drop(registry);
    });
    Ok(json!({"taskId":token}))
}

#[tauri::command(async)]
pub fn files_detach(app: AppHandle, task_id: String, consumer: String) -> Result<(), String> {
    let Some(service) = app.state::<RuntimeSupervisor>().existing()? else {
        return Ok(());
    };
    detach(&service, &task_id, &consumer)
}

fn detach(service: &AgentRuntimeService, task_id: &str, consumer: &str) -> Result<(), String> {
    let jobs = service
        .shared
        .files
        .jobs
        .lock()
        .map_err(|_| "File registry lock poisoned")?;
    let Some(job) = jobs.get(task_id).cloned() else {
        return Ok(());
    };
    let mut consumers = job.consumers.lock().map_err(|_| "Consumer lock poisoned")?;
    let stop = consumers.remove(consumer) && consumers.is_empty();
    if stop {
        job.cancelled.store(true, Ordering::Release);
    }
    drop(consumers);
    drop(jobs);
    if stop {
        let cancelled = service.control_cancel(task_id);
        ledger::fence_cancel(
            db(&service.shared)?.connection(),
            &job.source.document,
            &job.stage,
            job.generation,
        )?;
        cancelled?;
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
enum Frame {
    Batch { units: Vec<Unit> },
    End { expected: i64 },
    Error { reason: String },
}
struct ChildGuard(Child);
impl Drop for ChildGuard {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}
struct Scratch(PathBuf);
impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn adapter(ext: &str) -> Result<&'static str, String> {
    match ext {
        "pdf" => Ok("pdf"),
        "csv" | "tsv" => Ok("delimited"),
        "docx" | "docm" | "xlsx" | "xlsm" | "pptx" | "pptm" | "odg" | "odt" | "ods" | "odp"
        | "rtf" | "epub" => Ok("office"),
        "png" | "jpg" | "jpeg" | "webp" | "bmp" | "gif" | "tif" | "tiff" | "heic" | "heif"
        | "avif" => Ok("image"),
        "txt" | "md" | "markdown" | "json" | "jsonc" | "html" | "htm" | "css" | "scss" | "sass"
        | "less" | "js" | "jsx" | "mjs" | "cjs" | "ts" | "tsx" | "py" | "java" | "c" | "cpp"
        | "h" | "hpp" | "cs" | "go" | "rs" | "php" | "rb" | "swift" | "kt" | "sql" | "xml"
        | "yaml" | "yml" | "toml" | "ini" | "sh" | "bash" | "zsh" | "env" | "log" | "gitignore"
        | "dockerfile" | "vue" | "svelte" | "graphql" | "gql" | "svg" => Ok("text"),
        _ => Err("Unsupported file format".into()),
    }
}

fn settled_unit(storage: &Storage, job: &Job, ordinal: i64) -> Result<bool, String> {
    storage.connection().query_row("SELECT EXISTS(SELECT 1 FROM document_processing_units WHERE document_id=?1 AND stage=?2 AND config=?3 AND ordinal=?4 AND status!='failed')",params![job.source.document,job.stage,ledger::config(&job.stage)?,ordinal],|r|r.get(0)).map_err(|e|e.to_string())
}
fn asset_at(
    storage: &Storage,
    doc: &str,
    ordinal: i64,
) -> Result<Option<(String, String, i64)>, String> {
    storage.connection().query_row("SELECT a.id,b.relative_path,b.original_size FROM document_assets a JOIN blobs b ON b.sha256=a.blob_sha256 WHERE a.document_id=?1 AND a.asset_type='image' ORDER BY a.ordinal LIMIT 1 OFFSET ?2",params![doc,ordinal],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).optional().map_err(|e|e.to_string())
}

struct ArchiveMember {
    id: String,
    path: String,
    kind: String,
    status: String,
    relative: Option<String>,
}

fn archive_members(storage: &Storage, source: &Source) -> Result<Vec<ArchiveMember>, String> {
    let root:String=storage.connection().query_row("SELECT id FROM extracted_documents WHERE blob_sha256=?1 AND extractor='archive' AND extractor_version='1:root' AND status='completed'",[&source.hash],|r|r.get(0))
        .map_err(|_|"Archive inventory unavailable or incomplete")?;
    let mut stmt=storage.connection().prepare("WITH RECURSIVE tree(doc,prefix,depth) AS (
        SELECT ?1,'',0 UNION ALL SELECT e.nested_document_id,t.prefix||e.entry_path||'!/',depth+1
        FROM tree t JOIN archive_entries e ON e.document_id=t.doc WHERE e.nested_document_id IS NOT NULL AND depth<?2
    ) SELECT e.id,t.prefix||e.entry_path,e.entry_type,e.extraction_status,b.relative_path
      FROM tree t JOIN archive_entries e ON e.document_id=t.doc LEFT JOIN blobs b ON b.sha256=e.blob_sha256
      ORDER BY t.prefix,e.ordinal,e.id").map_err(|e|e.to_string())?;
    let rows = stmt
        .query_map(
            params![root, crate::storage::archive::MAX_NESTED_ARCHIVE_DEPTH],
            |r| {
                Ok(ArchiveMember {
                    id: r.get(0)?,
                    path: r.get(1)?,
                    kind: r.get(2)?,
                    status: r.get(3)?,
                    relative: r.get(4)?,
                })
            },
        )
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())
}

fn resume_marker(storage: &Storage, job: &Job, role: &str) -> Result<(i64, Value), String> {
    let result:Option<(i64,String)>=storage.connection().query_row("SELECT ordinal+1,locator_json FROM document_processing_units
      WHERE document_id=?1 AND stage='extraction' AND config=?2 AND ordinal<?3 AND json_extract(locator_json,'$.role')=?4
      ORDER BY ordinal DESC LIMIT 1",params![job.source.document,ledger::VERSION,job.checkpoint,role],|r|Ok((r.get(0)?,r.get(1)?))).optional().map_err(|e|e.to_string())?;
    match result {
        Some((n, loc)) => Ok((
            n,
            serde_json::from_str(&loc).map_err(|_| "Invalid recovery marker")?,
        )),
        None => Ok((0, Value::Null)),
    }
}

fn worker(shared: &RuntimeShared, job: &Job, storage: &mut Storage) -> Result<i64, String> {
    let scratch = storage
        .root_dir()
        .join("temp")
        .join(format!("file-attempt-{}", job.token));
    fs::create_dir(&scratch).map_err(|e| e.to_string())?;
    let scratch = Scratch(scratch);
    let mut child = ChildGuard(
        Command::new(&shared.files.node)
            .arg("--max-old-space-size=768")
            .arg(&shared.files.worker)
            .current_dir(&scratch.0)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| format!("Cannot start file worker: {e}"))?,
    );
    let mut input = child.0.stdin.take().ok_or("Missing worker input")?;
    let stdout = child.0.stdout.take().ok_or("Missing worker output")?;
    let (sender, receiver) = mpsc::sync_channel(1);
    thread::spawn(move || {
        let mut reader = BufReader::new(stdout);
        loop {
            let mut bytes = Vec::new();
            let result = match reader
                .by_ref()
                .take(4 * 1024 * 1024 + 1)
                .read_until(b'\n', &mut bytes)
            {
                Ok(0) => break,
                Ok(n) if n <= 4 * 1024 * 1024 && bytes.last() == Some(&b'\n') => {
                    serde_json::from_slice::<Frame>(&bytes)
                        .map_err(|_| "Malformed file worker frame".to_string())
                }
                _ => Err("Truncated or oversized file worker frame".into()),
            };
            if sender.send(result).is_err() {
                break;
            }
        }
    });
    let deadline = Instant::now() + Duration::from_secs(15 * 60);
    let mut next = job.checkpoint;
    let archive = job.stage == "extraction"
        && matches!(job.source.extension.as_str(), "zip" | "tar" | "gz" | "tgz");
    let mut members = if archive {
        archive_members(storage, &job.source)?
    } else {
        vec![]
    }
    .into_iter()
    .enumerate();
    let (mut base, last) =
        resume_marker(storage, job, if archive { "entry-end" } else { "page-end" })?;
    let resume_member = last["entryOrdinal"].as_u64().map_or(0, |v| v + 1);
    let mut members = members.by_ref().skip(resume_member as usize);

    loop {
        check(job, shared)?;
        let spec = if job.stage == "ocr" {
            if settled_unit(storage, job, next)? {
                next += 1;
                continue;
            }
            let Some((asset, path, _)) = asset_at(storage, &job.source.document, next)? else {
                break;
            };
            json!({"stage":"ocr","assetId":asset,"source":storage.resolve_blob_path(&path)?,"languageDir":shared.files.languages,"checkpoint":next})
        } else if archive {
            let Some((index, entry)) = members.next() else {
                break;
            };
            let ext = Path::new(&entry.path)
                .extension()
                .and_then(|s| s.to_str())
                .unwrap_or("")
                .to_ascii_lowercase();
            let kind = adapter(&ext).ok();
            let source = entry
                .relative
                .as_deref()
                .map(|p| storage.resolve_blob_path(p))
                .transpose()?;
            let usable = entry.status == "completed"
                && (entry.kind == "directory"
                    || entry.kind == "archive"
                    || (kind.is_some() && source.is_some()));

            json!({"stage":"extraction","kind":if usable && entry.kind=="file"{kind}else{None},"extension":ext,"source":source,
                "scratch":scratch.0,"name":entry.path,"mime":match ext.as_str(){"jpg"|"jpeg"=>"image/jpeg","png"=>"image/png","webp"=>"image/webp","gif"=>"image/gif",_=>"application/octet-stream"},
                "entry":{"entryOrdinal":index,"entryPath":entry.path,"entryType":entry.kind,"archiveEntryId":entry.id},"incomplete":!usable,
                "startOrdinal":base,"checkpoint":job.checkpoint})
        } else {
            json!({"firstPage":last["page"].as_u64().unwrap_or(0)+1,"startOrdinal":base,"stage":"extraction","kind":adapter(&job.source.extension)?,"extension":job.source.extension,"source":job.source.path,"name":job.source.name,"mime":job.source.mime,"scratch":scratch.0,"checkpoint":next})
        };
        writeln!(input, "{spec}").map_err(|e| e.to_string())?;
        loop {
            check(job, shared)?;
            if Instant::now() > deadline {
                return Err("File worker deadline exceeded".into());
            }
            match receiver.recv_timeout(Duration::from_millis(100)) {
                Ok(Ok(Frame::Batch { units })) => {
                    let through = units.last().ok_or("Empty file batch")?.ordinal;
                    ledger::commit_batch(
                        storage,
                        &job.source,
                        &job.stage,
                        job.generation,
                        &scratch.0,
                        units,
                    )?;
                    writeln!(input, "{}", json!({"kind":"ack","through":through}))
                        .map_err(|e| e.to_string())?;
                }
                Ok(Ok(Frame::Error { reason })) => return Err(reason.chars().take(256).collect()),
                Ok(Ok(Frame::End { expected })) => {
                    if job.stage == "ocr" && expected != next + 1 {
                        return Err("OCR inventory mismatch".into());
                    }
                    next = expected;
                    base = expected;
                    break;
                }
                Ok(Err(e)) => return Err(e),
                Err(mpsc::RecvTimeoutError::Timeout) => continue,
                Err(_) => return Err("File worker exited before final inventory".into()),
            }
        }
        if job.stage == "extraction" && !archive {
            break;
        }
    }
    writeln!(input, "{}", json!({"kind":"shutdown"})).map_err(|e| e.to_string())?;
    drop(input);
    loop {
        check(job, shared)?;
        if let Some(status) = child.0.try_wait().map_err(|e| e.to_string())? {
            if !status.success() {
                return Err("File worker exited unsuccessfully".into());
            }
            break;
        }
        if Instant::now() > deadline {
            return Err("File worker shutdown timed out".into());
        }
        thread::sleep(Duration::from_millis(20));
    }
    Ok(next)
}

pub(super) fn host(shared: &RuntimeShared, method: &str, p: &Value) -> Result<Value, String> {
    let task = p["taskId"].as_str().ok_or("Missing file attempt")?;
    let job = shared
        .files
        .jobs
        .lock()
        .map_err(|_| "File registry lock poisoned")?
        .get(task)
        .cloned()
        .ok_or("Stale file attempt")?;
    check(&job, shared)?;
    let mut storage = db(shared)?;
    let doc = &job.source.document;
    if method == "file_worker" {
        {
            let mut state = job.parser.lock().map_err(|_| "File worker lock poisoned")?;
            check(&job, shared)?;
            if !matches!(job.stage.as_str(), "extraction" | "ocr") || *state != ParserState::Idle {
                return Err("Invalid parser claim".into());
            }
            *state = ParserState::Active;
        }
        let _attempt = ParserAttempt(&job);
        return worker(shared, &job, &mut storage).map(|expected| json!({"expected":expected}));
    }
    let ordinal = p["ordinal"]
        .as_i64()
        .filter(|n| *n >= 0)
        .ok_or("Invalid unit ordinal")?;
    if job.stage == "vectorIndex" {
        let chunk: Option<(String, String)> = storage
            .connection()
            .query_row(
                "SELECT id,content FROM document_chunks WHERE document_id=?1 AND ordinal=?2",
                params![doc, ordinal],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        if method == "file_next" {
            return Ok(
                json!({"chunk":chunk.map(|(id,content)|json!({"id":id,"content":content}))}),
            );
        }
        if method != "file_result" {
            return Err("Invalid vector operation".into());
        }
        let (id, _) = chunk.ok_or("Missing source chunk")?;
        if p["id"] != id {
            return Err("Chunk scope mismatch".into());
        }
        let vector: Vec<f32> =
            serde_json::from_value(p["vector"].clone()).map_err(|_| "Invalid vector")?;
        ledger::commit_vector(&mut storage, doc, job.generation, ordinal, &id, &vector)?;
        return Ok(json!(true));
    }
    if job.stage != "vision" {
        return Err("Invalid file operation".into());
    }
    if method == "file_next" && settled_unit(&storage, &job, ordinal)? {
        return Ok(json!({"skip":true}));
    }
    let asset = asset_at(&storage, doc, ordinal)?;
    if method == "file_next" {
        return Ok(json!({"asset":asset.map(|(id,_,size)|json!({"id":id,"size":size}))}));
    }
    let (id, relative, size) = asset.ok_or("Missing image asset")?;
    if p["id"] != id {
        return Err("Image scope mismatch".into());
    }
    if method == "file_image_chunk" {
        let offset = p["offset"]
            .as_u64()
            .filter(|v| *v < size as u64)
            .ok_or("Invalid image offset")?;
        let mut file =
            File::open(storage.resolve_blob_path(&relative)?).map_err(|e| e.to_string())?;
        let mut bytes = vec![0; (size as u64 - offset).min(65536) as usize];
        file.seek(SeekFrom::Start(offset))
            .and_then(|_| file.read_exact(&mut bytes))
            .map_err(|e| e.to_string())?;
        return Ok(json!(bytes));
    }
    let unit: Unit = serde_json::from_value(
        json!({"ordinal":ordinal,"text":p["text"],"locator":{"assetId":id},"status":p["status"]}),
    )
    .map_err(|e| e.to_string())?;
    ledger::commit_batch(
        &mut storage,
        &job.source,
        &job.stage,
        job.generation,
        Path::new(""),
        vec![unit],
    )?;
    Ok(json!(true))
}

#[tauri::command]
pub async fn files_model(
    app: AppHandle,
    input: Value,
    started: tauri::ipc::Channel<()>,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let task = input["taskId"]
            .as_str()
            .ok_or("Missing model task")?
            .to_owned();
        Uuid::parse_str(&task).map_err(|_| "Invalid task ID")?;
        if input.to_string().len() > 1024 * 1024 {
            return Err("File model input too large".into());
        }
        let service = app.state::<RuntimeSupervisor>().current(&app)?;
        if ledger::schema(&db(&service.shared)?)? != 9 {
            return Err("File model requires v9".into());
        }
        {
            let mut models = service
                .shared
                .files
                .models
                .lock()
                .map_err(|_| "Model scope lock poisoned")?;
            if models.len() >= 32 || !models.insert(task.clone()) {
                return Err("File model capacity reached".into());
            }
        }
        let result =
            service.request_notifying("files.model", Some(input), Duration::from_secs(150), || {
                if started.send(()).is_err() {
                    let _ = service.control_cancel(&task);
                }
            });
        service
            .shared
            .files
            .models
            .lock()
            .map_err(|_| "Model scope lock poisoned")?
            .remove(&task);
        result
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command(async)]
pub fn files_cancel_model(app: AppHandle, task_id: String) -> Result<(), String> {
    if let Some(service) = app.state::<RuntimeSupervisor>().existing()? {
        if service
            .shared
            .files
            .models
            .lock()
            .map_err(|_| "Model scope lock poisoned")?
            .contains(&task_id)
        {
            service.control_cancel(&task_id)?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod file_engine_runtime_tests {
    use super::*;
    use crate::storage::file_engine::tests::{attachment, prepare_copy};

    struct Harness {
        dir: PathBuf,
        identity: Identity,
        service: AgentRuntimeService,
        doc: String,
    }
    impl Harness {
        fn new(worker: Option<&str>) -> Self {
            let dir =
                std::env::temp_dir().join(format!("sonne-files-supervisor-{}", Uuid::new_v4()));
            fs::create_dir(&dir).unwrap();
            let mut db = prepare_copy(&dir.join("v8"), &dir.join("copy"));
            let chat = db.create_chat("file runtime fixture").unwrap().id;
            let identity = attachment(&mut db, &chat);
            let doc = identity.resolve(&db).unwrap().document;
            let runtime = Path::new(env!("CARGO_MANIFEST_DIR")).join("../agent-runtime");
            let real = runtime
                .join("dist/index.js")
                .canonicalize()
                .expect("build agent-runtime before running native file tests");
            let entry = if let Some(script) = worker {
                fs::create_dir_all(dir.join("workers")).unwrap();
                fs::create_dir_all(dir.join("dist")).unwrap();
                fs::write(dir.join("workers/file-worker.mjs"), script).unwrap();
                let entry = dir.join("dist/index.mjs");
                fs::write(&entry,format!("import {{pathToFileURL}} from 'node:url'; await import(pathToFileURL({}).href);",json!(real))).unwrap();
                entry
            } else {
                real
            };
            let mut cmd = Command::new("node");
            cmd.arg("--import")
                .arg(runtime.join("test/fixtures/file-transport.mjs"));
            let service = AgentRuntimeService::spawn(
                cmd,
                &entry,
                &dir,
                OllamaScheduler::default(),
                Arc::new(Mutex::new(db)),
            )
            .unwrap();
            Self {
                dir,
                identity,
                service,
                doc,
            }
        }
        fn start(&self, consumer: &str) -> Value {
            start(
                self.service.clone(),
                self.identity.clone(),
                "extraction".into(),
                "required".into(),
                consumer.into(),
            )
            .unwrap()
        }
        fn wait(&self, stage: &str, status: &str) {
            let db = db(&self.service.shared).unwrap();
            let deadline = Instant::now() + Duration::from_secs(60);
            loop {
                let state = ledger::inspect(db.connection(), &self.doc, stage).unwrap();
                if state["status"] == status {
                    return;
                }
                assert!(
                    Instant::now() < deadline,
                    "{stage} did not reach {status}: {state}"
                );
                thread::sleep(Duration::from_millis(40));
            }
        }
    }
    impl Drop for Harness {
        fn drop(&mut self) {
            self.service.terminate("end of synthetic file fixture");
            let _ = fs::remove_dir_all(&self.dir);
        }
    }

    #[test]
    fn text_is_indexed_once_across_two_admissions() {
        let h = Harness::new(None);
        h.start(&Uuid::new_v4().to_string());
        h.start(&Uuid::new_v4().to_string());
        h.wait("extraction", "completed");
        assert!(!h.dir.join("agent-runtime/file-inferences.log").exists());
        start(
            h.service.clone(),
            h.identity.clone(),
            "vectorIndex".into(),
            "background".into(),
            Uuid::new_v4().to_string(),
        )
        .unwrap();
        h.wait("vectorIndex", "completed");
        let cached = start(
            h.service.clone(),
            h.identity.clone(),
            "vectorIndex".into(),
            "required".into(),
            Uuid::new_v4().to_string(),
        )
        .unwrap();
        assert_eq!(cached["completed"], true);
        let count = fs::read_to_string(h.dir.join("agent-runtime/file-inferences.log")).unwrap();
        assert_eq!(count.lines().count(), 1);
        let db = db(&h.service.shared).unwrap();
        let indexed: i64 = db.connection().query_row("SELECT count(*) FROM embeddings e JOIN document_chunks c ON c.id=e.chunk_id
            JOIN document_vectors_nomic v ON v.chunk_id=e.chunk_id WHERE c.document_id=?1 AND e.model_name='nomic-embed-text:latest' AND e.dimensions=768",
            [&h.doc], |row|row.get(0)).unwrap();
        assert_eq!(indexed, 1);
        assert_eq!(
            db.connection()
                .query_row(
                    "SELECT count(*) FROM chunk_search WHERE chunk_search MATCH 'fixture'",
                    [],
                    |r| r.get::<_, i64>(0)
                )
                .unwrap(),
            1
        );
    }

    #[test]
    fn stalled_parser_is_cancelled_only_after_last_consumer_detaches() {
        let h = Harness::new(Some("process.stdin.resume(); setInterval(()=>{},1000);"));
        let a = Uuid::new_v4().to_string();
        let b = Uuid::new_v4().to_string();
        let task = h.start(&a)["taskId"].as_str().unwrap().to_owned();
        assert_eq!(h.start(&b)["taskId"], task);
        detach(&h.service, &task, &a).unwrap();
        h.wait("extraction", "running");
        detach(&h.service, &task, &b).unwrap();
        h.wait("extraction", "cancelled");
        assert!(!h.dir.join("agent-runtime/file-inferences.log").exists());
    }

    #[test]
    fn worker_exit_without_inventory_leaves_failed_coverage() {
        let h = Harness::new(Some("process.exit(19)"));
        h.start(&Uuid::new_v4().to_string());
        h.wait("extraction", "failed");
        assert_eq!(
            ledger::inspect(
                db(&h.service.shared).unwrap().connection(),
                &h.doc,
                "extraction"
            )
            .unwrap()["expected"],
            Value::Null
        );
    }
}
