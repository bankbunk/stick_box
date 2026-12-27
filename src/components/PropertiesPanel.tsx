import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  AlignCenter,
  AlignHorizontalJustifyCenter,
  AlignLeft,
  AlignRight,
  ArrowRight,
  Badge,
  Check,
  ChevronDown,
  Circle,
  FlipHorizontal2,
  FlipVertical2,
  Italic,
  Maximize2,
  Minimize2,
  Minus,
  PenTool,
  RefreshCw,
  RotateCcw,
  RotateCw,
  Search,
  Sparkles,
  Square,
  Star,
  Trash2,
  Type,
  Upload,
} from 'lucide-react';
import { clamp, resolveTextDirection } from '../lib/format';
import { useEditor, type EditorSnapshot } from '../lib/store';
import { useAnchoredPopover } from '../lib/useAnchoredPopover';
import { StudioStepper } from './StudioStepper';
import {
  CANVAS_SIZE,
  type FreehandLayer,
  type FreehandPoint,
  type ImageLayer,
  type ShapeKind,
  type ShapeLayer,
  type SystemFontInfo,
  type TextLayer,
  type VideoLayer,
  type VideoMaskKind,
} from '../types';

const STUDIO_SWATCHES = [
  '#FFFFFF',
  '#2D2D2D',
  '#D32F2F',
  '#F5B700',
  '#1976D2',
  '#2E7D32',
  '#FF6D00',
  '#8E24AA',
];

const WEIGHT_LABELS: Record<number, string> = {
  100: '100 Thin',
  200: '200 ExtraLight',
  300: '300 Light',
  400: '400 Regular',
  500: '500 Medium',
  600: '600 SemiBold',
  700: '700 Bold',
  800: '800 ExtraBold',
  900: '900 Black',
};

const FONT_ROW_HEIGHT = 34;
const FONT_LIST_HEIGHT = 240; // ~7-8 visible rows + 3 overscan = ultra-fast for 3,230+ fonts
const FONT_OVERSCAN = 3;

const PROPERTIES_STYLES = `
.sb-prop {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  overflow: hidden;
  background: var(--bg-panel, #E8E4D9);
  color: var(--ink, #2D2D2D);
  font-family: var(--font-sans, 'Segoe UI Variable', 'Segoe UI', system-ui, sans-serif);
}
.sb-prop-hdr {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 9px 12px 7px;
  border-bottom: 1px solid var(--border-hair, #C8C2B4);
  flex-shrink: 0;
}
.sb-prop-title {
  font-size: 12px;
  font-weight: 900;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--ink-strong, #1A1A1A);
}
.sb-prop-pill {
  font-size: 10px;
  font-weight: 800;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  padding: 2px 7px;
  border-radius: 999px;
  background: var(--bg-panel-deep, #DFD9CA);
  border: 1px solid var(--border-hair, #C8C2B4);
  color: var(--ink-muted, #635F56);
}
.sb-prop-body {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-gutter: stable;
  padding: 10px 11px 18px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.sb-prop-body > * {
  flex-shrink: 0;
}
.sb-prop-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}
.sb-prop-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}
.sb-prop-grid2 {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 7px;
}
.sb-prop-lbl {
  font-size: 11px;
  font-weight: 700;
  color: var(--ink-muted, #635F56);
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.sb-prop-textarea {
  width: 100%;
  min-height: 62px;
  max-height: 130px;
  resize: vertical;
  padding: 7px 8px;
  border: 2px solid var(--border-ink, #2D2D2D);
  border-radius: var(--r-sm, 4px);
  background: var(--bg-surface, #FFFFFF);
  color: var(--ink-strong, #1A1A1A);
  font-size: 13px;
  line-height: 1.4;
  font-family: inherit;
  box-sizing: border-box;
}
.sb-prop-textarea:focus {
  outline: none;
  border-color: var(--selection, #1976D2);
}
.sb-prop-seg {
  display: flex;
  background: var(--bg-panel-deep, #DFD9CA);
  border: 1.5px solid var(--border-ink, #2D2D2D);
  border-radius: var(--r-sm, 4px);
  padding: 2px;
  gap: 2px;
}
.sb-prop-seg-btn {
  flex: 1 1 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  height: 24px;
  border: none;
  border-radius: 3px;
  background: transparent;
  color: var(--ink-muted, #635F56);
  font-size: 11px;
  font-weight: 700;
  cursor: pointer;
  padding: 0 5px;
  white-space: nowrap;
}
.sb-prop-seg-btn:hover {
  color: var(--ink-strong, #1A1A1A);
  background: rgba(45,45,45,0.08);
}
.sb-prop-seg-btn.active,
.sb-prop-seg-btn.active:hover {
  background: var(--ink, #2D2D2D);
  color: #FFFFFF;
}
.sb-prop-select {
  width: 100%;
  height: 28px;
  padding: 0 7px;
  border: 1.5px solid var(--border-ink, #2D2D2D);
  border-radius: var(--r-sm, 4px);
  background: var(--bg-surface, #FFFFFF);
  color: var(--ink-strong, #1A1A1A);
  font-size: 11.5px;
  font-weight: 600;
  cursor: pointer;
}
.sb-prop-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  height: 28px;
  padding: 0 9px;
  border: 1.5px solid var(--border-ink, #2D2D2D);
  border-radius: var(--r-sm, 4px);
  background: var(--bg-surface, #FFFFFF);
  color: var(--ink-strong, #1A1A1A);
  font-size: 11px;
  font-weight: 700;
  cursor: pointer;
  box-shadow: 0 1px 0 var(--border-ink, #2D2D2D);
}
.sb-prop-btn:hover:not(:disabled) {
  background: var(--bg-hover, #E2DDD0);
  color: var(--ink-strong, #1A1A1A);
}
.sb-prop-btn:active:not(:disabled) {
  transform: translateY(1px);
  box-shadow: none;
}
.sb-prop-btn.active {
  background: var(--ink, #2D2D2D);
  color: #FFFFFF;
}
.sb-prop-btn.active:hover:not(:disabled) {
  background: var(--ink-strong, #1A1A1A);
  color: #FFFFFF;
}
.sb-prop-btn.danger:hover:not(:disabled) {
  background: var(--accent, #D32F2F);
  border-color: var(--accent-hover, #B71C1C);
  color: #FFFFFF;
}
.sb-prop-range {
  width: 100%;
  accent-color: var(--ink, #2D2D2D);
  cursor: pointer;
  margin: 0;
}
.sb-prop-color-row {
  display: flex;
  align-items: center;
  gap: 6px;
}
.sb-prop-swatch-wrap {
  position: relative;
  width: 28px;
  height: 28px;
  border: 2px solid var(--border-ink, #2D2D2D);
  border-radius: var(--r-sm, 4px);
  overflow: hidden;
  flex-shrink: 0;
  cursor: pointer;
}
.sb-prop-swatch-input {
  position: absolute;
  inset: -4px;
  width: 38px;
  height: 38px;
  border: none;
  padding: 0;
  cursor: pointer;
}
.sb-prop-hex {
  width: 78px;
  height: 28px;
  padding: 0 6px;
  border: 1.5px solid var(--border-ink, #2D2D2D);
  border-radius: var(--r-sm, 4px);
  background: var(--bg-surface, #FFFFFF);
  color: var(--ink-strong, #1A1A1A);
  font-family: var(--font-mono, monospace);
  font-size: 11px;
  font-weight: 700;
  text-transform: uppercase;
}
.sb-prop-dots {
  display: flex;
  align-items: center;
  gap: 3px;
  flex-wrap: wrap;
}
.sb-prop-dot {
  width: 15px;
  height: 15px;
  border-radius: 3px;
  border: 1.5px solid rgba(45,45,45,0.55);
  cursor: pointer;
  padding: 0;
}
.sb-prop-dot:hover {
  transform: scale(1.15);
}
.sb-prop-details {
  border: 1.5px solid var(--border-hair, #C8C2B4);
  border-radius: var(--r-sm, 4px);
  background: var(--bg-surface-warm, #FAF8F3);
  overflow: hidden;
  flex-shrink: 0;
}
.sb-prop-summary {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 6px 8px;
  font-size: 11px;
  font-weight: 800;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--ink, #2D2D2D);
  cursor: pointer;
  list-style: none;
  user-select: none;
}
.sb-prop-summary:hover {
  background: var(--bg-hover, #E2DDD0);
}
.sb-prop-summary::-webkit-details-marker { display: none; }
.sb-prop-chev {
  transition: transform 140ms ease;
  transform: rotate(-90deg);
  flex-shrink: 0;
}
.sb-prop-details[open] > .sb-prop-summary .sb-prop-chev {
  transform: rotate(0deg);
}
.sb-prop-details-body {
  padding: 7px 8px 9px;
  border-top: 1px solid var(--border-soft, #DCD6C8);
  display: flex;
  flex-direction: column;
  gap: 7px;
}
.sb-prop-toggle {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  font-weight: 700;
  cursor: pointer;
}
.sb-prop-shape-grid {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 4px;
}
.sb-prop-shape-btn {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 2px;
  height: 40px;
  border: 1.5px solid var(--border-hair, #C8C2B4);
  border-radius: var(--r-sm, 4px);
  background: var(--bg-surface, #FFFFFF);
  color: var(--ink, #2D2D2D);
  font-size: 9.5px;
  font-weight: 700;
  cursor: pointer;
}
.sb-prop-shape-btn:hover {
  border-color: var(--border-ink, #2D2D2D);
  background: var(--bg-hover, #E2DDD0);
  color: var(--ink-strong, #1A1A1A);
}
.sb-prop-shape-btn.active,
.sb-prop-shape-btn.active:hover {
  background: var(--ink, #2D2D2D);
  border-color: var(--ink, #2D2D2D);
  color: #FFFFFF;
}
.sb-fp-trigger {
  width: 100%;
  height: 30px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 0 8px;
  border: 2px solid var(--border-ink, #2D2D2D);
  border-radius: var(--r-sm, 4px);
  background: var(--bg-surface, #FFFFFF);
  color: var(--ink-strong, #1A1A1A);
  font-size: 12.5px;
  font-weight: 700;
  cursor: pointer;
  text-align: left;
}
.sb-fp-trigger:hover {
  background: var(--bg-surface-warm, #FAF8F3);
}
.sb-fp-popover {
  width: 284px;
  padding: 0 !important;
  max-height: none !important;
  overflow: hidden !important;
  border: 2px solid var(--border-ink, #2D2D2D);
  border-radius: var(--r-md, 6px);
  background: var(--bg-surface, #FFFFFF);
  color: var(--ink, #2D2D2D);
  box-shadow: var(--shadow-popover, 4px 4px 0 rgba(45,45,45,0.18), 0 10px 28px rgba(45,45,45,0.14));
}
.sb-fp-top {
  padding: 8px;
  background: var(--bg-panel, #E8E4D9);
  border-bottom: 1px solid var(--border-hair, #C8C2B4);
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.sb-fp-search-wrap {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 0 7px;
  height: 28px;
  border: 1.5px solid var(--border-ink, #2D2D2D);
  border-radius: var(--r-sm, 4px);
  background: var(--bg-surface, #FFFFFF);
}
.sb-fp-search {
  flex: 1;
  border: none;
  outline: none;
  background: transparent;
  font-size: 12px;
  color: var(--ink-strong, #1A1A1A);
}
.sb-fp-chips {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}
.sb-fp-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 22px;
  padding: 0 8px;
  border-radius: 999px;
  border: 1.5px solid var(--border-ink, #2D2D2D);
  background: var(--bg-surface, #FFFFFF);
  color: var(--ink, #2D2D2D);
  font-size: 10.5px;
  font-weight: 800;
  cursor: pointer;
}
.sb-fp-chip:hover {
  background: var(--bg-hover, #E2DDD0);
  color: var(--ink-strong, #1A1A1A);
}
.sb-fp-chip.active {
  background: var(--accent, #D32F2F);
  border-color: var(--accent, #D32F2F);
  color: #FFFFFF;
}
.sb-fp-chip.active:hover {
  background: var(--accent-hover, #B71C1C);
  border-color: var(--accent-hover, #B71C1C);
  color: #FFFFFF;
}
.sb-fp-list {
  overflow-y: auto;
  position: relative;
}
.sb-fp-row {
  position: absolute;
  left: 0;
  right: 0;
  height: ${FONT_ROW_HEIGHT}px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 0 10px;
  border: none;
  border-bottom: 1px solid rgba(200,194,180,0.4);
  background: transparent;
  color: var(--ink-strong, #1A1A1A);
  cursor: pointer;
  text-align: left;
  width: 100%;
  box-sizing: border-box;
}
.sb-fp-row:hover {
  background: var(--bg-paper, #F3F0E8);
}
.sb-fp-row.active {
  background: var(--selection-soft, rgba(25,118,210,0.12));
  color: var(--selection, #1976D2);
}
.sb-fp-name {
  font-size: 13px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  flex: 1;
}
.sb-fp-sample {
  font-size: 12px;
  color: var(--ink-muted, #635F56);
  flex-shrink: 0;
}
.sb-prop-hint-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 6px;
}
.sb-prop-hint-btn {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 3px;
  padding: 8px;
  border: 1.5px solid var(--border-ink, #2D2D2D);
  border-radius: var(--r-sm, 4px);
  background: var(--bg-surface, #FFFFFF);
  color: var(--ink-strong, #1A1A1A);
  cursor: pointer;
  box-shadow: 0 2px 0 var(--border-ink, #2D2D2D);
  text-align: left;
}
.sb-prop-hint-btn:hover {
  background: var(--bg-hover, #E2DDD0);
  color: var(--ink-strong, #1A1A1A);
}
.sb-prop-hint-btn:active {
  transform: translateY(1px);
  box-shadow: 0 1px 0 var(--border-ink, #2D2D2D);
}
`;

