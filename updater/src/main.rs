use std::env;
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::thread;
use std::time::Duration;

use semver::Version;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

const GITHUB_REPO: &str = "bankbunk/stick_box";
const FFMPEG_REPO: &str = "BtbN/FFmpeg-Builds";
const UPDATER_VERSION: &str = env!("CARGO_PKG_VERSION");

const APP_EXE_NAME: &str = "StickBox.exe";
const UPDATER_EXE_NAME: &str = "StickBox-Updater.exe";
const UPDATER_STAGED_NAME: &str = "StickBox-Updater.new.exe";
const UPDATE_ZIP_NAME: &str = "StickBox-update-win64.zip";

#[derive(Debug, Deserialize)]
struct GhRelease {
    tag_name: String,
    #[serde(default)]
    name: String,
    #[serde(default)]
    assets: Vec<GhAsset>,
}

#[derive(Debug, Deserialize)]
struct GhAsset {
    #[serde(default)]
    id: u64,
    name: String,
    size: u64,
    #[serde(default)]
    updated_at: String,
    #[serde(default)]
    digest: Option<String>,
    browser_download_url: String,
}

#[derive(Debug, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct InstalledFfmpegMeta {
    asset_id: Option<u64>,
    updated_at: Option<String>,
    digest: Option<String>,
    release_name: Option<String>,
}

fn main() {
    let args: Vec<String> = env::args().skip(1).collect();
    let exe_dir = env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.to_path_buf()))
        .unwrap_or_else(|| env::current_dir().unwrap_or_else(|_| PathBuf::from(".")));

    if let Some(pos) = args.iter().position(|a| a == "--apply") {
        let staging = args.get(pos + 1).map(PathBuf::from);
        let wait_pid = args
            .iter()
            .position(|a| a == "--wait-pid")
            .and_then(|p| args.get(p + 1))
            .and_then(|s| s.parse::<u32>().ok());
        let relaunch = args.iter().any(|a| a == "--relaunch");

        if let Some(st) = staging {
            if let Err(e) = apply_staged_update(&exe_dir, &st, wait_pid, relaunch) {
                eprintln!("[StickBox-Updater] Apply failed: {e}");
                std::process::exit(1);
            }
            return;
        }
    }

    let update_ffmpeg_only = args.iter().any(|a| a == "--ffmpeg");
    let force = args.iter().any(|a| a == "--force");
    let skip_verify = args.iter().any(|a| a == "--skip-verify");

    println!();
    println!("  =========================================");
    println!("    Stick Box Updater (v{UPDATER_VERSION})");
    println!("  =========================================");
    println!("  Folder: {}", exe_dir.display());
    println!();

    let result = if update_ffmpeg_only {
        run_ffmpeg_update(&exe_dir, force, skip_verify)
    } else {
        run_interactive_app_update(&exe_dir, force, skip_verify)
    };

    match result {
        Ok(should_offer_launch) => {
            if should_offer_launch {
                println!();
                print!("  Press [Enter] to launch Stick Box (or type q + Enter to exit): ");
                let _ = io::stdout().flush();
                let mut input = String::new();
                if io::stdin().read_line(&mut input).is_ok()
                    && !input.trim().eq_ignore_ascii_case("q")
                {
                    let app_exe = exe_dir.join(APP_EXE_NAME);
                    if app_exe.is_file() {
                        let _ = Command::new(&app_exe).spawn();
                    }
                }
            }
        }
        Err(e) => {
            println!();
            eprintln!("  [ERROR] {e}");
            println!();
            print!("  Press [Enter] to close...");
            let _ = io::stdout().flush();
            let mut buf = String::new();
            let _ = io::stdin().read_line(&mut buf);
            std::process::exit(1);
        }
    }
}

fn http_client() -> Result<reqwest::blocking::Client, String> {
    reqwest::blocking::Client::builder()
        .user_agent(format!("StickBox-Updater/{UPDATER_VERSION}"))
        .timeout(Duration::from_secs(600))
        .build()
        .map_err(|e| format!("HTTP client init failed: {e}"))
}

fn read_local_version(exe_dir: &Path) -> String {
    fs::read_to_string(exe_dir.join("version.txt"))
        .ok()
        .map(|s| s.trim().trim_start_matches('v').to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "0.0.0".into())
}

fn is_newer_version(local_ver: &str, latest_ver: &str) -> bool {
    let l = local_ver.trim().trim_start_matches('v');
    let r = latest_ver.trim().trim_start_matches('v');
    match (Version::parse(l), Version::parse(r)) {
        (Ok(cur), Ok(lat)) => lat > cur,
        _ => r != l,
    }
}

