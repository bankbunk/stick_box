use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use base64::Engine as _;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use uuid::Uuid;

use crate::models::{
    mime_for_path, AppState, LoadedProject, MediaAsset, MediaKind, ProjectAssetRef,
    ProjectSummary, SaveProjectRequest,
};
use crate::paths::{atomic_write_bytes, atomic_write_json, now_unix_ms, sanitize_file_segment, AppPaths};

const PROJECT_SCHEMA_VERSION: u32 = 1;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredProjectFile {
    #[serde(default = "default_schema_version")]
    schema_version: u32,
    id: String,
    name: String,
    created_at_ms: u64,
    updated_at_ms: u64,
    #[serde(default)]
    has_video: bool,
    #[serde(default = "default_duration")]
    duration_sec: f64,
    #[serde(default)]
    layer_count: usize,
    #[serde(default)]
    asset_count: usize,
    #[serde(default)]
    total_assets_bytes: u64,
    document: Value,
}

fn default_schema_version() -> u32 {
    PROJECT_SCHEMA_VERSION
}
fn default_duration() -> f64 {
    3.0
}

/// Validates a project ID strictly against `^prj_[a-zA-Z0-9_-]+$` to prevent any path traversal.
pub fn is_valid_project_id(id: &str) -> bool {
    if !id.starts_with("prj_") || id.len() < 5 || id.len() > 64 {
        return false;
    }
    id[4..]
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

fn generate_project_id() -> String {
    format!("prj_{}", &Uuid::new_v4().simple().to_string()[..12])
}

fn project_dir(paths: &AppPaths, id: &str) -> Result<PathBuf, String> {
    if !is_valid_project_id(id) {
        return Err(format!("Invalid project ID: {id}"));
    }
    Ok(paths.projects_dir().join(id))
}

fn clamp_project_name(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return "Untitled Sticker".into();
    }
    trimmed.chars().take(80).collect()
}

fn stored_asset_filename(asset_id: &str, file_name: &str) -> String {
    let safe_id = sanitize_file_segment(asset_id, "asset");
    let safe_name = sanitize_file_segment(file_name, "media.bin");
    format!("{safe_id}_{safe_name}")
}

fn paths_same_file(a: &Path, b: &Path) -> bool {
    if let (Ok(ca), Ok(cb)) = (fs::canonicalize(a), fs::canonicalize(b)) {
        if cfg!(windows) {
            return ca
                .to_string_lossy()
                .eq_ignore_ascii_case(&cb.to_string_lossy());
        }
        return ca == cb;
    }
    if cfg!(windows) {
        a.to_string_lossy()
            .eq_ignore_ascii_case(&b.to_string_lossy())
    } else {
        a == b
    }
}

/// Hardlinks `src` into `dst` (zero disk duplication on same NTFS volume), falling back to copy.
/// If `src` and `dst` already refer to the exact same file on disk (e.g. re-saving an open project),
/// leaves it untouched.
fn link_or_copy_asset(src: &Path, dst: &Path) -> Result<u64, String> {
    if !src.is_file() {
        return Err(format!("Asset file missing on disk: {}", src.display()));
    }
    if dst.is_file() && paths_same_file(src, dst) {
        return fs::metadata(dst)
            .map(|m| m.len())
            .map_err(|e| format!("Cannot stat asset {}: {e}", dst.display()));
    }
    if let Some(parent) = dst.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Cannot create assets directory: {e}"))?;
    }
    if dst.exists() {
        let _ = fs::remove_file(dst);
    }
    if fs::hard_link(src, dst).is_err() {
        fs::copy(src, dst).map_err(|e| {
            format!(
                "Failed copying asset {} -> {}: {e}",
                src.display(),
                dst.display()
            )
        })?;
    }
    fs::metadata(dst)
        .map(|m| m.len())
        .map_err(|e| format!("Cannot read asset metadata: {e}"))
}

