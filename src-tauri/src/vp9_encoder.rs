use std::fs::File;
use std::io::BufWriter;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use base64::Engine as _;
use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncBufReadExt, BufReader};
use uuid::Uuid;

use crate::ffmpeg::{
    ffmpeg_command, parse_progress_line, probe_media, resolve_ffmpeg, FfmpegProgressUpdate,
};
use crate::models::{
    AppSettings, AppState, ExportFinishedEvent, ExportJobAck, ExportProgressEvent,
    ExportStickerRequest, ExportVideoSpec, MediaKind, OutputDestination, AIM_BYTES,
    SAFE_CAP_BYTES, SWEET_SPOT_MIN_BYTES, TELEGRAM_MAX_BYTES,
};
use crate::win_native::desktop_dir;

pub const FPS_LADDER: [u32; 6] = [30, 24, 20, 15, 12, 10];
const MAX_PASS2_RETRIES: u32 = 4;

#[derive(Debug, Clone, PartialEq)]
pub enum SolverDecision {
    Accept,
    Saturated,
    Retry { next_kbps: u32 },
    EscalateFps,
}

#[derive(Debug, Default, Clone)]
pub struct BitrateBounds {
    pub best_valid_kbps: Option<u32>,
    pub best_valid_bytes: Option<u64>,
    pub min_overshoot_kbps: Option<u32>,
    pub prev_kbps: Option<u32>,
    pub prev_bytes: Option<u64>,
}

/// Pure bi-directional 255.4 KiB auto-fit solver (scales BOTH down when >cap and UP when <sweet_min, with saturation guard).
pub fn solve_next_bitrate(
    cur_kbps: u32,
    size_bytes: u64,
    cap_bytes: u64,
    sweet_min_bytes: u64,
    fps: u32,
    bounds: &mut BitrateBounds,
) -> SolverDecision {
    let aim_bytes = ((cap_bytes as f64 + sweet_min_bytes as f64) * 0.52)
        .min(cap_bytes.saturating_sub(2_000) as f64)
        .max(sweet_min_bytes as f64);

    if size_bytes >= sweet_min_bytes && size_bytes <= cap_bytes {
        bounds.best_valid_kbps = Some(cur_kbps);
        bounds.best_valid_bytes = Some(size_bytes);
        return SolverDecision::Accept;
    }

    // Saturation guard: if we raised bitrate >= 15% and file size grew < 2%, clip is already visually lossless
    if let (Some(prev_k), Some(prev_sz)) = (bounds.prev_kbps, bounds.prev_bytes) {
        if prev_sz > 0 && (cur_kbps as f64) >= (prev_k as f64) * 1.15 {
            let growth = (size_bytes as f64 - prev_sz as f64) / prev_sz as f64;
            if growth < 0.02 && size_bytes <= cap_bytes {
                return SolverDecision::Saturated;
            }
        }
    }

    if size_bytes <= cap_bytes {
        // Valid undershoot (< sweet_min) -> scale UP!
        if bounds
            .best_valid_bytes
            .map(|b| size_bytes > b)
            .unwrap_or(true)
        {
            bounds.best_valid_kbps = Some(cur_kbps);
            bounds.best_valid_bytes = Some(size_bytes);
        }
        bounds.prev_kbps = Some(cur_kbps);
        bounds.prev_bytes = Some(size_bytes);

        let next_f = if let Some(hi) = bounds.min_overshoot_kbps {
            if hi <= cur_kbps + 4 {
                return SolverDecision::Accept;
            }
            // Bisect between valid lower and overshoot upper
            ((cur_kbps as f64 + hi as f64) * 0.5).round()
        } else {
            let ratio = (aim_bytes / size_bytes.max(1) as f64).clamp(1.05, 1.65);
            (cur_kbps as f64 * ratio).round()
        };
        let next_kbps = (next_f as u32).clamp(32, 6000);
        if next_kbps <= cur_kbps + 2 {
            return SolverDecision::Accept;
        }
        SolverDecision::Retry { next_kbps }
    } else {
        // Overshoot (> cap_bytes) -> nudge DOWN!
        bounds.min_overshoot_kbps = Some(
            bounds
                .min_overshoot_kbps
                .map(|m| m.min(cur_kbps))
                .unwrap_or(cur_kbps),
        );
        bounds.prev_kbps = Some(cur_kbps);
        bounds.prev_bytes = Some(size_bytes);

        let min_quality_floor = ((fps as f64) * 4.5).max(32.0) as u32;
        let next_f = if let Some(lo) = bounds.best_valid_kbps {
            if cur_kbps <= lo + 4 {
                return SolverDecision::Accept;
            }
            ((lo as f64 + cur_kbps as f64) * 0.5).round()
        } else {
            let ratio = (aim_bytes / size_bytes.max(1) as f64) * 0.995;
            (cur_kbps as f64 * ratio).floor()
        };

        let next_kbps = (next_f as u32).max(24);
        if next_kbps < min_quality_floor && fps > 10 {
            return SolverDecision::EscalateFps;
        }
        if next_kbps >= cur_kbps {
            return SolverDecision::Retry {
                next_kbps: cur_kbps.saturating_sub(8).max(24),
            };
        }
        SolverDecision::Retry { next_kbps }
    }
}

pub fn initial_bitrate_kbps(duration_sec: f64, has_alpha: bool, target_max_bytes: u64) -> u32 {
    let aim = (target_max_bytes as f64).min(AIM_BYTES as f64);
    let overhead = if has_alpha { 0.88 } else { 0.94 };
    let kbps = ((aim * 8.0) / 1000.0 / duration_sec.max(0.25)) * overhead;
    (kbps.round() as u32).clamp(36, 4000)
}

pub fn choose_initial_fps(duration_sec: f64, has_alpha: bool, target_max_bytes: u64) -> u32 {
    let br = initial_bitrate_kbps(duration_sec, has_alpha, target_max_bytes);
    if duration_sec <= 4.0 || br >= 420 {
        30
    } else if duration_sec <= 7.0 || br >= 280 {
        24
    } else if duration_sec <= 11.0 || br >= 185 {
        20
    } else if duration_sec <= 16.0 || br >= 125 {
        15
    } else if duration_sec <= 24.0 || br >= 85 {
        12
    } else {
        10
    }
}

