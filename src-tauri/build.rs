fn main() {
    // App commands get permissions of their own (allow-py-call, ...), so a
    // capability can grant one of them to a remote page (racebox.pro may
    // only report eval results) without granting the rest.
    tauri_build::try_build(
        tauri_build::Attributes::new().app_manifest(
            tauri_build::AppManifest::new().commands(&["py_call", "backend_status", "host_eval_result"]),
        ),
    )
    .expect("failed to run tauri-build");
}