fn decode_png_base64(raw: &str) -> Result<Vec<u8>, String> {
    let trimmed = raw.trim();
    let payload = trimmed
        .strip_prefix("data:image/png;base64,")
        .or_else(|| trimmed.split_once("base64,").map(|(_, b)| b))
        .unwrap_or(trimmed);
    base64::engine::general_purpose::STANDARD
        .decode(payload)
        .map_err(|e| format!("Invalid preview PNG base64: {e}"))
}

fn file_mtime_ms(path: &Path) -> u64 {
    fs::metadata(path)
        .ok()
        .and_then(|m| m.modified().ok())
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn extract_doc_stats(doc: &Value) -> (bool, f64, usize) {
    let has_video = doc
        .get("activeVideoId")
        .and_then(|v| v.as_str())
        .map(|s| !s.trim().is_empty())
        .unwrap_or(false);
    let duration_sec = doc
        .get("timeline")
        .and_then(|t| t.get("durationSec"))
        .and_then(|v| v.as_f64())
        .filter(|d| d.is_finite() && *d > 0.0)
        .unwrap_or(3.0);
    let layer_count = doc
        .get("layers")
        .and_then(|l| l.as_array())
        .map(|a| a.len())
        .unwrap_or(0);
    (has_video, duration_sec, layer_count)
}

fn build_summary<F>(stored: &StoredProjectFile, proj_dir: &Path, register_preview: &mut F) -> ProjectSummary
where
    F: FnMut(&str, PathBuf) -> String,
{
    let preview_path = proj_dir.join("preview.png");
    let preview_url = if preview_path.is_file() {
        let base = register_preview(&stored.id, preview_path);
        if base.is_empty() {
            String::new()
        } else {
            format!("{base}?v={}", stored.updated_at_ms)
        }
    } else {
        String::new()
    };

    ProjectSummary {
        id: stored.id.clone(),
        name: stored.name.clone(),
        created_at_ms: stored.created_at_ms,
        updated_at_ms: stored.updated_at_ms,
        preview_url,
        has_video: stored.has_video,
        duration_sec: stored.duration_sec,
        layer_count: stored.layer_count,
        asset_count: stored.asset_count,
        total_assets_bytes: stored.total_assets_bytes,
    }
}

fn list_projects_core<F>(paths: &AppPaths, mut register_preview: F) -> Vec<ProjectSummary>
where
    F: FnMut(&str, PathBuf) -> String,
{
    let root = paths.projects_dir();
    let Ok(rd) = fs::read_dir(&root) else {
        return Vec::new();
    };

    let mut items = Vec::new();
    for entry in rd.flatten() {
        let p = entry.path();
        if !p.is_dir() {
            continue;
        }
        let Some(dir_name) = p.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if !is_valid_project_id(dir_name) {
            continue;
        }
        let meta_path = p.join("project.json");
        let Ok(raw) = fs::read_to_string(&meta_path) else {
            continue;
        };
        let Ok(stored) = serde_json::from_str::<StoredProjectFile>(&raw) else {
            continue;
        };
        items.push(build_summary(&stored, &p, &mut register_preview));
    }

    items.sort_by(|a, b| b.updated_at_ms.cmp(&a.updated_at_ms));
    items
}

fn save_project_core<F>(
    paths: &AppPaths,
    req: SaveProjectRequest,
    mut register_preview: F,
) -> Result<ProjectSummary, String>
where
    F: FnMut(&str, PathBuf) -> String,
{
    let id = match req.id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(existing) => {
            if !is_valid_project_id(existing) {
                return Err(format!("Invalid project ID: {existing}"));
            }
            existing.to_string()
        }
        None => generate_project_id(),
    };

    let pdir = project_dir(paths, &id)?;
    let assets_dir = pdir.join("assets");

    // M16: Validate & decode preview_png_base64 BEFORE mutating/pruning assets/
    let preview_png_bytes = if !req.preview_png_base64.trim().is_empty() {
        Some(decode_png_base64(&req.preview_png_base64)?)
    } else {
        None
    };

    fs::create_dir_all(&assets_dir)
        .map_err(|e| format!("Cannot create project directory {}: {e}", pdir.display()))?;

    let now = now_unix_ms();
    let existing_created = fs::read_to_string(pdir.join("project.json"))
        .ok()
        .and_then(|raw| serde_json::from_str::<StoredProjectFile>(&raw).ok())
        .map(|s| s.created_at_ms)
        .unwrap_or(now);

    // 1. Link or copy all referenced assets into projects/<id>/assets/
    let mut keep_files: HashSet<String> = HashSet::new();
    let mut rel_by_asset_id: HashMap<String, (String, u64)> = HashMap::new();
    let mut total_assets_bytes = 0u64;

    for src_item in &req.asset_sources {
        let fname = stored_asset_filename(&src_item.asset_id, &src_item.file_name);
        let dst = assets_dir.join(&fname);
        let src_path = PathBuf::from(&src_item.source_path);
        let sz = if src_path.is_file() {
            link_or_copy_asset(&src_path, &dst)?
        } else if dst.is_file() {
            // Already stored inside project assets directory
            fs::metadata(&dst).map(|m| m.len()).unwrap_or(0)
        } else {
            return Err(format!(
                "Source asset '{}' no longer exists at {}",
                src_item.file_name, src_item.source_path
            ));
        };
        keep_files.insert(fname.to_ascii_lowercase());
        rel_by_asset_id.insert(src_item.asset_id.clone(), (format!("assets/{fname}"), sz));
        total_assets_bytes = total_assets_bytes.saturating_add(sz);
    }

    // 2. Prune orphaned files in assets/
    if let Ok(rd) = fs::read_dir(&assets_dir) {
        for entry in rd.flatten() {
            let ep = entry.path();
            if ep.is_file() {
                if let Some(name) = ep.file_name().and_then(|n| n.to_str()) {
                    if !keep_files.contains(&name.to_ascii_lowercase()) {
                        let _ = fs::remove_file(&ep);
                    }
                }
            }
        }
    }

    // 3. Normalize document.assetRefs[].relPath and sizeBytes
    let mut document = req.document;
    if let Some(arr) = document.get_mut("assetRefs").and_then(|v| v.as_array_mut()) {
        for entry in arr.iter_mut() {
            if let Some(aid) = entry
                .get("assetId")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string())
            {
                if let Some((rel, sz)) = rel_by_asset_id.get(&aid) {
                    if let Some(obj) = entry.as_object_mut() {
                        obj.insert("relPath".into(), Value::String(rel.clone()));
                        obj.insert("sizeBytes".into(), Value::Number((*sz).into()));
                    }
                }
            }
        }
    }

    // 4. Write pre-validated preview.png atomically if provided
    if let Some(png_bytes) = preview_png_bytes {
        atomic_write_bytes(&pdir.join("preview.png"), &png_bytes)?;
    }

    // 5. Write project.json atomically
    let (has_video, duration_sec, layer_count) = extract_doc_stats(&document);
    let stored = StoredProjectFile {
        schema_version: PROJECT_SCHEMA_VERSION,
        id: id.clone(),
        name: clamp_project_name(&req.name),
        created_at_ms: existing_created,
        updated_at_ms: now,
        has_video,
        duration_sec,
        layer_count,
        asset_count: req.asset_sources.len(),
        total_assets_bytes,
        document,
    };

    atomic_write_json(&pdir.join("project.json"), &stored)?;
    Ok(build_summary(&stored, &pdir, &mut register_preview))
}

