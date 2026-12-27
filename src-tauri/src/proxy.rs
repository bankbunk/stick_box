use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use std::time::{Duration, SystemTime};

use base64::Engine as _;
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter, Manager};
use tokio::io::{AsyncBufReadExt, BufReader};
use uuid::Uuid;

use crate::ffmpeg::{
    alpha_input_decoder, extract_single_thumbnail, ffmpeg_command_low_priority, parse_progress_line,
    probe_media, resolve_ffmpeg, run_guarded_output, FfmpegProgressUpdate,
};
use crate::models::{
    AppState, CacheStats, FilmstripInfo, MediaKind, MediaProxyProgressEvent, PreparePlaybackAck,
};
use crate::paths::AppPaths;
use crate::win_native::JobGuard;

pub fn media_cache_key(path: &Path, size_bytes: u64, mtime_ms: u64) -> String {
    let canonical = path.to_string_lossy().to_ascii_lowercase();
    let mut hasher = Sha256::new();
    // v2: invalidates pre-Wave-7 alpha WebM proxies built without `-c:v libvpx-vp9` input decoder
    hasher.update(format!("{canonical}|{size_bytes}|{mtime_ms}|v2").as_bytes());
    let hex = format!("{:x}", hasher.finalize());
    hex[..16].to_string()
}

/// Adaptive GOP + CRF tuned from empirical benchmarks on 4634.mp4 (608x1080 10-bit AV1 61.7s -> 2.27s transcode).
pub fn adaptive_proxy_gop_crf(duration_sec: f64) -> (u32, u8) {
    if duration_sec <= 30.0 {
        (1, 24)
    } else if duration_sec <= 180.0 {
        (5, 22)
    } else {
        (10, 23)
    }
}

pub fn dense_filmstrip_count(duration_sec: f64) -> u32 {
    if duration_sec < 0.5 {
        let raw = (duration_sec * 16.0).ceil() as i64;
        return raw.clamp(4, 12) as u32;
    }
    let raw = (duration_sec / 2.0).ceil() as i64;
    raw.clamp(12, 40) as u32
}

fn unique_tmp_path(dst: &Path, ext: &str) -> PathBuf {
    let stem = dst
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("media");
    let uid = &Uuid::new_v4().simple().to_string()[..8];
    dst.with_file_name(format!("{stem}_{uid}.{ext}.tmp"))
}

fn emit_proxy_event(app: &AppHandle, evt: MediaProxyProgressEvent) {
    let _ = app.emit("media-proxy-progress", evt);
}

async fn read_image_dims(
    paths: &AppPaths,
    img_path: &Path,
    job_guard: Option<&Arc<JobGuard>>,
) -> Option<(u32, u32)> {
    probe_media(paths, img_path, MediaKind::Image, job_guard)
        .await
        .ok()
        .map(|p| (p.width, p.height))
}

