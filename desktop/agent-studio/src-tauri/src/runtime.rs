//! One private Node bridge; all descendants are owned by a kill-on-close job.
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    io::{BufRead, BufReader, Read, Write},
    path::PathBuf,
    process::{Child, ChildStdin, Command, Stdio},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicU64, Ordering},
        mpsc,
    },
    time::Duration,
};
use tauri::{Emitter, Manager};

#[cfg(windows)]
struct Job(windows_sys::Win32::Foundation::HANDLE);
#[cfg(windows)]
unsafe impl Send for Job {}
#[cfg(windows)]
impl Job {
    fn drain(&self) -> Result<(), String> {
        use windows_sys::Win32::System::JobObjects::*;
        unsafe {
            if TerminateJobObject(self.0, 0) == 0 {
                return Err(std::io::Error::last_os_error().to_string());
            }
            let deadline = std::time::Instant::now() + Duration::from_secs(4);
            loop {
                let mut info: JOBOBJECT_BASIC_ACCOUNTING_INFORMATION = std::mem::zeroed();
                if QueryInformationJobObject(
                    self.0,
                    JobObjectBasicAccountingInformation,
                    &mut info as *mut _ as _,
                    std::mem::size_of_val(&info) as u32,
                    std::ptr::null_mut(),
                ) == 0
                {
                    return Err(std::io::Error::last_os_error().to_string());
                }
                if info.ActiveProcesses == 0 {
                    return Ok(());
                }
                if std::time::Instant::now() >= deadline {
                    return Err("受管进程仍未完全退出，请重试停止或关闭应用".into());
                }
                std::thread::sleep(Duration::from_millis(20));
            }
        }
    }
    fn new(identity: Option<&str>) -> Result<Self, String> {
        use windows_sys::Win32::Foundation::{ERROR_ALREADY_EXISTS, GetLastError, SetLastError};
        use windows_sys::Win32::System::JobObjects::*;
        let name = identity.map(job_name);
        unsafe {
            SetLastError(0);
            let handle = CreateJobObjectW(std::ptr::null(), name.as_ref().map_or(std::ptr::null(), |value| value.as_ptr()));
            let creation_error = GetLastError();
            if handle.is_null() {
                return Err(std::io::Error::from_raw_os_error(creation_error as i32).to_string());
            }
            let job = Job(handle);
            if creation_error == ERROR_ALREADY_EXISTS {
                return Err("受管引擎的 Windows 作业标识冲突".into());
            }
            let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
            limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            if SetInformationJobObject(
                handle,
                JobObjectExtendedLimitInformation,
                &limits as *const _ as _,
                std::mem::size_of_val(&limits) as u32,
            ) == 0 {
                return Err(std::io::Error::last_os_error().to_string());
            }
            Ok(job)
        }
    }
    fn assign(&self, child: &Child) -> Result<(), String> {
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::System::JobObjects::AssignProcessToJobObject;
        if unsafe { AssignProcessToJobObject(self.0, child.as_raw_handle() as _) } == 0 {
            return Err(std::io::Error::last_os_error().to_string());
        }
        Ok(())
    }
}
#[cfg(windows)]
impl Drop for Job {
    fn drop(&mut self) {
        unsafe {
            windows_sys::Win32::Foundation::CloseHandle(self.0);
        }
    }
}

#[cfg(windows)]
fn machine_job_prefix() -> Option<String> {
    use sha2::{Digest, Sha256};
    use windows_sys::{
        Win32::System::Registry::{HKEY_LOCAL_MACHINE, RRF_RT_REG_SZ, RRF_SUBKEY_WOW6464KEY, RegGetValueW},
        core::w,
    };
    let mut value = [0u16; 64];
    let mut size = std::mem::size_of_val(&value) as u32;
    let error = unsafe {
        RegGetValueW(HKEY_LOCAL_MACHINE, w!("SOFTWARE\\Microsoft\\Cryptography"), w!("MachineGuid"),
            RRF_RT_REG_SZ | RRF_SUBKEY_WOW6464KEY, std::ptr::null_mut(), value.as_mut_ptr().cast(), &mut size)
    };
    if error != 0 { return None; }
    let guid = String::from_utf16(&value[..value.iter().position(|&unit| unit == 0)?]).ok()?;
    if guid.len() != 36 || !guid.bytes().all(|byte| byte.is_ascii_hexdigit() || byte == b'-') { return None; }
    Some(format!("{:x}", Sha256::digest(guid.to_ascii_lowercase().as_bytes())))
}

