//! Native integration harness. This module and its commands are absent from normal builds.
use std::sync::Mutex;
use tauri::{Manager, WebviewWindow};

#[derive(Default)]
struct Report(Mutex<Option<String>>);

#[tauri::command]
fn smoke_phase() -> String {
    std::env::var("AGENT_STUDIO_SMOKE_PHASE").unwrap_or_else(|_| "first".into())
}

#[tauri::command]
fn smoke_probe(window: WebviewWindow) -> Result<(bool, bool, bool, u32, u32, bool, String, u32), String> {
    let size = window.inner_size().map_err(|e| e.to_string())?;
    let scale = window.scale_factor().map_err(|e| e.to_string())?;
    let logical = size.to_logical::<u32>(scale);
    Ok((
        window.is_maximized().map_err(|e| e.to_string())?,
        window.is_minimized().map_err(|e| e.to_string())?,
        window.is_decorated().map_err(|e| e.to_string())?,
        logical.width,
        logical.height,
        window.is_visible().map_err(|e| e.to_string())?,
        window.app_handle().config().identifier.clone(),
        std::process::id(),
    ))
}

#[tauri::command]
fn smoke_resize(window: WebviewWindow) -> Result<(), String> {
    window
        .set_size(tauri::LogicalSize::new(1136.0, 792.0))
        .map_err(|e| e.to_string())?;
    window
        .set_position(tauri::LogicalPosition::new(72.0, 64.0))
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn smoke_unminimize(window: WebviewWindow) -> Result<(), String> {
    window.unminimize().map_err(|e| e.to_string())
}

#[tauri::command]
fn smoke_finish(report: String, state: tauri::State<'_, Report>) {
    *state.0.lock().unwrap() = Some(report);
}

#[tauri::command]
fn smoke_job_processes(app: tauri::AppHandle) -> Result<u32, String> {
    crate::runtime::job_processes(&app)
}

#[tauri::command]
fn smoke_job_process_images(app: tauri::AppHandle) -> Result<Vec<String>, String> {
    crate::runtime::job_process_images(&app)
}

#[tauri::command]
fn smoke_project_path(app: tauri::AppHandle) -> Result<String, String> {
    let path = app
        .path()
        .app_local_data_dir()
        .map_err(|e| e.to_string())?
        .join(format!("smoke-project-测试-{}", std::process::id()));
    std::fs::create_dir_all(&path).map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().into_owned())
}

#[tauri::command]
async fn smoke_notice(app: tauri::AppHandle) -> Result<bool, String> {
    for index in 0..32 {
        crate::desktop::task_event(&app, serde_json::json!({"unread":1,"notice":{"id":"synthetic-notice","title":format!("托盘提醒验收 {index}"),"kind":"completed","sessionId":"00000000-0000-4000-8000-000000000000"}}));
    }
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
    loop {
        if let Some(window) = app.get_webview_window("notice") { if window.is_visible().map_err(|e| e.to_string())? { return Ok(true); } }
        if std::time::Instant::now() >= deadline { return Err("Notice window did not appear".into()); }
        tauri::async_runtime::spawn_blocking(|| std::thread::sleep(std::time::Duration::from_millis(25))).await.map_err(|e| e.to_string())?;
    }
}

#[tauri::command]
fn smoke_notice_exists(app: tauri::AppHandle) -> bool { app.get_webview_window("notice").is_some() }

#[tauri::command]
fn smoke_diagnostics(app: tauri::AppHandle) -> Result<serde_json::Value, String> {
    let file = app.path().app_local_data_dir().map_err(|e| e.to_string())?.join("renderer-errors.json");
    serde_json::from_slice(&std::fs::read(file).map_err(|e| e.to_string())?).map_err(|e| e.to_string())
}

pub fn configure(builder: tauri::Builder<tauri::Wry>) -> tauri::Builder<tauri::Wry> {
    builder
        .manage(Report::default())
        .invoke_handler(tauri::generate_handler![
            smoke_phase,
            smoke_notice,
            smoke_notice_exists,
            smoke_diagnostics,
            smoke_probe,
            smoke_resize,
            smoke_unminimize,
            smoke_finish,
            smoke_job_processes,
            smoke_job_process_images,
            smoke_project_path,
            crate::runtime::runtime_request,
            crate::runtime::profile_backup,
            crate::desktop::desktop_action,
            crate::updates::update_action
        ])
        .on_page_load(|window, payload| {
            if std::env::var("AGENT_STUDIO_SMOKE_PHASE").as_deref() == Ok("inspect") { return; }
            if window.label() == "main" && payload.event() == tauri::webview::PageLoadEvent::Finished {
                window
                    .eval(include_str!("../../tests/native-smoke.js"))
                    .expect("Could not start the native integration test");
            }
        })
}

pub fn on_event(app: &tauri::AppHandle, event: &tauri::RunEvent) {
    if matches!(event, tauri::RunEvent::Exit) {
        let path = std::env::var_os("AGENT_STUDIO_SMOKE_REPORT")
            .expect("A smoke build requires AGENT_STUDIO_SMOKE_REPORT");
        let state = app.state::<Report>();
        let report = state.0.lock().unwrap();
        std::fs::write(
            path,
            report
                .as_deref()
                .unwrap_or(r#"{"ok":false,"error":"Window exited before completing the test"}"#),
        )
        .expect("Could not write the integration report");
    }
}