/// Generate a supersampled 4x4 anti-aliased 512x512 grayscale mask PNG for `alphamerge` (<5 ms).
pub fn generate_mask_png(kind: &str, radius_px: f32, out_path: &Path) -> Result<(), String> {
    const W: usize = 512;
    const H: usize = 512;
    let mut pixels = vec![0u8; W * H];

    let is_circle = kind.eq_ignore_ascii_case("circle");
    let r = if is_circle {
        256.0f32
    } else {
        radius_px.clamp(0.0, 256.0)
    };
    let half = 256.0f32;
    let bx = half - r;
    let by = half - r;

    for y in 0..H {
        for x in 0..W {
            let mut inside = 0u32;
            for sy in 0..4 {
                let py = (y as f32) + (sy as f32 + 0.5) * 0.25 - half;
                for sx in 0..4 {
                    let px = (x as f32) + (sx as f32 + 0.5) * 0.25 - half;
                    let hit = if is_circle {
                        px * px + py * py <= r * r
                    } else {
                        let qx = px.abs() - bx;
                        let qy = py.abs() - by;
                        let ox = qx.max(0.0);
                        let oy = qy.max(0.0);
                        let dist = (ox * ox + oy * oy).sqrt() + qx.max(qy).min(0.0) - r;
                        dist <= 0.0
                    };
                    if hit {
                        inside += 1;
                    }
                }
            }
            pixels[y * W + x] = ((inside * 255 + 8) / 16) as u8;
        }
    }

    if let Some(parent) = out_path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create mask dir: {e}"))?;
    }
    let file = File::create(out_path).map_err(|e| format!("Failed to create mask png: {e}"))?;
    let w = BufWriter::new(file);
    let mut encoder = png::Encoder::new(w, W as u32, H as u32);
    encoder.set_color(png::ColorType::Grayscale);
    encoder.set_depth(png::BitDepth::Eight);
    let mut writer = encoder
        .write_header()
        .map_err(|e| format!("PNG header error: {e}"))?;
    writer
        .write_image_data(&pixels)
        .map_err(|e| format!("PNG write error: {e}"))?;
    Ok(())
}

/// Decode EBML VINT data size starting at `bytes[pos]`. Returns `(value, bytes_consumed)`.
fn read_ebml_vint_size(bytes: &[u8], pos: usize) -> Option<(u64, usize)> {
    let first = *bytes.get(pos)?;
    if first == 0 {
        return None;
    }
    let leading_zeros = first.leading_zeros() as usize;
    let len = leading_zeros + 1;
    if pos + len > bytes.len() || len > 8 {
        return None;
    }
    let mask = if len == 8 { 0u8 } else { (1u8 << (8 - len)) - 1 };
    let mut val = (first & mask) as u64;
    for b in &bytes[pos + 1..pos + len] {
        val = (val << 8) | (*b as u64);
    }
    Some((val, len))
}

/// Patch Matroska Segment Info `Duration` (`0x44 0x89`, float64 `0x88` or float32 `0x84`) in-place,
/// respecting `TimecodeScale` (`0x2A 0xD7 0xB1`).
pub fn patch_webm_duration_bytes(bytes: &mut [u8], target_ms: f64) -> Result<f64, String> {
    let scan_limit = bytes.len().min(16_384);
    let info_pos = bytes[..scan_limit]
        .windows(4)
        .position(|w| w == [0x15, 0x49, 0xA9, 0x66])
        .ok_or_else(|| "Matroska Segment Info (0x1549A966) not found".to_string())?;

    let (info_size, vint_len) = read_ebml_vint_size(bytes, info_pos + 4)
        .ok_or_else(|| "Invalid Segment Info VINT size".to_string())?;
    let payload_start = info_pos + 4 + vint_len;
    let payload_end = (payload_start + info_size as usize).min(bytes.len());

    // First read TimecodeScale (0x2A 0xD7 0xB1), default 1_000_000 ns (1 ms)
    let mut timecode_scale_ns: u64 = 1_000_000;
    let mut i = payload_start;
    while i + 4 < payload_end {
        if bytes[i] == 0x2A && bytes[i + 1] == 0xD7 && bytes[i + 2] == 0xB1 {
            if let Some((sz, vlen)) = read_ebml_vint_size(bytes, i + 3) {
                let dstart = i + 3 + vlen;
                let dend = dstart + sz as usize;
                if sz >= 1 && sz <= 8 && dend <= payload_end {
                    let mut val = 0u64;
                    for &b in &bytes[dstart..dend] {
                        val = (val << 8) | (b as u64);
                    }
                    if val > 0 {
                        timecode_scale_ns = val;
                    }
                }
            }
            break;
        }
        i += 1;
    }

    let ticks = target_ms * 1_000_000.0 / (timecode_scale_ns as f64);

    // Locate Duration (0x44 0x89) inside Segment Info bounds
    let mut j = payload_start;
    while j + 3 < payload_end {
        if bytes[j] == 0x44 && bytes[j + 1] == 0x89 {
            let sz_tag = bytes[j + 2];
            if sz_tag == 0x88 && j + 11 <= payload_end {
                let encoded = (ticks as f64).to_be_bytes();
                bytes[j + 3..j + 11].copy_from_slice(&encoded);
                return Ok(target_ms);
            } else if sz_tag == 0x84 && j + 7 <= payload_end {
                let encoded = (ticks as f32).to_be_bytes();
                bytes[j + 3..j + 7].copy_from_slice(&encoded);
                return Ok(target_ms);
            }
        }
        j += 1;
    }

    Err("Matroska Duration element (0x44 0x89) not found inside Segment Info".to_string())
}

pub fn patch_webm_duration_ms(webm_path: &Path, target_ms: f64) -> Result<f64, String> {
    let mut bytes = std::fs::read(webm_path)
        .map_err(|e| format!("Failed to read WebM for duration patch: {e}"))?;
    let patched = patch_webm_duration_bytes(&mut bytes, target_ms)?;
    std::fs::write(webm_path, &bytes)
        .map_err(|e| format!("Failed to write patched WebM: {e}"))?;
    Ok(patched)
}

fn sanitize_hex_color(color: &str) -> String {
    let clean = color.trim().trim_start_matches('#');
    if clean.len() == 6 && clean.chars().all(|c| c.is_ascii_hexdigit()) {
        format!("0x{clean}")
    } else {
        "0x000000".to_string()
    }
}

