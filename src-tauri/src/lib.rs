mod ffmpeg;
mod fonts;
mod media_server;
mod models;
mod paths;
mod projects;
mod proxy;
mod system;
mod updater;
mod vp9_encoder;
mod win_native;

use std::path::PathBuf;

use serde_json::{json, Value};
use sysinfo::System;
use tauri::{AppHandle, Emitter, Manager, State, WindowEvent};

use crate::media_server::MediaServer;
use crate::models::{
    AppSettings, AppState, CacheStats, ClearCacheResult, ExportJobAck, ExportStickerRequest,
    FfmpegUpdateInfo, FfmpegUpdateResult, LoadedProject, MediaAsset, MediaKind, PreparePlaybackAck,
    ProjectSummary, SaveProjectRequest, SystemFontInfo, SystemProfile, UpdateInfo,
};
use crate::paths::AppPaths;

// ---------------------------------------------------------------------------
// Wire-format adapters guaranteeing 100% compatibility with src/types.ts
// ---------------------------------------------------------------------------

fn settings_to_wire(s: &AppSettings) -> Value {
    json!({
        "exportDestination": s.export_destination,
        "customOutputDir": s.custom_output_dir.clone().unwrap_or_default(),
        "filenameSuffix": s.filename_suffix,
        "maxProxyCacheMb": s.max_proxy_cache_mb,
        "maxProxyAgeDays": s.max_proxy_age_days,
        "defaultAutoFitCapBytes": s.target_max_bytes,
        "targetMaxBytes": s.target_max_bytes,
        "sweetSpotMinBytes": s.sweet_spot_min_bytes,
        "longStickerModeDefault": s.long_sticker_mode,
        "longStickerMode": s.long_sticker_mode,
        "patchDurationMs": s.patch_duration_ms,
        "scalingAlgo": s.scaling_algo,
        "cpuUsed": s.default_cpu_used,
        "defaultCpuUsed": s.default_cpu_used,
        "lastFontFamily": s.last_font_family,
        "lastFontSize": s.last_font_size,
        "lastFontWeight": s.last_font_weight,
        "lastTextColor": s.last_text_color,
        "checkUpdatesOnStartup": s.auto_check_updates,
        "autoCheckUpdates": s.auto_check_updates,
    })
}

fn system_to_wire(p: &SystemProfile) -> Value {
    let mut sys = System::new();
    sys.refresh_memory();
    let total_ram_gb = ((sys.total_memory() as f64) / (1024.0 * 1024.0 * 1024.0)).round() as u64;
    json!({
        "cpuName": p.cpu_name,
        "physicalCores": p.physical_cores,
        "logicalCores": p.logical_cores,
        "totalRamGb": total_ram_gb.max(1),
        "ffmpegAvailable": p.ffmpeg_path.is_some(),
        "ffmpegPath": p.ffmpeg_path,
        "ffmpegVersion": p.ffmpeg_version,
        "ffprobeAvailable": p.ffprobe_path.is_some(),
        "ffprobePath": p.ffprobe_path,
        "ffmpegReady": p.ffmpeg_ready,
        "portableMode": p.portable_mode,
        "dataDir": p.data_dir,
        "exeDir": p.exe_dir,
        "appVersion": p.app_version,
    })
}

fn cache_to_wire(c: &CacheStats) -> Value {
    json!({
        "totalBytes": c.total_bytes,
        "proxyBytes": c.proxy_bytes,
        "proxyCount": c.proxy_count,
        "thumbBytes": c.thumb_bytes,
        "thumbCount": c.thumb_count,
        "tempBytes": c.temp_bytes,
        "fileCount": c.total_files,
        "totalFiles": c.total_files,
    })
}

fn asset_to_wire(a: &MediaAsset) -> Value {
    let proxy_status = if a.kind == MediaKind::Image {
        "none"
    } else if a.proxy_url.is_some() || !a.needs_proxy {
        "ready"
    } else {
        "none"
    };
    let proxy_pct = if proxy_status == "ready" { 100.0 } else { 0.0 };
    json!({
        "id": a.id,
        "path": a.path,
        "fileName": a.file_name,
        "kind": a.kind,
        "width": a.width,
        "height": a.height,
        "durationSec": a.duration_sec,
        "fps": a.fps,
        "frameCount": a.frame_count,
        "codec": a.codec,
        "pixFmt": a.pix_fmt,
        "avgGopFrames": a.avg_gop_frames,
        "needsProxy": a.needs_proxy,
        "hasAlpha": a.has_alpha,
        "sizeBytes": a.size_bytes,
        "mtimeMs": a.mtime_ms,
        "srcUrl": a.src_url,
        "thumbUrl": a.thumb_url,
        "proxyUrl": a.proxy_url,
        "proxyStatus": proxy_status,
        "proxyProgressPct": proxy_pct,
        "filmstrip": Value::Null,
    })
}

