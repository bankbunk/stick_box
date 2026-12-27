use std::path::{Path, PathBuf};
use std::process::Command;

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
pub const CREATE_NO_WINDOW: u32 = 0x0800_0000;
#[cfg(windows)]
const BELOW_NORMAL_PRIORITY_CLASS: u32 = 0x0000_4000;
#[cfg(windows)]
const NORMAL_PRIORITY_CLASS: u32 = 0x0000_0020;

pub fn configure_hidden_command(cmd: &mut Command) {
    #[cfg(windows)]
    {
        cmd.creation_flags(CREATE_NO_WINDOW | NORMAL_PRIORITY_CLASS);
    }
    #[cfg(not(windows))]
    {
        let _ = cmd;
    }
}

#[allow(dead_code)]
pub fn configure_hidden_command_low_priority(cmd: &mut Command) {
    #[cfg(windows)]
    {
        cmd.creation_flags(CREATE_NO_WINDOW | BELOW_NORMAL_PRIORITY_CLASS);
    }
    #[cfg(not(windows))]
    {
        let _ = cmd;
    }
}

pub fn configure_tokio_hidden_command(cmd: &mut tokio::process::Command) {
    #[cfg(windows)]
    {
        cmd.creation_flags(CREATE_NO_WINDOW | NORMAL_PRIORITY_CLASS);
    }
    #[cfg(not(windows))]
    {
        let _ = cmd;
    }
}

pub fn configure_tokio_hidden_command_low_priority(cmd: &mut tokio::process::Command) {
    #[cfg(windows)]
    {
        cmd.creation_flags(CREATE_NO_WINDOW | BELOW_NORMAL_PRIORITY_CLASS);
    }
    #[cfg(not(windows))]
    {
        let _ = cmd;
    }
}

pub fn normalize_win_shell_path(path: &Path) -> String {
    let s = path.to_string_lossy().replace('/', "\\");
    if let Some(rest) = s.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{rest}")
    } else if let Some(rest) = s.strip_prefix(r"\\?\") {
        rest.to_string()
    } else {
        s
    }
}

#[cfg(windows)]
fn to_wide_null(s: &str) -> Vec<u16> {
    use std::os::windows::ffi::OsStrExt;
    let mut wide: Vec<u16> = std::ffi::OsStr::new(s).encode_wide().collect();
    wide.push(0);
    wide
}

#[cfg(windows)]
fn shell_open_path_win(path_str: &str) -> Result<(), String> {
    unsafe {
        let op = to_wide_null("open");
        let target = to_wide_null(path_str);
        let res = win_ffi::ShellExecuteW(
            std::ptr::null_mut(),
            op.as_ptr(),
            target.as_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            1, // SW_SHOWNORMAL
        );
        if res <= 32 {
            return Err(format!("Windows ShellExecute failed (code {res})."));
        }
        Ok(())
    }
}

#[cfg(windows)]
fn sh_open_folder_and_select_win(file_path: &str) -> Result<(), String> {
    let owned = file_path.to_string();
    // Run COM STA on a dedicated OS thread so we never conflict with Tokio/WebView2's MTA apartment
    std::thread::spawn(move || unsafe {
        let hr_init =
            win_ffi::CoInitializeEx(std::ptr::null_mut(), win_ffi::COINIT_APARTMENTTHREADED);
        let need_uninit = hr_init >= 0;

        let wide = to_wide_null(&owned);
        let mut full_pidl: *mut core::ffi::c_void = std::ptr::null_mut();
        let hr_parse = win_ffi::SHParseDisplayName(
            wide.as_ptr(),
            std::ptr::null_mut(),
            &mut full_pidl,
            0,
            std::ptr::null_mut(),
        );

        let result = if hr_parse >= 0 && !full_pidl.is_null() {
            let parent_pidl = win_ffi::ILClone(full_pidl);
            let child_pidl = win_ffi::ILFindLastID(full_pidl);
            let hr_open = if !parent_pidl.is_null()
                && !child_pidl.is_null()
                && win_ffi::ILRemoveLastID(parent_pidl) != 0
            {
                let items = [child_pidl];
                win_ffi::SHOpenFolderAndSelectItems(parent_pidl, 1, items.as_ptr(), 0)
            } else {
                win_ffi::SHOpenFolderAndSelectItems(full_pidl, 0, std::ptr::null(), 0)
            };
            if !parent_pidl.is_null() {
                win_ffi::ILFree(parent_pidl);
            }
            win_ffi::ILFree(full_pidl);
            if hr_open >= 0 {
                Ok(())
            } else {
                Err(format!(
                    "SHOpenFolderAndSelectItems failed (0x{:08x})",
                    hr_open as u32
                ))
            }
        } else {
            Err(format!(
                "SHParseDisplayName failed (0x{:08x})",
                hr_parse as u32
            ))
        };

        if need_uninit {
            win_ffi::CoUninitialize();
        }
        result
    })
    .join()
    .map_err(|_| "Explorer helper thread panicked.".to_string())?
}

