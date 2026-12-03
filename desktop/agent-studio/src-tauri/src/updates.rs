use semver::Version;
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

const RELEASES: &str = "https://github.com/zhangtt08/Zettra/releases";
const LATEST_RELEASE: &str = "https://api.github.com/repos/zhangtt08/Zettra/releases/latest";
const CHECK_INTERVAL: Duration = Duration::from_secs(6 * 3600);

#[derive(Debug, PartialEq)]
struct Release {
    tag: String,
    version: Version,
    notes: String,
    has_manifest: bool,
}

#[derive(Default)]
struct Settings {
    endpoint: String,
    automatic: bool,
    last_check: Option<Instant>,
    phase: String,
    message: String,
    release: Option<Release>,
    available: Option<Update>,
    downloaded: Option<Vec<u8>>,
}

#[derive(Default)]
pub struct Updates {
    state: Mutex<Settings>,
    busy: AtomicBool,
    last_notified: Mutex<String>,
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

fn parse_release(data: &Value, installed: &Version) -> Option<Release> {
    if data["draft"].as_bool() != Some(false) || data["prerelease"].as_bool() != Some(false) {
        return None;
    }
    let tag = data["tag_name"].as_str()?;
    let version = Version::parse(tag.strip_prefix('v').unwrap_or(tag)).ok()?;
    if !version.pre.is_empty() || !version.build.is_empty() || &version <= installed {
        return None;
    }
    Some(Release {
        tag: tag.into(),
        version,
        notes: data["body"]
            .as_str()
            .unwrap_or("")
            .chars()
            .take(8000)
            .collect(),
        has_manifest: data["assets"].as_array().is_some_and(|assets| {
            assets
                .iter()
                .any(|asset| asset["name"] == "latest.json" && asset["state"] == "uploaded")
        }),
    })
}

async fn query_release(url: &str, installed: &Version) -> Result<Option<Release>, String> {
    let unreachable = "暂时无法连接 GitHub，请稍后重试";
    if rustls::crypto::CryptoProvider::get_default().is_none() {
        let _ = rustls::crypto::ring::default_provider().install_default();
    }
    let client = reqwest::Client::builder()
        .user_agent("Zettra Desktop Updater")
        .timeout(Duration::from_secs(15))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| unreachable)?;
    let mut response = client
        .get(url)
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .map_err(|_| unreachable)?;
    if response.status() == reqwest::StatusCode::NOT_FOUND {
        return Ok(None);
    }
    if !response.status().is_success() {
        return Err(unreachable.into());
    }
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| unreachable)? {
        if body.len() + chunk.len() > 1024 * 1024 {
            return Err("GitHub 发布信息过大，请直接查看发布页".into());
        }
        body.extend_from_slice(&chunk);
    }
    let data = serde_json::from_slice(&body).map_err(|_| "GitHub 发布信息格式无效")?;
    Ok(parse_release(&data, installed))
}

async fn signed_update(app: &tauri::AppHandle, source: &str) -> Result<Option<Update>, String> {
    let executable = std::env::current_exe().map_err(|e| e.to_string())?;
    let directory = executable.parent().ok_or("当前程序目录不可用")?;
    let mut available = app
        .updater_builder()
        .endpoints(vec![tauri::Url::parse(source).map_err(|e| e.to_string())?])
        .map_err(|e| e.to_string())?
        .installer_arg(format!("/D={}", directory.display()))
        .timeout(Duration::from_secs(20))
        .build()
        .map_err(|e| e.to_string())?
        .check()
        .await
        .map_err(|e| e.to_string())?;
    if let Some(update) = &mut available {
        if update.signature.trim().is_empty() {
            return Err("更新清单缺少安装包签名".into());
        }
        endpoint(update.download_url.as_str())
            .map_err(|_| "更新安装包须从有效的 HTTPS 地址下载")?;
        update.timeout = Some(Duration::from_secs(300));
    }
    Ok(available)
}

fn snapshot(app: &tauri::AppHandle) -> Result<Value, String> {
    let updates = app.state::<Updates>();
    let state = updates.state.lock().map_err(|_| "更新状态不可用")?;
    let available = if let Some(release) = &state.release {
        Some(json!({
            "version": release.version.to_string(), "notes": release.notes,
            "installable": state.available.is_some(), "releasePage": true,
        }))
    } else {
        state.available.as_ref().map(|update| json!({
            "version": update.version, "installable": true, "releasePage": false,
            "notes": update.body.as_deref().unwrap_or("").chars().take(8000).collect::<String>(),
        }))
    };
    Ok(json!({
        "endpoint": state.endpoint, "automatic": state.automatic,
        "phase": state.phase, "message": state.message, "busy": updates.busy.load(Ordering::SeqCst),
        "currentVersion": app.package_info().version.to_string(),
        "available": available,
        "downloaded": state.downloaded.is_some()
    }))
}

