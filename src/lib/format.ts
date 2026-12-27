import {
  TELEGRAM_MAX_BYTES,
  TELEGRAM_SAFE_CAP_BYTES,
  type ExportConfig,
  type Layer,
  type MediaAsset,
} from '../types';

export function isMultiVideoLayers(layers: readonly Layer[]): boolean {
  let count = 0;
  for (const l of layers) {
    if (l.type === 'video') {
      count += 1;
      if (count > 1) return true;
    }
  }
  return false;
}

export function getTimelineMaxSec(
  layers: readonly Layer[],
  activeVideoAsset: MediaAsset | null,
  durationSec: number,
): number {
  const safeDur = Math.max(0.5, Number.isFinite(durationSec) ? durationSec : 3.0);
  const vidDur = activeVideoAsset?.durationSec ?? 0;
  if (isMultiVideoLayers(layers)) {
    return Math.max(safeDur, vidDur);
  }
  return vidDur > 0 ? vidDur : safeDur;
}

export function clamp(value: number, min: number, max: number): number {
  if (Number.isNaN(value)) return min;
  return Math.max(min, Math.min(max, value));
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kib = bytes / 1024;
  if (kib < 1024) return `${kib.toFixed(kib >= 100 ? 1 : 2)} KiB`;
  const mib = kib / 1024;
  if (mib < 1024) return `${mib.toFixed(mib >= 100 ? 1 : 2)} MiB`;
  return `${(mib / 1024).toFixed(2)} GiB`;
}

export function formatKiB(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0.0 KiB';
  return `${(bytes / 1024).toFixed(1)} KiB`;
}

export function formatTimecode(sec: number, fps = 30): string {
  const safe = Math.max(0, Number.isFinite(sec) ? sec : 0);
  const mins = Math.floor(safe / 60);
  const secs = Math.floor(safe % 60);
  const frac = safe - Math.floor(safe);
  const frames = Math.min(Math.max(1, Math.round(fps)) - 1, Math.floor(frac * fps));
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(frames).padStart(2, '0')}`;
}

export function formatDurationShort(sec: number): string {
  const safe = Math.max(0, Number.isFinite(sec) ? sec : 0);
  if (safe < 60) return `${safe.toFixed(safe < 10 ? 2 : 1)}s`;
  const mins = Math.floor(safe / 60);
  const rem = Math.floor(safe % 60);
  return `${mins}:${String(rem).padStart(2, '0')}`;
}

export function formatRelativeTime(timestampMs: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - timestampMs) / 1000));
  if (diffSec < 60) return 'Just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 30) return `${diffDay}d ago`;
  return new Date(timestampMs).toLocaleDateString();
}

const RTL_CHAR_RE = /[\u0590-\u05FF\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;

export function detectTextDirection(text: string): 'rtl' | 'ltr' {
  for (const ch of text) {
    if (RTL_CHAR_RE.test(ch)) return 'rtl';
    if (/[A-Za-z]/.test(ch)) return 'ltr';
  }
  return 'ltr';
}

export function resolveTextDirection(text: string, mode: 'auto' | 'ltr' | 'rtl'): 'rtl' | 'ltr' {
  if (mode === 'rtl') return 'rtl';
  if (mode === 'ltr') return 'ltr';
  return detectTextDirection(text);
}

export function sanitizeBaseName(name: string): string {
  const stem = name.replace(/\.[^.]+$/, '');
  const clean = stem
    .replace(/[<>:"/\\|?*\u0000-\u001F]/g, '_')
    .replace(/\s+/g, ' ')
    .trim();
  return clean || 'sticker';
}

export interface QualityBudgetEstimate {
  estKbps: number;
  estFps: number;
  estBytes: number;
  tier: 'crisp' | 'balanced' | 'tight' | 'over';
  tierLabel: string;
  fillPct: number; // 0..100 visual meter fill
  hint: string;
}

/**
 * Estimates target bitrate, proactive Auto-FPS, and quality tier for Telegram's 256 KiB cap.
 * Mirrors Rust vp9_encoder.rs proactive FPS ladder (30 -> 24 -> 20 -> 15 -> 12 -> 10).
 */
export function estimateQualityBudget(
  durationSec: number,
  config: ExportConfig,
  hasAlpha: boolean,
  hasVideo: boolean,
): QualityBudgetEstimate {
  const dur = Math.max(0.5, durationSec);

  if (config.mode === 'manual') {
    const kbps = Math.max(20, config.manualBitrateKbps);
    const estBytes = Math.round(((kbps * 1000) / 8) * dur + 4096);
    const over = estBytes > TELEGRAM_MAX_BYTES;
    const tight = !over && estBytes > TELEGRAM_SAFE_CAP_BYTES * 0.94;
    return {
      estKbps: kbps,
      estFps: config.manualFps,
      estBytes,
      tier: over ? 'over' : tight ? 'tight' : 'crisp',
      tierLabel: over ? 'Over 256 KiB!' : tight ? 'Near Cap' : 'Manual',
      fillPct: clamp((estBytes / TELEGRAM_MAX_BYTES) * 100, 4, 100),
      hint: over
        ? `~${formatKiB(estBytes)} exceeds Telegram 256 KiB cap`
        : `Manual ${kbps} kbps · ${config.manualFps} fps`,
    };
  }

  // Bi-directional Auto-Fit mode: targets ~252.5 KiB (safe cap 255.4 KiB)
  // Thresholds aligned 1:1 with Rust vp9_encoder.rs choose_initial_fps
  const overheadBytes = hasAlpha ? 7200 : 4800;
  const usableBytes = Math.max(16_000, config.targetMaxBytes - overheadBytes);
  const estKbps = Math.round((usableBytes * 8) / dur / 1000);
  const alphaPenalty = hasAlpha ? 0.85 : 1.0;
  const effectiveKbps = estKbps * alphaPenalty;

  let estFps = 30;
  if (!hasVideo) {
    estFps = 10; // zero-video static/overlay fast path matches vp9_encoder.rs
  } else if (dur <= 4.0 || effectiveKbps >= 420) {
    estFps = 30;
  } else if (dur <= 7.0 || effectiveKbps >= 280) {
    estFps = 24;
  } else if (dur <= 11.0 || effectiveKbps >= 185) {
    estFps = 20;
  } else if (dur <= 16.0 || effectiveKbps >= 125) {
    estFps = 15;
  } else if (dur <= 24.0 || effectiveKbps >= 85) {
    estFps = 12;
  } else {
    estFps = 10;
  }

  let tier: QualityBudgetEstimate['tier'] = 'crisp';
  let tierLabel = 'Crisp';
  if (!hasVideo || effectiveKbps >= 420) {
    tier = 'crisp';
    tierLabel = 'Crisp';
  } else if (effectiveKbps >= 185) {
    tier = 'balanced';
    tierLabel = 'Balanced';
  } else {
    tier = 'tight';
    tierLabel = 'Compact';
  }

  const qualityScorePct = !hasVideo
    ? 96
    : clamp(Math.round((Math.log2(Math.max(24, effectiveKbps) / 24) / Math.log2(900 / 24)) * 100), 12, 100);

  return {
    estKbps,
    estFps,
    estBytes: config.targetMaxBytes,
    tier,
    tierLabel,
    fillPct: qualityScorePct,
    hint: hasVideo
      ? `~${estKbps} kbps · Auto ${estFps} fps${hasAlpha ? ' · Alpha' : ''}`
      : `Transparent Vector/Text · ${estFps} fps · ~20–80 KiB`,
  };
}
