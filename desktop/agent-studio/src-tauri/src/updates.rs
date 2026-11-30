use serde_json::{Value, json};
use std::{
    io::Write,
    sync::{
        Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};
use tauri::{Emitter, Manager};
use tauri_plugin_updater::{Update, UpdaterExt};

#[derive(Default)]
struct Settings {
    endpoint: String,
    automatic: bool,
    last_check: Option<Instant>,
    phase: String,
    message: String,
    available: Option<Update>,
    downloaded: Option<Vec<u8>>,
}

#[derive(Default)]
pub struct Updates {
    state: Mutex<Settings>,
    busy: AtomicBool,
}

struct Busy<'a>(&'a AtomicBool);
impl Drop for Busy<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

fn endpoint(value: &str) -> Result<String, String> {
    let value = value.trim();
    if value.is_empty() {
        return Ok(String::new());
    }
    let url = tauri::Url::parse(value).map_err(|_| "请输入有效的更新源地址")?;
    let loopback = cfg!(feature = "smoke-test")
        && url.scheme() == "http"
        && ["127.0.0.1", "localhost", "[::1]"].contains(&url.host_str().unwrap_or(""));
    if value.len() > 2048
        || !(url.scheme() == "https" || loopback)
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
    {
        return Err("更新源须使用 HTTPS，且地址中不能包含登录信息或片段".into());
    }
    Ok(value.to_string())
}

fn snapshot(app: &tauri::AppHandle) -> Result<Value, String> {
    let updates = app.state::<Updates>();
    let state = updates.state.lock().map_err(|_| "更新状态不可用")?;
    Ok(json!({
        "endpoint": state.endpoint, "automatic": state.automatic,
        "phase": state.phase, "message": state.message, "busy": updates.busy.load(Ordering::SeqCst),
        "currentVersion": app.package_info().version.to_string(),
        "available": state.available.as_ref().map(|update| json!({
            "version": update.version,
            "notes": update.body.as_deref().unwrap_or("").chars().take(8000).collect::<String>()
        })),
        "downloaded": state.downloaded.is_some()
    }))
}

fn publish(app: &tauri::AppHandle) {
    if let Ok(value) = snapshot(app) {
        let _ = app.emit_to("main", "zettra:update", value);
    }
}

pub fn setup(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let file = app.path().app_local_data_dir()?.join("updates.json");
    let saved: Value = std::fs::read(file)
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or(Value::Null);
    let source = saved["endpoint"]
        .as_str()
        .and_then(|value| endpoint(value).ok())
        .unwrap_or_default();
    app.manage(Updates {
        state: Mutex::new(Settings {
            endpoint: source,
            automatic: saved["automatic"].as_bool().unwrap_or(true),
            phase: "idle".into(),
            ..Default::default()
        }),
        busy: AtomicBool::new(false),
    });
    let handle = app.handle().clone();
    std::thread::spawn(move || {
        loop {
            std::thread::sleep(Duration::from_secs(60));
            let due = {
                let updates = handle.state::<Updates>();
                let state = match updates.state.lock() {
                    Ok(state) => state,
                    Err(_) => break,
                };
                state.automatic
                    && !state.endpoint.is_empty()
                    && state
                        .last_check
                        .is_none_or(|last| last.elapsed() >= Duration::from_secs(6 * 3600))
            };
            if due {
                let _ = tauri::async_runtime::block_on(update_action(
                    handle.clone(),
                    "check".into(),
                    None,
                ));
            }
        }
    });
    Ok(())
}

#[tauri::command]
pub async fn update_action(
    app: tauri::AppHandle,
    action: String,
    payload: Option<Value>,
) -> Result<Value, String> {
    if action == "status" {
        return snapshot(&app);
    }
    if !["configure", "check", "install"].contains(&action.as_str()) {
        return Err("不支持的更新操作".into());
    }
    let updates = app.state::<Updates>();
    if updates.busy.swap(true, Ordering::SeqCst) {
        return Err("已有更新操作正在进行".into());
    }
    let busy = Busy(&updates.busy);
    let result = perform(&app, &action, payload).await;
    if let Err(error) = &result {
        if let Ok(mut state) = updates.state.lock() {
            state.phase = "error".into();
            state.message = error.clone();
        }
    }
    drop(busy);
    publish(&app);
    result?;
    snapshot(&app)
}

