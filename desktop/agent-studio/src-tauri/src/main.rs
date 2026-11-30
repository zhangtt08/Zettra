#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod runtime;
mod desktop;
mod updates;
#[cfg(windows)]
mod magpie;
#[cfg(not(feature = "smoke-test"))]
use tauri::Manager;
#[cfg(feature = "smoke-test")]
mod smoke;

fn main() {
    #[cfg(windows)]
    if let Some(identity) = std::env::args().nth(2).filter(|_| std::env::args().nth(1).as_deref() == Some("--probe-owned-job")) {
        std::process::exit(if runtime::owned_job_gone(&identity) { 0 } else { 1 });
    }
    let verification = std::env::args().any(|arg| arg == "--verification-stdio");
    let mut context = tauri::generate_context!();
    if verification {
        if std::env::args().any(|arg| arg == "--idle-verification") {
            context.config_mut().identifier.push_str(".idle");
        }
        if std::env::args().any(|arg| arg == "--backup-verification") {
            context.config_mut().identifier.push_str(".backup");
        }
        context.config_mut().identifier.push_str(".verification");
        for window in &mut context.config_mut().app.windows {
            window.visible = false;
        }
    }
    let builder = tauri::Builder::default().plugin(tauri_plugin_updater::Builder::new().build()).plugin(tauri_plugin_single_instance::init(|app, _, _| desktop::show(app))).setup(desktop::setup).plugin(
        tauri_plugin_window_state::Builder::default()
            .with_state_flags(
                tauri_plugin_window_state::StateFlags::SIZE
                    | tauri_plugin_window_state::StateFlags::POSITION
                    | tauri_plugin_window_state::StateFlags::MAXIMIZED,
            )
            .build(),
    );

    #[cfg(feature = "smoke-test")]
    let builder = smoke::configure(builder);

    #[cfg(not(feature = "smoke-test"))]
    let builder = builder.invoke_handler(tauri::generate_handler![runtime::runtime_request, runtime::profile_backup, desktop::desktop_action, updates::update_action]);
    let app = builder
        .manage(runtime::RuntimeHost::default())
        .build(context)
        .expect("Zettra could not start");
    // An opt-in verifier owns stdin; Explorer launches keep their normal lifetime.
    #[cfg(not(feature = "smoke-test"))]
    if verification {
        let handle = app.handle().clone();
        std::thread::spawn(move || {
            use std::io::{BufRead, Read};
            let limit = if std::env::args().any(|arg| arg == "--backup-verification") { 65536 } else { 1024 };
            let mut input = std::io::BufReader::new(std::io::stdin().lock().take(limit));
            let mut line = String::new();
            while input.read_line(&mut line).unwrap_or(0) != 0 {
                match line.trim() {
                    command if command.starts_with("agent-studio:backup ") && std::env::args().any(|arg| arg == "--backup-verification") => {
                        let Ok(envelope) = serde_json::from_str::<serde_json::Value>(&command[20..]) else { line.clear(); continue; };
                        let Some(id) = envelope["id"].as_str().filter(|id| id.len() <= 36).map(str::to_string) else { line.clear(); continue; };
                        let request = envelope["request"].clone();
                        let app = handle.clone();
                        tauri::async_runtime::spawn(async move {
                            let received_at = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_millis();
                            let result = runtime::profile_backup(app.clone(), request).await;
                            if let Ok(root) = app.path().app_local_data_dir() {
                                let _ = std::fs::write(root.join("backup-verification.json"), serde_json::json!({"id":id,"receivedAt":received_at,"result":result}).to_string());
                            }
                        });
                    }
                    "agent-studio:stop" => {
                        let app = handle.clone();
                        tauri::async_runtime::spawn(async move {
                            let received_at = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_millis();
                            let result = runtime::runtime_request(app.clone(), "stop".into(), None).await;
                            if let Ok(root) = app.path().app_local_data_dir() {
                                let _ = std::fs::write(root.join("stop-verification.json"), serde_json::json!({"receivedAt":received_at,"result":result}).to_string());
                            }
                        });
                    }
                    "agent-studio:start" => {
                        let app = handle.clone();
                        tauri::async_runtime::spawn(async move {
                            let received_at = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_millis();
                            let result = runtime::runtime_request(app.clone(), "start".into(), None).await;
                            if let Ok(root) = app.path().app_local_data_dir() {
                                let _ = std::fs::write(root.join("start-verification.json"), serde_json::json!({"receivedAt":received_at,"result":result}).to_string());
                            }
                        });
                    }
                    "agent-studio:ui-start" => {
                        if let Some(window) = handle.get_webview_window("main") {
                            let _ = window.eval("window.AgentStudioRuntime?.ensureReady().catch(()=>{})");
                        }
                    }
                    "agent-studio:recycle" => {
                        let app = handle.clone();
                        tauri::async_runtime::spawn(async move {
                            let received_at = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_millis();
                            let result = runtime::runtime_request(app.clone(), "idleStop".into(), None).await;
                            let stale_read = runtime::runtime_request(app.clone(), "chatList".into(), None).await;
                            let status = runtime::runtime_request(app.clone(), "status".into(), None).await;
                            if let Ok(root) = app.path().app_local_data_dir() {
                                let value = serde_json::json!({"receivedAt":received_at,"result":result,"staleRead":stale_read,"status":status});
                                let _ = std::fs::write(root.join("engine/idle-verification.json"), value.to_string());
                            }
                        });
                    }
                    "agent-studio:exit" => break,
                    // Unknown or blank lines must not end the verifier protocol thread;
                    // only agent-studio:exit may stop it before the final quit.
                    _ => { line.clear(); continue; }
                }
                line.clear();
            }
            desktop::quit(&handle);
        });
    }
    app.run(|_app, _event| {
        if let tauri::RunEvent::ExitRequested { api, code: None, .. } = &_event {
            api.prevent_exit();
            desktop::quit(_app);
        }
        #[cfg(feature = "smoke-test")]
        smoke::on_event(_app, &_event);
    });
}