fn apply_staged_update(
    exe_dir: &Path,
    staging: &Path,
    wait_pid: Option<u32>,
    relaunch: bool,
) -> Result<(), String> {
    if let Some(pid) = wait_pid {
        wait_for_pid_exit(pid, Duration::from_secs(20));
    }

    let app_exe = exe_dir.join(APP_EXE_NAME);
    wait_until_writable(&app_exe, Duration::from_secs(15))?;

    let staged_app = staging.join(APP_EXE_NAME);
    if !staged_app.is_file() {
        return Err(format!("Staged {APP_EXE_NAME} missing."));
    }

    swap_binary_atomically(&staged_app, &app_exe)?;

    let staged_ver = staging.join("version.txt");
    if staged_ver.is_file() {
        fs::copy(&staged_ver, exe_dir.join("version.txt"))
            .map_err(|e| format!("Failed updating version.txt: {e}"))?;
    }

    // Stage updated updater binary for StickBox.exe to swap safely on next startup
    let staged_updater = staging.join(UPDATER_EXE_NAME);
    if staged_updater.is_file() {
        let _ = fs::copy(&staged_updater, exe_dir.join(UPDATER_STAGED_NAME));
    }

    let _ = fs::remove_dir_all(staging);

    if relaunch && app_exe.is_file() {
        let _ = Command::new(&app_exe).spawn();
    }
    Ok(())
}

fn run_interactive_app_update(exe_dir: &Path, force: bool, skip_verify: bool) -> Result<bool, String> {
    let local_ver = read_local_version(exe_dir);
    println!("  Installed version : v{local_ver}");
    print!("  Checking GitHub Releases ({GITHUB_REPO})... ");
    let _ = io::stdout().flush();

    let client = http_client()?;
    let url = format!("https://api.github.com/repos/{GITHUB_REPO}/releases/latest");
    let resp = client
        .get(&url)
        .header("Accept", "application/vnd.github+json")
        .send()
        .map_err(|e| format!("Network request failed: {e}"))?;

    if !resp.status().is_success() {
        return Err(format!("GitHub returned HTTP {}", resp.status().as_u16()));
    }
    let rel: GhRelease = resp
        .json()
        .map_err(|e| format!("Invalid GitHub JSON: {e}"))?;
    let latest_ver = rel.tag_name.trim_start_matches('v').to_string();
    println!("v{latest_ver}");

    let has_update = is_newer_version(&local_ver, &latest_ver);

    if !has_update && !force {
        println!();
        println!("  [OK] Stick Box is already up to date (v{latest_ver}).");
        println!("       Tip: run `StickBox-Updater.exe --ffmpeg` to update bundled FFmpeg.");
        return Ok(true);
    }

    let asset = rel
        .assets
        .iter()
        .find(|a| a.name.eq_ignore_ascii_case(UPDATE_ZIP_NAME))
        .ok_or_else(|| format!("Release does not contain {UPDATE_ZIP_NAME}."))?;
    let checksums = rel.assets.iter().find(|a| {
        a.name.eq_ignore_ascii_case("SHA256SUMS.txt")
            || a.name.eq_ignore_ascii_case("checksums.txt")
    });

    let app_exe = exe_dir.join(APP_EXE_NAME);
    if app_exe.is_file() && !is_file_unlocked(&app_exe) {
        println!();
        println!("  [!] {APP_EXE_NAME} is currently running.");
        println!("      Please close Stick Box so the update can be applied in place...");
        while !is_file_unlocked(&app_exe) {
            thread::sleep(Duration::from_millis(500));
        }
        println!("  [OK] Stick Box closed.");
    }

    let staging = exe_dir.join("_update_staging");
    let _ = fs::remove_dir_all(&staging);
    fs::create_dir_all(&staging).map_err(|e| format!("Cannot create staging folder: {e}"))?;
    let zip_path = staging.join("update.zip");

    println!();
    println!(
        "  Downloading {UPDATE_ZIP_NAME} ({:.2} MB)...",
        asset.size as f64 / 1_048_576.0
    );
    download_with_bar(&client, &asset.browser_download_url, &zip_path, asset.size)?;

    let expected_sha256: Option<String> = asset
        .digest
        .as_deref()
        .and_then(|d| d.strip_prefix("sha256:"))
        .map(|s| s.to_string())
        .or_else(|| {
            let cs_asset = checksums?;
            let cs_text = client
                .get(&cs_asset.browser_download_url)
                .send()
                .ok()?
                .text()
                .ok()?;
            find_checksum(&cs_text, UPDATE_ZIP_NAME)
        });

    if let Some(expected) = expected_sha256 {
        print!("  Verifying SHA-256 checksum... ");
        let _ = io::stdout().flush();
        let actual = sha256_file(&zip_path)?;
        if !actual.eq_ignore_ascii_case(&expected) {
            let _ = fs::remove_dir_all(&staging);
            return Err("SHA-256 mismatch! Update aborted.".into());
        }
        println!("VERIFIED");
    } else if !skip_verify {
        let _ = fs::remove_dir_all(&staging);
        return Err(
            "Release is missing a SHA-256 checksum. Aborted for safety (pass --skip-verify to override)."
                .into(),
        );
    } else {
        println!("  [!] SHA-256 verification skipped (--skip-verify).");
    }

    print!("  Extracting and applying in-place... ");
    let _ = io::stdout().flush();
    extract_flat_zip(&zip_path, &staging)?;
    let _ = fs::remove_file(&zip_path);

    let staged_app = staging.join(APP_EXE_NAME);
    if !staged_app.is_file() {
        let _ = fs::remove_dir_all(&staging);
        return Err(format!("Archive did not contain {APP_EXE_NAME}."));
    }

    swap_binary_atomically(&staged_app, &app_exe)?;
    fs::write(exe_dir.join("version.txt"), format!("{latest_ver}\n"))
        .map_err(|e| format!("Failed updating version.txt: {e}"))?;

    let staged_updater = staging.join(UPDATER_EXE_NAME);
    if staged_updater.is_file() {
        let _ = fs::copy(&staged_updater, exe_dir.join(UPDATER_STAGED_NAME));
    }

    let _ = fs::remove_dir_all(&staging);
    println!("DONE!");
    println!();
    println!(
        "  [OK] Updated Stick Box to v{latest_ver} (settings.json, projects/, cache/, and bin/ untouched)."
    );
    Ok(true)
}

