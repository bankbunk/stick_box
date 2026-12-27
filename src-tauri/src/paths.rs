use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::Serialize;

use crate::models::{AppSettings, CacheStats, ClearCacheResult};

static TMP_WRITE_SEQ: AtomicU64 = AtomicU64::new(1);

pub fn now_unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[derive(Debug, Clone)]
pub struct AppPaths {
    pub exe_dir: PathBuf,
    pub data_dir: PathBuf,
    pub portable_mode: bool,
}

impl AppPaths {
    pub fn resolve() -> Self {
        let exe_dir = std::env::current_exe()
            .ok()
            .and_then(|p| p.parent().map(|d| d.to_path_buf()))
            .unwrap_or_else(|| std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")));

        if is_dir_writable(&exe_dir) {
            Self {
                data_dir: exe_dir.clone(),
                exe_dir,
                portable_mode: true,
            }
        } else {
            let fallback = fallback_appdata_dir();
            let _ = fs::create_dir_all(&fallback);
            Self {
                exe_dir,
                data_dir: fallback,
                portable_mode: false,
            }
        }
    }

    #[cfg_attr(not(test), allow(dead_code))]
    pub fn from_dirs(exe_dir: PathBuf, data_dir: PathBuf, portable_mode: bool) -> Self {
        Self {
            exe_dir,
            data_dir,
            portable_mode,
        }
    }

    pub fn bin_dir(&self) -> PathBuf {
        self.exe_dir.join("bin")
    }

    pub fn updater_exe(&self) -> PathBuf {
        self.exe_dir.join("StickBox-Updater.exe")
    }

    pub fn settings_file(&self) -> PathBuf {
        self.data_dir.join("settings.json")
    }

    pub fn cache_dir(&self) -> PathBuf {
        self.data_dir.join("cache")
    }

    pub fn proxies_dir(&self) -> PathBuf {
        self.cache_dir().join("proxies")
    }

    pub fn thumbs_dir(&self) -> PathBuf {
        self.cache_dir().join("thumbs")
    }

    pub fn temp_dir(&self) -> PathBuf {
        self.cache_dir().join("temp")
    }

    pub fn projects_dir(&self) -> PathBuf {
        self.data_dir.join("projects")
    }

    pub fn fonts_cache_file(&self) -> PathBuf {
        self.cache_dir().join("fonts-cache.json")
    }

    pub fn read_app_version(&self) -> String {
        fs::read_to_string(self.exe_dir.join("version.txt"))
            .ok()
            .map(|s| s.trim().trim_start_matches('v').to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| env!("CARGO_PKG_VERSION").to_string())
    }

    pub fn find_binary(&self, stem: &str) -> Option<PathBuf> {
        let file = if cfg!(windows) {
            format!("{stem}.exe")
        } else {
            stem.to_string()
        };

        let candidates = [self.bin_dir().join(&file), self.exe_dir.join(&file)];
        for c in candidates {
            if c.is_file() {
                return Some(c);
            }
        }

        if let Some(path_var) = std::env::var_os("PATH") {
            for dir in std::env::split_paths(&path_var) {
                let candidate = dir.join(&file);
                if candidate.is_file() {
                    return Some(candidate);
                }
            }
        }
        None
    }

    /// Completes a staged self-update of `StickBox-Updater.exe` and cleans stale staging folders.
    pub fn finalize_staged_updater(&self) {
        let staged = self.exe_dir.join("StickBox-Updater.new.exe");
        let target = self.updater_exe();
        if staged.is_file() {
            for attempt in 0..5u32 {
                let _ = fs::remove_file(&target);
                if fs::rename(&staged, &target).is_ok() {
                    break;
                }
                if fs::copy(&staged, &target).is_ok() {
                    let _ = fs::remove_file(&staged);
                    break;
                }
                if attempt < 4 {
                    std::thread::sleep(std::time::Duration::from_millis(100));
                }
            }
        }

        let old_exe = self.exe_dir.join("StickBox.exe.old");
        if old_exe.is_file() {
            let _ = fs::remove_file(&old_exe);
        }

        for stale in ["_ffmpeg_staging", "_update_staging", "bin_new", "bin_old"] {
            let d = self.exe_dir.join(stale);
            if d.is_dir() {
                let _ = fs::remove_dir_all(&d);
            }
        }
    }

    pub fn load_settings(&self) -> AppSettings {
        let path = self.settings_file();
        match fs::read_to_string(&path) {
            Ok(raw) => serde_json::from_str::<AppSettings>(&raw).unwrap_or_default(),
            Err(_) => AppSettings::default(),
        }
    }

    pub fn save_settings(&self, settings: &AppSettings) -> Result<(), String> {
        atomic_write_json(&self.settings_file(), settings)
    }

    pub fn cache_stats(&self) -> CacheStats {
        let (proxy_bytes, proxy_count) = dir_usage(&self.proxies_dir());
        let (thumb_bytes, thumb_count) = dir_usage(&self.thumbs_dir());
        let (temp_bytes, temp_count) = dir_usage(&self.temp_dir());
        CacheStats {
            proxy_bytes,
            proxy_count,
            thumb_bytes,
            thumb_count,
            temp_bytes,
            total_bytes: proxy_bytes
                .saturating_add(thumb_bytes)
                .saturating_add(temp_bytes),
            total_files: proxy_count
                .saturating_add(thumb_count)
                .saturating_add(temp_count),
        }
    }

    pub fn clear_cache(&self) -> Result<ClearCacheResult, String> {
        let mut freed_bytes = 0u64;
        let mut files_removed = 0u64;
        for dir in [self.proxies_dir(), self.thumbs_dir(), self.temp_dir()] {
            let (b, c) = clear_dir_contents(&dir);
            freed_bytes = freed_bytes.saturating_add(b);
            files_removed = files_removed.saturating_add(c);
        }
        Ok(ClearCacheResult {
            freed_bytes,
            files_removed,
        })
    }

    pub fn cleanup_temp(&self) {
        let _ = clear_dir_contents(&self.temp_dir());
    }
}

pub fn atomic_write_json<T: Serialize + ?Sized>(path: &Path, val: &T) -> Result<(), String> {
    let json = serde_json::to_string_pretty(val).map_err(|e| e.to_string())?;
    atomic_write_bytes(path, json.as_bytes())
}

pub fn atomic_write_bytes(path: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Cannot create directory {}: {e}", parent.display()))?;
    }
    let seq = TMP_WRITE_SEQ.fetch_add(1, Ordering::Relaxed);
    let fname = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("file");
    let tmp = path.with_file_name(format!(".{fname}.{}.{seq}.tmp", std::process::id()));
    fs::write(&tmp, bytes).map_err(|e| format!("Failed writing {}: {e}", tmp.display()))?;
    if fs::rename(&tmp, path).is_err() {
        let copy_res = fs::copy(&tmp, path);
        let _ = fs::remove_file(&tmp);
        copy_res.map_err(|e| format!("Failed saving {}: {e}", path.display()))?;
    }
    Ok(())
}

