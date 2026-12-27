use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::UNIX_EPOCH;

use serde::Deserialize;
use tokio::process::Command;
use uuid::Uuid;

use crate::models::{
    is_image_extension, is_video_extension, mime_for_path, AppState, MediaAsset, MediaKind,
};
use crate::paths::AppPaths;
use crate::proxy::media_cache_key;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

pub fn ffmpeg_command(bin: &Path) -> Command {
    let mut cmd = Command::new(bin);
    #[cfg(windows)]
    {
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd.stdin(Stdio::null());
    cmd
}

pub fn resolve_ffmpeg(paths: &AppPaths) -> Result<PathBuf, String> {
    paths.find_binary("ffmpeg").ok_or_else(|| {
        "FFmpeg binary not found. Please install or update FFmpeg in Settings.".to_string()
    })
}

pub fn resolve_ffprobe(paths: &AppPaths) -> Result<PathBuf, String> {
    paths.find_binary("ffprobe").ok_or_else(|| {
        "ffprobe binary not found. Please install or update FFmpeg in Settings.".to_string()
    })
}

#[allow(dead_code)]
pub async fn probe_ffmpeg_version(ffmpeg_path: &Path) -> Option<String> {
    let out = ffmpeg_command(ffmpeg_path)
        .arg("-version")
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .output()
        .await
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&out.stdout);
    let first = text.lines().next()?.trim();
    // "ffmpeg version 8.0-full_build-www.gyan.dev Copyright ..."
    let ver = first
        .strip_prefix("ffmpeg version ")
        .unwrap_or(first)
        .split_whitespace()
        .next()
        .unwrap_or(first);
    Some(ver.to_string())
}

#[derive(Debug, Clone)]
pub struct MediaProbe {
    pub width: u32,
    pub height: u32,
    pub duration_sec: Option<f64>,
    pub fps: Option<f64>,
    pub frame_count: Option<u64>,
    pub codec: Option<String>,
    pub pix_fmt: Option<String>,
    pub avg_gop_frames: Option<f64>,
    pub has_alpha: bool,
    pub needs_proxy: bool,
}

#[derive(Debug, Deserialize)]
struct FfprobeOutput {
    #[serde(default)]
    streams: Vec<FfprobeStream>,
    format: Option<FfprobeFormat>,
}

#[derive(Debug, Deserialize)]
struct FfprobeStream {
    codec_type: Option<String>,
    codec_name: Option<String>,
    width: Option<u32>,
    height: Option<u32>,
    pix_fmt: Option<String>,
    r_frame_rate: Option<String>,
    avg_frame_rate: Option<String>,
    duration: Option<String>,
    nb_frames: Option<String>,
    tags: Option<std::collections::HashMap<String, String>>,
}

#[derive(Debug, Deserialize)]
struct FfprobeFormat {
    duration: Option<String>,
}

pub fn parse_rational_fps(s: &str) -> Option<f64> {
    let trimmed = s.trim();
    if trimmed.is_empty() || trimmed == "0/0" || trimmed == "N/A" {
        return None;
    }
    if let Some((num_s, den_s)) = trimmed.split_once('/') {
        let num: f64 = num_s.parse().ok()?;
        let den: f64 = den_s.parse().ok()?;
        if den <= 0.0 || num <= 0.0 {
            return None;
        }
        let val = num / den;
        if val.is_finite() && val > 0.1 && val <= 1000.0 {
            Some(val)
        } else {
            None
        }
    } else {
        let val: f64 = trimmed.parse().ok()?;
        if val.is_finite() && val > 0.1 && val <= 1000.0 {
            Some(val)
        } else {
            None
        }
    }
}

pub fn pix_fmt_has_alpha(pix_fmt: &str) -> bool {
    let pf = pix_fmt.to_ascii_lowercase();
    pf.starts_with("yuva")
        || pf.starts_with("rgba")
        || pf.starts_with("bgra")
        || pf.starts_with("argb")
        || pf.starts_with("abgr")
        || pf.starts_with("ya")
        || pf.starts_with("gbrap")
        || pf == "pal8"
}

pub fn should_build_scrub_proxy(
    codec: Option<&str>,
    pix_fmt: Option<&str>,
    width: u32,
    height: u32,
    avg_gop_frames: Option<f64>,
) -> bool {
    let is_h264 = codec
        .map(|c| c.eq_ignore_ascii_case("h264"))
        .unwrap_or(false);
    let is_8bit_420 = pix_fmt
        .map(|p| matches!(p.to_ascii_lowercase().as_str(), "yuv420p" | "yuvj420p"))
        .unwrap_or(false);
    let max_dim = width.max(height);
    if !is_h264 || !is_8bit_420 || max_dim > 1920 {
        return true;
    }
    match avg_gop_frames {
        Some(gop) => gop > 15.0,
        None => true,
    }
}