async fn perform(
    app: &tauri::AppHandle,
    action: &str,
    payload: Option<Value>,
) -> Result<(), String> {
    let updates = app.state::<Updates>();
    if action == "configure" {
        let value = payload.ok_or("缺少更新设置")?;
        let fields = value.as_object().ok_or("更新设置格式无效")?;
        if fields.len() != 2 {
            return Err("更新设置格式无效".into());
        }
        let source = endpoint(value["endpoint"].as_str().ok_or("缺少更新源")?)?;
        let automatic = value["automatic"].as_bool().ok_or("无效的自动检查设置")?;
        let root = app.path().app_local_data_dir().map_err(|e| e.to_string())?;
        std::fs::create_dir_all(&root).map_err(|e| e.to_string())?;
        let temporary = root.join("updates.pending");
        let mut file = std::fs::File::create(&temporary).map_err(|e| e.to_string())?;
        file.write_all(
            json!({"endpoint":source,"automatic":automatic})
                .to_string()
                .as_bytes(),
        )
        .map_err(|e| e.to_string())?;
        file.sync_all().map_err(|e| e.to_string())?;
        drop(file);
        std::fs::rename(temporary, root.join("updates.json")).map_err(|e| e.to_string())?;
        let mut state = updates.state.lock().map_err(|_| "更新状态不可用")?;
        *state = Settings {
            endpoint: source,
            automatic,
            phase: "idle".into(),
            message: "更新设置已保存".into(),
            ..Default::default()
        };
        return Ok(());
    }
    if payload.as_ref().is_some_and(|value| !value.is_null()) {
        return Err("检查和安装只使用已保存的更新设置".into());
    }
    if action == "check" {
        let source = {
            let mut state = updates.state.lock().map_err(|_| "更新状态不可用")?;
            if state.endpoint.is_empty() {
                return Err("请先设置发布方提供的 HTTPS 更新源".into());
            }
            state.last_check = Some(Instant::now());
            state.available = None;
            state.downloaded = None;
            state.phase = "checking".into();
            state.message = "正在检查更新…".into();
            state.endpoint.clone()
        };
        publish(app);
        let executable = std::env::current_exe().map_err(|e| e.to_string())?;
        let directory = executable.parent().ok_or("当前程序目录不可用")?;
        let builder = app
            .updater_builder()
            .endpoints(vec![tauri::Url::parse(&source).map_err(|e| e.to_string())?])
            .map_err(|e| e.to_string())?
            .installer_arg(format!("/D={}", directory.display()))
            .timeout(Duration::from_secs(30));
        let mut available = builder
            .build()
            .map_err(|e| e.to_string())?
            .check()
            .await
            .map_err(|e| e.to_string())?;
        if let Some(update) = &mut available {
            endpoint(update.download_url.as_str())
                .map_err(|_| "更新安装包须从有效的 HTTPS 地址下载")?;
            update.timeout = Some(Duration::from_secs(300));
        }
        let mut state = updates.state.lock().map_err(|_| "更新状态不可用")?;
        state.message = if available.is_some() {
            "发现新版本，可下载并安装".into()
        } else {
            "已是最新版本".into()
        };
        state.phase = if available.is_some() {
            "available".into()
        } else {
            "current".into()
        };
        state.available = available;
        return Ok(());
    }
    let (update, downloaded) = {
        let mut state = updates.state.lock().map_err(|_| "更新状态不可用")?;
        let update = state
            .available
            .clone()
            .ok_or("请先检查并确认有可用的新版本")?;
        state.phase = "downloading".into();
        state.message = "正在下载并校验更新…".into();
        (update, state.downloaded.take())
    };
    publish(app);
    let bytes = match downloaded {
        Some(bytes) => bytes,
        None => update
            .download(|_, _| {}, || {})
            .await
            .map_err(|e| e.to_string())?,
    };
    let stopped = crate::runtime::runtime_request(app.clone(), "idleStop".into(), None).await;
    if !matches!(stopped, Ok(ref status) if status["state"] == "stopped" && status["warning"].is_null())
    {
        let mut state = updates.state.lock().map_err(|_| "更新状态不可用")?;
        state.downloaded = Some(bytes);
        return Err("更新包已校验。请结束当前工作并停止引擎后，再安装更新".into());
    }
    {
        let mut state = updates.state.lock().map_err(|_| "更新状态不可用")?;
        state.phase = "installing".into();
        state.message = "正在启动安装器…".into();
    }
    publish(app);
    crate::runtime::install_update(app, &update, &bytes)
}
