import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type WheelEvent as ReactWheelEvent,
} from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Film,
  Layers,
  Pause,
  Play,
  RotateCcw,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { clamp, formatTimecode } from '../lib/format';
import { useEditor, type EditorSnapshot } from '../lib/store';
import { StudioStepper } from './StudioStepper';
import type { Layer } from '../types';

const LABEL_COL_W = 132;

const TIMELINE_STYLES = `
.sb-tl {
  display: flex;
  flex-direction: column;
  background: var(--bg-panel, #E8E4D9);
  color: var(--ink, #2D2D2D);
  user-select: none;
  min-height: 176px;
  max-height: 320px;
  font-family: var(--font-sans, 'Segoe UI Variable', 'Segoe UI', system-ui, sans-serif);
}
.sb-tl-bar {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 5px 10px;
  border-bottom: 1px solid var(--border-hair, #C8C2B4);
  background: var(--bg-panel, #E8E4D9);
  flex-wrap: nowrap;
  overflow: hidden;
  flex-shrink: 0;
}
.sb-tl-group {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}
.sb-tl-divider {
  width: 1px;
  height: 20px;
  background: var(--border-hair, #C8C2B4);
  flex-shrink: 0;
  margin: 0 1px;
}
.sb-tl-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  height: 26px;
  padding: 0 8px;
  border: 2px solid var(--border-ink, #2D2D2D);
  border-radius: var(--r-sm, 4px);
  background: var(--bg-surface, #FFFFFF);
  color: var(--ink-strong, #1A1A1A);
  font-size: 10.5px;
  font-weight: 800;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  cursor: pointer;
  box-shadow: 0 2px 0 var(--border-ink, #2D2D2D);
  transition: transform 60ms ease, box-shadow 60ms ease, background 100ms ease;
  white-space: nowrap;
  flex-shrink: 0;
}
.sb-tl-btn:hover:not(:disabled) {
  background: var(--bg-hover, #E2DDD0);
  color: var(--ink-strong, #1A1A1A);
}
.sb-tl-btn:active:not(:disabled) {
  transform: translateY(1px);
  box-shadow: 0 1px 0 var(--border-ink, #2D2D2D);
}
.sb-tl-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.sb-tl-btn.playing {
  background: var(--accent, #D32F2F);
  border-color: var(--border-ink, #2D2D2D);
  color: #FFFFFF;
}
.sb-tl-btn.playing:hover:not(:disabled) {
  background: var(--accent-hover, #B71C1C);
  border-color: var(--border-ink, #2D2D2D);
  color: #FFFFFF;
}
.sb-tl-btn.active {
  background: var(--ink, #2D2D2D);
  color: #FFFFFF;
}
.sb-tl-btn.active:hover:not(:disabled) {
  background: var(--ink-strong, #1A1A1A);
  color: #FFFFFF;
}
.sb-tl-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 1px;
  height: 26px;
  min-width: 26px;
  padding: 0 5px;
  border: 1.5px solid var(--border-ink, #2D2D2D);
  border-radius: var(--r-sm, 4px);
  background: var(--bg-surface, #FFFFFF);
  color: var(--ink, #2D2D2D);
  font-size: 10.5px;
  font-weight: 700;
  cursor: pointer;
  white-space: nowrap;
  flex-shrink: 0;
}
.sb-tl-icon-btn:hover:not(:disabled) {
  background: var(--bg-hover, #E2DDD0);
  color: var(--ink-strong, #1A1A1A);
}
.sb-tl-icon-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}
.sb-tl-shuttle {
  display: inline-flex;
  align-items: center;
  height: 26px;
  border: 1.5px solid var(--border-hair, #C8C2B4);
  border-radius: var(--r-sm, 4px);
  background: var(--bg-panel-deep, #DFD9CA);
  overflow: hidden;
  padding: 1px;
  gap: 1px;
  flex-shrink: 0;
}
.sb-tl-shuttle-btn {
  border: none;
  background: transparent;
  color: var(--ink-muted, #635F56);
  font-family: var(--font-mono, monospace);
  font-size: 10.5px;
  font-weight: 700;
  padding: 0 5px;
  height: 20px;
  border-radius: 3px;
  cursor: pointer;
  white-space: nowrap;
  flex-shrink: 0;
}
.sb-tl-shuttle-btn:hover {
  background: rgba(45,45,45,0.10);
  color: var(--ink-strong, #1A1A1A);
}
.sb-tl-shuttle-btn.on {
  background: var(--ink, #2D2D2D);
  color: #FFFFFF;
}
.sb-tl-shuttle-btn.on:hover {
  background: var(--ink-strong, #1A1A1A);
  color: #FFFFFF;
}
.sb-tl-tc {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 26px;
  padding: 0 7px;
  border-radius: var(--r-sm, 4px);
  background: var(--bg-surface, #FFFFFF);
  border: 1.5px solid var(--border-hair, #C8C2B4);
  font-family: var(--font-mono, monospace);
  font-variant-numeric: tabular-nums;
  font-size: 11.5px;
  font-weight: 700;
  color: var(--ink-strong, #1A1A1A);
  white-space: nowrap;
  flex-shrink: 0;
}
.sb-tl-tc-total {
  color: var(--ink-muted, #635F56);
  font-weight: 600;
  font-size: 11px;
  white-space: nowrap;
}
.sb-tl-field {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}
.sb-tl-field-lbl {
  font-size: 10.5px;
  font-weight: 700;
  color: var(--ink-muted, #635F56);
  white-space: nowrap;
}
.sb-tl-zoom-wrap {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  margin-left: auto;
  flex-shrink: 0;
}
input[type='range'].studio-range.sb-tl-zoom-range {
  width: 56px;
  flex: 0 0 56px;
  accent-color: var(--ink, #2D2D2D);
  cursor: pointer;
}
@media (max-width: 1220px) {
  .sb-tl-bar {
    gap: 4px;
    padding: 5px 7px;
  }
  .sb-tl-divider {
    display: none;
  }
  .sb-tl-btn {
    padding: 0 6px;
    gap: 4px;
    font-size: 10px;
  }
  .sb-tl-tc {
    padding: 0 5px;
    font-size: 11px;
  }
  .sb-tl-shuttle-btn {
    padding: 0 4px;
    font-size: 10px;
  }
  input[type='range'].studio-range.sb-tl-zoom-range {
    width: 42px;
    flex: 0 0 42px;
  }
}
.sb-tl-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 16px;
  height: 16px;
  padding: 0 4px;
  border-radius: 999px;
  background: var(--accent, #D32F2F);
  color: #FFFFFF;
  font-size: 10px;
  font-weight: 800;
}
.sb-tl-body {
  display: flex;
  flex: 1 1 auto;
  min-height: 0;
  overflow: hidden;
  background: var(--bg-paper, #F3F0E8);
}
.sb-tl-labels {
  width: ${LABEL_COL_W}px;
  flex-shrink: 0;
  border-right: 1px solid var(--border-hair, #C8C2B4);
  background: var(--bg-panel, #E8E4D9);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.sb-tl-label-ruler {
  height: 26px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 8px;
  border-bottom: 1px solid var(--border-hair, #C8C2B4);
  background: var(--bg-panel-deep, #DFD9CA);
  font-size: 10px;
  font-weight: 900;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--ink-muted, #635F56);
  flex-shrink: 0;
}
.sb-tl-label-video {
  height: 68px;
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 2px;
  padding: 0 8px;
  border-bottom: 1px solid var(--border-hair, #C8C2B4);
  flex-shrink: 0;
}
.sb-tl-label-row {
  height: 28px;
  display: flex;
  align-items: center;
  gap: 5px;
  padding: 0 8px;
  border-bottom: 1px solid var(--border-soft, #DCD6C8);
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
  flex-shrink: 0;
  overflow: hidden;
}
.sb-tl-label-row:hover {
  background: var(--bg-hover, #E2DDD0);
}
.sb-tl-label-row.selected {
  background: var(--bg-surface, #FFFFFF);
  color: var(--selection, #1976D2);
  font-weight: 700;
}
.sb-tl-scroll {
  flex: 1 1 auto;
  overflow-x: auto;
  overflow-y: auto;
  position: relative;
  min-width: 0;
}
.sb-tl-canvas {
  position: relative;
  min-height: 100%;
}
.sb-tl-ruler {
  position: sticky;
  top: 0;
  z-index: 6;
  height: 26px;
  background: var(--bg-panel-deep, #DFD9CA);
  border-bottom: 2px solid var(--border-ink, #2D2D2D);
  cursor: ew-resize;
}
.sb-tl-tick {
  position: absolute;
  bottom: 0;
  width: 1px;
  background: var(--ink, #2D2D2D);
  pointer-events: none;
}
.sb-tl-tick.major {
  height: 10px;
  width: 1.5px;
}
.sb-tl-tick.minor {
  height: 5px;
  opacity: 0.55;
}
.sb-tl-tick-lbl {
  position: absolute;
  top: 2px;
  transform: translateX(-50%);
  font-family: var(--font-mono, monospace);
  font-variant-numeric: tabular-nums;
  font-size: 10px;
  font-weight: 700;
  color: var(--ink-muted, #635F56);
  pointer-events: none;
  white-space: nowrap;
}
.sb-tl-video-track {
  position: relative;
  height: 68px;
  border-bottom: 1px solid var(--border-hair, #C8C2B4);
  background: #DFD9CA;
  overflow: hidden;
  cursor: pointer;
}
.sb-tl-filmstrip {
  position: absolute;
  inset: 0;
  display: flex;
  pointer-events: none;
}
.sb-tl-film-cell {
  flex: 1 1 0;
  height: 100%;
  background-repeat: no-repeat;
  border-right: 1px solid rgba(45,45,45,0.12);
}
.sb-tl-empty-track {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background-image:
    linear-gradient(45deg, #EAE6DC 25%, transparent 25%),
    linear-gradient(-45deg, #EAE6DC 25%, transparent 25%),
    linear-gradient(45deg, transparent 75%, #EAE6DC 75%),
    linear-gradient(-45deg, transparent 75%, #EAE6DC 75%);
  background-size: 16px 16px;
  background-position: 0 0, 0 8px, 8px -8px, -8px 0;
  background-color: #F7F5EE;
  pointer-events: none;
}
.sb-tl-dim {
  position: absolute;
  top: 0;
  bottom: 0;
  background: rgba(30, 27, 22, 0.42);
  pointer-events: none;
  z-index: 2;
}
.sb-tl-trim {
  position: absolute;
  top: 2px;
  bottom: 2px;
  border: 2px solid var(--accent, #D32F2F);
  border-radius: 4px;
  background: rgba(211, 47, 47, 0.10);
  box-shadow: inset 0 0 0 1px rgba(255,255,255,0.35);
  z-index: 3;
  cursor: grab;
  display: flex;
  align-items: flex-start;
  justify-content: center;
}
.sb-tl-trim:active {
  cursor: grabbing;
}
.sb-tl-trim-pill {
  margin-top: 3px;
  padding: 1px 6px;
  border-radius: 3px;
  background: rgba(45, 45, 45, 0.84);
  color: #FFFFFF;
  font-family: var(--font-mono, monospace);
  font-size: 10px;
  font-weight: 700;
  pointer-events: none;
  white-space: nowrap;
}
.sb-tl-handle {
  position: absolute;
  top: -2px;
  bottom: -2px;
  width: 11px;
  background: var(--accent, #D32F2F);
  cursor: ew-resize;
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 4;
}
.sb-tl-handle.left {
  left: -2px;
  border-radius: 4px 0 0 4px;
}
.sb-tl-handle.right {
  right: -2px;
  border-radius: 0 4px 4px 0;
}
.sb-tl-handle::after {
  content: '';
  width: 2px;
  height: 18px;
  border-radius: 1px;
  background: rgba(255,255,255,0.88);
}
.sb-tl-layer-track {
  position: relative;
  height: 28px;
  border-bottom: 1px solid var(--border-soft, #DCD6C8);
  background: var(--bg-paper, #F3F0E8);
}
.sb-tl-layer-bar {
  position: absolute;
  top: 4px;
  bottom: 4px;
  border-radius: 4px;
  border: 1.5px solid var(--border-ink, #2D2D2D);
  background: var(--bg-surface, #FFFFFF);
  display: flex;
  align-items: center;
  padding: 0 8px;
  font-size: 10px;
  font-weight: 700;
  color: var(--ink, #2D2D2D);
  cursor: grab;
  overflow: hidden;
  white-space: nowrap;
  z-index: 3;
}
.sb-tl-layer-bar.selected {
  border-color: var(--selection, #1976D2);
  background: rgba(25, 118, 210, 0.14);
}
.sb-tl-layer-bar.type-text { background: #FFF3D6; }
.sb-tl-layer-bar.type-shape { background: #FDE2E2; }
.sb-tl-layer-bar.type-freehand { background: #E3F2FD; }
.sb-tl-layer-bar.type-image { background: #E4F5E8; }
.sb-tl-layer-bar.hidden-layer { opacity: 0.45; border-style: dashed; }
.sb-tl-layer-handle {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 7px;
  cursor: ew-resize;
  background: rgba(45,45,45,0.22);
}
.sb-tl-layer-handle:hover {
  background: var(--accent, #D32F2F);
}
.sb-tl-layer-handle.left { left: 0; }
.sb-tl-layer-handle.right { right: 0; }
.sb-tl-playhead {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 2px;
  background: var(--accent, #D32F2F);
  z-index: 9;
  pointer-events: none;
  transform: translateX(-1px);
}
.sb-tl-playhead-flag {
  position: absolute;
  top: 0;
  left: -6px;
  width: 14px;
  height: 16px;
  background: var(--accent, #D32F2F);
  clip-path: polygon(0 0, 100% 0, 100% 62%, 50% 100%, 0 62%);
  pointer-events: auto;
  cursor: ew-resize;
  filter: drop-shadow(0 1px 1px rgba(0,0,0,0.25));
}
.sb-tl-proxy-pill {
  position: absolute;
  right: 8px;
  bottom: 5px;
  z-index: 5;
  padding: 2px 7px;
  border-radius: 999px;
  background: rgba(45,45,45,0.82);
  color: #FFFFFF;
  font-family: var(--font-mono, monospace);
  font-size: 10px;
  font-weight: 700;
  pointer-events: none;
}
`;