fn sanitize_scale_algo(algo: &str) -> &'static str {
    match algo.to_ascii_lowercase().as_str() {
        "bicubic" => "bicubic",
        "bilinear" => "bilinear",
        _ => "lanczos",
    }
}

pub fn export_needs_alpha(
    req: &ExportStickerRequest,
    video_dims: Option<(u32, u32)>,
    video_has_alpha: bool,
) -> bool {
    if req.canvas_bg.mode.eq_ignore_ascii_case("solid") {
        return false;
    }
    let Some(ref v) = req.video else {
        return true; // Zero-video transparent canvas
    };
    if video_has_alpha
        || !v.mask_kind.eq_ignore_ascii_case("none")
        || v.opacity < 0.999
        || v.rotation_deg.abs() > 0.01
    {
        return true;
    }
    if let Some((w, h)) = video_dims {
        let base_scale = (512.0 / w.max(1) as f64).max(512.0 / h.max(1) as f64);
        let eff_w = w as f64 * base_scale * v.zoom.max(0.05);
        let eff_h = h as f64 * base_scale * v.zoom.max(0.05);
        // Video centered at (256 + pan_x, 256 + pan_y)
        let left = 256.0 + v.pan_x - eff_w * 0.5;
        let right = 256.0 + v.pan_x + eff_w * 0.5;
        let top = 256.0 + v.pan_y - eff_h * 0.5;
        let bottom = 256.0 + v.pan_y + eff_h * 0.5;
        if left > 0.5 || top > 0.5 || right < 511.5 || bottom < 511.5 {
            return true;
        }
    }
    false
}

/// Build deterministic FFmpeg `filter_complex` string for both video+overlay and zero-video stickers.
/// Input ordering:
/// - If video present: `[0:v]` is video; optional `[1:v]` is mask PNG; subsequent inputs are overlay PNGs.
/// - If zero-video: inputs `[0:v]..` are overlay PNGs.
pub fn build_filter_complex(
    req: &ExportStickerRequest,
    video_dims: Option<(u32, u32)>,
    has_mask: bool,
    overlay_count: usize,
    fps: u32,
    has_alpha: bool,
    denoise: bool,
) -> String {
    let dur = req.duration_sec.max(0.1);
    let out_pix = if has_alpha { "yuva420p" } else { "yuv420p" };
    let algo = sanitize_scale_algo(&req.encoding.scaling_algo);

    let bg_color = if req.canvas_bg.mode.eq_ignore_ascii_case("solid") {
        sanitize_hex_color(&req.canvas_bg.color)
    } else {
        "black@0.0".to_string()
    };

    let mut parts: Vec<String> = Vec::new();
    parts.push(format!(
        "color=c={bg_color}:s=512x512:r={fps}:d={dur:.4},format=yuva420p[bg]"
    ));

    let mut cur_label = "bg".to_string();
    let mut next_input_idx: usize = 0;

    if let Some(ref v) = req.video {
        let (orig_w, orig_h) = video_dims.unwrap_or((512, 512));
        let speed = v.speed.clamp(0.1, 10.0);
        let zoom = v.zoom.clamp(0.05, 10.0);
        let base_scale = (512.0 / orig_w.max(1) as f64).max(512.0 / orig_h.max(1) as f64);
        let mut sw = ((orig_w as f64 * base_scale * zoom).round() as i32).max(2);
        let mut sh = ((orig_h as f64 * base_scale * zoom).round() as i32).max(2);
        // Ensure even dimensions for clean YUV chroma scaling
        if sw % 2 != 0 {
            sw += 1;
        }
        if sh % 2 != 0 {
            sh += 1;
        }

        let mut vchain = format!(
            "[0:v]setpts=(PTS-STARTPTS)/{speed:.6},scale={sw}:{sh}:flags={algo}"
        );
        if v.flip_h {
            vchain.push_str(",hflip");
        }
        if v.flip_v {
            vchain.push_str(",vflip");
        }
        vchain.push_str(",format=yuva420p");

        if v.rotation_deg.abs() > 0.01 {
            let rad = v.rotation_deg.to_radians();
            vchain.push_str(&format!(
                ",rotate={rad:.6}:c=0x00000000:ow=rotw({rad:.6}):oh=roth({rad:.6})"
            ));
        }

        // Pad generously around video centered at (ow/2, oh/2), then crop exact 512x512 window shifted by (-pan_x, -pan_y)
        let pad_margin = 1024;
        let cx_expr = format!("clip((iw-512)/2-({:.2}),0,iw-512)", v.pan_x);
        let cy_expr = format!("clip((ih-512)/2-({:.2}),0,ih-512)", v.pan_y);
        vchain.push_str(&format!(
            ",pad=max(iw\\,512)+{p2}:max(ih\\,512)+{p2}:(ow-iw)/2:(oh-ih)/2:color=0x00000000,crop=512:512:'{cx_expr}':'{cy_expr}'",
            p2 = pad_margin * 2
        ));

        if v.opacity < 0.999 {
            let op = v.opacity.clamp(0.0, 1.0);
            vchain.push_str(&format!(",colorchannelmixer=aa={op:.4}"));
        }
        if denoise {
            vchain.push_str(",hqdn3d=1.5:1.5:4:4");
        }
        vchain.push_str(&format!(",fps={fps}[vid_raw]"));
        parts.push(vchain);

        next_input_idx = 1;
        let vid_ready = if has_mask {
            let mask_idx = next_input_idx;
            next_input_idx += 1;
            parts.push(format!(
                "[{mask_idx}:v]format=gray[vmask];[vid_raw][vmask]alphamerge[vid_masked]"
            ));
            "vid_masked"
        } else {
            "vid_raw"
        };

        parts.push(format!(
            "[{cur_label}][{vid_ready}]overlay=0:0:format=auto:shortest=1[stage_v]"
        ));
        cur_label = "stage_v".to_string();
    }

    for ov_i in 0..overlay_count {
        let inp_idx = next_input_idx + ov_i;
        let ov = &req.overlays[ov_i];
        let next_label = format!("stage_ov_{ov_i}");
        let full_span = ov.start_sec <= 0.01 && ov.end_sec >= dur - 0.01;
        if full_span {
            parts.push(format!(
                "[{cur_label}][{inp_idx}:v]overlay=0:0:format=auto[{next_label}]"
            ));
        } else {
            let s = ov.start_sec.max(0.0);
            let e = ov.end_sec.min(dur).max(s);
            parts.push(format!(
                "[{cur_label}][{inp_idx}:v]overlay=0:0:format=auto:enable='between(t,{s:.4},{e:.4})'[{next_label}]"
            ));
        }
        cur_label = next_label;
    }

    parts.push(format!("[{cur_label}]fps={fps},format={out_pix}[out]"));
    parts.join(";")
}