async fn build_instant_keyframe_filmstrip(
    paths: &AppPaths,
    ffmpeg: &Path,
    src: &Path,
    dst: &Path,
    duration_sec: f64,
    job_guard: &Arc<JobGuard>,
) -> Result<FilmstripInfo, String> {
    if let Some(parent) = dst.parent() {
        let _ = tokio::fs::create_dir_all(parent).await;
    }

    let ffprobe = crate::ffmpeg::resolve_ffprobe(paths)?;
    let mut kf_cmd = ffmpeg_command_low_priority(&ffprobe);
    kf_cmd
        .args([
            "-v",
            "error",
            "-skip_frame",
            "nokey",
            "-select_streams",
            "v:0",
            "-show_entries",
            "frame=pts_time",
            "-of",
            "csv=p=0",
        ])
        .arg(src)
        .stdout(Stdio::piped())
        .stderr(Stdio::null());

    let kf_out = run_guarded_output(&mut kf_cmd, Some(job_guard))
        .await
        .map_err(|e| format!("Failed to probe keyframes: {e}"))?;

    let kf_count = String::from_utf8_lossy(&kf_out.stdout)
        .lines()
        .filter(|l| !l.trim().is_empty())
        .count() as u32;

    if kf_count < 2 {
        return Err("Too few keyframes for instant filmstrip".to_string());
    }

    // M2: Ensure tile count matches the exact number of selected keyframes (no black padding tiles!)
    let max_cols = kf_count.min(24);
    let step = (kf_count as f64 / max_cols as f64).ceil().max(1.0) as u32;
    let actual_cols = kf_count.div_ceil(step).max(1);
    let vf = if step > 1 {
        format!("select='not(mod(n\\,{step}))',scale=-2:96:flags=fast_bilinear,tile={actual_cols}x1")
    } else {
        format!("scale=-2:96:flags=fast_bilinear,tile={actual_cols}x1")
    };

    let tmp_dst = unique_tmp_path(dst, "jpg");
    let mut cmd = ffmpeg_command_low_priority(ffmpeg);
    cmd.args(["-y", "-skip_frame", "nokey", "-i"])
        .arg(src)
        .args([
            "-vsync",
            "vfr",
            "-vf",
            &vf,
            "-frames:v",
            "1",
            "-q:v",
            "6",
            "-f",
            "image2",
        ])
        .arg(&tmp_dst)
        .stdout(Stdio::null())
        .stderr(Stdio::piped());

    let out = run_guarded_output(&mut cmd, Some(job_guard))
        .await
        .map_err(|e| format!("Failed to build instant filmstrip: {e}"))?;

    if !out.status.success() || !tmp_dst.is_file() {
        let _ = tokio::fs::remove_file(&tmp_dst).await;
        return Err("Instant keyframe filmstrip failed".to_string());
    }
    if tokio::fs::rename(&tmp_dst, dst).await.is_err() {
        let _ = tokio::fs::remove_file(dst).await;
        tokio::fs::rename(&tmp_dst, dst)
            .await
            .map_err(|e| format!("Rename fast filmstrip failed: {e}"))?;
    }

    let (w, h) = read_image_dims(paths, dst, Some(job_guard))
        .await
        .unwrap_or((actual_cols * 54, 96));
    let tile_w = (w / actual_cols).max(1);
    Ok(FilmstripInfo {
        sprite_url: String::new(),
        cols: actual_cols,
        rows: 1,
        tile_w,
        tile_h: h.max(1),
        count: actual_cols,
        interval_sec: (duration_sec / actual_cols as f64).max(0.1),
    })
}

async fn build_dense_filmstrip(
    paths: &AppPaths,
    ffmpeg: &Path,
    video_path: &Path,
    dst: &Path,
    duration_sec: f64,
    job_guard: &Arc<JobGuard>,
) -> Result<FilmstripInfo, String> {
    if let Some(parent) = dst.parent() {
        let _ = tokio::fs::create_dir_all(parent).await;
    }
    // #22: Support sub-second clips cleanly + tpad clone prevents trailing black padding tiles
    let dur = duration_sec.max(0.05);
    let count = dense_filmstrip_count(dur);
    let fps_rate = (count as f64 * 1.005) / dur;
    let vf = format!(
        "fps={fps_rate:.5},tpad=stop_mode=clone:stop_duration=0.25,scale=-2:96:flags=fast_bilinear,tile={count}x1:padding=0"
    );
    let tmp_dst = unique_tmp_path(dst, "jpg");
    let mut cmd = ffmpeg_command_low_priority(ffmpeg);
    cmd.args(["-y", "-i"])
        .arg(video_path)
        .args(["-vf", &vf, "-frames:v", "1", "-q:v", "6", "-f", "image2"])
        .arg(&tmp_dst)
        .stdout(Stdio::null())
        .stderr(Stdio::piped());

    let out = run_guarded_output(&mut cmd, Some(job_guard))
        .await
        .map_err(|e| format!("Failed to build dense filmstrip: {e}"))?;

    if !out.status.success() || !tmp_dst.is_file() {
        let _ = tokio::fs::remove_file(&tmp_dst).await;
        let err = String::from_utf8_lossy(&out.stderr);
        return Err(format!("Dense filmstrip failed: {}", err.trim()));
    }
    if tokio::fs::rename(&tmp_dst, dst).await.is_err() {
        let _ = tokio::fs::remove_file(dst).await;
        tokio::fs::rename(&tmp_dst, dst)
            .await
            .map_err(|e| format!("Rename dense filmstrip failed: {e}"))?;
    }

    let (w, h) = read_image_dims(paths, dst, Some(job_guard))
        .await
        .unwrap_or((count * 54, 96));
    let tile_w = (w / count).max(1);
    Ok(FilmstripInfo {
        sprite_url: String::new(),
        cols: count,
        rows: 1,
        tile_w,
        tile_h: h.max(1),
        count,
        interval_sec: (dur / count as f64).max(0.05),
    })
}

