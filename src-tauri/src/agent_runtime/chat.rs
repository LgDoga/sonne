use super::*;
use serde::Deserialize;
use std::{
    fs::File,
    io::{Seek, SeekFrom},
    time::Instant,
};
use tauri::ipc::Channel;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageRef {
    reference_id: String,
    attachment_version_id: String,
    version_number: i64,
}

pub(super) struct ChatScope {
    trace: String,
    channel: Channel<Value>,
    images: Vec<(File, u64)>,
    sequence: u64,
    content: String,
    saved_bytes: usize,
    saved_at: Instant,
    cancelled: bool,
}

fn with_storage<T>(
    app: &AppHandle,
    f: impl FnOnce(&mut Storage) -> Result<T, String>,
) -> Result<T, String> {
    let state = app.state::<Mutex<Storage>>();
    let mut db = state.lock().map_err(|_| "Storage lock poisoned")?;
    f(&mut db)
}

pub(super) fn host(shared: &RuntimeShared, method: &str, params: &Value) -> Result<Value, String> {
    let task = params["taskId"].as_str().ok_or("Missing chat task ID")?;
    let mut chats = shared
        .chats
        .lock()
        .map_err(|_| "Chat scope lock poisoned")?;
    let scope = chats.get_mut(task).ok_or("Stale chat attempt")?;
    if params["traceId"] != scope.trace || params["requestId"] != scope.trace || scope.cancelled {
        return Err("Chat attempt cancelled or stale".into());
    }
    if method == "chat_read_image" {
        let index = params["image"].as_u64().ok_or("Missing image index")? as usize;
        let (file, size) = scope
            .images
            .get_mut(index)
            .ok_or("Image outside chat scope")?;
        let offset = params["offset"]
            .as_u64()
            .filter(|n| n < size)
            .ok_or("Invalid image offset")?;
        let mut bytes = vec![0; (*size - offset).min(64 * 1024) as usize];
        file.seek(SeekFrom::Start(offset))
            .and_then(|_| file.read_exact(&mut bytes))
            .map_err(|e| e.to_string())?;
        return Ok(json!(bytes));
    }
    let sequence = params["sequence"].as_u64().ok_or("Missing sequence")?;
    let content = params["content"]
        .as_str()
        .filter(|s| s.len() <= 1024 * 1024)
        .ok_or("Invalid chat content")?;
    if sequence != scope.sequence + 1 {
        return Err("Chat stream sequence gap".into());
    }
    scope.sequence = sequence;
    scope.content = content.to_owned();
    if content.len().saturating_sub(scope.saved_bytes) >= 2048
        || scope.saved_at.elapsed() >= Duration::from_secs(3)
    {
        shared
            .storage
            .lock()
            .map_err(|_| "Storage lock poisoned")?
            .save_chat_output(task, Some(&scope.trace), "running", content, None)?;
        scope.saved_at = Instant::now();
        scope.saved_bytes = content.len();
    }
    scope
        .channel
        .send(json!({"taskId":task,"traceId":scope.trace,"sequence":sequence,"content":content}))
        .map_err(|e| e.to_string())?;
    Ok(Value::Bool(true))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatInput {
    task_id: String,
    system_prompt: String,
    thinking: bool,
    images: Vec<ImageRef>,
}

fn prepare(db: &Storage, input: &ChatInput) -> Result<(Value, Vec<(File, u64)>), String> {
    let (chat, model, prompt, history) = db.chat_input(&input.task_id)?;
    if input.images.len() > 512 || input.system_prompt.len() > 256 * 1024 {
        return Err("Chat input too large".into());
    }
    let mut files = vec![];
    let mut sizes = vec![];
    let mut total = 0;
    for image in &input.images {
        let blob = db.get_preview_blob_exact(
            &chat,
            &image.reference_id,
            &image.attachment_version_id,
            image.version_number,
        )?;
        let ext = Path::new(&blob.file_name)
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        if !matches!(
            blob.mime_type.as_str(),
            "image/jpeg" | "image/png" | "image/webp"
        ) && !matches!(ext.as_str(), "png" | "jpeg" | "jpg" | "webp")
        {
            return Err("Unsupported Vision image".into());
        }
        let file =
            File::open(db.resolve_blob_path(&blob.relative_path)?).map_err(|e| e.to_string())?;
        let size = file.metadata().map_err(|e| e.to_string())?.len();
        if size == 0 || size != blob.original_size as u64 || size > 20 * 1024 * 1024 - total {
            return Err("Invalid Vision image size".into());
        }
        total += size;
        files.push((file, size));
        sizes.push(size);
    }
    Ok((
        json!({"taskId":input.task_id,"systemPrompt":input.system_prompt,"prompt":prompt,"history":history,"model":model,"thinking":input.thinking,"imageSizes":sizes}),
        files,
    ))
}

#[tauri::command]
pub async fn chat_prepare(app: AppHandle, mut input: Value) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let obj=input.as_object_mut().ok_or("Invalid chat preferences")?;
        obj.insert("instructions".into(),json!({"gemma":crate::get_runtime_instructions("gemma")?,"pro-ai":crate::get_runtime_instructions("pro-ai")?}));
        app.state::<RuntimeSupervisor>().current(&app)?.request("chat.prepare",Some(input),Duration::from_secs(10))
    }).await.map_err(|e|e.to_string())?
}

