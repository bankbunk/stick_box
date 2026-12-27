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
use std::sync::atomic::Ordering;

use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, LogicalSize, Manager, Size, State, WindowEvent};

use crate::media_server::MediaServer;
use crate::models::{
    AppSettings, AppState, BootstrapPayload, ClearCacheResult, ExportJobAck, ExportStickerRequest,
    FfmpegUpdateInfo, FfmpegUpdateResult, LoadedProject, MediaAsset, MediaKind, PreparePlaybackAck,
    ProjectSummary, SaveProjectRequest, SystemFontInfo, SystemProfile, UpdateInfo,
};
use crate::paths::AppPaths;

// ---------------------------------------------------------------------------
// Helpers & Wire Adapters
// ---------------------------------------------------------------------------

fn get_or_probe_system(state: &AppState) -> SystemProfile {
    if let Ok(guard) = state.cached_system.read() {
        if let Some(ref cached) = *guard {
            return cached.clone();
        }
    }
    let probed = system::probe_system(&state.paths);
    if let Ok(mut guard) = state.cached_system.write() {
        *guard = Some(probed.clone());
    }
    probed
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

// ---------------------------------------------------------------------------
// Tauri Commands
// ---------------------------------------------------------------------------

#[tauri::command]
fn get_bootstrap(state: State<'_, AppState>) -> BootstrapPayload {
    let sys = get_or_probe_system(&state);
    let settings = state
        .settings
        .read()
        .map(|s| s.clone())
        .unwrap_or_default();
    let cache = state.paths.cache_stats();
    BootstrapPayload {
        system: sys,
        settings,
        cache,
    }
}

/// C1 + #5: Return canonical `AppSettings` directly via Serde while preserving live Rust-tracked window geometry.
#[tauri::command]
fn update_settings(
    state: State<'_, AppState>,
    settings: AppSettings,
) -> Result<AppSettings, String> {
    let mut normalized = settings;
    if let Some(ref dir) = normalized.custom_output_dir {
        if dir.trim().is_empty() {
            normalized.custom_output_dir = None;
        }
    }
    if let Ok(mut guard) = state.settings.write() {
        // #5: Preserve live Rust-tracked window size/maximized state so React settings saves never clobber it!
        normalized.window_width = guard.window_width.or(normalized.window_width);
        normalized.window_height = guard.window_height.or(normalized.window_height);
        normalized.window_maximized = guard.window_maximized;
        state.paths.save_settings(&normalized)?;
        *guard = normalized.clone();
    } else {
        state.paths.save_settings(&normalized)?;
    }
    Ok(normalized)
}

#[tauri::command]
fn reset_settings(state: State<'_, AppState>) -> Result<AppSettings, String> {
    let defaults = AppSettings::default();
    state.paths.save_settings(&defaults)?;
    if let Ok(mut guard) = state.settings.write() {
        *guard = defaults.clone();
    }
    Ok(defaults)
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
        "missingAssets": loaded.missing_assets,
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
    if let Ok(guard) = state.settings.read() {
        let _ = state.paths.save_settings(&guard);
    }
    state.cancel_all_exports();
    // H1: Immediately terminate any running FFmpeg/ffprobe child processes before cleaning temp & exiting
    state.job_guard.terminate_all();
    state.paths.cleanup_temp();
    app.exit(0);
}

#[tauri::command]
async fn check_app_update(state: State<'_, AppState>) -> Result<UpdateInfo, String> {
    updater::check_app_update(&state.paths).await
}

#[tauri::command]
async fn install_app_update(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    if state.has_active_exports() {
        return Err("Please wait for or cancel the active sticker export before updating Stick Box.".into());
    }
    if state
        .app_update_in_flight
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return Err("An app update is already in progress.".into());
    }
    struct Guard<'a>(&'a std::sync::atomic::AtomicBool);
    impl Drop for Guard<'_> {
        fn drop(&mut self) {
            self.0.store(false, Ordering::SeqCst);
        }
    }
    let _g = Guard(&state.app_update_in_flight);
    updater::install_app_update(&app, &state.paths).await
}