fn load_project_core<FP, FA>(
    paths: &AppPaths,
    id: &str,
    mut register_preview: FP,
    mut register_asset: FA,
) -> Result<LoadedProject, String>
where
    FP: FnMut(&str, PathBuf) -> String,
    FA: FnMut(&str, PathBuf, &'static str) -> String,
{
    let pdir = project_dir(paths, id)?;
    let meta_path = pdir.join("project.json");
    let raw = fs::read_to_string(&meta_path)
        .map_err(|_| format!("Project '{id}' not found on disk."))?;
    let stored: StoredProjectFile =
        serde_json::from_str(&raw).map_err(|e| format!("Corrupted project.json: {e}"))?;

    let asset_refs: Vec<ProjectAssetRef> = stored
        .document
        .get("assetRefs")
        .cloned()
        .and_then(|v| serde_json::from_value(v).ok())
        .unwrap_or_default();

    let mut media_assets = Vec::with_capacity(asset_refs.len());
    let mut missing_assets = Vec::new();
    for aref in asset_refs {
        // Resolve strictly inside projects/<id>/assets/
        let candidate_name = Path::new(&aref.rel_path)
            .file_name()
            .and_then(|n| n.to_str())
            .map(|s| s.to_string())
            .unwrap_or_else(|| stored_asset_filename(&aref.asset_id, &aref.file_name));
        let asset_path = pdir.join("assets").join(&candidate_name);
        if !asset_path.is_file() {
            missing_assets.push(aref.file_name.clone());
            continue;
        }
        let mime = mime_for_path(&asset_path);
        let reg_id = format!("prj_{}_{}", id, sanitize_file_segment(&aref.asset_id, "a"));
        let size_bytes = fs::metadata(&asset_path)
            .map(|m| m.len())
            .unwrap_or(aref.size_bytes);
        let mtime_ms = file_mtime_ms(&asset_path);
        let base_src_url = register_asset(&reg_id, asset_path.clone(), mime);
        // #19: Cache-bust project asset URLs with mtime so MediaServer's max-age=3600 never serves stale replaced assets
        let src_url = if base_src_url.is_empty() {
            String::new()
        } else {
            format!("{base_src_url}?v={mtime_ms}")
        };
        let cache_key = crate::proxy::media_cache_key(&asset_path, size_bytes, mtime_ms);

        // H7: Re-attach cached video poster/proxy if present on disk
        let thumb_url = if aref.kind == MediaKind::Image {
            Some(src_url.clone())
        } else {
            let cached_poster = paths.thumbs_dir().join(format!("{cache_key}_poster.jpg"));
            if cached_poster.is_file() {
                Some(register_asset(
                    &format!("{reg_id}_thumb"),
                    cached_poster,
                    "image/jpeg",
                ))
            } else {
                None
            }
        };

        let needs_proxy = if aref.kind == MediaKind::Video {
            aref.needs_proxy.unwrap_or_else(|| {
                crate::ffmpeg::should_build_scrub_proxy(
                    aref.codec.as_deref(),
                    aref.pix_fmt.as_deref(),
                    aref.width,
                    aref.height,
                    None,
                    aref.has_alpha,
                    false,
                )
            })
        } else {
            false
        };

        let proxy_url = if aref.kind == MediaKind::Video {
            if !needs_proxy {
                Some(src_url.clone())
            } else {
                let (proxy_ext, proxy_mime) = if aref.has_alpha {
                    ("webm", "video/webm")
                } else {
                    ("mp4", "video/mp4")
                };
                let cached_proxy = paths.proxies_dir().join(format!("{cache_key}.{proxy_ext}"));
                if cached_proxy.is_file() {
                    Some(register_asset(
                        &format!("{reg_id}_proxy"),
                        cached_proxy,
                        proxy_mime,
                    ))
                } else {
                    None
                }
            }
        } else {
            None
        };

        media_assets.push(MediaAsset {
            id: aref.asset_id,
            path: asset_path.to_string_lossy().to_string(),
            file_name: aref.file_name,
            kind: aref.kind,
            width: aref.width,
            height: aref.height,
            duration_sec: aref.duration_sec,
            fps: aref.fps,
            frame_count: aref.frame_count,
            codec: aref.codec,
            pix_fmt: aref.pix_fmt,
            avg_gop_frames: None,
            needs_proxy,
            has_alpha: aref.has_alpha,
            size_bytes,
            mtime_ms,
            src_url,
            thumb_url,
            proxy_url,
        });
    }

    let summary = build_summary(&stored, &pdir, &mut register_preview);
    Ok(LoadedProject {
        summary,
        document: stored.document,
        media_assets,
        missing_assets,
    })
}

fn rename_project_core<F>(
    paths: &AppPaths,
    id: &str,
    name: &str,
    mut register_preview: F,
) -> Result<ProjectSummary, String>
where
    F: FnMut(&str, PathBuf) -> String,
{
    let pdir = project_dir(paths, id)?;
    let meta_path = pdir.join("project.json");
    let raw = fs::read_to_string(&meta_path)
        .map_err(|_| format!("Project '{id}' not found."))?;
    let mut stored: StoredProjectFile =
        serde_json::from_str(&raw).map_err(|e| format!("Corrupted project.json: {e}"))?;

    stored.name = clamp_project_name(name);
    stored.updated_at_ms = now_unix_ms();
    atomic_write_json(&meta_path, &stored)?;
    Ok(build_summary(&stored, &pdir, &mut register_preview))
}

fn duplicate_project_core<F>(
    paths: &AppPaths,
    id: &str,
    new_name: Option<String>,
    mut register_preview: F,
) -> Result<ProjectSummary, String>
where
    F: FnMut(&str, PathBuf) -> String,
{
    let src_dir = project_dir(paths, id)?;
    let raw = fs::read_to_string(src_dir.join("project.json"))
        .map_err(|_| format!("Project '{id}' not found."))?;
    let mut stored: StoredProjectFile =
        serde_json::from_str(&raw).map_err(|e| format!("Corrupted project.json: {e}"))?;

    let new_id = generate_project_id();
    let dst_dir = project_dir(paths, &new_id)?;
    let dst_assets = dst_dir.join("assets");
    fs::create_dir_all(&dst_assets)
        .map_err(|e| format!("Cannot create duplicate project folder: {e}"))?;

    let src_preview = src_dir.join("preview.png");
    if src_preview.is_file() {
        let _ = fs::copy(&src_preview, dst_dir.join("preview.png"));
    }

    let src_assets = src_dir.join("assets");
    if let Ok(rd) = fs::read_dir(&src_assets) {
        for entry in rd.flatten() {
            let ep = entry.path();
            if ep.is_file() {
                if let Some(fname) = ep.file_name() {
                    link_or_copy_asset(&ep, &dst_assets.join(fname))?;
                }
            }
        }
    }

    let now = now_unix_ms();
    stored.id = new_id;
    stored.name = match new_name.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(n) => clamp_project_name(n),
        None => clamp_project_name(&format!("{} (Copy)", stored.name)),
    };
    stored.created_at_ms = now;
    stored.updated_at_ms = now;

    atomic_write_json(&dst_dir.join("project.json"), &stored)?;
    Ok(build_summary(&stored, &dst_dir, &mut register_preview))
}