async fn estimate_h264_gop(ffprobe: &Path, path: &Path, fps: f64) -> Option<f64> {
    // Fast bounded check over the first 15 seconds of stream packets
    let out = ffmpeg_command(ffprobe)
        .args([
            "-v",
            "error",
            "-read_intervals",
            "%+15",
            "-skip_frame",
            "nokey",
            "-select_streams",
            "v:0",
            "-show_entries",
            "frame=pts_time",
            "-of",
            "csv=p=0",
        ])
        .arg(path)
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .output()
        .await
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&out.stdout);
    let pts: Vec<f64> = text
        .lines()
        .filter_map(|l| l.trim().parse::<f64>().ok())
        .collect();
    if pts.len() >= 2 {
        let mut max_gap_sec = 0.0f64;
        for w in pts.windows(2) {
            let gap = (w[1] - w[0]).abs();
            if gap > max_gap_sec {
                max_gap_sec = gap;
            }
        }
        Some(max_gap_sec * fps.max(1.0))
    } else if pts.len() == 1 {
        Some(15.0 * fps.max(1.0))
    } else {
        None
    }
}

pub async fn probe_media(paths: &AppPaths, path: &Path, kind: MediaKind) -> Result<MediaProbe, String> {
    let ffprobe = resolve_ffprobe(paths)?;
    let out = ffmpeg_command(&ffprobe)
        .args([
            "-v",
            "error",
            "-print_format",
            "json",
            "-show_format",
            "-show_streams",
        ])
        .arg(path)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .output()
        .await
        .map_err(|e| format!("Failed to spawn ffprobe: {e}"))?;

    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr);
        return Err(format!("ffprobe failed for {}: {}", path.display(), err.trim()));
    }

    let parsed: FfprobeOutput = serde_json::from_slice(&out.stdout)
        .map_err(|e| format!("Failed to parse ffprobe JSON: {e}"))?;

    let vstream = parsed
        .streams
        .iter()
        .find(|s| s.codec_type.as_deref() == Some("video"))
        .ok_or_else(|| format!("No video/image stream found in {}", path.display()))?;

    let width = vstream.width.unwrap_or(512);
    let height = vstream.height.unwrap_or(512);
    let codec = vstream.codec_name.clone();
    let pix_fmt = vstream.pix_fmt.clone();

    let alpha_mode_tag = vstream
        .tags
        .as_ref()
        .and_then(|t| t.get("alpha_mode").or_else(|| t.get("ALPHA_MODE")))
        .map(|v| v.trim() == "1")
        .unwrap_or(false);
    let has_alpha = alpha_mode_tag
        || pix_fmt
            .as_deref()
            .map(pix_fmt_has_alpha)
            .unwrap_or(false);

    if kind == MediaKind::Image {
        return Ok(MediaProbe {
            width,
            height,
            duration_sec: None,
            fps: None,
            frame_count: None,
            codec,
            pix_fmt,
            avg_gop_frames: None,
            has_alpha,
            needs_proxy: false,
        });
    }

    let duration_sec = vstream
        .duration
        .as_deref()
        .and_then(|s| s.parse::<f64>().ok())
        .filter(|d| d.is_finite() && *d > 0.0)
        .or_else(|| {
            parsed
                .format
                .as_ref()
                .and_then(|f| f.duration.as_deref())
                .and_then(|s| s.parse::<f64>().ok())
                .filter(|d| d.is_finite() && *d > 0.0)
        });

    let fps = vstream
        .avg_frame_rate
        .as_deref()
        .and_then(parse_rational_fps)
        .or_else(|| vstream.r_frame_rate.as_deref().and_then(parse_rational_fps))
        .unwrap_or(30.0);

    let frame_count = vstream
        .nb_frames
        .as_deref()
        .and_then(|s| s.parse::<u64>().ok())
        .or_else(|| duration_sec.map(|d| (d * fps).round().max(1.0) as u64));

    let maybe_fast_h264 = codec
        .as_deref()
        .map(|c| c.eq_ignore_ascii_case("h264"))
        .unwrap_or(false)
        && pix_fmt
            .as_deref()
            .map(|p| matches!(p.to_ascii_lowercase().as_str(), "yuv420p" | "yuvj420p"))
            .unwrap_or(false)
        && width.max(height) <= 1920;

    let avg_gop_frames = if maybe_fast_h264 {
        estimate_h264_gop(&ffprobe, path, fps).await
    } else {
        None
    };

    let needs_proxy = should_build_scrub_proxy(
        codec.as_deref(),
        pix_fmt.as_deref(),
        width,
        height,
        avg_gop_frames,
    );

    Ok(MediaProbe {
        width,
        height,
        duration_sec,
        fps: Some(fps),
        frame_count,
        codec,
        pix_fmt,
        avg_gop_frames,
        has_alpha,
        needs_proxy,
    })
}

