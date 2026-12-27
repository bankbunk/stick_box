use std::fs::File;
use std::io::BufWriter;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use base64::Engine as _;
use tauri::{AppHandle, Emitter, Manager};
use tokio::io::{AsyncBufReadExt, BufReader};
use uuid::Uuid;

use crate::ffmpeg::{
    alpha_input_decoder, ffmpeg_command, parse_progress_line, probe_media, resolve_ffmpeg,
    FfmpegProgressUpdate,
};
use crate::models::{
    AppSettings, AppState, ExportFinishedEvent, ExportJobAck, ExportProgressEvent,
    ExportStickerRequest, ExportVideoSpec, MediaKind, OutputDestination, AIM_BYTES,
    SAFE_CAP_BYTES, SWEET_SPOT_MIN_BYTES, TELEGRAM_MAX_BYTES,
};
use crate::win_native::{desktop_dir, JobGuard};

pub const FPS_LADDER: [u32; 6] = [30, 24, 20, 15, 12, 10];
const MAX_PASS2_RETRIES: u32 = 4;
const MIN_BITRATE_KBPS: u32 = 12;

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
    // H6: Interpolate midpoint strictly inside [sweet_min, cap] (~257.9 KiB for 248..255.4 KiB)
    let aim_bytes = sweet_min_bytes as f64
        + (cap_bytes.saturating_sub(sweet_min_bytes) as f64) * 0.52;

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
            ((cur_kbps as f64 + hi as f64) * 0.5).round()
        } else {
            let ratio = (aim_bytes / size_bytes.max(1) as f64).clamp(1.05, 1.65);
            (cur_kbps as f64 * ratio).round()
        };
        let next_kbps = (next_f as u32).clamp(MIN_BITRATE_KBPS, 6000);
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

        let min_quality_floor = ((fps as f64) * 4.0).max(MIN_BITRATE_KBPS as f64) as u32;
        let next_f = if let Some(lo) = bounds.best_valid_kbps {
            if cur_kbps <= lo + 4 {
                return SolverDecision::Accept;
            }
            ((lo as f64 + cur_kbps as f64) * 0.5).round()
        } else {
            let ratio = (aim_bytes / size_bytes.max(1) as f64) * 0.995;
            (cur_kbps as f64 * ratio).floor()
        };

        let mut next_kbps = (next_f as u32).max(MIN_BITRATE_KBPS);
        if next_kbps < min_quality_floor && fps > 10 {
            return SolverDecision::EscalateFps;
        }
        if next_kbps >= cur_kbps {
            next_kbps = cur_kbps.saturating_sub(4).max(MIN_BITRATE_KBPS);
        }
        // #12: At bitrate floor while still overshooting, return EscalateFps so 10 fps + denoise rung is attempted!
        if next_kbps == cur_kbps {
            return SolverDecision::EscalateFps;
        }
        SolverDecision::Retry { next_kbps }
    }
}