#[allow(clippy::too_many_arguments)]
async fn build_scrub_proxy(
    app: &AppHandle,
    ffmpeg: &Path,
    src: &Path,
    dst: &Path,
    asset_id: &str,
    duration_sec: f64,
    codec: Option<&str>,
    has_alpha: bool,
    job_guard: &Arc<JobGuard>,
) -> Result<(), String> {
    if let Some(parent) = dst.parent() {
        let _ = tokio::fs::create_dir_all(parent).await;
    }

    let (gop, crf) = adaptive_proxy_gop_crf(duration_sec);
    let tmp_dst = unique_tmp_path(dst, if has_alpha { "webm" } else { "mp4" });

    // #6: Normalize non-square SAR and enforce strictly even dimensions so odd-sized sources never fail libx264/VP9
    let scale_filter =
        "scale='trunc(iw*sar/2)*2:ih',setsar=1,scale='if(gte(iw,ih),trunc(min(720,iw)/2)*2,-2)':'if(gte(iw,ih),-2,trunc(min(720,ih)/2)*2)':flags=bilinear";

    let mut cmd = ffmpeg_command_low_priority(ffmpeg);
    cmd.arg("-y");
    // Wave 7: Pass `-c:v libvpx-vp9` (or `libvpx`) BEFORE `-i` so WebM `alpha_mode=1` decodes alpha cleanly!
    if let Some(dec) = alpha_input_decoder(codec, has_alpha) {
        cmd.args(["-c:v", dec]);
    }
    cmd.arg("-i").arg(src).args([
        "-an",
        "-sn",
        "-dn",
        "-vf",
        scale_filter,
    ]);

    if has_alpha {
        // #6: Fast short-GOP transparent VP9 WebM scrub proxy preserves alpha for animated GIFs / duration-patched alpha WebMs
        cmd.args([
            "-c:v",
            "libvpx-vp9",
            "-b:v",
            "0",
            "-crf",
            "28",
            "-cpu-used",
            "5",
            "-row-mt",
            "1",
            "-g",
            &gop.max(5).to_string(),
            "-auto-alt-ref",
            "0",
            "-pix_fmt",
            "yuva420p",
            "-f",
            "webm",
        ]);
    } else {
        cmd.args([
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-tune",
            "fastdecode",
            "-crf",
            &crf.to_string(),
            "-g",
            &gop.to_string(),
            "-keyint_min",
            &gop.to_string(),
            "-sc_threshold",
            "0",
            "-bf",
            "0",
            "-pix_fmt",
            "yuv420p",
            "-movflags",
            "+faststart",
            "-f",
            "mp4",
        ]);
    }

    cmd.args(["-progress", "pipe:1", "-nostats"])
        .arg(&tmp_dst)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to spawn proxy encoder: {e}"))?;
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

    if let Some(so) = stdout {
        let mut lines = BufReader::new(so).lines();
        let mut acc = FfmpegProgressUpdate::default();
        let mut last_pct: f64 = -1.0;
        while let Ok(Some(line)) = lines.next_line().await {
            if parse_progress_line(&line, &mut acc) {
                if let Some(t) = acc.out_time_sec {
                    let frac = (t / duration_sec.max(0.1)).clamp(0.0, 1.0);
                    let pct = (10.0 + frac * 78.0).min(88.0);
                    if (pct - last_pct).abs() >= 2.0 || acc.finished {
                        last_pct = pct;
                        emit_proxy_event(
                            app,
                            MediaProxyProgressEvent {
                                asset_id: asset_id.to_string(),
                                stage: "proxy".to_string(),
                                pct,
                                proxy_url: None,
                                filmstrip: None,
                                thumb_url: None,
                                error: None,
                            },
                        );
                    }
                }
            }
        }
    }

    let status = child
        .wait()
        .await
        .map_err(|e| format!("Proxy process wait failed: {e}"))?;
    if let Some(p) = pid {
        job_guard.release_pid(p);
    }
    let err_log = stderr_task.await.unwrap_or_default();

    if !status.success() || !tmp_dst.is_file() {
        let _ = tokio::fs::remove_file(&tmp_dst).await;
        let tail: String = err_log
            .lines()
            .rev()
            .take(5)
            .collect::<Vec<_>>()
            .into_iter()
            .rev()
            .collect::<Vec<_>>()
            .join(" | ");
        return Err(format!("Proxy build failed: {tail}"));
    }

    if tokio::fs::rename(&tmp_dst, dst).await.is_err() {
        let _ = tokio::fs::remove_file(dst).await;
        tokio::fs::rename(&tmp_dst, dst)
            .await
            .map_err(|e| format!("Failed to finalize proxy file: {e}"))?;
    }
    Ok(())
}