pub fn resolve_output_path(req: &ExportStickerRequest, settings: &AppSettings) -> PathBuf {
    if let Some(ref explicit) = req.output_path {
        if !explicit.trim().is_empty() {
            let mut p = PathBuf::from(explicit);
            if p.extension().is_none() {
                p.set_extension("webm");
            }
            return p;
        }
    }

    let stem = req
        .suggested_name
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .map(|s| sanitize_stem(s))
        .or_else(|| {
            req.video.as_ref().and_then(|v| {
                Path::new(&v.path)
                    .file_stem()
                    .and_then(|s| s.to_str())
                    .map(sanitize_stem)
            })
        })
        .unwrap_or_else(|| "sticker".to_string());

    let suffix = if settings.filename_suffix.trim().is_empty() {
        "_sticker"
    } else {
        settings.filename_suffix.trim()
    };
    let file_name = if stem.ends_with(suffix) {
        format!("{stem}.webm")
    } else {
        format!("{stem}{suffix}.webm")
    };

    let base_dir = match settings.export_destination {
        OutputDestination::Desktop | OutputDestination::Ask => desktop_dir(),
        OutputDestination::SameFolder => req
            .video
            .as_ref()
            .and_then(|v| Path::new(&v.path).parent().map(|p| p.to_path_buf()))
            .filter(|p| p.is_dir())
            .unwrap_or_else(desktop_dir),
        OutputDestination::Custom => settings
            .custom_output_dir
            .as_deref()
            .map(PathBuf::from)
            .filter(|p| p.is_dir())
            .unwrap_or_else(desktop_dir),
    };

    base_dir.join(file_name)
}

fn sanitize_stem(raw: &str) -> String {
    let s: String = raw
        .chars()
        .map(|c| {
            if matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') {
                '_'
            } else {
                c
            }
        })
        .collect();
    let trimmed = s.trim().trim_matches('.');
    if trimmed.is_empty() {
        "sticker".to_string()
    } else {
        trimmed.to_string()
    }
}

fn emit_export_progress(app: &AppHandle, evt: ExportProgressEvent) {
    let _ = app.emit("export-progress", evt);
}

fn emit_export_finished(app: &AppHandle, evt: ExportFinishedEvent) {
    let _ = app.emit("export-finished", evt);
}

fn null_sink() -> &'static str {
    if cfg!(windows) {
        "NUL"
    } else {
        "/dev/null"
    }
}

#[allow(clippy::too_many_arguments)]
async fn run_ffmpeg_encode_pass(
    app: &AppHandle,
    ffmpeg: &Path,
    job_id: &str,
    video: Option<&ExportVideoSpec>,
    mask_path: Option<&Path>,
    overlay_paths: &[PathBuf],
    filter_complex: &str,
    duration_sec: f64,
    fps: u32,
    bitrate_kbps: u32,
    crf: Option<u8>,
    cpu_used: u8,
    has_alpha: bool,
    pass_mode: Option<(u8, &Path)>,
    output_path: &Path,
    phase: &str,
    pass_number: u32,
    total_passes: u32,
    attempt: u32,
    message: &str,
    cancel: &Arc<AtomicBool>,
) -> Result<(), String> {
    if cancel.load(Ordering::SeqCst) {
        return Err("Export cancelled by user".to_string());
    }

    let mut cmd = ffmpeg_command(ffmpeg);
    cmd.arg("-y");

    if let Some(v) = video {
        let speed = v.speed.clamp(0.1, 10.0);
        let src_read_dur = duration_sec * speed + 0.15;
        if v.start_sec > 0.001 {
            cmd.args(["-ss", &format!("{:.4}", v.start_sec)]);
        }
        cmd.args(["-t", &format!("{src_read_dur:.4}"), "-i", &v.path]);
    }
    if let Some(mp) = mask_path {
        cmd.arg("-i").arg(mp);
    }
    for ov in overlay_paths {
        cmd.arg("-i").arg(ov);
    }

    cmd.args([
        "-filter_complex",
        filter_complex,
        "-map",
        "[out]",
        "-t",
        &format!("{duration_sec:.4}"),
        "-an",
        "-sn",
        "-dn",
        "-c:v",
        "libvpx-vp9",
        "-row-mt",
        "1",
        "-tile-columns",
        "1",
        "-threads",
        "0",
    ]);

    if let Some(c) = crf {
        cmd.args(["-crf", &c.to_string()]);
    }
    cmd.args(["-b:v", &format!("{bitrate_kbps}k")]);

    let is_pass1 = matches!(pass_mode, Some((1, _)));
    if !is_pass1 {
        let maxrate = ((bitrate_kbps as f64) * 1.45).round() as u32;
        let bufsize = bitrate_kbps * 2;
        cmd.args([
            "-maxrate",
            &format!("{maxrate}k"),
            "-bufsize",
            &format!("{bufsize}k"),
        ]);
    }

    let eff_cpu = if is_pass1 { 4 } else { cpu_used.min(5) };
    cmd.args(["-cpu-used", &eff_cpu.to_string()]);

    if has_alpha {
        cmd.args(["-auto-alt-ref", "0", "-pix_fmt", "yuva420p"]);
    } else {
        cmd.args([
            "-auto-alt-ref",
            "1",
            "-lag-in-frames",
            "25",
            "-aq-mode",
            "2",
            "-pix_fmt",
            "yuv420p",
        ]);
    }

    if let Some((pass_idx, log_prefix)) = pass_mode {
        cmd.args(["-pass", &pass_idx.to_string(), "-passlogfile"])
            .arg(log_prefix);
    }

    cmd.args(["-progress", "pipe:1", "-nostats"]);

    if is_pass1 {
        cmd.args(["-f", "null", null_sink()]);
    } else {
        cmd.args(["-f", "webm"]).arg(output_path);
    }

    cmd.stdout(Stdio::piped()).stderr(Stdio::piped());

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to spawn FFmpeg VP9 encoder: {e}"))?;

    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let stderr_task = tokio::spawn(async move {
        let mut buf = String::new();
        if let Some(mut se) = stderr {
            use tokio::io::AsyncReadExt;
            let _ = se.read_to_string(&mut buf).await;
        }
        buf
    });

    let app_p = app.clone();
    let job_p = job_id.to_string();
    let phase_p = phase.to_string();
    let msg_p = message.to_string();
    let progress_task = tokio::spawn(async move {
        if let Some(so) = stdout {
            let mut lines = BufReader::new(so).lines();
            let mut acc = FfmpegProgressUpdate::default();
            let mut last_pct = -1.0f64;
            while let Ok(Some(line)) = lines.next_line().await {
                if parse_progress_line(&line, &mut acc) {
                    if let Some(t) = acc.out_time_sec {
                        let pct = ((t / duration_sec.max(0.1)) * 100.0).clamp(0.0, 99.0);
                        if (pct - last_pct).abs() >= 3.0 || acc.finished {
                            last_pct = pct;
                            emit_export_progress(
                                &app_p,
                                ExportProgressEvent {
                                    job_id: job_p.clone(),
                                    phase: phase_p.clone(),
                                    pass_number,
                                    total_passes,
                                    attempt,
                                    fps,
                                    bitrate_kbps,
                                    pct,
                                    est_bytes: None,
                                    message: msg_p.clone(),
                                },
                            );
                        }
                    }
                }
            }
        }
    });

    // Wait while polling cancellation every 100ms
    let status = loop {
        if cancel.load(Ordering::SeqCst) {
            let _ = child.kill().await;
            let _ = child.wait().await;
            return Err("Export cancelled by user".to_string());
        }
        match child.try_wait() {
            Ok(Some(st)) => break st,
            Ok(None) => tokio::time::sleep(Duration::from_millis(100)).await,
            Err(e) => return Err(format!("FFmpeg wait error: {e}")),
        }
    };

    let _ = progress_task.await;
    let err_log = stderr_task.await.unwrap_or_default();

    if !status.success() {
        let tail: String = err_log
            .lines()
            .rev()
            .take(6)
            .collect::<Vec<_>>()
            .into_iter()
            .rev()
            .collect::<Vec<_>>()
            .join(" | ");
        return Err(format!("FFmpeg VP9 encode failed: {tail}"));
    }

    Ok(())
}