pub fn reveal_in_explorer(path: &Path) -> Result<(), String> {
    #[cfg(windows)]
    {
        let norm = normalize_win_shell_path(path);
        let p = Path::new(&norm);

        if p.is_dir() {
            return shell_open_path_win(&norm);
        }

        if p.is_file() {
            if sh_open_folder_and_select_win(&norm).is_ok() {
                return Ok(());
            }
            let mut cmd = Command::new("explorer.exe");
            cmd.raw_arg(format!("/select,\"{}\"", norm.replace('"', "")));
            cmd.spawn()
                .map_err(|e| format!("Failed opening Explorer: {e}"))?;
            return Ok(());
        }

        if let Some(parent) = p.parent() {
            if parent.is_dir() {
                return shell_open_path_win(&normalize_win_shell_path(parent));
            }
        }

        Err("File and parent folder no longer exist on disk.".into())
    }
    #[cfg(not(windows))]
    {
        let _ = path;
        Ok(())
    }
}

pub fn open_with_default_app(path: &Path) -> Result<(), String> {
    let norm = normalize_win_shell_path(path);
    if !Path::new(&norm).exists() {
        return Err("File no longer exists on disk.".into());
    }
    #[cfg(windows)]
    {
        shell_open_path_win(&norm)
            .map_err(|e| format!("Could not open file with default app ({e})"))
    }
    #[cfg(not(windows))]
    {
        let _ = norm;
        Ok(())
    }
}

/// Resolves the user's real Desktop folder (respecting OneDrive / redirected Windows Shell Folders).
pub fn desktop_dir() -> PathBuf {
    #[cfg(windows)]
    {
        use winreg::enums::HKEY_CURRENT_USER;
        use winreg::RegKey;

        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        for subkey in [
            r"Software\Microsoft\Windows\CurrentVersion\Explorer\User Shell Folders",
            r"Software\Microsoft\Windows\CurrentVersion\Explorer\Shell Folders",
        ] {
            if let Ok(key) = hkcu.open_subkey(subkey) {
                if let Ok(raw) = key.get_value::<String, _>("Desktop") {
                    let expanded = expand_env_vars_simple(&raw);
                    let candidate = PathBuf::from(expanded.trim());
                    if candidate.is_dir() {
                        return candidate;
                    }
                }
            }
        }
        if let Some(profile) = std::env::var_os("USERPROFILE") {
            let p = PathBuf::from(profile).join("Desktop");
            if p.is_dir() {
                return p;
            }
        }
    }
    #[cfg(not(windows))]
    {
        if let Some(home) = std::env::var_os("HOME") {
            let p = PathBuf::from(home).join("Desktop");
            if p.is_dir() {
                return p;
            }
            return PathBuf::from(home);
        }
    }
    std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."))
}

#[cfg(windows)]
fn expand_env_vars_simple(raw: &str) -> String {
    let mut out = raw.to_string();
    for var in ["USERPROFILE", "OneDrive", "OneDriveConsumer", "HOMEPATH"] {
        let token = format!("%{var}%");
        if out.to_ascii_lowercase().contains(&token.to_ascii_lowercase()) {
            if let Ok(val) = std::env::var(var) {
                // Case-insensitive replace
                let mut rebuilt = String::with_capacity(out.len());
                let low = out.to_ascii_lowercase();
                let needle = token.to_ascii_lowercase();
                let mut pos = 0;
                while let Some(idx) = low[pos..].find(&needle) {
                    rebuilt.push_str(&out[pos..pos + idx]);
                    rebuilt.push_str(&val);
                    pos += idx + needle.len();
                }
                rebuilt.push_str(&out[pos..]);
                out = rebuilt;
            }
        }
    }
    out
}