fn publish(app: &tauri::AppHandle) {
    if let Ok(value) = snapshot(app) {
        let _ = app.emit_to("main", "zettra:update", value);
    }
}

fn notify_new_version(app: &tauri::AppHandle, value: &Value) {
    let Some(version) = value["available"]["version"].as_str() else {
        return;
    };
    let updates = app.state::<Updates>();
    let Ok(mut notified) = updates.last_notified.lock() else {
        return;
    };
    if *notified == version {
        return;
    }
    if crate::desktop::notify_update(app, version) {
        *notified = version.into();
        if let Ok(root) = app.path().app_local_data_dir() {
            let _ = std::fs::create_dir_all(&root);
            let _ = std::fs::write(root.join("updates-notified.txt"), version);
        }
    }
}

pub fn setup(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let root = app.path().app_local_data_dir()?;
    let saved: Value = std::fs::read(root.join("updates.json"))
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or(Value::Null);
    let source = saved["endpoint"]
        .as_str()
        .and_then(|value| endpoint(value).ok())
        .unwrap_or_default();
    let notified = std::fs::read_to_string(root.join("updates-notified.txt")).unwrap_or_default();
    app.manage(Updates {
        state: Mutex::new(Settings {
            endpoint: source,
            automatic: saved["automatic"].as_bool().unwrap_or(true),
            phase: "idle".into(),
            ..Default::default()
        }),
        busy: AtomicBool::new(false),
        last_notified: Mutex::new(notified),
    });
    if app.config().identifier.ends_with(".verification") || cfg!(feature = "smoke-test") {
        return Ok(());
    }
    let handle = app.handle().clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(15));
        loop {
            let _ = tauri::async_runtime::block_on(run_action(&handle, "check", None, true));
            std::thread::sleep(Duration::from_secs(60));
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
    if !["configure", "check", "install", "openRelease"].contains(&action.as_str()) {
        return Err("不支持的更新操作".into());
    }
    run_action(&app, &action, payload, false).await
}

async fn run_action(
    app: &tauri::AppHandle,
    action: &str,
    payload: Option<Value>,
    background: bool,
) -> Result<Value, String> {
    let updates = app.state::<Updates>();
    if updates.busy.swap(true, Ordering::SeqCst) {
        return Err("已有更新操作正在进行".into());
    }
    let busy = Busy(&updates.busy);
    if background {
        let due = {
            let state = updates.state.lock().map_err(|_| "更新状态不可用")?;
            state.automatic
                && state
                    .last_check
                    .is_none_or(|last| last.elapsed() >= CHECK_INTERVAL)
        };
        if !due {
            return Ok(Value::Null);
        }
    }
    let result = perform(app, action, payload).await;
    if let Err(error) = &result {
        if let Ok(mut state) = updates.state.lock() {
            state.phase = "error".into();
            state.message = error.clone();
        }
    }
    drop(busy);
    publish(app);
    result?;
    let value = snapshot(app)?;
    if background && value["automatic"] == true && value["phase"] == "available" {
        notify_new_version(app, &value);
    }
    Ok(value)
}