fn delete_project_core(paths: &AppPaths, id: &str) -> Result<(), String> {
    let pdir = project_dir(paths, id)?;
    if pdir.is_dir() {
        fs::remove_dir_all(&pdir)
            .map_err(|e| format!("Failed deleting project '{id}': {e}"))?;
    }
    Ok(())
}

// ---------- Public AppState-wired wrappers for Tauri commands ----------

pub fn list_projects(state: &AppState) -> Vec<ProjectSummary> {
    list_projects_core(&state.paths, |pid, preview_path| {
        state
            .media_server
            .register_file(&format!("prj_prev_{pid}"), preview_path, "image/png")
    })
}

pub fn save_project(state: &AppState, req: SaveProjectRequest) -> Result<ProjectSummary, String> {
    save_project_core(&state.paths, req, |pid, preview_path| {
        state
            .media_server
            .register_file(&format!("prj_prev_{pid}"), preview_path, "image/png")
    })
}

pub fn load_project(state: &AppState, id: &str) -> Result<LoadedProject, String> {
    let loaded = load_project_core(
        &state.paths,
        id,
        |pid, preview_path| {
            state
                .media_server
                .register_file(&format!("prj_prev_{pid}"), preview_path, "image/png")
        },
        |reg_id, asset_path, mime| state.media_server.register_file(reg_id, asset_path, mime),
    )?;

    if let Ok(mut map) = state.assets.write() {
        for asset in &loaded.media_assets {
            map.insert(asset.id.clone(), asset.clone());
        }
    }

    Ok(loaded)
}

