use sha2::{Digest, Sha256};
use std::{
    ffi::OsString,
    fs::File,
    io::Read,
    net::{Ipv4Addr, Ipv6Addr},
    os::windows::{ffi::OsStringExt, fs::OpenOptionsExt},
    path::{Path, PathBuf},
};
use windows_sys::Win32::{
    Foundation::{CloseHandle, ERROR_INSUFFICIENT_BUFFER, FILETIME, HANDLE},
    NetworkManagement::IpHelper::{GetExtendedTcpTable, MIB_TCP6ROW_OWNER_PID, MIB_TCPROW_OWNER_PID, TCP_TABLE_OWNER_PID_LISTENER},
    Networking::WinSock::{AF_INET, AF_INET6},
    System::{
        RemoteDesktop::ProcessIdToSessionId,
        Threading::{GetProcessTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, QueryFullProcessImageNameW},
    },
};

const MAGPIE_HASH: &str = "e24c47c6fa5520aa085cb9756cb18c2c53bb0fabdf8623cab16b8cd221b70950";
const OWNER_ERROR: &str = "找不到当前 Windows 会话中的 Magpie 网关。请从系统托盘打开 Magpie 的提供商页。";

fn rows<T: Copy>(family: u16) -> Result<Vec<T>, &'static str> {
    let mut size = 0u32;
    let status = unsafe { GetExtendedTcpTable(std::ptr::null_mut(), &mut size, 0, family.into(), TCP_TABLE_OWNER_PID_LISTENER, 0) };
    if status != ERROR_INSUFFICIENT_BUFFER || !(4..=16 * 1024 * 1024).contains(&size) {
        return Err(OWNER_ERROR);
    }
    // Both Windows PID tables begin with a DWORD count followed by DWORD-aligned rows.
    let mut table = vec![0u32; (size as usize).div_ceil(size_of::<u32>())];
    let status = unsafe { GetExtendedTcpTable(table.as_mut_ptr().cast(), &mut size, 0, family.into(), TCP_TABLE_OWNER_PID_LISTENER, 0) };
    let count = table[0] as usize;
    if status != 0 || size < 4 || count > (size as usize - 4) / size_of::<T>() {
        return Err(OWNER_ERROR);
    }
    let first = unsafe { table.as_ptr().add(1).cast::<T>() };
    Ok((0..count).map(|index| unsafe { first.add(index).read_unaligned() }).collect())
}

fn owner(host: &str, port: u16) -> Result<u32, &'static str> {
    let mut ids = Vec::new();
    if host != "[::1]" {
        ids.extend(rows::<MIB_TCPROW_OWNER_PID>(AF_INET)?.into_iter().filter_map(|row| {
            let addr = Ipv4Addr::from(row.dwLocalAddr.to_ne_bytes());
            (u16::from_be(row.dwLocalPort as u16) == port && (addr.is_unspecified() || addr == Ipv4Addr::LOCALHOST)).then_some(row.dwOwningPid)
        }));
    }
    if host != "127.0.0.1" || ids.is_empty() {
        ids.extend(rows::<MIB_TCP6ROW_OWNER_PID>(AF_INET6)?.into_iter().filter_map(|row| {
            let addr = Ipv6Addr::from(row.ucLocalAddr);
            let matches = addr.is_unspecified() || match host {
                "127.0.0.1" => addr.to_ipv4_mapped() == Some(Ipv4Addr::LOCALHOST),
                "[::1]" => addr == Ipv6Addr::LOCALHOST,
                _ => addr == Ipv6Addr::LOCALHOST || addr.to_ipv4_mapped() == Some(Ipv4Addr::LOCALHOST),
            };
            (u16::from_be(row.dwLocalPort as u16) == port && matches).then_some(row.dwOwningPid)
        }));
    }
    ids.sort_unstable();
    ids.dedup();
    match ids.as_slice() { [pid] if *pid != 0 => Ok(*pid), _ => Err(OWNER_ERROR) }
}

struct Process(HANDLE);
impl Drop for Process {
    fn drop(&mut self) { unsafe { CloseHandle(self.0) }; }
}

fn image(pid: u32) -> Result<(PathBuf, u64), &'static str> {
    let (mut current, mut target) = (0, 0);
    if unsafe { ProcessIdToSessionId(std::process::id(), &mut current) } == 0
        || unsafe { ProcessIdToSessionId(pid, &mut target) } == 0 || current != target {
        return Err(OWNER_ERROR);
    }
    let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
    if handle.is_null() { return Err(OWNER_ERROR); }
    let process = Process(handle);
    let mut names = vec![0u16; 32768];
    let mut length = names.len() as u32;
    let (mut created, mut exited, mut kernel, mut user) = (FILETIME::default(), FILETIME::default(), FILETIME::default(), FILETIME::default());
    if unsafe { QueryFullProcessImageNameW(process.0, 0, names.as_mut_ptr(), &mut length) } == 0
        || unsafe { GetProcessTimes(process.0, &mut created, &mut exited, &mut kernel, &mut user) } == 0 {
        return Err(OWNER_ERROR);
    }
    Ok((PathBuf::from(OsString::from_wide(&names[..length as usize])), (u64::from(created.dwHighDateTime) << 32) | u64::from(created.dwLowDateTime)))
}

fn verified_file(path: &Path) -> Result<File, &'static str> {
    let error = "此 Magpie 版本的桌面入口尚未验证。请从系统托盘打开 Magpie 的提供商页。";
    // Allow other readers, but hold the verified executable against writes and replacement while launching.
    let mut file = File::options().read(true).share_mode(1).open(path).map_err(|_| error)?;
    if file.metadata().map_err(|_| error)?.len() != 56651776 { return Err(error); }
    let mut hash = Sha256::new();
    let mut bytes = [0u8; 65536];
    loop {
        let count = file.read(&mut bytes).map_err(|_| error)?;
        if count == 0 { break; }
        hash.update(&bytes[..count]);
    }
    if format!("{:x}", hash.finalize()) != MAGPIE_HASH { return Err(error); }
    Ok(file)
}

pub fn open_providers(raw: &str) -> Result<(), &'static str> {
    let invalid = "请输入本机 Magpie HTTP 网关地址";
    let url = tauri::Url::parse(raw).map_err(|_| invalid)?;
    let host = url.host_str().ok_or(invalid)?;
    if raw.len() > 200 || !raw.starts_with("http://") || !["127.0.0.1", "localhost", "[::1]"].contains(&host)
        || !url.username().is_empty() || url.password().is_some() || url.path() != "/" || url.query().is_some() || url.fragment().is_some() {
        return Err(invalid);
    }
    let port = url.port_or_known_default().ok_or(invalid)?;
    let pid = owner(host, port)?;
    let identity = image(pid)?;
    let program = &identity.0;
    let _verified = verified_file(program)?;
    if owner(host, port)? != pid || image(pid)? != identity { return Err(OWNER_ERROR); }
    std::process::Command::new(program)
        .args(["gui", "providers"])
        .current_dir(program.parent().ok_or(OWNER_ERROR)?)
        .spawn()
        .map_err(|_| "无法打开 Magpie 的提供商页")?;
    Ok(())
}
