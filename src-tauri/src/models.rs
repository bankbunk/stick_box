use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex, RwLock};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::media_server::MediaServer;
use crate::paths::AppPaths;
use crate::win_native::JobGuard;

pub const TELEGRAM_MAX_BYTES: u64 = 262_144;
pub const SAFE_CAP_BYTES: u64 = 261_500;
pub const SWEET_SPOT_MIN_BYTES: u64 = 253_952;
pub const AIM_BYTES: u64 = 258_560;
pub const DEFAULT_PATCH_DURATION_MS: f64 = 420.69;

pub fn is_video_extension(path: &Path) -> bool {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    matches!(
        ext.as_str(),
        "mp4" | "mkv" | "webm" | "mov" | "avi" | "m4v" | "flv" | "ts" | "mts" | "m2ts" | "ogv" | "wmv" | "gif"
    )
}

pub fn is_image_extension(path: &Path) -> bool {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    matches!(
        ext.as_str(),
        "png" | "webp" | "jpg" | "jpeg" | "bmp" | "tiff" | "tif" | "avif"
    )
}

pub fn mime_for_path(path: &Path) -> &'static str {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    match ext.as_str() {
        "mp4" | "m4v" => "video/mp4",
        "webm" => "video/webm",
        "mkv" => "video/x-matroska",
        "mov" => "video/quicktime",
        "avi" => "video/x-msvideo",
        "png" => "image/png",
        "webp" => "image/webp",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "bmp" => "image/bmp",
        "svg" => "image/svg+xml",
        _ => "application/octet-stream",
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum OutputDestination {
    Desktop,
    SameFolder,
    Custom,
    Ask,
}

