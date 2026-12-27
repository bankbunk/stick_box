use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;

use futures_util::StreamExt;
use semver::Version;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter, Manager};

use crate::models::{AppState, FfmpegUpdateInfo, FfmpegUpdateResult, TaskProgressEvent, UpdateInfo};
use crate::paths::AppPaths;
use crate::system::inspect_ffmpeg_version;
use crate::win_native::configure_hidden_command;

pub const GITHUB_REPO: &str = "bankbunk/stick_box";
pub const FFMPEG_REPO: &str = "BtbN/FFmpeg-Builds";
const UPDATE_ZIP_NAME: &str = "StickBox-update-win64.zip";
const APP_EXE_NAME: &str = "StickBox.exe";

#[derive(Debug, Deserialize)]
struct GhRelease {
    tag_name: String,
    #[serde(default)]
    name: String,
    #[serde(default)]
    published_at: String,
    html_url: String,
    #[serde(default)]
    body: String,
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

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct InstalledFfmpegMeta {
    asset_id: Option<u64>,
    updated_at: Option<String>,
    digest: Option<String>,
    release_name: Option<String>,
    ffmpeg_version: Option<String>,
}

/// RAII cleanup guard so aborted/failed downloads never leave staging directories behind.
struct TempDirGuard(PathBuf);
impl Drop for TempDirGuard {
    fn drop(&mut self) {
        if self.0.exists() {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
}

fn http_client(app_version: &str) -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent(format!("StickBox/{app_version}"))
        .timeout(Duration::from_secs(600))
        .build()
        .map_err(|e| format!("HTTP client error: {e}"))
}

fn is_newer_version(current: &str, latest: &str) -> bool {
    let cur_clean = current.trim().trim_start_matches('v');
    let lat_clean = latest.trim().trim_start_matches('v');
    match (Version::parse(cur_clean), Version::parse(lat_clean)) {
        (Ok(cur), Ok(lat)) => lat > cur,
        _ => lat_clean != cur_clean,
    }
}

pub async fn check_app_update(paths: &AppPaths) -> Result<UpdateInfo, String> {
    let current_version = paths.read_app_version();
    let client = http_client(&current_version)?;
    let url = format!("https://api.github.com/repos/{GITHUB_REPO}/releases/latest");
    let resp = client
        .get(&url)
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .map_err(|e| format!("Could not reach GitHub Releases: {e}"))?;

    if resp.status().as_u16() == 404 {
        return Ok(UpdateInfo {
            current_version: current_version.clone(),
            latest_version: current_version,
            update_available: false,
            release_url: format!("https://github.com/{GITHUB_REPO}/releases"),
            release_notes: "No releases published yet.".into(),
            asset_url: None,
            asset_name: None,
            asset_size: None,
            sha256: None,
        });
    }

    if !resp.status().is_success() {
        return Err(format!(
            "GitHub API returned HTTP {}",
            resp.status().as_u16()
        ));
    }

    let rel: GhRelease = resp
        .json()
        .await
        .map_err(|e| format!("Invalid GitHub release payload: {e}"))?;

    let latest_clean = rel.tag_name.trim_start_matches('v').to_string();
    let update_available = is_newer_version(&current_version, &latest_clean);

    let update_asset = rel
        .assets
        .iter()
        .find(|a| a.name.eq_ignore_ascii_case(UPDATE_ZIP_NAME));
    let checksums_asset = rel.assets.iter().find(|a| {
        a.name.eq_ignore_ascii_case("SHA256SUMS.txt")
            || a.name.eq_ignore_ascii_case("checksums.txt")
    });

    let mut sha256: Option<String> = update_asset
        .and_then(|a| a.digest.as_deref())
        .and_then(|d| d.strip_prefix("sha256:"))
        .map(|s| s.to_string());

    if sha256.is_none() {
        if let Some(cs_asset) = checksums_asset {
            if let Ok(cs_resp) = client.get(&cs_asset.browser_download_url).send().await {
                if let Ok(cs_text) = cs_resp.text().await {
                    sha256 = find_checksum(&cs_text, UPDATE_ZIP_NAME);
                }
            }
        }
    }

    Ok(UpdateInfo {
        current_version,
        latest_version: latest_clean,
        update_available,
        release_url: rel.html_url,
        release_notes: rel.body,
        asset_url: update_asset.map(|a| a.browser_download_url.clone()),
        asset_name: update_asset.map(|a| a.name.clone()),
        asset_size: update_asset.map(|a| a.size),
        sha256,
    })
}

pub async fn install_app_update(app: &AppHandle, paths: &AppPaths) -> Result<(), String> {
    if !paths.portable_mode {
        return Err(format!(
            "Cannot self-update because '{}' is read-only. Move Stick Box to a writable folder to enable automatic updates.",
            paths.exe_dir.display()
        ));
    }

    let info = check_app_update(paths).await?;
    if !info.update_available {
        return Err(format!(
            "Already on latest version (v{}).",
            info.current_version
        ));
    }
    let zip_url = info
        .asset_url
        .ok_or_else(|| format!("Release is missing {UPDATE_ZIP_NAME}."))?;
    let expected_sha256 = info.sha256.clone().ok_or_else(|| {
        "Release is missing a SHA-256 checksum (SHA256SUMS.txt). Update aborted for safety."
            .to_string()
    })?;

    let updater_exe = paths.updater_exe();
    if !updater_exe.is_file() {
        return Err(format!(
            "StickBox-Updater.exe not found next to {APP_EXE_NAME} ({}).",
            updater_exe.display()
        ));
    }

    let staging = paths.exe_dir.join("_update_staging");
    let _ = fs::remove_dir_all(&staging);
    fs::create_dir_all(&staging).map_err(|e| format!("Cannot create staging folder: {e}"))?;
    let zip_path = staging.join("update.zip");

    let client = http_client(&info.current_version)?;
    emit_progress(app, "app_update", 0.0, "Downloading Stick Box update…");
    if let Err(e) =
        download_file_with_progress(&client, &zip_url, &zip_path, app, "app_update").await
    {
        let _ = fs::remove_dir_all(&staging);
        return Err(e);
    }

    emit_progress(app, "app_update", 95.0, "Verifying SHA-256 checksum…");
    let actual = sha256_file(&zip_path)?;
    if !actual.eq_ignore_ascii_case(&expected_sha256) {
        let _ = fs::remove_dir_all(&staging);
        return Err("SHA-256 verification failed! Update aborted for safety.".into());
    }

    emit_progress(app, "app_update", 98.0, "Extracting update…");
    if let Err(e) = extract_update_zip(&zip_path, &staging) {
        let _ = fs::remove_dir_all(&staging);
        return Err(e);
    }
    let _ = fs::remove_file(&zip_path);

    if !staging.join(APP_EXE_NAME).is_file() {
        let _ = fs::remove_dir_all(&staging);
        return Err(format!("Update archive did not contain {APP_EXE_NAME}."));
    }

    emit_progress(app, "app_update", 100.0, "Restarting to apply update…");

    // #15: Save settings & terminate child processes right before launching the updater (NOT before download!)
    if let Some(st) = app.try_state::<AppState>() {
        if let Ok(guard) = st.settings.read() {
            let _ = st.paths.save_settings(&guard);
        }
        st.job_guard.terminate_all();
    }

    let mut cmd = Command::new(&updater_exe);
    cmd.args([
        "--apply",
        &staging.to_string_lossy(),
        "--wait-pid",
        &std::process::id().to_string(),
        "--relaunch",
    ]);
    configure_hidden_command(&mut cmd);
    cmd.spawn()
        .map_err(|e| format!("Failed launching StickBox-Updater.exe: {e}"))?;

    app.exit(0);
    Ok(())
}

fn read_installed_ffmpeg_meta(paths: &AppPaths) -> Option<InstalledFfmpegMeta> {
    let p = paths.bin_dir().join("ffmpeg-release.json");
    let raw = fs::read_to_string(p).ok()?;
    serde_json::from_str::<InstalledFfmpegMeta>(&raw).ok()
}

/// Extract YYYY-MM-DD build date from version tokens like `N-129567-g09c9d50cb6-20261205` or ISO strings.
pub fn parse_build_date(raw: &str) -> Option<String> {
    let s = raw.trim();
    if s.len() >= 10 {
        let head = &s[..10];
        let b = head.as_bytes();
        if b[4] == b'-'
            && b[7] == b'-'
            && b[0..4].iter().all(|c| c.is_ascii_digit())
            && b[5..7].iter().all(|c| c.is_ascii_digit())
            && b[8..10].iter().all(|c| c.is_ascii_digit())
        {
            return Some(head.to_string());
        }
    }
    for tok in s.split(|c: char| !c.is_ascii_digit()) {
        if tok.len() == 8 && (tok.starts_with("202") || tok.starts_with("203")) {
            return Some(format!("{}-{}-{}", &tok[0..4], &tok[4..6], &tok[6..8]));
        }
    }
    None
}

async fn fetch_latest_ffmpeg_release(
    client: &reqwest::Client,
) -> Result<(GhRelease, GhAsset), String> {
    let url = format!("https://api.github.com/repos/{FFMPEG_REPO}/releases/latest");
    let resp = client
        .get(&url)
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .map_err(|e| format!("Failed querying FFmpeg releases: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("GitHub returned HTTP {}", resp.status().as_u16()));
    }
    let rel: GhRelease = resp
        .json()
        .await
        .map_err(|e| format!("Invalid FFmpeg release JSON: {e}"))?;

    let asset = rel
        .assets
        .iter()
        .find(|a| a.name.eq_ignore_ascii_case("ffmpeg-master-latest-win64-gpl-shared.zip"))
        .or_else(|| {
            rel.assets
                .iter()
                .find(|a| a.name.contains("win64-gpl-shared") && a.name.ends_with(".zip"))
        })
        .ok_or_else(|| "No win64-gpl-shared.zip found in release.".to_string())?;

    let asset_cloned = GhAsset {
        id: asset.id,
        name: asset.name.clone(),
        size: asset.size,
        updated_at: asset.updated_at.clone(),
        digest: asset.digest.clone(),
        browser_download_url: asset.browser_download_url.clone(),
    };
    Ok((rel, asset_cloned))
}

fn evaluate_ffmpeg_update(paths: &AppPaths, rel: &GhRelease, asset: &GhAsset) -> FfmpegUpdateInfo {
    let local_bin_present = paths.bin_dir().join("ffmpeg.exe").is_file()
        && paths.bin_dir().join("ffprobe.exe").is_file();
    let installed_version = if local_bin_present {
        inspect_ffmpeg_version(&paths.bin_dir().join("ffmpeg.exe"))
    } else {
        paths
            .find_binary("ffmpeg")
            .as_deref()
            .and_then(inspect_ffmpeg_version)
    };
    let meta = if local_bin_present {
        read_installed_ffmpeg_meta(paths)
    } else {
        None
    };

    let latest_date = parse_build_date(&asset.updated_at)
        .or_else(|| parse_build_date(&rel.published_at))
        .or_else(|| parse_build_date(&rel.name))
        .unwrap_or_else(|| "latest".into());

    let installed_date = meta
        .as_ref()
        .and_then(|m| m.updated_at.as_deref().and_then(parse_build_date))
        .or_else(|| installed_version.as_deref().and_then(parse_build_date));

    let update_available = if !local_bin_present {
        true
    } else if let Some(m) = &meta {
        if let (Some(loc_d), Some(rem_d)) = (&m.digest, &asset.digest) {
            !loc_d.eq_ignore_ascii_case(rem_d)
        } else if let Some(loc_id) = m.asset_id {
            asset.id > 0 && loc_id != asset.id
        } else if let Some(loc_u) = &m.updated_at {
            !asset.updated_at.is_empty() && loc_u != &asset.updated_at
        } else {
            installed_date.as_deref() != Some(latest_date.as_str())
        }
    } else {
        match &installed_date {
            Some(inst_d) if latest_date != "latest" => latest_date.as_str() > inst_d.as_str(),
            _ => true,
        }
    };

    let latest_release = if !rel.name.trim().is_empty() {
        rel.name.clone()
    } else if latest_date != "latest" {
        format!("Build {latest_date}")
    } else {
        rel.tag_name.clone()
    };

    let installed_release = meta
        .as_ref()
        .and_then(|m| m.release_name.clone())
        .or(installed_date);

    FfmpegUpdateInfo {
        installed_version,
        installed_release,
        latest_release,
        update_available,
        asset_name: asset.name.clone(),
        asset_url: asset.browser_download_url.clone(),
        asset_size: Some(asset.size),
    }
}

pub async fn check_ffmpeg_update(paths: &AppPaths) -> Result<FfmpegUpdateInfo, String> {
    let client = http_client(&paths.read_app_version())?;
    let (rel, asset) = fetch_latest_ffmpeg_release(&client).await?;
    Ok(evaluate_ffmpeg_update(paths, &rel, &asset))
}

pub async fn update_ffmpeg(
    app: &AppHandle,
    paths: &AppPaths,
    force: bool,
) -> Result<FfmpegUpdateResult, String> {
    if !paths.portable_mode {
        return Err(format!(
            "Cannot install FFmpeg because '{}' is read-only. Move Stick Box to a writable folder first.",
            paths.exe_dir.display()
        ));
    }

    let client = http_client(&paths.read_app_version())?;
    emit_progress(
        app,
        "ffmpeg_update",
        2.0,
        "Checking latest FFmpeg build (libvpx-vp9 + libx264)…",
    );

    let (rel, asset) = fetch_latest_ffmpeg_release(&client).await?;
    let check = evaluate_ffmpeg_update(paths, &rel, &asset);

    if !force && !check.update_available {
        // Backfill ffmpeg-release.json if missing in ./bin/ so future checks match digest immediately
        if paths.bin_dir().is_dir() && !paths.bin_dir().join("ffmpeg-release.json").is_file() {
            let meta = InstalledFfmpegMeta {
                asset_id: if asset.id > 0 { Some(asset.id) } else { None },
                updated_at: Some(asset.updated_at.clone()),
                digest: asset.digest.clone(),
                release_name: Some(check.latest_release.clone()),
                ffmpeg_version: check.installed_version.clone(),
            };
            if let Ok(raw) = serde_json::to_string_pretty(&meta) {
                let _ = fs::write(paths.bin_dir().join("ffmpeg-release.json"), raw);
            }
        }
        emit_progress(app, "ffmpeg_update", 100.0, "FFmpeg is already up to date!");
        return Ok(FfmpegUpdateResult {
            updated: false,
            version: check.installed_version,
            release_name: check.latest_release.clone(),
            message: format!("FFmpeg is already up to date ({}).", check.latest_release),
        });
    }

    let work_dir = paths.exe_dir.join("_ffmpeg_staging");
    let _ = fs::remove_dir_all(&work_dir);
    fs::create_dir_all(&work_dir).map_err(|e| format!("Cannot create staging dir: {e}"))?;
    let _work_guard = TempDirGuard(work_dir.clone());
    let zip_path = work_dir.join("ffmpeg.zip");

    download_file_with_progress(
        &client,
        &asset.browser_download_url,
        &zip_path,
        app,
        "ffmpeg_update",
    )
    .await?;

    if let Some(raw_digest) = &asset.digest {
        if let Some(expected_hex) = raw_digest.strip_prefix("sha256:") {
            emit_progress(app, "ffmpeg_update", 93.0, "Verifying SHA-256 checksum…");
            let actual_hex = sha256_file(&zip_path)?;
            if !actual_hex.eq_ignore_ascii_case(expected_hex) {
                return Err("Downloaded FFmpeg archive failed SHA-256 verification.".into());
            }
        }
    }

    emit_progress(
        app,
        "ffmpeg_update",
        95.0,
        "Extracting ffmpeg, ffprobe & runtime DLLs…",
    );
    let bin_new = paths.exe_dir.join("bin_new");
    let _ = fs::remove_dir_all(&bin_new);
    fs::create_dir_all(&bin_new).map_err(|e| format!("Cannot create bin_new: {e}"))?;
    let _bin_new_guard = TempDirGuard(bin_new.clone());

    let zp = zip_path.clone();
    let bn = bin_new.clone();
    tokio::task::spawn_blocking(move || extract_ffmpeg_bin_only(&zp, &bn))
        .await
        .map_err(|e| format!("Extract task error: {e}"))??;

    // Smoke-test extracted ffmpeg + ffprobe for version + libvpx-vp9 + libx264
    emit_progress(
        app,
        "ffmpeg_update",
        97.0,
        "Verifying libvpx-vp9 & libx264 encoders…",
    );
    let test_ff = bin_new.join("ffmpeg.exe");
    let test_fp = bin_new.join("ffprobe.exe");
    if !test_fp.is_file() {
        return Err("Downloaded FFmpeg archive is missing ffprobe.exe.".into());
    }
    let ver_short = inspect_ffmpeg_version(&test_ff)
        .ok_or_else(|| "Downloaded ffmpeg.exe failed -version smoke test.".to_string())?;

    let mut enc_cmd = Command::new(&test_ff);
    enc_cmd.args(["-hide_banner", "-encoders"]);
    configure_hidden_command(&mut enc_cmd);
    let enc_out = enc_cmd
        .output()
        .map_err(|e| format!("Failed checking FFmpeg encoders: {e}"))?;
    let enc_txt = String::from_utf8_lossy(&enc_out.stdout);
    if !enc_txt.contains("libvpx-vp9") || !enc_txt.contains("libx264") {
        return Err("Downloaded FFmpeg build is missing libvpx-vp9 or libx264.".into());
    }

    let meta = InstalledFfmpegMeta {
        asset_id: if asset.id > 0 { Some(asset.id) } else { None },
        updated_at: Some(asset.updated_at.clone()),
        digest: asset.digest.clone(),
        release_name: Some(check.latest_release.clone()),
        ffmpeg_version: Some(ver_short.clone()),
    };
    if let Ok(raw) = serde_json::to_string_pretty(&meta) {
        let _ = fs::write(bin_new.join("ffmpeg-release.json"), raw);
    }

    emit_progress(app, "ffmpeg_update", 99.0, "Installing into ./bin/…");
    let bin_live = paths.bin_dir();
    let bin_old = paths.exe_dir.join("bin_old");
    let _ = fs::remove_dir_all(&bin_old);
    if bin_live.exists() {
        rename_dir_with_retry(&bin_live, &bin_old)
            .await
            .map_err(|e| {
                format!(
                    "Cannot replace ./bin folder (is another ffmpeg/ffprobe process open?): {e}"
                )
            })?;
    }
    if let Err(e) = rename_dir_with_retry(&bin_new, &bin_live).await {
        if bin_old.exists() {
            let _ = rename_dir_with_retry(&bin_old, &bin_live).await;
        }
        return Err(format!("Failed activating new FFmpeg: {e}"));
    }
    let _ = fs::remove_dir_all(&bin_old);

    emit_progress(app, "ffmpeg_update", 100.0, "FFmpeg updated!");
    Ok(FfmpegUpdateResult {
        updated: true,
        version: Some(ver_short),
        release_name: check.latest_release.clone(),
        message: format!("FFmpeg updated ({}).", check.latest_release),
    })
}

async fn rename_dir_with_retry(from: &Path, to: &Path) -> Result<(), String> {
    let mut last_err = String::new();
    for attempt in 0..16u32 {
        match fs::rename(from, to) {
            Ok(_) => return Ok(()),
            Err(e) => {
                last_err = e.to_string();
                if attempt < 15 {
                    tokio::time::sleep(Duration::from_millis(200)).await;
                }
            }
        }
    }
    Err(last_err)
}

async fn download_file_with_progress(
    client: &reqwest::Client,
    url: &str,
    dest: &Path,
    app: &AppHandle,
    kind: &str,
) -> Result<(), String> {
    let resp = client
        .get(url)
        .send()
        .await
        .map_err(|e| format!("Download failed: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("Download returned HTTP {}", resp.status().as_u16()));
    }
    let total = resp.content_length().unwrap_or(0);
    let mut file = File::create(dest).map_err(|e| format!("Cannot create temp file: {e}"))?;
    let mut stream = resp.bytes_stream();
    let mut downloaded: u64 = 0;
    let mut last_pct: f64 = -1.0;

    while let Some(chunk) = stream.next().await {
        let data = chunk.map_err(|e| format!("Stream read error: {e}"))?;
        file.write_all(&data)
            .map_err(|e| format!("Disk write error: {e}"))?;
        downloaded += data.len() as u64;
        let pct = if total > 0 {
            ((downloaded as f64) / (total as f64) * 91.0).min(91.0)
        } else {
            50.0
        };
        if (pct - last_pct).abs() >= 1.0 {
            last_pct = pct;
            let msg = if total > 0 {
                format!(
                    "Downloading… {:.1} / {:.1} MB",
                    downloaded as f64 / 1_048_576.0,
                    total as f64 / 1_048_576.0
                )
            } else {
                format!("Downloading… {:.1} MB", downloaded as f64 / 1_048_576.0)
            };
            emit_progress(app, kind, pct, &msg);
        }
    }
    file.flush().map_err(|e| format!("Flush error: {e}"))?;
    Ok(())
}

fn extract_update_zip(zip_path: &Path, dest: &Path) -> Result<(), String> {
    let file = File::open(zip_path).map_err(|e| format!("Open zip failed: {e}"))?;
    let mut archive = zip::ZipArchive::new(file).map_err(|e| format!("Invalid zip: {e}"))?;
    for i in 0..archive.len() {
        let mut entry = archive.by_index(i).map_err(|e| e.to_string())?;
        if entry.is_dir() {
            continue;
        }
        let Some(name) = Path::new(entry.name()).file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        if name.contains("..") || name.contains('/') || name.contains('\\') {
            continue;
        }
        let target = dest.join(name);
        let mut out = File::create(&target).map_err(|e| e.to_string())?;
        std::io::copy(&mut entry, &mut out).map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn extract_ffmpeg_bin_only(zip_path: &Path, bin_dest: &Path) -> Result<(), String> {
    let file = File::open(zip_path).map_err(|e| format!("Open FFmpeg zip failed: {e}"))?;
    let mut archive = zip::ZipArchive::new(file).map_err(|e| format!("Invalid FFmpeg zip: {e}"))?;
    let mut count = 0usize;
    for i in 0..archive.len() {
        let mut entry = archive.by_index(i).map_err(|e| e.to_string())?;
        if entry.is_dir() {
            continue;
        }
        let entry_name = entry.name().replace('\\', "/");
        if !entry_name.contains("/bin/") {
            continue;
        }
        let Some(fname) = Path::new(&entry_name).file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        let low = fname.to_ascii_lowercase();
        if low == "ffplay.exe" {
            continue;
        }
        if !(low.ends_with(".exe") || low.ends_with(".dll")) {
            continue;
        }
        let target = bin_dest.join(fname);
        let mut out = File::create(&target).map_err(|e| e.to_string())?;
        std::io::copy(&mut entry, &mut out).map_err(|e| e.to_string())?;
        count += 1;
    }
    if count == 0 {
        return Err("Archive contained no bin/*.exe or *.dll files.".into());
    }
    Ok(())
}

pub fn find_checksum(text: &str, filename: &str) -> Option<String> {
    for line in text.lines() {
        let parts: Vec<&str> = line.split_whitespace().collect();
        if parts.len() >= 2 {
            let name = parts[1].trim_start_matches('*');
            if name.eq_ignore_ascii_case(filename) {
                return Some(parts[0].to_string());
            }
        }
    }
    None
}

fn sha256_file(path: &Path) -> Result<String, String> {
    let mut file = File::open(path).map_err(|e| format!("Cannot read file for hash: {e}"))?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 65536];
    loop {
        let n = file.read(&mut buf).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    let digest = hasher.finalize();
    Ok(digest.iter().map(|b| format!("{b:02x}")).collect())
}

fn emit_progress(app: &AppHandle, kind: &str, pct: f64, message: &str) {
    let _ = app.emit(
        "task-progress",
        TaskProgressEvent {
            kind: kind.into(),
            pct,
            message: message.into(),
        },
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_ffmpeg_and_iso_build_dates() {
        assert_eq!(
            parse_build_date("N-129567-g09c9d50cb6-20261205"),
            Some("2026-12-05".into())
        );
        assert_eq!(
            parse_build_date("2026-12-05T20:53:23Z"),
            Some("2026-12-05".into())
        );
    }

    #[test]
    fn checksum_lookup_is_case_insensitive() {
        let content = "deadbeef  StickBox-v0.2.0-win64-portable.zip\ncafebabe  StickBox-update-win64.zip\n";
        assert_eq!(
            find_checksum(content, "StickBox-update-win64.zip"),
            Some("cafebabe".into())
        );
        assert_eq!(
            find_checksum(content, "stickbox-update-win64.zip"),
            Some("cafebabe".into())
        );
    }

    #[test]
    fn semver_update_comparison_works() {
        assert!(is_newer_version("0.1.0", "0.2.0"));
        assert!(is_newer_version("v0.1.0", "v0.1.1"));
        assert!(!is_newer_version("0.2.0", "0.2.0"));
        assert!(!is_newer_version("0.2.0", "0.1.9"));
    }
}
