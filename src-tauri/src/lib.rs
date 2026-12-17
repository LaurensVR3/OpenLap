//! OpenLap's app shell: the window, the Python backend it runs (sidecar.rs)
//! and what the backend asks of it (host.rs).

mod host;
mod sidecar;

use std::sync::Arc;

use serde_json::Value;
use tauri::ipc::Response;
use tauri::{Manager, RunEvent, State, WebviewUrl, WebviewWindowBuilder};

use sidecar::{Backend, Status};

/// Call a backend API method (a public method of openlap.api.backend.BackendAPI).
/// The result reaches the page as the backend wrote it.
#[tauri::command]
async fn py_call(
    backend: State<'_, Arc<Backend>>,
    method: String,
    args: Option<Value>,
) -> Result<Response, Value> {
    let args = match args {
        Some(Value::Array(a)) => Value::Array(a),
        Some(Value::Null) | None => Value::Array(vec![]),
        Some(other) => Value::Array(vec![other]),
    };
    backend.inner().call(method, args).await.map(Response::new)
}

#[tauri::command]
fn backend_status(backend: State<'_, Arc<Backend>>) -> Status {
    backend.status()
}

/// A backend window's answer to a script the backend ran in it.
#[tauri::command]
fn host_eval_result(app: tauri::AppHandle, id: u64, ok: bool, value: Value) {
    host::eval_result(&app, id, ok, value);
}

/// The main window: the React UI with its own title bar (frameless on
/// Windows and Linux; macOS keeps its traffic lights over our bar).
fn main_window(app: &tauri::App) -> tauri::Result<()> {
    let builder = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
        .title("OpenLap")
        .inner_size(1440.0, 900.0)
        .min_inner_size(1100.0, 700.0);
    #[cfg(target_os = "macos")]
    let builder = builder
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true);
    #[cfg(not(target_os = "macos"))]
    let builder = builder.decorations(false).shadow(true);
    builder.build()?;
    Ok(())
}

fn self_test_args() -> Option<Vec<String>> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    (args.first().map(String::as_str) == Some("--self-test")).then_some(args)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let self_test = self_test_args();
    let mut builder = tauri::Builder::default();
    if self_test.is_none() {
        builder = builder
            .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
                if let Some(w) = app.get_webview_window("main") {
                    let _ = w.unminimize();
                    let _ = w.show();
                    let _ = w.set_focus();
                }
            }))
            .plugin(
                tauri_plugin_window_state::Builder::default()
                    .with_denylist(&["host-*"])
                    .build(),
            );
    }
    let app = builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(Arc::new(Backend::default()))
        .manage(host::HostState::default())
        .invoke_handler(tauri::generate_handler![py_call, backend_status, host_eval_result])
        .setup(move |app| {
            let handle = app.handle().clone();
            let backend = app.state::<Arc<Backend>>().inner().clone();
            match &self_test {
                Some(args) => {
                    // Build verification: no main window, the backend's
                    // self-test decides the exit code.
                    backend.set_exit_with_backend(true);
                    let launch = sidecar::default_launch(&handle, args.clone())?;
                    sidecar::start(handle, launch);
                }
                None => {
                    main_window(app)?;
                    let launch = sidecar::default_launch(&handle, vec![])?;
                    sidecar::start(handle, launch);
                }
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building OpenLap");

    app.run(|app, event| match event {
        RunEvent::WindowEvent { label, event: tauri::WindowEvent::Destroyed, .. } if label == "main" => {
            // Closing the main window ends the app, with every window the
            // backend opened (they are hidden; they must not keep it alive).
            app.state::<Arc<Backend>>().stop();
            app.exit(0);
        }
        RunEvent::Exit => app.state::<Arc<Backend>>().stop(),
        _ => {}
    });
}
