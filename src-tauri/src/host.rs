//! What the backend asks of the app (host.py on the Python side): windows
//! of its own (the hidden export page, the racebox.pro login), scripts run
//! in them with their result, file dialogs and confirms.
//!
//! Requests arrive as {"kind":"host","id":"h1","op":..,"args":..}; each is
//! answered with {"kind":"reply","id":"h1","ok":..,"result"|"error":..}.
//! A window the backend opened that closes (the user closed it, or it was
//! destroyed) is reported as {"kind":"window_closed","window":label}.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{json, Value};
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use tokio::sync::oneshot;

use crate::sidecar::{Backend, Incoming};

/// Label prefix of windows the backend opened (capabilities match on it).
pub const HOST_WINDOW_PREFIX: &str = "host-";

#[derive(Default)]
pub struct HostState {
    next_window: AtomicU64,
    next_eval: AtomicU64,
    evals: Mutex<HashMap<u64, oneshot::Sender<(bool, Value)>>>,
}

/// Handle one host request on its own thread: dialogs and evals wait.
pub fn handle_request(app: AppHandle, backend: Arc<Backend>, msg: Incoming) {
    let id = msg.id.clone().unwrap_or(Value::Null);
    let op = msg.op.clone().unwrap_or_default();
    let args = msg.args.clone().unwrap_or(Value::Null);
    std::thread::spawn(move || {
        let reply = match perform(&app, &backend, &op, &args) {
            Ok(result) => json!({"kind": "reply", "id": id, "ok": true, "result": result}),
            Err(error) => json!({"kind": "reply", "id": id, "ok": false, "error": error}),
        };
        if let Err(e) = backend.send(&reply) {
            eprintln!("openlap: host reply not sent: {e}");
        }
    });
}

fn str_arg<'a>(args: &'a Value, key: &str) -> &'a str {
    args.get(key).and_then(Value::as_str).unwrap_or("")
}

fn window_arg(app: &AppHandle, args: &Value) -> Result<tauri::WebviewWindow, String> {
    let label = str_arg(args, "window");
    if !label.starts_with(HOST_WINDOW_PREFIX) {
        return Err(format!("not a backend window: {label}"));
    }
    app.get_webview_window(label)
        .ok_or_else(|| format!("window {label} is closed"))
}

fn main_window(app: &AppHandle) -> Option<tauri::WebviewWindow> {
    app.get_webview_window("main")
}

fn perform(app: &AppHandle, backend: &Arc<Backend>, op: &str, args: &Value) -> Result<Value, String> {
    match op {
        "open_window" => open_window(app, backend, args),
        "eval" => eval(app, args),
        "show" => {
            let w = window_arg(app, args)?;
            w.show().map_err(|e| e.to_string())?;
            let _ = w.set_focus();
            Ok(Value::Null)
        }
        "hide" => {
            window_arg(app, args)?.hide().map_err(|e| e.to_string())?;
            Ok(Value::Null)
        }
        "close" => {
            if let Ok(w) = window_arg(app, args) {
                w.destroy().map_err(|e| e.to_string())?;
            }
            Ok(Value::Null)
        }
        "pick_folder" => {
            let mut d = app.dialog().file();
            let start = str_arg(args, "start_dir");
            if !start.is_empty() {
                d = d.set_directory(start);
            }
            if let Some(w) = main_window(app) {
                d = d.set_parent(&w);
            }
            Ok(d.blocking_pick_folder()
                .and_then(|p| p.into_path().ok())
                .map(|p| Value::String(p.to_string_lossy().into_owned()))
                .unwrap_or(Value::Null))
        }
        "pick_file" => {
            let mut d = app.dialog().file();
            let start = str_arg(args, "start_dir");
            if !start.is_empty() {
                d = d.set_directory(start);
            }
            if let Some(filters) = args.get("filters").and_then(Value::as_array) {
                for f in filters {
                    let name = f.get("name").and_then(Value::as_str).unwrap_or("Files");
                    let exts: Vec<&str> = f
                        .get("extensions")
                        .and_then(Value::as_array)
                        .map(|a| a.iter().filter_map(Value::as_str).collect())
                        .unwrap_or_default();
                    if !exts.is_empty() {
                        d = d.add_filter(name, &exts);
                    }
                }
            }
            if let Some(w) = main_window(app) {
                d = d.set_parent(&w);
            }
            Ok(d.blocking_pick_file()
                .and_then(|p| p.into_path().ok())
                .map(|p| Value::String(p.to_string_lossy().into_owned()))
                .unwrap_or(Value::Null))
        }
        "confirm" => {
            let mut d = app
                .dialog()
                .message(str_arg(args, "message"))
                .title(str_arg(args, "title"))
                .kind(MessageDialogKind::Info)
                .buttons(MessageDialogButtons::OkCancel);
            if let Some(w) = main_window(app) {
                d = d.parent(&w);
            }
            Ok(Value::Bool(d.blocking_show()))
        }
        other => Err(format!("unknown host op: {other}")),
    }
}