#[cfg(windows)]
fn job_name(identity: &str) -> Vec<u16> {
    format!("Global\\Zettra.Engine.{identity}").encode_utf16().chain([0]).collect()
}

#[cfg(windows)]
fn same_machine_job(identity: &str, machine: &str) -> bool {
    identity.strip_prefix(machine).and_then(|suffix| suffix.strip_prefix('.')).is_some_and(|id|
        id.len() == 32 && id.bytes().all(|byte| byte.is_ascii_hexdigit()))
}

#[cfg(windows)]
pub fn owned_job_gone(identity: &str) -> bool {
    use windows_sys::Win32::{
        Foundation::{ERROR_FILE_NOT_FOUND, GetLastError},
        System::{JobObjects::{IsProcessInJob, OpenJobObjectW}, Threading::GetCurrentProcess},
    };
    const JOB_OBJECT_QUERY: u32 = 0x0004;
    let Some(machine) = machine_job_prefix() else { return false; };
    let Ok(current) = std::env::var("ZETTRA_OWNED_JOB") else { return false; };
    if current == identity || !same_machine_job(identity, &machine) || !same_machine_job(&current, &machine) { return false; }
    // Only a helper running inside the successor job can produce this proof.
    let handle = unsafe { OpenJobObjectW(JOB_OBJECT_QUERY, 0, job_name(&current).as_ptr()) };
    if handle.is_null() { return false; }
    let current_job = Job(handle);
    let mut member = 0;
    if unsafe { IsProcessInJob(GetCurrentProcess(), current_job.0, &mut member) } == 0 || member == 0 { return false; }
    let prior = unsafe { OpenJobObjectW(JOB_OBJECT_QUERY, 0, job_name(identity).as_ptr()) };
    if prior.is_null() {
        return unsafe { GetLastError() } == ERROR_FILE_NOT_FOUND;
    }
    drop(Job(prior));
    false
}

