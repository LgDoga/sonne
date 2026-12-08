use std::{
    collections::HashMap,
    env, fs,
    io::{BufRead, BufReader, Read, Write},
    path::{Path, PathBuf},
    process::{Child, ChildStdin, Command, Stdio},
    sync::{
        Arc, Mutex,
        atomic::{AtomicU64, Ordering},
        mpsc::{self, SyncSender},
    },
    thread,
    time::Duration,
};

use serde_json::{Value, json};
use tauri::{AppHandle, Manager, State};
use uuid::Uuid;

use crate::{
    ollama_scheduler::OllamaScheduler,
    storage::{Storage, tasks::dispatch_agent_host_request},
};

const MAX_IPC_FRAME_BYTES: usize = 8 * 1024 * 1024;
const DEFAULT_AGENT_MODEL: &str = "sonne-pro-ai:latest";

struct RuntimeShared {
    stdin: Mutex<ChildStdin>,
    pending: Mutex<HashMap<String, SyncSender<Result<Value, String>>>>,
    active_task_id: Mutex<Option<String>>,
    next_id: AtomicU64,
    scheduler: OllamaScheduler,
    scheduler_owner: String,
}

struct RuntimeProcess {
    child: Mutex<Child>,
    shared: Arc<RuntimeShared>,
}

#[derive(Clone)]
pub struct AgentRuntimeService {
    shared: Arc<RuntimeShared>,
    process: Arc<RuntimeProcess>,
}

