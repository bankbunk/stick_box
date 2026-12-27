use std::path::Path;
use std::process::Command;

use sysinfo::System;

use crate::models::SystemProfile;
use crate::paths::AppPaths;
use crate::win_native::configure_hidden_command;

fn clean_cpu_name(raw: &str) -> String {
    let mut s = raw
        .replace("(R)", "")
        .replace("(TM)", "")
        .replace("CPU", "")
        .replace("Processor", "");
    if let Some(idx) = s.find('@') {
        s.truncate(idx);
    }
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

pub fn inspect_ffmpeg_version(ffmpeg_bin: &Path) -> Option<String> {
    let mut cmd = Command::new(ffmpeg_bin);
    cmd.arg("-version");
    configure_hidden_command(&mut cmd);
    let out = cmd.output().ok()?;
    if !out.status.success() {
        return None;
    }
    let txt = String::from_utf8_lossy(&out.stdout);
    txt.lines().next().map(|l| {
        l.trim()
            .strip_prefix("ffmpeg version ")
            .unwrap_or(l)
            .split(' ')
            .next()
            .unwrap_or(l)
            .to_string()
    })
}

pub fn probe_system(paths: &AppPaths) -> SystemProfile {
    // Targeted CPU-only refresh (avoids enumerating all OS processes/disks/networks via System::new_all)
    let mut sys = System::new();
    sys.refresh_cpu_all();

    let raw_cpu = sys
        .cpus()
        .first()
        .map(|c| c.brand().to_string())
        .unwrap_or_else(|| "Unknown CPU".to_string());
    let cpu_name = clean_cpu_name(&raw_cpu);
    let logical_cores = sys.cpus().len().max(1);
    let physical_cores = sys
        .physical_core_count()
        .unwrap_or((logical_cores / 2).max(1));

    let ffmpeg_path = paths.find_binary("ffmpeg");
    let ffprobe_path = paths.find_binary("ffprobe");
    let ffmpeg_version = ffmpeg_path
        .as_deref()
        .and_then(inspect_ffmpeg_version);
    let ffmpeg_ready = ffmpeg_path.is_some() && ffprobe_path.is_some();

    SystemProfile {
        app_version: paths.read_app_version(),
        portable_mode: paths.portable_mode,
        data_dir: paths.data_dir.to_string_lossy().to_string(),
        exe_dir: paths.exe_dir.to_string_lossy().to_string(),
        cpu_name,
        logical_cores,
        physical_cores,
        ffmpeg_path: ffmpeg_path.map(|p| p.to_string_lossy().to_string()),
        ffprobe_path: ffprobe_path.map(|p| p.to_string_lossy().to_string()),
        ffmpeg_version,
        ffmpeg_ready,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cleans_brand_cpu_strings() {
        assert_eq!(
            clean_cpu_name("Intel(R) Core(TM) i5-10400F CPU @ 2.90GHz"),
            "Intel Core i5-10400F"
        );
        assert_eq!(
            clean_cpu_name("AMD Ryzen 9 7950X 16-Core Processor"),
            "AMD Ryzen 9 7950X 16-Core"
        );
    }
}