pub fn sanitize_file_segment(raw: &str, fallback: &str) -> String {
    let cleaned: String = raw
        .trim()
        .chars()
        .filter(|c| {
            !matches!(
                c,
                '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*' | '\0'
            ) && !c.is_control()
        })
        .collect();
    let trimmed = cleaned.trim_matches(|c| c == '.' || c == ' ');
    if trimmed.is_empty() || trimmed == "." || trimmed == ".." {
        fallback.to_string()
    } else {
        trimmed.chars().take(120).collect()
    }
}

fn dir_usage(dir: &Path) -> (u64, u64) {
    let Ok(rd) = fs::read_dir(dir) else {
        return (0, 0);
    };
    let mut bytes = 0u64;
    let mut files = 0u64;
    for entry in rd.flatten() {
        let p = entry.path();
        if p.is_file() {
            if let Ok(m) = entry.metadata() {
                bytes = bytes.saturating_add(m.len());
                files = files.saturating_add(1);
            }
        } else if p.is_dir() {
            let (b, c) = dir_usage(&p);
            bytes = bytes.saturating_add(b);
            files = files.saturating_add(c);
        }
    }
    (bytes, files)
}

fn clear_dir_contents(dir: &Path) -> (u64, u64) {
    let Ok(rd) = fs::read_dir(dir) else {
        return (0, 0);
    };
    let mut freed = 0u64;
    let mut removed = 0u64;
    for entry in rd.flatten() {
        let p = entry.path();
        if p.is_file() {
            let sz = entry.metadata().map(|m| m.len()).unwrap_or(0);
            if fs::remove_file(&p).is_ok() {
                freed = freed.saturating_add(sz);
                removed = removed.saturating_add(1);
            }
        } else if p.is_dir() {
            let (b, c) = clear_dir_contents(&p);
            freed = freed.saturating_add(b);
            removed = removed.saturating_add(c);
            let _ = fs::remove_dir(&p);
        }
    }
    (freed, removed)
}

fn is_dir_writable(dir: &Path) -> bool {
    let probe = dir.join(format!(".stickbox_probe_{}.tmp", std::process::id()));
    match fs::write(&probe, b"ok") {
        Ok(_) => {
            let _ = fs::remove_file(&probe);
            true
        }
        Err(_) => false,
    }
}