impl AgentRuntimeService {
    pub fn spawn(
        app: &AppHandle,
        app_data_dir: &Path,
        scheduler: OllamaScheduler,
    ) -> Result<Self, String> {
        let (node_binary, entrypoint) = resolve_runtime_paths(app)?;
        let runtime_data_dir = app_data_dir.join("agent-runtime");
        fs::create_dir_all(&runtime_data_dir)
            .map_err(|error| format!("Cannot create Agent Runtime data directory: {error}"))?;

        let model =
            env::var("SONNE_AGENT_MODEL").unwrap_or_else(|_| DEFAULT_AGENT_MODEL.to_string());
        if model.trim().is_empty()
            || model.len() > 200
            || model.chars().any(char::is_control)
            || model.to_ascii_lowercase().ends_with("-cloud")
            || model.to_ascii_lowercase().ends_with(":cloud")
        {
            return Err("SONNE_AGENT_MODEL is invalid or cloud-backed".into());
        }

        let mut command = Command::new(&node_binary);
        command
            .arg(&entrypoint)
            .current_dir(&runtime_data_dir)
            .env("SONNE_AGENT_DATA_DIR", &runtime_data_dir)
            .env("SONNE_AGENT_MODEL", &model)
            .env("MASTRA_TELEMETRY_DISABLED", "1")
            .env("OTEL_SDK_DISABLED", "true")
            .env("DO_NOT_TRACK", "1")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        let mut child = command.spawn().map_err(|error| {
            format!(
                "Cannot start local Agent Runtime using {}: {error}",
                node_binary.display()
            )
        })?;
        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| "Agent Runtime stdin pipe is unavailable".to_string())?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "Agent Runtime stdout pipe is unavailable".to_string())?;
        let stderr = child
            .stderr
            .take()
            .ok_or_else(|| "Agent Runtime stderr pipe is unavailable".to_string())?;

        let shared = Arc::new(RuntimeShared {
            stdin: Mutex::new(stdin),
            pending: Mutex::new(HashMap::new()),
            active_task_id: Mutex::new(None),
            next_id: AtomicU64::new(1),
            scheduler,
            scheduler_owner: "agent-runtime".into(),
        });

        Self::spawn_stdout_reader(app.clone(), Arc::clone(&shared), stdout);
        Self::spawn_stderr_reader(stderr);

        let process = Arc::new(RuntimeProcess {
            child: Mutex::new(child),
            shared: Arc::clone(&shared),
        });

        Ok(Self { shared, process })
    }

    fn spawn_stdout_reader(
        app: AppHandle,
        shared: Arc<RuntimeShared>,
        stdout: impl Read + Send + 'static,
    ) {
        thread::Builder::new()
            .name("sonne-agent-stdout".into())
            .spawn(move || {
                let reader = BufReader::new(stdout);
                for line_result in reader.lines() {
                    let line = match line_result {
                        Ok(line) => line,
                        Err(error) => {
                            eprintln!("[sonne-agent-runtime] stdout read error: {error}");
                            break;
                        }
                    };

                    if line.len() > MAX_IPC_FRAME_BYTES {
                        eprintln!("[sonne-agent-runtime] oversized IPC frame rejected");
                        continue;
                    }

                    let value: Value = match serde_json::from_str(&line) {
                        Ok(value) => value,
                        Err(error) => {
                            eprintln!("[sonne-agent-runtime] invalid JSON from runtime: {error}");
                            continue;
                        }
                    };

                    match value.get("kind").and_then(Value::as_str) {
                        Some("host.request") => {
                            let request_id = value
                                .get("requestId")
                                .and_then(Value::as_str)
                                .unwrap_or_default()
                                .to_string();
                            if value.get("method").and_then(Value::as_str)
                                == Some("ollama_scheduler_acquire")
                            {
                                let app = app.clone();
                                let shared = Arc::clone(&shared);
                                thread::spawn(move || {
                                    let result = Self::dispatch_host_request(&app, &shared, &value);
                                    Self::write_host_response(&shared, &request_id, result);
                                });
                            } else {
                                let result = Self::dispatch_host_request(&app, &shared, &value);
                                Self::write_host_response(&shared, &request_id, result);
                            }
                        }
                        Some("runtime.task.finished") => {
                            if let Some(task_id) = value.get("taskId").and_then(Value::as_str) {
                                if let Ok(mut active) = shared.active_task_id.lock() {
                                    if active.as_deref() == Some(task_id) {
                                        *active = None;
                                    }
                                }
                            }
                        }
                        _ => Self::route_runtime_response(&shared, value),
                    }
                }

                Self::fail_pending(
                    &shared,
                    "Local Agent Runtime process exited or closed stdout.".into(),
                );
            })
            .map_err(|error| format!("Cannot start Agent Runtime stdout reader: {error}"))
            .expect("cannot start Agent Runtime stdout reader thread");
    }

    fn spawn_stderr_reader(stderr: impl Read + Send + 'static) {
        thread::Builder::new()
            .name("sonne-agent-stderr".into())
            .spawn(move || {
                let reader = BufReader::new(stderr);
                for line in reader.lines() {
                    match line {
                        Ok(line) => eprintln!("[sonne-agent-runtime] {line}"),
                        Err(error) => {
                            eprintln!("[sonne-agent-runtime] stderr read error: {error}");
                            break;
                        }
                    }
                }
            })
            .expect("cannot start Agent Runtime stderr reader thread");
    }

    fn dispatch_host_request(
        app: &AppHandle,
        shared: &RuntimeShared,
        event: &Value,
    ) -> Result<Value, String> {
        let method = event
            .get("method")
            .and_then(Value::as_str)
            .ok_or_else(|| "Host request has no method".to_string())?;
        let params = event
            .get("params")
            .cloned()
            .filter(Value::is_object)
            .ok_or_else(|| "Host request params must be an object".to_string())?;

        if method == "ollama_scheduler_acquire" {
            let owner = params
                .get("owner")
                .and_then(Value::as_str)
                .ok_or("Scheduler owner missing")?;
            if owner != shared.scheduler_owner {
                return Err("Scheduler owner mismatch".into());
            }
            let request_id = params
                .get("requestId")
                .and_then(Value::as_str)
                .ok_or("Scheduler request ID missing")?;
            let priority = params
                .get("priority")
                .and_then(Value::as_str)
                .ok_or("Scheduler priority missing")?;
            let timeout_ms = params
                .get("timeoutMs")
                .and_then(Value::as_u64)
                .unwrap_or(25_000)
                .clamp(1_000, 180_000);
            return shared
                .scheduler
                .acquire_request(
                    owner.to_string(),
                    request_id.to_string(),
                    priority,
                    Duration::from_millis(timeout_ms),
                )
                .map(Value::String);
        }
        if method == "ollama_scheduler_release" {
            let owner = params
                .get("owner")
                .and_then(Value::as_str)
                .ok_or("Scheduler owner missing")?;
            if owner != shared.scheduler_owner {
                return Err("Scheduler owner mismatch".into());
            }
            let token = params
                .get("token")
                .and_then(Value::as_str)
                .ok_or("Scheduler lease token missing")?;
            shared.scheduler.release(owner, token)?;
            return Ok(Value::Bool(true));
        }
        if method == "ollama_scheduler_renew" {
            let owner = params
                .get("owner")
                .and_then(Value::as_str)
                .ok_or("Scheduler owner missing")?;
            if owner != shared.scheduler_owner {
                return Err("Scheduler owner mismatch".into());
            }
            let token = params
                .get("token")
                .and_then(Value::as_str)
                .ok_or("Scheduler lease token missing")?;
            shared.scheduler.renew(owner, token)?;
            return Ok(Value::Bool(true));
        }
        if method == "ollama_scheduler_cancel" {
            let owner = params
                .get("owner")
                .and_then(Value::as_str)
                .ok_or("Scheduler owner missing")?;
            if owner != shared.scheduler_owner {
                return Err("Scheduler owner mismatch".into());
            }
            let request_id = params
                .get("requestId")
                .and_then(Value::as_str)
                .ok_or("Scheduler request ID missing")?;
            return Ok(Value::Bool(
                shared.scheduler.cancel_waiting(owner, request_id),
            ));
        }

        let assigned_task_id = shared
            .active_task_id
            .lock()
            .map_err(|_| "Agent task scope lock is poisoned".to_string())?
            .clone()
            .ok_or_else(|| "No task is currently assigned to the Agent Runtime".to_string())?;

        let requested_task_id = params
            .get("taskId")
            .and_then(Value::as_str)
            .ok_or_else(|| "Host request has no taskId".to_string())?;
        if requested_task_id != assigned_task_id {
            return Err("Host request task scope violation".into());
        }

        let storage = app.state::<Mutex<Storage>>();
        let mut storage = storage
            .lock()
            .map_err(|_| "Storage lock is poisoned".to_string())?;
        dispatch_agent_host_request(&mut storage, &assigned_task_id, method, params)
    }

    fn write_host_response(
        shared: &RuntimeShared,
        request_id: &str,
        result: Result<Value, String>,
    ) {
        if request_id.is_empty() {
            return;
        }

        let response = match result {
            Ok(result) => json!({
                "kind": "host.response",
                "requestId": request_id,
                "ok": true,
                "result": result,
            }),
            Err(message) => json!({
                "kind": "host.response",
                "requestId": request_id,
                "ok": false,
                "error": {
                    "code": "HOST_REQUEST_FAILED",
                    "message": message,
                },
            }),
        };

        let mut stdin = match shared.stdin.lock() {
            Ok(stdin) => stdin,
            Err(_) => {
                eprintln!("[sonne-agent-runtime] stdin lock is poisoned");
                return;
            }
        };
        if let Err(error) = writeln!(stdin, "{response}").and_then(|_| stdin.flush()) {
            eprintln!("[sonne-agent-runtime] cannot answer host request: {error}");
        }
    }

    fn route_runtime_response(shared: &RuntimeShared, value: Value) {
        let Some(id) = value.get("id").and_then(Value::as_str) else {
            eprintln!("[sonne-agent-runtime] ignored stdout event without response ID");
            return;
        };

        let sender = shared
            .pending
            .lock()
            .ok()
            .and_then(|mut pending| pending.remove(id));

        let Some(sender) = sender else {
            eprintln!("[sonne-agent-runtime] response has no pending caller: {id}");
            return;
        };

        let result = if value.get("ok").and_then(Value::as_bool) == Some(true) {
            Ok(value.get("result").cloned().unwrap_or(Value::Null))
        } else {
            let code = value
                .pointer("/error/code")
                .and_then(Value::as_str)
                .unwrap_or("RUNTIME_COMMAND_FAILED");
            let message = value
                .pointer("/error/message")
                .and_then(Value::as_str)
                .unwrap_or("Agent Runtime returned an unknown error");
            Err(format!("{code}: {message}"))
        };

        let _ = sender.send(result);
    }

    fn fail_pending(shared: &RuntimeShared, message: String) {
        let pending = match shared.pending.lock() {
            Ok(mut pending) => std::mem::take(&mut *pending),
            Err(_) => return,
        };
        for (_, sender) in pending {
            let _ = sender.send(Err(message.clone()));
        }
    }

    fn request(
        &self,
        method: &str,
        params: Option<Value>,
        timeout: Duration,
    ) -> Result<Value, String> {
        {
            let mut child = self
                .process
                .child
                .lock()
                .map_err(|_| "Agent Runtime process lock is poisoned".to_string())?;
            if let Some(status) = child
                .try_wait()
                .map_err(|error| format!("Cannot inspect Agent Runtime process: {error}"))?
            {
                return Err(format!("Agent Runtime process has exited: {status}"));
            }
        }

        let number = self.shared.next_id.fetch_add(1, Ordering::Relaxed);
        let id = format!("tauri-{}-{number}", std::process::id());
        let mut request = json!({"id": id, "method": method});
        if let Some(params) = params {
            request["params"] = params;
        }

        let mut encoded = serde_json::to_vec(&request)
            .map_err(|error| format!("Cannot serialize Agent Runtime request: {error}"))?;
        if encoded.len() > MAX_IPC_FRAME_BYTES {
            return Err("Agent Runtime request exceeds the IPC operation limit".into());
        }
        encoded.push(b'\n');

        let (sender, receiver) = mpsc::sync_channel(1);
        self.shared
            .pending
            .lock()
            .map_err(|_| "Agent Runtime pending lock is poisoned".to_string())?
            .insert(id.clone(), sender);

        let write_result = self
            .shared
            .stdin
            .lock()
            .map_err(|_| "Agent Runtime stdin lock is poisoned".to_string())
            .and_then(|mut stdin| {
                stdin
                    .write_all(&encoded)
                    .and_then(|_| stdin.flush())
                    .map_err(|error| format!("Cannot write to Agent Runtime: {error}"))
            });

        if let Err(error) = write_result {
            if let Ok(mut pending) = self.shared.pending.lock() {
                pending.remove(&id);
            }
            return Err(error);
        }

        match receiver.recv_timeout(timeout) {
            Ok(result) => result,
            Err(mpsc::RecvTimeoutError::Timeout) => {
                if let Ok(mut pending) = self.shared.pending.lock() {
                    pending.remove(&id);
                }
                if matches!(method, "task.plan" | "task.execute") {
                    if let Some(task_id) = request
                        .get("params")
                        .and_then(|value| value.get("taskId"))
                        .and_then(Value::as_str)
                    {
                        let cancellation = json!({
                            "kind": "runtime.cancel",
                            "taskId": task_id,
                            "reason": "tauri_request_timeout"
                        });
                        if let Ok(mut stdin) = self.shared.stdin.lock() {
                            if let Err(error) =
                                writeln!(stdin, "{cancellation}").and_then(|_| stdin.flush())
                            {
                                eprintln!(
                                    "[sonne-agent-runtime] cannot send timeout cancellation: {error}"
                                );
                            }
                        }
                    }
                }
                Err(format!("Agent Runtime request timed out: {method}"))
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                Err("Agent Runtime response channel disconnected".into())
            }
        }
    }

    pub fn health(&self) -> Result<Value, String> {
        self.request("health", None, Duration::from_secs(10))
    }

    pub fn probe_tool_calling(&self) -> Result<Value, String> {
        self.request("probe.toolCalling", None, Duration::from_secs(130))
    }

    pub fn start_task_planning(&self, task_id: &str) -> Result<Value, String> {
        Uuid::parse_str(task_id).map_err(|_| "Invalid agent task ID".to_string())?;
        {
            let mut active = self
                .shared
                .active_task_id
                .lock()
                .map_err(|_| "Agent task scope lock is poisoned".to_string())?;
            if active.is_some() {
                return Err("Another agent task is currently using the host bridge".into());
            }
            *active = Some(task_id.to_string());
        }
        let result = self.request(
            "task.plan",
            Some(json!({"taskId": task_id})),
            Duration::from_secs(130),
        );
        if !matches!(&result, Err(error) if error.contains("request timed out")) {
            if let Ok(mut active) = self.shared.active_task_id.lock() {
                if active.as_deref() == Some(task_id) {
                    *active = None;
                }
            }
        }
        result
    }

    pub fn execute_task(&self, task_id: &str) -> Result<Value, String> {
        Uuid::parse_str(task_id).map_err(|_| "Invalid agent task ID".to_string())?;
        {
            let mut active = self
                .shared
                .active_task_id
                .lock()
                .map_err(|_| "Agent task scope lock is poisoned".to_string())?;
            if active.is_some() {
                return Err("Another agent task is currently using the host bridge".into());
            }
            *active = Some(task_id.to_string());
        }
        let result = self.request(
            "task.execute",
            Some(json!({"taskId": task_id})),
            Duration::from_secs(120),
        );
        if !matches!(&result, Err(error) if error.contains("request timed out")) {
            if let Ok(mut active) = self.shared.active_task_id.lock() {
                if active.as_deref() == Some(task_id) {
                    *active = None;
                }
            }
        }
        result
    }
}

