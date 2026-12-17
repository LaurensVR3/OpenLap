//! The Python backend as a child process, and the JSON-lines channel to it.
//!
//! Lines from the backend (stdout):
//!   {"kind":"ready","version":..}                 backend started
//!   {"kind":"result","id":N,"ok":true,"result":..} answer to a py_call
//!   {"kind":"result","id":N,"ok":false,"error":{name,message}}
//!   {"kind":"event","payload":{type,..}}          emitted to the UI as `openlap`
//!   {"kind":"host","id":"h1","op":..,"args":..}   a request for the app (host.rs)
//!
//! Lines to the backend (stdin): {"kind":"call",..}, {"kind":"reply",..},
//! {"kind":"window_closed",..}, {"kind":"shutdown"}. See openlap/server/ipc.py and
//! openlap/server/host.py on the Python side.

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::value::RawValue;
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::oneshot;

/// One line from the backend. `result`/`payload` stay raw JSON: they are
/// handed to the UI as they are, never parsed and re-serialised here.
#[derive(Deserialize)]
pub struct Incoming {
    pub kind: String,
    #[serde(default)]
    pub id: Option<Value>,
    #[serde(default)]
    pub ok: Option<bool>,
    #[serde(default)]
    pub result: Option<Box<RawValue>>,
    #[serde(default)]
    pub error: Option<Value>,
    #[serde(default)]
    pub payload: Option<Box<RawValue>>,
    #[serde(default)]
    pub op: Option<String>,
    #[serde(default)]
    pub args: Option<Value>,
    #[serde(default)]
    pub version: Option<String>,
}

/// How a py_call ends: the raw JSON result, or the backend's error.
pub type CallOutcome = Result<String, Value>;

#[derive(Clone, Serialize)]
pub struct Status {
    pub connected: bool,
    pub version: Option<String>,
    pub message: Option<String>,
}

/// What the app runs as the backend.
pub struct Launch {
    pub program: PathBuf,
    pub args: Vec<String>,
    pub cwd: Option<PathBuf>,
    pub env: Vec<(String, String)>,
}

pub struct Backend {
    stdin: Mutex<Option<ChildStdin>>,
    child: Mutex<Option<Child>>,
    pending: Mutex<HashMap<u64, oneshot::Sender<CallOutcome>>>,
    next_id: AtomicU64,
    status: Mutex<Status>,
    stopping: AtomicBool,
    /// Self-test mode: the app exits with the backend's exit code.
    exit_with_backend: AtomicBool,
}

impl Default for Backend {
    fn default() -> Self {
        Self {
            stdin: Mutex::new(None),
            child: Mutex::new(None),
            pending: Mutex::new(HashMap::new()),
            next_id: AtomicU64::new(1),
            status: Mutex::new(Status { connected: false, version: None, message: None }),
            stopping: AtomicBool::new(false),
            exit_with_backend: AtomicBool::new(false),
        }
    }
}

impl Backend {
    pub fn status(&self) -> Status {
        self.status.lock().unwrap().clone()
    }

    /// Write one message to the backend.
    pub fn send(&self, msg: &Value) -> Result<(), String> {
        let mut line = serde_json::to_string(msg).map_err(|e| e.to_string())?;
        line.push('\n');
        let mut guard = self.stdin.lock().unwrap();
        let stdin = guard.as_mut().ok_or_else(|| "The backend is not running.".to_string())?;
        stdin.write_all(line.as_bytes()).map_err(|e| e.to_string())?;
        stdin.flush().map_err(|e| e.to_string())
    }

    /// Call a backend API method; resolves with its raw JSON result.
    pub async fn call(&self, method: String, args: Value) -> CallOutcome {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = oneshot::channel();
        self.pending.lock().unwrap().insert(id, tx);
        let msg = serde_json::json!({"kind": "call", "id": id, "method": method, "args": args});
        if let Err(e) = self.send(&msg) {
            self.pending.lock().unwrap().remove(&id);
            return Err(error_value("BackendUnavailable", &e));
        }
        rx.await.unwrap_or_else(|_| Err(error_value("BackendStopped", "The backend stopped.")))
    }

    fn fail_pending(&self, why: &str) {
        let pending: Vec<_> = self.pending.lock().unwrap().drain().collect();
        for (_, tx) in pending {
            let _ = tx.send(Err(error_value("BackendStopped", why)));
        }
    }

