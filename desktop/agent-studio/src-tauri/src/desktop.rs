use serde_json::{Value, json};
use std::sync::{Mutex, atomic::{AtomicBool, AtomicU64, Ordering}};
use tauri::{Emitter, Manager, WebviewUrl, WebviewWindowBuilder, menu::{Menu, MenuItem}, tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent}};

pub struct DesktopState {
    background: AtomicBool,
    reminders: AtomicBool,
    output_root: Mutex<String>,
    theme: Mutex<String>,
    quitting: AtomicBool,
    notice_generation: AtomicU64,
    notice: Mutex<Option<Value>>,
    notice_worker: AtomicBool,
    diagnostics: Mutex<()>,
    preferences_write: Mutex<()>,
}

const THEME_CHOICES: [&str; 3] = ["light", "dark", "system"];

// The webview paints its first frame only after boot; the window background
// must already match the saved theme or dark users see a white flash.
fn apply_window_background(window: &tauri::WebviewWindow, theme: &str) {
    let dark = match theme {
        "dark" => true,
        "system" => window.theme().map(|value| value == tauri::Theme::Dark).unwrap_or(false),
        _ => false,
    };
    let color = if dark {
        tauri::window::Color(0x1b, 0x1c, 0x1d, 0xff)
    } else {
        tauri::window::Color(0xf6, 0xf7, 0xf4, 0xff)
    };
    let _ = window.set_background_color(Some(color));
}

fn valid_output_root(value: &str) -> bool {
    let path = std::path::Path::new(value);
    path.is_absolute() && path.is_dir() && value.chars().count() <= 240
}

fn default_output_root(app: &tauri::AppHandle) -> String {
    if let Ok(root) = std::env::var("ZETTRA_OUTPUT_ROOT") {
        if valid_output_root(&root) { return root; }
    }
    let base = app.path().document_dir().ok().or_else(|| app.path().home_dir().ok())
        .unwrap_or_else(|| std::path::PathBuf::from(std::env::var("USERPROFILE").unwrap_or_default()));
    base.join("Zettra").to_string_lossy().into_owned()
}

fn sanitize_task_name(raw: &str) -> String {
    let collapsed: String = raw.chars().filter(|c| !c.is_control())
        .map(|c| if matches!(c, '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|') { '-' } else { c })
        .collect::<String>().split_whitespace().collect::<Vec<_>>().join(" ");
    let mut cleaned: String = collapsed.chars().take(40).collect();
    cleaned = cleaned.trim_end_matches(['-', '.', ' ']).to_string();
    if cleaned.is_empty() { "并行任务".into() } else { cleaned }
}

#[cfg(windows)]
fn local_date_string() -> String {
    // Local calendar date via the Win32 API, so deliverable folders keep the
    // user's timezone without adding a date library.
    let mut time: windows_sys::Win32::Foundation::SYSTEMTIME = unsafe { std::mem::zeroed() };
    unsafe { windows_sys::Win32::System::SystemInformation::GetLocalTime(&mut time) };
    format!("{:04}-{:02}-{:02}", time.wYear, time.wMonth, time.wDay)
}

#[cfg(not(windows))]
fn local_date_string() -> String {
    let days = (std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_secs() / 86400) as i64;
    let shifted = days + 719468;
    let era = shifted.div_euclid(146097);
    let doe = shifted.rem_euclid(146097);
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = yoe + era * 400;
    let d = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * d + 2) / 153;
    format!("{:04}-{:02}-{:02}", y + i64::from(mp < 10), mp + if mp < 10 { 3 } else { -9 }, d - (153 * mp + 2) / 5 + 1)
}

fn preferences(app: &tauri::AppHandle) -> Value {
    let state = app.state::<DesktopState>();
    let output_root = state.output_root.lock().map(|value| value.clone()).unwrap_or_default();
    let theme = state.theme.lock().map(|value| value.clone()).unwrap_or_else(|_| String::from("light"));
    json!({"background": state.background.load(Ordering::SeqCst), "reminders": state.reminders.load(Ordering::SeqCst), "outputRoot": output_root, "theme": theme})
}