fn update_info_to_wire(u: &UpdateInfo) -> Value {
    json!({
        "currentVersion": u.current_version,
        "latestVersion": u.latest_version,
        "hasUpdate": u.update_available,
        "updateAvailable": u.update_available,
        "releaseUrl": u.release_url,
        "releaseNotes": u.release_notes,
        "updateZipUrl": u.asset_url,
        "updateZipSize": u.asset_size,
        "assetUrl": u.asset_url,
        "assetName": u.asset_name,
        "assetSize": u.asset_size,
        "sha256": u.sha256,
        "checksumsUrl": Value::Null,
    })
}

fn ffmpeg_update_info_to_wire(f: &FfmpegUpdateInfo, paths: &AppPaths) -> Value {
    json!({
        "installed": f.installed_version.is_some(),
        "installedVersion": f.installed_version,
        "installedDate": f.installed_release,
        "installedRelease": f.installed_release,
        "latestDate": f.latest_release,
        "latestName": f.latest_release,
        "latestRelease": f.latest_release,
        "assetName": f.asset_name,
        "assetUrl": f.asset_url,
        "assetSize": f.asset_size,
        "hasUpdate": f.update_available,
        "updateAvailable": f.update_available,
        "binDir": paths.bin_dir().to_string_lossy().to_string(),
    })
}

fn ffmpeg_update_result_to_wire(r: &FfmpegUpdateResult, paths: &AppPaths) -> Value {
    let sys = system::probe_system(paths);
    json!({
        "system": system_to_wire(&sys),
        "updated": r.updated,
        "version": r.version,
        "releaseName": r.release_name,
        "message": r.message,
    })
}

// ---------------------------------------------------------------------------
// Tauri Commands
// ---------------------------------------------------------------------------

#[tauri::command]
fn get_bootstrap(state: State<'_, AppState>) -> Value {
    let sys = system::probe_system(&state.paths);
    let settings = state
        .settings
        .read()
        .map(|s| s.clone())
        .unwrap_or_default();
    let cache = state.paths.cache_stats();
    json!({
        "system": system_to_wire(&sys),
        "settings": settings_to_wire(&settings),
        "cache": cache_to_wire(&cache),
    })
}

#[tauri::command]
fn update_settings(state: State<'_, AppState>, settings: AppSettings) -> Result<Value, String> {
    let mut normalized = settings;
    if let Some(ref dir) = normalized.custom_output_dir {
        if dir.trim().is_empty() {
            normalized.custom_output_dir = None;
        }
    }
    state.paths.save_settings(&normalized)?;
    if let Ok(mut guard) = state.settings.write() {
        *guard = normalized.clone();
    }
    Ok(settings_to_wire(&normalized))
}

#[tauri::command]
fn reset_settings(state: State<'_, AppState>) -> Result<Value, String> {
    let defaults = AppSettings::default();
    state.paths.save_settings(&defaults)?;
    if let Ok(mut guard) = state.settings.write() {
        *guard = defaults.clone();
    }
    Ok(settings_to_wire(&defaults))
}

#[tauri::command]
async fn import_media(state: State<'_, AppState>, paths: Vec<String>) -> Result<Vec<Value>, String> {
    let assets = ffmpeg::import_media_paths(&state, paths).await?;
    Ok(assets.iter().map(asset_to_wire).collect())
}

#[tauri::command]
async fn prepare_video_playback(
    app: AppHandle,
    state: State<'_, AppState>,
    asset_id: String,
) -> Result<PreparePlaybackAck, String> {
    proxy::prepare_video_playback(app, &state, asset_id).await
}

#[tauri::command]
async fn extract_exact_frame(
    state: State<'_, AppState>,
    asset_id: String,
    time_sec: f64,
) -> Result<String, String> {
    proxy::extract_exact_frame(&state, asset_id, time_sec).await
}

#[tauri::command]
async fn list_system_fonts(
    app: AppHandle,
    state: State<'_, AppState>,
    force_refresh: Option<bool>,
) -> Result<Vec<SystemFontInfo>, String> {
    fonts::list_system_fonts(app, &state, force_refresh.unwrap_or(false)).await
}

#[tauri::command]
async fn export_sticker(
    app: AppHandle,
    state: State<'_, AppState>,
    request: ExportStickerRequest,
) -> Result<ExportJobAck, String> {
    vp9_encoder::start_export_job(app, &state, request).await
}