impl Default for OutputDestination {
    fn default() -> Self {
        Self::Desktop
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    #[serde(default)]
    pub export_destination: OutputDestination,
    #[serde(default)]
    pub custom_output_dir: Option<String>,
    #[serde(default = "default_filename_suffix")]
    pub filename_suffix: String,
    #[serde(default = "default_max_proxy_cache_mb")]
    pub max_proxy_cache_mb: u64,
    #[serde(default = "default_max_proxy_age_days")]
    pub max_proxy_age_days: u64,
    #[serde(default = "default_target_max_bytes", alias = "defaultAutoFitCapBytes")]
    pub target_max_bytes: u64,
    #[serde(default = "default_sweet_spot_min_bytes")]
    pub sweet_spot_min_bytes: u64,
    #[serde(default = "default_true", alias = "longStickerModeDefault")]
    pub long_sticker_mode: bool,
    #[serde(default = "default_patch_duration_ms")]
    pub patch_duration_ms: f64,
    #[serde(default = "default_cpu_used", alias = "cpuUsed")]
    pub default_cpu_used: u8,
    #[serde(default = "default_scaling_algo")]
    pub scaling_algo: String,
    #[serde(default = "default_font_family")]
    pub last_font_family: String,
    #[serde(default = "default_font_weight")]
    pub last_font_weight: u16,
    #[serde(default = "default_font_size")]
    pub last_font_size: f64,
    #[serde(default = "default_text_color")]
    pub last_text_color: String,
    #[serde(default = "default_true", alias = "checkUpdatesOnStartup")]
    pub auto_check_updates: bool,
    #[serde(default)]
    pub window_width: Option<u32>,
    #[serde(default)]
    pub window_height: Option<u32>,
    #[serde(default)]
    pub window_maximized: bool,
    #[serde(default)]
    pub left_dock_width: Option<u32>,
    #[serde(default)]
    pub right_dock_width: Option<u32>,
    #[serde(default)]
    pub text_defaults: Option<Value>,
}

fn default_filename_suffix() -> String {
    "_sticker".to_string()
}

fn default_max_proxy_cache_mb() -> u64 {
    1536
}
fn default_max_proxy_age_days() -> u64 {
    14
}
fn default_target_max_bytes() -> u64 {
    SAFE_CAP_BYTES
}
fn default_sweet_spot_min_bytes() -> u64 {
    SWEET_SPOT_MIN_BYTES
}
fn default_true() -> bool {
    true
}
fn default_patch_duration_ms() -> f64 {
    DEFAULT_PATCH_DURATION_MS
}
fn default_cpu_used() -> u8 {
    2
}
fn default_scaling_algo() -> String {
    "lanczos".to_string()
}
fn default_font_family() -> String {
    "Segoe UI".to_string()
}
fn default_font_weight() -> u16 {
    700
}
fn default_font_size() -> f64 {
    56.0
}
fn default_text_color() -> String {
    "#FFFFFF".to_string()
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            export_destination: OutputDestination::Desktop,
            custom_output_dir: None,
            filename_suffix: default_filename_suffix(),
            max_proxy_cache_mb: default_max_proxy_cache_mb(),
            max_proxy_age_days: default_max_proxy_age_days(),
            target_max_bytes: default_target_max_bytes(),
            sweet_spot_min_bytes: default_sweet_spot_min_bytes(),
            long_sticker_mode: true,
            patch_duration_ms: default_patch_duration_ms(),
            default_cpu_used: default_cpu_used(),
            scaling_algo: default_scaling_algo(),
            last_font_family: default_font_family(),
            last_font_weight: default_font_weight(),
            last_font_size: default_font_size(),
            last_text_color: default_text_color(),
            auto_check_updates: true,
            window_width: None,
            window_height: None,
            window_maximized: false,
            left_dock_width: None,
            right_dock_width: None,
            text_defaults: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemProfile {
    pub app_version: String,
    pub portable_mode: bool,
    pub data_dir: String,
    pub exe_dir: String,
    pub cpu_name: String,
    pub logical_cores: usize,
    pub physical_cores: usize,
    pub ffmpeg_path: Option<String>,
    pub ffprobe_path: Option<String>,
    pub ffmpeg_version: Option<String>,
    pub ffmpeg_ready: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CacheStats {
    pub proxy_bytes: u64,
    pub proxy_count: u64,
    pub thumb_bytes: u64,
    pub thumb_count: u64,
    pub temp_bytes: u64,
    pub total_bytes: u64,
    pub total_files: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClearCacheResult {
    pub freed_bytes: u64,
    pub files_removed: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BootstrapPayload {
    pub system: SystemProfile,
    pub settings: AppSettings,
    pub cache: CacheStats,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum MediaKind {
    Video,
    Image,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaAsset {
    pub id: String,
    pub path: String,
    pub file_name: String,
    pub kind: MediaKind,
    pub width: u32,
    pub height: u32,
    #[serde(default)]
    pub duration_sec: Option<f64>,
    #[serde(default)]
    pub fps: Option<f64>,
    #[serde(default)]
    pub frame_count: Option<u64>,
    #[serde(default)]
    pub codec: Option<String>,
    #[serde(default)]
    pub pix_fmt: Option<String>,
    #[serde(default)]
    pub avg_gop_frames: Option<f64>,
    #[serde(default)]
    pub needs_proxy: bool,
    #[serde(default)]
    pub has_alpha: bool,
    pub size_bytes: u64,
    pub mtime_ms: u64,
    pub src_url: String,
    #[serde(default)]
    pub thumb_url: Option<String>,
    #[serde(default)]
    pub proxy_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FilmstripInfo {
    pub sprite_url: String,
    pub cols: u32,
    pub rows: u32,
    pub tile_w: u32,
    pub tile_h: u32,
    pub count: u32,
    pub interval_sec: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreparePlaybackAck {
    pub asset_id: String,
    pub status: String,
    pub proxy_url: Option<String>,
    pub filmstrip: Option<FilmstripInfo>,
    #[serde(default)]
    pub thumb_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaProxyProgressEvent {
    pub asset_id: String,
    pub stage: String,
    pub pct: f64,
    pub proxy_url: Option<String>,
    pub filmstrip: Option<FilmstripInfo>,
    #[serde(default)]
    pub thumb_url: Option<String>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportVideoSpec {
    pub path: String,
    #[serde(default)]
    pub start_sec: f64,
    pub duration_sec: f64,
    #[serde(default)]
    pub timeline_start_sec: f64,
    #[serde(default)]
    pub timeline_end_sec: Option<f64>,
    #[serde(default)]
    pub z_order: i32,
    #[serde(default = "default_speed")]
    pub speed: f64,
    #[serde(default)]
    pub pan_x: f64,
    #[serde(default)]
    pub pan_y: f64,
    #[serde(default = "default_zoom")]
    pub zoom: f64,
    #[serde(default)]
    pub rotation_deg: f64,
    #[serde(default)]
    pub flip_h: bool,
    #[serde(default)]
    pub flip_v: bool,
    #[serde(default = "default_opacity")]
    pub opacity: f64,
    #[serde(default = "default_mask_kind")]
    pub mask_kind: String,
    #[serde(default)]
    pub mask_radius_px: f64,
}

fn default_speed() -> f64 {
    1.0
}
fn default_zoom() -> f64 {
    1.0
}
fn default_opacity() -> f64 {
    1.0
}
fn default_mask_kind() -> String {
    "none".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportCanvasBg {
    pub mode: String,
    #[serde(default = "default_bg_color")]
    pub color: String,
}

fn default_bg_color() -> String {
    "#000000".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportOverlaySpec {
    pub png_base64: String,
    #[serde(default)]
    pub start_sec: f64,
    pub end_sec: f64,
    #[serde(default)]
    pub behind_video: bool,
    #[serde(default)]
    pub z_order: i32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportEncodingConfig {
    #[serde(default = "default_export_mode")]
    pub mode: String,
    #[serde(default = "default_target_max_bytes")]
    pub target_max_bytes: u64,
    #[serde(default = "default_sweet_spot_min_bytes")]
    pub sweet_spot_min_bytes: u64,
    #[serde(default = "default_true")]
    pub long_sticker_mode: bool,
    #[serde(default = "default_patch_duration_ms")]
    pub patch_duration_ms: f64,
    #[serde(default)]
    pub manual_crf: Option<u8>,
    #[serde(default)]
    pub manual_bitrate_kbps: Option<u32>,
    #[serde(default)]
    pub manual_fps: Option<u32>,
    #[serde(default = "default_cpu_used")]
    pub cpu_used: u8,
    #[serde(default = "default_scaling_algo")]
    pub scaling_algo: String,
    #[serde(default = "default_true")]
    pub two_pass: bool,
}

fn default_export_mode() -> String {
    "auto_fit".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportStickerRequest {
    #[serde(default)]
    pub job_id: Option<String>,
    #[serde(default)]
    pub output_path: Option<String>,
    #[serde(default, alias = "baseName")]
    pub suggested_name: Option<String>,
    #[serde(default)]
    pub video: Option<ExportVideoSpec>,
    #[serde(default)]
    pub videos: Vec<ExportVideoSpec>,
    pub duration_sec: f64,
    pub canvas_bg: ExportCanvasBg,
    #[serde(default)]
    pub overlays: Vec<ExportOverlaySpec>,
    pub encoding: ExportEncodingConfig,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportJobAck {
    pub job_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportProgressEvent {
    pub job_id: String,
    pub phase: String,
    pub pass_number: u32,
    pub total_passes: u32,
    pub attempt: u32,
    pub fps: u32,
    pub bitrate_kbps: u32,
    pub pct: f64,
    pub est_bytes: Option<u64>,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportFinishedEvent {
    pub job_id: String,
    pub ok: bool,
    pub output_path: Option<String>,
    pub preview_url: Option<String>,
    pub size_bytes: Option<u64>,
    pub within_limit: Option<bool>,
    pub duration_sec: Option<f64>,
    pub patched_duration_ms: Option<f64>,
    pub actual_fps: Option<u32>,
    pub has_alpha: Option<bool>,
    pub passes_run: Option<u32>,
    pub elapsed_ms: Option<u64>,
    #[serde(default)]
    pub cancelled: bool,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemFontInfo {
    pub family: String,
    pub has_arabic_persian: bool,
    #[serde(default)]
    pub weights: Vec<u16>,
    #[serde(default)]
    pub styles: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FontsEnrichedEvent {
    pub fonts: Vec<SystemFontInfo>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectSummary {
    pub id: String,
    pub name: String,
    pub created_at_ms: u64,
    pub updated_at_ms: u64,
    pub preview_url: String,
    pub has_video: bool,
    pub duration_sec: f64,
    pub layer_count: usize,
    pub asset_count: usize,
    pub total_assets_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectAssetSource {
    pub asset_id: String,
    pub source_path: String,
    pub file_name: String,
    pub kind: MediaKind,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectAssetRef {
    pub asset_id: String,
    pub file_name: String,
    #[serde(default)]
    pub rel_path: String,
    pub kind: MediaKind,
    pub width: u32,
    pub height: u32,
    #[serde(default)]
    pub duration_sec: Option<f64>,
    #[serde(default)]
    pub fps: Option<f64>,
    #[serde(default)]
    pub frame_count: Option<u64>,
    #[serde(default)]
    pub codec: Option<String>,
    #[serde(default)]
    pub pix_fmt: Option<String>,
    #[serde(default)]
    pub has_alpha: bool,
    #[serde(default)]
    pub needs_proxy: Option<bool>,
    pub size_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveProjectRequest {
    #[serde(default)]
    pub id: Option<String>,
    pub name: String,
    pub preview_png_base64: String,
    pub document: Value,
    #[serde(default)]
    pub asset_sources: Vec<ProjectAssetSource>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoadedProject {
    pub summary: ProjectSummary,
    pub document: Value,
    pub media_assets: Vec<MediaAsset>,
    #[serde(default)]
    pub missing_assets: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    pub current_version: String,
    pub latest_version: String,
    pub update_available: bool,
    pub release_url: String,
    pub release_notes: String,
    pub asset_url: Option<String>,
    pub asset_name: Option<String>,
    pub asset_size: Option<u64>,
    pub sha256: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FfmpegUpdateInfo {
    pub installed_version: Option<String>,
    pub installed_release: Option<String>,
    pub latest_release: String,
    pub update_available: bool,
    pub asset_name: String,
    pub asset_url: String,
    pub asset_size: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FfmpegUpdateResult {
    pub updated: bool,
    pub version: Option<String>,
    pub release_name: String,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskProgressEvent {
    pub kind: String,
    pub pct: f64,
    pub message: String,
}

pub struct AppState {
    pub paths: AppPaths,
    pub settings: RwLock<AppSettings>,
    pub media_server: MediaServer,
    pub job_guard: Arc<JobGuard>,
    pub assets: RwLock<HashMap<String, MediaAsset>>,
    pub active_exports: Mutex<HashMap<String, Arc<AtomicBool>>>,
    pub in_flight_proxies: Mutex<HashSet<String>>,
    pub app_update_in_flight: AtomicBool,
    pub ffmpeg_update_in_flight: AtomicBool,
    pub fonts_cache: RwLock<Option<Vec<SystemFontInfo>>>,
    pub cached_system: RwLock<Option<SystemProfile>>,
    pub last_preview_route: Mutex<Option<String>>,
}

impl AppState {
    pub fn new(paths: AppPaths, settings: AppSettings, media_server: MediaServer) -> Self {
        Self {
            paths,
            settings: RwLock::new(settings),
            media_server,
            job_guard: Arc::new(JobGuard::new()),
            assets: RwLock::new(HashMap::new()),
            active_exports: Mutex::new(HashMap::new()),
            in_flight_proxies: Mutex::new(HashSet::new()),
            app_update_in_flight: AtomicBool::new(false),
            ffmpeg_update_in_flight: AtomicBool::new(false),
            fonts_cache: RwLock::new(None),
            cached_system: RwLock::new(None),
            last_preview_route: Mutex::new(None),
        }
    }

    pub fn has_in_flight_proxies(&self) -> bool {
        self.in_flight_proxies
            .lock()
            .map(|s| !s.is_empty())
            .unwrap_or(false)
    }

    pub fn has_active_exports(&self) -> bool {
        self.active_exports
            .lock()
            .map(|m| !m.is_empty())
            .unwrap_or(false)
    }

    pub fn cancel_all_exports(&self) {
        if let Ok(map) = self.active_exports.lock() {
            for flag in map.values() {
                flag.store(true, std::sync::atomic::Ordering::SeqCst);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_app_settings_roundtrip_no_duplicate_fields() {
        let orig = AppSettings::default();
        let json = serde_json::to_string(&orig).unwrap();
        let v: Value = serde_json::from_str(&json).unwrap();
        let obj = v.as_object().unwrap();
        // Ensure canonical fields present and no legacy alias duplicates emitted
        assert!(obj.contains_key("targetMaxBytes"));
        assert!(!obj.contains_key("defaultAutoFitCapBytes"));
        assert!(obj.contains_key("longStickerMode"));
        assert!(!obj.contains_key("longStickerModeDefault"));
        assert!(obj.contains_key("defaultCpuUsed"));
        assert!(!obj.contains_key("cpuUsed"));
        assert!(obj.contains_key("autoCheckUpdates"));
        assert!(!obj.contains_key("checkUpdatesOnStartup"));
        assert_eq!(obj.get("customOutputDir"), Some(&Value::Null));

        // Round-trip deserialization MUST succeed cleanly
        let parsed: AppSettings = serde_json::from_str(&json).unwrap();
        assert_eq!(parsed.target_max_bytes, orig.target_max_bytes);
        assert_eq!(parsed.custom_output_dir, None);
    }
}