pub fn show(app: &tauri::AppHandle) {
    if app.try_state::<DesktopState>().is_some_and(|state| state.quitting.load(Ordering::SeqCst)) { return; }
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
        let _ = window.eval("window.AgentStudioRuntime?.checkIdle(true)");
    }
}

pub fn setup(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    crate::updates::setup(app)?;
    let file = app.path().app_local_data_dir()?.join("desktop-preferences.json");
    let saved: Value = std::fs::read(file).ok().and_then(|data| serde_json::from_slice(&data).ok()).unwrap_or(Value::Null);
    let output_root = saved["outputRoot"].as_str().map(str::to_string).filter(|value| valid_output_root(value))
        .unwrap_or_else(|| {
            // The default output root must exist, or the first preferences
            // round-trip would fail its own validation.
            let root = default_output_root(app.handle());
            let _ = std::fs::create_dir_all(&root);
            root
        });
    app.manage(DesktopState {
        background: AtomicBool::new(saved["background"].as_bool().unwrap_or(true)),
        reminders: AtomicBool::new(saved["reminders"].as_bool().unwrap_or(true)),
        output_root: Mutex::new(output_root),
        theme: Mutex::new(saved["theme"].as_str().filter(|value| THEME_CHOICES.contains(value)).unwrap_or("light").to_string()),
        quitting: AtomicBool::new(false), notice_generation: AtomicU64::new(0), notice: Mutex::new(None), notice_worker: AtomicBool::new(false), diagnostics: Mutex::new(()), preferences_write: Mutex::new(()),
    });
    let show_item = MenuItem::with_id(app, "show", "打开 Zettra", true, None::<&str>)?;
    let exit = MenuItem::with_id(app, "exit", "彻底退出（停止引擎）", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show_item, &exit])?;
    let mut builder = TrayIconBuilder::with_id("studio").menu(&menu).tooltip("Zettra · 后台运行").show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "show" => show(app),
            "exit" => quit(app), _ => {},
        })
        .on_tray_icon_event(|tray, event| {
            if matches!(event, TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. }) { show(tray.app_handle()); }
        });
    if let Some(icon) = app.default_window_icon() { builder = builder.icon(icon.clone()); }
    builder.build(app)?;
    let handle = app.handle().clone();
    if let Some(main) = app.get_webview_window("main") {
        let theme = app.state::<DesktopState>().theme.lock().map(|value| value.clone()).unwrap_or_default();
        apply_window_background(&main, &theme);
        main.on_window_event(move |event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let state = handle.state::<DesktopState>();
                if state.quitting.load(Ordering::SeqCst) { return; }
                if state.background.load(Ordering::SeqCst) {
                    let app = handle.clone();
                    std::thread::spawn(move || {
                        if let Some(window) = app.get_webview_window("main") {
                            if window.hide().is_ok() {
                                let _ = window.eval("window.AgentStudioRuntime?.checkIdle()");
                                return;
                            }
                        }
                        quit(&app);
                    });
                } else {
                    quit(&handle);
                }
            }
        });
    }
    let idle_app = app.handle().clone();
    // Hidden WebView timers can be suspended; keep the UI's existing owner/proof path.
    std::thread::spawn(move || loop {
        std::thread::sleep(std::time::Duration::from_secs(10));
        if idle_app.state::<DesktopState>().quitting.load(Ordering::SeqCst) { break; }
        let Some(window) = idle_app.get_webview_window("main") else { break; };
        if matches!(window.is_visible(), Ok(false)) || matches!(window.is_minimized(), Ok(true)) {
            let _ = window.eval("window.AgentStudioRuntime?.checkIdle()");
        }
    });
    // Launch warm-up: the window renders at once while the bundled local engine
    // boots in the background. Retries cover a webview that isn't interactive
    // yet and respect an explicit stop or another runtime operation.
    if !std::env::args().any(|arg| arg == "--verification-stdio") {
        let warm_app = app.handle().clone();
        std::thread::spawn(move || {
            for delay_ms in [300u64, 900, 2400, 5000] {
                std::thread::sleep(std::time::Duration::from_millis(delay_ms));
                if warm_app.state::<DesktopState>().quitting.load(Ordering::SeqCst) { break; }
                let Some(window) = warm_app.get_webview_window("main") else { break; };
                if !window.is_visible().unwrap_or(false) || window.is_minimized().unwrap_or(true) { continue; }
                let _ = window.eval("if (window.AgentStudioRuntime?.canDiscoverAgents) window.AgentStudioRuntime.ensureReady({ automatic: true }).catch(() => {})");
            }
        });
    }
    Ok(())
}