#[tauri::command]
fn cancel_export(state: State<'_, AppState>, job_id: String) {
    vp9_encoder::cancel_export_job(&state, &job_id);
}

#[tauri::command]
fn list_projects(state: State<'_, AppState>) -> Vec<ProjectSummary> {
    projects::list_projects(&state)
}

#[tauri::command]
fn save_project(
    state: State<'_, AppState>,
    req: SaveProjectRequest,
) -> Result<ProjectSummary, String> {
    projects::save_project(&state, req)
}

#[tauri::command]
fn load_project(state: State<'_, AppState>, id: String) -> Result<Value, String> {
    let loaded: LoadedProject = projects::load_project(&state, &id)?;
    let wire_assets: Vec<Value> = loaded.media_assets.iter().map(asset_to_wire).collect();
    Ok(json!({
        "summary": loaded.summary,
        "document": loaded.document,
        "mediaAssets": wire_assets,
    }))
}

#[tauri::command]
fn rename_project(
    state: State<'_, AppState>,
    id: String,
    name: String,
) -> Result<ProjectSummary, String> {
    projects::rename_project(&state, &id, &name)
}

#[tauri::command]
fn duplicate_project(
    state: State<'_, AppState>,
    id: String,
    new_name: Option<String>,
) -> Result<ProjectSummary, String> {
    projects::duplicate_project(&state, &id, new_name)
}

#[tauri::command]
fn delete_project(state: State<'_, AppState>, id: String) -> Result<(), String> {
    projects::delete_project(&state, &id)
}

#[tauri::command]
fn clear_cache(state: State<'_, AppState>) -> Result<ClearCacheResult, String> {
    state.paths.clear_cache()
}

#[tauri::command]
fn reveal_path(path: String) -> Result<(), String> {
    win_native::reveal_in_explorer(&PathBuf::from(path))
}

#[tauri::command]
fn open_file(path: String) -> Result<(), String> {
    win_native::open_with_default_app(&PathBuf::from(path))
}

#[tauri::command]
fn confirm_close_app(app: AppHandle, state: State<'_, AppState>) {
    state.cancel_all_exports();
    state.paths.cleanup_temp();
    app.exit(0);
}

#[tauri::command]
async fn check_app_update(state: State<'_, AppState>) -> Result<Value, String> {
    let info = updater::check_app_update(&state.paths).await?;
    Ok(update_info_to_wire(&info))
}

#[tauri::command]
async fn install_app_update(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    updater::install_app_update(&app, &state.paths).await
}

#[tauri::command]
async fn check_ffmpeg_update(state: State<'_, AppState>) -> Result<Value, String> {
    let info = updater::check_ffmpeg_update(&state.paths).await?;
    Ok(ffmpeg_update_info_to_wire(&info, &state.paths))
}

#[tauri::command]
async fn update_ffmpeg(
    app: AppHandle,
    state: State<'_, AppState>,
    force: Option<bool>,
) -> Result<Value, String> {
    let res = updater::update_ffmpeg(&app, &state.paths, force.unwrap_or(false)).await?;
    Ok(ffmpeg_update_result_to_wire(&res, &state.paths))
}

// ---------------------------------------------------------------------------
// Application Entrypoint
// ---------------------------------------------------------------------------

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let paths = AppPaths::resolve();
    paths.finalize_staged_updater();
    paths.cleanup_temp();

    let settings = paths.load_settings();
    let max_proxy_bytes = settings.max_proxy_cache_mb * 1024 * 1024;
    let max_age_days = settings.max_proxy_age_days;

    // Background-safe startup prune of stale proxies/thumbs
    let prune_paths = paths.clone();
    std::thread::spawn(move || {
        proxy::prune_media_cache(&prune_paths, max_proxy_bytes, max_age_days);
    });

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(move |app| {
            let media_server = tauri::async_runtime::block_on(MediaServer::start())
                .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
            let state = AppState::new(paths.clone(), settings.clone(), media_server);
            app.manage(state);
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                let app = window.app_handle();
                if let Some(st) = app.try_state::<AppState>() {
                    if st.has_active_exports() {
                        api.prevent_close();
                        let _ = app.emit("close-requested", ());
                    } else {
                        st.paths.cleanup_temp();
                    }
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_bootstrap,
            update_settings,
            reset_settings,
            import_media,
            prepare_video_playback,
            extract_exact_frame,
            list_system_fonts,
            export_sticker,
            cancel_export,
            list_projects,
            save_project,
            load_project,
            rename_project,
            duplicate_project,
            delete_project,
            clear_cache,
            reveal_path,
            open_file,
            confirm_close_app,
            check_app_update,
            install_app_update,
            check_ffmpeg_update,
            update_ffmpeg,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Stick Box");
}