fn fallback_appdata_dir() -> PathBuf {
    if let Some(appdata) = std::env::var_os("APPDATA") {
        return PathBuf::from(appdata).join("StickBox");
    }
    if let Some(home) = std::env::var_os("HOME") {
        return PathBuf::from(home).join(".config").join("stick-box");
    }
    PathBuf::from(".")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::OutputDestination;

    fn make_temp_paths(tag: &str) -> (PathBuf, AppPaths) {
        let root = std::env::temp_dir().join(format!(
            "stickbox_paths_test_{}_{}",
            tag,
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        let paths = AppPaths::from_dirs(root.clone(), root.clone(), true);
        (root, paths)
    }

    #[test]
    fn settings_roundtrip_atomic_write() {
        let (root, paths) = make_temp_paths("settings");
        let mut s = AppSettings::default();
        assert_eq!(s.export_destination, OutputDestination::Desktop);
        s.export_destination = OutputDestination::Custom;
        s.custom_output_dir = Some("D:\\Stickers".into());
        s.last_font_family = "Borna".into();

        paths.save_settings(&s).unwrap();
        let loaded = paths.load_settings();
        assert_eq!(loaded.export_destination, OutputDestination::Custom);
        assert_eq!(loaded.custom_output_dir.as_deref(), Some("D:\\Stickers"));
        assert_eq!(loaded.last_font_family, "Borna");

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn finalize_staged_updater_swaps_and_cleans() {
        let (root, paths) = make_temp_paths("updater_finalize");
        fs::write(paths.updater_exe(), b"old-updater").unwrap();
        fs::write(root.join("StickBox-Updater.new.exe"), b"new-updater").unwrap();
        fs::write(root.join("StickBox.exe.old"), b"stale-old").unwrap();
        fs::create_dir_all(root.join("_update_staging")).unwrap();
        fs::create_dir_all(root.join("bin_old")).unwrap();

        paths.finalize_staged_updater();

        assert_eq!(fs::read(paths.updater_exe()).unwrap(), b"new-updater");
        assert!(!root.join("StickBox-Updater.new.exe").exists());
        assert!(!root.join("StickBox.exe.old").exists());
        assert!(!root.join("_update_staging").exists());
        assert!(!root.join("bin_old").exists());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn cache_stats_and_clear_cache_preserve_fonts_index() {
        let (root, paths) = make_temp_paths("cache");
        fs::create_dir_all(paths.proxies_dir()).unwrap();
        fs::create_dir_all(paths.thumbs_dir()).unwrap();
        fs::create_dir_all(paths.temp_dir()).unwrap();

        fs::write(paths.proxies_dir().join("a.mp4"), vec![1u8; 1024]).unwrap();
        fs::write(paths.thumbs_dir().join("b.jpg"), vec![2u8; 512]).unwrap();
        fs::write(paths.temp_dir().join("c.tmp"), vec![3u8; 256]).unwrap();
        fs::write(paths.fonts_cache_file(), b"{\"ok\":true}").unwrap();

        let stats = paths.cache_stats();
        assert_eq!(stats.proxy_bytes, 1024);
        assert_eq!(stats.proxy_count, 1);
        assert_eq!(stats.thumb_bytes, 512);
        assert_eq!(stats.thumb_count, 1);
        assert_eq!(stats.temp_bytes, 256);
        assert_eq!(stats.total_bytes, 1792);
        assert_eq!(stats.total_files, 3);

        let cleared = paths.clear_cache().unwrap();
        assert_eq!(cleared.freed_bytes, 1792);
        assert_eq!(cleared.files_removed, 3);
        assert!(paths.fonts_cache_file().is_file());
        assert_eq!(paths.cache_stats().total_bytes, 0);

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn find_binary_prefers_portable_bin_dir() {
        let (root, paths) = make_temp_paths("bin_lookup");
        fs::create_dir_all(paths.bin_dir()).unwrap();
        let bin_name = if cfg!(windows) {
            "stickbox_dummy_tool.exe"
        } else {
            "stickbox_dummy_tool"
        };
        let bin_target = paths.bin_dir().join(bin_name);
        let root_target = root.join(bin_name);
        fs::write(&root_target, b"root").unwrap();
        fs::write(&bin_target, b"bin").unwrap();

        let found = paths.find_binary("stickbox_dummy_tool").unwrap();
        assert_eq!(found, bin_target);

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn sanitize_file_segment_strips_illegal_chars() {
        assert_eq!(sanitize_file_segment("clip:01*test?.mp4", "x"), "clip01test.mp4");
        assert_eq!(sanitize_file_segment("..", "fallback"), "fallback");
        assert_eq!(sanitize_file_segment("   ", "fallback"), "fallback");
    }
}