pub fn quit(app: &tauri::AppHandle) {
    if let Some(state) = app.try_state::<DesktopState>() {
        if state.quitting.swap(true, Ordering::SeqCst) { return; }
    }
    crate::runtime::begin_shutdown(app);
    let app = app.clone();
    std::thread::spawn(move || {
        // The event loop must remain available while an owned pipe or job drains.
        let (done, completion) = std::sync::mpsc::channel();
        let cleanup_app = app.clone();
        std::thread::spawn(move || {
            if let Some(window) = cleanup_app.get_webview_window("main") {
                let _ = window.hide();
            }
            crate::runtime::shutdown(&cleanup_app);
            let _ = done.send(());
        });
        // A blocked holder cannot keep the GUI alive indefinitely. The Windows job
        // is kill-on-close and cannot be inherited by another desktop instance.
        let _ = completion.recv_timeout(std::time::Duration::from_secs(25));
        app.exit(0);
    });
}

pub fn task_event(app: &tauri::AppHandle, event: Value) {
    let count = event["unread"].as_u64().unwrap_or(0).min(100);
    if let Some(tray) = app.tray_by_id("studio") {
        let text = if count > 0 { format!("Zettra · {} 条任务提醒", count) } else { "Zettra · 后台运行".into() };
        let _ = tray.set_tooltip(Some(text));
    }
    let _ = app.emit_to("main", "desktop:notices", &event);
    let notice = &event["notice"];
    if !["completed", "failed", "permission"].contains(&notice["kind"].as_str().unwrap_or("")) { return; }
    if notice["title"].as_str().is_none_or(|s| s.chars().count() > 200) || notice["sessionId"].as_str().is_none_or(|s| s.len() > 100) { return; }
    present_notice(app, notice.clone(), count);
}

pub(crate) fn notify_update(app: &tauri::AppHandle, version: &str) -> bool {
    present_notice(app, json!({"kind":"update","title":format!("Zettra v{version} 可用")}), 0)
}