function pickMajorTickStep(pxPerSec: number): { major: number; minorDiv: number } {
  const candidates = [
    { major: 0.25, minorDiv: 5 },
    { major: 0.5, minorDiv: 5 },
    { major: 1, minorDiv: 5 },
    { major: 2, minorDiv: 4 },
    { major: 5, minorDiv: 5 },
    { major: 10, minorDiv: 5 },
    { major: 15, minorDiv: 3 },
    { major: 30, minorDiv: 6 },
    { major: 60, minorDiv: 6 },
  ];
  for (const c of candidates) {
    if (c.major * pxPerSec >= 68) return c;
  }
  return { major: 60, minorDiv: 6 };
}

function formatRulerSec(sec: number): string {
  if (sec < 60) {
    return Number.isInteger(sec) ? `${sec}s` : `${sec.toFixed(2).replace(/0$/, '')}s`;
  }
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function TimelineDock() {
  const {
    state,
    activeVideoAsset,
    setTimeline,
    seekPlayhead,
    stepFrame,
    setInSec,
    setDurationSec,
    togglePlayback,
    updateLayer,
    selectLayer,
    beginSnapshot,
    commitSnapshot,
  } = useEditor();

  const { timeline, exportConfig, layers, selectedLayerId } = state;
  const hasVideo = Boolean(activeVideoAsset && (activeVideoAsset.durationSec ?? 0) > 0);
  const fps = activeVideoAsset?.fps && activeVideoAsset.fps > 0 ? activeVideoAsset.fps : 30;
  const totalSec = hasVideo
    ? Math.max(0.5, activeVideoAsset!.durationSec!)
    : Math.max(0.5, timeline.durationSec);
  const maxStickerDur = exportConfig.longStickerMode ? 60.0 : 3.0;

  const scrollRef = useRef<HTMLDivElement>(null);
  const labelsScrollRef = useRef<HTMLDivElement>(null);
  const activeDragCleanupRef = useRef<(() => void) | null>(null);
  const [viewportWidth, setViewportWidth] = useState(760);
  const [windowHeight, setWindowHeight] = useState(() =>
    typeof window !== 'undefined' ? window.innerHeight : 940,
  );

  useEffect(() => {
    const onWinResize = () => setWindowHeight(window.innerHeight);
    window.addEventListener('resize', onWinResize);
    return () => {
      window.removeEventListener('resize', onWinResize);
      activeDragCleanupRef.current?.();
      activeDragCleanupRef.current = null;
    };
  }, []);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const update = () => setViewportWidth(Math.max(240, el.clientWidth));
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const trackWidth = Math.max(viewportWidth, Math.round(viewportWidth * timeline.zoom));
  const pxPerSec = trackWidth / totalSec;

  const secToPx = useCallback((sec: number) => clamp(sec, 0, totalSec) * pxPerSec, [pxPerSec, totalSec]);
  const clientXToSec = useCallback(
    (clientX: number) => {
      const el = scrollRef.current;
      if (!el) return 0;
      const rect = el.getBoundingClientRect();
      const x = clientX - rect.left + el.scrollLeft;
      return clamp(x / pxPerSec, 0, totalSec);
    },
    [pxPerSec, totalSec],
  );

  // Sync vertical scroll between layer label column and track scroll area
  const handleTrackScroll = () => {
    if (scrollRef.current && labelsScrollRef.current) {
      labelsScrollRef.current.scrollTop = scrollRef.current.scrollTop;
    }
  };

  // Overlay layers shown top-to-bottom matching LayersPanel
  const overlayLayers = useMemo(
    () => layers.filter((l) => l.type !== 'video').reverse(),
    [layers],
  );

  // Clip trim window in source timeline seconds
  const clipSourceSpan = hasVideo ? timeline.durationSec * timeline.speed : timeline.durationSec;
  const inSec = hasVideo ? clamp(timeline.inSec, 0, Math.max(0, totalSec - 0.05)) : 0;
  const outSec = hasVideo ? clamp(inSec + clipSourceSpan, inSec + 0.05, totalSec) : totalSec;

  const startFrame = Math.round(inSec * fps);
  const maxStartFrame = hasVideo ? Math.max(0, Math.floor((totalSec - 0.1) * fps)) : 0;

  // Dynamic ruler ticks
  const ticks = useMemo(() => {
    const { major, minorDiv } = pickMajorTickStep(pxPerSec);
    const minor = major / minorDiv;
    const list: Array<{ sec: number; major: boolean; label?: string }> = [];
    const maxSteps = Math.ceil(totalSec / minor) + 1;
    for (let i = 0; i <= maxSteps; i++) {
      const s = Number((i * minor).toFixed(4));
      if (s > totalSec + 0.0001) break;
      const isMajor = i % minorDiv === 0;
      list.push({ sec: s, major: isMajor, label: isMajor ? formatRulerSec(s) : undefined });
    }
    return list;
  }, [pxPerSec, totalSec]);

  // Filmstrip tile slots (seamlessly renders both Stage-1 and Stage-2 sprite sheets)
  const filmstripCells = useMemo(() => {
    const fs = activeVideoAsset?.filmstrip;
    if (!fs || !fs.spriteUrl || fs.count <= 0) return null;
    const idealTileW = Math.max(46, Math.round((fs.tileW / Math.max(1, fs.tileH)) * 68));
    const slotCount = clamp(Math.ceil(trackWidth / idealTileW), 6, 80);
    const cols = Math.max(1, fs.cols);
    const rows = Math.max(1, fs.rows);

    const cells: Array<{ key: number; style: CSSProperties }> = [];
    for (let i = 0; i < slotCount; i++) {
      const idx = Math.min(fs.count - 1, Math.floor((i / slotCount) * fs.count));
      const col = idx % cols;
      const row = Math.floor(idx / cols);
      const posX = cols > 1 ? (col / (cols - 1)) * 100 : 0;
      const posY = rows > 1 ? (row / (rows - 1)) * 100 : 0;
      cells.push({
        key: i,
        style: {
          backgroundImage: `url("${fs.spriteUrl}")`,
          backgroundSize: `${cols * 100}% ${rows * 100}%`,
          backgroundPosition: `${posX}% ${posY}%`,
        },
      });
    }
    return cells;
  }, [activeVideoAsset?.filmstrip, trackWidth]);

  // -------------------------------------------------------------------------
  // Pointer interactions: Playhead Scrubbing
  // -------------------------------------------------------------------------
  const startScrub = (e: ReactPointerEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    activeDragCleanupRef.current?.();

    const target = e.currentTarget;
    try {
      target.setPointerCapture(e.pointerId);
    } catch {
      // Synthetic pointer events may lack an active pointer ID
    }
    if (timeline.isPlaying) {
      setTimeline({ isPlaying: false }, false);
    }
    seekPlayhead(clientXToSec(e.clientX));

    const onMove = (ev: PointerEvent) => {
      seekPlayhead(clientXToSec(ev.clientX));
    };
    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      if (activeDragCleanupRef.current === cleanup) activeDragCleanupRef.current = null;
    };
    const onUp = () => {
      cleanup();
    };
    activeDragCleanupRef.current = cleanup;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  // -------------------------------------------------------------------------
  // Pointer interactions: Clip Trim Window (left handle / right handle / move)
  // -------------------------------------------------------------------------
  const startClipTrim = (
    e: ReactPointerEvent<HTMLElement>,
    mode: 'move' | 'left' | 'right',
  ) => {
    if (!hasVideo || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    activeDragCleanupRef.current?.();

    const target = e.currentTarget;
    try {
      target.setPointerCapture(e.pointerId);
    } catch {
      // Synthetic pointer events may lack an active pointer ID
    }

    const snap: EditorSnapshot = beginSnapshot();
    const startX = e.clientX;
    const origIn = inSec;
    const origDur = timeline.durationSec;
    const speed = timeline.speed;
    const origOut = clamp(origIn + origDur * speed, 0.05, totalSec);
    let changed = false;

    if (timeline.isPlaying) {
      setTimeline({ isPlaying: false }, false);
    }

    // M13: recompute layer timing from initial snapshot so dragging short then wide
    // never permanently stretches custom layer exit times.
    const syncLayersForDuration = (nextDur: number) => {
      for (const origL of snap.layers) {
        if (origL.type === 'video') continue;
        const wasFullEnd = Math.abs(origL.endSec - origDur) < 0.02;
        const nextEnd = wasFullEnd ? nextDur : clamp(origL.endSec, 0.05, nextDur);
        const nextStart = clamp(origL.startSec, 0, Math.max(0, nextEnd - 0.05));
        updateLayer(
          origL.id,
          { startSec: Number(nextStart.toFixed(3)), endSec: Number(nextEnd.toFixed(3)) },
          false,
        );
      }
    };

    const onMove = (ev: PointerEvent) => {
      const deltaSec = (ev.clientX - startX) / pxPerSec;
      changed = true;

      if (mode === 'move') {
        const span = origDur * speed;
        const maxIn = Math.max(0, totalSec - Math.min(span, totalSec));
        const nextIn = clamp(origIn + deltaSec, 0, maxIn);
        setTimeline({ inSec: Number(nextIn.toFixed(3)), playheadSec: Number(nextIn.toFixed(3)) }, false);
      } else if (mode === 'right') {
        // H5: guarantee min <= max and respect available (totalSec - origIn) / speed
        const minOut = Math.min(totalSec, origIn + 0.5 * speed);
        const nextOut = clamp(origOut + deltaSec, minOut, totalSec);
        const maxPlayableDur = Math.max(0.5, (totalSec - origIn) / speed);
        const upperDur = Math.min(maxStickerDur, maxPlayableDur);
        const nextDur = clamp((nextOut - origIn) / speed, 0.5, Math.max(0.5, upperDur));
        setDurationSec(nextDur, false);
        syncLayersForDuration(nextDur);
        setTimeline({ playheadSec: clamp(origIn + nextDur * speed, 0, totalSec) }, false);
      } else if (mode === 'left') {
        const rawMinIn = Math.max(0, origOut - maxStickerDur * speed);
        const rawMaxIn = Math.max(0, origOut - 0.5 * speed);
        const safeMinIn = Math.min(rawMinIn, rawMaxIn);
        const nextIn = clamp(origIn + deltaSec, safeMinIn, rawMaxIn);
        const maxPlayableDur = Math.max(0.5, (totalSec - nextIn) / speed);
        const upperDur = Math.min(maxStickerDur, maxPlayableDur);
        const nextDur = clamp((origOut - nextIn) / speed, 0.5, Math.max(0.5, upperDur));
        setTimeline({ inSec: Number(nextIn.toFixed(3)), playheadSec: Number(nextIn.toFixed(3)) }, false);
        setDurationSec(nextDur, false);
        syncLayersForDuration(nextDur);
      }
    };

    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      if (activeDragCleanupRef.current === cleanup) activeDragCleanupRef.current = null;
    };

    const onUp = () => {
      cleanup();
      if (changed) commitSnapshot(snap);
    };

    activeDragCleanupRef.current = cleanup;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  // -------------------------------------------------------------------------
  // Pointer interactions: Per-Layer Timing Bar (start / end / move)
  // -------------------------------------------------------------------------
  const startLayerBarDrag = (
    e: ReactPointerEvent<HTMLElement>,
    layer: Layer,
    mode: 'move' | 'left' | 'right',
  ) => {
    if (e.button !== 0 || layer.locked) return;
    e.preventDefault();
    e.stopPropagation();
    activeDragCleanupRef.current?.();
    selectLayer(layer.id);

    const target = e.currentTarget;
    try {
      target.setPointerCapture(e.pointerId);
    } catch {
      // Synthetic pointer events may lack an active pointer ID
    }

    const snap: EditorSnapshot = beginSnapshot();
    const startX = e.clientX;
    const origStart = layer.startSec;
    const origEnd = layer.endSec;
    const clipDur = timeline.durationSec;
    const speed = hasVideo ? timeline.speed : 1;
    const minSpan = 0.1;
    let changed = false;

    const onMove = (ev: PointerEvent) => {
      const deltaTimelineSec = (ev.clientX - startX) / pxPerSec;
      const deltaClipSec = deltaTimelineSec / speed;
      changed = true;

      if (mode === 'move') {
        const span = origEnd - origStart;
        const nextStart = clamp(origStart + deltaClipSec, 0, Math.max(0, clipDur - span));
        const nextEnd = clamp(nextStart + span, minSpan, clipDur);
        updateLayer(
          layer.id,
          { startSec: Number(nextStart.toFixed(2)), endSec: Number(nextEnd.toFixed(2)) },
          false,
        );
      } else if (mode === 'left') {
        const nextStart = clamp(origStart + deltaClipSec, 0, Math.max(0, origEnd - minSpan));
        updateLayer(layer.id, { startSec: Number(nextStart.toFixed(2)) }, false);
      } else if (mode === 'right') {
        const nextEnd = clamp(origEnd + deltaClipSec, Math.min(clipDur, origStart + minSpan), clipDur);
        updateLayer(layer.id, { endSec: Number(nextEnd.toFixed(2)) }, false);
      }
    };

    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      if (activeDragCleanupRef.current === cleanup) activeDragCleanupRef.current = null;
    };

    const onUp = () => {
      cleanup();
      if (changed) commitSnapshot(snap);
    };

    activeDragCleanupRef.current = cleanup;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  // Ctrl+Wheel zooms timeline; plain Wheel scrolls horizontally when zoomed
  const handleWheel = (e: ReactWheelEvent<HTMLDivElement>) => {
    if (e.ctrlKey) {
      e.preventDefault();
      const nextZoom = clamp(
        Number((timeline.zoom + (e.deltaY < 0 ? 0.5 : -0.5)).toFixed(2)),
        1,
        10,
      );
      setTimeline({ zoom: nextZoom }, false);
    }
  };

  const setShuttle = (rate: number) => {
    if (rate === 0) {
      setTimeline({ isPlaying: false, shuttleRate: 1 }, false);
    } else {
      setTimeline({ isPlaying: true, shuttleRate: rate }, false);
    }
  };

  const playheadPx = secToPx(timeline.playheadSec);
  const inPx = secToPx(inSec);
  const outPx = secToPx(outSec);

  const desiredExpandedHeight = Math.min(310, 178 + Math.max(1, overlayLayers.length) * 29 + 14);
  const maxResponsiveHeight = Math.max(178, Math.floor(windowHeight * 0.34));
  const dockHeight = timeline.showLayerTracks
    ? Math.min(desiredExpandedHeight, maxResponsiveHeight)
    : 178;

  return (
    <section
      className="timeline-dock sb-tl"
      style={{ height: `${dockHeight}px` }}
      aria-label="Timeline"
    >
      <style>{TIMELINE_STYLES}</style>

      {/* Transport & Controls Bar */}
      <div className="sb-tl-bar">
        <div className="sb-tl-group">
          <button
            type="button"
            className={`sb-tl-btn${timeline.isPlaying ? ' playing' : ''}`}
            onClick={togglePlayback}
            title="Play / Pause Loop (Space)"
          >
            {timeline.isPlaying ? <Pause size={13} /> : <Play size={13} />}
            <span>{timeline.isPlaying ? 'Pause' : 'Preview Loop'}</span>
          </button>

          <button
            type="button"
            className="sb-tl-icon-btn"
            onClick={() => stepFrame(-1)}
            title="Previous Frame (←)"
            aria-label="Step backward 1 frame"
          >
            <ChevronLeft size={13} />
            <span className="mono">1f</span>
          </button>
          <button
            type="button"
            className="sb-tl-icon-btn"
            onClick={() => stepFrame(1)}
            title="Next Frame (→)"
            aria-label="Step forward 1 frame"
          >
            <span className="mono">1f</span>
            <ChevronRight size={13} />
          </button>
        </div>

        {/* J / K / L Shuttle Indicator */}
        <div className="sb-tl-shuttle" title="J / K / L Shuttle Speed">
          <button
            type="button"
            className={`sb-tl-shuttle-btn${timeline.isPlaying && timeline.shuttleRate < 0 ? ' on' : ''}`}
            onClick={() =>
              setShuttle(timeline.isPlaying && timeline.shuttleRate === -1 ? -2 : -1)
            }
            title="Reverse Shuttle (J)"
          >
            J{timeline.isPlaying && timeline.shuttleRate < 0 ? ` ${timeline.shuttleRate}x` : ''}
          </button>
          <button
            type="button"
            className={`sb-tl-shuttle-btn${!timeline.isPlaying ? ' on' : ''}`}
            onClick={() => setShuttle(0)}
            title="Stop / Pause (K)"
          >
            K
          </button>
          <button
            type="button"
            className={`sb-tl-shuttle-btn${timeline.isPlaying && timeline.shuttleRate > 0 ? ' on' : ''}`}
            onClick={() =>
              setShuttle(timeline.isPlaying && timeline.shuttleRate === 1 ? 2 : 1)
            }
            title="Forward Shuttle (L)"
          >
            L{timeline.isPlaying && timeline.shuttleRate > 1 ? ` ${timeline.shuttleRate}x` : ''}
          </button>
        </div>

        {/* Monospace Tabular Timecode */}
        <div className="sb-tl-tc" title="Playhead / Total Timeline Duration">
          <span>{formatTimecode(timeline.playheadSec, fps)}</span>
          <span className="sb-tl-tc-total">/ {formatTimecode(totalSec, fps)}</span>
        </div>

        <div className="sb-tl-divider" />

        {/* Tactile Start Frame & Video Speed Steppers */}
        <div className="sb-tl-group">
          <div className="sb-tl-field" title="Sticker start frame in source video">
            <span className="sb-tl-field-lbl">Start Frame:</span>
            <div style={{ width: 76 }}>
              <StudioStepper
                compact
                ariaLabel="Start Frame"
                value={startFrame}
                min={0}
                max={maxStartFrame}
                step={1}
                disabled={!hasVideo}
                onChange={(frame) => setInSec(frame / fps, true)}
              />
            </div>
          </div>

          <div className="sb-tl-field" title="Video playback speed multiplier (0.25x–8.0x)">
            <span className="sb-tl-field-lbl">Speed:</span>
            <div style={{ width: 82 }}>
              <StudioStepper
                compact
                ariaLabel="Video Speed"
                value={timeline.speed}
                min={0.25}
                max={8.0}
                step={0.05}
                decimals={2}
                suffix="x"
                disabled={!hasVideo}
                onChange={(speed) => setTimeline({ speed }, true)}
              />
            </div>
          </div>
        </div>

        <div className="sb-tl-divider" />

        {/* Layer Timing Tracks Expand Toggle */}
        <button
          type="button"
          className={`sb-tl-btn${timeline.showLayerTracks ? ' active' : ''}`}
          onClick={() => setTimeline({ showLayerTracks: !timeline.showLayerTracks }, false)}
          title="Show/Hide per-layer entrance & exit timing bars"
        >
          <Layers size={13} />
          <span>Layer Timing</span>
          {overlayLayers.length > 0 && (
            <span className="sb-tl-badge">{overlayLayers.length}</span>
          )}
        </button>

        {/* Timeline Zoom Controls */}
        <div className="sb-tl-zoom-wrap" title="Timeline Zoom (Ctrl + Wheel)">
          <button
            type="button"
            className="sb-tl-icon-btn"
            aria-label="Zoom out timeline"
            disabled={timeline.zoom <= 1}
            onClick={() =>
              setTimeline({ zoom: clamp(Number((timeline.zoom - 0.5).toFixed(2)), 1, 10) }, false)
            }
          >
            <ZoomOut size={12} />
          </button>
          <input
            type="range"
            className="studio-range sb-tl-zoom-range"
            min={1}
            max={10}
            step={0.25}
            value={timeline.zoom}
            aria-label="Timeline zoom"
            onChange={(e) => setTimeline({ zoom: Number(e.target.value) }, false)}
          />
          <button
            type="button"
            className="sb-tl-icon-btn"
            aria-label="Zoom in timeline"
            disabled={timeline.zoom >= 10}
            onClick={() =>
              setTimeline({ zoom: clamp(Number((timeline.zoom + 0.5).toFixed(2)), 1, 10) }, false)
            }
          >
            <ZoomIn size={12} />
          </button>
          {timeline.zoom > 1 && (
            <button
              type="button"
              className="sb-tl-icon-btn"
              title="Reset Timeline Zoom"
              aria-label="Reset timeline zoom"
              onClick={() => setTimeline({ zoom: 1 }, false)}
            >
              <RotateCcw size={11} />
            </button>
          )}
        </div>
      </div>

      {/* Main Visual Timeline Body */}
      <div className="sb-tl-body">
        {/* Left Sticky Track Header Column */}
        <div className="sb-tl-labels" ref={labelsScrollRef}>
          <div className="sb-tl-label-ruler">
            <span>TIMELINE</span>
            <span className="mono">{Math.round(fps)}fps</span>
          </div>

          <div className="sb-tl-label-video">
            <div style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 11, fontWeight: 800 }}>
              <Film size={12} />
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {hasVideo ? activeVideoAsset!.fileName : 'Canvas Clip'}
              </span>
            </div>
            <div
              className="mono"
              style={{ fontSize: 10, color: 'var(--ink-muted, #635F56)', fontWeight: 600 }}
            >
              {hasVideo
                ? `In ${inSec.toFixed(2)}s · ${timeline.durationSec.toFixed(2)}s`
                : `0.00s – ${timeline.durationSec.toFixed(2)}s`}
            </div>
          </div>

          {timeline.showLayerTracks &&
            (overlayLayers.length > 0 ? (
              overlayLayers.map((layer) => (
                <div
                  key={layer.id}
                  className={`sb-tl-label-row${layer.id === selectedLayerId ? ' selected' : ''}`}
                  onClick={() => selectLayer(layer.id)}
                  title={`${layer.name} (${layer.startSec.toFixed(2)}s – ${layer.endSec.toFixed(2)}s)`}
                >
                  <span
                    style={{
                      width: 7,
                      height: 7,
                      borderRadius: 2,
                      flexShrink: 0,
                      background:
                        layer.type === 'text'
                          ? '#D97706'
                          : layer.type === 'shape'
                            ? '#D32F2F'
                            : layer.type === 'freehand'
                              ? '#1976D2'
                              : '#2E7D32',
                    }}
                  />
                  <span
                    style={{
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                      flex: 1,
                      opacity: layer.visible ? 1 : 0.45,
                    }}
                  >
                    <bdi>{layer.name}</bdi>
                  </span>
                </div>
              ))
            ) : (
              <div
                style={{
                  padding: '8px',
                  fontSize: 10.5,
                  color: 'var(--ink-subtle, #8C867B)',
                  fontStyle: 'italic',
                }}
              >
                No overlay layers
              </div>
            ))}
        </div>

        {/* Scrollable Multi-Track Canvas */}
        <div
          className="sb-tl-scroll"
          ref={scrollRef}
          onScroll={handleTrackScroll}
          onWheel={handleWheel}
        >
          <div className="sb-tl-canvas" style={{ width: `${trackWidth}px` }}>
            {/* Dynamic Ruler */}
            <div className="sb-tl-ruler" onPointerDown={startScrub}>
              {ticks.map((t, idx) => {
                const left = secToPx(t.sec);
                const isFarLeft = left < 18;
                return (
                  <div key={idx}>
                    <div
                      className={`sb-tl-tick ${t.major ? 'major' : 'minor'}`}
                      style={{ left: `${left}px` }}
                    />
                    {t.major && t.label && left < trackWidth - 18 && (
                      <span
                        className="sb-tl-tick-lbl"
                        style={
                          isFarLeft
                            ? { left: '11px', transform: 'none' }
                            : { left: `${left}px` }
                        }
                      >
                        {t.label}
                      </span>
                    )}
                  </div>
                );
              })}
            </div>

            {/* Filmstrip + Draggable In/Out Clip Trim Track */}
            <div className="sb-tl-video-track" onPointerDown={startScrub}>
              {hasVideo && filmstripCells ? (
                <div className="sb-tl-filmstrip">
                  {filmstripCells.map((cell) => (
                    <div key={cell.key} className="sb-tl-film-cell" style={cell.style} />
                  ))}
                </div>
              ) : (
                <div className="sb-tl-empty-track">
                  <span
                    style={{
                      fontSize: 11,
                      fontWeight: 700,
                      color: 'var(--ink-subtle, #8C867B)',
                      background: 'rgba(243,240,232,0.88)',
                      padding: '2px 10px',
                      borderRadius: 4,
                      border: '1px solid var(--border-soft, #DCD6C8)',
                    }}
                  >
                    {hasVideo
                      ? activeVideoAsset?.proxyStatus === 'building'
                        ? `Building filmstrip & scrub proxy (${Math.round(activeVideoAsset.proxyProgressPct)}%)…`
                        : 'Video track ready — drag trim handles or scrub'
                      : `Transparent Canvas Timeline (0.00s – ${timeline.durationSec.toFixed(2)}s)`}
                  </span>
                </div>
              )}

              {/* Shaded outside regions + Draggable In/Out Trim Window */}
              {hasVideo && (
                <>
                  {inPx > 0 && <div className="sb-tl-dim" style={{ left: 0, width: `${inPx}px` }} />}
                  {outPx < trackWidth && (
                    <div
                      className="sb-tl-dim"
                      style={{ left: `${outPx}px`, right: 0 }}
                    />
                  )}
                  <div
                    className="sb-tl-trim"
                    style={{
                      left: `${inPx}px`,
                      width: `${Math.max(22, outPx - inPx)}px`,
                    }}
                    onPointerDown={(e) => startClipTrim(e, 'move')}
                    title="Drag clip window to shift start time; drag edges to trim duration"
                  >
                    <div
                      className="sb-tl-handle left"
                      onPointerDown={(e) => startClipTrim(e, 'left')}
                      title="Drag to trim clip In point"
                    />
                    <span className="sb-tl-trim-pill">
                      {timeline.durationSec.toFixed(2)}s
                      {timeline.speed !== 1 ? ` · ${timeline.speed.toFixed(2)}x` : ''}
                    </span>
                    <div
                      className="sb-tl-handle right"
                      onPointerDown={(e) => startClipTrim(e, 'right')}
                      title="Drag to trim clip Out duration"
                    />
                  </div>
                </>
              )}

              {/* Live Proxy Build Indicator */}
              {hasVideo && activeVideoAsset?.proxyStatus === 'building' && (
                <div className="sb-tl-proxy-pill">
                  Proxy {Math.round(activeVideoAsset.proxyProgressPct)}%
                </div>
              )}
            </div>

            {/* Expandable Per-Layer Timing Tracks */}
            {timeline.showLayerTracks &&
              (overlayLayers.length > 0 ? (
                overlayLayers.map((layer) => {
                  const speed = hasVideo ? timeline.speed : 1;
                  const barStartSec = hasVideo ? inSec + layer.startSec * speed : layer.startSec;
                  const barEndSec = hasVideo ? inSec + layer.endSec * speed : layer.endSec;
                  const leftPx = secToPx(barStartSec);
                  const rightPx = secToPx(barEndSec);
                  const widthPx = Math.max(18, rightPx - leftPx);

                  return (
                    <div
                      key={layer.id}
                      className="sb-tl-layer-track"
                      onPointerDown={startScrub}
                    >
                      <div
                        className={`sb-tl-layer-bar type-${layer.type}${
                          layer.id === selectedLayerId ? ' selected' : ''
                        }${!layer.visible ? ' hidden-layer' : ''}`}
                        style={{ left: `${leftPx}px`, width: `${widthPx}px` }}
                        onPointerDown={(e) => startLayerBarDrag(e, layer, 'move')}
                        title={`${layer.name}: ${layer.startSec.toFixed(2)}s – ${layer.endSec.toFixed(2)}s (drag bar or edges)`}
                      >
                        <div
                          className="sb-tl-layer-handle left"
                          onPointerDown={(e) => startLayerBarDrag(e, layer, 'left')}
                          title="Drag layer appear time"
                        />
                        <span
                          dir="ltr"
                          style={{
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            pointerEvents: 'none',
                          }}
                        >
                          <bdi>{layer.name}</bdi> · {layer.startSec.toFixed(1)}–{layer.endSec.toFixed(1)}s
                        </span>
                        <div
                          className="sb-tl-layer-handle right"
                          onPointerDown={(e) => startLayerBarDrag(e, layer, 'right')}
                          title="Drag layer disappear time"
                        />
                      </div>
                    </div>
                  );
                })
              ) : (
                <div
                  className="sb-tl-layer-track"
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    paddingLeft: 12,
                    fontSize: 11,
                    color: 'var(--ink-subtle, #8C867B)',
                  }}
                >
                  Add a Text, Shape, Brush, or Image layer to control its entrance &amp; exit timing here.
                </div>
              ))}

            {/* Signature Vermilion Playhead Line + Top Flag */}
            <div className="sb-tl-playhead" style={{ left: `${playheadPx}px` }}>
              <div
                className="sb-tl-playhead-flag"
                onPointerDown={startScrub}
                title={`Playhead: ${formatTimecode(timeline.playheadSec, fps)}`}
              />
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

export default TimelineDock;