#[tauri::command]
pub async fn chat_generate(
    app: AppHandle,
    input: ChatInput,
    on_event: Channel<Value>,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let service = app.state::<RuntimeSupervisor>().current(&app)?;
        generate(&service, input, on_event)
    })
    .await
    .map_err(|e| e.to_string())?
}

fn generate(
    service: &AgentRuntimeService,
    input: ChatInput,
    on_event: Channel<Value>,
) -> Result<Value, String> {
    let trace = Uuid::new_v4().to_string();
    let task = &input.task_id;
    let mut chats = service
        .shared
        .chats
        .lock()
        .map_err(|_| "Chat scope lock poisoned")?;
    let (mut params, images) = {
        let mut db = service
            .shared
            .storage
            .lock()
            .map_err(|_| "Storage lock poisoned")?;
        let data = prepare(&db, &input)?;
        db.claim_chat(task, &trace)?;
        data
    };
    params["traceId"] = json!(trace);
    chats.insert(
        task.clone(),
        ChatScope {
            trace: trace.clone(),
            channel: on_event,
            images,
            sequence: 0,
            content: String::new(),
            saved_bytes: 0,
            saved_at: Instant::now(),
            cancelled: false,
        },
    );
    drop(chats);
    let reply = service.request("chat.send", Some(params), Duration::from_secs(30 * 60));
    let scope = service
        .shared
        .chats
        .lock()
        .map_err(|_| "Chat scope lock poisoned")?
        .remove(task)
        .ok_or("Chat scope lost")?;
    let valid = reply.and_then(|result| {
        if result["taskId"] != *task
            || result["traceId"] != trace
            || result["requestId"] != trace
            || !matches!(result["status"].as_str(), Some("completed" | "cancelled"))
            || result["content"]
                .as_str()
                .is_none_or(|s| s.len() > 1024 * 1024)
        {
            return Err("Invalid terminal chat response".into());
        }
        Ok(result)
    });
    let mut result = match valid {
        Ok(result) => result,
        Err(error) if scope.cancelled => {
            json!({"status":"cancelled","content":scope.content,"reason":error})
        }
        Err(error) => {
            json!({"status":"failed","content":format!("{}{}Не вдалося обробити запит: {}",scope.content, if scope.content.is_empty(){""}else{"\n\n"},error),"reason":error})
        }
    };
    if scope.cancelled {
        result["status"] = json!("cancelled");
    }
    service
        .shared
        .storage
        .lock()
        .map_err(|_| "Storage lock poisoned")?
        .save_chat_output(
            task,
            Some(&trace),
            result["status"].as_str().unwrap(),
            result["content"].as_str().unwrap(),
            result["reason"].as_str(),
        )?;
    result["traceId"] = json!(trace);
    Ok(result)
}