fn open_window(app: &AppHandle, backend: &Arc<Backend>, args: &Value) -> Result<Value, String> {
    let state = app.state::<HostState>();
    let n = state.next_window.fetch_add(1, Ordering::Relaxed) + 1;
    let label = format!("{HOST_WINDOW_PREFIX}{n}");
    let url: tauri::Url = str_arg(args, "url").parse().map_err(|e| format!("bad url: {e}"))?;
    let title = match str_arg(args, "title") {
        "" => "OpenLap",
        t => t,
    };
    let hidden = args.get("hidden").and_then(Value::as_bool).unwrap_or(true);
    let mut b = WebviewWindowBuilder::new(app, &label, WebviewUrl::External(url))
        .title(title)
        .visible(!hidden);
    if let (Some(w), Some(h)) = (
        args.get("width").and_then(Value::as_f64),
        args.get("height").and_then(Value::as_f64),
    ) {
        b = b.inner_size(w, h);
    }
    let window = b.build().map_err(|e| e.to_string())?;
    let backend = backend.clone();
    let closed_label = label.clone();
    window.on_window_event(move |event| {
        if let WindowEvent::Destroyed = event {
            let _ = backend.send(&json!({"kind": "window_closed", "window": closed_label}));
        }
    });
    Ok(json!({"window": label}))
}

/// Run a script in a backend window and wait for its value. The script is
/// evaluated as an expression in the page's global scope (a promise is
/// awaited); the page reports the value through `host_eval_result`.
fn eval(app: &AppHandle, args: &Value) -> Result<Value, String> {
    let window = window_arg(app, args)?;
    let state = app.state::<HostState>();
    let id = state.next_eval.fetch_add(1, Ordering::Relaxed) + 1;
    let (tx, rx) = oneshot::channel();
    state.evals.lock().unwrap().insert(id, tx);
    let script = serde_json::to_string(str_arg(args, "script")).map_err(|e| e.to_string())?;
    let wrapped = format!(
        "(async () => {{ let r; try {{ const v = await (0, eval)({script}); \
         r = {{ ok: true, value: v === undefined ? null : v }}; }} \
         catch (e) {{ r = {{ ok: false, value: String((e && e.message) || e) }}; }} \
         try {{ await window.__TAURI_INTERNALS__.invoke('host_eval_result', {{ id: {id}, ok: r.ok, value: r.value }}); }} \
         catch (e) {{ await window.__TAURI_INTERNALS__.invoke('host_eval_result', {{ id: {id}, ok: false, value: 'result not serialisable: ' + e }}); }} }})();"
    );
    if let Err(e) = window.eval(&wrapped) {
        state.evals.lock().unwrap().remove(&id);
        return Err(e.to_string());
    }
    // A page that navigates away loses the script: give up after a while
    // (host.py retries the way it did with pywebview).
    let outcome = tauri::async_runtime::block_on(async {
        tokio::time::timeout(Duration::from_secs(20), rx).await
    });
    state.evals.lock().unwrap().remove(&id);
    match outcome {
        Ok(Ok((true, v))) => Ok(v),
        Ok(Ok((false, v))) => Err(v.as_str().unwrap_or("script failed").to_string()),
        _ => Err("the page did not answer".to_string()),
    }
}

/// The page's answer to an eval.
pub fn eval_result(app: &AppHandle, id: u64, ok: bool, value: Value) {
    let state = app.state::<HostState>();
    let tx = state.evals.lock().unwrap().remove(&id);
    if let Some(tx) = tx {
        let _ = tx.send((ok, value));
    }
}