pub async fn prepare_video_playback(
    app: AppHandle,
    state: &AppState,
    asset_id: String,
) -> Result<PreparePlaybackAck, String> {
    let asset = state
        .assets
        .read()
        .ok()
        .and_then(|map| map.get(&asset_id).cloned())
        .ok_or_else(|| format!("Unknown media asset: {asset_id}"))?;

    if asset.kind != MediaKind::Video {
        return Ok(PreparePlaybackAck {
            asset_id,
            status: "ready".to_string(),
            proxy_url: Some(asset.src_url),
            filmstrip: None,
            thumb_url: asset.thumb_url,
        });
    }

    let src_path = PathBuf::from(&asset.path);
    let duration_sec = asset.duration_sec.unwrap_or(3.0).max(0.05);
    let cache_key = media_cache_key(&src_path, asset.size_bytes, asset.mtime_ms);
    let proxy_ext = if asset.has_alpha { "webm" } else { "mp4" };
    let proxy_mime = if asset.has_alpha { "video/webm" } else { "video/mp4" };
    let proxy_path = state.paths.proxies_dir().join(format!("{cache_key}.{proxy_ext}"));
    let strip_path = state.paths.thumbs_dir().join(format!("{cache_key}_strip.jpg"));
    let fast_strip_path = state.paths.thumbs_dir().join(format!("{cache_key}_fast.jpg"));
    let poster_path = state.paths.thumbs_dir().join(format!("{cache_key}_poster.jpg"));

    let have_proxy = !asset.needs_proxy || proxy_path.is_file();
    let have_strip = strip_path.is_file();
    let have_poster = asset.thumb_url.is_some() || poster_path.is_file();

    let warm_thumb_url = asset.thumb_url.clone().or_else(|| {
        if poster_path.is_file() {
            let tid = format!("{asset_id}_thumb");
            Some(
                state
                    .media_server
                    .register_file(&tid, poster_path.clone(), "image/jpeg"),
            )
        } else {
            None
        }
    });

    let warm_proxy_url = if !asset.needs_proxy {
        Some(asset.src_url.clone())
    } else if proxy_path.is_file() {
        let pid = format!("{asset_id}_proxy");
        Some(
            state
                .media_server
                .register_file(&pid, proxy_path.clone(), proxy_mime),
        )
    } else {
        None
    };

    let warm_strip = if have_strip {
        let count = dense_filmstrip_count(duration_sec);
        let (w, h) = read_image_dims(&state.paths, &strip_path, Some(&state.job_guard))
            .await
            .unwrap_or((count * 54, 96));
        let sid = format!("{asset_id}_strip");
        let url = state
            .media_server
            .register_file(&sid, strip_path.clone(), "image/jpeg");
        Some(FilmstripInfo {
            sprite_url: url,
            cols: count,
            rows: 1,
            tile_w: (w / count).max(1),
            tile_h: h.max(1),
            count,
            interval_sec: (duration_sec / count as f64).max(0.05),
        })
    } else {
        None
    };

    if have_proxy && have_strip && have_poster {
        if let Ok(mut map) = state.assets.write() {
            if let Some(a) = map.get_mut(&asset_id) {
                a.proxy_url = warm_proxy_url.clone();
                if a.thumb_url.is_none() {
                    a.thumb_url = warm_thumb_url.clone();
                }
            }
        }
        return Ok(PreparePlaybackAck {
            asset_id,
            status: "ready".to_string(),
            proxy_url: warm_proxy_url,
            filmstrip: warm_strip,
            thumb_url: warm_thumb_url,
        });
    }

    // H4: Deduplicate concurrent builds for the exact same cache_key
    {
        if let Ok(mut in_flight) = state.in_flight_proxies.lock() {
            if !in_flight.insert(cache_key.clone()) {
                return Ok(PreparePlaybackAck {
                    asset_id,
                    status: "building".to_string(),
                    proxy_url: warm_proxy_url,
                    filmstrip: warm_strip,
                    thumb_url: warm_thumb_url,
                });
            }
        }
    }

    let paths = state.paths.clone();
    let media_server = state.media_server.clone();
    let job_guard = state.job_guard.clone();
    let max_proxy_mb = state
        .settings
        .read()
        .map(|s| s.max_proxy_cache_mb)
        .unwrap_or(1536);
    let max_age_days = state
        .settings
        .read()
        .map(|s| s.max_proxy_age_days)
        .unwrap_or(14);
    let needs_proxy = asset.needs_proxy;
    let has_alpha = asset.has_alpha;
    let codec_bg = asset.codec.clone();
    let src_url = asset.src_url.clone();
    let aid_bg = asset_id.clone();
    let app_bg = app.clone();
    let warm_proxy_url_bg = warm_proxy_url.clone();
    let mut current_thumb_url = warm_thumb_url.clone();
    let key_bg = cache_key.clone();

    tokio::spawn(async move {
        struct InFlightGuard {
            app: AppHandle,
            key: String,
        }
        impl Drop for InFlightGuard {
            fn drop(&mut self) {
                if let Some(st) = self.app.try_state::<AppState>() {
                    if let Ok(mut set) = st.in_flight_proxies.lock() {
                        set.remove(&self.key);
                    }
                }
            }
        }
        let _flight_guard = InFlightGuard {
            app: app_bg.clone(),
            key: key_bg,
        };

        let Ok(ffmpeg) = resolve_ffmpeg(&paths) else {
            emit_proxy_event(
                &app_bg,
                MediaProxyProgressEvent {
                    asset_id: aid_bg,
                    stage: "error".to_string(),
                    pct: 0.0,
                    proxy_url: None,
                    filmstrip: None,
                    thumb_url: None,
                    error: Some("FFmpeg binary not found".to_string()),
                },
            );
            return;
        };

        // #19: Regenerate missing video poster thumbnail (e.g. for freshly loaded portable projects)
        if !poster_path.is_file() {
            let seek_t = (duration_sec * 0.1).min(1.0);
            if extract_single_thumbnail(&ffmpeg, &src_path, &poster_path, seek_t, 240, Some(&job_guard))
                .await
                .is_ok()
            {
                let tid = format!("{aid_bg}_thumb");
                let turl = media_server.register_file(&tid, poster_path.clone(), "image/jpeg");
                current_thumb_url = Some(turl.clone());
                if let Some(st) = app_bg.try_state::<AppState>() {
                    if let Ok(mut map) = st.assets.write() {
                        if let Some(a) = map.get_mut(&aid_bg) {
                            a.thumb_url = Some(turl);
                        }
                    }
                }
            }
        }

        // Stage 1: Instant keyframe filmstrip (~135ms) while proxy builds
        if !strip_path.is_file() {
            if let Ok(mut info) = build_instant_keyframe_filmstrip(
                &paths,
                &ffmpeg,
                &src_path,
                &fast_strip_path,
                duration_sec,
                &job_guard,
            )
            .await
            {
                let fid = format!("{aid_bg}_faststrip");
                info.sprite_url =
                    media_server.register_file(&fid, fast_strip_path.clone(), "image/jpeg");
                emit_proxy_event(
                    &app_bg,
                    MediaProxyProgressEvent {
                        asset_id: aid_bg.clone(),
                        stage: "filmstrip".to_string(),
                        pct: 10.0,
                        proxy_url: warm_proxy_url_bg.clone(),
                        filmstrip: Some(info),
                        thumb_url: current_thumb_url.clone(),
                        error: None,
                    },
                );
            }
        }

        // Stage 2: Adaptive scrub proxy (H.264 MP4 or transparent VP9 WebM for alpha GIFs/WebMs)
        let final_video_path = if needs_proxy {
            if !proxy_path.is_file() {
                if let Err(err) = build_scrub_proxy(
                    &app_bg,
                    &ffmpeg,
                    &src_path,
                    &proxy_path,
                    &aid_bg,
                    duration_sec,
                    codec_bg.as_deref(),
                    has_alpha,
                    &job_guard,
                )
                .await
                {
                    emit_proxy_event(
                        &app_bg,
                        MediaProxyProgressEvent {
                            asset_id: aid_bg,
                            stage: "error".to_string(),
                            pct: 0.0,
                            proxy_url: Some(src_url),
                            filmstrip: None,
                            thumb_url: current_thumb_url.clone(),
                            error: Some(err),
                        },
                    );
                    return;
                }
            }
            proxy_path.clone()
        } else {
            src_path.clone()
        };

        let final_proxy_url = if needs_proxy {
            let pid = format!("{aid_bg}_proxy");
            media_server.register_file(&pid, final_video_path.clone(), proxy_mime)
        } else {
            src_url
        };

        if let Some(st) = app_bg.try_state::<AppState>() {
            if let Ok(mut map) = st.assets.write() {
                if let Some(a) = map.get_mut(&aid_bg) {
                    a.proxy_url = Some(final_proxy_url.clone());
                }
            }
        }

        emit_proxy_event(
            &app_bg,
            MediaProxyProgressEvent {
                asset_id: aid_bg.clone(),
                stage: "filmstrip".to_string(),
                pct: 90.0,
                proxy_url: Some(final_proxy_url.clone()),
                filmstrip: None,
                thumb_url: current_thumb_url.clone(),
                error: None,
            },
        );

        // Stage 3: Dense filmstrip from fast proxy
        let final_strip = if strip_path.is_file() {
            let count = dense_filmstrip_count(duration_sec);
            let (w, h) = read_image_dims(&paths, &strip_path, Some(&job_guard))
                .await
                .unwrap_or((count * 54, 96));
            let sid = format!("{aid_bg}_strip");
            Some(FilmstripInfo {
                sprite_url: media_server.register_file(&sid, strip_path.clone(), "image/jpeg"),
                cols: count,
                rows: 1,
                tile_w: (w / count).max(1),
                tile_h: h.max(1),
                count,
                interval_sec: (duration_sec / count as f64).max(0.05),
            })
        } else {
            match build_dense_filmstrip(
                &paths,
                &ffmpeg,
                &final_video_path,
                &strip_path,
                duration_sec,
                &job_guard,
            )
            .await
            {
                Ok(mut info) => {
                    let sid = format!("{aid_bg}_strip");
                    info.sprite_url =
                        media_server.register_file(&sid, strip_path.clone(), "image/jpeg");
                    Some(info)
                }
                Err(_) => None,
            }
        };

        emit_proxy_event(
            &app_bg,
            MediaProxyProgressEvent {
                asset_id: aid_bg,
                stage: "ready".to_string(),
                pct: 100.0,
                proxy_url: Some(final_proxy_url),
                filmstrip: final_strip,
                thumb_url: current_thumb_url,
                error: None,
            },
        );

        let _ = tokio::task::spawn_blocking(move || {
            prune_media_cache(&paths, max_proxy_mb * 1024 * 1024, max_age_days)
        })
        .await;
    });

    Ok(PreparePlaybackAck {
        asset_id,
        status: "building".to_string(),
        proxy_url: warm_proxy_url,
        filmstrip: warm_strip,
        thumb_url: warm_thumb_url,
    })
}