fn present_notice(app: &tauri::AppHandle, notice: Value, count: u64) -> bool {
    let Some(state) = app.try_state::<DesktopState>() else { return false; };
    let is_update = notice["kind"] == "update";
    if state.quitting.load(Ordering::SeqCst) || !is_update && !state.reminders.load(Ordering::SeqCst) { return false; }
    let Ok(mut current) = state.notice.lock() else { return false; };
    if is_update && current.as_ref().is_some_and(|item| item["kind"] != "update")
        && (state.notice_worker.load(Ordering::SeqCst)
            || app.get_webview_window("notice").is_some_and(|window| window.is_visible().unwrap_or(false)))
    { return false; }
    *current = Some(notice);
    state.notice_generation.fetch_add(1, Ordering::SeqCst);
    drop(current);
    if state.notice_worker.swap(true, Ordering::SeqCst) { return true; }
    let app = app.clone();
    // WebView2 window creation deadlocks in synchronous commands/event handlers.
    std::thread::spawn(move || {
    let state = app.state::<DesktopState>();
    loop {
    let ticket = state.notice_generation.load(Ordering::SeqCst);
    let notice = state.notice.lock().ok().and_then(|value| value.clone());
    let Some(notice) = notice else { state.notice_worker.store(false, Ordering::SeqCst); break; };
    if state.quitting.load(Ordering::SeqCst) || (notice["kind"] != "update" && !state.reminders.load(Ordering::SeqCst)) { state.notice_worker.store(false, Ordering::SeqCst); break; }
    let window = app.get_webview_window("notice").map(Ok).unwrap_or_else(|| {
        let mut builder = WebviewWindowBuilder::new(&app, "notice", WebviewUrl::App("notice.html".into()))
            .title("Zettra 提醒").inner_size(360.0, 142.0).decorations(false).resizable(false)
            .always_on_top(true).skip_taskbar(true).focused(false).visible(false);
        // WebViews sharing one data folder must use matching environment options.
        if let Some(args) = app.config().app.windows.iter().find(|window| window.label == "main").and_then(|window| window.additional_browser_args.as_deref()) {
            builder = builder.additional_browser_args(args);
        }
        builder.build()
    });
    if let Ok(window) = window {
        if let Ok(Some(monitor)) = window.current_monitor() {
            let area = monitor.work_area();
            let scale = monitor.scale_factor();
            let x = (area.position.x as f64 + area.size.width as f64) / scale - 378.0;
            let y = (area.position.y as f64 + area.size.height as f64) / scale - 160.0;
            let _ = window.set_position(tauri::LogicalPosition::new(x, y));
        }
        let _ = window.emit("desktop:notice", &notice);
        let _ = window.show();
        let app = app.clone();
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_secs(9));
            if let Some(state) = app.try_state::<DesktopState>() {
                if state.notice_generation.load(Ordering::SeqCst) == ticket {
                    if let Some(window) = app.get_webview_window("notice") { let _ = window.hide(); }
                }
            }
        });
    } else if notice["kind"] != "update" {
        let _ = app.emit_to("main", "desktop:notices", json!({"unread":count,"error":"桌面提醒窗口无法显示，任务结果仍保存在任务提醒中。"}));
    }
    state.notice_worker.store(false, Ordering::SeqCst);
    if state.notice_generation.load(Ordering::SeqCst) != ticket && !state.notice_worker.swap(true, Ordering::SeqCst) { continue; }
    break;
    }
    });
    true
}

#[tauri::command]
pub async fn desktop_action(app: tauri::AppHandle, action: String, payload: Option<Value>) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || desktop_action_blocking(app, action, payload)).await.map_err(|error| error.to_string())?
}