type Pending = Arc<Mutex<HashMap<u64, mpsc::Sender<Result<Value, String>>>>>;
struct Bridge {
    child: Child,
    input: Option<ChildStdin>,
    pending: Pending,
    #[cfg(windows)]
    _job: Job,
}
impl Bridge {
    fn send(&mut self, id: u64, action: &str, payload: Option<Value>) -> Result<mpsc::Receiver<Result<Value, String>>, String> {
        let line = format!("{}\n", json!({"id":id,"action":action,"payload":payload}));
        if line.len() > 65536 { return Err("引擎请求过大".into()); }
        let input = self.input.as_mut().ok_or("引擎输入已关闭")?;
        let (sender, receiver) = mpsc::channel();
        self.pending.lock().unwrap().insert(id, sender);
        if let Err(error) = input.write_all(line.as_bytes()) {
            self.pending.lock().unwrap().remove(&id);
            return Err(error.to_string());
        }
        Ok(receiver)
    }
    fn exchange(&mut self, id: u64, action: &str, seconds: u64) -> Result<Value, String> {
        let receiver = self.send(id, action, None)?;
        let result = receiver.recv_timeout(Duration::from_secs(seconds)).map_err(|_| "空闲引擎检查未确认".to_string());
        self.pending.lock().unwrap().remove(&id);
        result?
    }
}
impl Drop for Bridge {
    fn drop(&mut self) {
        self.input.take(); // stdin EOF asks the bridge to run the CLI's SIGINT teardown.
        let deadline = std::time::Instant::now() + Duration::from_secs(20);
        while std::time::Instant::now() < deadline {
            if matches!(self.child.try_wait(), Ok(Some(_))) {
                return;
            }
            std::thread::sleep(Duration::from_millis(40));
        }
        // Drop of the Job is the final tree-wide containment boundary.
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

#[derive(Default)]
pub struct RuntimeHost {
    bridge: Mutex<Option<Bridge>>,
    maintenance: Mutex<()>,
    maintenance_stop: AtomicBool,
    next_id: AtomicU64,
}

fn runtime_paths(app: &tauri::AppHandle) -> Result<(PathBuf, PathBuf), String> {
    let mut root = app.path().resource_dir().map_err(|e| e.to_string())?.join("runtime");
    if cfg!(debug_assertions) && !root.join("node.exe").exists() {
        root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../runtime-dist");
    }
    if !root.join("node.exe").exists() || !root.join("cli/index.js").exists() {
        return Err("内置本地引擎文件缺失，请重新安装完整软件包".into());
    }
    let data = app.path().app_local_data_dir().map_err(|e| e.to_string())?.join("engine");
    std::fs::create_dir_all(&data).map_err(|e| e.to_string())?;
    Ok((root, data))
}

#[tauri::command]
pub async fn profile_backup(app: tauri::AppHandle, request: Value) -> Result<Value, String> {
    let fields = request.as_object().ok_or("备份请求无效")?;
    let action = request["action"].as_str().unwrap_or("");
    let activating = ["activate", "rollback", "activation-status"].contains(&action);
    let deciding = action == "decide";
    let reviewing = action == "review" || deciding;
    if activating {
        let allowed: &[&str] = if action == "activate" { &["action", "copyId", "restorationId"] } else { &["action", "copyId"] };
        if fields.keys().any(|key| !allowed.contains(&key.as_str()))
            || request["copyId"].as_str().is_none_or(|value| value.len() > 80 || !value.starts_with("agent-studio-archive-"))
            || (action == "activate" && request["restorationId"].as_str().is_none_or(|value| value.len() != 36))
            || request.to_string().len() > 65536 { return Err("请选择准备完成的恢复副本，再执行事务激活或回退".into()); }
    } else if reviewing {
        let allowed: &[&str] = if deciding {
            &["action", "copyId", "restorationId", "sessionId", "inputIndex", "target", "requestId", "expectedIndexSha256", "expectedRecordSha256", "expectedDecisionSha256", "choice", "acknowledgeUnknownDelivery", "tokenBudget"]
        } else { &["action", "copyId", "restorationId", "sessionId", "offset", "inputIndex", "textOffset", "field"] };
        let digest = |value: &Value| value.as_str().is_some_and(|s| s.len() == 64 && s.bytes().all(|c| c.is_ascii_hexdigit()));
        if fields.keys().any(|key| !allowed.contains(&key.as_str()))
            || request["copyId"].as_str().is_none_or(|value| value.len() > 80 || !value.starts_with("agent-studio-archive-"))
            || request["restorationId"].as_str().is_none_or(|value| value.len() != 36)
            || request.get("sessionId").is_some_and(|value| value.as_str().is_none_or(|id| id.len() != 36))
            || ["offset", "inputIndex", "textOffset"].iter().any(|key| request.get(*key).is_some_and(|value| value.as_u64().is_none_or(|n| n > 9007199254740991)))
            || request.get("field").is_some_and(|value| !["visible", "frozen", "goal"].contains(&value.as_str().unwrap_or("")))
            || (deciding && (request["sessionId"].as_str().is_none()
                || request["requestId"].as_str().is_none_or(|id| id.len() != 36)
                || !["input", "goal"].contains(&request["target"].as_str().unwrap_or(""))
                || !["keep-paused", "exclude", "new-input", "new-goal"].contains(&request["choice"].as_str().unwrap_or(""))
                || !digest(&request["expectedIndexSha256"]) || !digest(&request["expectedRecordSha256"])
                || request.get("expectedDecisionSha256").is_none_or(|v| !v.is_null() && !digest(v))
                || request.get("acknowledgeUnknownDelivery").is_some_and(|v| !v.is_boolean())
                || request.get("tokenBudget").is_some_and(|v| !v.is_null() && v.as_u64().is_none_or(|n| n == 0 || n > 9007199254740991))))
            || request.to_string().len() > 65536 { return Err("请选择准备完成的恢复副本和有效的审阅位置或安排".into()); }
    } else if !["create", "inspect", "stage", "prepare"].contains(&action)
        || fields.keys().any(|key| !matches!(key.as_str(),
            "action" | "source" | "destination" | "password"
            ) && !(matches!(action, "inspect" | "prepare") && key == "migrate")
              && !(action == "prepare" && matches!(key.as_str(), "archiveSha256" | "projectMappings")))
        || request.get("migrate").is_some_and(|value| !value.is_boolean())
        || request["password"].as_str().is_none_or(|value| value.len() < 8 || value.len() > 1024)
        || (action == "create" && (request.get("source").is_some() || !request["destination"].is_string()))
        || (action != "create" && (request.get("destination").is_some() || !request["source"].is_string()))
        || request.to_string().len() > 65536 {
        return Err("请选择备份操作、文件完整路径及8至1024字节的口令".into());
    }
    // Backup creation and the profile swap both need the data directory free of the engine lease.
    let exclusive = matches!(action, "create" | "activate" | "rollback");
    let busy_message: &'static str = if action == "create" { "请先在通用设置停止引擎，再创建备份" } else { "请先在通用设置停止引擎，再激活或回退资料" };
    // The native channel carries counts only; complete private records stay in the staged copy.
    let request = if action == "prepare" {
        let mut compact = request;
        compact["action"] = Value::String("prepare-summary".into());
        compact
    } else { request };
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(not(windows))]
        return Err("This runtime build supports Windows x64 only".into());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            let host = app.state::<RuntimeHost>();
            let _maintenance = host.maintenance.try_lock().map_err(|_| "已有资料维护正在进行，请稍后重试")?;
            if host.maintenance_stop.load(Ordering::SeqCst) { return Err("应用正在退出，未开始资料维护".into()); }
            // Share engine admission; its data-scoped Host lease also excludes external owners.
            let guard = if exclusive { Some(host.bridge.lock().map_err(|_| "引擎状态不可用")?) } else { None };
            if guard.as_ref().is_some_and(|bridge| bridge.is_some()) { return Err(busy_message.into()); }
            let (root, data) = runtime_paths(&app)?;
            // The swap target is the profile directory itself, so the worker must not hold it as its own
            // working directory: Windows refuses to rename a directory that is some process's CWD.
            let working_directory = data.parent().ok_or("资料目录归属异常")?.to_path_buf();
            let mut command = Command::new(root.join("node.exe"));
            command.arg(root.join("profile-backup.mjs"))
                .env("LODY_DATA_DIR", &data).env("LODY_PLATFORM", "local")
                .env_remove("NODE_OPTIONS").env_remove("NODE_PATH").env_remove("ZETTRA_RESTORE_MACHINE");
            if let Some(fingerprint) = machine_job_prefix() {
                command.env("ZETTRA_RESTORE_MACHINE", fingerprint);
            }
            let mut child = command
                .current_dir(working_directory).creation_flags(0x08000000)
                .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped())
                .spawn().map_err(|e| e.to_string())?;
            let job = match Job::new(None).and_then(|job| {
                job.assign(&child)?;
                Ok(job)
            }) {
                Ok(job) => job,
                Err(error) => { let _ = child.kill(); let _ = child.wait(); return Err(error); }
            };
            let output = child.stdout.take().ok_or("备份输出不可用")?;
            let errors = child.stderr.take().ok_or("备份错误输出不可用")?;
            let collect = |pipe: Box<dyn Read + Send>| std::thread::spawn(move || {
                let mut bytes = Vec::new();
                pipe.take(65537).read_to_end(&mut bytes).map_err(|_| "无法读取备份结果")?;
                if bytes.len() > 65536 { return Err("备份结果超过限制"); }
                Ok(bytes)
            });
            let output = collect(Box::new(output));
            let errors = collect(Box::new(errors));
            let mut input = child.stdin.take().ok_or("备份输入不可用")?;
            let input = std::thread::spawn(move || input.write_all(request.to_string().as_bytes()));
            let deadline = std::time::Instant::now() + Duration::from_secs(1800);
            let outcome = loop {
                match child.try_wait() {
                    Ok(Some(code)) => break Ok(code),
                    Err(error) => break Err(error.to_string()),
                    _ if host.maintenance_stop.load(Ordering::SeqCst) => break Err("应用正在退出，资料维护未确认完成；请保留现有文件".into()),
                    _ if std::time::Instant::now() >= deadline => break Err("资料维护超过30分钟，未确认完成；请保留现有文件".into()),
                    _ => std::thread::sleep(Duration::from_millis(40)),
                }
            };
            // Reap the child even if the job never drains, so the failure carries the drain error.
            let drained = job.drain();
            let _ = child.wait();
            drained?;
            input.join().map_err(|_| "备份请求未送达")?.map_err(|_| "备份请求未送达")?;
            let stdout = output.join().map_err(|_| "备份输出读取失败")?.map_err(str::to_string)?;
            let stderr = errors.join().map_err(|_| "备份错误读取失败")?.map_err(str::to_string)?;
            if !outcome?.success() {
                let error = serde_json::from_slice::<Value>(&stderr).ok();
                return Err(error.as_ref().and_then(|value| value["error"].as_str()).unwrap_or("资料维护失败，未确认备份完成").into());
            }
            let value: Value = serde_json::from_slice(&stdout).map_err(|_| "备份结果无效")?;
            if value["ok"] != true { return Err("资料维护未确认完成".into()); }
            Ok(value["result"].clone())
        }
    }).await.map_err(|e| e.to_string())?
}