fn find_executable_on_path(program: &str) -> Option<PathBuf> {
    let path = env::var_os("PATH")?;
    env::split_paths(&path)
        .map(|directory| directory.join(program))
        .find(|candidate| candidate.is_file())
}

fn resolve_runtime_paths(app: &AppHandle) -> Result<(PathBuf, PathBuf), String> {
    let development_entrypoint =
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../agent-runtime/dist/index.js");

    let (node_binary, entrypoint) = if cfg!(debug_assertions) {
        let node_name = if cfg!(windows) { "node.exe" } else { "node" };
        let node_binary = env::var_os("SONNE_DEV_NODE")
            .map(PathBuf::from)
            .filter(|path| path.is_file())
            .or_else(|| find_executable_on_path(node_name))
            .ok_or_else(|| {
                "Node.js was not found for Tauri dev mode. Install Node.js or set SONNE_DEV_NODE to its absolute path.".to_string()
            })?;

        (node_binary, development_entrypoint)
    } else {
        let target = env!("SONNE_TARGET_TRIPLE");
        let extension = if cfg!(windows) { ".exe" } else { "" };
        let sidecar_name = format!("sonne-node-{target}{extension}");
        let development_sidecar = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("binaries")
            .join(&sidecar_name);

        let executable_directory = env::current_exe()
            .ok()
            .and_then(|path| path.parent().map(Path::to_path_buf));
        let resource_directory = app.path().resource_dir().ok();

        let mut sidecar_candidates = Vec::new();
        if let Some(directory) = executable_directory.as_ref() {
            sidecar_candidates.push(directory.join(format!("sonne-node{extension}")));
            sidecar_candidates.push(directory.join(&sidecar_name));
        }
        if let Some(directory) = resource_directory.as_ref() {
            sidecar_candidates.push(directory.join(format!("sonne-node{extension}")));
            sidecar_candidates.push(directory.join(&sidecar_name));
        }
        sidecar_candidates.push(development_sidecar.clone());

        let node_binary = sidecar_candidates
            .into_iter()
            .find(|path| path.is_file())
            .unwrap_or(development_sidecar);
        let packaged_entrypoint =
            resource_directory.map(|directory| directory.join("agent-runtime/dist/index.js"));
        let entrypoint = packaged_entrypoint
            .filter(|path| path.is_file())
            .unwrap_or(development_entrypoint);

        (node_binary, entrypoint)
    };

    if !node_binary.is_file() {
        return Err(format!(
            "Bundled Node runtime is missing: {}. For production, rebuild with npm run prepare:agent-runtime.",
            node_binary.display()
        ));
    }
    if !entrypoint.is_file() {
        return Err(format!(
            "Agent Runtime entrypoint is missing: {}. Run npm run build --prefix agent-runtime.",
            entrypoint.display()
        ));
    }

    Ok((node_binary, entrypoint))
}