pub async fn extract_single_thumbnail(
    ffmpeg: &Path,
    src: &Path,
    dst: &Path,
    time_sec: f64,
    max_dim: u32,
) -> Result<(), String> {
    if let Some(parent) = dst.parent() {
        let _ = tokio::fs::create_dir_all(parent).await;
    }
    let scale = format!(
        "scale='if(gte(iw,ih),min({max_dim},iw),-2)':'if(gte(iw,ih),-2,min({max_dim},ih))':flags=fast_bilinear"
    );
    let mut cmd = ffmpeg_command(ffmpeg);
    cmd.arg("-y");
    if time_sec > 0.001 {
        cmd.args(["-ss", &format!("{time_sec:.3}")]);
    }
    let out = cmd
        .arg("-i")
        .arg(src)
        .args(["-frames:v", "1", "-vf", &scale, "-q:v", "4"])
        .arg(dst)
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .output()
        .await
        .map_err(|e| format!("Failed to spawn ffmpeg thumbnail: {e}"))?;

    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr);
        return Err(format!("Thumbnail extraction failed: {}", err.trim()));
    }
    Ok(())
}

#[derive(Debug, Default, Clone)]
pub struct FfmpegProgressUpdate {
    pub out_time_sec: Option<f64>,
    pub frame: Option<u64>,
    pub finished: bool,
}

pub fn parse_progress_line(line: &str, acc: &mut FfmpegProgressUpdate) -> bool {
    let line = line.trim();
    let Some((k, v)) = line.split_once('=') else {
        return false;
    };
    match k.trim() {
        "out_time_us" => {
            if let Ok(us) = v.trim().parse::<i64>() {
                if us >= 0 {
                    acc.out_time_sec = Some(us as f64 / 1_000_000.0);
                }
            }
            false
        }
        "out_time_ms" => {
            // Note: FFmpeg's out_time_ms is actually microseconds in many builds; prefer out_time_us if already set
            if acc.out_time_sec.is_none() {
                if let Ok(us) = v.trim().parse::<i64>() {
                    if us >= 0 {
                        acc.out_time_sec = Some(us as f64 / 1_000_000.0);
                    }
                }
            }
            false
        }
        "frame" => {
            if let Ok(f) = v.trim().parse::<u64>() {
                acc.frame = Some(f);
            }
            false
        }
        "progress" => {
            acc.finished = v.trim() == "end";
            true
        }
        _ => false,
    }
}

pub fn file_size_and_mtime_ms(path: &Path) -> Result<(u64, u64), String> {
    let meta = std::fs::metadata(path)
        .map_err(|e| format!("Cannot read metadata for {}: {e}", path.display()))?;
    let size = meta.len();
    let mtime_ms = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    Ok((size, mtime_ms))
}