#[tauri::command]
pub async fn chat_cancel(app: AppHandle, task_id: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let supervisor = app.state::<RuntimeSupervisor>();
        if let Some(service) = supervisor.existing()? {
            cancel(&service, &task_id)?;
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

fn cancel(service: &AgentRuntimeService, task_id: &str) -> Result<(), String> {
    let mut chats = service
        .shared
        .chats
        .lock()
        .map_err(|_| "Chat scope lock poisoned")?;
    if let Some(scope) = chats.get_mut(task_id) {
        scope.cancelled = true;
        let trace = scope.trace.clone();
        drop(chats);
        service.control_cancel(task_id).or_else(|error| {
            service.terminate(&error);
            Err(error)
        })?;
        thread::sleep(Duration::from_secs(3));
        if service
            .shared
            .chats
            .lock()
            .map_err(|_| "Chat scope lock poisoned")?
            .get(task_id)
            .is_some_and(|s| s.trace == trace)
        {
            service.terminate("Chat cancellation acknowledgement timed out");
        }
    } else {
        service.shared.storage.lock().map_err(|_|"Storage lock poisoned")?.connection().execute("UPDATE agent_tasks SET cancel_requested=1 WHERE id=?1 AND runtime_name='chat-v2' AND status IN ('running','queued')",[&task_id]).map_err(|e|e.to_string())?;
    }
    Ok(())
}

#[tauri::command(async)]
pub fn chat_finish_preparation(
    app: AppHandle,
    task_id: String,
    cancelled: bool,
    content: String,
) -> Result<(), String> {
    with_storage(&app, |db| {
        db.save_chat_output(
            &task_id,
            None,
            if cancelled { "cancelled" } else { "failed" },
            &content,
            None,
        )
    })
}

#[cfg(test)]
mod backend_v2 {
    use super::*;
    use std::sync::mpsc::Receiver;
    use tauri::ipc::InvokeResponseBody;

    struct Fixture {
        directory: PathBuf,
        storage: Arc<Mutex<Storage>>,
        scheduler: OllamaScheduler,
    }

    impl Fixture {
        fn new() -> Self {
            let directory = env::temp_dir().join(format!("sonne-v2-test-{}", Uuid::new_v4()));
            let storage = Arc::new(Mutex::new(Storage::initialize(&directory).unwrap()));
            Self {
                directory,
                storage,
                scheduler: OllamaScheduler::default(),
            }
        }
        fn start(&self, mock: bool) -> AgentRuntimeService {
            let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../agent-runtime");
            let mut cmd = Command::new("node");
            if mock {
                cmd.arg("--import")
                    .arg(root.join("test/fixtures/chat-transport.mjs"));
            }
            let svc = AgentRuntimeService::spawn(
                cmd,
                &root.join("dist/index.js"),
                &self.directory,
                self.scheduler.clone(),
                self.storage.clone(),
            )
            .unwrap();
            assert_eq!(
                svc.request("system.hello", None, Duration::from_secs(30))
                    .unwrap()["version"],
                2
            );
            svc
        }
        fn turn(&self, prompt: &str) -> ChatInput {
            let mut db = self.storage.lock().unwrap();
            let chat = db.create_chat("fixture").unwrap();
            let turn = db
                .start_turn(
                    &chat.id,
                    None,
                    prompt,
                    prompt,
                    "",
                    Some("sonne-gemma:latest"),
                    Some("chat"),
                )
                .unwrap();
            ChatInput {
                task_id: turn.assistant_message.id,
                system_prompt: "Answer concisely.".into(),
                thinking: false,
                images: vec![],
            }
        }
        fn launches(&self) -> usize {
            fs::read_to_string(self.directory.join("agent-runtime/inferences.ndjson"))
                .unwrap()
                .lines()
                .count()
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.directory);
        }
    }

    fn channel() -> (Channel<Value>, Receiver<Value>) {
        let (tx, rx) = mpsc::channel();
        (
            Channel::new(move |data| {
                if let InvokeResponseBody::Json(body) = data {
                    let _ = tx.send(serde_json::from_str(&body).unwrap());
                }
                Ok(())
            }),
            rx,
        )
    }

    #[test]
    fn streamed_turn_is_durable_and_cannot_run_twice() {
        let fixture = Fixture::new();
        let svc = fixture.start(true);
        let input = fixture.turn("hello");
        let id = input.task_id.clone();
        let (ch, rx) = channel();
        let reply = generate(&svc, input, ch).unwrap();
        assert_eq!(reply["status"], "completed", "{reply}");
        assert_eq!(reply["content"], "Частина відповіді");
        assert!(
            rx.try_iter()
                .any(|e| e["content"] == "Частина" && e["sequence"] == 2)
        );
        let db = fixture.storage.lock().unwrap();
        let chat = db.list_chats().unwrap().remove(0);
        assert_eq!(
            db.list_messages(&chat.id).unwrap()[1].content,
            reply["content"]
        );
        drop(db);
        let duplicate = ChatInput {
            task_id: id,
            system_prompt: "fixture".into(),
            thinking: false,
            images: vec![],
        };
        assert!(generate(&svc, duplicate, channel().0).is_err());
        assert_eq!(fixture.launches(), 1);
    }

    #[test]
    fn cancellation_removes_active_and_queued_requests() {
        let fixture = Fixture::new();
        let svc = fixture.start(true);
        let first = fixture.turn("hang");
        let second = fixture.turn("queued");
        let (a, b) = (first.task_id.clone(), second.task_id.clone());
        let (ch1, rx1) = channel();
        let (ch2, rx2) = channel();
        thread::scope(|scope| {
            let active = scope.spawn(|| generate(&svc, first, ch1).unwrap());
            while rx1.recv_timeout(Duration::from_secs(10)).unwrap()["sequence"] != 2 {}
            let queued = scope.spawn(|| generate(&svc, second, ch2).unwrap());
            rx2.recv_timeout(Duration::from_secs(10)).unwrap();
            assert_eq!(
                svc.request("system.hello", None, Duration::from_secs(2))
                    .unwrap()["version"],
                2
            );
            cancel(&svc, &b).unwrap();
            let second = queued.join().unwrap();
            assert_eq!(second["status"], "cancelled", "{second}");
            cancel(&svc, &a).unwrap();
            assert_eq!(active.join().unwrap()["status"], "cancelled");
        });
        assert_eq!(fixture.launches(), 1);
        assert_eq!(
            generate(&svc, fixture.turn("next"), channel().0).unwrap()["status"],
            "completed"
        );
    }

    #[test]
    fn child_crash_reaps_work_and_next_process_does_not_replay() {
        let fixture = Fixture::new();
        let svc = fixture.start(true);
        let input = fixture.turn("hang");
        let (ch, rx) = channel();
        thread::scope(|scope| {
            let pending = scope.spawn(|| generate(&svc, input, ch).unwrap());
            while rx.recv_timeout(Duration::from_secs(10)).unwrap()["sequence"] != 2 {}
            svc.process.child.lock().unwrap().kill().unwrap();
            let reply = pending.join().unwrap();
            assert_eq!(reply["status"], "failed", "{reply}");
            assert!(reply["content"].as_str().unwrap().contains("Частина"));
        });
        let next = fixture.start(true);
        assert_eq!(fixture.launches(), 1);
        assert_eq!(
            generate(&next, fixture.turn("next"), channel().0).unwrap()["status"],
            "completed"
        );
        assert_eq!(fixture.launches(), 2);
    }

    #[test]
    fn invalid_command_is_correlated_and_hung_child_is_reaped() {
        let fixture = Fixture::new();
        let service = fixture.start(true);
        let error = service
            .request("unknown.method", None, Duration::from_secs(2))
            .unwrap_err();
        assert!(error.contains("IPC_INVALID_COMMAND"), "{error}");

        // This child accepts bytes on stdin but never replies to a request.
        let mut stalled = Command::new("node");
        stalled.arg("-e").arg("process.stdin.resume()");
        let service = AgentRuntimeService::spawn(
            stalled,
            Path::new("fixture"),
            &fixture.directory,
            fixture.scheduler.clone(),
            fixture.storage.clone(),
        )
        .unwrap();
        let error = service
            .request("system.hello", None, Duration::from_millis(250))
            .unwrap_err();
        assert!(error.contains("timed out"), "{error}");
        assert!(
            service
                .process
                .child
                .lock()
                .unwrap()
                .try_wait()
                .unwrap()
                .is_some()
        );
        assert!(service.shared.pending.lock().unwrap().is_empty());
    }

    #[test]
    fn storage_recovery_preserves_partial_and_fences_stale_attempt() {
        let fixture = Fixture::new();
        let input = fixture.turn("interrupted");
        let mut db = fixture.storage.lock().unwrap();
        let id = &input.task_id;
        db.claim_chat(id, "attempt").unwrap();
        db.save_chat_output(id, Some("attempt"), "running", "partial", None)
            .unwrap();
        assert!(
            db.save_chat_output(id, Some("stale"), "completed", "stale", None)
                .is_err()
        );
        let another = Storage::initialize(&fixture.directory).unwrap();
        assert_eq!(
            another
                .list_messages(&another.list_chats().unwrap()[0].id)
                .unwrap()[1]
                .content,
            "partial"
        );
        drop(another);
        // Move the persisted test rows to a wholly separate database after checkpointing.
        let copy = fixture.directory.join("copy");
        fs::create_dir_all(copy.join("storage")).unwrap();
        db.connection()
            .execute(
                "VACUUM INTO ?1",
                [copy.join("storage/sonne.db").to_str().unwrap()],
            )
            .unwrap();
        let mut reopened = Storage::initialize(&copy).unwrap();
        assert!(reopened.claim_chat(id, "retry").is_err());
        let chat = reopened.list_chats().unwrap().remove(0);
        assert_eq!(
            reopened.list_messages(&chat.id).unwrap()[1].content,
            "partial\n[Генерацію перервано]"
        );
    }

    #[test]
    #[ignore = "uses installed local Ollama and Gemma"]
    fn real_ollama_chat() {
        let fixture = Fixture::new();
        let svc = fixture.start(false);
        let (ch, rx) = channel();
        let reply = generate(&svc, fixture.turn("Reply with just the word Bonjour."), ch).unwrap();
        assert_eq!(reply["status"], "completed", "{reply}");
        assert!(reply["content"].as_str().is_some_and(|s| !s.is_empty()));
        assert!(
            rx.try_iter()
                .any(|event| event["sequence"].as_u64().unwrap() > 1)
        );
        println!("real Ollama metrics: {}", reply["metrics"]);
    }
}