pub async fn start_export_job(
    app: AppHandle,
    state: &AppState,
    req: ExportStickerRequest,
) -> Result<ExportJobAck, String> {
    let ffmpeg = resolve_ffmpeg(&state.paths)?;
    let job_id = format!("exp_{}", &Uuid::new_v4().simple().to_string()[..10]);
    let cancel = Arc::new(AtomicBool::new(false));

    if let Ok(mut map) = state.active_exports.lock() {
        map.insert(job_id.clone(), cancel.clone());
    }

    let paths = state.paths.clone();
    let settings = state
        .settings
        .read()
        .map(|s| s.clone())
        .unwrap_or_default();
    let media_server = state.media_server.clone();
    let job_id_bg = job_id.clone();

    tokio::spawn(async move {
        let started = Instant::now();
        let res = execute_export_pipeline(
            &app,
            &paths,
            &settings,
            &ffmpeg,
            &media_server,
            &job_id_bg,
            &req,
            &cancel,
        )
        .await;

        // Always deregister active export
        {
            use tauri::Manager;
            if let Some(st) = app.try_state::<AppState>() {
                if let Ok(mut map) = st.active_exports.lock() {
                    map.remove(&job_id_bg);
                }
            }
        }

        let elapsed_ms = started.elapsed().as_millis() as u64;
        match res {
            Ok(mut fin) => {
                fin.elapsed_ms = Some(elapsed_ms);
                emit_export_finished(&app, fin);
            }
            Err(err) => {
                let was_cancelled = cancel.load(Ordering::SeqCst);
                emit_export_finished(
                    &app,
                    ExportFinishedEvent {
                        job_id: job_id_bg,
                        ok: false,
                        output_path: None,
                        preview_url: None,
                        size_bytes: None,
                        within_limit: None,
                        duration_sec: Some(req.duration_sec),
                        patched_duration_ms: None,
                        actual_fps: None,
                        has_alpha: None,
                        passes_run: None,
                        elapsed_ms: Some(elapsed_ms),
                        cancelled: was_cancelled,
                        error: Some(err),
                    },
                );
            }
        }
    });

    Ok(ExportJobAck { job_id })
}

pub fn cancel_export_job(state: &AppState, job_id: &str) {
    if let Ok(map) = state.active_exports.lock() {
        if let Some(flag) = map.get(job_id) {
            flag.store(true, Ordering::SeqCst);
        }
    }
}

#[allow(clippy::too_many_arguments)]
async fn execute_export_pipeline(
    app: &AppHandle,
    paths: &crate::paths::AppPaths,
    settings: &AppSettings,
    ffmpeg: &Path,
    media_server: &crate::media_server::MediaServer,
    job_id: &str,
    req: &ExportStickerRequest,
    cancel: &Arc<AtomicBool>,
) -> Result<ExportFinishedEvent, String> {
    let duration_sec = req.duration_sec.clamp(0.25, 60.0);
    let cap_bytes = if req.encoding.target_max_bytes > 0 {
        req.encoding.target_max_bytes.min(TELEGRAM_MAX_BYTES)
    } else {
        SAFE_CAP_BYTES
    };
    let sweet_min = if req.encoding.sweet_spot_min_bytes > 0
        && req.encoding.sweet_spot_min_bytes < cap_bytes
    {
        req.encoding.sweet_spot_min_bytes
    } else {
        SWEET_SPOT_MIN_BYTES.min(cap_bytes.saturating_sub(4096))
    };

    emit_export_progress(
        app,
        ExportProgressEvent {
            job_id: job_id.to_string(),
            phase: "preparing".to_string(),
            pass_number: 0,
            total_passes: 2,
            attempt: 1,
            fps: 30,
            bitrate_kbps: 0,
            pct: 2.0,
            est_bytes: None,
            message: "Preparing overlays and filter graph...".to_string(),
        },
    );

    // Work directory for this job (cleaned up at end)
    let work_dir = paths.temp_dir().join(job_id);
    std::fs::create_dir_all(&work_dir)
        .map_err(|e| format!("Failed to create export temp dir: {e}"))?;

    let result = execute_export_inner(
        app,
        paths,
        settings,
        ffmpeg,
        media_server,
        job_id,
        req,
        &work_dir,
        duration_sec,
        cap_bytes,
        sweet_min,
        cancel,
    )
    .await;

    let _ = std::fs::remove_dir_all(&work_dir);
    result
}