/// A half-finished profile swap leaves the live directory owned by neither copy, so no engine may write
/// into it until the maintenance worker resolves the journal by completing or reverting the transaction.
fn activation_gate(data: &std::path::Path) -> Result<(), String> {
    const PENDING: [&str; 5] = ["prepared", "live-moved", "staged-in", "rolling-back", "needs-attention"];
    let parent = match data.parent() { Some(parent) => parent, None => return Ok(()) };
    let text = match std::fs::read_to_string(parent.join("profile-activation.json")) {
        Ok(text) => text,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(format!("激活日志无法读取，未启动引擎：{}", error)),
    };
    let phase = serde_json::from_str::<Value>(&text).ok()
        .and_then(|row| row.get("phase").and_then(|value| value.as_str()).map(String::from))
        .ok_or("激活日志格式不受支持，未启动引擎")?;
    if PENDING.contains(&phase.as_str()) {
        return Err("上一次资料激活或回退尚未确认完成，请在设置中处理后再启动引擎".into());
    }
    Ok(())
}

fn spawn_bridge(app: &tauri::AppHandle) -> Result<Bridge, String> {
    #[cfg(not(windows))]
    return Err("This runtime build supports Windows x64 only".into());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let (root, data) = runtime_paths(app)?;
        activation_gate(&data)?;
        let error_log = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(data.join("bridge.log"))
            .map_err(|e| e.to_string())?;
        let identity = machine_job_prefix().and_then(|machine| {
            let mut nonce = [0u8; 16];
            getrandom::fill(&mut nonce).ok()?;
            Some(format!("{machine}.{}", nonce.map(|byte| format!("{byte:02x}")).concat()))
        });
        let job = Job::new(identity.as_deref())?;
        let mut command = Command::new(root.join("node.exe"));
        command.arg(root.join("bridge.mjs"))
            .env("LODY_DATA_DIR", &data)
            .env("LODY_PLATFORM", "local")
            .env_remove("NODE_OPTIONS")
            .env_remove("NODE_PATH")
            .env_remove("ZETTRA_OWNED_JOB")
            .env_remove("ZETTRA_JOB_PROBE")
            .current_dir(&data)
            .creation_flags(0x08000000)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(error_log);
        if let Some(identity) = identity {
            command.env("ZETTRA_OWNED_JOB", identity)
                .env("ZETTRA_JOB_PROBE", std::env::current_exe().map_err(|e| e.to_string())?);
        }
        if cfg!(feature = "smoke-test") || app.config().identifier.ends_with(".verification") {
            command.env("AGENT_STUDIO_NATIVE_HOME", data.join("native-fixture"));
        }
        let mut child = command.spawn()
            .map_err(|e| e.to_string())?;
        // The bridge does no runtime work until it receives the first stdin request.
        if let Err(error) = job.assign(&child) {
            let _ = child.kill();
            let _ = child.wait();
            return Err(error);
        }
        let input = child.stdin.take();
        let output = child.stdout.take().ok_or("Bridge stdout unavailable")?;
        let pending: Pending = Arc::new(Mutex::new(HashMap::new()));
        let reader_pending = pending.clone();
        let reader_app = app.clone();
        std::thread::spawn(move || {
            let mut reader = BufReader::new(output);
            loop {
                let mut bytes = Vec::new();
                // Bounded framing, even if a future bridge violates its output contract.
                if std::io::Read::by_ref(&mut reader)
                    .take(2 * 1024 * 1024 + 1)
                    .read_until(b'\n', &mut bytes)
                    .unwrap_or(0)
                    == 0
                {
                    break;
                }
                if bytes.len() > 2 * 1024 * 1024 || bytes.last() != Some(&b'\n') {
                    break;
                }
                let Ok(message) = serde_json::from_slice::<Value>(&bytes) else {
                    break;
                };
                if message["event"] == "task-notices" {
                    let app = reader_app.clone();
                    let payload = message["data"].clone();
                    let _ = reader_app.run_on_main_thread(move || crate::desktop::task_event(&app, payload));
                    continue;
                }
                if message["event"] == "collaboration" {
                    let _ = reader_app.emit("desktop:collaboration", message["data"].clone());
                    continue;
                }
                if let Some(id) = message["id"].as_u64() {
                    if let Some(sender) = reader_pending.lock().unwrap().remove(&id) {
                        let result = if message["ok"] == true {
                            Ok(message["result"].clone())
                        } else {
                            Err(message["error"]
                                .as_str()
                                .unwrap_or("本地引擎操作失败")
                                .into())
                        };
                        let _ = sender.send(result);
                    }
                }
            }
            for (_, sender) in reader_pending.lock().unwrap().drain() {
                let _ = sender.send(Err("本地引擎连接已关闭".into()));
            }
        });
        Ok(Bridge {
            child,
            input,
            pending,
            _job: job,
        })
    }
}