pub async fn extract_exact_frame(
    state: &AppState,
    asset_id: String,
    time_sec: f64,
) -> Result<String, String> {
    let asset = state
        .assets
        .read()
        .ok()
        .and_then(|map| map.get(&asset_id).cloned())
        .ok_or_else(|| format!("Unknown asset: {asset_id}"))?;

    let ffmpeg = resolve_ffmpeg(&state.paths)?;
    let src_path = PathBuf::from(&asset.path);
    let cache_key = media_cache_key(&src_path, asset.size_bytes, asset.mtime_ms);
    let proxy_ext = if asset.has_alpha { "webm" } else { "mp4" };
    let proxy_path = state.paths.proxies_dir().join(format!("{cache_key}.{proxy_ext}"));
    let input = if proxy_path.is_file() {
        proxy_path
    } else {
        src_path
    };

    let tmp_jpg = state
        .paths
        .temp_dir()
        .join(format!("frame_{}.jpg", Uuid::new_v4().simple()));
    let clamped_t = time_sec.max(0.0);
    extract_single_thumbnail(
        &ffmpeg,
        &input,
        &tmp_jpg,
        clamped_t,
        540,
        Some(&state.job_guard),
    )
    .await?;

    let bytes = tokio::fs::read(&tmp_jpg)
        .await
        .map_err(|e| format!("Failed to read extracted frame: {e}"))?;
    let _ = tokio::fs::remove_file(&tmp_jpg).await;

    let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
    Ok(format!("data:image/jpeg;base64,{b64}"))
}