#[tauri::command]
pub async fn agent_runtime_health(
    service: State<'_, AgentRuntimeService>,
) -> Result<Value, String> {
    let service = service.inner().clone();
    tauri::async_runtime::spawn_blocking(move || service.health())
        .await
        .map_err(|error| format!("Agent Runtime health worker failed: {error}"))?
}

#[tauri::command]
pub async fn agent_runtime_probe_tool_calling(
    service: State<'_, AgentRuntimeService>,
) -> Result<Value, String> {
    let service = service.inner().clone();
    tauri::async_runtime::spawn_blocking(move || service.probe_tool_calling())
        .await
        .map_err(|error| format!("Agent Runtime probe worker failed: {error}"))?
}

#[tauri::command]
pub async fn agent_runtime_start_task_planning(
    service: State<'_, AgentRuntimeService>,
    task_id: String,
) -> Result<Value, String> {
    let service = service.inner().clone();
    tauri::async_runtime::spawn_blocking(move || service.start_task_planning(&task_id))
        .await
        .map_err(|error| format!("Agent Runtime planning worker failed: {error}"))?
}

#[tauri::command]
pub async fn agent_runtime_execute_task(
    service: State<'_, AgentRuntimeService>,
    task_id: String,
) -> Result<Value, String> {
    let service = service.inner().clone();
    tauri::async_runtime::spawn_blocking(move || service.execute_task(&task_id))
        .await
        .map_err(|error| format!("Agent Runtime execution worker failed: {error}"))?
}

impl Drop for RuntimeProcess {
    fn drop(&mut self) {
        if let Ok(mut child) = self.child.lock() {
            match child.try_wait() {
                Ok(Some(_)) => {}
                Ok(None) => {
                    let _ = child.kill();
                    let _ = child.wait();
                }
                Err(_) => {}
            }
        }
        self.shared
            .scheduler
            .release_owner(&self.shared.scheduler_owner);
        AgentRuntimeService::fail_pending(
            &self.shared,
            "Agent Runtime service is shutting down.".into(),
        );
    }
}