    fn set_status(&self, app: &AppHandle, status: Status) {
        *self.status.lock().unwrap() = status.clone();
        let _ = app.emit("backend-status", status);
    }

    /// Ask the backend to quit, then make sure it has.
    pub fn stop(&self) {
        self.stopping.store(true, Ordering::SeqCst);
        let _ = self.send(&serde_json::json!({"kind": "shutdown"}));
        let child = self.child.lock().unwrap().take();
        if let Some(mut child) = child {
            let deadline = Instant::now() + Duration::from_secs(2);
            while Instant::now() < deadline {
                if let Ok(Some(_)) = child.try_wait() {
                    return;
                }
                std::thread::sleep(Duration::from_millis(50));
            }
            let _ = child.kill();
            let _ = child.wait();
        }
    }

    pub fn set_exit_with_backend(&self, on: bool) {
        self.exit_with_backend.store(on, Ordering::SeqCst);
    }
}

pub fn error_value(name: &str, message: &str) -> Value {
    serde_json::json!({"name": name, "message": message})
}

/// The backend this build runs: the Python sources in development, the
/// bundled one in a release.
pub fn default_launch(app: &AppHandle, extra_args: Vec<String>) -> Result<Launch, String> {
    let mut env = vec![("PYTHONIOENCODING".to_string(), "utf-8".to_string())];
    if extra_args.first().map(String::as_str) == Some("--self-test") {
        env.push(("OPENLAP_HOST".to_string(), "stdio".to_string()));
    }
    let args = if extra_args.is_empty() { vec!["--serve".to_string()] } else { extra_args };

    if cfg!(debug_assertions) || std::env::var_os("OPENLAP_BACKEND_SOURCE").is_some() {
        // Repository root = this crate's parent folder.
        let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).parent().map(PathBuf::from).unwrap();
        let python = std::env::var("OPENLAP_PYTHON").unwrap_or_else(|_| "python".to_string());
        let mut all = vec!["-m".to_string(), "openlap".to_string()];
        all.extend(args);
        return Ok(Launch { program: PathBuf::from(python), args: all, cwd: Some(root), env });
    }
    let exe = if cfg!(windows) { "openlap-backend.exe" } else { "openlap-backend" };
    let dir = app
        .path()
        .resource_dir()
        .map_err(|e| e.to_string())?
        .join("resources")
        .join("backend");
    Ok(Launch { program: dir.join(exe), args, cwd: Some(dir), env })
}

/// Start the backend and keep it running: it is restarted (with a pause
/// that grows) if it stops without the app asking it to.
pub fn start(app: AppHandle, launch: Launch) {
    std::thread::Builder::new()
        .name("backend-supervisor".into())
        .spawn(move || supervise(app, launch))
        .expect("spawn supervisor");
}

fn supervise(app: AppHandle, launch: Launch) {
    let backend = app.state::<Arc<Backend>>().inner().clone();
    let mut delay = Duration::from_millis(500);
    loop {
        let started = Instant::now();
        let code = match run_once(&app, &backend, &launch) {
            Ok(code) => code,
            Err(e) => {
                backend.set_status(
                    &app,
                    Status {
                        connected: false,
                        version: None,
                        message: Some(format!("The backend did not start: {e}")),
                    },
                );
                eprintln!("openlap: backend did not start: {e}");
                -1
            }
        };
        backend.fail_pending("The backend stopped.");
        if backend.exit_with_backend.load(Ordering::SeqCst) {
            app.exit(code);
            return;
        }
        if backend.stopping.load(Ordering::SeqCst) {
            return;
        }
        backend.set_status(
            &app,
            Status {
                connected: false,
                version: None,
                message: Some(format!("The backend stopped (exit code {code}); restarting…")),
            },
        );
        if started.elapsed() > Duration::from_secs(60) {
            delay = Duration::from_millis(500);
        }
        std::thread::sleep(delay);
        delay = (delay * 2).min(Duration::from_secs(15));
    }
}