fn run_ffmpeg_update(exe_dir: &Path, force: bool, skip_verify: bool) -> Result<bool, String> {
    print!("  Checking latest Windows FFmpeg ({FFMPEG_REPO})... ");
    let _ = io::stdout().flush();

    let client = http_client()?;
    let url = format!("https://api.github.com/repos/{FFMPEG_REPO}/releases/latest");
    let resp = client
        .get(&url)
        .header("Accept", "application/vnd.github+json")
        .send()
        .map_err(|e| format!("Network request failed: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("GitHub returned HTTP {}", resp.status().as_u16()));
    }
    let rel: GhRelease = resp.json().map_err(|e| format!("Invalid JSON: {e}"))?;
    let asset = rel
        .assets
        .iter()
        .find(|a| a.name.eq_ignore_ascii_case("ffmpeg-master-latest-win64-gpl-shared.zip"))
        .or_else(|| {
            rel.assets
                .iter()
                .find(|a| a.name.contains("win64-gpl-shared") && a.name.ends_with(".zip"))
        })
        .ok_or_else(|| "No win64-gpl-shared.zip asset found.".to_string())?;
    let build_date = asset.updated_at.get(..10).unwrap_or("latest");
    println!("build {build_date}");

    let bin_live = exe_dir.join("bin");
    let meta_path = bin_live.join("ffmpeg-release.json");
    if !force && bin_live.join("ffmpeg.exe").is_file() {
        if let Ok(raw) = fs::read_to_string(&meta_path) {
            if let Ok(meta) = serde_json::from_str::<InstalledFfmpegMeta>(&raw) {
                let up_to_date = if let (Some(a), Some(b)) = (&meta.digest, &asset.digest) {
                    a.eq_ignore_ascii_case(b)
                } else if let Some(loc_id) = meta.asset_id {
                    asset.id > 0 && loc_id == asset.id
                } else {
                    false
                };
                if up_to_date {
                    println!();
                    println!("  [OK] FFmpeg is already up to date (build {build_date}).");
                    println!("       Location: {}", bin_live.display());
                    return Ok(true);
                }
            }
        }
    }

    let staging = exe_dir.join("_ffmpeg_staging");
    let _ = fs::remove_dir_all(&staging);
    fs::create_dir_all(&staging).map_err(|e| format!("Cannot create staging dir: {e}"))?;
    let zip_path = staging.join("ffmpeg.zip");

    println!(
        "  Downloading {} ({:.1} MB)...",
        asset.name,
        asset.size as f64 / 1_048_576.0
    );
    if let Err(e) = download_with_bar(&client, &asset.browser_download_url, &zip_path, asset.size) {
        let _ = fs::remove_dir_all(&staging);
        return Err(e);
    }

    if let Some(expected_hex) = asset
        .digest
        .as_deref()
        .and_then(|d| d.strip_prefix("sha256:"))
    {
        print!("  Verifying SHA-256 checksum... ");
        let _ = io::stdout().flush();
        let actual = sha256_file(&zip_path)?;
        if !actual.eq_ignore_ascii_case(expected_hex) {
            let _ = fs::remove_dir_all(&staging);
            return Err("SHA-256 mismatch on downloaded FFmpeg zip.".into());
        }
        println!("VERIFIED");
    } else if !skip_verify {
        let _ = fs::remove_dir_all(&staging);
        return Err("FFmpeg asset is missing a SHA-256 digest (pass --skip-verify to override).".into());
    }

    print!("  Extracting ffmpeg, ffprobe & DLLs... ");
    let _ = io::stdout().flush();
    let bin_new = exe_dir.join("bin_new");
    let _ = fs::remove_dir_all(&bin_new);
    fs::create_dir_all(&bin_new).map_err(|e| e.to_string())?;
    if let Err(e) = extract_ffmpeg_bin(&zip_path, &bin_new) {
        let _ = fs::remove_dir_all(&staging);
        let _ = fs::remove_dir_all(&bin_new);
        return Err(e);
    }
    let _ = fs::remove_dir_all(&staging);

    // M7 + #15: Smoke-test ffprobe presence + libvpx-vp9 + libx264 before swapping ./bin/
    let test_ff = bin_new.join("ffmpeg.exe");
    let test_fp = bin_new.join("ffprobe.exe");
    if !test_fp.is_file() {
        let _ = fs::remove_dir_all(&bin_new);
        return Err("Downloaded FFmpeg archive is missing ffprobe.exe.".into());
    }
    let enc_out = Command::new(&test_ff)
        .args(["-hide_banner", "-encoders"])
        .output()
        .map_err(|e| {
            let _ = fs::remove_dir_all(&bin_new);
            format!("Failed smoke-testing ffmpeg.exe: {e}")
        })?;
    let enc_txt = String::from_utf8_lossy(&enc_out.stdout);
    if !enc_out.status.success() || !enc_txt.contains("libvpx-vp9") || !enc_txt.contains("libx264") {
        let _ = fs::remove_dir_all(&bin_new);
        return Err("Downloaded FFmpeg build failed libvpx-vp9 / libx264 verification.".into());
    }

    let meta = InstalledFfmpegMeta {
        asset_id: if asset.id > 0 { Some(asset.id) } else { None },
        updated_at: Some(asset.updated_at.clone()),
        digest: asset.digest.clone(),
        release_name: Some(rel.name.clone()),
    };
    if let Ok(raw) = serde_json::to_string_pretty(&meta) {
        let _ = fs::write(bin_new.join("ffmpeg-release.json"), raw);
    }

    let bin_old = exe_dir.join("bin_old");
    let _ = fs::remove_dir_all(&bin_old);
    if bin_live.exists() {
        if let Err(e) = fs::rename(&bin_live, &bin_old) {
            let _ = fs::remove_dir_all(&bin_new);
            return Err(format!("Cannot swap bin/ (close running FFmpeg first): {e}"));
        }
    }
    if let Err(e) = fs::rename(&bin_new, &bin_live) {
        if bin_old.exists() {
            let _ = fs::rename(&bin_old, &bin_live);
        }
        let _ = fs::remove_dir_all(&bin_new);
        return Err(format!("Failed activating bin/: {e}"));
    }
    let _ = fs::remove_dir_all(&bin_old);
    println!("DONE!");
    println!(
        "  [OK] FFmpeg (build {build_date}) updated in {}",
        bin_live.display()
    );
    Ok(true)
}

fn swap_binary_atomically(staged: &Path, target: &Path) -> Result<(), String> {
    let backup = target.with_extension("exe.old");
    let _ = fs::remove_file(&backup);

    if target.is_file() {
        fs::rename(target, &backup).map_err(|e| format!("Failed backing up current exe: {e}"))?;
    }

    let install_res: io::Result<()> = fs::rename(staged, target).or_else(|_| {
        fs::copy(staged, target)?;
        let _ = fs::remove_file(staged);
        Ok(())
    });

    if let Err(e) = install_res {
        // Automatic rollback
        if backup.is_file() {
            let _ = fs::rename(&backup, target);
        }
        return Err(format!("Failed installing new binary (rolled back): {e}"));
    }
    let _ = fs::remove_file(&backup);
    Ok(())
}

fn download_with_bar(
    client: &reqwest::blocking::Client,
    url: &str,
    dest: &Path,
    expected_size: u64,
) -> Result<(), String> {
    let mut resp = client
        .get(url)
        .send()
        .map_err(|e| format!("Download failed: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("HTTP {}", resp.status().as_u16()));
    }
    let total = resp.content_length().unwrap_or(expected_size);
    let mut out = File::create(dest).map_err(|e| format!("Create file failed: {e}"))?;
    let mut buf = [0u8; 65536];
    let mut done: u64 = 0;

    loop {
        let n = resp.read(&mut buf).map_err(|e| format!("Read error: {e}"))?;
        if n == 0 {
            break;
        }
        out.write_all(&buf[..n])
            .map_err(|e| format!("Write error: {e}"))?;
        done += n as u64;
        if total > 0 {
            let pct = ((done as f64 / total as f64) * 100.0).min(100.0);
            let filled = ((pct / 100.0) * 28.0).round() as usize;
            let bar = format!("{}{}", "#".repeat(filled), "-".repeat(28 - filled));
            print!(
                "\r  [{bar}] {:5.1}% ({:.1}/{:.1} MB)",
                pct,
                done as f64 / 1_048_576.0,
                total as f64 / 1_048_576.0
            );
            let _ = io::stdout().flush();
        }
    }
    println!();
    Ok(())
}

fn extract_flat_zip(zip_path: &Path, dest: &Path) -> Result<(), String> {
    let file = File::open(zip_path).map_err(|e| e.to_string())?;
    let mut archive = zip::ZipArchive::new(file).map_err(|e| e.to_string())?;
    for i in 0..archive.len() {
        let mut entry = archive.by_index(i).map_err(|e| e.to_string())?;
        if entry.is_dir() {
            continue;
        }
        let Some(name) = Path::new(entry.name()).file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        if name.contains("..") {
            continue;
        }
        let mut out = File::create(dest.join(name)).map_err(|e| e.to_string())?;
        io::copy(&mut entry, &mut out).map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn extract_ffmpeg_bin(zip_path: &Path, dest: &Path) -> Result<(), String> {
    let file = File::open(zip_path).map_err(|e| e.to_string())?;
    let mut archive = zip::ZipArchive::new(file).map_err(|e| e.to_string())?;
    let mut count = 0usize;
    for i in 0..archive.len() {
        let mut entry = archive.by_index(i).map_err(|e| e.to_string())?;
        if entry.is_dir() {
            continue;
        }
        let p = entry.name().replace('\\', "/");
        if !p.contains("/bin/") {
            continue;
        }
        let Some(fname) = Path::new(&p).file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        let low = fname.to_ascii_lowercase();
        if low == "ffplay.exe" || !(low.ends_with(".exe") || low.ends_with(".dll")) {
            continue;
        }
        let mut out = File::create(dest.join(fname)).map_err(|e| e.to_string())?;
        io::copy(&mut entry, &mut out).map_err(|e| e.to_string())?;
        count += 1;
    }
    if count == 0 {
        return Err("Archive contained no bin/*.exe or *.dll files.".into());
    }
    Ok(())
}

fn find_checksum(text: &str, filename: &str) -> Option<String> {
    for line in text.lines() {
        let parts: Vec<&str> = line.split_whitespace().collect();
        if parts.len() >= 2 && parts[1].trim_start_matches('*').eq_ignore_ascii_case(filename) {
            return Some(parts[0].to_string());
        }
    }
    None
}

fn sha256_file(path: &Path) -> Result<String, String> {
    let mut f = File::open(path).map_err(|e| e.to_string())?;
    let mut h = Sha256::new();
    let mut buf = [0u8; 65536];
    loop {
        let n = f.read(&mut buf).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        h.update(&buf[..n]);
    }
    Ok(h.finalize().iter().map(|b| format!("{b:02x}")).collect())
}

fn is_file_unlocked(path: &Path) -> bool {
    if !path.exists() {
        return true;
    }
    OpenOptions::new().write(true).open(path).is_ok()
}

fn wait_until_writable(path: &Path, timeout: Duration) -> Result<(), String> {
    let start = std::time::Instant::now();
    while start.elapsed() < timeout {
        if is_file_unlocked(path) {
            return Ok(());
        }
        thread::sleep(Duration::from_millis(200));
    }
    Err(format!("Timed out waiting for {} to close.", path.display()))
}

#[cfg(windows)]
fn wait_for_pid_exit(pid: u32, timeout: Duration) {
    use core::ffi::c_void;
    const SYNCHRONIZE: u32 = 0x0010_0000;
    #[link(name = "kernel32")]
    extern "system" {
        fn OpenProcess(access: u32, inherit: i32, pid: u32) -> *mut c_void;
        fn WaitForSingleObject(handle: *mut c_void, ms: u32) -> u32;
        fn CloseHandle(handle: *mut c_void) -> i32;
    }
    unsafe {
        let h = OpenProcess(SYNCHRONIZE, 0, pid);
        if !h.is_null() {
            WaitForSingleObject(h, timeout.as_millis().min(u32::MAX as u128) as u32);
            CloseHandle(h);
        }
    }
    thread::sleep(Duration::from_millis(300));
}

#[cfg(not(windows))]
fn wait_for_pid_exit(_pid: u32, _timeout: Duration) {
    thread::sleep(Duration::from_millis(300));
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_test_dir(tag: &str) -> PathBuf {
        let d = env::temp_dir().join(format!(
            "stickbox_updater_test_{}_{}",
            tag,
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn checksum_parser_handles_standard_and_binary_star_prefix() {
        let body = "\
aaaa1111  StickBox-v0.2.0-win64-portable.zip
bbbb2222 *StickBox-update-win64.zip
";
        assert_eq!(
            find_checksum(body, "StickBox-update-win64.zip"),
            Some("bbbb2222".into())
        );
        assert_eq!(
            find_checksum(body, "stickbox-update-win64.zip"),
            Some("bbbb2222".into())
        );
        assert_eq!(find_checksum(body, "missing.zip"), None);
    }

    #[test]
    fn semver_comparison_handles_v_prefix() {
        assert!(is_newer_version("0.1.0", "0.2.0"));
        assert!(is_newer_version("v0.1.0", "v0.1.1"));
        assert!(!is_newer_version("0.2.0", "0.2.0"));
        assert!(!is_newer_version("0.2.0", "0.1.9"));
    }

    #[test]
    fn atomic_swap_replaces_exe_and_cleans_backup() {
        let dir = temp_test_dir("swap");
        let target = dir.join("StickBox.exe");
        let staged = dir.join("staged_StickBox.exe");
        fs::write(&target, b"old-binary").unwrap();
        fs::write(&staged, b"new-binary-v2").unwrap();

        swap_binary_atomically(&staged, &target).unwrap();

        assert_eq!(fs::read(&target).unwrap(), b"new-binary-v2");
        assert!(!target.with_extension("exe.old").exists());
        assert!(!staged.exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn apply_staged_update_copies_version_and_stages_updater() {
        let dir = temp_test_dir("apply");
        let staging = dir.join("_update_staging");
        fs::create_dir_all(&staging).unwrap();

        fs::write(dir.join(APP_EXE_NAME), b"old").unwrap();
        fs::write(staging.join(APP_EXE_NAME), b"new").unwrap();
        fs::write(staging.join("version.txt"), b"0.2.0").unwrap();
        fs::write(staging.join(UPDATER_EXE_NAME), b"new-updater").unwrap();

        apply_staged_update(&dir, &staging, None, false).unwrap();

        assert_eq!(fs::read(dir.join(APP_EXE_NAME)).unwrap(), b"new");
        assert_eq!(read_local_version(&dir), "0.2.0");
        assert_eq!(
            fs::read(dir.join(UPDATER_STAGED_NAME)).unwrap(),
            b"new-updater"
        );
        assert!(!staging.exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn sha256_file_matches_known_digest() {
        let dir = temp_test_dir("sha");
        let f = dir.join("sample.bin");
        fs::write(&f, b"stick-box").unwrap();
        let hex = sha256_file(&f).unwrap();
        assert_eq!(hex.len(), 64);
        assert_eq!(
            hex,
            "367ed2d60956e69bfd0901631935384ae72c372d9cc0273f482f77edf390f9dd"
        );
        let _ = fs::remove_dir_all(&dir);
    }
}