fn desktop_action_blocking(app: tauri::AppHandle, action: String, payload: Option<Value>) -> Result<Value, String> {
    match action.as_str() {
        #[cfg(feature = "smoke-test")]
        "smokeDelay" => { std::thread::sleep(std::time::Duration::from_millis(800)); Ok(Value::Null) },
        #[cfg(windows)]
        "openMagpieProviders" => {
            let input = payload.ok_or("缺少 Magpie 网关地址")?;
            let gateway = input.get("gateway").and_then(Value::as_str).ok_or("缺少 Magpie 网关地址")?;
            crate::magpie::open_providers(gateway)?;
            Ok(Value::Null)
        },
        "rendererError" => {
            let input = payload.ok_or("缺少诊断位置")?;
            if input.as_object().is_none_or(|obj| obj.len() != 4)
                || !["error", "rejection"].contains(&input["kind"].as_str().unwrap_or(""))
                || !["unknown","app.js","desktop.js","runtime-ui.js","commands-ui.js","attachments-ui.js","message-renderer.js","collaboration-ui.js","review-ui.js","parallel-ui.js","project-context-ui.js","notice.js","diagnostics.js","marked.js","dompurify.js"].contains(&input["file"].as_str().unwrap_or(""))
                || input["line"].as_u64().is_none_or(|n| n > 1000000) || input["column"].as_u64().is_none_or(|n| n > 1000000) { return Err("无效的诊断位置".into()); }
            let state = app.state::<DesktopState>();
            let _guard = state.diagnostics.lock().map_err(|_| "诊断状态不可用")?;
            let folder = app.path().app_local_data_dir().map_err(|e| e.to_string())?;
            std::fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
            let file = folder.join("renderer-errors.json");
            let mut rows: Vec<Value> = std::fs::read(&file).ok().filter(|bytes| bytes.len() <= 16384).and_then(|bytes| serde_json::from_slice(&bytes).ok()).unwrap_or_default();
            rows.push(json!({"version":app.package_info().version.to_string(),"at":std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_secs(),"location":input}));
            if rows.len() > 32 { rows.drain(..rows.len()-32); }
            std::fs::write(file, serde_json::to_vec(&rows).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
            Ok(Value::Null)
        },
        "openLicenses" => {
            let folder = match payload.as_ref().and_then(Value::as_str) {
                Some("notices") => "notices",
                Some("runtime") => "runtime",
                _ => return Err("无效的许可目录".into()),
            };
            let path = app.path().resource_dir().map_err(|e| e.to_string())?.join(folder);
            if !path.is_dir() { return Err("许可目录不可用".into()); }
            std::process::Command::new("explorer").arg(path).spawn().map_err(|e| e.to_string())?;
            Ok(Value::Null)
        },
        // A directory argument keeps Explorer away from its /select syntax.
        "revealPath" => {
            let input = payload.ok_or("缺少路径")?;
            let raw = input.get("path").and_then(|v| v.as_str()).ok_or("缺少路径")?.to_string();
            let path = std::path::Path::new(&raw);
            if !path.is_dir() { return Err("目录不存在".into()); }
            std::process::Command::new("explorer").arg(&raw).spawn().map_err(|e| e.to_string())?;
            Ok(Value::Null)
        },
        // Publish an accepted parallel-task delivery into the user's standardized
        // output root (<root>\deliverables\<date>-<task>). The source must live
        // inside the engine's desktop-worktrees so arbitrary folders cannot be
        // copied, and an existing target folder is never overwritten.
        "publishDeliverable" => {
            let input = payload.ok_or("缺少交付参数")?;
            let source_raw = input.get("source").and_then(|value| value.as_str()).ok_or("缺少交付来源")?;
            let task = input.get("taskName").and_then(|value| value.as_str()).unwrap_or("");
            let root = app.state::<DesktopState>().output_root.lock().map(|value| value.clone()).map_err(|_| "设置状态不可用")?;
            if !valid_output_root(&root) { return Err("产出根目录不可用，请在设置中重新保存".into()); }
            let worktrees = app.path().app_local_data_dir().map_err(|e| e.to_string())?.join("engine").join("desktop-worktrees");
            let source = std::path::Path::new(source_raw).canonicalize().map_err(|_| "交付目录不存在".to_string())?;
            let boundary = worktrees.canonicalize().unwrap_or(worktrees);
            if source == boundary || !source.starts_with(&boundary) { return Err("交付来源不在任务工作区内".into()); }
            let date = local_date_string();
            let name = sanitize_task_name(task);
            let deliverables = std::path::Path::new(&root).join("deliverables");
            let mut target = deliverables.join(format!("{date}-{name}"));
            let mut serial = 1;
            while target.exists() { serial += 1; target = deliverables.join(format!("{date}-{name}-{serial}")); }
            std::fs::create_dir_all(&target).map_err(|e| e.to_string())?;
            for entry in std::fs::read_dir(&source).map_err(|e| e.to_string())?.flatten() {
                let path = entry.path();
                if path.is_file() { if let Some(file) = path.file_name() { std::fs::copy(&path, target.join(file)).map_err(|e| e.to_string())?; } }
            }
            Ok(json!({"path": target.to_string_lossy().into_owned()}))
        },
        "preferences" => Ok(preferences(&app)),
        "visibility" => {
            let window = app.get_webview_window("main").ok_or("主窗口不可用")?;
            let visible = window.is_visible().map_err(|e| e.to_string())? && !window.is_minimized().map_err(|e| e.to_string())?;
            if app.config().identifier.ends_with(".verification") {
                if let Ok(root) = app.path().app_local_data_dir() {
                    let read = |key: &str| payload.as_ref().and_then(|v| v.get(key)).and_then(Value::as_bool);
                    let hidden_ms = payload.as_ref().and_then(|v| v.get("hiddenForMs")).and_then(Value::as_u64);
                    let _ = std::fs::write(root.join("engine/idle-window.json"), json!({"visible":visible,"working":read("working"),"connecting":read("connecting"),"recycling":read("recycling"),"hiddenForMs":hidden_ms,"at":std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_millis()}).to_string());
                }
            }
            Ok(json!({"visible":visible,"automaticAgentDiscovery":!cfg!(feature = "smoke-test") && !app.config().identifier.ends_with(".verification")}))
        },
        "setPreferences" => {
            let state = app.state::<DesktopState>();
            let _guard = state.preferences_write.lock().map_err(|_| "设置状态不可用")?;
            let input = payload.ok_or("缺少设置")?;
            let background = input["background"].as_bool().ok_or("无效的后台设置")?;
            let reminders = input["reminders"].as_bool().ok_or("无效的提醒设置")?;
            let raw_root = input["outputRoot"].as_str().map(|value| value.trim().trim_end_matches(['\\', '/']).to_string()).unwrap_or_default();
            let output_root = if raw_root.is_empty() {
                state.output_root.lock().map(|value| value.clone()).map_err(|_| "设置状态不可用")?
            } else if valid_output_root(&raw_root) { raw_root } else { return Err("产出根目录必须是已存在的绝对路径（240 字符以内）".into()); };
            let theme = input["theme"].as_str().filter(|value| THEME_CHOICES.contains(value)).map(str::to_string)
                .unwrap_or_else(|| state.theme.lock().map(|value| value.clone()).unwrap_or_else(|_| String::from("light")));
            let folder = app.path().app_local_data_dir().map_err(|e| e.to_string())?;
            std::fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
            let temporary = folder.join("desktop-preferences.tmp");
            std::fs::write(&temporary, json!({"background":background,"reminders":reminders,"outputRoot":output_root,"theme":theme}).to_string()).map_err(|e| e.to_string())?;
            std::fs::rename(temporary, folder.join("desktop-preferences.json")).map_err(|e| e.to_string())?;
            state.background.store(background, Ordering::SeqCst);
            state.reminders.store(reminders, Ordering::SeqCst);
            if let Ok(mut current) = state.output_root.lock() { *current = output_root; }
            if let Ok(mut current) = state.theme.lock() { *current = theme.clone(); }
            if let Some(window) = app.get_webview_window("main") { apply_window_background(&window, &theme); }
            Ok(preferences(&app))
        },
        "show" => { show(&app); Ok(Value::Null) },
        "exit" => { quit(&app); Ok(Value::Null) },
        "notice" => Ok(app.state::<DesktopState>().notice.lock().map_err(|_| "提醒状态不可用")?.clone().unwrap_or(Value::Null)),
        "dismissNotice" => { if let Some(window) = app.get_webview_window("notice") { let _ = window.hide(); } Ok(Value::Null) },
        "openNotice" => {
            let notice = app.state::<DesktopState>().notice.lock().map_err(|_| "提醒状态不可用")?.clone();
            if let Some(notice) = notice { show(&app); let _ = app.emit_to("main", "desktop:open-notice", notice); }
            if let Some(window) = app.get_webview_window("notice") { let _ = window.hide(); }
            Ok(Value::Null)
        },
        _ => Err("不支持的桌面操作".into()),
    }
}