fn prune_dir_lru(dir: &Path, max_bytes: u64, max_age: Option<Duration>) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    let now = SystemTime::now();
    let mut files: Vec<(PathBuf, u64, SystemTime)> = Vec::new();

    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        if path
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.eq_ignore_ascii_case("tmp"))
            .unwrap_or(false)
        {
            let _ = std::fs::remove_file(&path);
            continue;
        }

        let Ok(meta) = entry.metadata() else {
            continue;
        };
        let modified = meta.modified().unwrap_or(SystemTime::UNIX_EPOCH);
        if let Some(limit) = max_age {
            if let Ok(age) = now.duration_since(modified) {
                if age > limit {
                    let _ = std::fs::remove_file(&path);
                    continue;
                }
            }
        }
        files.push((path, meta.len(), modified));
    }

    let mut total: u64 = files.iter().map(|(_, sz, _)| *sz).sum();
    if total <= max_bytes {
        return;
    }

    files.sort_by_key(|(_, _, t)| *t);
    for (path, sz, _) in files {
        if total <= max_bytes {
            break;
        }
        if std::fs::remove_file(&path).is_ok() {
            total = total.saturating_sub(sz);
        }
    }
}

pub fn prune_media_cache(paths: &AppPaths, max_proxy_bytes: u64, max_age_days: u64) -> CacheStats {
    let max_age = if max_age_days > 0 {
        Some(Duration::from_secs(max_age_days * 86_400))
    } else {
        None
    };
    prune_dir_lru(&paths.proxies_dir(), max_proxy_bytes, max_age);
    prune_dir_lru(&paths.thumbs_dir(), 150 * 1024 * 1024, max_age);
    paths.cache_stats()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_media_cache_key_deterministic() {
        let k1 = media_cache_key(Path::new("C:\\Videos\\Clip.mp4"), 4_930_425, 1700000000);
        let k2 = media_cache_key(Path::new("c:\\videos\\clip.mp4"), 4_930_425, 1700000000);
        let k3 = media_cache_key(Path::new("C:\\Videos\\Clip.mp4"), 4_930_426, 1700000000);
        assert_eq!(k1.len(), 16);
        assert_eq!(k1, k2);
        assert_ne!(k1, k3);
    }

    #[test]
    fn test_adaptive_proxy_gop_crf() {
        assert_eq!(adaptive_proxy_gop_crf(12.0), (1, 24));
        assert_eq!(adaptive_proxy_gop_crf(61.7), (5, 22));
        assert_eq!(adaptive_proxy_gop_crf(300.0), (10, 23));
    }

    #[test]
    fn test_prune_dir_lru() {
        let dir = std::env::temp_dir().join(format!("stickbox_lru_{}", Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let f1 = dir.join("old.mp4");
        let f2 = dir.join("new.mp4");
        let f_tmp = dir.join("orphan.mp4.tmp");
        std::fs::write(&f1, vec![1u8; 1000]).unwrap();
        std::thread::sleep(Duration::from_millis(25));
        std::fs::write(&f2, vec![2u8; 1000]).unwrap();
        std::fs::write(&f_tmp, vec![3u8; 500]).unwrap();

        prune_dir_lru(&dir, 1200, None);
        assert!(!f_tmp.exists());
        assert!(!f1.exists());
        assert!(f2.exists());

        let _ = std::fs::remove_dir_all(&dir);
    }
}