#[cfg(windows)]
#[allow(dead_code)]
mod win_ffi {
    use core::ffi::c_void;

    pub type Handle = *mut c_void;

    pub const PROCESS_TERMINATE: u32 = 0x0001;
    pub const PROCESS_SET_QUOTA: u32 = 0x0100;

    pub const JOB_OBJECT_EXTENDED_LIMIT_INFORMATION_CLASS: u32 = 9;
    pub const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE: u32 = 0x0000_2000;
    pub const COINIT_APARTMENTTHREADED: u32 = 0x2;

    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    pub struct JobObjectBasicLimitInformation {
        pub per_process_user_time_limit: i64,
        pub per_job_user_time_limit: i64,
        pub limit_flags: u32,
        pub minimum_working_set_size: usize,
        pub maximum_working_set_size: usize,
        pub active_process_limit: u32,
        pub affinity: usize,
        pub priority_class: u32,
        pub scheduling_class: u32,
    }

    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    pub struct IoCounters {
        pub read_operation_count: u64,
        pub write_operation_count: u64,
        pub other_operation_count: u64,
        pub read_transfer_count: u64,
        pub write_transfer_count: u64,
        pub other_transfer_count: u64,
    }

    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    pub struct JobObjectExtendedLimitInformation {
        pub basic_limit_information: JobObjectBasicLimitInformation,
        pub io_info: IoCounters,
        pub process_memory_limit: usize,
        pub job_memory_limit: usize,
        pub peak_process_memory_used: usize,
        pub peak_job_memory_used: usize,
    }

    #[link(name = "kernel32")]
    extern "system" {
        pub fn CreateJobObjectW(lp_job_attributes: *mut c_void, lp_name: *const u16) -> Handle;
        pub fn SetInformationJobObject(
            h_job: Handle,
            job_object_information_class: u32,
            lp_job_object_information: *const c_void,
            cb_job_object_information_length: u32,
        ) -> i32;
        pub fn AssignProcessToJobObject(h_job: Handle, h_process: Handle) -> i32;
        pub fn OpenProcess(
            dw_desired_access: u32,
            b_inherit_handle: i32,
            dw_process_id: u32,
        ) -> Handle;
        pub fn TerminateProcess(h_process: Handle, u_exit_code: u32) -> i32;
        pub fn CloseHandle(h_object: Handle) -> i32;
    }

    #[link(name = "ole32")]
    extern "system" {
        pub fn CoInitializeEx(pv_reserved: *mut c_void, dw_co_init: u32) -> i32;
        pub fn CoUninitialize();
    }

    #[link(name = "shell32")]
    extern "system" {
        pub fn ShellExecuteW(
            hwnd: Handle,
            lp_operation: *const u16,
            lp_file: *const u16,
            lp_parameters: *const u16,
            lp_directory: *const u16,
            n_show_cmd: i32,
        ) -> isize;
        pub fn SHParseDisplayName(
            psz_name: *const u16,
            pbc: *mut c_void,
            ppidl: *mut *mut c_void,
            sfgao_in: u32,
            psfgao_out: *mut u32,
        ) -> i32;
        pub fn SHOpenFolderAndSelectItems(
            pidl_folder: *const c_void,
            cidl: u32,
            apidl: *const *const c_void,
            dw_flags: u32,
        ) -> i32;
        pub fn ILClone(pidl: *const c_void) -> *mut c_void;
        pub fn ILFindLastID(pidl: *const c_void) -> *const c_void;
        pub fn ILRemoveLastID(pidl: *mut c_void) -> i32;
        pub fn ILFree(pidl: *mut c_void);
    }
}

/// Ensures every spawned FFmpeg process terminates cleanly if Stick Box exits or crashes.
pub struct JobGuard {
    #[cfg(windows)]
    handle: win_ffi::Handle,
    active_pids: std::sync::Mutex<std::collections::HashSet<u32>>,
}

unsafe impl Send for JobGuard {}
unsafe impl Sync for JobGuard {}