pub fn initial_bitrate_kbps(duration_sec: f64, has_alpha: bool, target_max_bytes: u64) -> u32 {
    let aim = (target_max_bytes as f64).min(AIM_BYTES as f64);
    let overhead = if has_alpha { 0.88 } else { 0.94 };
    let kbps = ((aim * 8.0) / 1000.0 / duration_sec.max(0.25)) * overhead;
    (kbps.round() as u32).clamp(MIN_BITRATE_KBPS, 4000)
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

/// Generate a supersampled 4x4 anti-aliased grayscale mask PNG at exact `(width, height)` for `alphamerge`.
/// - For full-frame stickers (`zoom >= 1.0`): called with `(512, 512, kind, radius_px)`.
/// - For zoomed-out PiP videos (`zoom < 1.0`): called with `(sw, sh, kind, radius_px * min(sw, sh) / 512.0)`
///   so the mask clips the PiP video rectangle in local space BEFORE rotate/pad/crop!
pub fn generate_mask_png(
    width: u32,
    height: u32,
    kind: &str,
    radius_px: f32,
    out_path: &Path,
) -> Result<(), String> {
    let w_usize = width.max(2) as usize;
    let h_usize = height.max(2) as usize;
    let mut pixels = vec![0u8; w_usize * h_usize];

    let is_circle = kind.eq_ignore_ascii_case("circle");
    let half_w = (w_usize as f32) * 0.5;
    let half_h = (h_usize as f32) * 0.5;
    let min_half = half_w.min(half_h);
    let r = if is_circle {
        min_half
    } else {
        radius_px.clamp(0.0, min_half)
    };
    let bx = half_w - r;
    let by = half_h - r;

    for y in 0..h_usize {
        for x in 0..w_usize {
            let mut inside = 0u32;
            for sy in 0..4 {
                let py = (y as f32) + (sy as f32 + 0.5) * 0.25 - half_h;
                for sx in 0..4 {
                    let px = (x as f32) + (sx as f32 + 0.5) * 0.25 - half_w;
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
            pixels[y * w_usize + x] = ((inside * 255 + 8) / 16) as u8;
        }
    }

    if let Some(parent) = out_path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create mask dir: {e}"))?;
    }
    let file = File::create(out_path).map_err(|e| format!("Failed to create mask png: {e}"))?;
    let writer_buf = BufWriter::new(file);
    let mut encoder = png::Encoder::new(writer_buf, w_usize as u32, h_usize as u32);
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

pub fn compute_scaled_video_dims(orig_w: u32, orig_h: u32, zoom: f64) -> (u32, u32) {
    let z = zoom.clamp(0.05, 10.0);
    let base_scale = (512.0 / orig_w.max(1) as f64).max(512.0 / orig_h.max(1) as f64);
    let mut sw = ((orig_w as f64 * base_scale * z).round() as u32).max(2);
    let mut sh = ((orig_h as f64 * base_scale * z).round() as u32).max(2);
    if sw % 2 != 0 {
        sw += 1;
    }
    if sh % 2 != 0 {
        sh += 1;
    }
    (sw, sh)
}

/// Read an EBML Element ID (1..4 bytes, preserving the leading marker bit per Matroska spec).
fn read_ebml_id(bytes: &[u8], pos: usize) -> Option<(u32, usize)> {
    let first = *bytes.get(pos)?;
    if first == 0 {
        return None;
    }
    let len = (first.leading_zeros() as usize) + 1;
    if len > 4 || pos + len > bytes.len() {
        return None;
    }
    let mut id = 0u32;
    for &b in &bytes[pos..pos + len] {
        id = (id << 8) | (b as u32);
    }
    Some((id, len))
}

/// Decode EBML VINT data size starting at `bytes[pos]`.
/// Returns `(Some(size), len)` for known sizes or `(None, len)` for EBML unknown/all-ones sizes.
fn read_ebml_vint_size(bytes: &[u8], pos: usize) -> Option<(Option<u64>, usize)> {
    let first = *bytes.get(pos)?;
    if first == 0 {
        return None;
    }
    let len = (first.leading_zeros() as usize) + 1;
    if pos + len > bytes.len() || len > 8 {
        return None;
    }
    let mask = if len == 8 { 0u8 } else { (1u8 << (8 - len)) - 1 };
    let mut val = (first & mask) as u64;
    for &b in &bytes[pos + 1..pos + len] {
        val = (val << 8) | (b as u64);
    }
    let unknown_sentinel = (1u64 << (7 * len)) - 1;
    if val == unknown_sentinel {
        Some((None, len))
    } else {
        Some((Some(val), len))
    }
}

/// C2: Spec-compliant EBML TLV traversal to patch Matroska Segment Info `Duration` (`0x4489`,
/// float64 or float32) while skipping `SeekHead`/`Void` and respecting `TimecodeScale` (`0x2AD7B1`).
pub fn patch_webm_duration_bytes(bytes: &mut [u8], target_ms: f64) -> Result<f64, String> {
    const ID_EBML: u32 = 0x1A45_DFA3;
    const ID_SEGMENT: u32 = 0x1853_8067;
    const ID_INFO: u32 = 0x1549_A966;
    const ID_CLUSTER: u32 = 0x1F43_B675;
    const ID_TIMECODE_SCALE: u32 = 0x2A_D7B1;
    const ID_DURATION: u32 = 0x4489;

    let mut pos: usize = 0;

    // 1. Parse top-level elements (EBML Header -> Segment)
    let mut seg_payload: Option<(usize, usize)> = None;
    while pos < bytes.len() {
        let Some((id, id_len)) = read_ebml_id(bytes, pos) else {
            break;
        };
        let Some((size_opt, sz_len)) = read_ebml_vint_size(bytes, pos + id_len) else {
            break;
        };
        let payload_start = pos + id_len + sz_len;
        let payload_end = match size_opt {
            Some(sz) => (payload_start.saturating_add(sz as usize)).min(bytes.len()),
            None => bytes.len(),
        };

        if id == ID_SEGMENT {
            seg_payload = Some((payload_start, payload_end));
            break;
        }
        if id == ID_EBML || size_opt.is_some() {
            if payload_end <= pos {
                break;
            }
            pos = payload_end;
        } else {
            break;
        }
    }

    let (seg_start, seg_end) =
        seg_payload.ok_or_else(|| "Matroska Segment (0x18538067) not found".to_string())?;

    // 2. Traverse Segment top-level children (skipping SeekHead, Void, Tracks, etc.) to find real Segment Info
    let mut info_payload: Option<(usize, usize)> = None;
    let mut cur = seg_start;
    while cur < seg_end {
        let Some((id, id_len)) = read_ebml_id(bytes, cur) else {
            break;
        };
        let Some((size_opt, sz_len)) = read_ebml_vint_size(bytes, cur + id_len) else {
            break;
        };
        let p_start = cur + id_len + sz_len;
        let p_end = match size_opt {
            Some(sz) => (p_start.saturating_add(sz as usize)).min(seg_end),
            None => seg_end,
        };

        if id == ID_INFO {
            info_payload = Some((p_start, p_end));
            break;
        }
        if id == ID_CLUSTER {
            break;
        }
        if p_end <= cur {
            break;
        }
        cur = p_end;
    }

    let (info_start, info_end) =
        info_payload.ok_or_else(|| "Matroska Segment Info (0x1549A966) not found".to_string())?;

    // 3. Traverse Segment Info children cleanly by TLV to read TimecodeScale & locate Duration
    let mut timecode_scale_ns: u64 = 1_000_000;
    let mut duration_loc: Option<(usize, usize)> = None;

    let mut icur = info_start;
    while icur < info_end {
        let Some((id, id_len)) = read_ebml_id(bytes, icur) else {
            break;
        };
        let Some((size_opt, sz_len)) = read_ebml_vint_size(bytes, icur + id_len) else {
            break;
        };
        let Some(sz) = size_opt else {
            break;
        };
        let d_start = icur + id_len + sz_len;
        let d_end = d_start.saturating_add(sz as usize);
        if d_end > info_end {
            break;
        }

        if id == ID_TIMECODE_SCALE && (1..=8).contains(&sz) {
            let mut val = 0u64;
            for &b in &bytes[d_start..d_end] {
                val = (val << 8) | (b as u64);
            }
            if val > 0 {
                timecode_scale_ns = val;
            }
        } else if id == ID_DURATION && (sz == 8 || sz == 4) {
            duration_loc = Some((d_start, sz as usize));
        }

        if d_end <= icur {
            break;
        }
        icur = d_end;
    }

    let (dur_offset, dur_len) = duration_loc
        .ok_or_else(|| "Matroska Duration element (0x4489) not found inside Segment Info".to_string())?;

    let ticks = target_ms * 1_000_000.0 / (timecode_scale_ns as f64);
    if dur_len == 8 {
        bytes[dur_offset..dur_offset + 8].copy_from_slice(&(ticks as f64).to_be_bytes());
    } else {
        bytes[dur_offset..dur_offset + 4].copy_from_slice(&(ticks as f32).to_be_bytes());
    }
    Ok(target_ms)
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

/// Resolve effective list of videos for export (supports both legacy `req.video` and Wave 5 `req.videos[]`).
pub fn effective_videos(req: &ExportStickerRequest) -> Vec<ExportVideoSpec> {
    if !req.videos.is_empty() {
        req.videos.clone()
    } else if let Some(ref v) = req.video {
        vec![v.clone()]
    } else {
        Vec::new()
    }
}

#[derive(Debug, Clone)]
pub struct PreparedVideoInput {
    pub spec: ExportVideoSpec,
    pub dims: (u32, u32),
    pub codec: Option<String>,
    pub has_alpha: bool,
    pub mask_path: Option<PathBuf>,
    pub local_space_mask: bool,
    pub tl_start: f64,
    pub tl_end: f64,
}

fn single_video_covers_canvas_opaquely(v: &ExportVideoSpec, dims: (u32, u32), has_alpha: bool) -> bool {
    if has_alpha
        || !v.mask_kind.eq_ignore_ascii_case("none")
        || v.opacity < 0.999
        || v.rotation_deg.abs() > 0.01
    {
        return false;
    }
    let (w, h) = dims;
    let base_scale = (512.0 / w.max(1) as f64).max(512.0 / h.max(1) as f64);
    let eff_w = w as f64 * base_scale * v.zoom.max(0.05);
    let eff_h = h as f64 * base_scale * v.zoom.max(0.05);
    let left = 256.0 + v.pan_x - eff_w * 0.5;
    let right = 256.0 + v.pan_x + eff_w * 0.5;
    let top = 256.0 + v.pan_y - eff_h * 0.5;
    let bottom = 256.0 + v.pan_y + eff_h * 0.5;
    left <= 0.5 && top <= 0.5 && right >= 511.5 && bottom >= 511.5
}

pub fn export_needs_alpha_multi(
    req: &ExportStickerRequest,
    videos: &[PreparedVideoInput],
    effective_dur: f64,
) -> bool {
    if req.canvas_bg.mode.eq_ignore_ascii_case("solid") {
        return false;
    }
    if videos.is_empty() {
        return true;
    }
    // Check whether opaque full-cover video(s) cover the entire [0..effective_dur] without any transparent gaps
    let mut intervals: Vec<(f64, f64)> = videos
        .iter()
        .filter(|pv| single_video_covers_canvas_opaquely(&pv.spec, pv.dims, pv.has_alpha))
        .map(|pv| (pv.tl_start.max(0.0), pv.tl_end.min(effective_dur)))
        .filter(|(s, e)| *e > *s + 0.001)
        .collect();
    if intervals.is_empty() {
        return true;
    }
    intervals.sort_by(|a, b| a.0.total_cmp(&b.0));
    let mut covered = 0.0f64;
    for (s, e) in intervals {
        if s > covered + 0.02 {
            return true;
        }
        if e > covered {
            covered = e;
        }
    }
    covered < effective_dur - 0.02
}

/// Build deterministic FFmpeg `filter_complex` string supporting:
/// - Zero-video pure-transparent stickers
/// - Single-video stickers (tight pad / early fps / alpha multiply / underlays + overlays)
/// - Multi-video sequential cuts (e.g. Clip A [0..3s] -> Clip B [3..6s]) AND PiP video/GIF overlays
///   composited together with timed RGBA PNG overlays in exact ascending `z_order`!
///
/// Input ordering:
/// - For each video `k` in `videos`: video input (and immediately after it, its `-loop 1` mask PNG if `mask_path.is_some()`).
/// - After all video/mask inputs: overlay PNG inputs `0..overlay_count`.
pub fn build_filter_complex_multi(
    req: &ExportStickerRequest,
    effective_dur: f64,
    videos: &[PreparedVideoInput],
    overlay_count: usize,
    fps: u32,
    has_alpha: bool,
    denoise: bool,
) -> String {
    let dur = effective_dur.max(0.1);
    let out_pix = if has_alpha { "yuva420p" } else { "yuv420p" };
    let algo = sanitize_scale_algo(&req.encoding.scaling_algo);

    let bg_color = if req.canvas_bg.mode.eq_ignore_ascii_case("solid") {
        sanitize_hex_color(&req.canvas_bg.color)
    } else {
        "black@0.0".to_string()
    };

    let mut parts: Vec<String> = Vec::new();
    parts.push(format!(
        "color=c={bg_color}:s=512x512:r={fps}:d={dur:.4},format=rgba[bg]"
    ));

    // Track FFmpeg input indices for every video (and its optional mask) + overlays
    let mut next_inp: usize = 0;
    let mut video_inp_indices: Vec<(usize, Option<usize>)> = Vec::with_capacity(videos.len());
    for pv in videos {
        let v_idx = next_inp;
        next_inp += 1;
        let m_idx = if pv.mask_path.is_some() {
            let m = next_inp;
            next_inp += 1;
            Some(m)
        } else {
            None
        };
        video_inp_indices.push((v_idx, m_idx));
    }
    let overlay_base_idx = next_inp;

    // Build each video chain independently
    let mut video_ready_labels: Vec<String> = Vec::with_capacity(videos.len());
    for (k, pv) in videos.iter().enumerate() {
        let (v_inp, m_inp) = video_inp_indices[k];
        let v = &pv.spec;
        let (orig_w, orig_h) = pv.dims;
        let speed = v.speed.clamp(0.1, 10.0);
        let (sw_u, sh_u) = compute_scaled_video_dims(orig_w, orig_h, v.zoom);
        let sw = sw_u as i32;
        let sh = sh_u as i32;

        // Shift PTS to exact timeline_start_sec so sequential/PiP clips play at their timeline offset
        let pts_expr = if pv.tl_start > 0.001 {
            format!("(PTS-STARTPTS)/{speed:.6}+{:.6}/TB", pv.tl_start)
        } else {
            format!("(PTS-STARTPTS)/{speed:.6}")
        };

        let mut pre_chain = format!(
            "[{v_inp}:v]setpts={pts_expr},fps={fps},scale={sw}:{sh}:flags={algo},setsar=1"
        );
        if v.flip_h {
            pre_chain.push_str(",hflip");
        }
        if v.flip_v {
            pre_chain.push_str(",vflip");
        }
        // #12: Only denoise when global output AND this source video have no alpha
        if denoise && !has_alpha && !pv.has_alpha {
            pre_chain.push_str(",hqdn3d=1.5:1.5:4:4");
        }
        pre_chain.push_str(",format=rgba");

        // Wave 7: When `local_space_mask` is true (`zoom < 1.0` PiP), apply the `(sw, sh)` multiplied alpha mask
        // BEFORE `rotate` / `pad` / `crop` so the circular/rounded PiP mask moves, pans, and rotates WITH the PiP!
        let post_source_lbl = if let (Some(m_idx), true) = (m_inp, pv.local_space_mask) {
            let local_in = format!("vid_loc_{k}");
            let local_out = format!("vid_loc_m_{k}");
            pre_chain.push_str(&format!("[{local_in}]"));
            parts.push(pre_chain);
            parts.push(format!(
                "[{local_in}]split=2[vrgb_{k}][va_src_{k}];\
                 [va_src_{k}]alphaextract[va_{k}];\
                 [{m_idx}:v]fps={fps},format=gray[vm_{k}];\
                 [va_{k}][vm_{k}]blend=all_mode=multiply:shortest=1[va_mul_{k}];\
                 [vrgb_{k}][va_mul_{k}]alphamerge[{local_out}]"
            ));
            Some(local_out)
        } else {
            None
        };

        let mut vchain = match post_source_lbl {
            Some(ref lbl) => format!("[{lbl}]"),
            None => pre_chain,
        };
        let mut need_comma = post_source_lbl.is_none();

        let has_rot = v.rotation_deg.abs() > 0.01;
        if has_rot {
            let rad = v.rotation_deg.to_radians();
            if need_comma {
                vchain.push(',');
            }
            vchain.push_str(&format!(
                "rotate={rad:.6}:c=0x00000000:ow=rotw({rad:.6}):oh=roth({rad:.6})"
            ));
            need_comma = true;
        }

        let covers_unrotated = !has_rot && {
            let left = 256.0 + v.pan_x - (sw as f64) * 0.5;
            let right = 256.0 + v.pan_x + (sw as f64) * 0.5;
            let top = 256.0 + v.pan_y - (sh as f64) * 0.5;
            let bottom = 256.0 + v.pan_y + (sh as f64) * 0.5;
            left <= 0.0 && top <= 0.0 && right >= 512.0 && bottom >= 512.0
        };

        let cx_expr = format!("clip((iw-512)/2-({:.2}),0,iw-512)", v.pan_x);
        let cy_expr = format!("clip((ih-512)/2-({:.2}),0,ih-512)", v.pan_y);

        if need_comma {
            vchain.push(',');
        }
        if covers_unrotated {
            vchain.push_str(&format!("crop=512:512:'{cx_expr}':'{cy_expr}'"));
        } else {
            let need_x = if has_rot {
                (v.pan_x.abs().ceil() as i32) + 288
            } else {
                ((v.pan_x.abs().ceil() as i32) + 256 - (sw / 2)).max(0) + 16
            };
            let need_y = if has_rot {
                (v.pan_y.abs().ceil() as i32) + 288
            } else {
                ((v.pan_y.abs().ceil() as i32) + 256 - (sh / 2)).max(0) + 16
            };
            let pad_w_add = ((need_x * 2) + 1) & !1;
            let pad_h_add = ((need_y * 2) + 1) & !1;
            vchain.push_str(&format!(
                "pad=max(iw\\,512)+{pad_w_add}:max(ih\\,512)+{pad_h_add}:(ow-iw)/2:(oh-ih)/2:color=0x00000000,crop=512:512:'{cx_expr}':'{cy_expr}'"
            ));
        }

        if v.opacity < 0.999 {
            let op = v.opacity.clamp(0.0, 1.0);
            vchain.push_str(&format!(",colorchannelmixer=aa={op:.4}"));
        }

        let raw_lbl = format!("vid_raw_{k}");
        vchain.push_str(&format!("[{raw_lbl}]"));
        parts.push(vchain);

        // Full-frame mask (`zoom >= 1.0`): apply 512x512 mask after crop
        if let (Some(m_idx), false) = (m_inp, pv.local_space_mask) {
            let masked_lbl = format!("vid_masked_{k}");
            parts.push(format!(
                "[{raw_lbl}]split=2[vrgb_{k}][va_src_{k}];\
                 [va_src_{k}]alphaextract[va_{k}];\
                 [{m_idx}:v]fps={fps},format=gray[vm_{k}];\
                 [va_{k}][vm_{k}]blend=all_mode=multiply:shortest=1[va_mul_{k}];\
                 [vrgb_{k}][va_mul_{k}]alphamerge[{masked_lbl}]"
            ));
            video_ready_labels.push(masked_lbl);
        } else {
            video_ready_labels.push(raw_lbl);
        }
    }

    // Unified z-order compositing list (handles both explicit `z_order` and legacy `behind_video` flag)
    #[derive(Clone, Copy)]
    enum StageItem {
        Video(usize),
        Overlay(usize),
    }

    let has_explicit_z = videos.iter().any(|pv| pv.spec.z_order != 0)
        || req.overlays.iter().take(overlay_count).any(|o| o.z_order != 0);

    let mut stage_items: Vec<(i32, usize, StageItem)> = Vec::new();
    if has_explicit_z {
        for (k, pv) in videos.iter().enumerate() {
            stage_items.push((pv.spec.z_order, k, StageItem::Video(k)));
        }
        for i in 0..overlay_count {
            stage_items.push((req.overlays[i].z_order, videos.len() + i, StageItem::Overlay(i)));
        }
    } else {
        // Legacy fallback using `behind_video`
        for i in 0..overlay_count {
            if req.overlays[i].behind_video && !videos.is_empty() {
                stage_items.push((-100, i, StageItem::Overlay(i)));
            }
        }
        for k in 0..videos.len() {
            stage_items.push((0, k, StageItem::Video(k)));
        }
        for i in 0..overlay_count {
            if !(req.overlays[i].behind_video && !videos.is_empty()) {
                stage_items.push((100, i, StageItem::Overlay(i)));
            }
        }
    }
    stage_items.sort_by_key(|&(z, ord, _)| (z, ord));

    let mut cur_label = "bg".to_string();
    let single_full_video = videos.len() == 1
        && videos[0].tl_start <= 0.01
        && videos[0].tl_end >= dur - 0.01;

    for (step_idx, (_, _, item)) in stage_items.into_iter().enumerate() {
        match item {
            StageItem::Video(k) => {
                let next_label = format!("stage_v_{k}_{step_idx}");
                let pv = &videos[k];
                let vlbl = &video_ready_labels[k];
                if single_full_video {
                    parts.push(format!(
                        "[{cur_label}][{vlbl}]overlay=0:0:format=rgb:shortest=1[{next_label}]"
                    ));
                } else {
                    let s = pv.tl_start.max(0.0);
                    let e = pv.tl_end.min(dur).max(s);
                    // #21.4: eof_action=repeat + half-open [s, e) (inclusive at final end) prevents 1-frame cut leaks/flashes!
                    let enable_expr = if e >= dur - 0.001 {
                        format!("gte(t,{s:.4})*lte(t,{e:.4})")
                    } else {
                        format!("gte(t,{s:.4})*lt(t,{e:.4})")
                    };
                    parts.push(format!(
                        "[{cur_label}][{vlbl}]overlay=0:0:format=rgb:eof_action=repeat:enable='{enable_expr}'[{next_label}]"
                    ));
                }
                cur_label = next_label;
            }
            StageItem::Overlay(ov_i) => {
                let inp_idx = overlay_base_idx + ov_i;
                let ov = &req.overlays[ov_i];
                let next_label = format!("stage_ov_{ov_i}_{step_idx}");
                let full_span = ov.start_sec <= 0.01 && ov.end_sec >= dur - 0.01;
                if full_span {
                    parts.push(format!(
                        "[{cur_label}][{inp_idx}:v]overlay=0:0:format=rgb[{next_label}]"
                    ));
                } else {
                    let s = ov.start_sec.max(0.0);
                    let e = ov.end_sec.min(dur).max(s);
                    parts.push(format!(
                        "[{cur_label}][{inp_idx}:v]overlay=0:0:format=rgb:enable='between(t,{s:.4},{e:.4})'[{next_label}]"
                    ));
                }
                cur_label = next_label;
            }
        }
    }

    parts.push(format!("[{cur_label}]fps={fps},format={out_pix}[out]"));
    parts.join(";")
}

fn is_inside_dir(candidate: &Path, parent: &Path) -> bool {
    let norm_cand = std::fs::canonicalize(candidate).unwrap_or_else(|_| candidate.to_path_buf());
    let norm_parent = std::fs::canonicalize(parent).unwrap_or_else(|_| parent.to_path_buf());
    if cfg!(windows) {
        let cs = norm_cand.to_string_lossy().to_ascii_lowercase();
        let ps = norm_parent.to_string_lossy().to_ascii_lowercase();
        cs == ps || cs.starts_with(&format!("{ps}\\")) || cs.starts_with(&format!("{ps}/"))
    } else {
        norm_cand.starts_with(&norm_parent)
    }
}

pub fn resolve_output_path(
    req: &ExportStickerRequest,
    settings: &AppSettings,
    paths: &crate::paths::AppPaths,
) -> PathBuf {
    if let Some(ref explicit) = req.output_path {
        let trimmed = explicit.trim();
        if !trimmed.is_empty() {
            let p = PathBuf::from(trimmed);
            // M14: Append .webm whenever extension is not case-insensitively "webm" (preserves dots in stem!)
            let has_webm = p
                .extension()
                .and_then(|e| e.to_str())
                .map(|e| e.eq_ignore_ascii_case("webm"))
                .unwrap_or(false);
            if has_webm {
                return p;
            }
            let mut os = p.into_os_string();
            os.push(".webm");
            return PathBuf::from(os);
        }
    }

    let first_video_path = req
        .videos
        .first()
        .or(req.video.as_ref())
        .map(|v| v.path.as_str());

    let stem = req
        .suggested_name
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .map(sanitize_stem)
        .or_else(|| {
            first_video_path.and_then(|vp| {
                Path::new(vp)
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

    let projects_root = paths.projects_dir();
    let base_dir = match settings.export_destination {
        OutputDestination::Desktop | OutputDestination::Ask => desktop_dir(),
        OutputDestination::SameFolder => first_video_path
            .and_then(|vp| Path::new(vp).parent().map(|p| p.to_path_buf()))
            // #4: Never export inside portable projects/ (re-saving prunes unknown files in assets/)!
            .filter(|p| p.is_dir() && !is_inside_dir(p, &projects_root))
            .unwrap_or_else(desktop_dir),
        OutputDestination::Custom => settings
            .custom_output_dir
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(PathBuf::from)
            .filter(|p| p.is_dir() || std::fs::create_dir_all(p).is_ok())
            .unwrap_or_else(desktop_dir),
    };

    base_dir.join(file_name)
}

fn is_windows_reserved_name(stem: &str) -> bool {
    let base = stem.split('.').next().unwrap_or(stem);
    matches!(
        base.to_ascii_uppercase().as_str(),
        "CON"
            | "PRN"
            | "AUX"
            | "NUL"
            | "COM1"
            | "COM2"
            | "COM3"
            | "COM4"
            | "COM5"
            | "COM6"
            | "COM7"
            | "COM8"
            | "COM9"
            | "LPT1"
            | "LPT2"
            | "LPT3"
            | "LPT4"
            | "LPT5"
            | "LPT6"
            | "LPT7"
            | "LPT8"
            | "LPT9"
    )
}

pub fn sanitize_stem(raw: &str) -> String {
    let s: String = raw
        .chars()
        .filter(|c| !c.is_control())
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
    } else if is_windows_reserved_name(trimmed) {
        format!("{trimmed}_file")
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

/// L5: Map per-pass raw progress (0..1) into a monotonic overall progress range.
fn map_pass_progress(phase: &str, raw_frac: f64) -> f64 {
    let f = raw_frac.clamp(0.0, 1.0);
    match phase {
        "pass1" => 2.0 + f * 30.0,    // 2% -> 32%
        "pass2" => 32.0 + f * 60.0,   // 32% -> 92%
        "refining" => 62.0 + f * 33.0, // 62% -> 95%
        _ => 2.0 + f * 93.0,
    }
}

#[allow(clippy::too_many_arguments)]
async fn run_ffmpeg_encode_pass(
    app: &AppHandle,
    ffmpeg: &Path,
    job_guard: &Arc<JobGuard>,
    job_id: &str,
    videos: &[PreparedVideoInput],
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

    for pv in videos {
        let v = &pv.spec;
        let speed = v.speed.clamp(0.1, 10.0);
        let clip_tl_dur = (pv.tl_end - pv.tl_start).max(0.1);
        let src_read_dur = clip_tl_dur * speed + 0.15;
        // Wave 7: Pass `-c:v libvpx-vp9` (or `libvpx`) BEFORE `-i` so WebM `alpha_mode=1` decodes alpha cleanly!
        if let Some(dec) = alpha_input_decoder(pv.codec.as_deref(), pv.has_alpha) {
            cmd.args(["-c:v", dec]);
        }
        if v.start_sec > 0.001 {
            cmd.args(["-ss", &format!("{:.4}", v.start_sec)]);
        }
        cmd.args(["-t", &format!("{src_read_dur:.4}"), "-i", &v.path]);
        if let Some(ref mp) = pv.mask_path {
            cmd.args(["-framerate", "1", "-loop", "1", "-i"]).arg(mp);
        }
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
    let pid = child.id();
    if let Some(p) = pid {
        job_guard.assign_pid(p);
    }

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
                        let frac = (t / duration_sec.max(0.1)).clamp(0.0, 1.0);
                        let pct = map_pass_progress(&phase_p, frac);
                        if (pct - last_pct).abs() >= 2.0 || acc.finished {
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

    let status = loop {
        if cancel.load(Ordering::SeqCst) {
            let _ = child.kill().await;
            let _ = child.wait().await;
            if let Some(p) = pid {
                job_guard.release_pid(p);
            }
            return Err("Export cancelled by user".to_string());
        }
        match child.try_wait() {
            Ok(Some(st)) => break st,
            Ok(None) => tokio::time::sleep(Duration::from_millis(80)).await,
            Err(e) => {
                if let Some(p) = pid {
                    job_guard.release_pid(p);
                }
                return Err(format!("FFmpeg wait error: {e}"));
            }
        }
    };

    if let Some(p) = pid {
        job_guard.release_pid(p);
    }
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
    // #3: Honor frontend pre-assigned job_id so fast-fail/early events never race with EXPORT_STARTED
    let job_id = req
        .job_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.len() <= 64)
        .map(|s| s.to_string())
        .unwrap_or_else(|| format!("exp_{}", &Uuid::new_v4().simple().to_string()[..10]));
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
    let job_guard = state.job_guard.clone();
    let job_id_bg = job_id.clone();

    tokio::spawn(async move {
        let started = Instant::now();
        let res = execute_export_pipeline(
            &app,
            &paths,
            &settings,
            &ffmpeg,
            &media_server,
            &job_guard,
            &job_id_bg,
            &req,
            &cancel,
        )
        .await;

        if let Some(st) = app.try_state::<AppState>() {
            if let Ok(mut map) = st.active_exports.lock() {
                map.remove(&job_id_bg);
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
    job_guard: &Arc<JobGuard>,
    job_id: &str,
    req: &ExportStickerRequest,
    cancel: &Arc<AtomicBool>,
) -> Result<ExportFinishedEvent, String> {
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
            pct: 1.0,
            est_bytes: None,
            message: "Preparing overlays and filter graph...".to_string(),
        },
    );

    let work_dir = paths.temp_dir().join(job_id);
    std::fs::create_dir_all(&work_dir)
        .map_err(|e| format!("Failed to create export temp dir: {e}"))?;

    let result = execute_export_inner(
        app,
        paths,
        settings,
        ffmpeg,
        media_server,
        job_guard,
        job_id,
        req,
        &work_dir,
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
    job_guard: &Arc<JobGuard>,
    job_id: &str,
    req: &ExportStickerRequest,
    work_dir: &Path,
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

    // 2. Probe all source videos (with C3 rotation+SAR display dims!) & generate per-video mask PNGs
    let mut duration_sec = req.duration_sec.clamp(0.25, 60.0);
    let raw_videos = effective_videos(req);
    let mut prepared_videos: Vec<PreparedVideoInput> = Vec::with_capacity(raw_videos.len());

    for (idx, v) in raw_videos.into_iter().enumerate() {
        let probe =
            probe_media(paths, Path::new(&v.path), MediaKind::Video, Some(job_guard)).await?;
        let tl_start = v.timeline_start_sec.max(0.0);
        let speed = v.speed.clamp(0.1, 10.0);
        let max_avail_out = probe
            .duration_sec
            .map(|vdur| ((vdur - v.start_sec.max(0.0)).max(0.0) / speed).max(0.1))
            .unwrap_or(duration_sec);
        let requested_end = v
            .timeline_end_sec
            .unwrap_or_else(|| tl_start + v.duration_sec.max(0.1));
        let tl_end = requested_end
            .min(tl_start + max_avail_out)
            .min(duration_sec)
            .max(tl_start + 0.05);

        let local_space_mask = !v.mask_kind.eq_ignore_ascii_case("none") && v.zoom < 1.0;
        let mask_path = if !v.mask_kind.eq_ignore_ascii_case("none") {
            let mp = work_dir.join(format!("mask_{idx}.png"));
            if local_space_mask {
                let (sw, sh) = compute_scaled_video_dims(probe.width, probe.height, v.zoom);
                let local_r = (v.mask_radius_px as f32) * (sw.min(sh) as f32) / 512.0;
                generate_mask_png(sw, sh, &v.mask_kind, local_r, &mp)?;
            } else {
                generate_mask_png(512, 512, &v.mask_kind, v.mask_radius_px as f32, &mp)?;
            }
            Some(mp)
        } else {
            None
        };

        prepared_videos.push(PreparedVideoInput {
            spec: v,
            dims: (probe.width, probe.height),
            codec: probe.codec,
            has_alpha: probe.has_alpha,
            mask_path,
            local_space_mask,
            tl_start,
            tl_end,
        });
    }

    // H5: For single-video full-span clips, clamp effective duration to available video span
    if prepared_videos.len() == 1 && prepared_videos[0].tl_start <= 0.01 {
        let end = prepared_videos[0].tl_end;
        if end < duration_sec {
            duration_sec = end.clamp(0.25, 60.0);
        }
    }

    let has_alpha = export_needs_alpha_multi(req, &prepared_videos, duration_sec);
    let final_output = resolve_output_path(req, settings, paths);
    if let Some(parent) = final_output.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create output folder: {e}"))?;
    }

    let is_manual = req.encoding.mode.eq_ignore_ascii_case("manual");
    let mut passes_run: u32 = 0;
    let mut chosen_file = work_dir.join("best.webm");
    let mut chosen_fps: u32 = req.encoding.manual_fps.unwrap_or(30).clamp(5, 30);

    // H6: Try fast path for static single-overlay zero-video sticker, falling back to auto-fit if > cap_bytes!
    let mut run_autofit = !is_manual;
    if !is_manual && prepared_videos.is_empty() && req.overlays.len() <= 1 {
        let fps = 10;
        let fc = build_filter_complex_multi(
            req,
            duration_sec,
            &[],
            overlay_paths.len(),
            fps,
            has_alpha,
            false,
        );
        passes_run += 1;
        run_ffmpeg_encode_pass(
            app,
            ffmpeg,
            job_guard,
            job_id,
            &[],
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
        let sz = std::fs::metadata(&chosen_file).map(|m| m.len()).unwrap_or(u64::MAX);
        if sz <= cap_bytes {
            chosen_fps = fps;
            run_autofit = false;
        }
    }

    if is_manual {
        let fps = chosen_fps;
        let br = req.encoding.manual_bitrate_kbps.unwrap_or(680).clamp(MIN_BITRATE_KBPS, 4000);
        let fc = build_filter_complex_multi(
            req,
            duration_sec,
            &prepared_videos,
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
                job_guard,
                job_id,
                &prepared_videos,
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
                job_guard,
                job_id,
                &prepared_videos,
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
                job_guard,
                job_id,
                &prepared_videos,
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
    } else if run_autofit {
        // Bi-Directional Smart 255.4 KiB Auto-Fit + Auto-FPS Escalation Ladder
        let start_fps = choose_initial_fps(duration_sec, has_alpha, cap_bytes);
        let start_idx = FPS_LADDER
            .iter()
            .position(|&f| f <= start_fps)
            .unwrap_or(0);

        let mut best_valid_file: Option<(PathBuf, u64, u32)> = None;
        let mut smallest_overshoot: Option<(PathBuf, u64, u32)> = None;
        let mut attempt_counter: u32 = 0;

        'ladder: for (rung_offset, &fps) in FPS_LADDER[start_idx..].iter().enumerate() {
            // C5: Only try hqdn3d denoise rung at 10 fps when !has_alpha
            let denoise_variants: &[bool] = if fps == 10 && !has_alpha {
                &[false, true]
            } else {
                &[false]
            };
            for &use_denoise in denoise_variants {
                let cpu_effort = if rung_offset >= 2 || use_denoise {
                    1
                } else {
                    req.encoding.cpu_used.min(2)
                };
                let fc = build_filter_complex_multi(
                    req,
                    duration_sec,
                    &prepared_videos,
                    overlay_paths.len(),
                    fps,
                    has_alpha,
                    use_denoise,
                );
                let log_prefix = work_dir.join(format!("p1_f{fps}_d{}", use_denoise as u8));
                let mut cur_kbps = initial_bitrate_kbps(duration_sec, has_alpha, cap_bytes);

                passes_run += 1;
                attempt_counter += 1;
                run_ffmpeg_encode_pass(
                    app,
                    ffmpeg,
                    job_guard,
                    job_id,
                    &prepared_videos,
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
                        job_guard,
                        job_id,
                        &prepared_videos,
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
                            pct: 95.0,
                            est_bytes: Some(sz),
                            message: format!(
                                "Pass result: {:.1} KiB ({fps} fps, {cur_kbps} kbps)",
                                sz as f64 / 1024.0
                            ),
                        },
                    );

                    // #12: Track smallest overshoot across all rungs instead of arbitrary last_file
                    if sz <= cap_bytes {
                        if best_valid_file
                            .as_ref()
                            .map(|(_, b, _)| sz > *b)
                            .unwrap_or(true)
                        {
                            best_valid_file = Some((cand.clone(), sz, fps));
                        }
                    } else if smallest_overshoot
                        .as_ref()
                        .map(|(_, b, _)| sz < *b)
                        .unwrap_or(true)
                    {
                        smallest_overshoot = Some((cand.clone(), sz, fps));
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

                if best_valid_file.is_some() {
                    break 'ladder;
                }
            }
        }

        if let Some((path, _, fps)) = best_valid_file.or(smallest_overshoot) {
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

    // 4. M14: Atomic move/copy to final destination with retry + guaranteed temp cleanup
    let tmp_final = final_output.with_file_name(format!(
        "{}.{}.tmp",
        final_output
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("sticker.webm"),
        &Uuid::new_v4().simple().to_string()[..6]
    ));
    if tokio::fs::rename(&chosen_file, &tmp_final).await.is_err() {
        if let Err(e) = tokio::fs::copy(&chosen_file, &tmp_final).await {
            let _ = tokio::fs::remove_file(&tmp_final).await;
            return Err(format!(
                "Failed to write output file {}: {e}",
                final_output.display()
            ));
        }
    }

    let mut finalized = false;
    let mut last_err = String::new();
    for attempt in 0..8u32 {
        if final_output.exists() {
            let _ = tokio::fs::remove_file(&final_output).await;
        }
        match tokio::fs::rename(&tmp_final, &final_output).await {
            Ok(_) => {
                finalized = true;
                break;
            }
            Err(e) => {
                last_err = e.to_string();
                if attempt < 7 {
                    tokio::time::sleep(Duration::from_millis(150)).await;
                }
            }
        }
    }
    if !finalized {
        let _ = tokio::fs::remove_file(&tmp_final).await;
        return Err(format!(
            "Failed to finalize output file {} (file may be locked): {last_err}",
            final_output.display()
        ));
    }

    let final_size = std::fs::metadata(&final_output)
        .map_err(|e| format!("Cannot stat final sticker: {e}"))?
        .len();

    // L3: Unregister previous preview route before registering the new one
    let preview_id = format!("preview_{job_id}");
    if let Some(st) = app.try_state::<AppState>() {
        if let Ok(mut prev) = st.last_preview_route.lock() {
            if let Some(old_id) = prev.replace(preview_id.clone()) {
                media_server.unregister(&old_id);
            }
        }
    }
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
    fn test_ebml_patch_with_realistic_ffmpeg_seekhead() {
        // C2: Realistic FFmpeg WebM layout: EBML Header -> Segment -> SeekHead (containing SeekID = 0x1549A966!) -> Void -> Real Segment Info -> Duration
        let mut buf: Vec<u8> = vec![
            // EBML Header (ID=0x1A45DFA3, size=4, payload=4 bytes)
            0x1A, 0x45, 0xDF, 0xA3, 0x84, 0x42, 0x86, 0x81, 0x01,
            // Segment (ID=0x18538067, unknown size = 0x01FFFFFFFFFFFFFF)
            0x18, 0x53, 0x80, 0x67, 0x01, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF,
            // SeekHead (ID=0x114D9B74, size=14 = 0x8E) containing SeekID = 0x15 0x49 0xA9 0x66 (Info!)
            0x11, 0x4D, 0x9B, 0x74, 0x8E,
            0x4D, 0xBB, 0x8B, // Seek entry (11 bytes payload)
            0x53, 0xAB, 0x84, 0x15, 0x49, 0xA9, 0x66, // SeekID = Info (TRAP for naive search!)
            0x53, 0xAC, 0x81, 0x20, // SeekPosition
            // Void (ID=0xEC, size=2)
            0xEC, 0x82, 0x00, 0x00,
            // REAL Segment Info (ID=0x1549A966, size=18 = 0x92)
            0x15, 0x49, 0xA9, 0x66, 0x92,
            // TimecodeScale = 1_000_000 ns (0x0F4240)
            0x2A, 0xD7, 0xB1, 0x83, 0x0F, 0x42, 0x40,
            // Duration float64 = 10000.0 ms
            0x44, 0x89, 0x88,
            0x40, 0xC3, 0x88, 0x00, 0x00, 0x00, 0x00, 0x00,
        ];
        let seekhead_snapshot = buf[21..40].to_vec();
        let dur_start = buf.len() - 8;

        let patched = patch_webm_duration_bytes(&mut buf, 420.69).unwrap();
        assert!((patched - 420.69).abs() < 1e-6);
        // SeekHead must be completely untouched!
        assert_eq!(&buf[21..40], seekhead_snapshot.as_slice());
        // Real Duration inside Segment Info must be patched!
        let dur_bytes: [u8; 8] = buf[dur_start..dur_start + 8].try_into().unwrap();
        assert!((f64::from_be_bytes(dur_bytes) - 420.69).abs() < 1e-9);
    }

    #[test]
    fn test_ebml_patch_float32_and_custom_scale() {
        // EBML Header (empty) + Segment + Info with Duration BEFORE TimecodeScale (500,000 ns)
        let mut buf: Vec<u8> = vec![
            0x1A, 0x45, 0xDF, 0xA3, 0x80,
            0x18, 0x53, 0x80, 0x67, 0x93, // Segment size = 19
            0x15, 0x49, 0xA9, 0x66, 0x8E, // Info size = 14
            0x44, 0x89, 0x84, 0x44, 0x7A, 0x00, 0x00, // Duration float32
            0x2A, 0xD7, 0xB1, 0x83, 0x07, 0xA1, 0x20, // TimecodeScale = 500,000 ns
        ];
        patch_webm_duration_bytes(&mut buf, 420.69).unwrap();
        let dur_bytes: [u8; 4] = buf[18..22].try_into().unwrap();
        let dur_val = f32::from_be_bytes(dur_bytes);
        assert!((dur_val - 841.38).abs() < 0.01);
    }

    #[test]
    fn test_bidirectional_solver_up_down_saturation_and_floor() {
        let mut b = BitrateBounds::default();
        // 1. Undershoot (200 KiB < 248 KiB) -> MUST scale UP
        let d1 = solve_next_bitrate(500, 204_800, SAFE_CAP_BYTES, SWEET_SPOT_MIN_BYTES, 30, &mut b);
        match d1 {
            SolverDecision::Retry { next_kbps } => assert!(next_kbps > 600),
            other => panic!("Expected upward Retry, got {other:?}"),
        }

        // 2. Overshoot -> MUST nudge DOWN via bisection
        let d2 = solve_next_bitrate(680, 275_000, SAFE_CAP_BYTES, SWEET_SPOT_MIN_BYTES, 30, &mut b);
        match d2 {
            SolverDecision::Retry { next_kbps } => assert!(next_kbps > 500 && next_kbps < 680),
            other => panic!("Expected bisected downward Retry, got {other:?}"),
        }

        // 3. Sweet spot hit -> Accept
        let d3 = solve_next_bitrate(600, 256_000, SAFE_CAP_BYTES, SWEET_SPOT_MIN_BYTES, 30, &mut b);
        assert_eq!(d3, SolverDecision::Accept);

        // 4. Saturation guard
        let mut sat_bounds = BitrateBounds::default();
        let _ = solve_next_bitrate(1000, 25_000, SAFE_CAP_BYTES, SWEET_SPOT_MIN_BYTES, 30, &mut sat_bounds);
        let d4 = solve_next_bitrate(1500, 25_200, SAFE_CAP_BYTES, SWEET_SPOT_MIN_BYTES, 30, &mut sat_bounds);
        assert_eq!(d4, SolverDecision::Saturated);

        // 5. #12: Floor dead-loop guard at 10 fps / 12 kbps while overshooting -> returns EscalateFps so 10 fps + denoise rung can run
        let mut floor_bounds = BitrateBounds::default();
        let d5 = solve_next_bitrate(12, 300_000, SAFE_CAP_BYTES, SWEET_SPOT_MIN_BYTES, 10, &mut floor_bounds);
        assert_eq!(d5, SolverDecision::EscalateFps);
    }

    #[test]
    fn test_generate_mask_png_circle_and_pip_local() {
        let circle_path = std::env::temp_dir().join(format!("stickbox_mask_c_{}.png", Uuid::new_v4()));
        generate_mask_png(512, 512, "circle", 0.0, &circle_path).unwrap();
        let decoder = png::Decoder::new(File::open(&circle_path).unwrap());
        let mut reader = decoder.read_info().unwrap();
        let mut data = vec![0; reader.output_buffer_size()];
        let info = reader.next_frame(&mut data).unwrap();
        assert_eq!(info.width, 512);
        assert_eq!(info.height, 512);
        assert_eq!(data[0], 0);
        assert_eq!(data[256 * 512 + 256], 255);
        let _ = std::fs::remove_file(&circle_path);

        // Local-space PiP mask (e.g. 230x410 rounded rect)
        let pip_path = std::env::temp_dir().join(format!("stickbox_mask_pip_{}.png", Uuid::new_v4()));
        generate_mask_png(230, 410, "rounded", 32.0, &pip_path).unwrap();
        let dec2 = png::Decoder::new(File::open(&pip_path).unwrap());
        let mut r2 = dec2.read_info().unwrap();
        let mut d2 = vec![0; r2.output_buffer_size()];
        let info2 = r2.next_frame(&mut d2).unwrap();
        assert_eq!(info2.width, 230);
        assert_eq!(info2.height, 410);
        assert_eq!(d2[0], 0);
        assert_eq!(d2[205 * 230 + 115], 255);
        let _ = std::fs::remove_file(&pip_path);
    }

    #[test]
    fn test_filter_complex_alpha_multiply_underlay_and_no_hqdn3d_on_alpha() {
        let vid = ExportVideoSpec {
            path: "clip.mp4".into(),
            start_sec: 0.0,
            duration_sec: 3.0,
            timeline_start_sec: 0.0,
            timeline_end_sec: Some(3.0),
            z_order: 0,
            speed: 1.0,
            pan_x: 0.0,
            pan_y: 0.0,
            zoom: 1.0,
            rotation_deg: 0.0,
            flip_h: false,
            flip_v: false,
            opacity: 0.8,
            mask_kind: "circle".into(),
            mask_radius_px: 0.0,
        };
        let req = ExportStickerRequest {
            job_id: None,
            output_path: None,
            suggested_name: Some("badge".to_string()),
            video: Some(vid.clone()),
            videos: vec![],
            duration_sec: 3.0,
            canvas_bg: ExportCanvasBg {
                mode: "transparent".to_string(),
                color: "#000000".to_string(),
            },
            overlays: vec![
                ExportOverlaySpec {
                    png_base64: String::new(),
                    start_sec: 0.0,
                    end_sec: 3.0,
                    behind_video: true,
                    z_order: 0,
                },
                ExportOverlaySpec {
                    png_base64: String::new(),
                    start_sec: 0.5,
                    end_sec: 2.5,
                    behind_video: false,
                    z_order: 0,
                },
            ],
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
        let pvs = vec![PreparedVideoInput {
            spec: vid,
            dims: (1080, 1920),
            codec: Some("h264".into()),
            has_alpha: false,
            mask_path: Some(PathBuf::from("mask_0.png")),
            local_space_mask: false,
            tl_start: 0.0,
            tl_end: 3.0,
        }];
        let fc = build_filter_complex_multi(&req, 3.0, &pvs, 2, 10, true, true);
        // C3: setsar=1
        assert!(fc.contains("setsar=1"));
        // C4: alpha multiply instead of destructive overwrite
        assert!(fc.contains("alphaextract"));
        assert!(fc.contains("blend=all_mode=multiply"));
        // C5: hqdn3d MUST NOT appear when has_alpha == true
        assert!(!fc.contains("hqdn3d"));
        // C6: underlay composited BEFORE video, front overlay AFTER
        let pos_ul = fc.find("[stage_ov_0_0]").unwrap();
        let pos_v = fc.find("[stage_v_0_1]").unwrap();
        let pos_ov = fc.find("[stage_ov_1_2]").unwrap();
        assert!(pos_ul < pos_v && pos_v < pos_ov);
        // L1: unrotated full-cover video skips pad completely!
        assert!(!fc.contains(",pad="));
    }

    #[test]
    fn test_build_filter_complex_multi_video_sequential_and_pip() {
        let clip_a = ExportVideoSpec {
            path: "a.mp4".into(),
            start_sec: 1.0,
            duration_sec: 3.0,
            timeline_start_sec: 0.0,
            timeline_end_sec: Some(3.0),
            z_order: 10,
            speed: 1.0,
            pan_x: 0.0,
            pan_y: 0.0,
            zoom: 1.0,
            rotation_deg: 0.0,
            flip_h: false,
            flip_v: false,
            opacity: 1.0,
            mask_kind: "none".into(),
            mask_radius_px: 0.0,
        };
        let clip_b = ExportVideoSpec {
            path: "b.mp4".into(),
            start_sec: 0.0,
            duration_sec: 3.0,
            timeline_start_sec: 3.0,
            timeline_end_sec: Some(6.0),
            z_order: 10,
            speed: 1.0,
            pan_x: 0.0,
            pan_y: 0.0,
            zoom: 1.0,
            rotation_deg: 0.0,
            flip_h: false,
            flip_v: false,
            opacity: 1.0,
            mask_kind: "none".into(),
            mask_radius_px: 0.0,
        };
        let pip = ExportVideoSpec {
            path: "pip.gif".into(),
            start_sec: 0.0,
            duration_sec: 4.0,
            timeline_start_sec: 1.0,
            timeline_end_sec: Some(5.0),
            z_order: 30,
            speed: 1.0,
            pan_x: 110.0,
            pan_y: -110.0,
            zoom: 0.45,
            rotation_deg: 0.0,
            flip_h: false,
            flip_v: false,
            opacity: 1.0,
            mask_kind: "circle".into(),
            mask_radius_px: 0.0,
        };
        let req = ExportStickerRequest {
            job_id: None,
            output_path: None,
            suggested_name: Some("multi".into()),
            video: None,
            videos: vec![clip_a.clone(), clip_b.clone(), pip.clone()],
            duration_sec: 6.0,
            canvas_bg: ExportCanvasBg {
                mode: "transparent".into(),
                color: "#000000".into(),
            },
            overlays: vec![
                ExportOverlaySpec {
                    png_base64: String::new(),
                    start_sec: 0.0,
                    end_sec: 6.0,
                    behind_video: false,
                    z_order: 20, // Between main video (10) and PiP video (30)!
                },
                ExportOverlaySpec {
                    png_base64: String::new(),
                    start_sec: 2.0,
                    end_sec: 5.5,
                    behind_video: false,
                    z_order: 40, // Above PiP video (30)!
                },
            ],
            encoding: ExportEncodingConfig {
                mode: "auto_fit".into(),
                target_max_bytes: SAFE_CAP_BYTES,
                sweet_spot_min_bytes: SWEET_SPOT_MIN_BYTES,
                long_sticker_mode: true,
                patch_duration_ms: 420.69,
                manual_crf: None,
                manual_bitrate_kbps: None,
                manual_fps: None,
                cpu_used: 2,
                scaling_algo: "lanczos".into(),
                two_pass: true,
            },
        };
        let pvs = vec![
            PreparedVideoInput {
                spec: clip_a,
                dims: (1080, 1920),
                codec: Some("h264".into()),
                has_alpha: false,
                mask_path: None,
                local_space_mask: false,
                tl_start: 0.0,
                tl_end: 3.0,
            },
            PreparedVideoInput {
                spec: clip_b,
                dims: (1080, 1920),
                codec: Some("h264".into()),
                has_alpha: false,
                mask_path: None,
                local_space_mask: false,
                tl_start: 3.0,
                tl_end: 6.0,
            },
            PreparedVideoInput {
                spec: pip,
                dims: (512, 512),
                codec: Some("vp9".into()),
                has_alpha: true,
                mask_path: Some(PathBuf::from("mask_2.png")),
                local_space_mask: true,
                tl_start: 1.0,
                tl_end: 5.0,
            },
        ];
        // Sequential full-cover opaque clips cover [0..6s] -> opaque yuv420p optimization works!
        assert!(!export_needs_alpha_multi(&req, &pvs, 6.0));

        let fc = build_filter_complex_multi(&req, 6.0, &pvs, 2, 24, false, false);
        // Sequential clip B shifts PTS by +3.0/TB and PiP shifts PTS by +1.0/TB
        assert!(fc.contains("+3.000000/TB"));
        assert!(fc.contains("+1.000000/TB"));
        // Wave 7: PiP (`zoom=0.45 < 1.0`) applies local-space mask `[vid_loc_2] -> [vid_loc_m_2]` BEFORE `pad`/`crop`!
        let p_loc_mask = fc.find("[vid_loc_m_2]").unwrap();
        let p_pip_pad = fc.find("[vid_loc_m_2]pad=").unwrap();
        assert!(p_loc_mask < p_pip_pad);
        assert!(fc.contains("[3:v]fps=24,format=gray[vm_2]"));
        assert!(fc.contains("[4:v]overlay=0:0:format=rgb"));
        assert!(fc.contains("[5:v]overlay=0:0:format=rgb:enable='between(t,2.0000,5.5000)'"));
        // Exact ascending z_order: clip_a(10) -> clip_b(10) -> ov0(20) -> pip(30) -> ov1(40)
        let p_a = fc.find("[stage_v_0_").unwrap();
        let p_b = fc.find("[stage_v_1_").unwrap();
        let p_ov0 = fc.find("[stage_ov_0_").unwrap();
        let p_pip = fc.find("[stage_v_2_").unwrap();
        let p_ov1 = fc.find("[stage_ov_1_").unwrap();
        assert!(p_a < p_b && p_b < p_ov0 && p_ov0 < p_pip && p_pip < p_ov1);
        assert!(fc.contains("eof_action=repeat:enable='gte(t,3.0000)*lte(t,6.0000)'"));
        assert!(fc.contains("eof_action=repeat:enable='gte(t,0.0000)*lt(t,3.0000)'"));
    }

    #[test]
    fn test_resolve_output_path_dots_reserved_and_project_guard() {
        let root = std::env::temp_dir().join(format!("stickbox_out_test_{}", Uuid::new_v4()));
        let paths = crate::paths::AppPaths::from_dirs(root.clone(), root.clone(), true);
        let proj_assets = paths.projects_dir().join("prj_demo").join("assets");
        std::fs::create_dir_all(&proj_assets).unwrap();
        let proj_vid = proj_assets.join("v1_clip.mp4");
        std::fs::write(&proj_vid, b"dummy").unwrap();

        let mut req = ExportStickerRequest {
            job_id: None,
            output_path: Some("C:\\out\\clip.v2".into()),
            suggested_name: None,
            video: None,
            videos: vec![],
            duration_sec: 1.0,
            canvas_bg: ExportCanvasBg {
                mode: "transparent".into(),
                color: "#000000".into(),
            },
            overlays: vec![],
            encoding: ExportEncodingConfig {
                mode: "auto_fit".into(),
                target_max_bytes: SAFE_CAP_BYTES,
                sweet_spot_min_bytes: SWEET_SPOT_MIN_BYTES,
                long_sticker_mode: false,
                patch_duration_ms: 420.69,
                manual_crf: None,
                manual_bitrate_kbps: None,
                manual_fps: None,
                cpu_used: 2,
                scaling_algo: "lanczos".into(),
                two_pass: true,
            },
        };
        let mut settings = AppSettings::default();
        assert_eq!(
            resolve_output_path(&req, &settings, &paths),
            PathBuf::from("C:\\out\\clip.v2.webm")
        );
        req.output_path = Some("C:\\out\\clip.WEBM".into());
        assert_eq!(
            resolve_output_path(&req, &settings, &paths),
            PathBuf::from("C:\\out\\clip.WEBM")
        );

        // #4: SameFolder on a project-owned video MUST fall back to Desktop, NOT projects/<id>/assets!
        req.output_path = None;
        req.video = Some(ExportVideoSpec {
            path: proj_vid.to_string_lossy().to_string(),
            start_sec: 0.0,
            duration_sec: 1.0,
            timeline_start_sec: 0.0,
            timeline_end_sec: Some(1.0),
            z_order: 0,
            speed: 1.0,
            pan_x: 0.0,
            pan_y: 0.0,
            zoom: 1.0,
            rotation_deg: 0.0,
            flip_h: false,
            flip_v: false,
            opacity: 1.0,
            mask_kind: "none".into(),
            mask_radius_px: 0.0,
        });
        settings.export_destination = OutputDestination::SameFolder;
        let resolved = resolve_output_path(&req, &settings, &paths);
        assert!(!is_inside_dir(resolved.parent().unwrap(), &paths.projects_dir()));

        assert_eq!(sanitize_stem("CON"), "CON_file");
        assert_eq!(sanitize_stem("hello\x07world"), "helloworld");
        let _ = std::fs::remove_dir_all(&root);
    }
}