fn open_release_page(tag: &str) -> Result<(), String> {
    #[cfg(windows)]
    {
        let url = format!("{RELEASES}/tag/{tag}");
        let target: Vec<u16> = url.encode_utf16().chain([0]).collect();
        let result = unsafe {
            windows_sys::Win32::UI::Shell::ShellExecuteW(
                std::ptr::null_mut(),
                std::ptr::null(),
                target.as_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                1,
            )
        };
        if result as usize > 32 {
            return Ok(());
        }
    }
    Err("无法打开 GitHub 发布页".into())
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
        if state.endpoint != source {
            *state = Settings {
                endpoint: source,
                phase: "idle".into(),
                ..Default::default()
            };
        }
        if automatic && !state.automatic {
            state.last_check = None;
        }
        state.automatic = automatic;
        state.message = "更新设置已保存".into();
        return Ok(());
    }
    if payload.as_ref().is_some_and(|value| !value.is_null()) {
        return Err("更新操作只使用已保存的状态".into());
    }
    if action == "openRelease" {
        let tag = {
            let state = updates.state.lock().map_err(|_| "更新状态不可用")?;
            state
                .release
                .as_ref()
                .ok_or("暂无可查看的 GitHub 发布")?
                .tag
                .clone()
        };
        return open_release_page(&tag);
    }
    if action == "check" {
        let source = {
            let mut state = updates.state.lock().map_err(|_| "更新状态不可用")?;
            state.last_check = Some(Instant::now());
            state.available = None;
            state.downloaded = None;
            state.phase = "checking".into();
            state.message = "正在检查更新…".into();
            state.endpoint.clone()
        };
        publish(app);
        let (release, available) = if source.is_empty() {
            let release = query_release(LATEST_RELEASE, &app.package_info().version).await?;
            let available =
                if let Some(release) = release.as_ref().filter(|release| release.has_manifest) {
                    let url = format!("{RELEASES}/download/{}/latest.json", release.tag);
                    signed_update(app, &url)
                        .await
                        .ok()
                        .flatten()
                        .filter(|update| {
                            Version::parse(&update.version).ok().as_ref() == Some(&release.version)
                        })
                } else {
                    None
                };
            (release, available)
        } else {
            (None, signed_update(app, &source).await?)
        };
        let mut state = updates.state.lock().map_err(|_| "更新状态不可用")?;
        state.message = if available.is_some() {
            "发现新版本，可下载并安装"
        } else if release.is_some() {
            "发现 GitHub 新版本，可查看发布说明"
        } else if source.is_empty() {
            "GitHub 暂无高于当前版本的正式发布"
        } else {
            "已是最新版本"
        }
        .into();
        state.phase = if available.is_some() || release.is_some() {
            "available"
        } else {
            "current"
        }
        .into();
        state.downloaded = None;
        state.release = release;
        state.available = available;
        return Ok(());
    }
    let (update, downloaded) = {
        let mut state = updates.state.lock().map_err(|_| "更新状态不可用")?;
        let update = state.available.clone().ok_or("暂无可在应用中安装的更新")?;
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

#[cfg(test)]
mod tests {
    use super::*;

    fn sample(tag: &str) -> Value {
        json!({"tag_name":tag, "draft":false, "prerelease":false, "body":"release notes"})
    }

    #[test]
    fn accepts_only_a_newer_stable_tag() {
        let installed = Version::parse("1.13.72").unwrap();
        for tag in [
            "v1.13.72",
            "v1.13.71",
            "v1.14.0-alpha.1",
            "v1.14.0+test",
            "v1.14.0/../../x",
        ] {
            assert!(parse_release(&sample(tag), &installed).is_none(), "{tag}");
        }
        for flag in ["draft", "prerelease"] {
            let mut release = sample("v1.13.100");
            release[flag] = true.into();
            assert!(parse_release(&release, &installed).is_none());
        }
        let release = parse_release(&sample("v1.13.100"), &installed).unwrap();
        assert_eq!(release.version, Version::parse("1.13.100").unwrap());
        assert!(!release.has_manifest);
    }

    #[test]
    fn queries_json_and_treats_an_empty_release_channel_as_current() {
        use std::io::{BufRead, BufReader};
        use std::net::TcpListener;

        let current = Version::parse("1.13.72").unwrap();
        for (status, body) in [
            ("404 Not Found", "{}".to_string()),
            ("200 OK", sample("v1.14.0").to_string()),
        ] {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let url = format!("http://{}", listener.local_addr().unwrap());
            let server = std::thread::spawn(move || {
                let (mut socket, _) = listener.accept().unwrap();
                socket
                    .set_read_timeout(Some(Duration::from_secs(5)))
                    .unwrap();
                let mut reader = BufReader::new(&socket);
                let mut headers = String::new();
                loop {
                    let mut line = String::new();
                    if reader.read_line(&mut line).unwrap() == 0 || line == "\r\n" {
                        break;
                    }
                    headers.push_str(&line);
                }
                assert!(
                    headers
                        .to_ascii_lowercase()
                        .contains("user-agent: zettra desktop updater")
                );
                write!(socket, "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).unwrap();
            });
            let release = tauri::async_runtime::block_on(query_release(&url, &current)).unwrap();
            server.join().unwrap();
            assert_eq!(
                release.map(|release| release.version.to_string()),
                status.starts_with("200").then(|| "1.14.0".into())
            );
        }
    }

    #[test]
    fn recognizes_only_the_uploaded_updater_manifest_and_bounds_notes() {
        let installed = Version::parse("1.13.72").unwrap();
        let mut release = sample("1.14.0");
        release["body"] = "新".repeat(9000).into();
        release["assets"] =
            json!([{"name":"Zettra.exe","state":"uploaded"},{"name":"latest.json","state":"new"}]);
        assert!(!parse_release(&release, &installed).unwrap().has_manifest);
        release["assets"][1]["state"] = "uploaded".into();
        let result = parse_release(&release, &installed).unwrap();
        assert!(result.has_manifest);
        assert_eq!(result.notes.chars().count(), 8000);
    }
}