#[tauri::command]
async fn check_ffmpeg_update(state: State<'_, AppState>) -> Result<FfmpegUpdateInfo, String> {
    updater::check_ffmpeg_update(&state.paths).await
}

#[tauri::command]
async fn update_ffmpeg(
    app: AppHandle,
    state: State<'_, AppState>,
    force: Option<bool>,
) -> Result<FfmpegUpdateResult, String> {
    if state.has_active_exports() {
        return Err("Please wait for or cancel the active sticker export before updating FFmpeg.".into());
    }
    if state.has_in_flight_proxies() {
        return Err("Please wait a moment for background video proxy preparation to finish before updating FFmpeg.".into());
    }
    if state
        .ffmpeg_update_in_flight
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return Err("An FFmpeg update is already in progress.".into());
    }
    struct Guard<'a>(&'a std::sync::atomic::AtomicBool);
    impl Drop for Guard<'_> {
        fn drop(&mut self) {
            self.0.store(false, Ordering::SeqCst);
        }
    }
    let _g = Guard(&state.ffmpeg_update_in_flight);
    let res = updater::update_ffmpeg(&app, &state.paths, force.unwrap_or(false)).await?;
    // L2: Invalidate cached SystemProfile so refreshed FFmpeg path/version shows up immediately
    if let Ok(mut guard) = state.cached_system.write() {
        *guard = None;
    }
    Ok(res)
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

            // Wave 5: Restore last saved logical window size (clamped to monitor work area) & maximized state
            if let Some(win) = app.get_webview_window("main") {
                if let (Some(sw), Some(sh)) = (settings.window_width, settings.window_height) {
                    let (max_w, max_h) = win
                        .current_monitor()
                        .ok()
                        .flatten()
                        .map(|m| {
                            let scale = m.scale_factor().max(1.0);
                            let sz = m.size();
                            (
                                ((sz.width as f64 / scale).floor() as u32).max(1120),
                                ((sz.height as f64 / scale).floor() as u32).max(720),
                            )
                        })
                        .unwrap_or((3840, 2160));
                    let w = sw.clamp(1120, max_w);
                    let h = sh.clamp(720, max_h);
                    let _ = win.set_size(Size::Logical(LogicalSize::new(w as f64, h as f64)));
                    let _ = win.center();
                }
                if settings.window_maximized {
                    let _ = win.maximize();
                }
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            match event {
                WindowEvent::Resized(phys_size) => {
                    // Track last non-maximized logical window size + maximized flag in memory (persisted on close)
                    if phys_size.width > 0 && phys_size.height > 0 {
                        let app = window.app_handle();
                        if let Some(st) = app.try_state::<AppState>() {
                            let is_max = window.is_maximized().unwrap_or(false);
                            let is_min = window.is_minimized().unwrap_or(false);
                            if !is_min {
                                if let Ok(mut s) = st.settings.write() {
                                    s.window_maximized = is_max;
                                    if !is_max {
                                        let scale = window.scale_factor().unwrap_or(1.0).max(1.0);
                                        let lw = (phys_size.width as f64 / scale).round() as u32;
                                        let lh = (phys_size.height as f64 / scale).round() as u32;
                                        if lw >= 1000 && lh >= 640 {
                                            s.window_width = Some(lw);
                                            s.window_height = Some(lh);
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
                WindowEvent::CloseRequested { api, .. } => {
                    let app = window.app_handle();
                    if let Some(st) = app.try_state::<AppState>() {
                        if let Ok(guard) = st.settings.read() {
                            let _ = st.paths.save_settings(&guard);
                        }
                        if st.has_active_exports() {
                            api.prevent_close();
                            let _ = app.emit("close-requested", ());
                        } else {
                            st.job_guard.terminate_all();
                            st.paths.cleanup_temp();
                        }
                    }
                }
                _ => {}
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
