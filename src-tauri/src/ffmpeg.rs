use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use std::time::UNIX_EPOCH;

use serde::Deserialize;
use tokio::process::Command;
use uuid::Uuid;

use crate::models::{
    is_image_extension, is_video_extension, mime_for_path, AppState, MediaAsset, MediaKind,
};
use crate::paths::AppPaths;
use crate::proxy::media_cache_key;
use crate::win_native::{
    configure_tokio_hidden_command, configure_tokio_hidden_command_low_priority, JobGuard,
};

pub fn ffmpeg_command(bin: &Path) -> Command {
    let mut cmd = Command::new(bin);
    configure_tokio_hidden_command(&mut cmd);
    cmd.stdin(Stdio::null());
    cmd
}

pub fn ffmpeg_command_low_priority(bin: &Path) -> Command {
    let mut cmd = Command::new(bin);
    configure_tokio_hidden_command_low_priority(&mut cmd);
    cmd.stdin(Stdio::null());
    cmd
}

pub async fn run_guarded_output(
    cmd: &mut Command,
    job_guard: Option<&Arc<JobGuard>>,
) -> Result<std::process::Output, std::io::Error> {
    let child = cmd.spawn()?;
    let pid = child.id();
    if let (Some(g), Some(p)) = (job_guard, pid) {
        g.assign_pid(p);
    }
    let out = child.wait_with_output().await;
    if let (Some(g), Some(p)) = (job_guard, pid) {
        g.release_pid(p);
    }
    out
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
struct FfprobeDisposition {
    #[serde(default)]
    attached_pic: i32,
}

#[derive(Debug, Deserialize)]
struct FfprobeSideData {
    #[serde(default)]
    rotation: Option<f64>,
}

#[derive(Debug, Deserialize)]
struct FfprobeStream {
    codec_type: Option<String>,
    codec_name: Option<String>,
    width: Option<u32>,
    height: Option<u32>,
    sample_aspect_ratio: Option<String>,
    pix_fmt: Option<String>,
    r_frame_rate: Option<String>,
    avg_frame_rate: Option<String>,
    duration: Option<String>,
    nb_frames: Option<String>,
    disposition: Option<FfprobeDisposition>,
    #[serde(default)]
    side_data_list: Vec<FfprobeSideData>,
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

pub fn parse_sar_ratio(s: &str) -> Option<f64> {
    let trimmed = s.trim();
    if trimmed.is_empty() || trimmed == "0:1" || trimmed == "N/A" || trimmed == "1:1" {
        return None;
    }
    let (num_s, den_s) = trimmed.split_once(':')?;
    let num: f64 = num_s.parse().ok()?;
    let den: f64 = den_s.parse().ok()?;
    if num > 0.0 && den > 0.0 {
        let r = num / den;
        if (r - 1.0).abs() > 0.01 && r.is_finite() && r > 0.1 && r < 10.0 {
            return Some(r);
        }
    }
    None
}

/// Computes display (width, height) after applying non-square SAR and 90°/270° DisplayMatrix rotation.
pub fn compute_display_dimensions(
    coded_w: u32,
    coded_h: u32,
    sar: Option<&str>,
    rotation_deg: f64,
) -> (u32, u32) {
    let mut w = coded_w.max(1);
    let mut h = coded_h.max(1);
    if let Some(ratio) = sar.and_then(parse_sar_ratio) {
        w = ((w as f64) * ratio).round().max(2.0) as u32;
        if w % 2 != 0 {
            w += 1;
        }
    }
    let rot_norm = (rotation_deg.round().abs() as i32) % 180;
    if rot_norm == 90 {
        std::mem::swap(&mut w, &mut h);
    }
    (w, h)
}

fn stream_rotation_deg(s: &FfprobeStream) -> f64 {
    for sd in &s.side_data_list {
        if let Some(rot) = sd.rotation {
            if rot.is_finite() && rot.abs() > 0.01 {
                return rot;
            }
        }
    }
    if let Some(tags) = &s.tags {
        for (k, v) in tags {
            if k.eq_ignore_ascii_case("rotate") {
                if let Ok(rot) = v.trim().parse::<f64>() {
                    if rot.is_finite() {
                        return rot;
                    }
                }
            }
        }
    }
    0.0
}

fn select_primary_video_stream(streams: &[FfprobeStream]) -> Option<&FfprobeStream> {
    streams
        .iter()
        .find(|s| {
            s.codec_type.as_deref() == Some("video")
                && s.disposition.as_ref().map(|d| d.attached_pic).unwrap_or(0) != 1
        })
        .or_else(|| streams.iter().find(|s| s.codec_type.as_deref() == Some("video")))
}

/// Returns the explicit FFmpeg input decoder name (`-c:v <dec>`) needed BEFORE `-i` for alpha WebM streams.
/// FFmpeg's built-in VP8/VP9 decoders ignore WebM `alpha_mode=1` side-data; `libvpx`/`libvpx-vp9` preserve alpha!
pub fn alpha_input_decoder(codec: Option<&str>, has_alpha: bool) -> Option<&'static str> {
    if !has_alpha {
        return None;
    }
    match codec.map(|c| c.to_ascii_lowercase()).as_deref() {
        Some("vp9") => Some("libvpx-vp9"),
        Some("vp8") => Some("libvpx"),
        _ => None,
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

/// Parse Matroska/WebM stream tag `DURATION` formatted as `HH:MM:SS.nnnnnnnnn` (e.g. `00:00:10.052000000`).
pub fn parse_mkv_duration_tag(raw: &str) -> Option<f64> {
    let s = raw.trim();
    if s.is_empty() {
        return None;
    }
    let parts: Vec<&str> = s.split(':').collect();
    if parts.len() != 3 {
        return s.parse::<f64>().ok().filter(|v| v.is_finite() && *v > 0.0);
    }
    let h: f64 = parts[0].parse().ok()?;
    let m: f64 = parts[1].parse().ok()?;
    let sec: f64 = parts[2].parse().ok()?;
    let total = h * 3600.0 + m * 60.0 + sec;
    if total.is_finite() && total > 0.0 {
        Some(total)
    } else {
        None
    }
}

fn stream_duration_tag(s: &FfprobeStream) -> Option<f64> {
    let tags = s.tags.as_ref()?;
    for (k, v) in tags {
        if k.eq_ignore_ascii_case("duration") {
            if let Some(d) = parse_mkv_duration_tag(v) {
                return Some(d);
            }
        }
    }
    None
}

pub fn should_build_scrub_proxy(
    codec: Option<&str>,
    pix_fmt: Option<&str>,
    width: u32,
    height: u32,
    avg_gop_frames: Option<f64>,
    has_alpha: bool,
    has_duration_mismatch: bool,
) -> bool {
    // Duration-patched Long Sticker WebMs (e.g. 0.42069s header vs 10.05s packets) ALWAYS need a clean proxy!
    if has_duration_mismatch {
        return true;
    }

    let codec_lc = codec.map(|c| c.to_ascii_lowercase()).unwrap_or_default();
    let max_dim = width.max(height);

    // Alpha WebM (VP8/VP9 with alpha_mode=1 / yuva420p) plays natively in Chromium WebView2
    // with transparency intact — avoid opaque H.264 proxy that strips alpha in preview!
    if has_alpha && matches!(codec_lc.as_str(), "vp8" | "vp9") && max_dim <= 1080 {
        return false;
    }

    let is_h264 = codec_lc == "h264";
    let is_8bit_420 = pix_fmt
        .map(|p| matches!(p.to_ascii_lowercase().as_str(), "yuv420p" | "yuvj420p"))
        .unwrap_or(false);
    if !is_h264 || !is_8bit_420 || max_dim > 1920 {
        return true;
    }
    match avg_gop_frames {
        Some(gop) => gop > 15.0,
        None => true,
    }
}

async fn estimate_h264_gop(
    ffprobe: &Path,
    path: &Path,
    fps: f64,
    job_guard: Option<&Arc<JobGuard>>,
) -> Option<f64> {
    let mut cmd = ffmpeg_command_low_priority(ffprobe);
    cmd.args([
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
    .stderr(Stdio::null());

    let out = run_guarded_output(&mut cmd, job_guard).await.ok()?;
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

async fn count_packets_fallback(
    ffprobe: &Path,
    path: &Path,
    job_guard: Option<&Arc<JobGuard>>,
) -> Option<u64> {
    let mut cmd = ffmpeg_command_low_priority(ffprobe);
    cmd.args([
        "-v",
        "error",
        "-count_packets",
        "-select_streams",
        "v:0",
        "-show_entries",
        "stream=nb_read_packets",
        "-of",
        "csv=p=0",
    ])
    .arg(path)
    .stdout(Stdio::piped())
    .stderr(Stdio::null());

    let out = run_guarded_output(&mut cmd, job_guard).await.ok()?;
    if !out.status.success() {
        return None;
    }
    String::from_utf8_lossy(&out.stdout)
        .trim()
        .parse::<u64>()
        .ok()
        .filter(|&n| n > 0)
}

pub async fn probe_media(
    paths: &AppPaths,
    path: &Path,
    kind: MediaKind,
    job_guard: Option<&Arc<JobGuard>>,
) -> Result<MediaProbe, String> {
    let ffprobe = resolve_ffprobe(paths)?;
    let mut cmd = ffmpeg_command(&ffprobe);
    cmd.args([
        "-v",
        "error",
        "-print_format",
        "json",
        "-show_format",
        "-show_streams",
    ])
    .arg(path)
    .stdout(Stdio::piped())
    .stderr(Stdio::piped());

    let out = run_guarded_output(&mut cmd, job_guard)
        .await
        .map_err(|e| format!("Failed to spawn ffprobe: {e}"))?;

    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr);
        return Err(format!("ffprobe failed for {}: {}", path.display(), err.trim()));
    }

    let parsed: FfprobeOutput = serde_json::from_slice(&out.stdout)
        .map_err(|e| format!("Failed to parse ffprobe JSON: {e}"))?;

    let vstream = select_primary_video_stream(&parsed.streams)
        .ok_or_else(|| format!("No video/image stream found in {}", path.display()))?;

    let coded_w = vstream.width.unwrap_or(512);
    let coded_h = vstream.height.unwrap_or(512);
    let rotation_deg = stream_rotation_deg(vstream);
    let (width, height) = compute_display_dimensions(
        coded_w,
        coded_h,
        vstream.sample_aspect_ratio.as_deref(),
        rotation_deg,
    );

    let codec = vstream.codec_name.clone();
    let pix_fmt = vstream.pix_fmt.clone();

    let alpha_mode_tag = vstream
        .tags
        .as_ref()
        .map(|tags| {
            tags.iter()
                .any(|(k, v)| k.eq_ignore_ascii_case("alpha_mode") && v.trim() == "1")
        })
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

    let fps = vstream
        .avg_frame_rate
        .as_deref()
        .and_then(parse_rational_fps)
        .or_else(|| vstream.r_frame_rate.as_deref().and_then(parse_rational_fps))
        .unwrap_or(30.0);

    let mut frame_count = vstream
        .nb_frames
        .as_deref()
        .and_then(|s| s.parse::<u64>().ok())
        .filter(|&n| n > 0);

    let stream_dur = vstream
        .duration
        .as_deref()
        .and_then(|s| s.parse::<f64>().ok())
        .filter(|d| d.is_finite() && *d > 0.0);
    let format_dur = parsed
        .format
        .as_ref()
        .and_then(|f| f.duration.as_deref())
        .and_then(|s| s.parse::<f64>().ok())
        .filter(|d| d.is_finite() && *d > 0.0);
    let tag_dur = stream_duration_tag(vstream);

    let ext_lc = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    let is_mkv_webm = matches!(ext_lc.as_str(), "webm" | "mkv");

    let mut duration_sec = stream_dur.or(format_dur);
    let mut has_duration_mismatch = false;

    // Detect duration-patched Long Sticker WebMs (e.g. format.duration = 0.42069s while stream tag DURATION = 00:00:10.052)
    if is_mkv_webm {
        let header_dur = duration_sec.unwrap_or(0.0);
        let tag_differs = tag_dur
            .map(|td| (td - header_dur).abs() > 0.25 && td > header_dur + 0.25)
            .unwrap_or(false);
        if tag_differs || header_dur < 1.0 {
            if frame_count.is_none() {
                frame_count = count_packets_fallback(&ffprobe, path, job_guard).await;
            }
            let packet_dur = frame_count.map(|fc| (fc as f64) / fps.max(1.0));
            let true_dur = [duration_sec, tag_dur, packet_dur]
                .into_iter()
                .flatten()
                .fold(0.0f64, f64::max);
            if true_dur > 0.0 {
                if header_dur > 0.0 && (true_dur - header_dur).abs() > 0.25 {
                    has_duration_mismatch = true;
                }
                duration_sec = Some(true_dur);
            }
        }
    }

    // M3: Fallback duration for GIFs / headerless videos
    if duration_sec.is_none() {
        if frame_count.is_none() {
            frame_count = count_packets_fallback(&ffprobe, path, job_guard).await;
        }
        if let Some(fc) = frame_count {
            let computed = (fc as f64) / fps.max(1.0);
            if computed.is_finite() && computed > 0.0 {
                duration_sec = Some(computed);
            }
        }
    }
    if frame_count.is_none() {
        frame_count = duration_sec.map(|d| (d * fps).round().max(1.0) as u64);
    }

    let maybe_fast_h264 = !has_duration_mismatch
        && codec
            .as_deref()
            .map(|c| c.eq_ignore_ascii_case("h264"))
            .unwrap_or(false)
        && pix_fmt
            .as_deref()
            .map(|p| matches!(p.to_ascii_lowercase().as_str(), "yuv420p" | "yuvj420p"))
            .unwrap_or(false)
        && width.max(height) <= 1920;

    let avg_gop_frames = if maybe_fast_h264 {
        estimate_h264_gop(&ffprobe, path, fps, job_guard).await
    } else {
        None
    };

    let needs_proxy = should_build_scrub_proxy(
        codec.as_deref(),
        pix_fmt.as_deref(),
        width,
        height,
        avg_gop_frames,
        has_alpha,
        has_duration_mismatch,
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
    job_guard: Option<&Arc<JobGuard>>,
) -> Result<(), String> {
    if let Some(parent) = dst.parent() {
        let _ = tokio::fs::create_dir_all(parent).await;
    }
    // #6: Ensure even dimensions and square pixels for odd/anamorphic sources
    let scale = format!(
        "scale='trunc(iw*sar/2)*2:ih',setsar=1,scale='if(gte(iw,ih),trunc(min({max_dim},iw)/2)*2,-2)':'if(gte(iw,ih),-2,trunc(min({max_dim},ih)/2)*2)':flags=fast_bilinear"
    );
    let mut cmd = ffmpeg_command_low_priority(ffmpeg);
    cmd.arg("-y");
    if time_sec > 0.001 {
        cmd.args(["-ss", &format!("{time_sec:.3}")]);
    }
    cmd.arg("-i")
        .arg(src)
        .args(["-frames:v", "1", "-vf", &scale, "-q:v", "4"])
        .arg(dst)
        .stdout(Stdio::null())
        .stderr(Stdio::piped());

    let out = run_guarded_output(&mut cmd, job_guard)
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
    let mut errors: Vec<String> = Vec::new();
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

        let (size_bytes, mtime_ms) = match file_size_and_mtime_ms(&p) {
            Ok(v) => v,
            Err(e) => {
                errors.push(e);
                continue;
            }
        };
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

        // M4: Skip individual unreadable/corrupt files without aborting the entire batch
        let probe = match probe_media(&state.paths, &p, kind, Some(&state.job_guard)).await {
            Ok(pr) => pr,
            Err(e) => {
                errors.push(e);
                continue;
            }
        };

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
                    extract_single_thumbnail(
                        ffmpeg,
                        &p,
                        &thumb_path,
                        seek_t,
                        240,
                        Some(&state.job_guard),
                    )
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

        let proxy_url = if kind == MediaKind::Video {
            if !probe.needs_proxy {
                Some(src_url.clone())
            } else {
                let (proxy_path, proxy_mime) = if probe.has_alpha {
                    (
                        state.paths.proxies_dir().join(format!("{cache_key}.webm")),
                        "video/webm",
                    )
                } else {
                    (
                        state.paths.proxies_dir().join(format!("{cache_key}.mp4")),
                        "video/mp4",
                    )
                };
                if proxy_path.is_file() {
                    let pid = format!("{id}_proxy");
                    Some(
                        state
                            .media_server
                            .register_file(&pid, proxy_path, proxy_mime),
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

    if imported.is_empty() && !errors.is_empty() {
        return Err(errors.join(" | "));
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
    fn test_display_dimensions_rotation_and_sar() {
        // C3: Vertical phone video coded as 1920x1080 with -90° DisplayMatrix rotation -> 1080x1920
        assert_eq!(compute_display_dimensions(1920, 1080, Some("1:1"), -90.0), (1080, 1920));
        assert_eq!(compute_display_dimensions(1920, 1080, None, 270.0), (1080, 1920));
        assert_eq!(compute_display_dimensions(1920, 1080, None, 180.0), (1920, 1080));
        // Anamorphic SAR 4:3 on 720x480 -> 960x480
        assert_eq!(compute_display_dimensions(720, 480, Some("4:3"), 0.0), (960, 480));
    }

    #[test]
    fn test_select_primary_video_stream_skips_attached_pic() {
        let streams = vec![
            FfprobeStream {
                codec_type: Some("video".into()),
                codec_name: Some("mjpeg".into()),
                width: Some(300),
                height: Some(300),
                sample_aspect_ratio: None,
                pix_fmt: Some("yuvj420p".into()),
                r_frame_rate: None,
                avg_frame_rate: None,
                duration: None,
                nb_frames: None,
                disposition: Some(FfprobeDisposition { attached_pic: 1 }),
                side_data_list: vec![],
                tags: None,
            },
            FfprobeStream {
                codec_type: Some("video".into()),
                codec_name: Some("h264".into()),
                width: Some(1920),
                height: Some(1080),
                sample_aspect_ratio: None,
                pix_fmt: Some("yuv420p".into()),
                r_frame_rate: None,
                avg_frame_rate: None,
                duration: None,
                nb_frames: None,
                disposition: Some(FfprobeDisposition { attached_pic: 0 }),
                side_data_list: vec![FfprobeSideData { rotation: Some(-90.0) }],
                tags: None,
            },
        ];
        let picked = select_primary_video_stream(&streams).unwrap();
        assert_eq!(picked.codec_name.as_deref(), Some("h264"));
        assert_eq!(stream_rotation_deg(picked), -90.0);
    }

    #[test]
    fn test_parse_mkv_duration_tag_sticker_webm() {
        let d = parse_mkv_duration_tag("00:00:10.052000000").unwrap();
        assert!((d - 10.052).abs() < 1e-6);
        let d2 = parse_mkv_duration_tag("01:02:03.500").unwrap();
        assert!((d2 - 3723.5).abs() < 1e-6);
        assert_eq!(parse_mkv_duration_tag(""), None);
    }

    #[test]
    fn test_should_build_scrub_proxy() {
        // 4634.mp4: 10-bit AV1 -> MUST build proxy
        assert!(should_build_scrub_proxy(
            Some("av1"),
            Some("yuv420p10le"),
            608,
            1080,
            None,
            false,
            false
        ));
        // Short-GOP 8-bit H.264 720p -> skip proxy
        assert!(!should_build_scrub_proxy(
            Some("h264"),
            Some("yuv420p"),
            1280,
            720,
            Some(10.0),
            false,
            false
        ));
        // Long-GOP 8-bit H.264 -> build proxy
        assert!(should_build_scrub_proxy(
            Some("h264"),
            Some("yuv420p"),
            1280,
            720,
            Some(120.0),
            false,
            false
        ));
        // 4K H.264 -> build proxy
        assert!(should_build_scrub_proxy(
            Some("h264"),
            Some("yuv420p"),
            3840,
            2160,
            Some(5.0),
            false,
            false
        ));
        // M3: Alpha VP9 WebM sticker <=1080p (clean header) -> skip opaque H.264 proxy to preserve alpha in preview
        assert!(!should_build_scrub_proxy(
            Some("vp9"),
            Some("yuva420p"),
            512,
            512,
            None,
            true,
            false
        ));
        // Duration-patched Long Sticker WebM (0.42069s header vs 10.052s stream) -> MUST build clean proxy even if alpha VP9!
        assert!(should_build_scrub_proxy(
            Some("vp9"),
            Some("yuva420p"),
            512,
            512,
            None,
            true,
            true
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