#[tauri::command]
pub async fn runtime_request(
    app: tauri::AppHandle,
    action: String,
    payload: Option<Value>,
) -> Result<Value, String> {
    if !["start", "status", "projects", "addProject", "stop", "idleStop", "chatCatalog", "chatDiscoverAgents", "chatRefresh", "chatList", "chatArchive", "chatFork", "chatMove", "chatSend", "chatRead", "chatCancel", "chatPermission", "chatDelete", "chatMagpie", "chatMagpiePreview", "chatHandoff", "chatContextPreview", "taskContext", "chatAgentPresets", "chatConnectAgent", "chatAddAgent", "chatAgentDirectory", "schedules", "chatCommands", "chatGoal", "taskNotices", "collaboration", "projectReview", "parallel"].contains(&action.as_str()) {
        return Err("不支持的引擎操作".into());
    }
    if action == "idleStop" && !payload.as_ref().is_none_or(Value::is_null) { return Err("空闲回收不接受附加参数".into()); }
    tauri::async_runtime::spawn_blocking(move || {
        let host = app.state::<RuntimeHost>();
        if host.maintenance_stop.load(Ordering::SeqCst) { return Err("应用正在退出或安装更新".into()); }
        let id = host.next_id.fetch_add(1, Ordering::Relaxed);
        if action == "idleStop" {
            let mut guard = host.bridge.lock().map_err(|_| "引擎状态不可用")?;
            if host.maintenance_stop.load(Ordering::SeqCst) { return Err("应用正在退出或安装更新".into()); }
            let Some(bridge) = guard.as_mut() else { return Ok(json!({"state":"stopped","chatReady":false,"recycled":true})); };
            if host.next_id.load(Ordering::SeqCst) != id + 1 || !bridge.pending.lock().unwrap().is_empty() {
                return Ok(json!({"state":"ready","idleBlocked":"有操作正在处理，保留引擎"}));
            }
            let proof = match bridge.exchange(id, "idleStatus", 8) {
                Ok(value) => value,
                Err(_) => return Ok(json!({"state":"ready","idleBlocked":"空闲状态未确认，保留引擎"})),
            };
            if app.config().identifier.ends_with(".verification") {
                if let Ok(root) = app.path().app_local_data_dir() {
                    let _ = std::fs::write(root.join("engine/idle-proof.json"), json!({"proof":proof,"at":std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_millis()}).to_string());
                }
            }
            if proof["idle"] != true {
                return Ok(json!({"state":"ready","idleBlocked":proof.get("reason").cloned().unwrap_or(json!("仍有后台工作"))}));
            }
            // Keep admission locked through release; a newly queued intent invalidates the proof.
            if host.next_id.compare_exchange(id + 1, id + 2, Ordering::SeqCst, Ordering::SeqCst).is_err() {
                return Ok(json!({"state":"ready","idleBlocked":"出现新操作，取消回收"}));
            }
            let stopped = bridge.exchange(id + 1, "stop", 20);
            // Release the spent bridge before propagating a drain failure, so the host can admit a successor.
            #[cfg(windows)]
            let drained = bridge._job.drain();
            guard.take();
            #[cfg(windows)]
            drained?;
            return Ok(json!({"state":"stopped","chatReady":false,"recycled":true,"warning":match stopped {
                Ok(value) => value.get("warning").cloned().unwrap_or(Value::Null),
                Err(_) => json!("空闲引擎已回收，退出保存未确认，请在重启后核对"),
            }}));
        }
        let receiver;
        let pending;
        {
            let mut guard = host.bridge.lock().map_err(|_| "引擎状态不可用")?;
            if host.maintenance_stop.load(Ordering::SeqCst) { return Err("应用正在退出或安装更新".into()); }
            if guard.is_none() {
                if action != "start" {
                    return if ["status", "stop"].contains(&action.as_str()) {
                        Ok(json!({"state":"stopped","chatReady":false}))
                    } else {
                        Err("引擎已释放，请在下一次操作时重新连接".into())
                    };
                }
                *guard = Some(spawn_bridge(&app)?);
            }
            let bridge = guard.as_mut().unwrap();
            if bridge
                .child
                .try_wait()
                .map_err(|e| e.to_string())?
                .is_some()
            {
                return Err("引擎连接已退出，请重新打开应用".into());
            }
            pending = bridge.pending.clone();
            receiver = bridge.send(id, &action, payload)?;
        }
        let timeout = match action.as_str() {
            "chatRefresh" | "chatCommands" | "schedules" => 330,
            "chatFork" | "chatMove" => 165,
            _ => 60,
        };
        let result = receiver
            .recv_timeout(Duration::from_secs(timeout))
            .map_err(|_| "引擎请求超时，请检查引擎状态".to_string());
        pending.lock().unwrap().remove(&id);
        if action == "stop" {
            let mut guard = host.bridge.lock().map_err(|_| "引擎状态不可用")?;
            #[cfg(windows)]
            let drained = {
                let bridge = guard.as_mut();
                bridge.map(|bridge| {
                    // The daemon receipt alone cannot account for its helper processes.
                    // Do not admit a successor until the entire owned job is empty.
                    bridge._job.drain()
                })
            };
            // Take the spent bridge even when draining failed, so the error surfaces once
            // instead of every later request reporting an already-exited engine.
            guard.take();
            #[cfg(windows)]
            if let Some(drained) = drained { drained?; }
            return Ok(json!({ "state": "stopped", "chatReady": false,
                "warning": match &result {
                    Ok(Ok(value)) => value.get("warning").cloned().unwrap_or(Value::Null),
                    _ => Value::String("已强制回收受管引擎；未确认的写入请在重启后检查".into())
                } }));
        }
        result?
    })
    .await
    .map_err(|e| e.to_string())?
}