// ---------------------------------------------------------------------------
// Ramer-Douglas-Peucker freehand path simplification
// ---------------------------------------------------------------------------
function perpendicularDist(p: FreehandPoint, a: FreehandPoint, b: FreehandPoint): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(p.x - a.x, p.y - a.y);
  const t = clamp(((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq, 0, 1);
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

function simplifyPoints(pts: FreehandPoint[], epsilon: number): FreehandPoint[] {
  if (pts.length <= 3) return pts;
  let maxDist = 0;
  let splitIdx = 0;
  const end = pts.length - 1;
  for (let i = 1; i < end; i++) {
    const d = perpendicularDist(pts[i], pts[0], pts[end]);
    if (d > maxDist) {
      maxDist = d;
      splitIdx = i;
    }
  }
  if (maxDist > epsilon) {
    const left = simplifyPoints(pts.slice(0, splitIdx + 1), epsilon);
    const right = simplifyPoints(pts.slice(splitIdx), epsilon);
    return [...left.slice(0, -1), ...right];
  }
  return [pts[0], pts[end]];
}

// ---------------------------------------------------------------------------
// Reusable Compact Color Field (swatch + hex + quick studio dots)
// ---------------------------------------------------------------------------
function ColorControl({
  value,
  onChange,
  showDots = true,
  ariaLabel = 'Color',
}: {
  value: string;
  onChange: (hex: string) => void;
  showDots?: boolean;
  ariaLabel?: string;
}) {
  const normalizedHex = /^#[0-9a-fA-F]{6}$/.test(value) ? value : '#2D2D2D';
  const [draft, setDraft] = useState(normalizedHex);

  useEffect(() => {
    setDraft(normalizedHex);
  }, [normalizedHex]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
      <div className="sb-prop-color-row">
        <div className="sb-prop-swatch-wrap" style={{ background: normalizedHex }}>
          <input
            type="color"
            className="sb-prop-swatch-input"
            aria-label={ariaLabel}
            value={normalizedHex}
            onChange={(e) => onChange(e.target.value)}
          />
        </div>
        <input
          type="text"
          className="sb-prop-hex"
          aria-label={`${ariaLabel} hex`}
          value={draft}
          onChange={(e) => {
            const v = e.target.value;
            setDraft(v);
            if (/^#[0-9a-fA-F]{6}$/.test(v)) onChange(v.toUpperCase());
          }}
          onBlur={() => {
            if (/^[0-9a-fA-F]{6}$/.test(draft)) {
              onChange(`#${draft.toUpperCase()}`);
            } else if (/^#[0-9a-fA-F]{6}$/.test(draft)) {
              onChange(draft.toUpperCase());
            } else {
              setDraft(normalizedHex);
            }
          }}
        />
        {showDots && (
          <div className="sb-prop-dots">
            {STUDIO_SWATCHES.map((sw) => (
              <button
                key={sw}
                type="button"
                className="sb-prop-dot"
                style={{
                  background: sw,
                  outline:
                    normalizedHex.toUpperCase() === sw ? '2px solid var(--selection, #1976D2)' : 'none',
                }}
                title={sw}
                aria-label={`Select color ${sw}`}
                onClick={() => onChange(sw)}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Parse & format CSS colors with alpha (preserves Drop Shadow opacity — M9)
// ---------------------------------------------------------------------------
function parseColorWithAlpha(raw: string): { hex: string; alpha: number } {
  const s = (raw || '').trim();
  const hexMatch = /^#([0-9a-fA-F]{6})$/.exec(s);
  if (hexMatch) return { hex: `#${hexMatch[1].toUpperCase()}`, alpha: 1 };
  const shortHex = /^#([0-9a-fA-F]{3})$/.exec(s);
  if (shortHex) {
    const [r, g, b] = shortHex[1].split('');
    return { hex: `#${r}${r}${g}${g}${b}${b}`.toUpperCase(), alpha: 1 };
  }
  const rgbaMatch =
    /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*,\s*([0-9.]+))?\s*\)$/i.exec(s);
  if (rgbaMatch) {
    const toHex = (n: string) => clamp(Number.parseInt(n, 10), 0, 255).toString(16).padStart(2, '0');
    const hex = `#${toHex(rgbaMatch[1])}${toHex(rgbaMatch[2])}${toHex(rgbaMatch[3])}`.toUpperCase();
    const alpha = rgbaMatch[4] !== undefined ? clamp(Number.parseFloat(rgbaMatch[4]), 0, 1) : 1;
    return { hex, alpha };
  }
  return { hex: '#000000', alpha: 0.55 };
}

function formatRgba(hex: string, alpha: number): string {
  const clean = /^#[0-9a-fA-F]{6}$/.test(hex) ? hex : '#000000';
  const r = Number.parseInt(clean.slice(1, 3), 16);
  const g = Number.parseInt(clean.slice(3, 5), 16);
  const b = Number.parseInt(clean.slice(5, 7), 16);
  const a = Number(clamp(alpha, 0, 1).toFixed(2));
  return `rgba(${r},${g},${b},${a})`;
}

// ---------------------------------------------------------------------------
// Collapsible Section Wrapper (<details>) — H9: always freely collapsible
// ---------------------------------------------------------------------------
function SectionBox({
  title,
  enabled,
  onToggleEnabled,
  defaultOpen = false,
  children,
}: {
  title: string;
  enabled?: boolean;
  onToggleEnabled?: (next: boolean) => void;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  const [isOpen, setIsOpen] = useState(() => Boolean(defaultOpen || enabled));
  const prevEnabledRef = useRef(Boolean(enabled));

  useEffect(() => {
    const nowEnabled = Boolean(enabled);
    if (!prevEnabledRef.current && nowEnabled) {
      setIsOpen(true);
    }
    prevEnabledRef.current = nowEnabled;
  }, [enabled]);

  return (
    <details
      className="sb-prop-details"
      open={isOpen}
      onToggle={(e) => setIsOpen(e.currentTarget.open)}
    >
      <summary className="sb-prop-summary">
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
          <ChevronDown size={12} className="sb-prop-chev" />
          {title}
        </span>
        {onToggleEnabled !== undefined && (
          <label
            className="sb-prop-toggle"
            onClick={(e) => e.stopPropagation()}
          >
            <input
              type="checkbox"
              checked={Boolean(enabled)}
              onChange={(e) => onToggleEnabled(e.target.checked)}
            />
            <span>{enabled ? 'On' : 'Off'}</span>
          </label>
        )}
      </summary>
      <div className="sb-prop-details-body">{children}</div>
    </details>
  );
}

// ---------------------------------------------------------------------------
// Shared Layer Timing Steppers (Show From / Hide At)
// ---------------------------------------------------------------------------
function LayerTimingControls({
  startSec,
  endSec,
  durationSec,
  onChange,
}: {
  startSec: number;
  endSec: number;
  durationSec: number;
  onChange: (patch: { startSec?: number; endSec?: number }) => void;
}) {
  return (
    <div className="sb-prop-grid2">
      <div className="sb-prop-field">
        <span className="sb-prop-lbl">Show From</span>
        <StudioStepper
          compact
          ariaLabel="Show From"
          value={startSec}
          min={0}
          max={Math.max(0, endSec - 0.1)}
          step={0.1}
          decimals={2}
          suffix="s"
          onChange={(nextStart) => onChange({ startSec: nextStart })}
        />
      </div>
      <div className="sb-prop-field">
        <span className="sb-prop-lbl">Hide At</span>
        <StudioStepper
          compact
          ariaLabel="Hide At"
          value={endSec}
          min={Math.min(durationSec, startSec + 0.1)}
          max={durationSec}
          step={0.1}
          decimals={2}
          suffix="s"
          onChange={(nextEnd) => onChange({ endSec: nextEnd })}
        />
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Ultra-Fast Virtualized Searchable System Font Picker (3,230+ fonts, zero lag)
// ---------------------------------------------------------------------------
function VirtualFontPicker({
  value,
  fonts,
  fontsLoaded,
  onSelect,
  onHoverPreview,
  onRefresh,
}: {
  value: string;
  fonts: SystemFontInfo[];
  fontsLoaded: boolean;
  onSelect: (font: SystemFontInfo) => void;
  onHoverPreview: (family: string | null) => void;
  onRefresh: () => void;
}) {
  const { popoverId, triggerRef, popoverRef, open, close, triggerStyle, popoverStyle, alignClass } =
    useAnchoredPopover({ align: 'end' });

  const [query, setQuery] = useState('');
  const [rtlOnly, setRtlOnly] = useState(false);
  const [scrollTop, setScrollTop] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const rtlCount = useMemo(
    () => fonts.reduce((n, f) => n + (f.hasArabicPersian ? 1 : 0), 0),
    [fonts],
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q && !rtlOnly) return fonts;
    return fonts.filter((f) => {
      if (rtlOnly && !f.hasArabicPersian) return false;
      if (q && !f.family.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [fonts, query, rtlOnly]);

  // Clear hover preview & focus search box on popover open/close
  useEffect(() => {
    if (open) {
      window.requestAnimationFrame(() => searchRef.current?.focus());
      // Scroll selected font into view when opening
      const idx = filtered.findIndex((f) => f.family.toLowerCase() === value.toLowerCase());
      if (idx >= 0 && listRef.current) {
        const nextTop = Math.max(0, idx * FONT_ROW_HEIGHT - FONT_LIST_HEIGHT / 3);
        listRef.current.scrollTop = nextTop;
        setScrollTop(nextTop);
      }
    } else {
      onHoverPreview(null);
    }
  }, [open]);

  // Reset scroll to top when filter changes
  useEffect(() => {
    if (listRef.current) listRef.current.scrollTop = 0;
    setScrollTop(0);
  }, [query, rtlOnly]);

  const viewportHeight =
    filtered.length === 0 ? 78 : Math.min(FONT_LIST_HEIGHT, filtered.length * FONT_ROW_HEIGHT);
  const startIndex = Math.max(0, Math.floor(scrollTop / FONT_ROW_HEIGHT) - FONT_OVERSCAN);
  const visibleCount = Math.ceil(viewportHeight / FONT_ROW_HEIGHT) + FONT_OVERSCAN * 2;
  const endIndex = Math.min(filtered.length, startIndex + visibleCount);
  const visibleSlice = filtered.slice(startIndex, endIndex);

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className="sb-fp-trigger"
        popoverTarget={popoverId}
        style={triggerStyle}
        title={`Font family: ${value} (${fonts.length} installed)`}
      >
        <span
          style={{
            fontFamily: `"${value}", var(--font-sans)`,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          {value}
        </span>
        <ChevronDown size={14} style={{ flexShrink: 0 }} />
      </button>

      <div
        ref={popoverRef}
        id={popoverId}
        popover="auto"
        className={`pop-panel sb-fp-popover ${alignClass}`}
        style={popoverStyle}
      >
        <div className="sb-fp-top">
          <div className="sb-fp-search-wrap">
            <Search size={13} style={{ color: 'var(--ink-muted, #635F56)', flexShrink: 0 }} />
            <input
              ref={searchRef}
              type="text"
              className="sb-fp-search"
              placeholder={
                fontsLoaded ? `Search ${fonts.length.toLocaleString()} fonts…` : 'Loading system fonts…'
              }
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <button
              type="button"
              style={{
                border: 'none',
                background: 'transparent',
                cursor: 'pointer',
                padding: 2,
                color: 'var(--ink-muted, #635F56)',
                display: 'inline-flex',
              }}
              title="Refresh installed system fonts"
              onClick={onRefresh}
            >
              <RefreshCw size={12} />
            </button>
          </div>

          <div className="sb-fp-chips">
            <button
              type="button"
              className={`sb-fp-chip${rtlOnly ? ' active' : ''}`}
              onClick={() => setRtlOnly((v) => !v)}
              title="Show only fonts with Persian / Arabic RTL glyphs"
            >
              <span>RTL / Persian</span>
              <span className="mono">({rtlCount})</span>
            </button>
            <span className="mono" style={{ fontSize: 10, color: 'var(--ink-muted, #635F56)' }}>
              {filtered.length.toLocaleString()} shown
            </span>
          </div>
        </div>

        <div
          ref={listRef}
          className="sb-fp-list"
          style={{ height: `${viewportHeight}px` }}
          onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
          onMouseLeave={() => onHoverPreview(null)}
        >
          {filtered.length === 0 ? (
            <div
              style={{
                padding: '28px 12px',
                textAlign: 'center',
                fontSize: 11.5,
                color: 'var(--ink-muted, #635F56)',
              }}
            >
              No matching fonts found.
            </div>
          ) : (
            <div style={{ height: `${filtered.length * FONT_ROW_HEIGHT}px`, position: 'relative' }}>
              {visibleSlice.map((font, offset) => {
                const idx = startIndex + offset;
                const isSelected = font.family.toLowerCase() === value.toLowerCase();
                return (
                  <button
                    key={font.family}
                    type="button"
                    className={`sb-fp-row${isSelected ? ' active' : ''}`}
                    style={{ top: `${idx * FONT_ROW_HEIGHT}px` }}
                    onMouseEnter={() => onHoverPreview(font.family)}
                    onClick={() => {
                      onHoverPreview(null);
                      onSelect(font);
                      close();
                    }}
                  >
                    <span
                      className="sb-fp-name"
                      style={{ fontFamily: `"${font.family}", var(--font-sans)` }}
                    >
                      {font.family}
                    </span>
                    <span
                      className="sb-fp-sample"
                      style={{ fontFamily: `"${font.family}", var(--font-sans)` }}
                    >
                      {font.hasArabicPersian ? 'RTL · Aa' : 'AaBb'}
                    </span>
                    {isSelected && <Check size={13} style={{ flexShrink: 0 }} />}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------
// Main PropertiesPanel Component
// ---------------------------------------------------------------------------
export function PropertiesPanel() {
  const {
    state,
    settings,
    fonts,
    fontsLoaded,
    selectedLayer,
    updateLayer,
    deleteLayer,
    setCanvasBg,
    setBackdrop,
    setPreviewFontFamily,
    saveSettings,
    refreshFonts,
    addTextLayer,
    addShapeLayer,
    setTool,
    pickAndImportMedia,
    beginSnapshot,
    commitSnapshot,
  } = useEditor();

  // Slider undo coalescing helper
  const dragSnapRef = useRef<EditorSnapshot | null>(null);
  const startSliderDrag = useCallback(() => {
    if (!dragSnapRef.current) dragSnapRef.current = beginSnapshot();
  }, [beginSnapshot]);
  const endSliderDrag = useCallback(() => {
    if (dragSnapRef.current) {
      commitSnapshot(dragSnapRef.current);
      dragSnapRef.current = null;
    }
  }, [commitSnapshot]);

  const badgeText = selectedLayer
    ? selectedLayer.type === 'freehand'
      ? 'BRUSH'
      : selectedLayer.type.toUpperCase()
    : 'CANVAS';

  return (
    <section className="properties-panel sb-prop" aria-label="Properties Inspector">
      <style>{PROPERTIES_STYLES}</style>

      <div className="sb-prop-hdr">
        <span className="sb-prop-title">PROPERTIES</span>
        <span className="sb-prop-pill">{badgeText}</span>
      </div>

      <div className="sb-prop-body">
        {!selectedLayer && (
          <CanvasInspector
            canvasBg={state.canvasBg}
            onChangeBg={setCanvasBg}
            onChangeBackdrop={setBackdrop}
            onAddText={() => addTextLayer('New Text')}
            onAddShape={() => addShapeLayer('rounded-rect')}
            onStartDraw={() => setTool('pen')}
            onImportMedia={() => pickAndImportMedia('all')}
          />
        )}

        {selectedLayer?.type === 'text' && (
          <TextInspector
            layer={selectedLayer}
            fonts={fonts}
            fontsLoaded={fontsLoaded}
            durationSec={state.timeline.durationSec}
            onUpdate={(patch, record = true) => updateLayer(selectedLayer.id, patch, record)}
            onHoverFont={setPreviewFontFamily}
            onRefreshFonts={() => refreshFonts(true)}
            onRememberTextPrefs={(prefs) => {
              void saveSettings({ ...settings, ...prefs });
            }}
            onSliderStart={startSliderDrag}
            onSliderEnd={endSliderDrag}
          />
        )}

        {selectedLayer?.type === 'shape' && (
          <ShapeInspector
            layer={selectedLayer}
            durationSec={state.timeline.durationSec}
            onUpdate={(patch, record = true) => updateLayer(selectedLayer.id, patch, record)}
            onSliderStart={startSliderDrag}
            onSliderEnd={endSliderDrag}
          />
        )}

        {selectedLayer?.type === 'freehand' && (
          <FreehandInspector
            layer={selectedLayer}
            durationSec={state.timeline.durationSec}
            onUpdate={(patch, record = true) => updateLayer(selectedLayer.id, patch, record)}
            onDelete={() => deleteLayer(selectedLayer.id)}
            onSliderStart={startSliderDrag}
            onSliderEnd={endSliderDrag}
          />
        )}

        {selectedLayer?.type === 'image' && (
          <ImageInspector
            layer={selectedLayer}
            asset={state.mediaBin.find((a) => a.id === selectedLayer.assetId) ?? null}
            durationSec={state.timeline.durationSec}
            onUpdate={(patch, record = true) => updateLayer(selectedLayer.id, patch, record)}
            onSliderStart={startSliderDrag}
            onSliderEnd={endSliderDrag}
          />
        )}

        {selectedLayer?.type === 'video' && (
          <VideoInspector
            layer={selectedLayer}
            onUpdate={(patch, record = true) => updateLayer(selectedLayer.id, patch, record)}
            onSliderStart={startSliderDrag}
            onSliderEnd={endSliderDrag}
          />
        )}
      </div>
    </section>
  );
}

// ===========================================================================
// 1. Text Layer Inspector
// ===========================================================================
function TextInspector({
  layer,
  fonts,
  fontsLoaded,
  durationSec,
  onUpdate,
  onHoverFont,
  onRefreshFonts,
  onRememberTextPrefs,
  onSliderStart,
  onSliderEnd,
}: {
  layer: TextLayer;
  fonts: SystemFontInfo[];
  fontsLoaded: boolean;
  durationSec: number;
  onUpdate: (patch: Partial<TextLayer>, recordHistory?: boolean) => void;
  onHoverFont: (family: string | null) => void;
  onRefreshFonts: () => void;
  onRememberTextPrefs: (prefs: {
    lastFontFamily?: string;
    lastFontWeight?: number;
    lastFontSize?: number;
    lastTextColor?: string;
  }) => void;
  onSliderStart: () => void;
  onSliderEnd: () => void;
}) {
  const matchedFont = useMemo(
    () => fonts.find((f) => f.family.toLowerCase() === layer.fontFamily.toLowerCase()) ?? null,
    [fonts, layer.fontFamily],
  );

  const availableWeights = useMemo(() => {
    const raw = matchedFont?.weights?.length ? matchedFont.weights : [400, 500, 600, 700, 800, 900];
    const set = new Set(raw);
    set.add(layer.fontWeight);
    return Array.from(set).sort((a, b) => a - b);
  }, [matchedFont, layer.fontWeight]);

  const resolvedDir = resolveTextDirection(layer.text, layer.dir);
  const parsedShadow = useMemo(() => parseColorWithAlpha(layer.shadowColor), [layer.shadowColor]);

  return (
    <>
      {/* Multiline RTL-aware text input */}
      <div className="sb-prop-field">
        <div className="sb-prop-lbl">
          <span>Text Content</span>
          <span className="mono" style={{ fontSize: 10 }}>
            {layer.dir === 'auto' ? `Auto → ${resolvedDir.toUpperCase()}` : layer.dir.toUpperCase()}
          </span>
        </div>
        <textarea
          className="sb-prop-textarea"
          dir={layer.dir === 'auto' ? 'auto' : layer.dir}
          value={layer.text}
          placeholder="Type sticker text…"
          style={{ fontFamily: `"${layer.fontFamily}", var(--font-sans)` }}
          onChange={(e) => {
            const nextText = e.target.value;
            const autoName = nextText.split('\n')[0].trim().slice(0, 22) || 'Text';
            const shouldSyncName =
              layer.name === 'New Text' ||
              layer.name === 'Text' ||
              layer.name === layer.text.split('\n')[0].trim().slice(0, 22);
            onUpdate(shouldSyncName ? { text: nextText, name: autoName } : { text: nextText });
          }}
        />
      </div>

      {/* Auto / RTL / LTR Direction Segmented Buttons */}
      <div className="sb-prop-field">
        <span className="sb-prop-lbl">Text Direction (Persian / RTL)</span>
        <div className="sb-prop-seg" role="group" aria-label="Text direction">
          {(['auto', 'rtl', 'ltr'] as const).map((d) => (
            <button
              key={d}
              type="button"
              className={`sb-prop-seg-btn${layer.dir === d ? ' active' : ''}`}
              onClick={() => onUpdate({ dir: d })}
            >
              {d === 'auto' ? 'Auto' : d === 'rtl' ? 'RTL' : 'LTR'}
            </button>
          ))}
        </div>
      </div>

      {/* Virtualized Searchable System Font Picker */}
      <div className="sb-prop-field">
        <span className="sb-prop-lbl">Font Family</span>
        <VirtualFontPicker
          value={layer.fontFamily}
          fonts={fonts}
          fontsLoaded={fontsLoaded}
          onHoverPreview={onHoverFont}
          onRefresh={onRefreshFonts}
          onSelect={(font) => {
            // Pick closest available weight in newly selected font
            const ws = font.weights.length > 0 ? font.weights : [400, 700];
            const bestWeight = ws.reduce((best, cur) =>
              Math.abs(cur - layer.fontWeight) < Math.abs(best - layer.fontWeight) ? cur : best,
            );
            onUpdate({ fontFamily: font.family, fontWeight: bestWeight });
            onRememberTextPrefs({ lastFontFamily: font.family, lastFontWeight: bestWeight });
          }}
        />
      </div>

      {/* Weight + Italic */}
      <div className="sb-prop-row">
        <div className="sb-prop-field" style={{ flex: 1 }}>
          <span className="sb-prop-lbl">Weight</span>
          <select
            className="sb-prop-select"
            value={layer.fontWeight}
            onChange={(e) => {
              const fontWeight = Number(e.target.value);
              onUpdate({ fontWeight });
              onRememberTextPrefs({ lastFontWeight: fontWeight });
            }}
          >
            {availableWeights.map((w) => (
              <option key={w} value={w}>
                {WEIGHT_LABELS[w] ?? `${w}`}
              </option>
            ))}
          </select>
        </div>
        <div className="sb-prop-field" style={{ width: 54 }}>
          <span className="sb-prop-lbl">Style</span>
          <button
            type="button"
            className={`sb-prop-btn${layer.italic ? ' active' : ''}`}
            title="Toggle Italic"
            onClick={() => onUpdate({ italic: !layer.italic })}
          >
            <Italic size={13} />
          </button>
        </div>
      </div>

      {/* Size & Line Height Steppers */}
      <div className="sb-prop-grid2">
        <div className="sb-prop-field">
          <span className="sb-prop-lbl">Font Size</span>
          <StudioStepper
            compact
            ariaLabel="Font Size"
            value={layer.fontSize}
            min={10}
            max={220}
            step={2}
            suffix="px"
            onChange={(fontSize) => {
              onUpdate({ fontSize });
              onRememberTextPrefs({ lastFontSize: fontSize });
            }}
          />
        </div>
        <div className="sb-prop-field">
          <span className="sb-prop-lbl">Line Height</span>
          <StudioStepper
            compact
            ariaLabel="Line Height"
            value={layer.lineHeight}
            min={0.8}
            max={2.4}
            step={0.05}
            decimals={2}
            onChange={(lineHeight) => onUpdate({ lineHeight })}
          />
        </div>
      </div>

      {/* Text Fill Color */}
      <div className="sb-prop-field">
        <span className="sb-prop-lbl">Text Color</span>
        <ColorControl
          ariaLabel="Text Color"
          value={layer.color}
          onChange={(color) => {
            onUpdate({ color });
            onRememberTextPrefs({ lastTextColor: color });
          }}
        />
      </div>

      {/* Alignment + Center on Canvas */}
      <div className="sb-prop-row">
        <div className="sb-prop-seg" style={{ flex: 1 }} role="group" aria-label="Text alignment">
          <button
            type="button"
            className={`sb-prop-seg-btn${layer.align === 'left' ? ' active' : ''}`}
            title="Align Left"
            onClick={() => onUpdate({ align: 'left' })}
          >
            <AlignLeft size={13} />
          </button>
          <button
            type="button"
            className={`sb-prop-seg-btn${layer.align === 'center' ? ' active' : ''}`}
            title="Align Center"
            onClick={() => onUpdate({ align: 'center' })}
          >
            <AlignCenter size={13} />
          </button>
          <button
            type="button"
            className={`sb-prop-seg-btn${layer.align === 'right' ? ' active' : ''}`}
            title="Align Right"
            onClick={() => onUpdate({ align: 'right' })}
          >
            <AlignRight size={13} />
          </button>
        </div>

        <button
          type="button"
          className="sb-prop-btn"
          title="Center text on 512×512 canvas"
          onClick={() => onUpdate({ x: CANVAS_SIZE / 2, y: CANVAS_SIZE / 2 })}
        >
          <AlignHorizontalJustifyCenter size={13} />
          <span>Center</span>
        </button>
      </div>

      {/* Collapsible Stroke / Outline */}
      <SectionBox
        title="Stroke / Outline"
        enabled={layer.strokeEnabled}
        onToggleEnabled={(strokeEnabled) => onUpdate({ strokeEnabled })}
      >
        <ColorControl
          ariaLabel="Stroke Color"
          value={layer.strokeColor}
          showDots={false}
          onChange={(strokeColor) => onUpdate({ strokeColor })}
        />
        <div className="sb-prop-field">
          <div className="sb-prop-lbl">
            <span>Width</span>
            <span className="mono">{layer.strokeWidth}px</span>
          </div>
          <input
            type="range"
            className="studio-range sb-prop-range"
            min={0}
            max={24}
            step={1}
            value={layer.strokeWidth}
            onPointerDown={onSliderStart}
            onPointerUp={onSliderEnd}
            onChange={(e) => onUpdate({ strokeWidth: Number(e.target.value) }, false)}
          />
        </div>
      </SectionBox>

      {/* Collapsible Drop Shadow */}
      <SectionBox
        title="Drop Shadow"
        enabled={layer.shadowEnabled}
        onToggleEnabled={(shadowEnabled) => onUpdate({ shadowEnabled })}
      >
        <ColorControl
          ariaLabel="Shadow Color"
          value={parsedShadow.hex}
          showDots={false}
          onChange={(hex) => onUpdate({ shadowColor: formatRgba(hex, parsedShadow.alpha) })}
        />
        <div className="sb-prop-field">
          <div className="sb-prop-lbl">
            <span>Shadow Opacity</span>
            <span className="mono">{Math.round(parsedShadow.alpha * 100)}%</span>
          </div>
          <input
            type="range"
            className="studio-range sb-prop-range"
            min={0.05}
            max={1}
            step={0.05}
            value={parsedShadow.alpha}
            onPointerDown={onSliderStart}
            onPointerUp={onSliderEnd}
            onChange={(e) =>
              onUpdate({ shadowColor: formatRgba(parsedShadow.hex, Number(e.target.value)) }, false)
            }
          />
        </div>
        <div className="sb-prop-field">
          <div className="sb-prop-lbl">
            <span>Blur</span>
            <span className="mono">{layer.shadowBlur}px</span>
          </div>
          <input
            type="range"
            className="studio-range sb-prop-range"
            min={0}
            max={32}
            step={1}
            value={layer.shadowBlur}
            onPointerDown={onSliderStart}
            onPointerUp={onSliderEnd}
            onChange={(e) => onUpdate({ shadowBlur: Number(e.target.value) }, false)}
          />
        </div>
        <div className="sb-prop-grid2">
          <div className="sb-prop-field">
            <span className="sb-prop-lbl">Offset X</span>
            <StudioStepper
              compact
              value={layer.shadowX}
              min={-24}
              max={24}
              step={1}
              suffix="px"
              onChange={(shadowX) => onUpdate({ shadowX })}
            />
          </div>
          <div className="sb-prop-field">
            <span className="sb-prop-lbl">Offset Y</span>
            <StudioStepper
              compact
              value={layer.shadowY}
              min={-24}
              max={24}
              step={1}
              suffix="px"
              onChange={(shadowY) => onUpdate({ shadowY })}
            />
          </div>
        </div>
      </SectionBox>

      {/* Collapsible Background Pill */}
      <SectionBox
        title="Background Pill"
        enabled={layer.bgEnabled}
        onToggleEnabled={(bgEnabled) => onUpdate({ bgEnabled })}
      >
        <ColorControl
          ariaLabel="Background Pill Color"
          value={layer.bgColor}
          showDots={false}
          onChange={(bgColor) => onUpdate({ bgColor })}
        />
        <div className="sb-prop-field">
          <div className="sb-prop-lbl">
            <span>Pill Opacity</span>
            <span className="mono">{Math.round(layer.bgOpacity * 100)}%</span>
          </div>
          <input
            type="range"
            className="studio-range sb-prop-range"
            min={0.05}
            max={1}
            step={0.05}
            value={layer.bgOpacity}
            onPointerDown={onSliderStart}
            onPointerUp={onSliderEnd}
            onChange={(e) => onUpdate({ bgOpacity: Number(e.target.value) }, false)}
          />
        </div>
        <div className="sb-prop-grid2">
          <div className="sb-prop-field">
            <span className="sb-prop-lbl">Pad X</span>
            <StudioStepper
              compact
              value={layer.bgPaddingX}
              min={0}
              max={64}
              step={2}
              suffix="px"
              onChange={(bgPaddingX) => onUpdate({ bgPaddingX })}
            />
          </div>
          <div className="sb-prop-field">
            <span className="sb-prop-lbl">Pad Y</span>
            <StudioStepper
              compact
              value={layer.bgPaddingY}
              min={0}
              max={48}
              step={2}
              suffix="px"
              onChange={(bgPaddingY) => onUpdate({ bgPaddingY })}
            />
          </div>
        </div>
        <div className="sb-prop-field">
          <span className="sb-prop-lbl">Corner Radius</span>
          <StudioStepper
            compact
            value={layer.bgRadius}
            min={0}
            max={48}
            step={2}
            suffix="px"
            onChange={(bgRadius) => onUpdate({ bgRadius })}
          />
        </div>
      </SectionBox>

      {/* Transform, Opacity & Rotation */}
      <SectionBox title="Opacity & Transform" defaultOpen>
        <div className="sb-prop-field">
          <div className="sb-prop-lbl">
            <span>Opacity</span>
            <span className="mono">{Math.round(layer.opacity * 100)}%</span>
          </div>
          <input
            type="range"
            className="studio-range sb-prop-range"
            min={0}
            max={1}
            step={0.02}
            value={layer.opacity}
            onPointerDown={onSliderStart}
            onPointerUp={onSliderEnd}
            onChange={(e) => onUpdate({ opacity: Number(e.target.value) }, false)}
          />
        </div>
        <div className="sb-prop-grid2">
          <div className="sb-prop-field">
            <span className="sb-prop-lbl">Rotation</span>
            <StudioStepper
              compact
              value={layer.rotationDeg}
              min={-180}
              max={180}
              step={5}
              suffix="°"
              onChange={(rotationDeg) => onUpdate({ rotationDeg })}
            />
          </div>
          <div className="sb-prop-field">
            <span className="sb-prop-lbl">Wrap Width</span>
            <StudioStepper
              compact
              value={layer.width}
              min={80}
              max={CANVAS_SIZE}
              step={8}
              suffix="px"
              onChange={(width) => onUpdate({ width })}
            />
          </div>
        </div>
        <LayerTimingControls
          startSec={layer.startSec}
          endSec={layer.endSec}
          durationSec={durationSec}
          onChange={(patch) => onUpdate(patch)}
        />
      </SectionBox>
    </>
  );
}

// ===========================================================================
// 2. Shape Layer Inspector
// ===========================================================================
const SHAPE_OPTIONS: Array<{ kind: ShapeKind; label: string; icon: ReactNode }> = [
  { kind: 'rect', label: 'Rect', icon: <Square size={14} /> },
  { kind: 'rounded-rect', label: 'Rounded', icon: <Square size={14} style={{ borderRadius: 4 }} /> },
  { kind: 'ellipse', label: 'Circle', icon: <Circle size={14} /> },
  { kind: 'line', label: 'Line', icon: <Minus size={14} /> },
  { kind: 'arrow', label: 'Arrow', icon: <ArrowRight size={14} /> },
  { kind: 'star', label: 'Star', icon: <Star size={14} /> },
  { kind: 'badge', label: 'Badge', icon: <Badge size={14} /> },
];

function ShapeInspector({
  layer,
  durationSec,
  onUpdate,
  onSliderStart,
  onSliderEnd,
}: {
  layer: ShapeLayer;
  durationSec: number;
  onUpdate: (patch: Partial<ShapeLayer>, recordHistory?: boolean) => void;
  onSliderStart: () => void;
  onSliderEnd: () => void;
}) {
  const isLineLike = layer.shape === 'line' || layer.shape === 'arrow';

  return (
    <>
      <div className="sb-prop-field">
        <span className="sb-prop-lbl">Shape Kind</span>
        <div className="sb-prop-shape-grid">
          {SHAPE_OPTIONS.map((opt) => (
            <button
              key={opt.kind}
              type="button"
              className={`sb-prop-shape-btn${layer.shape === opt.kind ? ' active' : ''}`}
              onClick={() =>
                onUpdate({
                  shape: opt.kind,
                  cornerRadius: opt.kind === 'rounded-rect' && layer.cornerRadius === 0 ? 24 : layer.cornerRadius,
                })
              }
            >
              {opt.icon}
              <span>{opt.label}</span>
            </button>
          ))}
        </div>
      </div>

      {/* Fill Color + Transparent Fill Toggle */}
      {!isLineLike && (
        <div className="sb-prop-field">
          <div className="sb-prop-lbl">
            <span>Fill</span>
            <label className="sb-prop-toggle">
              <input
                type="checkbox"
                checked={!layer.fillEnabled}
                onChange={(e) => onUpdate({ fillEnabled: !e.target.checked })}
              />
              <span>Transparent</span>
            </label>
          </div>
          {layer.fillEnabled && (
            <ColorControl
              ariaLabel="Shape Fill Color"
              value={layer.fillColor}
              onChange={(fillColor) => onUpdate({ fillColor })}
            />
          )}
        </div>
      )}

      {/* Stroke Color & Width */}
      <SectionBox
        title="Stroke"
        enabled={layer.strokeEnabled}
        onToggleEnabled={(strokeEnabled) => onUpdate({ strokeEnabled })}
        defaultOpen
      >
        <ColorControl
          ariaLabel="Shape Stroke Color"
          value={layer.strokeColor}
          showDots={false}
          onChange={(strokeColor) => onUpdate({ strokeColor })}
        />
        <div className="sb-prop-row">
          <div className="sb-prop-field" style={{ flex: 1 }}>
            <div className="sb-prop-lbl">
              <span>Width</span>
              <span className="mono">{layer.strokeWidth}px</span>
            </div>
            <input
              type="range"
              className="studio-range sb-prop-range"
              min={1}
              max={32}
              step={1}
              value={layer.strokeWidth}
              onPointerDown={onSliderStart}
              onPointerUp={onSliderEnd}
              onChange={(e) => onUpdate({ strokeWidth: Number(e.target.value) }, false)}
            />
          </div>
          <label className="sb-prop-toggle" style={{ paddingTop: 12 }}>
            <input
              type="checkbox"
              checked={layer.dashed}
              onChange={(e) => onUpdate({ dashed: e.target.checked })}
            />
            <span>Dashed</span>
          </label>
        </div>
      </SectionBox>

      {/* Corner Radius for Rect / Rounded Rect */}
      {(layer.shape === 'rounded-rect' || layer.shape === 'rect') && (
        <div className="sb-prop-field">
          <div className="sb-prop-lbl">
            <span>Corner Radius</span>
            <span className="mono">{layer.cornerRadius}px</span>
          </div>
          <input
            type="range"
            className="studio-range sb-prop-range"
            min={0}
            max={120}
            step={2}
            value={layer.cornerRadius}
            onPointerDown={onSliderStart}
            onPointerUp={onSliderEnd}
            onChange={(e) =>
              onUpdate(
                {
                  cornerRadius: Number(e.target.value),
                  shape: Number(e.target.value) > 0 ? 'rounded-rect' : 'rect',
                },
                false,
              )
            }
          />
        </div>
      )}

      {/* Star / Badge Points */}
      {(layer.shape === 'star' || layer.shape === 'badge') && (
        <div className="sb-prop-grid2">
          <div className="sb-prop-field">
            <span className="sb-prop-lbl">Points</span>
            <StudioStepper
              compact
              value={layer.starPoints}
              min={3}
              max={24}
              step={1}
              onChange={(starPoints) => onUpdate({ starPoints })}
            />
          </div>
          <div className="sb-prop-field">
            <span className="sb-prop-lbl">Inner Ratio</span>
            <StudioStepper
              compact
              value={layer.innerRatio}
              min={0.2}
              max={0.9}
              step={0.05}
              decimals={2}
              onChange={(innerRatio) => onUpdate({ innerRatio })}
            />
          </div>
        </div>
      )}

      {/* Opacity, Rotation, Center */}
      <div className="sb-prop-field">
        <div className="sb-prop-lbl">
          <span>Opacity</span>
          <span className="mono">{Math.round(layer.opacity * 100)}%</span>
        </div>
        <input
          type="range"
          className="studio-range sb-prop-range"
          min={0}
          max={1}
          step={0.02}
          value={layer.opacity}
          onPointerDown={onSliderStart}
          onPointerUp={onSliderEnd}
          onChange={(e) => onUpdate({ opacity: Number(e.target.value) }, false)}
        />
      </div>

      <div className="sb-prop-grid2">
        <div className="sb-prop-field">
          <span className="sb-prop-lbl">Rotation</span>
          <StudioStepper
            compact
            value={layer.rotationDeg}
            min={-180}
            max={180}
            step={5}
            suffix="°"
            onChange={(rotationDeg) => onUpdate({ rotationDeg })}
          />
        </div>
        <div className="sb-prop-field" style={{ justifyContent: 'flex-end' }}>
          <button
            type="button"
            className="sb-prop-btn"
            style={{ width: '100%' }}
            onClick={() => onUpdate({ x: CANVAS_SIZE / 2, y: CANVAS_SIZE / 2 })}
          >
            <AlignHorizontalJustifyCenter size={13} />
            <span>Center</span>
          </button>
        </div>
      </div>

      <SectionBox title="Timing">
        <LayerTimingControls
          startSec={layer.startSec}
          endSec={layer.endSec}
          durationSec={durationSec}
          onChange={(patch) => onUpdate(patch)}
        />
      </SectionBox>
    </>
  );
}

// ===========================================================================
// 3. Freehand Brush Layer Inspector
// ===========================================================================
function FreehandInspector({
  layer,
  durationSec,
  onUpdate,
  onDelete,
  onSliderStart,
  onSliderEnd,
}: {
  layer: FreehandLayer;
  durationSec: number;
  onUpdate: (patch: Partial<FreehandLayer>, recordHistory?: boolean) => void;
  onDelete: () => void;
  onSliderStart: () => void;
  onSliderEnd: () => void;
}) {
  return (
    <>
      <div className="sb-prop-field">
        <span className="sb-prop-lbl">Stroke Color</span>
        <ColorControl
          ariaLabel="Brush Color"
          value={layer.strokeColor}
          onChange={(strokeColor) => onUpdate({ strokeColor })}
        />
      </div>

      <div className="sb-prop-field">
        <div className="sb-prop-lbl">
          <span>Brush Width</span>
          <span className="mono">{layer.strokeWidth}px</span>
        </div>
        <input
          type="range"
          className="studio-range sb-prop-range"
          min={1}
          max={48}
          step={1}
          value={layer.strokeWidth}
          onPointerDown={onSliderStart}
          onPointerUp={onSliderEnd}
          onChange={(e) => onUpdate({ strokeWidth: Number(e.target.value) }, false)}
        />
      </div>

      <div className="sb-prop-field">
        <div className="sb-prop-lbl">
          <span>Opacity</span>
          <span className="mono">{Math.round(layer.opacity * 100)}%</span>
        </div>
        <input
          type="range"
          className="studio-range sb-prop-range"
          min={0}
          max={1}
          step={0.02}
          value={layer.opacity}
          onPointerDown={onSliderStart}
          onPointerUp={onSliderEnd}
          onChange={(e) => onUpdate({ opacity: Number(e.target.value) }, false)}
        />
      </div>

      <div className="sb-prop-grid2">
        <div className="sb-prop-field">
          <span className="sb-prop-lbl">Rotation</span>
          <StudioStepper
            compact
            value={layer.rotationDeg}
            min={-180}
            max={180}
            step={5}
            suffix="°"
            onChange={(rotationDeg) => onUpdate({ rotationDeg })}
          />
        </div>
        <div className="sb-prop-field">
          <span className="sb-prop-lbl">Path Points</span>
          <div
            className="mono"
            style={{
              height: 28,
              display: 'flex',
              alignItems: 'center',
              padding: '0 8px',
              borderRadius: 4,
              background: 'var(--bg-panel-deep, #DFD9CA)',
              fontSize: 11.5,
              fontWeight: 700,
            }}
          >
            {layer.points.length} pts
          </div>
        </div>
      </div>

      <div className="sb-prop-grid2">
        <button
          type="button"
          className="sb-prop-btn"
          disabled={layer.points.length <= 4}
          title="Smooth & reduce anchor points using Ramer-Douglas-Peucker"
          onClick={() => {
            const simplified = simplifyPoints(layer.points, 2.5);
            onUpdate({ points: simplified });
          }}
        >
          <Sparkles size={13} />
          <span>Simplify</span>
        </button>
        <button
          type="button"
          className="sb-prop-btn danger"
          title="Clear / delete this freehand stroke"
          onClick={onDelete}
        >
          <Trash2 size={13} />
          <span>Clear Stroke</span>
        </button>
      </div>

      <SectionBox title="Timing">
        <LayerTimingControls
          startSec={layer.startSec}
          endSec={layer.endSec}
          durationSec={durationSec}
          onChange={(patch) => onUpdate(patch)}
        />
      </SectionBox>
    </>
  );
}

// ===========================================================================
// 4. Image Layer Inspector
// ===========================================================================
function ImageInspector({
  layer,
  asset,
  durationSec,
  onUpdate,
  onSliderStart,
  onSliderEnd,
}: {
  layer: ImageLayer;
  asset: { width: number; height: number } | null;
  durationSec: number;
  onUpdate: (patch: Partial<ImageLayer>, recordHistory?: boolean) => void;
  onSliderStart: () => void;
  onSliderEnd: () => void;
}) {
  const aspect =
    asset && asset.width > 0 && asset.height > 0
      ? asset.width / asset.height
      : layer.width / Math.max(1, layer.height);

  const fitCanvas = () => {
    const w = aspect >= 1 ? CANVAS_SIZE : Math.round(CANVAS_SIZE * aspect);
    const h = aspect >= 1 ? Math.round(CANVAS_SIZE / aspect) : CANVAS_SIZE;
    onUpdate({ x: CANVAS_SIZE / 2, y: CANVAS_SIZE / 2, width: w, height: h, rotationDeg: 0 });
  };

  const fillCanvas = () => {
    const w = aspect >= 1 ? Math.round(CANVAS_SIZE * aspect) : CANVAS_SIZE;
    const h = aspect >= 1 ? CANVAS_SIZE : Math.round(CANVAS_SIZE / aspect);
    onUpdate({ x: CANVAS_SIZE / 2, y: CANVAS_SIZE / 2, width: w, height: h, rotationDeg: 0 });
  };

  const resetTransform = () => {
    const maxDim = 280;
    const w = aspect >= 1 ? maxDim : Math.round(maxDim * aspect);
    const h = aspect >= 1 ? Math.round(maxDim / aspect) : maxDim;
    onUpdate({
      x: CANVAS_SIZE / 2,
      y: CANVAS_SIZE / 2,
      width: w,
      height: h,
      rotationDeg: 0,
      flipH: false,
      flipV: false,
      opacity: 1,
      cornerRadius: 0,
      circleCrop: false,
    });
  };

  return (
    <>
      <div className="sb-prop-field">
        <div className="sb-prop-lbl">
          <span>Opacity</span>
          <span className="mono">{Math.round(layer.opacity * 100)}%</span>
        </div>
        <input
          type="range"
          className="studio-range sb-prop-range"
          min={0}
          max={1}
          step={0.02}
          value={layer.opacity}
          onPointerDown={onSliderStart}
          onPointerUp={onSliderEnd}
          onChange={(e) => onUpdate({ opacity: Number(e.target.value) }, false)}
        />
      </div>

      <div className="sb-prop-grid2">
        <div className="sb-prop-field">
          <span className="sb-prop-lbl">Rotation</span>
          <StudioStepper
            compact
            value={layer.rotationDeg}
            min={-180}
            max={180}
            step={5}
            suffix="°"
            onChange={(rotationDeg) => onUpdate({ rotationDeg })}
          />
        </div>
        <div className="sb-prop-field">
          <span className="sb-prop-lbl">Flip</span>
          <div className="sb-prop-row">
            <button
              type="button"
              className={`sb-prop-btn${layer.flipH ? ' active' : ''}`}
              style={{ flex: 1 }}
              title="Flip Horizontal"
              onClick={() => onUpdate({ flipH: !layer.flipH })}
            >
              <FlipHorizontal2 size={13} />
            </button>
            <button
              type="button"
              className={`sb-prop-btn${layer.flipV ? ' active' : ''}`}
              style={{ flex: 1 }}
              title="Flip Vertical"
              onClick={() => onUpdate({ flipV: !layer.flipV })}
            >
              <FlipVertical2 size={13} />
            </button>
          </div>
        </div>
      </div>

      <div className="sb-prop-field">
        <span className="sb-prop-lbl">Transform Presets</span>
        <div className="sb-prop-row">
          <button type="button" className="sb-prop-btn" style={{ flex: 1 }} onClick={fitCanvas}>
            <Minimize2 size={12} />
            <span>Fit</span>
          </button>
          <button type="button" className="sb-prop-btn" style={{ flex: 1 }} onClick={fillCanvas}>
            <Maximize2 size={12} />
            <span>Fill</span>
          </button>
          <button type="button" className="sb-prop-btn" style={{ flex: 1 }} onClick={resetTransform}>
            <RotateCcw size={12} />
            <span>Reset</span>
          </button>
        </div>
      </div>

      <div className="sb-prop-field">
        <div className="sb-prop-lbl">
          <span>Corner Radius</span>
          <span className="mono">{layer.circleCrop ? 'Circle' : `${layer.cornerRadius}px`}</span>
        </div>
        <input
          type="range"
          className="studio-range sb-prop-range"
          min={0}
          max={256}
          step={4}
          disabled={layer.circleCrop}
          value={layer.cornerRadius}
          onPointerDown={onSliderStart}
          onPointerUp={onSliderEnd}
          onChange={(e) => onUpdate({ cornerRadius: Number(e.target.value) }, false)}
        />
      </div>

      <div className="sb-prop-row">
        <label className="sb-prop-toggle">
          <input
            type="checkbox"
            checked={layer.circleCrop}
            onChange={(e) => onUpdate({ circleCrop: e.target.checked })}
          />
          <span>Circle Crop</span>
        </label>
        <label className="sb-prop-toggle">
          <input
            type="checkbox"
            checked={layer.shadowEnabled}
            onChange={(e) => onUpdate({ shadowEnabled: e.target.checked })}
          />
          <span>Drop Shadow</span>
        </label>
      </div>

      <SectionBox title="Timing">
        <LayerTimingControls
          startSec={layer.startSec}
          endSec={layer.endSec}
          durationSec={durationSec}
          onChange={(patch) => onUpdate(patch)}
        />
      </SectionBox>
    </>
  );
}

// ===========================================================================
// 5. Video Layer Inspector (with Transparent Corner Masking!)
// ===========================================================================
function VideoInspector({
  layer,
  onUpdate,
  onSliderStart,
  onSliderEnd,
}: {
  layer: VideoLayer;
  onUpdate: (patch: Partial<VideoLayer>, recordHistory?: boolean) => void;
  onSliderStart: () => void;
  onSliderEnd: () => void;
}) {
  return (
    <>
      {/* Zoom Slider + Stepper */}
      <div className="sb-prop-field">
        <div className="sb-prop-lbl">
          <span>Zoom / Crop</span>
          <span className="mono">{layer.zoom.toFixed(2)}x</span>
        </div>
        <div className="sb-prop-row">
          <input
            type="range"
            className="studio-range sb-prop-range"
            style={{ flex: '1 1 0', minWidth: 0, width: 'auto' }}
            min={0.5}
            max={4.0}
            step={0.02}
            value={layer.zoom}
            onPointerDown={onSliderStart}
            onPointerUp={onSliderEnd}
            onChange={(e) => onUpdate({ zoom: Number(e.target.value) }, false)}
          />
          <div style={{ width: 82 }}>
            <StudioStepper
              compact
              ariaLabel="Video Zoom"
              value={layer.zoom}
              min={0.25}
              max={5.0}
              step={0.05}
              decimals={2}
              suffix="x"
              onChange={(zoom) => onUpdate({ zoom })}
            />
          </div>
        </div>
      </div>

      {/* Pan X / Pan Y + Reset */}
      <div className="sb-prop-grid2">
        <div className="sb-prop-field">
          <span className="sb-prop-lbl">Pan X</span>
          <StudioStepper
            compact
            value={Math.round(layer.panX)}
            min={-512}
            max={512}
            step={4}
            suffix="px"
            onChange={(panX) => onUpdate({ panX })}
          />
        </div>
        <div className="sb-prop-field">
          <span className="sb-prop-lbl">Pan Y</span>
          <StudioStepper
            compact
            value={Math.round(layer.panY)}
            min={-512}
            max={512}
            step={4}
            suffix="px"
            onChange={(panY) => onUpdate({ panY })}
          />
        </div>
      </div>

      <button
        type="button"
        className="sb-prop-btn"
        onClick={() => onUpdate({ panX: 0, panY: 0, zoom: 1, rotationDeg: 0 })}
      >
        <RotateCcw size={12} />
        <span>Reset Pan, Zoom &amp; Rotation</span>
      </button>

      {/* Rotation + Flip H/V */}
      <div className="sb-prop-grid2">
        <div className="sb-prop-field">
          <span className="sb-prop-lbl">Rotation</span>
          <div className="sb-prop-row">
            <div style={{ flex: 1 }}>
              <StudioStepper
                compact
                value={layer.rotationDeg}
                min={-180}
                max={180}
                step={5}
                suffix="°"
                onChange={(rotationDeg) => onUpdate({ rotationDeg })}
              />
            </div>
            <button
              type="button"
              className="sb-prop-btn"
              style={{ padding: '0 6px' }}
              title="Rotate +90°"
              onClick={() => {
                const next = ((layer.rotationDeg + 90 + 180) % 360) - 180;
                onUpdate({ rotationDeg: next });
              }}
            >
              <RotateCw size={12} />
            </button>
          </div>
        </div>

        <div className="sb-prop-field">
          <span className="sb-prop-lbl">Flip</span>
          <div className="sb-prop-row">
            <button
              type="button"
              className={`sb-prop-btn${layer.flipH ? ' active' : ''}`}
              style={{ flex: 1 }}
              title="Flip Horizontal"
              onClick={() => onUpdate({ flipH: !layer.flipH })}
            >
              <FlipHorizontal2 size={13} />
            </button>
            <button
              type="button"
              className={`sb-prop-btn${layer.flipV ? ' active' : ''}`}
              style={{ flex: 1 }}
              title="Flip Vertical"
              onClick={() => onUpdate({ flipV: !layer.flipV })}
            >
              <FlipVertical2 size={13} />
            </button>
          </div>
        </div>
      </div>

      {/* Opacity */}
      <div className="sb-prop-field">
        <div className="sb-prop-lbl">
          <span>Opacity</span>
          <span className="mono">{Math.round(layer.opacity * 100)}%</span>
        </div>
        <input
          type="range"
          className="studio-range sb-prop-range"
          min={0}
          max={1}
          step={0.02}
          value={layer.opacity}
          onPointerDown={onSliderStart}
          onPointerUp={onSliderEnd}
          onChange={(e) => onUpdate({ opacity: Number(e.target.value) }, false)}
        />
      </div>

      {/* Video Alpha Mask Selector (None / Rounded / Circle) */}
      <SectionBox title="Alpha Sticker Mask" defaultOpen>
        <div className="sb-prop-seg" role="group" aria-label="Video mask">
          {(
            [
              { kind: 'none', label: 'None' },
              { kind: 'rounded', label: 'Rounded' },
              { kind: 'circle', label: 'Circle' },
            ] as Array<{ kind: VideoMaskKind; label: string }>
          ).map((m) => (
            <button
              key={m.kind}
              type="button"
              className={`sb-prop-seg-btn${layer.maskKind === m.kind ? ' active' : ''}`}
              onClick={() => onUpdate({ maskKind: m.kind })}
            >
              {m.label}
            </button>
          ))}
        </div>

        {layer.maskKind === 'rounded' && (
          <div className="sb-prop-field">
            <div className="sb-prop-lbl">
              <span>Corner Radius</span>
              <span className="mono">{layer.maskRadiusPx}px</span>
            </div>
            <input
              type="range"
              className="studio-range sb-prop-range"
              min={8}
              max={240}
              step={4}
              value={layer.maskRadiusPx}
              onPointerDown={onSliderStart}
              onPointerUp={onSliderEnd}
              onChange={(e) => onUpdate({ maskRadiusPx: Number(e.target.value) }, false)}
            />
          </div>
        )}

        <div style={{ fontSize: 10.5, color: 'var(--ink-muted, #635F56)', lineHeight: 1.35 }}>
          {layer.maskKind === 'none'
            ? 'Square 512×512 frame (opaque VP9 — maximum sharpness).'
            : 'Exports crisp antialiased transparent corners (VP9 yuva420p).'}
        </div>
      </SectionBox>
    </>
  );
}

// ===========================================================================
// 6. Canvas Inspector (when nothing selected)
// ===========================================================================
function CanvasInspector({
  canvasBg,
  onChangeBg,
  onChangeBackdrop,
  onAddText,
  onAddShape,
  onStartDraw,
  onImportMedia,
}: {
  canvasBg: { mode: 'transparent' | 'solid'; color: string; previewBackdrop: 'checker' | 'tg-light' | 'tg-dark' };
  onChangeBg: (patch: Partial<{ mode: 'transparent' | 'solid'; color: string }>) => void;
  onChangeBackdrop: (backdrop: 'checker' | 'tg-light' | 'tg-dark') => void;
  onAddText: () => void;
  onAddShape: () => void;
  onStartDraw: () => void;
  onImportMedia: () => void;
}) {
  return (
    <>
      <div className="sb-prop-field">
        <span className="sb-prop-lbl">Canvas Background</span>
        <div className="sb-prop-seg" role="group" aria-label="Canvas background mode">
          <button
            type="button"
            className={`sb-prop-seg-btn${canvasBg.mode === 'transparent' ? ' active' : ''}`}
            onClick={() => onChangeBg({ mode: 'transparent' })}
          >
            Transparent Alpha
          </button>
          <button
            type="button"
            className={`sb-prop-seg-btn${canvasBg.mode === 'solid' ? ' active' : ''}`}
            onClick={() => onChangeBg({ mode: 'solid' })}
          >
            Solid Color
          </button>
        </div>
      </div>

      {canvasBg.mode === 'solid' && (
        <div className="sb-prop-field">
          <span className="sb-prop-lbl">Background Color</span>
          <ColorControl
            ariaLabel="Canvas Background Color"
            value={canvasBg.color}
            onChange={(color) => onChangeBg({ color })}
          />
        </div>
      )}

      <div className="sb-prop-field">
        <span className="sb-prop-lbl">Preview Backdrop (Editor Only)</span>
        <div className="sb-prop-seg" role="group" aria-label="Preview backdrop">
          {(
            [
              { id: 'checker', label: 'Checker' },
              { id: 'tg-light', label: 'TG Light' },
              { id: 'tg-dark', label: 'TG Dark' },
            ] as const
          ).map((b) => (
            <button
              key={b.id}
              type="button"
              className={`sb-prop-seg-btn${canvasBg.previewBackdrop === b.id ? ' active' : ''}`}
              onClick={() => onChangeBackdrop(b.id)}
            >
              {b.label}
            </button>
          ))}
        </div>
      </div>

      <div
        style={{
          marginTop: 4,
          paddingTop: 10,
          borderTop: '1px solid var(--border-hair, #C8C2B4)',
          display: 'flex',
          flexDirection: 'column',
          gap: 7,
        }}
      >
        <span className="sb-prop-lbl">Quick Create on 512×512 Canvas</span>
        <div className="sb-prop-hint-grid">
          <button type="button" className="sb-prop-hint-btn" onClick={onAddText}>
            <Type size={15} />
            <strong style={{ fontSize: 11.5 }}>Add Text</strong>
            <span style={{ fontSize: 10, color: 'var(--ink-muted, #635F56)' }}>
              Persian RTL &amp; fonts
            </span>
          </button>
          <button type="button" className="sb-prop-hint-btn" onClick={onAddShape}>
            <Square size={15} />
            <strong style={{ fontSize: 11.5 }}>Draw Shape</strong>
            <span style={{ fontSize: 10, color: 'var(--ink-muted, #635F56)' }}>
              Boxes, arrows, stars
            </span>
          </button>
          <button type="button" className="sb-prop-hint-btn" onClick={onStartDraw}>
            <PenTool size={15} />
            <strong style={{ fontSize: 11.5 }}>Freehand Pen</strong>
            <span style={{ fontSize: 10, color: 'var(--ink-muted, #635F56)' }}>
              Smooth brush strokes
            </span>
          </button>
          <button type="button" className="sb-prop-hint-btn" onClick={onImportMedia}>
            <Upload size={15} />
            <strong style={{ fontSize: 11.5 }}>Import Media</strong>
            <span style={{ fontSize: 10, color: 'var(--ink-muted, #635F56)' }}>
              Video or PNG overlay
            </span>
          </button>
        </div>
      </div>
    </>
  );
}

export default PropertiesPanel;