impl JobGuard {
    pub fn new() -> Self {
        #[cfg(windows)]
        unsafe {
            let job = win_ffi::CreateJobObjectW(std::ptr::null_mut(), std::ptr::null());
            if !job.is_null() {
                let mut info = win_ffi::JobObjectExtendedLimitInformation::default();
                info.basic_limit_information.limit_flags =
                    win_ffi::JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
                let ok = win_ffi::SetInformationJobObject(
                    job,
                    win_ffi::JOB_OBJECT_EXTENDED_LIMIT_INFORMATION_CLASS,
                    &info as *const _ as *const core::ffi::c_void,
                    std::mem::size_of::<win_ffi::JobObjectExtendedLimitInformation>() as u32,
                );
                if ok == 0 {
                    win_ffi::CloseHandle(job);
                    return Self {
                        handle: std::ptr::null_mut(),
                        active_pids: std::sync::Mutex::new(std::collections::HashSet::new()),
                    };
                }
            }
            Self {
                handle: job,
                active_pids: std::sync::Mutex::new(std::collections::HashSet::new()),
            }
        }
        #[cfg(not(windows))]
        {
            Self {
                active_pids: std::sync::Mutex::new(std::collections::HashSet::new()),
            }
        }
    }

    pub fn assign_pid(&self, pid: u32) {
        if let Ok(mut set) = self.active_pids.lock() {
            set.insert(pid);
        }
        #[cfg(windows)]
        unsafe {
            if self.handle.is_null() {
                return;
            }
            let proc_handle = win_ffi::OpenProcess(
                win_ffi::PROCESS_SET_QUOTA | win_ffi::PROCESS_TERMINATE,
                0,
                pid,
            );
            if !proc_handle.is_null() {
                let _ = win_ffi::AssignProcessToJobObject(self.handle, proc_handle);
                win_ffi::CloseHandle(proc_handle);
            }
        }
    }

    pub fn release_pid(&self, pid: u32) {
        if let Ok(mut set) = self.active_pids.lock() {
            set.remove(&pid);
        }
    }

    pub fn terminate_all(&self) {
        let pids: Vec<u32> = self
            .active_pids
            .lock()
            .map(|mut set| set.drain().collect())
            .unwrap_or_default();
        for pid in pids {
            let _ = terminate_process(pid);
        }
    }
}

impl Default for JobGuard {
    fn default() -> Self {
        Self::new()
    }
}

impl Drop for JobGuard {
    fn drop(&mut self) {
        #[cfg(windows)]
        unsafe {
            if !self.handle.is_null() {
                win_ffi::CloseHandle(self.handle);
            }
        }
    }
}

#[allow(dead_code)]
pub fn terminate_process(pid: u32) -> bool {
    #[cfg(windows)]
    unsafe {
        let h = win_ffi::OpenProcess(win_ffi::PROCESS_TERMINATE, 0, pid);
        if h.is_null() {
            return false;
        }
        let ok = win_ffi::TerminateProcess(h, 1);
        win_ffi::CloseHandle(h);
        ok != 0
    }
    #[cfg(not(windows))]
    {
        let _ = pid;
        false
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_win_shell_paths_cleanly() {
        assert_eq!(
            normalize_win_shell_path(Path::new(r"\\?\D:\Stickers\clip #1, test.webm")),
            r"D:\Stickers\clip #1, test.webm"
        );
        assert_eq!(
            normalize_win_shell_path(Path::new(r"\\?\UNC\nas\media\a/b.mp4")),
            r"\\nas\media\a\b.mp4"
        );
    }

    #[test]
    fn desktop_dir_resolves_non_empty_path() {
        let d = desktop_dir();
        assert!(!d.as_os_str().is_empty());
    }

    #[cfg(all(windows, target_arch = "x86_64"))]
    #[test]
    fn job_object_struct_size_matches_win64() {
        assert_eq!(
            std::mem::size_of::<win_ffi::JobObjectBasicLimitInformation>(),
            64
        );
        assert_eq!(std::mem::size_of::<win_ffi::IoCounters>(), 48);
        assert_eq!(
            std::mem::size_of::<win_ffi::JobObjectExtendedLimitInformation>(),
            144
        );
    }

    #[cfg(windows)]
    #[test]
    fn job_guard_creates_valid_object() {
        let g = JobGuard::new();
        assert!(!g.handle.is_null());
    }
}