pub fn rename_project(state: &AppState, id: &str, name: &str) -> Result<ProjectSummary, String> {
    rename_project_core(&state.paths, id, name, |pid, preview_path| {
        state
            .media_server
            .register_file(&format!("prj_prev_{pid}"), preview_path, "image/png")
    })
}

pub fn duplicate_project(
    state: &AppState,
    id: &str,
    new_name: Option<String>,
) -> Result<ProjectSummary, String> {
    duplicate_project_core(&state.paths, id, new_name, |pid, preview_path| {
        state
            .media_server
            .register_file(&format!("prj_prev_{pid}"), preview_path, "image/png")
    })
}

pub fn delete_project(state: &AppState, id: &str) -> Result<(), String> {
    delete_project_core(&state.paths, id)?;
    state.media_server.unregister(&format!("prj_prev_{id}"));
    state.media_server.unregister_prefix(&format!("prj_{id}_"));
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    use crate::models::ProjectAssetSource;

    const TINY_PNG_B64: &str =
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=";

    fn temp_paths(tag: &str) -> (PathBuf, AppPaths) {
        let root = std::env::temp_dir().join(format!(
            "stickbox_projects_test_{}_{}",
            tag,
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        let paths = AppPaths::from_dirs(root.clone(), root.clone(), true);
        (root, paths)
    }

    fn mock_preview(id: &str, _p: PathBuf) -> String {
        format!("http://127.0.0.1:9999/m/tok/prj_prev_{id}")
    }

    fn mock_asset(reg_id: &str, _p: PathBuf, _mime: &'static str) -> String {
        format!("http://127.0.0.1:9999/m/tok/{reg_id}")
    }

    #[test]
    fn validates_project_ids_and_blocks_traversal() {
        assert!(is_valid_project_id("prj_a1b2c3d4"));
        assert!(is_valid_project_id("prj_My-Test_01"));
        assert!(!is_valid_project_id("prj_"));
        assert!(!is_valid_project_id("../evil"));
        assert!(!is_valid_project_id("prj_../../etc"));
        assert!(!is_valid_project_id("prj_a/b"));
        assert!(!is_valid_project_id("prj_a\\b"));
        assert!(!is_valid_project_id("random_123"));
    }

    #[test]
    fn full_project_crud_and_hardlink_asset_survival() {
        let (root, paths) = temp_paths("crud");

        // Create external source video & image files
        let src_video = root.join("clip.mp4");
        let src_img = root.join("badge.png");
        fs::write(&src_video, b"fake-mp4-payload-123456").unwrap();
        fs::write(&src_img, b"fake-png-payload-abcdef").unwrap();

        let doc = json!({
            "schemaVersion": 1,
            "activeVideoId": "vid_1",
            "canvasBg": { "mode": "transparent", "color": "#000000", "previewBackdrop": "checker" },
            "layers": [{ "id": "l1", "type": "video" }, { "id": "l2", "type": "image" }],
            "timeline": { "playheadSec": 0.5, "inSec": 0.0, "durationSec": 2.5, "speed": 1.0, "showLayerTracks": false },
            "exportConfig": {},
            "assetRefs": [
                {
                    "assetId": "vid_1",
                    "fileName": "clip.mp4",
                    "relPath": "",
                    "kind": "video",
                    "width": 608,
                    "height": 1080,
                    "durationSec": 61.7,
                    "fps": 30.0,
                    "frameCount": 1851,
                    "codec": "av1",
                    "pixFmt": "yuv420p10le",
                    "hasAlpha": false,
                    "sizeBytes": 23
                },
                {
                    "assetId": "img_1",
                    "fileName": "badge.png",
                    "relPath": "",
                    "kind": "image",
                    "width": 128,
                    "height": 128,
                    "hasAlpha": true,
                    "sizeBytes": 23
                }
            ]
        });

        let req = SaveProjectRequest {
            id: None,
            name: "My Persian Sticker".into(),
            preview_png_base64: TINY_PNG_B64.into(),
            document: doc,
            asset_sources: vec![
                ProjectAssetSource {
                    asset_id: "vid_1".into(),
                    source_path: src_video.to_string_lossy().to_string(),
                    file_name: "clip.mp4".into(),
                    kind: MediaKind::Video,
                },
                ProjectAssetSource {
                    asset_id: "img_1".into(),
                    source_path: src_img.to_string_lossy().to_string(),
                    file_name: "badge.png".into(),
                    kind: MediaKind::Image,
                },
            ],
        };

        let saved = save_project_core(&paths, req, mock_preview).unwrap();
        assert!(is_valid_project_id(&saved.id));
        assert_eq!(saved.name, "My Persian Sticker");
        assert!(saved.has_video);
        assert_eq!(saved.layer_count, 2);
        assert_eq!(saved.asset_count, 2);
        assert_eq!(saved.total_assets_bytes, 46);
        assert!(saved.preview_url.contains("?v="));

        // Delete original source files — hardlinked/copied project assets MUST survive!
        fs::remove_file(&src_video).unwrap();
        fs::remove_file(&src_img).unwrap();

        // List
        let list = list_projects_core(&paths, mock_preview);
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].id, saved.id);

        // Load
        let loaded = load_project_core(&paths, &saved.id, mock_preview, mock_asset).unwrap();
        assert_eq!(loaded.media_assets.len(), 2);
        assert_eq!(
            fs::read(&loaded.media_assets[0].path).unwrap(),
            b"fake-mp4-payload-123456"
        );
        assert_eq!(
            fs::read(&loaded.media_assets[1].path).unwrap(),
            b"fake-png-payload-abcdef"
        );

        // Re-save in place with only 1 asset -> verify same-path survives & orphan gets pruned!
        let resave_req = SaveProjectRequest {
            id: Some(saved.id.clone()),
            name: "My Persian Sticker v2".into(),
            preview_png_base64: TINY_PNG_B64.into(),
            document: loaded.document.clone(),
            asset_sources: vec![ProjectAssetSource {
                asset_id: "vid_1".into(),
                source_path: loaded.media_assets[0].path.clone(),
                file_name: "clip.mp4".into(),
                kind: MediaKind::Video,
            }],
        };
        let resaved = save_project_core(&paths, resave_req, mock_preview).unwrap();
        assert_eq!(resaved.asset_count, 1);
        assert_eq!(resaved.total_assets_bytes, 23);
        let assets_in_dir: Vec<_> = fs::read_dir(paths.projects_dir().join(&saved.id).join("assets"))
            .unwrap()
            .flatten()
            .collect();
        assert_eq!(assets_in_dir.len(), 1);

        // Rename
        let renamed = rename_project_core(&paths, &saved.id, "Renamed Sticker", mock_preview).unwrap();
        assert_eq!(renamed.name, "Renamed Sticker");

        // Duplicate
        let dup = duplicate_project_core(&paths, &saved.id, None, mock_preview).unwrap();
        assert_ne!(dup.id, saved.id);
        assert_eq!(dup.name, "Renamed Sticker (Copy)");
        assert_eq!(list_projects_core(&paths, mock_preview).len(), 2);

        // Delete both
        delete_project_core(&paths, &saved.id).unwrap();
        delete_project_core(&paths, &dup.id).unwrap();
        assert!(list_projects_core(&paths, mock_preview).is_empty());

        // Path traversal delete rejected
        assert!(delete_project_core(&paths, "../outside").is_err());

        let _ = fs::remove_dir_all(&root);
    }
}