fn run_once(app: &AppHandle, backend: &Arc<Backend>, launch: &Launch) -> Result<i32, String> {
    let mut cmd = Command::new(&launch.program);
    cmd.args(&launch.args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(if cfg!(debug_assertions) { Stdio::inherit() } else { Stdio::null() });
    if let Some(cwd) = &launch.cwd {
        cmd.current_dir(cwd);
    }
    for (k, v) in &launch.env {
        cmd.env(k, v);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("{}: {e}", launch.program.display()))?;
    let stdout = child.stdout.take().ok_or("no stdout")?;
    *backend.stdin.lock().unwrap() = child.stdin.take();
    *backend.child.lock().unwrap() = Some(child);

    let reader = BufReader::new(stdout);
    for line in reader.split(b'\n') {
        let Ok(line) = line else { break };
        if line.iter().all(u8::is_ascii_whitespace) {
            continue;
        }
        match serde_json::from_slice::<Incoming>(&line) {
            Ok(msg) => route(app, backend, msg),
            Err(e) => eprintln!("openlap: unreadable backend line ({e})"),
        }
    }

    *backend.stdin.lock().unwrap() = None;
    let child = backend.child.lock().unwrap().take();
    let code = match child {
        Some(mut c) => c.wait().ok().and_then(|s| s.code()).unwrap_or(-1),
        None => 0, // stop() already reaped it
    };
    Ok(code)
}

/// What to do with one line from the backend.
pub fn route(app: &AppHandle, backend: &Arc<Backend>, msg: Incoming) {
    match msg.kind.as_str() {
        "ready" => backend.set_status(
            app,
            Status { connected: true, version: msg.version.clone(), message: None },
        ),
        "result" => {
            let Some(id) = msg.id.as_ref().and_then(Value::as_u64) else { return };
            let tx = backend.pending.lock().unwrap().remove(&id);
            if let Some(tx) = tx {
                let _ = tx.send(outcome(msg));
            }
        }
        "event" => {
            if let Some(payload) = msg.payload {
                let _ = app.emit("openlap", payload);
            }
        }
        "host" => crate::host::handle_request(app.clone(), backend.clone(), msg),
        other => eprintln!("openlap: unknown backend message kind {other:?}"),
    }
}

/// A result line as the call's outcome.
pub fn outcome(msg: Incoming) -> CallOutcome {
    if msg.ok == Some(true) {
        Ok(msg.result.map(|r| r.get().to_string()).unwrap_or_else(|| "null".to_string()))
    } else {
        Err(msg.error.unwrap_or_else(|| error_value("Error", "The call failed.")))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse(s: &str) -> Incoming {
        serde_json::from_str(s).unwrap()
    }

    #[test]
    fn result_is_passed_through_raw() {
        let m = parse(r#"{"kind":"result","id":7,"ok":true,"result":{"a":[1,2.5,null],"b":"x"}}"#);
        assert_eq!(m.id.as_ref().and_then(Value::as_u64), Some(7));
        assert_eq!(outcome(m).unwrap(), r#"{"a":[1,2.5,null],"b":"x"}"#);
    }

    #[test]
    fn missing_result_is_null() {
        assert_eq!(outcome(parse(r#"{"kind":"result","id":1,"ok":true}"#)).unwrap(), "null");
    }

    #[test]
    fn error_result_keeps_name_and_message() {
        let e = outcome(parse(
            r#"{"kind":"result","id":1,"ok":false,"error":{"name":"ValueError","message":"bad"}}"#,
        ))
        .unwrap_err();
        assert_eq!(e["name"], "ValueError");
        assert_eq!(e["message"], "bad");
    }

    #[test]
    fn host_request_fields() {
        let m = parse(r#"{"kind":"host","id":"h3","op":"eval","args":{"window":"host-1","script":"1"}}"#);
        assert_eq!(m.op.as_deref(), Some("eval"));
        assert_eq!(m.id.as_ref().and_then(Value::as_str), Some("h3"));
        assert_eq!(m.args.unwrap()["window"], "host-1");
    }

    #[test]
    fn event_payload_is_raw() {
        let m = parse(r#"{"kind":"event","payload":{"type":"export_progress","value":5}}"#);
        assert_eq!(m.payload.unwrap().get(), r#"{"type":"export_progress","value":5}"#);
    }

    #[test]
    fn unknown_fields_are_ignored() {
        let m = parse(r#"{"kind":"ready","version":"1.0.0","pid":123}"#);
        assert_eq!(m.version.as_deref(), Some("1.0.0"));
    }
}