#[allow(clippy::too_many_arguments)]
async fn execute_export_inner(
    app: &AppHandle,
    paths: &crate::paths::AppPaths,
    settings: &AppSettings,
    ffmpeg: &Path,
    media_server: &crate::media_server::MediaServer,
    job_id: &str,
    req: &ExportStickerRequest,
    work_dir: &Path,
    duration_sec: f64,
    cap_bytes: u64,
    sweet_min: u64,
    cancel: &Arc<AtomicBool>,
) -> Result<ExportFinishedEvent, String> {
    // 1. Decode overlay PNGs into work_dir
    let mut overlay_paths = Vec::with_capacity(req.overlays.len());
    for (idx, ov) in req.overlays.iter().enumerate() {
        let raw_b64 = ov
            .png_base64
            .split_once(',')
            .map(|(_, b)| b)
            .unwrap_or(&ov.png_base64);
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(raw_b64.trim())
            .map_err(|e| format!("Invalid overlay #{idx} base64 PNG: {e}"))?;
        let p = work_dir.join(format!("overlay_{idx}.png"));
        tokio::fs::write(&p, &bytes)
            .await
            .map_err(|e| format!("Failed to write overlay PNG: {e}"))?;
        overlay_paths.push(p);
    }

    // 2. Probe source video if present + optional supersampled mask PNG
    let (video_dims, video_has_alpha) = if let Some(ref v) = req.video {
        let probe = probe_media(paths, Path::new(&v.path), MediaKind::Video).await?;
        (Some((probe.width, probe.height)), probe.has_alpha)
    } else {
        (None, false)
    };

    let mask_path = if let Some(ref v) = req.video {
        if !v.mask_kind.eq_ignore_ascii_case("none") {
            let mp = work_dir.join("mask.png");
            generate_mask_png(&v.mask_kind, v.mask_radius_px as f32, &mp)?;
            Some(mp)
        } else {
            None
        }
    } else {
        None
    };

    let has_alpha = export_needs_alpha(req, video_dims, video_has_alpha);
    let final_output = resolve_output_path(req, settings);
    if let Some(parent) = final_output.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create output folder: {e}"))?;
    }

    let is_manual = req.encoding.mode.eq_ignore_ascii_case("manual");
    let mut passes_run: u32 = 0;
    let mut chosen_file = work_dir.join("best.webm");
    let mut chosen_fps: u32 = req.encoding.manual_fps.unwrap_or(30).clamp(5, 30);

    if is_manual {
        let fps = chosen_fps;
        let br = req.encoding.manual_bitrate_kbps.unwrap_or(680).clamp(32, 4000);
        let fc = build_filter_complex(
            req,
            video_dims,
            mask_path.is_some(),
            overlay_paths.len(),
            fps,
            has_alpha,
            false,
        );
        if req.encoding.two_pass {
            let log_prefix = work_dir.join("manual_pass");
            passes_run += 1;
            run_ffmpeg_encode_pass(
                app,
                ffmpeg,
                job_id,
                req.video.as_ref(),
                mask_path.as_deref(),
                &overlay_paths,
                &fc,
                duration_sec,
                fps,
                br,
                req.encoding.manual_crf,
                req.encoding.cpu_used,
                has_alpha,
                Some((1, &log_prefix)),
                &chosen_file,
                "pass1",
                1,
                2,
                1,
                &format!("Pass 1/2 ({fps} fps, {br} kbps)..."),
                cancel,
            )
            .await?;
            passes_run += 1;
            run_ffmpeg_encode_pass(
                app,
                ffmpeg,
                job_id,
                req.video.as_ref(),
                mask_path.as_deref(),
                &overlay_paths,
                &fc,
                duration_sec,
                fps,
                br,
                req.encoding.manual_crf,
                req.encoding.cpu_used,
                has_alpha,
                Some((2, &log_prefix)),
                &chosen_file,
                "pass2",
                2,
                2,
                1,
                &format!("Pass 2/2 ({fps} fps, {br} kbps)..."),
                cancel,
            )
            .await?;
        } else {
            passes_run += 1;
            run_ffmpeg_encode_pass(
                app,
                ffmpeg,
                job_id,
                req.video.as_ref(),
                mask_path.as_deref(),
                &overlay_paths,
                &fc,
                duration_sec,
                fps,
                br,
                req.encoding.manual_crf,
                req.encoding.cpu_used,
                has_alpha,
                None,
                &chosen_file,
                "pass2",
                1,
                1,
                1,
                &format!("Encoding ({fps} fps, {br} kbps)..."),
                cancel,
            )
            .await?;
        }
    } else if req.video.is_none() && req.overlays.len() <= 1 {
        // Fast path for static zero-video transparent PNG sticker (typically ~13-25 KiB in <1s)
        let fps = 10;
        chosen_fps = fps;
        let fc = build_filter_complex(req, None, false, overlay_paths.len(), fps, has_alpha, false);
        passes_run += 1;
        run_ffmpeg_encode_pass(
            app,
            ffmpeg,
            job_id,
            None,
            None,
            &overlay_paths,
            &fc,
            duration_sec,
            fps,
            800,
            Some(18),
            req.encoding.cpu_used,
            has_alpha,
            None,
            &chosen_file,
            "pass2",
            1,
            1,
            1,
            "Encoding transparent canvas sticker...",
            cancel,
        )
        .await?;
    } else {
        // Bi-Directional Smart 255.4 KiB Auto-Fit + Auto-FPS Escalation Ladder
        let start_fps = choose_initial_fps(duration_sec, has_alpha, cap_bytes);
        let start_idx = FPS_LADDER
            .iter()
            .position(|&f| f <= start_fps)
            .unwrap_or(0);

        let mut best_valid_file: Option<(PathBuf, u64, u32)> = None;
        let mut last_file: Option<(PathBuf, u64, u32)> = None;
        let mut attempt_counter: u32 = 0;

        'ladder: for (rung_offset, &fps) in FPS_LADDER[start_idx..].iter().enumerate() {
            // At 10 fps final rung, also allow a light denoise pass if needed
            let denoise_variants: &[bool] = if fps == 10 { &[false, true] } else { &[false] };
            for &use_denoise in denoise_variants {
                let cpu_effort = if rung_offset >= 2 || use_denoise {
                    1
                } else {
                    req.encoding.cpu_used.min(2)
                };
                let fc = build_filter_complex(
                    req,
                    video_dims,
                    mask_path.is_some(),
                    overlay_paths.len(),
                    fps,
                    has_alpha,
                    use_denoise,
                );
                let log_prefix = work_dir.join(format!("p1_f{fps}_d{}", use_denoise as u8));
                let mut cur_kbps = initial_bitrate_kbps(duration_sec, has_alpha, cap_bytes);

                // Pass 1 (once per FPS rung!)
                passes_run += 1;
                attempt_counter += 1;
                run_ffmpeg_encode_pass(
                    app,
                    ffmpeg,
                    job_id,
                    req.video.as_ref(),
                    mask_path.as_deref(),
                    &overlay_paths,
                    &fc,
                    duration_sec,
                    fps,
                    cur_kbps,
                    None,
                    4,
                    has_alpha,
                    Some((1, &log_prefix)),
                    &work_dir.join("unused.webm"),
                    "pass1",
                    1,
                    2,
                    attempt_counter,
                    &format!("Analyzing scene ({fps} fps)..."),
                    cancel,
                )
                .await?;

                let mut bounds = BitrateBounds::default();

                for iter in 1..=MAX_PASS2_RETRIES {
                    let cand = work_dir.join(format!(
                        "cand_f{fps}_d{}_i{iter}.webm",
                        use_denoise as u8
                    ));
                    passes_run += 1;
                    let phase_name = if iter == 1 { "pass2" } else { "refining" };
                    let msg = if iter == 1 {
                        format!("Encoding ({fps} fps, {cur_kbps} kbps)...")
                    } else {
                        format!("Auto-fitting quality #{iter} ({fps} fps, {cur_kbps} kbps)...")
                    };
                    run_ffmpeg_encode_pass(
                        app,
                        ffmpeg,
                        job_id,
                        req.video.as_ref(),
                        mask_path.as_deref(),
                        &overlay_paths,
                        &fc,
                        duration_sec,
                        fps,
                        cur_kbps,
                        None,
                        cpu_effort,
                        has_alpha,
                        Some((2, &log_prefix)),
                        &cand,
                        phase_name,
                        2,
                        2,
                        attempt_counter,
                        &msg,
                        cancel,
                    )
                    .await?;

                    let sz = std::fs::metadata(&cand)
                        .map_err(|e| format!("Cannot stat encoded output: {e}"))?
                        .len();

                    emit_export_progress(
                        app,
                        ExportProgressEvent {
                            job_id: job_id.to_string(),
                            phase: "refining".to_string(),
                            pass_number: 2,
                            total_passes: 2,
                            attempt: attempt_counter,
                            fps,
                            bitrate_kbps: cur_kbps,
                            pct: 92.0,
                            est_bytes: Some(sz),
                            message: format!(
                                "Pass result: {:.1} KiB ({fps} fps, {cur_kbps} kbps)",
                                sz as f64 / 1024.0
                            ),
                        },
                    );

                    last_file = Some((cand.clone(), sz, fps));
                    if sz <= cap_bytes
                        && best_valid_file
                            .as_ref()
                            .map(|(_, b, _)| sz > *b)
                            .unwrap_or(true)
                    {
                        best_valid_file = Some((cand.clone(), sz, fps));
                    }

                    match solve_next_bitrate(cur_kbps, sz, cap_bytes, sweet_min, fps, &mut bounds) {
                        SolverDecision::Accept | SolverDecision::Saturated => {
                            break 'ladder;
                        }
                        SolverDecision::EscalateFps => {
                            break;
                        }
                        SolverDecision::Retry { next_kbps } => {
                            cur_kbps = next_kbps;
                            attempt_counter += 1;
                        }
                    }
                }

                // If we already have a valid <=cap result on this rung, stop escalating FPS
                if best_valid_file.is_some() {
                    break 'ladder;
                }
            }
        }

        if let Some((path, _, fps)) = best_valid_file.or(last_file) {
            chosen_file = path;
            chosen_fps = fps;
        }
    }

    // 3. Patch Matroska Segment Info Duration for Long Stickers (> 3.0s)
    let mut patched_duration_ms: Option<f64> = None;
    if req.encoding.long_sticker_mode && duration_sec > 3.0 {
        let target_ms = if req.encoding.patch_duration_ms > 0.0 {
            req.encoding.patch_duration_ms
        } else {
            420.69
        };
        emit_export_progress(
            app,
            ExportProgressEvent {
                job_id: job_id.to_string(),
                phase: "patching".to_string(),
                pass_number: 2,
                total_passes: 2,
                attempt: 1,
                fps: chosen_fps,
                bitrate_kbps: 0,
                pct: 97.0,
                est_bytes: None,
                message: format!("Patching WebM duration header ({target_ms:.2} ms)..."),
            },
        );
        let patched = patch_webm_duration_ms(&chosen_file, target_ms)?;
        patched_duration_ms = Some(patched);
    }

    // 4. Atomic move/copy to final destination
    let tmp_final = final_output.with_extension("webm.tmp");
    if tokio::fs::rename(&chosen_file, &tmp_final).await.is_err() {
        tokio::fs::copy(&chosen_file, &tmp_final)
            .await
            .map_err(|e| format!("Failed to write output file {}: {e}", final_output.display()))?;
    }
    if final_output.exists() {
        let _ = tokio::fs::remove_file(&final_output).await;
    }
    tokio::fs::rename(&tmp_final, &final_output)
        .await
        .map_err(|e| format!("Failed to finalize output file {}: {e}", final_output.display()))?;

    let final_size = std::fs::metadata(&final_output)
        .map_err(|e| format!("Cannot stat final sticker: {e}"))?
        .len();

    let preview_id = format!("preview_{job_id}");
    let preview_url = media_server.register_file(&preview_id, final_output.clone(), "video/webm");

    Ok(ExportFinishedEvent {
        job_id: job_id.to_string(),
        ok: true,
        output_path: Some(final_output.to_string_lossy().to_string()),
        preview_url: Some(preview_url),
        size_bytes: Some(final_size),
        within_limit: Some(final_size <= TELEGRAM_MAX_BYTES),
        duration_sec: Some(duration_sec),
        patched_duration_ms,
        actual_fps: Some(chosen_fps),
        has_alpha: Some(has_alpha),
        passes_run: Some(passes_run),
        elapsed_ms: None,
        cancelled: false,
        error: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{ExportCanvasBg, ExportEncodingConfig, ExportOverlaySpec};

    #[test]
    fn test_ebml_patch_float64_and_timecode_scale() {
        // Synthetic Segment Info (0x15 0x49 0xA9 0x66) with TimecodeScale = 1_000_000 (0x0F4240) and float64 Duration (0x44 0x89 0x88)
        let mut buf: Vec<u8> = vec![
            0x1A, 0x45, 0xDF, 0xA3, // EBML header prefix
            0x15, 0x49, 0xA9, 0x66, // Segment Info ID
            0x95, // VINT size = 21 bytes (0x80 | 21)
            0x2A, 0xD7, 0xB1, 0x83, 0x0F, 0x42, 0x40, // TimecodeScale = 1,000,000 ns
            0x44, 0x89, 0x88, // Duration float64
            0x40, 0xC3, 0x88, 0x00, 0x00, 0x00, 0x00, 0x00, // 10000.0 ms
            0xEC, 0x81, 0x00, // Void padding
        ];
        let patched = patch_webm_duration_bytes(&mut buf, 420.69).unwrap();
        assert!((patched - 420.69).abs() < 1e-6);
        let dur_bytes: [u8; 8] = buf[19..27].try_into().unwrap();
        let dur_val = f64::from_be_bytes(dur_bytes);
        assert!((dur_val - 420.69).abs() < 1e-9);
    }

    #[test]
    fn test_ebml_patch_float32_and_custom_scale() {
        // TimecodeScale = 500_000 ns (0.5 ms per tick) -> 420.69 ms = 841.38 ticks
        let mut buf: Vec<u8> = vec![
            0x15, 0x49, 0xA9, 0x66,
            0x8E, // 14 bytes
            0x2A, 0xD7, 0xB1, 0x83, 0x07, 0xA1, 0x20, // 500,000 ns
            0x44, 0x89, 0x84, // float32
            0x44, 0x7A, 0x00, 0x00, // 1000.0f32
        ];
        patch_webm_duration_bytes(&mut buf, 420.69).unwrap();
        let dur_bytes: [u8; 4] = buf[15..19].try_into().unwrap();
        let dur_val = f32::from_be_bytes(dur_bytes);
        assert!((dur_val - 841.38).abs() < 0.01);
    }

    #[test]
    fn test_bidirectional_solver_up_down_and_saturation() {
        let mut b = BitrateBounds::default();
        // 1. Undershoot (200 KiB = 204_800 B < 253_952 B) -> MUST scale UP
        let d1 = solve_next_bitrate(500, 204_800, SAFE_CAP_BYTES, SWEET_SPOT_MIN_BYTES, 30, &mut b);
        match d1 {
            SolverDecision::Retry { next_kbps } => assert!(next_kbps > 600),
            other => panic!("Expected upward Retry, got {other:?}"),
        }

        // 2. Overshoot (275_000 B > 261_500 B) -> MUST nudge DOWN via bisection
        let d2 = solve_next_bitrate(680, 275_000, SAFE_CAP_BYTES, SWEET_SPOT_MIN_BYTES, 30, &mut b);
        match d2 {
            SolverDecision::Retry { next_kbps } => assert!(next_kbps > 500 && next_kbps < 680),
            other => panic!("Expected bisected downward Retry, got {other:?}"),
        }

        // 3. Sweet spot hit (256_000 B) -> Accept
        let d3 = solve_next_bitrate(600, 256_000, SAFE_CAP_BYTES, SWEET_SPOT_MIN_BYTES, 30, &mut b);
        assert_eq!(d3, SolverDecision::Accept);

        // 4. Saturation guard: +50% bitrate yields <2% size growth -> Saturated
        let mut sat_bounds = BitrateBounds::default();
        let _ = solve_next_bitrate(1000, 25_000, SAFE_CAP_BYTES, SWEET_SPOT_MIN_BYTES, 30, &mut sat_bounds);
        let d4 = solve_next_bitrate(1500, 25_200, SAFE_CAP_BYTES, SWEET_SPOT_MIN_BYTES, 30, &mut sat_bounds);
        assert_eq!(d4, SolverDecision::Saturated);
    }

    #[test]
    fn test_generate_mask_png_circle_and_rounded() {
        let circle_path = std::env::temp_dir().join(format!("stickbox_mask_c_{}.png", Uuid::new_v4()));
        generate_mask_png("circle", 0.0, &circle_path).unwrap();
        let decoder = png::Decoder::new(File::open(&circle_path).unwrap());
        let mut reader = decoder.read_info().unwrap();
        let mut data = vec![0; reader.output_buffer_size()];
        let info = reader.next_frame(&mut data).unwrap();
        assert_eq!(info.width, 512);
        assert_eq!(info.height, 512);
        // Corner (0,0) transparent, center (256,256) opaque
        assert_eq!(data[0], 0);
        assert_eq!(data[256 * 512 + 256], 255);
        let _ = std::fs::remove_file(&circle_path);
    }

    #[test]
    fn test_build_filter_complex_zero_video_and_timed_overlay() {
        let req = ExportStickerRequest {
            output_path: None,
            suggested_name: Some("badge".to_string()),
            video: None,
            duration_sec: 3.0,
            canvas_bg: ExportCanvasBg {
                mode: "transparent".to_string(),
                color: "#000000".to_string(),
            },
            overlays: vec![ExportOverlaySpec {
                png_base64: String::new(),
                start_sec: 0.5,
                end_sec: 2.5,
            }],
            encoding: ExportEncodingConfig {
                mode: "auto_fit".to_string(),
                target_max_bytes: SAFE_CAP_BYTES,
                sweet_spot_min_bytes: SWEET_SPOT_MIN_BYTES,
                long_sticker_mode: true,
                patch_duration_ms: 420.69,
                manual_crf: None,
                manual_bitrate_kbps: None,
                manual_fps: None,
                cpu_used: 2,
                scaling_algo: "lanczos".to_string(),
                two_pass: true,
            },
        };
        let fc = build_filter_complex(&req, None, false, 1, 10, true, false);
        assert!(fc.contains("color=c=black@0.0:s=512x512"));
        assert!(fc.contains("enable='between(t,0.5000,2.5000)'"));
        assert!(fc.ends_with("format=yuva420p[out]"));
    }
}
