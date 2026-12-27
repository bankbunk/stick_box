import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type WheelEvent as ReactWheelEvent,
} from 'react';
import {
  ChevronLeft,
  ChevronRight,
  ClipboardPaste,
  Copy,
  Eye,
  EyeOff,
  Film,
  Layers,
  Lock,
  Maximize2,
  Pause,
  Play,
  RotateCcw,
  Scissors,
  SkipBack,
  Trash2,
  Unlock,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  clamp,
  formatTimecode,
  getTimelineMaxSec,
  isMultiVideoLayers,
} from '../lib/format';
import { useEditor, type EditorSnapshot } from '../lib/store';
import { StudioStepper } from './StudioStepper';
import type { Layer, VideoLayer } from '../types';

const LABEL_COL_W = 132;
const LANE_ROW_H = 30;
const SNAP_THRESHOLD_PX = 8;

const TIMELINE_STYLES = `
.sb-tl {
  display: flex;
  flex-direction: column;
  background: var(--bg-panel, #E8E4D9);
  color: var(--ink, #2D2D2D);
  user-select: none;
  min-height: 176px;
  max-height: 360px;
  font-family: var(--font-sans, 'Segoe UI Variable', 'Segoe UI', system-ui, sans-serif);
}
.sb-tl-bar {
  display: flex;
  align-items: center;
  gap: 5px;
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
.sb-tl-btn svg,
.sb-tl-icon-btn svg,
.sb-tl-shuttle-btn svg {
  pointer-events: none;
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
.sb-tl-btn.play-fixed {
  width: 96px;
  min-width: 96px;
  padding: 0 6px;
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
  gap: 3px;
  height: 26px;
  padding: 0 7px;
  border-radius: var(--r-sm, 4px);
  background: var(--bg-surface, #FFFFFF);
  border: 1.5px solid var(--border-hair, #C8C2B4);
  font-family: var(--font-mono, monospace);
  font-variant-numeric: tabular-nums;
  font-size: 11px;
  font-weight: 700;
  color: var(--ink-strong, #1A1A1A);
  white-space: nowrap;
  flex-shrink: 0;
}
.sb-tl-tc-total {
  color: var(--ink-muted, #635F56);
  font-weight: 600;
  font-size: 10.5px;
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
.sb-tl-stepper {
  width: 72px;
}
.sb-tl-stepper.speed {
  width: 88px;
}
.sb-tl-stepper .stepper-input-wrap {
  padding: 0 4px 0 6px;
}
.sb-tl-zoom-wrap {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  margin-left: auto;
  flex-shrink: 0;
}
input[type='range'].studio-range.sb-tl-zoom-range {
  width: 54px;
  flex: 0 0 54px;
  accent-color: var(--ink, #2D2D2D);
  cursor: pointer;
}
@media (max-width: 1300px) {
  .sb-tl-stepper {
    width: 68px;
  }
  .sb-tl-stepper.speed {
    width: 84px;
  }
  .sb-tl-bar {
    gap: 4px;
    padding: 5px 7px;
  }
  .sb-tl-divider {
    display: none;
  }
  .sb-tl-field-lbl {
    font-size: 10px;
  }
  .sb-tl-btn svg,
.sb-tl-icon-btn svg,
.sb-tl-shuttle-btn svg {
  pointer-events: none;
}
.sb-tl-btn {
    padding: 0 6px;
    gap: 4px;
    font-size: 10px;
  }
  .sb-tl-btn.play-fixed {
    width: 88px;
    min-width: 88px;
  }
  .sb-tl-tc {
    padding: 0 5px;
    font-size: 10.5px;
  }
  .sb-tl-shuttle-btn {
    padding: 0 4px;
    font-size: 10px;
  }
  input[type='range'].studio-range.sb-tl-zoom-range {
    width: 38px;
    flex: 0 0 38px;
  }
}
@media (max-width: 1180px) {
  .sb-tl-btn.layers-toggle .sb-tl-layers-lbl {
    display: none;
  }
  .sb-tl-field-lbl-long {
    display: none;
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
  padding-bottom: 12px;
}
.sb-tl-label-ruler {
  position: sticky;
  top: 0;
  z-index: 6;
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
  height: ${LANE_ROW_H}px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 5px;
  padding: 0 8px;
  border-bottom: 1px solid var(--border-soft, #DCD6C8);
  font-size: 10.5px;
  font-weight: 700;
  color: var(--ink-muted, #635F56);
  flex-shrink: 0;
  overflow: hidden;
}
.sb-tl-label-row.selected-lane {
  background: rgba(25, 118, 210, 0.08);
  color: var(--selection, #1976D2);
}
.sb-tl-label-row.drop-lane {
  background: rgba(25, 118, 210, 0.16);
  color: var(--selection, #1976D2);
}
.sb-tl-label-row.new-lane {
  font-style: italic;
  color: var(--ink-subtle, #8C867B);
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
  height: ${LANE_ROW_H}px;
  border-bottom: 1px solid var(--border-soft, #DCD6C8);
  background: var(--bg-paper, #F3F0E8);
  transition: background 80ms ease;
}
.sb-tl-layer-track.drop-target {
  background: rgba(25, 118, 210, 0.14);
  box-shadow: inset 0 0 0 1.5px rgba(25, 118, 210, 0.55);
}
.sb-tl-layer-track.drop-blocked {
  background: rgba(211, 47, 47, 0.08);
  box-shadow: inset 0 0 0 1.5px rgba(211, 47, 47, 0.35);
}
.sb-tl-new-lane-overlay {
  position: sticky;
  bottom: 0;
  left: 0;
  right: 0;
  height: 24px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(232, 228, 217, 0.94);
  border-top: 1.5px dashed var(--selection, #1976D2);
  color: var(--selection, #1976D2);
  font-size: 10.5px;
  font-weight: 800;
  letter-spacing: 0.03em;
  z-index: 7;
  pointer-events: none;
}
.sb-tl-new-lane-overlay.active {
  background: rgba(25, 118, 210, 0.22);
  border-top-style: solid;
}
.sb-tl-drop-ghost {
  position: absolute;
  top: 4px;
  bottom: 4px;
  border-radius: 4px;
  border: 2px dashed var(--selection, #1976D2);
  background: rgba(25, 118, 210, 0.22);
  pointer-events: none;
  z-index: 6;
  display: flex;
  align-items: center;
  padding: 0 8px;
  font-size: 10px;
  font-weight: 800;
  color: var(--selection, #1976D2);
  overflow: hidden;
  white-space: nowrap;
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
  padding: 0 9px;
  font-size: 10px;
  font-weight: 700;
  color: var(--ink, #2D2D2D);
  cursor: grab;
  overflow: hidden;
  white-space: nowrap;
  z-index: 3;
}
.sb-tl-layer-bar:active {
  cursor: grabbing;
}
.sb-tl-layer-bar.selected {
  border-color: var(--selection, #1976D2);
  box-shadow: 0 0 0 1.5px rgba(25, 118, 210, 0.35);
}
.sb-tl-layer-bar.type-text { background: #FFF3D6; }
.sb-tl-layer-bar.type-shape { background: #FDE2E2; }
.sb-tl-layer-bar.type-freehand { background: #E3F2FD; }
.sb-tl-layer-bar.type-image { background: #E4F5E8; }
.sb-tl-layer-bar.type-video { background: #E9E2F8; }
.sb-tl-layer-bar.hidden-layer { opacity: 0.45; border-style: dashed; }
.sb-tl-layer-handle {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 7px;
  cursor: ew-resize;
  background: rgba(45,45,45,0.20);
}
.sb-tl-layer-handle:hover {
  background: var(--accent, #D32F2F);
}
.sb-tl-layer-handle.left { left: 0; }
.sb-tl-layer-handle.right { right: 0; }
.sb-tl-snap-guide {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 1.5px;
  background: var(--selection, #1976D2);
  box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.55);
  z-index: 8;
  pointer-events: none;
  transform: translateX(-0.75px);
}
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
.sb-ctx-menu {
  position: fixed;
  z-index: 1200;
  min-width: 204px;
  padding: 4px;
  border: 2px solid var(--border-ink, #2D2D2D);
  border-radius: var(--r-md, 6px);
  background: var(--bg-surface, #FFFFFF);
  color: var(--ink, #2D2D2D);
  box-shadow: var(--shadow-popover, 4px 4px 0 rgba(45,45,45,0.18), 0 10px 26px rgba(45,45,45,0.16));
  display: flex;
  flex-direction: column;
  gap: 1px;
}
.sb-ctx-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  width: 100%;
  padding: 5px 8px;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--ink-strong, #1A1A1A);
  font-size: 11.5px;
  font-weight: 600;
  cursor: pointer;
  text-align: left;
}
.sb-ctx-item:hover:not(:disabled) {
  background: var(--bg-paper, #F3F0E8);
}
.sb-ctx-item.danger {
  color: var(--accent, #D32F2F);
}
.sb-ctx-item.danger:hover:not(:disabled) {
  background: var(--accent, #D32F2F);
  color: #FFFFFF;
}
.sb-ctx-item:disabled {
  opacity: 0.38;
  cursor: not-allowed;
}
.sb-ctx-lbl {
  display: inline-flex;
  align-items: center;
  gap: 7px;
}
.sb-ctx-kbd {
  font-family: var(--font-mono, monospace);
  font-size: 10px;
  color: var(--ink-muted, #635F56);
}
.sb-ctx-item.danger:hover:not(:disabled) .sb-ctx-kbd {
  color: rgba(255,255,255,0.85);
}
.sb-ctx-sep {
  height: 1px;
  background: var(--border-soft, #DCD6C8);
  margin: 3px 4px;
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

function rangesOverlap(aStart: number, aEnd: number, bStart: number, bEnd: number): boolean {
  return aStart < bEnd - 0.015 && bStart < aEnd - 0.015;
}

function preventButtonFocus(e: ReactMouseEvent<HTMLButtonElement>) {
  e.preventDefault();
}

function blurButton(e: ReactMouseEvent<HTMLButtonElement>) {
  e.currentTarget.blur();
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
    deleteLayer,
    duplicateLayer,
    duplicateLayerAt,
    splitLayerAtPlayhead,
    copySelectedLayer,
    pasteLayerSmart,
    beginSnapshot,
    commitSnapshot,
  } = useEditor();

  const { timeline, exportConfig, layers, selectedLayerId, copiedLayer } = state;
  const videoLayers = useMemo(
    () => layers.filter((l): l is VideoLayer => l.type === 'video'),
    [layers],
  );
  const isMultiVideo = isMultiVideoLayers(layers);
  const hasVideo = Boolean(activeVideoAsset && (activeVideoAsset.durationSec ?? 0) > 0);
  const fps = activeVideoAsset?.fps && activeVideoAsset.fps > 0 ? activeVideoAsset.fps : 30;
  const totalSec = getTimelineMaxSec(layers, activeVideoAsset, timeline.durationSec);
  const maxStickerDur = exportConfig.longStickerMode ? 60.0 : 3.0;

  const scrollRef = useRef<HTMLDivElement>(null);
  const labelsScrollRef = useRef<HTMLDivElement>(null);
  const activeDragCleanupRef = useRef<(() => void) | null>(null);
  const laneRowRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  const [viewportWidth, setViewportWidth] = useState(760);
  const [windowHeight, setWindowHeight] = useState(() =>
    typeof window !== 'undefined' ? window.innerHeight : 940,
  );
  const [snapGuideSec, setSnapGuideSec] = useState<number | null>(null);
  const [draggingClipId, setDraggingClipId] = useState<string | null>(null);
  const [hoverLaneIdx, setHoverLaneIdx] = useState<number | null>(null);
  const [blockedLaneIdx, setBlockedLaneIdx] = useState<number | null>(null);
  const [dropGhost, setDropGhost] = useState<{
    laneIdx: number;
    startSec: number;
    endSec: number;
    label: string;
  } | null>(null);
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number; layerId: string } | null>(null);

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

  // Dismiss context menu on click-away or Escape
  useEffect(() => {
    if (!ctxMenu) return;
    const onDown = () => setCtxMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setCtxMenu(null);
    };
    window.addEventListener('pointerdown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [ctxMenu]);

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

  // Non-video overlay layers grouped into shared non-overlapping Premiere lanes (`trackIndex`)
  const overlayLayers = useMemo(() => layers.filter((l) => l.type !== 'video'), [layers]);

  const overlayLanes = useMemo(() => {
    const laneMap = new Map<number, Layer[]>();
    overlayLayers.forEach((layer, fallbackIdx) => {
      const laneIdx = layer.trackIndex ?? fallbackIdx;
      const bucket = laneMap.get(laneIdx) ?? [];
      bucket.push(layer);
      laneMap.set(laneIdx, bucket);
    });
    // Sort lane indices descending (higher trackIndex = visually higher Track row)
    const keys = Array.from(laneMap.keys()).sort((a, b) => b - a);
    return keys.map((laneIdx) => ({
      laneIdx,
      clips: (laneMap.get(laneIdx) ?? []).slice().sort((a, b) => a.startSec - b.startSec),
    }));
  }, [overlayLayers]);

  const maxLaneIdx = useMemo(
    () => overlayLanes.reduce((m, l) => Math.max(m, l.laneIdx), -1),
    [overlayLanes],
  );
  const newLaneIdx = maxLaneIdx + 1;

  // Clip trim window in source timeline seconds
  const clipSourceSpan =
    hasVideo && !isMultiVideo ? timeline.durationSec * timeline.speed : timeline.durationSec;
  const inSec =
    hasVideo && !isMultiVideo ? clamp(timeline.inSec, 0, Math.max(0, totalSec - 0.05)) : 0;
  const outSec =
    hasVideo && !isMultiVideo ? clamp(inSec + clipSourceSpan, inSec + 0.05, totalSec) : timeline.durationSec;

  const startFrame = Math.round(inSec * fps);
  const maxStartFrame = hasVideo && !isMultiVideo ? Math.max(0, Math.floor((totalSec - 0.1) * fps)) : 0;
  const endFrame = Math.round(outSec * fps);
  const minEndFrame = Math.min(
    Math.floor(totalSec * fps),
    Math.ceil((inSec + 0.5 * (hasVideo && !isMultiVideo ? timeline.speed : 1)) * fps),
  );
  const maxEndFrame = Math.floor(
    Math.min(totalSec, inSec + maxStickerDur * (hasVideo && !isMultiVideo ? timeline.speed : 1)) * fps,
  );

  // Relative playhead in sticker coordinates [0..durationSec]
  const timelineSpeedFactor = hasVideo && !isMultiVideo ? timeline.speed : 1;
  const clipSecToAbsSec = useCallback(
    (clipSec: number) => (hasVideo && !isMultiVideo ? inSec + clipSec * timelineSpeedFactor : clipSec),
    [hasVideo, isMultiVideo, inSec, timelineSpeedFactor],
  );
  const relPlayheadSec = clamp(
    hasVideo && !isMultiVideo ? (timeline.playheadSec - inSec) / Math.max(0.25, timeline.speed) : timeline.playheadSec,
    0,
    timeline.durationSec,
  );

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

  // Filmstrip tile slots (Stage-1 -> Stage-2 sprite sheets)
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

  // Smart Preview / Pause handler: if paused at/past loop end, auto-reset to loop start and play!
  const handlePreviewToggle = (e: ReactMouseEvent<HTMLButtonElement>) => {
    blurButton(e);
    if (!timeline.isPlaying) {
      const loopStart = hasVideo && !isMultiVideo ? inSec : 0;
      const loopEnd = hasVideo && !isMultiVideo ? outSec : timeline.durationSec;
      if (timeline.playheadSec >= loopEnd - 0.04 || timeline.playheadSec < loopStart - 0.04) {
        setTimeline({ playheadSec: loopStart, isPlaying: true, shuttleRate: 1 }, false);
        return;
      }
    }
    togglePlayback();
  };

  const handleJumpToLoopStart = (e: ReactMouseEvent<HTMLButtonElement>) => {
    blurButton(e);
    const loopStart = hasVideo && !isMultiVideo ? inSec : 0;
    // Explicit seek increments seekNonce so active PREVIEW playback jumps immediately!
    seekPlayhead(loopStart, true);
  };

  // -------------------------------------------------------------------------
  // Magnetic Snap Helper (in sticker clip seconds)
  // -------------------------------------------------------------------------
  const collectSnapTargets = useCallback(
    (excludeLayerId: string): number[] => {
      const set = new Set<number>([0, timeline.durationSec, Number(relPlayheadSec.toFixed(3))]);
      for (const l of layers) {
        if (l.id === excludeLayerId) continue;
        set.add(Number(l.startSec.toFixed(3)));
        set.add(Number(l.endSec.toFixed(3)));
      }
      return Array.from(set);
    },
    [layers, timeline.durationSec, relPlayheadSec],
  );

  const findMagneticSnap = useCallback(
    (candidateClipSec: number, targets: number[], bypass: boolean): { value: number; snappedAbs: number | null } => {
      if (bypass) return { value: candidateClipSec, snappedAbs: null };
      const thresholdClipSec = SNAP_THRESHOLD_PX / (pxPerSec * timelineSpeedFactor);
      let bestDist = thresholdClipSec;
      let bestTarget: number | null = null;
      for (const t of targets) {
        const d = Math.abs(candidateClipSec - t);
        if (d <= bestDist) {
          bestDist = d;
          bestTarget = t;
        }
      }
      if (bestTarget !== null) {
        return { value: bestTarget, snappedAbs: clipSecToAbsSec(bestTarget) };
      }
      return { value: candidateClipSec, snappedAbs: null };
    },
    [pxPerSec, timelineSpeedFactor, clipSecToAbsSec],
  );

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
    const onUp = () => cleanup();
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
    if (!hasVideo || isMultiVideo || e.button !== 0) return;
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
        const nextIn = Number(clamp(origIn + deltaSec, 0, maxIn).toFixed(3));
        setTimeline({ inSec: nextIn }, false);
        seekPlayhead(nextIn, true);
      } else if (mode === 'right') {
        const minOut = Math.min(totalSec, origIn + 0.5 * speed);
        const rawOut = clamp(origOut + deltaSec, minOut, totalSec);
        const maxPlayableDur = Math.max(0.5, (totalSec - origIn) / speed);
        const upperDur = Math.min(maxStickerDur, maxPlayableDur);
        const nextDur = clamp((rawOut - origIn) / speed, 0.5, Math.max(0.5, upperDur));
        const effectiveOut = Number(clamp(origIn + nextDur * speed, 0, totalSec).toFixed(3));
        setDurationSec(nextDur, false);
        syncLayersForDuration(nextDur);
        seekPlayhead(effectiveOut, true);
      } else if (mode === 'left') {
        const rawMinIn = Math.max(0, origOut - maxStickerDur * speed);
        const rawMaxIn = Math.max(0, origOut - 0.5 * speed);
        const safeMinIn = Math.min(rawMinIn, rawMaxIn);
        const nextIn = Number(clamp(origIn + deltaSec, safeMinIn, rawMaxIn).toFixed(3));
        const maxPlayableDur = Math.max(0.5, (totalSec - nextIn) / speed);
        const upperDur = Math.min(maxStickerDur, maxPlayableDur);
        const nextDur = clamp((origOut - nextIn) / speed, 0.5, Math.max(0.5, upperDur));
        setTimeline({ inSec: nextIn }, false);
        setDurationSec(nextDur, false);
        syncLayersForDuration(nextDur);
        seekPlayhead(nextIn, true);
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
  // Pointer interactions: Shared-Lane Overlay / Multi-Video Bar Drag
  // Supports Zero-Layout-Shift Cross-Lane Merge, Drop Ghost, 15ms Flush Tolerance,
  // Magnetic Snapping, & Alt+Drag Duplicate!
  // -------------------------------------------------------------------------
  const startLayerBarDrag = (
    e: ReactPointerEvent<HTMLElement>,
    layer: Layer,
    mode: 'move' | 'left' | 'right',
    currentLaneIdx?: number,
  ) => {
    if (e.button !== 0 || layer.locked) return;
    e.preventDefault();
    e.stopPropagation();
    activeDragCleanupRef.current?.();

    const target = e.currentTarget;
    try {
      target.setPointerCapture(e.pointerId);
    } catch {
      // Synthetic pointer events may lack an active pointer ID
    }

    const isAltDuplicate = mode === 'move' && e.altKey && layer.type !== 'video';
    let activeLayerId = layer.id;
    let snap: EditorSnapshot | null = null;

    if (isAltDuplicate) {
      const cloned = duplicateLayerAt(layer.id, {
        trackIndex: currentLaneIdx ?? layer.trackIndex ?? 0,
      });
      if (!cloned) return;
      activeLayerId = cloned.id;
    } else {
      selectLayer(layer.id);
      snap = beginSnapshot();
    }

    setDraggingClipId(activeLayerId);

    const startX = e.clientX;
    const origStart = layer.startSec;
    const origEnd = layer.endSec;
    const origLane = currentLaneIdx ?? layer.trackIndex ?? 0;
    const clipDur = timeline.durationSec;
    const minSpan = 0.1;
    const snapTargets = collectSnapTargets(isAltDuplicate ? '' : layer.id);
    let changed = false;
    let pendingTargetLane: number | null = null;
    let latestRange: { startSec: number; endSec: number } = {
      startSec: origStart,
      endSec: origEnd,
    };

    // Frozen snapshot of all overlay clips per lane at drag start (never shifts mid-drag!)
    const laneClipsMap = new Map<number, Layer[]>();
    if (layer.type !== 'video') {
      overlayLayers.forEach((other, idx) => {
        if (other.id === activeLayerId) return;
        const lIdx = other.trackIndex ?? idx;
        const bucket = laneClipsMap.get(lIdx) ?? [];
        bucket.push(other);
        laneClipsMap.set(lIdx, bucket);
      });
    }

    const getNeighborsOnLane = (lane: number) => laneClipsMap.get(lane) ?? [];

    const origLaneNeighbors = getNeighborsOnLane(origLane);
    const origLeftNeighborEnd = origLaneNeighbors.reduce(
      (maxEnd, other) => (other.endSec <= origStart + 0.02 ? Math.max(maxEnd, other.endSec) : maxEnd),
      0,
    );
    const origRightNeighborStart = origLaneNeighbors.reduce(
      (minStart, other) =>
        other.startSec >= origEnd - 0.02 ? Math.min(minStart, other.startSec) : minStart,
      clipDur,
    );

    // 15ms touch tolerance: flush edge-to-edge clips (a.endSec === b.startSec) NEVER overlap!
    const laneFitsRange = (lane: number, s: number, end: number): boolean => {
      if (layer.type === 'video') return true;
      for (const other of getNeighborsOnLane(lane)) {
        if (rangesOverlap(s, end, other.startSec, other.endSec)) {
          return false;
        }
      }
      return true;
    };

    const findFreeLaneForRange = (s: number, end: number, preferred: number): number => {
      if (laneFitsRange(preferred, s, end)) return preferred;
      for (const { laneIdx } of overlayLanes) {
        if (laneFitsRange(laneIdx, s, end)) return laneIdx;
      }
      return newLaneIdx;
    };

    // Frozen lane bounding rects captured BEFORE any drag styling (100% locked to mouse Y!)
    const frozenLaneRects: Array<{ laneIdx: number; top: number; bottom: number }> = [];
    if (layer.type !== 'video') {
      for (const [laneIdx, rowEl] of laneRowRefs.current.entries()) {
        const r = rowEl.getBoundingClientRect();
        frozenLaneRects.push({ laneIdx, top: r.top, bottom: r.bottom });
      }
      frozenLaneRects.sort((a, b) => a.top - b.top);
    }

    const detectTargetLane = (clientY: number): number | null => {
      if (layer.type === 'video' || mode !== 'move' || frozenLaneRects.length === 0) return null;
      for (const r of frozenLaneRects) {
        if (clientY >= r.top && clientY <= r.bottom) return r.laneIdx;
      }
      const last = frozenLaneRects[frozenLaneRects.length - 1];
      if (clientY > last.bottom) return newLaneIdx;
      const first = frozenLaneRects[0];
      if (clientY < first.top) return first.laneIdx;
      return null;
    };

    const onMove = (ev: PointerEvent) => {
      const deltaTimelineSec = (ev.clientX - startX) / pxPerSec;
      const deltaClipSec = deltaTimelineSec / timelineSpeedFactor;
      const bypassSnap = ev.ctrlKey;
      changed = true;

      if (mode === 'move') {
        const span = origEnd - origStart;
        const candidateLane = detectTargetLane(ev.clientY);
        const hoveringDifferentLane =
          layer.type !== 'video' && candidateLane !== null && candidateLane !== origLane;

        // Only clamp horizontally against origLane's neighbors when pointer is STILL on origLane!
        // When hovering a different lane (e.g. dragging Track 2 -> Track 1 to merge), allow free
        // horizontal travel so Track 2's neighbors never block sliding into an open slot on Track 1!
        let minAllowedStart = 0;
        let maxAllowedStart = Math.max(0, clipDur - span);
        if (!hoveringDifferentLane && !isAltDuplicate && layer.type !== 'video') {
          minAllowedStart = Math.min(origStart, origLeftNeighborEnd);
          maxAllowedStart = Math.max(origStart, origRightNeighborStart - span);
        }

        let nextStart = clamp(origStart + deltaClipSec, minAllowedStart, maxAllowedStart);
        let nextEnd = clamp(nextStart + span, minSpan, clipDur);

        // Magnetic snap: assign EXACT neighbor edge value (no 2-decimal drift!) so flush merges stay exact
        const snapL = findMagneticSnap(nextStart, snapTargets, bypassSnap);
        const snapR = findMagneticSnap(nextEnd, snapTargets, bypassSnap);
        const distL = Math.abs(snapL.value - nextStart);
        const distR = Math.abs(snapR.value - nextEnd);

        let snappedAbs: number | null = null;
        if (snapL.snappedAbs !== null && (snapR.snappedAbs === null || distL <= distR)) {
          const candStart = clamp(snapL.value, minAllowedStart, maxAllowedStart);
          if (Math.abs(candStart - snapL.value) < 0.005) {
            nextStart = candStart;
            nextEnd = clamp(nextStart + span, minSpan, clipDur);
            snappedAbs = snapL.snappedAbs;
          }
        } else if (snapR.snappedAbs !== null) {
          const candStart = clamp(snapR.value - span, minAllowedStart, maxAllowedStart);
          if (Math.abs(candStart + span - snapR.value) < 0.005) {
            nextStart = candStart;
            nextEnd = clamp(nextStart + span, minSpan, clipDur);
            snappedAbs = snapR.snappedAbs;
          }
        }
        setSnapGuideSec(snappedAbs);

        const nextStartClean = Number(nextStart.toFixed(3));
        const nextEndClean = Number(nextEnd.toFixed(3));
        latestRange = { startSec: nextStartClean, endSec: nextEndClean };

        if (layer.type !== 'video') {
          if (hoveringDifferentLane && candidateLane !== null) {
            const fitsTarget =
              candidateLane === newLaneIdx ||
              laneFitsRange(candidateLane, nextStartClean, nextEndClean);
            if (fitsTarget) {
              pendingTargetLane = candidateLane;
              setHoverLaneIdx(candidateLane);
              setBlockedLaneIdx(null);
              setDropGhost(
                candidateLane === newLaneIdx
                  ? null
                  : {
                      laneIdx: candidateLane,
                      startSec: nextStartClean,
                      endSec: nextEndClean,
                      label: layer.name,
                    },
              );
            } else {
              pendingTargetLane = null;
              setHoverLaneIdx(null);
              setBlockedLaneIdx(candidateLane);
              setDropGhost(null);
            }
          } else {
            pendingTargetLane = null;
            setHoverLaneIdx(null);
            setBlockedLaneIdx(null);
            setDropGhost(null);
          }
        }

        // Update live horizontal preview without altering trackIndex until clean drop
        updateLayer(activeLayerId, { startSec: nextStartClean, endSec: nextEndClean }, false);
      } else if (mode === 'left') {
        const minStart = layer.type === 'video' ? 0 : origLeftNeighborEnd;
        const maxStart = Math.max(minStart, origEnd - minSpan);
        const rawStart = clamp(origStart + deltaClipSec, minStart, maxStart);
        const snapped = findMagneticSnap(rawStart, snapTargets, bypassSnap);
        const nextStart = clamp(snapped.value, minStart, maxStart);
        setSnapGuideSec(Math.abs(nextStart - snapped.value) < 0.005 ? snapped.snappedAbs : null);
        updateLayer(activeLayerId, { startSec: Number(nextStart.toFixed(3)) }, false);
      } else if (mode === 'right') {
        const maxEnd = layer.type === 'video' ? clipDur : Math.min(clipDur, origRightNeighborStart);
        const minEnd = Math.min(maxEnd, origStart + minSpan);
        const rawEnd = clamp(origEnd + deltaClipSec, minEnd, maxEnd);
        const snapped = findMagneticSnap(rawEnd, snapTargets, bypassSnap);
        const nextEnd = clamp(snapped.value, minEnd, maxEnd);
        setSnapGuideSec(Math.abs(nextEnd - snapped.value) < 0.005 ? snapped.snappedAbs : null);
        updateLayer(activeLayerId, { endSec: Number(nextEnd.toFixed(3)) }, false);
      }
    };

    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      if (activeDragCleanupRef.current === cleanup) activeDragCleanupRef.current = null;
      setSnapGuideSec(null);
      setDraggingClipId(null);
      setHoverLaneIdx(null);
      setBlockedLaneIdx(null);
      setDropGhost(null);
    };

    const onUp = () => {
      cleanup();
      if (mode === 'move' && layer.type !== 'video') {
        let finalLane = pendingTargetLane ?? origLane;
        if (finalLane !== newLaneIdx && !laneFitsRange(finalLane, latestRange.startSec, latestRange.endSec)) {
          // If dropped on a blocked cross-lane spot, bounce back cleanly to origLane (or free lane on Alt+Drag)
          if (!isAltDuplicate && laneFitsRange(origLane, latestRange.startSec, latestRange.endSec)) {
            finalLane = origLane;
          } else {
            finalLane = findFreeLaneForRange(latestRange.startSec, latestRange.endSec, finalLane);
          }
        }
        updateLayer(
          activeLayerId,
          {
            startSec: latestRange.startSec,
            endSec: latestRange.endSec,
            trackIndex: finalLane,
          },
          false,
        );
        changed = true;
      }
      if (changed && snap) commitSnapshot(snap);
    };

    activeDragCleanupRef.current = cleanup;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  // Context menu trigger on any timeline clip
  const openClipContextMenu = (e: ReactMouseEvent<HTMLElement>, layer: Layer) => {
    e.preventDefault();
    e.stopPropagation();
    selectLayer(layer.id);
    const menuW = 212;
    const menuH = 290;
    const x = Math.min(e.clientX, window.innerWidth - menuW - 8);
    const y = Math.min(e.clientY, window.innerHeight - menuH - 8);
    setCtxMenu({ x: Math.max(8, x), y: Math.max(8, y), layerId: layer.id });
  };

  // Ctrl+Wheel zooms timeline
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

  const setShuttle = (e: ReactMouseEvent<HTMLButtonElement>, rate: number) => {
    blurButton(e);
    if (rate === 0) {
      setTimeline({ isPlaying: false, shuttleRate: 1 }, false);
    } else {
      setTimeline({ isPlaying: true, shuttleRate: rate }, false);
    }
  };

  const playheadPx = secToPx(timeline.playheadSec);
  const inPx = secToPx(inSec);
  const outPx = secToPx(outSec);

  // Wave 7 (#103/#105): Keep dockHeight 100% invariant during drags (NEVER include draggingClipId!)
  const visibleLaneCount =
    (isMultiVideo ? videoLayers.length : 0) +
    (timeline.showLayerTracks ? Math.max(1, overlayLanes.length) : 0);
  const desiredExpandedHeight = Math.min(340, 178 + visibleLaneCount * LANE_ROW_H + 14);
  const maxResponsiveHeight = Math.max(178, Math.floor(windowHeight * 0.36));
  const dockHeight =
    timeline.showLayerTracks || isMultiVideo
      ? Math.min(desiredExpandedHeight, maxResponsiveHeight)
      : 178;

  const ctxLayer = ctxMenu ? layers.find((l) => l.id === ctxMenu.layerId) ?? null : null;
  const ctxCanSplit =
    ctxLayer !== null &&
    relPlayheadSec > ctxLayer.startSec + 0.05 &&
    relPlayheadSec < ctxLayer.endSec - 0.05;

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
            className="sb-tl-icon-btn"
            onMouseDown={preventButtonFocus}
            onClick={handleJumpToLoopStart}
            title="Jump to loop start (Home)"
            aria-label="Jump to loop start"
          >
            <SkipBack size={13} />
          </button>

          <button
            type="button"
            className={`sb-tl-btn play-fixed${timeline.isPlaying ? ' playing' : ''}`}
            onMouseDown={preventButtonFocus}
            onClick={handlePreviewToggle}
            title="Play / Pause Preview (Space)"
          >
            {timeline.isPlaying ? <Pause size={13} /> : <Play size={13} />}
            <span>{timeline.isPlaying ? 'Pause' : 'Preview'}</span>
          </button>

          <button
            type="button"
            className="sb-tl-icon-btn"
            onMouseDown={preventButtonFocus}
            onClick={(e) => {
              blurButton(e);
              stepFrame(-1);
            }}
            title="Previous Frame (←)"
            aria-label="Step backward 1 frame"
          >
            <ChevronLeft size={13} />
            <span className="mono">1f</span>
          </button>
          <button
            type="button"
            className="sb-tl-icon-btn"
            onMouseDown={preventButtonFocus}
            onClick={(e) => {
              blurButton(e);
              stepFrame(1);
            }}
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
            onMouseDown={preventButtonFocus}
            onClick={(e) =>
              setShuttle(e, timeline.isPlaying && timeline.shuttleRate === -1 ? -2 : -1)
            }
            title="Reverse Shuttle (J)"
          >
            J{timeline.isPlaying && timeline.shuttleRate < 0 ? ` ${timeline.shuttleRate}x` : ''}
          </button>
          <button
            type="button"
            className={`sb-tl-shuttle-btn${!timeline.isPlaying ? ' on' : ''}`}
            onMouseDown={preventButtonFocus}
            onClick={(e) => setShuttle(e, 0)}
            title="Stop / Pause (K)"
          >
            K
          </button>
          <button
            type="button"
            className={`sb-tl-shuttle-btn${timeline.isPlaying && timeline.shuttleRate > 0 ? ' on' : ''}`}
            onMouseDown={preventButtonFocus}
            onClick={(e) =>
              setShuttle(e, timeline.isPlaying && timeline.shuttleRate === 1 ? 2 : 1)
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

        {/* Tactile Start Frame, End Frame & Video Speed Steppers */}
        <div className="sb-tl-group">
          <div className="sb-tl-field" title="Sticker start frame in source video">
            <span className="sb-tl-field-lbl">
              Start<span className="sb-tl-field-lbl-long"> Frm</span>:
            </span>
            <div className="sb-tl-stepper">
              <StudioStepper
                compact
                ariaLabel="Start Frame"
                value={startFrame}
                min={0}
                max={maxStartFrame}
                step={1}
                disabled={!hasVideo || isMultiVideo}
                onChange={(frame) => setInSec(frame / fps, true)}
              />
            </div>
          </div>

          <div className="sb-tl-field" title="Sticker end frame (adjusts duration)">
            <span className="sb-tl-field-lbl">
              End<span className="sb-tl-field-lbl-long"> Frm</span>:
            </span>
            <div className="sb-tl-stepper">
              <StudioStepper
                compact
                ariaLabel="End Frame"
                value={endFrame}
                min={Math.min(minEndFrame, maxEndFrame)}
                max={Math.max(minEndFrame, maxEndFrame)}
                step={1}
                disabled={!hasVideo || isMultiVideo}
                onChange={(frame) => {
                  const targetOutSec = clamp(frame / fps, inSec + 0.5 * timeline.speed, totalSec);
                  const nextDur = clamp((targetOutSec - inSec) / timeline.speed, 0.5, maxStickerDur);
                  const effectiveOutSec = Number(clamp(inSec + nextDur * timeline.speed, 0, totalSec).toFixed(3));
                  setDurationSec(nextDur, true);
                  // Immediately preview the exact picked end frame on canvas
                  seekPlayhead(effectiveOutSec, true);
                }}
              />
            </div>
          </div>

          <div className="sb-tl-field" title="Video playback speed multiplier (0.25x–8.0x)">
            <span className="sb-tl-field-lbl">Speed:</span>
            <div className="sb-tl-stepper speed">
              <StudioStepper
                compact
                ariaLabel="Video Speed"
                value={timeline.speed}
                min={0.25}
                max={8.0}
                step={0.05}
                decimals={2}
                suffix="x"
                disabled={!hasVideo || isMultiVideo}
                onChange={(speed) => setTimeline({ speed }, true)}
              />
            </div>
          </div>
        </div>

        <div className="sb-tl-divider" />

        {/* Layer Timing Tracks Expand Toggle */}
        <button
          type="button"
          className={`sb-tl-btn layers-toggle${timeline.showLayerTracks ? ' active' : ''}`}
          onMouseDown={preventButtonFocus}
          onClick={(e) => {
            blurButton(e);
            setTimeline({ showLayerTracks: !timeline.showLayerTracks }, false);
          }}
          title="Show/Hide shared Premiere overlay timing lanes"
        >
          <Layers size={13} />
          <span className="sb-tl-layers-lbl">Tracks</span>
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
            onMouseDown={preventButtonFocus}
            onClick={(e) => {
              blurButton(e);
              setTimeline({ zoom: clamp(Number((timeline.zoom - 0.5).toFixed(2)), 1, 10) }, false);
            }}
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
            onMouseDown={preventButtonFocus}
            onClick={(e) => {
              blurButton(e);
              setTimeline({ zoom: clamp(Number((timeline.zoom + 0.5).toFixed(2)), 1, 10) }, false);
            }}
          >
            <ZoomIn size={12} />
          </button>
          {timeline.zoom > 1 && (
            <button
              type="button"
              className="sb-tl-icon-btn"
              title="Reset Timeline Zoom"
              aria-label="Reset timeline zoom"
              onMouseDown={preventButtonFocus}
              onClick={(e) => {
                blurButton(e);
                setTimeline({ zoom: 1 }, false);
              }}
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
                {isMultiVideo
                  ? `Video (${videoLayers.length} clips)`
                  : hasVideo
                    ? activeVideoAsset!.fileName
                    : 'Canvas Clip'}
              </span>
            </div>
            <div
              className="mono"
              style={{ fontSize: 10, color: 'var(--ink-muted, #635F56)', fontWeight: 600 }}
            >
              {isMultiVideo
                ? `0.00s – ${timeline.durationSec.toFixed(2)}s`
                : hasVideo
                  ? `In ${inSec.toFixed(2)}s · ${timeline.durationSec.toFixed(2)}s`
                  : `0.00s – ${timeline.durationSec.toFixed(2)}s`}
            </div>
          </div>

          {/* Multi-Video Individual Clip Lanes */}
          {isMultiVideo &&
            videoLayers
              .slice()
              .reverse()
              .map((vl, idx) => (
                <div
                  key={`vlbl-${vl.id}`}
                  className={`sb-tl-label-row${vl.id === selectedLayerId ? ' selected-lane' : ''}`}
                  style={{ cursor: 'pointer' }}
                  onClick={() => selectLayer(vl.id)}
                  title={`${vl.name} (${vl.startSec.toFixed(2)}s–${vl.endSec.toFixed(2)}s)`}
                >
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    V{videoLayers.length - idx} · <bdi>{vl.name}</bdi>
                  </span>
                </div>
              ))}

          {/* Shared Overlay Lanes (zero rows added/removed during drag!) */}
          {timeline.showLayerTracks &&
            (overlayLanes.length > 0 ? (
              overlayLanes.map(({ laneIdx, clips }, visualIdx) => {
                const hasSelected = clips.some((c) => c.id === selectedLayerId);
                return (
                  <div
                    key={`lane-lbl-${laneIdx}`}
                    className={`sb-tl-label-row${hasSelected ? ' selected-lane' : ''}${
                      hoverLaneIdx === laneIdx ? ' drop-lane' : ''
                    }`}
                    title={`Track ${overlayLanes.length - visualIdx} (${clips.length} clip${clips.length > 1 ? 's' : ''})`}
                  >
                    <span>Track {overlayLanes.length - visualIdx}</span>
                    <span className="mono" style={{ fontSize: 9.5 }}>
                      {clips.length}
                    </span>
                  </div>
                );
              })
            ) : (
              <div
                style={{
                  padding: '8px',
                  fontSize: 10.5,
                  color: 'var(--ink-subtle, #8C867B)',
                  fontStyle: 'italic',
                }}
              >
                No overlay tracks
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
              {hasVideo && !isMultiVideo && filmstripCells ? (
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
                    {isMultiVideo
                      ? `Multi-Video Timeline (${videoLayers.length} clips · 0.00s – ${timeline.durationSec.toFixed(2)}s)`
                      : hasVideo
                        ? activeVideoAsset?.proxyStatus === 'building'
                          ? `Building filmstrip & scrub proxy (${Math.round(activeVideoAsset.proxyProgressPct)}%)…`
                          : 'Video track ready — drag trim handles or scrub'
                        : `Transparent Canvas Timeline (0.00s – ${timeline.durationSec.toFixed(2)}s)`}
                  </span>
                </div>
              )}

              {/* Shaded outside regions + Draggable In/Out Trim Window (single-video mode) */}
              {hasVideo && !isMultiVideo && (
                <>
                  {inPx > 0 && <div className="sb-tl-dim" style={{ left: 0, width: `${inPx}px` }} />}
                  {outPx < trackWidth && (
                    <div className="sb-tl-dim" style={{ left: `${outPx}px`, right: 0 }} />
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

            {/* Multi-Video Clip Bars */}
            {isMultiVideo &&
              videoLayers
                .slice()
                .reverse()
                .map((vl) => {
                  const leftPx = secToPx(vl.startSec);
                  const rightPx = secToPx(vl.endSec);
                  const widthPx = Math.max(20, rightPx - leftPx);
                  return (
                    <div
                      key={`vbar-${vl.id}`}
                      className="sb-tl-layer-track"
                      onPointerDown={startScrub}
                    >
                      <div
                        className={`sb-tl-layer-bar type-video${
                          vl.id === selectedLayerId ? ' selected' : ''
                        }${!vl.visible ? ' hidden-layer' : ''}`}
                        style={{ left: `${leftPx}px`, width: `${widthPx}px` }}
                        onPointerDown={(e) => startLayerBarDrag(e, vl, 'move')}
                        onContextMenu={(e) => openClipContextMenu(e, vl)}
                        title={`${vl.name}: ${vl.startSec.toFixed(2)}s – ${vl.endSec.toFixed(2)}s (drag to reposition, right-click for actions)`}
                      >
                        <div
                          className="sb-tl-layer-handle left"
                          onPointerDown={(e) => startLayerBarDrag(e, vl, 'left')}
                          title="Trim video clip start"
                        />
                        <span
                          dir="ltr"
                          style={{ overflow: 'hidden', textOverflow: 'ellipsis', pointerEvents: 'none' }}
                        >
                          <bdi>{vl.name}</bdi> · {vl.startSec.toFixed(1)}–{vl.endSec.toFixed(1)}s
                        </span>
                        <div
                          className="sb-tl-layer-handle right"
                          onPointerDown={(e) => startLayerBarDrag(e, vl, 'right')}
                          title="Trim video clip end"
                        />
                      </div>
                    </div>
                  );
                })}

            {/* Expandable Premiere Shared Overlay Lanes */}
            {timeline.showLayerTracks &&
              (overlayLanes.length > 0 ? (
                <>
                  {overlayLanes.map(({ laneIdx, clips }) => {
                    const laneGhost = dropGhost && dropGhost.laneIdx === laneIdx ? dropGhost : null;
                    return (
                      <div
                        key={`lane-${laneIdx}`}
                        ref={(el) => {
                          if (el) laneRowRefs.current.set(laneIdx, el);
                          else laneRowRefs.current.delete(laneIdx);
                        }}
                        className={`sb-tl-layer-track${
                          hoverLaneIdx === laneIdx ? ' drop-target' : ''
                        }${blockedLaneIdx === laneIdx ? ' drop-blocked' : ''}`}
                        onPointerDown={startScrub}
                      >
                        {clips.map((layer) => {
                          const barStartSec = clipSecToAbsSec(layer.startSec);
                          const barEndSec = clipSecToAbsSec(layer.endSec);
                          const leftPx = secToPx(barStartSec);
                          const rightPx = secToPx(barEndSec);
                          const widthPx = Math.max(20, rightPx - leftPx);
                          const isBeingMovedElsewhere =
                            draggingClipId === layer.id &&
                            hoverLaneIdx !== null &&
                            hoverLaneIdx !== laneIdx;

                          return (
                            <div
                              key={layer.id}
                              className={`sb-tl-layer-bar type-${layer.type}${
                                layer.id === selectedLayerId ? ' selected' : ''
                              }${!layer.visible ? ' hidden-layer' : ''}`}
                              style={{
                                left: `${leftPx}px`,
                                width: `${widthPx}px`,
                                opacity: isBeingMovedElsewhere ? 0.35 : undefined,
                              }}
                              onPointerDown={(e) => startLayerBarDrag(e, layer, 'move', laneIdx)}
                              onContextMenu={(e) => openClipContextMenu(e, layer)}
                              title={`${layer.name}: ${layer.startSec.toFixed(2)}s – ${layer.endSec.toFixed(2)}s · Drag to move/merge across tracks · Alt+Drag to duplicate · Ctrl bypasses snap · Right-click menu`}
                            >
                              <div
                                className="sb-tl-layer-handle left"
                                onPointerDown={(e) => startLayerBarDrag(e, layer, 'left', laneIdx)}
                                title="Drag layer appear time (magnetically snaps; hold Ctrl to disable)"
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
                                onPointerDown={(e) => startLayerBarDrag(e, layer, 'right', laneIdx)}
                                title="Drag layer disappear time (magnetically snaps; hold Ctrl to disable)"
                              />
                            </div>
                          );
                        })}

                        {/* Crisp drop-ghost preview when merging onto another lane */}
                        {laneGhost && (
                          <div
                            className="sb-tl-drop-ghost"
                            style={{
                              left: `${secToPx(clipSecToAbsSec(laneGhost.startSec))}px`,
                              width: `${Math.max(
                                20,
                                secToPx(clipSecToAbsSec(laneGhost.endSec)) -
                                  secToPx(clipSecToAbsSec(laneGhost.startSec)),
                              )}px`,
                            }}
                          >
                            <bdi>{laneGhost.label}</bdi> · {laneGhost.startSec.toFixed(1)}–
                            {laneGhost.endSec.toFixed(1)}s
                          </div>
                        )}
                      </div>
                    );
                  })}

                  {/* Zero-layout-shift new-track drop overlay (appears only when dragging below last lane!) */}
                  {draggingClipId && hoverLaneIdx === newLaneIdx && (
                    <div className="sb-tl-new-lane-overlay active">
                      + Drop here to create new track
                    </div>
                  )}
                </>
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
                  Add a Text, Shape, Brush, or Image layer to arrange clips on shared tracks here.
                </div>
              ))}

            {/* Vertical Magnetic Snap Guide Line */}
            {snapGuideSec !== null && (
              <div
                className="sb-tl-snap-guide"
                style={{ left: `${secToPx(snapGuideSec)}px` }}
              />
            )}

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

      {/* Right-Click Clip Context Menu */}
      {ctxMenu && ctxLayer && (
        <div
          className="sb-ctx-menu"
          role="menu"
          style={{ left: `${ctxMenu.x}px`, top: `${ctxMenu.y}px` }}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            className="sb-ctx-item"
            onClick={() => {
              copySelectedLayer(ctxLayer.id);
              setCtxMenu(null);
            }}
          >
            <span className="sb-ctx-lbl">
              <Copy size={12} /> Copy
            </span>
            <span className="sb-ctx-kbd">Ctrl+C</span>
          </button>

          <button
            type="button"
            className="sb-ctx-item"
            disabled={!copiedLayer}
            onClick={() => {
              pasteLayerSmart();
              setCtxMenu(null);
            }}
          >
            <span className="sb-ctx-lbl">
              <ClipboardPaste size={12} /> Paste Next on Track
            </span>
            <span className="sb-ctx-kbd">Ctrl+V</span>
          </button>

          <button
            type="button"
            className="sb-ctx-item"
            onClick={() => {
              duplicateLayer(ctxLayer.id);
              setCtxMenu(null);
            }}
          >
            <span className="sb-ctx-lbl">
              <Copy size={12} /> Duplicate
            </span>
            <span className="sb-ctx-kbd">Ctrl+D</span>
          </button>

          <button
            type="button"
            className="sb-ctx-item"
            disabled={!ctxCanSplit || ctxLayer.locked}
            onClick={() => {
              splitLayerAtPlayhead(ctxLayer.id);
              setCtxMenu(null);
            }}
          >
            <span className="sb-ctx-lbl">
              <Scissors size={12} /> Split at Playhead
            </span>
            <span className="sb-ctx-kbd">Ctrl+B</span>
          </button>

          <div className="sb-ctx-sep" />

          <button
            type="button"
            className="sb-ctx-item"
            disabled={ctxLayer.locked || relPlayheadSec >= ctxLayer.endSec - 0.1}
            onClick={() => {
              updateLayer(ctxLayer.id, { startSec: Number(relPlayheadSec.toFixed(2)) });
              setCtxMenu(null);
            }}
          >
            <span className="sb-ctx-lbl">
              <ChevronRight size={12} /> Trim Start to Playhead
            </span>
          </button>

          <button
            type="button"
            className="sb-ctx-item"
            disabled={ctxLayer.locked || relPlayheadSec <= ctxLayer.startSec + 0.1}
            onClick={() => {
              updateLayer(ctxLayer.id, { endSec: Number(relPlayheadSec.toFixed(2)) });
              setCtxMenu(null);
            }}
          >
            <span className="sb-ctx-lbl">
              <ChevronLeft size={12} /> Trim End to Playhead
            </span>
          </button>

          <button
            type="button"
            className="sb-ctx-item"
            disabled={ctxLayer.locked}
            onClick={() => {
              updateLayer(ctxLayer.id, { startSec: 0, endSec: timeline.durationSec });
              setCtxMenu(null);
            }}
          >
            <span className="sb-ctx-lbl">
              <Maximize2 size={12} /> Fit Full Sticker Duration
            </span>
          </button>

          <div className="sb-ctx-sep" />

          <button
            type="button"
            className="sb-ctx-item"
            onClick={() => {
              updateLayer(ctxLayer.id, { locked: !ctxLayer.locked });
              setCtxMenu(null);
            }}
          >
            <span className="sb-ctx-lbl">
              {ctxLayer.locked ? <Unlock size={12} /> : <Lock size={12} />}
              {ctxLayer.locked ? 'Unlock' : 'Lock'}
            </span>
          </button>

          <button
            type="button"
            className="sb-ctx-item"
            onClick={() => {
              updateLayer(ctxLayer.id, { visible: !ctxLayer.visible });
              setCtxMenu(null);
            }}
          >
            <span className="sb-ctx-lbl">
              {ctxLayer.visible ? <EyeOff size={12} /> : <Eye size={12} />}
              {ctxLayer.visible ? 'Hide' : 'Show'}
            </span>
          </button>

          <button
            type="button"
            className="sb-ctx-item danger"
            disabled={ctxLayer.locked}
            onClick={() => {
              deleteLayer(ctxLayer.id);
              setCtxMenu(null);
            }}
          >
            <span className="sb-ctx-lbl">
              <Trash2 size={12} /> Delete
            </span>
            <span className="sb-ctx-kbd">Del</span>
          </button>
        </div>
      )}
    </section>
  );
}

export default TimelineDock;