pub fn begin_shutdown(app: &tauri::AppHandle) {
    app.state::<RuntimeHost>().maintenance_stop.store(true, Ordering::SeqCst);
}

pub fn shutdown(app: &tauri::AppHandle) {
    let host = app.state::<RuntimeHost>();
    let owned = host.bridge.lock().ok().and_then(|mut bridge| bridge.take());
    if let Some(bridge) = owned {
        // EOF starts graceful flush. Until the bridge confirms it, retain a
        // warning that also survives the terminal shutdown deadline.
        if let Ok(root) = app.path().app_local_data_dir() {
            let _ = std::fs::write(root.join("engine/last-shutdown.json"), r#"{"confirmed":false}"#);
        }
        drop(bridge);
    }
}

pub fn install_update(app: &tauri::AppHandle, update: &tauri_plugin_updater::Update, bytes: &[u8]) -> Result<(), String> {
    let host = app.state::<RuntimeHost>();
    {
        let _maintenance = host.maintenance.try_lock().map_err(|_| "资料维护仍在进行，请稍后安装更新")?;
        let bridge = host.bridge.lock().map_err(|_| "引擎状态不可用")?;
        if bridge.is_some() || host.maintenance_stop.swap(true, Ordering::SeqCst) {
            return Err("请先停止引擎，再安装更新".into());
        }
    }
    let result = update.install(bytes).map_err(|e| e.to_string());
    if result.is_err() { host.maintenance_stop.store(false, Ordering::SeqCst); }
    result
}

#[cfg(feature = "smoke-test")]
pub fn job_processes(app: &tauri::AppHandle) -> Result<u32, String> {
    use windows_sys::Win32::System::JobObjects::*;
    let host = app.state::<RuntimeHost>();
    let guard = host.bridge.lock().map_err(|_| "Runtime unavailable")?;
    let Some(bridge) = guard.as_ref() else {
        return Ok(0);
    };
    unsafe {
        let mut info: JOBOBJECT_BASIC_ACCOUNTING_INFORMATION = std::mem::zeroed();
        if QueryInformationJobObject(
            bridge._job.0,
            JobObjectBasicAccountingInformation,
            &mut info as *mut _ as _,
            std::mem::size_of_val(&info) as u32,
            std::ptr::null_mut(),
        ) == 0
        {
            return Err(std::io::Error::last_os_error().to_string());
        }
        Ok(info.ActiveProcesses)
    }
}

#[cfg(feature = "smoke-test")]
pub fn job_process_images(app: &tauri::AppHandle) -> Result<Vec<String>, String> {
    use windows_sys::Win32::{Foundation::CloseHandle, System::{JobObjects::*, Threading::*}};
    let host = app.state::<RuntimeHost>();
    let guard = host.bridge.lock().map_err(|_| "Runtime unavailable")?;
    let Some(bridge) = guard.as_ref() else { return Ok(vec![]); };
    unsafe {
        let mut buffer = [0usize; 258];
        if QueryInformationJobObject(bridge._job.0, JobObjectBasicProcessIdList,
            buffer.as_mut_ptr() as _, std::mem::size_of_val(&buffer) as u32, std::ptr::null_mut()) == 0 {
            return Err(std::io::Error::last_os_error().to_string());
        }
        let list = &*(buffer.as_ptr() as *const JOBOBJECT_BASIC_PROCESS_ID_LIST);
        let ids = std::slice::from_raw_parts(list.ProcessIdList.as_ptr(), (list.NumberOfProcessIdsInList as usize).min(256));
        Ok(ids.iter().map(|id| {
            let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, *id as u32);
            if process.is_null() { return format!("{id}: unavailable"); }
            let mut image = [0u16; 1024];
            let mut size = image.len() as u32;
            let result = if QueryFullProcessImageNameW(process, 0, image.as_mut_ptr(), &mut size) != 0 {
                String::from_utf16_lossy(&image[..size as usize])
            } else { "unavailable".into() };
            CloseHandle(process);
            format!("{id}: {result}")
        }).collect())
    }
}