pub async fn import_media_paths(
    state: &AppState,
    raw_paths: Vec<String>,
) -> Result<Vec<MediaAsset>, String> {
    let mut imported = Vec::new();
    let ffmpeg_opt = state.paths.find_binary("ffmpeg");

    for raw in raw_paths {
        let p = PathBuf::from(&raw);
        if !p.is_file() {
            continue;
        }
        let kind = if is_video_extension(&p) {
            MediaKind::Video
        } else if is_image_extension(&p) {
            MediaKind::Image
        } else {
            continue;
        };

        let (size_bytes, mtime_ms) = file_size_and_mtime_ms(&p)?;
        let file_name = p
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("media")
            .to_string();

        // Check if exact same path+size+mtime is already registered in assets
        let existing = state.assets.read().ok().and_then(|map| {
            map.values()
                .find(|a| a.path == raw && a.size_bytes == size_bytes && a.mtime_ms == mtime_ms)
                .cloned()
        });
        if let Some(asset) = existing {
            imported.push(asset);
            continue;
        }

        let probe = probe_media(&state.paths, &p, kind).await?;
        let id = format!("ast_{}", &Uuid::new_v4().simple().to_string()[..10]);
        let mime = mime_for_path(&p);
        let src_url = state.media_server.register_file(&id, p.clone(), mime);

        let cache_key = media_cache_key(&p, size_bytes, mtime_ms);

        let thumb_url = match kind {
            MediaKind::Image => Some(src_url.clone()),
            MediaKind::Video => {
                let thumb_path = state.paths.thumbs_dir().join(format!("{cache_key}_poster.jpg"));
                let have_thumb = if thumb_path.is_file() {
                    true
                } else if let Some(ref ffmpeg) = ffmpeg_opt {
                    let seek_t = probe
                        .duration_sec
                        .map(|d| (d * 0.1).min(1.0))
                        .unwrap_or(0.0);
                    extract_single_thumbnail(ffmpeg, &p, &thumb_path, seek_t, 240)
                        .await
                        .is_ok()
                } else {
                    false
                };
                if have_thumb {
                    let tid = format!("{id}_thumb");
                    Some(
                        state
                            .media_server
                            .register_file(&tid, thumb_path, "image/jpeg"),
                    )
                } else {
                    None
                }
            }
        };

        // Check if cached scrub proxy already exists on disk
        let proxy_url = if kind == MediaKind::Video {
            if !probe.needs_proxy {
                Some(src_url.clone())
            } else {
                let proxy_path = state.paths.proxies_dir().join(format!("{cache_key}.mp4"));
                if proxy_path.is_file() {
                    let pid = format!("{id}_proxy");
                    Some(
                        state
                            .media_server
                            .register_file(&pid, proxy_path, "video/mp4"),
                    )
                } else {
                    None
                }
            }
        } else {
            None
        };

        let asset = MediaAsset {
            id: id.clone(),
            path: raw,
            file_name,
            kind,
            width: probe.width,
            height: probe.height,
            duration_sec: probe.duration_sec,
            fps: probe.fps,
            frame_count: probe.frame_count,
            codec: probe.codec,
            pix_fmt: probe.pix_fmt,
            avg_gop_frames: probe.avg_gop_frames,
            needs_proxy: probe.needs_proxy,
            has_alpha: probe.has_alpha,
            size_bytes,
            mtime_ms,
            src_url,
            thumb_url,
            proxy_url,
        };

        if let Ok(mut map) = state.assets.write() {
            map.insert(id, asset.clone());
        }
        imported.push(asset);
    }

    Ok(imported)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_parse_rational_fps() {
        let ntsc = parse_rational_fps("30000/1001").unwrap();
        assert!((ntsc - 29.97002997).abs() < 1e-4);
        assert_eq!(parse_rational_fps("30/1"), Some(30.0));
        assert_eq!(parse_rational_fps("0/0"), None);
        assert_eq!(parse_rational_fps("N/A"), None);
    }

    #[test]
    fn test_should_build_scrub_proxy() {
        // 4634.mp4: 10-bit AV1 -> MUST build proxy
        assert!(should_build_scrub_proxy(
            Some("av1"),
            Some("yuv420p10le"),
            608,
            1080,
            None
        ));
        // Short-GOP 8-bit H.264 720p -> skip proxy
        assert!(!should_build_scrub_proxy(
            Some("h264"),
            Some("yuv420p"),
            1280,
            720,
            Some(10.0)
        ));
        // Long-GOP 8-bit H.264 -> build proxy
        assert!(should_build_scrub_proxy(
            Some("h264"),
            Some("yuv420p"),
            1280,
            720,
            Some(120.0)
        ));
        // 4K H.264 -> build proxy
        assert!(should_build_scrub_proxy(
            Some("h264"),
            Some("yuv420p"),
            3840,
            2160,
            Some(5.0)
        ));
    }

    #[test]
    fn test_parse_progress_line() {
        let mut acc = FfmpegProgressUpdate::default();
        assert!(!parse_progress_line("frame=42", &mut acc));
        assert!(!parse_progress_line("out_time_us=1500000", &mut acc));
        assert!(parse_progress_line("progress=continue", &mut acc));
        assert_eq!(acc.frame, Some(42));
        assert!((acc.out_time_sec.unwrap() - 1.5).abs() < 1e-6);
        assert!(!acc.finished);
        assert!(parse_progress_line("progress=end", &mut acc));
        assert!(acc.finished);
    }
}
