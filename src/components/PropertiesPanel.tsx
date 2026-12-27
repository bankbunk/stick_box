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
import { clamp, isMultiVideoLayers, resolveTextDirection } from '../lib/format';
import { useEditor, type EditorSnapshot } from '../lib/store';
import { useAnchoredPopover } from '../lib/useAnchoredPopover';
import { StudioStepper } from './StudioStepper';
import {
  CANVAS_SIZE,
  DEFAULT_TEXT_STYLE_DEFAULTS,
  type FreehandLayer,
  type FreehandPoint,
  type ImageLayer,
  type ShapeKind,
  type ShapeLayer,
  type SystemFontInfo,
  type TextLayer,
  type TextStyleDefaults,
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
  container-type: inline-size;
  container-name: inspector;
}
.sb-prop-hdr {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 9px 12px 7px;
  border-bottom: 1px solid var(--border-hair, #C8C2B4);
  flex-shrink: 0;
}
.sb-prop-hdr-right {
  display: inline-flex;
  align-items: center;
  gap: 5px;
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
.sb-prop-reset-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  min-width: 26px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: 4px;
  background: transparent;
  color: var(--ink-muted, #635F56);
  cursor: pointer;
}
.sb-prop-reset-btn svg,
.sb-prop-btn svg,
.sb-prop-seg-btn svg,
.sb-prop-shape-btn svg,
.sb-prop-hint-btn svg,
.sb-fp-trigger svg {
  pointer-events: none;
}
.sb-prop-reset-btn:hover {
  background: var(--bg-hover, #E2DDD0);
  border-color: var(--border-hair, #C8C2B4);
  color: var(--ink-strong, #1A1A1A);
}
.sb-reset-pop {
  width: 210px;
  padding: 9px 10px !important;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.sb-reset-pop-title {
  font-size: 11.5px;
  font-weight: 800;
  color: var(--ink-strong, #1A1A1A);
}
.sb-reset-pop-sub {
  font-size: 10.5px;
  color: var(--ink-muted, #635F56);
  line-height: 1.35;
}
.sb-reset-pop-acts {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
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
.sb-prop-cards-grid {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.sb-prop-primary-grid {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
@container inspector (min-width: 430px) {
  .sb-prop-cards-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 8px;
    align-items: start;
  }
  .sb-prop-primary-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 9px;
    align-items: start;
  }
  .sb-prop-span2 {
    grid-column: 1 / -1;
  }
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
  grid-template-columns: repeat(2, minmax(0, 1fr));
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
  min-height: 60px;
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
  min-width: 28px;
  padding: 0 9px;
  border: 1.5px solid var(--border-ink, #2D2D2D);
  border-radius: var(--r-sm, 4px);
  background: var(--bg-surface, #FFFFFF);
  color: var(--ink-strong, #1A1A1A);
  font-size: 11px;
  font-weight: 700;
  cursor: pointer;
  box-shadow: 0 1px 0 var(--border-ink, #2D2D2D);
  flex-shrink: 0;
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
.sb-prop-btn.danger-solid {
  background: var(--accent, #D32F2F);
  border-color: var(--border-ink, #2D2D2D);
  color: #FFFFFF;
}
.sb-prop-btn.danger-solid:hover:not(:disabled) {
  background: var(--accent-hover, #B71C1C);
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
  flex-wrap: wrap;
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
  width: 74px;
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
// Subtle Icon-Only Reset Button with Confirmation Popover
// ---------------------------------------------------------------------------
function ResetConfirmIconButton({
  title,
  description,
  onConfirm,
}: {
  title: string;
  description: string;
  onConfirm: () => void;
}) {
  const { popoverId, triggerRef, popoverRef, close, triggerStyle, popoverStyle, alignClass } =
    useAnchoredPopover({ align: 'end' });

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className="sb-prop-reset-btn"
        popoverTarget={popoverId}
        style={triggerStyle}
        title={title}
        aria-label={title}
      >
        <RotateCcw size={12} />
      </button>

      <div
        ref={popoverRef}
        id={popoverId}
        popover="auto"
        className={`pop-panel sb-reset-pop ${alignClass}`}
        style={popoverStyle}
      >
        <div className="sb-reset-pop-title">{title}?</div>
        <div className="sb-reset-pop-sub">{description}</div>
        <div className="sb-reset-pop-acts">
          <button
            type="button"
            className="sb-prop-btn"
            style={{ height: 24, padding: '0 8px' }}
            onClick={close}
          >
            Cancel
          </button>
          <button
            type="button"
            className="sb-prop-btn danger-solid"
            style={{ height: 24, padding: '0 9px' }}
            onClick={() => {
              onConfirm();
              close();
            }}
          >
            Reset
          </button>
        </div>
      </div>
    </>
  );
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
  className = '',
  children,
}: {
  title: string;
  enabled?: boolean;
  onToggleEnabled?: (next: boolean) => void;
  defaultOpen?: boolean;
  className?: string;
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
      className={`sb-prop-details${className ? ` ${className}` : ''}`}
      open={isOpen}
      onToggle={(e) => setIsOpen(e.currentTarget.open)}
    >
      <summary className="sb-prop-summary">
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
          <ChevronDown size={12} className="sb-prop-chev" />
          {title}
        </span>
        {onToggleEnabled !== undefined && (
          <label className="sb-prop-toggle" onClick={(e) => e.stopPropagation()}>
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

  useEffect(() => {
    if (open) {
      window.requestAnimationFrame(() => searchRef.current?.focus());
      const idx = filtered.findIndex((f) => f.family.toLowerCase() === value.toLowerCase());
      if (idx >= 0 && listRef.current) {
        const nextTop = Math.max(0, idx * FONT_ROW_HEIGHT - FONT_LIST_HEIGHT / 3);
        listRef.current.scrollTop = nextTop;
        setScrollTop(nextTop);
      }
    } else {
      // #23: Clear search query when closing so reopening shows the full list
      setQuery('');
      onHoverPreview(null);
    }
  }, [open]);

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
                      setQuery('');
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
    fonts,
    fontsLoaded,
    selectedLayer,
    updateLayer,
    deleteLayer,
    setCanvasBg,
    setBackdrop,
    setPreviewFontFamily,
    updateTextDefaults,
    resetTextDefaults,
    refreshFonts,
    addTextLayer,
    addShapeLayer,
    setTool,
    pickAndImportMedia,
    beginSnapshot,
    commitSnapshot,
  } = useEditor();

  // #18.3: Slider undo coalescing helper — handles pointer cancel, blur, no-op skips, & keyboard adjustments!
  const dragSnapRef = useRef<EditorSnapshot | null>(null);
  const dragDirtyRef = useRef(false);
  const startSliderDrag = useCallback(() => {
    if (!dragSnapRef.current) {
      dragSnapRef.current = beginSnapshot();
      dragDirtyRef.current = false;
    }
  }, [beginSnapshot]);
  const endSliderDrag = useCallback(() => {
    if (dragSnapRef.current) {
      if (dragDirtyRef.current) {
        commitSnapshot(dragSnapRef.current);
      }
      dragSnapRef.current = null;
      dragDirtyRef.current = false;
    }
  }, [commitSnapshot]);
  const handleSliderChange = useCallback(
    (apply: (recordHistory: boolean) => void) => {
      if (dragSnapRef.current) {
        dragDirtyRef.current = true;
        apply(false);
      } else {
        // Keyboard arrow/Home/End/PageUp adjustment when not pointer-dragging
        apply(true);
      }
    },
    [],
  );

  const badgeText = selectedLayer
    ? selectedLayer.type === 'freehand'
      ? 'BRUSH'
      : selectedLayer.type.toUpperCase()
    : 'CANVAS';

  const handleHeaderReset = () => {
    if (!selectedLayer) return;
    if (selectedLayer.type === 'text') {
      resetTextDefaults();
      const d = DEFAULT_TEXT_STYLE_DEFAULTS;
      updateLayer(selectedLayer.id, {
        fontFamily: d.fontFamily,
        fontWeight: d.fontWeight,
        italic: d.italic,
        fontSize: d.fontSize,
        lineHeight: d.lineHeight,
        color: d.color,
        align: d.align,
        dir: d.direction,
        strokeEnabled: d.strokeEnabled,
        strokeColor: d.strokeColor,
        strokeWidth: d.strokeWidth,
        shadowEnabled: d.shadowEnabled,
        shadowColor: d.shadowColor,
        shadowBlur: d.shadowBlur,
        shadowX: d.shadowOffsetX,
        shadowY: d.shadowOffsetY,
        bgEnabled: d.bgEnabled,
        bgColor: d.bgColor,
        bgOpacity: d.bgOpacity,
        bgPaddingX: d.bgPaddingX,
        bgPaddingY: d.bgPaddingY,
        bgRadius: d.bgRadius,
        opacity: 1,
        rotationDeg: 0,
      });
    } else if (selectedLayer.type === 'video') {
      updateLayer(selectedLayer.id, {
        panX: 0,
        panY: 0,
        zoom: 1,
        rotationDeg: 0,
        flipH: false,
        flipV: false,
        opacity: 1,
        maskKind: 'none',
        maskRadiusPx: 48,
      });
    } else if (selectedLayer.type === 'shape') {
      updateLayer(selectedLayer.id, {
        x: CANVAS_SIZE / 2,
        y: CANVAS_SIZE / 2,
        rotationDeg: 0,
        opacity: 1,
      });
    } else if (selectedLayer.type === 'image') {
      const asset = state.mediaBin.find((a) => a.id === selectedLayer.assetId) ?? null;
      const aspect =
        asset && asset.width > 0 && asset.height > 0
          ? asset.width / asset.height
          : selectedLayer.width / Math.max(1, selectedLayer.height);
      const maxDim = 280;
      const w = aspect >= 1 ? maxDim : Math.round(maxDim * aspect);
      const h = aspect >= 1 ? Math.round(maxDim / aspect) : maxDim;
      updateLayer(selectedLayer.id, {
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
        shadowEnabled: false,
      });
    } else if (selectedLayer.type === 'freehand') {
      updateLayer(selectedLayer.id, {
        x: 0,
        y: 0,
        scaleX: 1,
        scaleY: 1,
        rotationDeg: 0,
        opacity: 1,
      });
    }
  };

  const resetMeta = selectedLayer
    ? selectedLayer.type === 'text'
      ? {
          title: 'Reset Text Style',
          description: 'Restore default font, colors, outline, shadow, and text style defaults.',
        }
      : selectedLayer.type === 'video'
        ? {
            title: 'Reset Video Transform',
            description: 'Reset pan, zoom, rotation, flip, opacity, and alpha sticker mask.',
          }
        : {
            title: 'Reset Layer Transform',
            description: 'Center position and restore default rotation and opacity.',
          }
    : null;

  return (
    <section className="properties-panel sb-prop" aria-label="Properties Inspector">
      <style>{PROPERTIES_STYLES}</style>

      <div className="sb-prop-hdr">
        <span className="sb-prop-title">PROPERTIES</span>
        <div className="sb-prop-hdr-right">
          {resetMeta && (
            <ResetConfirmIconButton
              title={resetMeta.title}
              description={resetMeta.description}
              onConfirm={handleHeaderReset}
            />
          )}
          <span className="sb-prop-pill">{badgeText}</span>
        </div>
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
            onPersistTextDefaults={updateTextDefaults}
            onBeginSnapshot={beginSnapshot}
            onCommitSnapshot={commitSnapshot}
            onSliderStart={startSliderDrag}
            onSliderEnd={endSliderDrag}
            onSliderChange={handleSliderChange}
          />
        )}

        {selectedLayer?.type === 'shape' && (
          <ShapeInspector
            layer={selectedLayer}
            durationSec={state.timeline.durationSec}
            onUpdate={(patch, record = true) => updateLayer(selectedLayer.id, patch, record)}
            onSliderStart={startSliderDrag}
            onSliderEnd={endSliderDrag}
            onSliderChange={handleSliderChange}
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
            onSliderChange={handleSliderChange}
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
            onSliderChange={handleSliderChange}
          />
        )}

        {selectedLayer?.type === 'video' && (
          <VideoInspector
            layer={selectedLayer}
            asset={state.mediaBin.find((a) => a.id === selectedLayer.assetId) ?? null}
            timelineInSec={state.timeline.inSec}
            timelineSpeed={state.timeline.speed}
            durationSec={state.timeline.durationSec}
            isMultiVideo={isMultiVideoLayers(state.layers)}
            onUpdate={(patch, record = true) => updateLayer(selectedLayer.id, patch, record)}
            onSliderStart={startSliderDrag}
            onSliderEnd={endSliderDrag}
            onSliderChange={handleSliderChange}
          />
        )}
      </div>
    </section>
  );
}

// ===========================================================================
// 1. Text Layer Inspector (Adaptive 2-column @container layout + Auto-Persisted Defaults)
// ===========================================================================
function TextInspector({
  layer,
  fonts,
  fontsLoaded,
  durationSec,
  onUpdate,
  onHoverFont,
  onRefreshFonts,
  onPersistTextDefaults,
  onBeginSnapshot,
  onCommitSnapshot,
  onSliderStart,
  onSliderEnd,
  onSliderChange,
}: {
  layer: TextLayer;
  fonts: SystemFontInfo[];
  fontsLoaded: boolean;
  durationSec: number;
  onUpdate: (patch: Partial<TextLayer>, recordHistory?: boolean) => void;
  onHoverFont: (family: string | null) => void;
  onRefreshFonts: () => void;
  onPersistTextDefaults: (partial: Partial<TextStyleDefaults>) => void;
  onBeginSnapshot: () => EditorSnapshot;
  onCommitSnapshot: (snapshot: EditorSnapshot) => void;
  onSliderStart: () => void;
  onSliderEnd: () => void;
  onSliderChange: (apply: (recordHistory: boolean) => void) => void;
}) {
  // #18.1: Coalesce textarea typing undo snapshots via 400ms idle debounce + blur flush
  const textUndoSnapRef = useRef<EditorSnapshot | null>(null);
  const textUndoDirtyRef = useRef(false);
  const textUndoTimerRef = useRef<number | null>(null);

  const flushTextUndo = useCallback(() => {
    if (textUndoTimerRef.current !== null) {
      window.clearTimeout(textUndoTimerRef.current);
      textUndoTimerRef.current = null;
    }
    if (textUndoSnapRef.current && textUndoDirtyRef.current) {
      onCommitSnapshot(textUndoSnapRef.current);
    }
    textUndoSnapRef.current = null;
    textUndoDirtyRef.current = false;
  }, [onCommitSnapshot]);

  useEffect(() => {
    return () => flushTextUndo();
  }, [layer.id, flushTextUndo]);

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

  // Helper that updates both the layer and persistent textDefaults simultaneously
  const updateStyle = (
    patch: Partial<TextLayer>,
    defaultsPatch: Partial<TextStyleDefaults>,
    record = true,
  ) => {
    onUpdate(patch, record);
    onPersistTextDefaults(defaultsPatch);
  };

  return (
    <>
      <div className="sb-prop-primary-grid">
        {/* Multiline RTL-aware text input (always full width) */}
        <div className="sb-prop-field sb-prop-span2">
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
            onFocus={() => {
              if (!textUndoSnapRef.current) {
                textUndoSnapRef.current = onBeginSnapshot();
                textUndoDirtyRef.current = false;
              }
            }}
            onBlur={flushTextUndo}
            onChange={(e) => {
              if (!textUndoSnapRef.current) {
                textUndoSnapRef.current = onBeginSnapshot();
              }
              textUndoDirtyRef.current = true;
              if (textUndoTimerRef.current !== null) {
                window.clearTimeout(textUndoTimerRef.current);
              }
              textUndoTimerRef.current = window.setTimeout(flushTextUndo, 400);

              const nextText = e.target.value;
              const autoName = nextText.split('\n')[0].trim().slice(0, 22) || 'Text';
              const shouldSyncName =
                layer.name === 'New Text' ||
                layer.name === 'Text' ||
                layer.name === layer.text.split('\n')[0].trim().slice(0, 22);
              onUpdate(
                shouldSyncName ? { text: nextText, name: autoName } : { text: nextText },
                false,
              );
            }}
          />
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
              const ws = font.weights.length > 0 ? font.weights : [400, 700];
              const bestWeight = ws.reduce((best, cur) =>
                Math.abs(cur - layer.fontWeight) < Math.abs(best - layer.fontWeight) ? cur : best,
              );
              updateStyle(
                { fontFamily: font.family, fontWeight: bestWeight },
                { fontFamily: font.family, fontWeight: bestWeight },
              );
            }}
          />
        </div>

        {/* Auto / RTL / LTR Direction Segmented Buttons */}
        <div className="sb-prop-field">
          <span className="sb-prop-lbl">Text Direction</span>
          <div className="sb-prop-seg" role="group" aria-label="Text direction">
            {(['auto', 'rtl', 'ltr'] as const).map((d) => (
              <button
                key={d}
                type="button"
                className={`sb-prop-seg-btn${layer.dir === d ? ' active' : ''}`}
                onClick={() => updateStyle({ dir: d }, { direction: d })}
              >
                {d === 'auto' ? 'Auto' : d === 'rtl' ? 'RTL' : 'LTR'}
              </button>
            ))}
          </div>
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
                updateStyle({ fontWeight }, { fontWeight });
              }}
            >
              {availableWeights.map((w) => (
                <option key={w} value={w}>
                  {WEIGHT_LABELS[w] ?? `${w}`}
                </option>
              ))}
            </select>
          </div>
          <div className="sb-prop-field" style={{ width: 52 }}>
            <span className="sb-prop-lbl">Style</span>
            <button
              type="button"
              className={`sb-prop-btn${layer.italic ? ' active' : ''}`}
              title="Toggle Italic"
              onClick={() => updateStyle({ italic: !layer.italic }, { italic: !layer.italic })}
            >
              <Italic size={13} />
            </button>
          </div>
        </div>

        {/* Size & Line Height Steppers */}
        <div className="sb-prop-grid2">
          <div className="sb-prop-field">
            <span className="sb-prop-lbl">Size</span>
            <StudioStepper
              compact
              ariaLabel="Font Size"
              value={layer.fontSize}
              min={10}
              max={220}
              step={2}
              suffix="px"
              onChange={(fontSize) => updateStyle({ fontSize }, { fontSize })}
            />
          </div>
          <div className="sb-prop-field">
            <span className="sb-prop-lbl">Line Ht</span>
            <StudioStepper
              compact
              ariaLabel="Line Height"
              value={layer.lineHeight}
              min={0.8}
              max={2.4}
              step={0.05}
              decimals={2}
              onChange={(lineHeight) => updateStyle({ lineHeight }, { lineHeight })}
            />
          </div>
        </div>

        {/* Text Fill Color */}
        <div className="sb-prop-field">
          <span className="sb-prop-lbl">Text Color</span>
          <ColorControl
            ariaLabel="Text Color"
            value={layer.color}
            onChange={(color) => updateStyle({ color }, { color })}
          />
        </div>

        {/* Alignment + Center on Canvas */}
        <div className="sb-prop-field">
          <span className="sb-prop-lbl">Alignment</span>
          <div className="sb-prop-row">
            <div className="sb-prop-seg" style={{ flex: 1 }} role="group" aria-label="Text alignment">
              <button
                type="button"
                className={`sb-prop-seg-btn${layer.align === 'left' ? ' active' : ''}`}
                title="Align Left"
                onClick={() => updateStyle({ align: 'left' }, { align: 'left' })}
              >
                <AlignLeft size={13} />
              </button>
              <button
                type="button"
                className={`sb-prop-seg-btn${layer.align === 'center' ? ' active' : ''}`}
                title="Align Center"
                onClick={() => updateStyle({ align: 'center' }, { align: 'center' })}
              >
                <AlignCenter size={13} />
              </button>
              <button
                type="button"
                className={`sb-prop-seg-btn${layer.align === 'right' ? ' active' : ''}`}
                title="Align Right"
                onClick={() => updateStyle({ align: 'right' }, { align: 'right' })}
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
        </div>
      </div>

      {/* Collapsible Effect Cards — flow 2-column cleanly at >= 390px */}
      <div className="sb-prop-cards-grid">
        {/* Stroke / Outline */}
        <SectionBox
          title="Stroke / Outline"
          enabled={layer.strokeEnabled}
          onToggleEnabled={(strokeEnabled) =>
            updateStyle({ strokeEnabled }, { strokeEnabled })
          }
        >
          <ColorControl
            ariaLabel="Stroke Color"
            value={layer.strokeColor}
            showDots={false}
            onChange={(strokeColor) => updateStyle({ strokeColor }, { strokeColor })}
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
              onPointerCancel={onSliderEnd}
              onBlur={onSliderEnd}
              onChange={(e) => {
                const strokeWidth = Number(e.target.value);
                onSliderChange((rec) => updateStyle({ strokeWidth }, { strokeWidth }, rec));
              }}
            />
          </div>
        </SectionBox>

        {/* Drop Shadow */}
        <SectionBox
          title="Drop Shadow"
          enabled={layer.shadowEnabled}
          onToggleEnabled={(shadowEnabled) =>
            updateStyle({ shadowEnabled }, { shadowEnabled })
          }
        >
          <ColorControl
            ariaLabel="Shadow Color"
            value={parsedShadow.hex}
            showDots={false}
            onChange={(hex) => {
              const shadowColor = formatRgba(hex, parsedShadow.alpha);
              updateStyle({ shadowColor }, { shadowColor });
            }}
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
              onPointerCancel={onSliderEnd}
              onBlur={onSliderEnd}
              onChange={(e) => {
                const shadowColor = formatRgba(parsedShadow.hex, Number(e.target.value));
                onSliderChange((rec) => updateStyle({ shadowColor }, { shadowColor }, rec));
              }}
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
              onPointerCancel={onSliderEnd}
              onBlur={onSliderEnd}
              onChange={(e) => {
                const shadowBlur = Number(e.target.value);
                onSliderChange((rec) => updateStyle({ shadowBlur }, { shadowBlur }, rec));
              }}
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
                onChange={(shadowX) => updateStyle({ shadowX }, { shadowOffsetX: shadowX })}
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
                onChange={(shadowY) => updateStyle({ shadowY }, { shadowOffsetY: shadowY })}
              />
            </div>
          </div>
        </SectionBox>

        {/* Background Pill */}
        <SectionBox
          title="Background Pill"
          enabled={layer.bgEnabled}
          onToggleEnabled={(bgEnabled) => updateStyle({ bgEnabled }, { bgEnabled })}
        >
          <ColorControl
            ariaLabel="Background Pill Color"
            value={layer.bgColor}
            showDots={false}
            onChange={(bgColor) => updateStyle({ bgColor }, { bgColor })}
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
              onPointerCancel={onSliderEnd}
              onBlur={onSliderEnd}
              onChange={(e) => {
                const bgOpacity = Number(e.target.value);
                onSliderChange((rec) => updateStyle({ bgOpacity }, { bgOpacity }, rec));
              }}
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
                onChange={(bgPaddingX) => updateStyle({ bgPaddingX }, { bgPaddingX })}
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
                onChange={(bgPaddingY) => updateStyle({ bgPaddingY }, { bgPaddingY })}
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
              onChange={(bgRadius) => updateStyle({ bgRadius }, { bgRadius })}
            />
          </div>
        </SectionBox>

        {/* Opacity, Transform & Timing */}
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
              onPointerCancel={onSliderEnd}
              onBlur={onSliderEnd}
              onChange={(e) => {
                const opacity = Number(e.target.value);
                onSliderChange((rec) => onUpdate({ opacity }, rec));
              }}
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
      </div>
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
  onSliderChange,
}: {
  layer: ShapeLayer;
  durationSec: number;
  onUpdate: (patch: Partial<ShapeLayer>, recordHistory?: boolean) => void;
  onSliderStart: () => void;
  onSliderEnd: () => void;
  onSliderChange: (apply: (recordHistory: boolean) => void) => void;
}) {
  // #23: Only 'line' has no fill area; expose Fill for 'arrow' (arrowhead fill) and clear fillEnabled on 'line'
  const hideFill = layer.shape === 'line';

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
                  ...(opt.kind === 'line' ? { fillEnabled: false } : {}),
                  cornerRadius:
                    opt.kind === 'rounded-rect' && layer.cornerRadius === 0 ? 24 : layer.cornerRadius,
                })
              }
            >
              {opt.icon}
              <span>{opt.label}</span>
            </button>
          ))}
        </div>
      </div>

      {!hideFill && (
        <div className="sb-prop-field">
          <div className="sb-prop-lbl">
            <span>{layer.shape === 'arrow' ? 'Arrowhead Fill' : 'Fill'}</span>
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

      <div className="sb-prop-cards-grid">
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
                onPointerCancel={onSliderEnd}
                onBlur={onSliderEnd}
                onChange={(e) => {
                  const strokeWidth = Number(e.target.value);
                  onSliderChange((rec) => onUpdate({ strokeWidth }, rec));
                }}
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

        <SectionBox title="Transform & Timing" defaultOpen>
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
                onPointerCancel={onSliderEnd}
                onBlur={onSliderEnd}
                onChange={(e) => {
                  const cornerRadius = Number(e.target.value);
                  onSliderChange((rec) =>
                    onUpdate(
                      {
                        cornerRadius,
                        shape: cornerRadius > 0 ? 'rounded-rect' : 'rect',
                      },
                      rec,
                    ),
                  );
                }}
              />
            </div>
          )}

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
              onPointerCancel={onSliderEnd}
              onBlur={onSliderEnd}
              onChange={(e) => {
                const opacity = Number(e.target.value);
                onSliderChange((rec) => onUpdate({ opacity }, rec));
              }}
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

          <LayerTimingControls
            startSec={layer.startSec}
            endSec={layer.endSec}
            durationSec={durationSec}
            onChange={(patch) => onUpdate(patch)}
          />
        </SectionBox>
      </div>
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
  onSliderChange,
}: {
  layer: FreehandLayer;
  durationSec: number;
  onUpdate: (patch: Partial<FreehandLayer>, recordHistory?: boolean) => void;
  onDelete: () => void;
  onSliderStart: () => void;
  onSliderEnd: () => void;
  onSliderChange: (apply: (recordHistory: boolean) => void) => void;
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

      <div className="sb-prop-primary-grid">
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
            onPointerCancel={onSliderEnd}
            onBlur={onSliderEnd}
            onChange={(e) => {
              const strokeWidth = Number(e.target.value);
              onSliderChange((rec) => onUpdate({ strokeWidth }, rec));
            }}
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
            onPointerCancel={onSliderEnd}
            onBlur={onSliderEnd}
            onChange={(e) => {
              const opacity = Number(e.target.value);
              onSliderChange((rec) => onUpdate({ opacity }, rec));
            }}
          />
        </div>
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
  onSliderChange,
}: {
  layer: ImageLayer;
  asset: { width: number; height: number } | null;
  durationSec: number;
  onUpdate: (patch: Partial<ImageLayer>, recordHistory?: boolean) => void;
  onSliderStart: () => void;
  onSliderEnd: () => void;
  onSliderChange: (apply: (recordHistory: boolean) => void) => void;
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
      <div className="sb-prop-primary-grid">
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
            onPointerCancel={onSliderEnd}
            onBlur={onSliderEnd}
            onChange={(e) => {
              const opacity = Number(e.target.value);
              onSliderChange((rec) => onUpdate({ opacity }, rec));
            }}
          />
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
            onPointerCancel={onSliderEnd}
            onBlur={onSliderEnd}
            onChange={(e) => {
              const cornerRadius = Number(e.target.value);
              onSliderChange((rec) => onUpdate({ cornerRadius }, rec));
            }}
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
            <button
              type="button"
              className="sb-prop-btn"
              style={{ flex: 1 }}
              onClick={resetTransform}
            >
              <RotateCcw size={12} />
              <span>Reset</span>
            </button>
          </div>
        </div>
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
// 5. Video Layer Inspector (with Transparent Corner Masking & Multi-Video Timing!)
// ===========================================================================
function VideoInspector({
  layer,
  asset,
  timelineInSec,
  timelineSpeed,
  durationSec,
  isMultiVideo,
  onUpdate,
  onSliderStart,
  onSliderEnd,
  onSliderChange,
}: {
  layer: VideoLayer;
  asset: { durationSec: number | null } | null;
  timelineInSec: number;
  timelineSpeed: number;
  durationSec: number;
  isMultiVideo: boolean;
  onUpdate: (patch: Partial<VideoLayer>, recordHistory?: boolean) => void;
  onSliderStart: () => void;
  onSliderEnd: () => void;
  onSliderChange: (apply: (recordHistory: boolean) => void) => void;
}) {
  // #23: Cap Source In to the actual asset duration and show effective timeline fallback
  const maxSourceIn = Math.max(0, Number(((asset?.durationSec ?? durationSec) - 0.1).toFixed(2)));
  const effectiveSourceIn = clamp(layer.sourceInSec ?? timelineInSec, 0, Math.max(0, maxSourceIn));
  const effectiveSpeed = layer.speed ?? timelineSpeed;

  return (
    <>
      <div className="sb-prop-primary-grid">
        {/* Zoom Slider + Stepper */}
        <div className="sb-prop-field sb-prop-span2">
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
              onPointerCancel={onSliderEnd}
              onBlur={onSliderEnd}
              onChange={(e) => {
                const zoom = Number(e.target.value);
                onSliderChange((rec) => onUpdate({ zoom }, rec));
              }}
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

        {/* Row 1 (full 2-col row): Pan X | Pan Y */}
        <div className="sb-prop-grid2 sb-prop-span2">
          <div className="sb-prop-field">
            <span className="sb-prop-lbl">Pan X</span>
            <StudioStepper
              compact
              ariaLabel="Pan X"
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
              ariaLabel="Pan Y"
              value={Math.round(layer.panY)}
              min={-512}
              max={512}
              step={4}
              suffix="px"
              onChange={(panY) => onUpdate({ panY })}
            />
          </div>
        </div>

        {/* Row 2 (full 2-col row): Rotation (+90°) | Flip (H / V) */}
        <div className="sb-prop-grid2 sb-prop-span2">
          <div className="sb-prop-field">
            <span className="sb-prop-lbl">Rotation</span>
            <div className="sb-prop-row">
              <div style={{ flex: 1, minWidth: 0 }}>
                <StudioStepper
                  compact
                  ariaLabel="Video Rotation"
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
                style={{ width: 28, padding: 0 }}
                title="Rotate +90°"
                aria-label="Rotate +90 degrees"
                onClick={() => {
                  const next = ((layer.rotationDeg + 90 + 180) % 360) - 180;
                  onUpdate({ rotationDeg: next });
                }}
              >
                <RotateCw size={13} />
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
                aria-label="Flip Horizontal"
                onClick={() => onUpdate({ flipH: !layer.flipH })}
              >
                <FlipHorizontal2 size={13} />
              </button>
              <button
                type="button"
                className={`sb-prop-btn${layer.flipV ? ' active' : ''}`}
                style={{ flex: 1 }}
                title="Flip Vertical"
                aria-label="Flip Vertical"
                onClick={() => onUpdate({ flipV: !layer.flipV })}
              >
                <FlipVertical2 size={13} />
              </button>
            </div>
          </div>
        </div>

        {/* Opacity */}
        <div className="sb-prop-field sb-prop-span2">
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
            onPointerCancel={onSliderEnd}
            onBlur={onSliderEnd}
            onChange={(e) => {
              const opacity = Number(e.target.value);
              onSliderChange((rec) => onUpdate({ opacity }, rec));
            }}
          />
        </div>
      </div>

      {/* Collapsible Video Cards */}
      <div className="sb-prop-cards-grid">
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
                onPointerCancel={onSliderEnd}
                onBlur={onSliderEnd}
                onChange={(e) => {
                  const maskRadiusPx = Number(e.target.value);
                  onSliderChange((rec) => onUpdate({ maskRadiusPx }, rec));
                }}
              />
            </div>
          )}

          <div style={{ fontSize: 10.5, color: 'var(--ink-muted, #635F56)', lineHeight: 1.35 }}>
            {layer.maskKind === 'none'
              ? 'Square 512×512 frame (opaque VP9 — maximum sharpness).'
              : 'Exports crisp antialiased transparent corners (VP9 yuva420p).'}
          </div>
        </SectionBox>

        {isMultiVideo && (
          <SectionBox title="Clip Timing & Speed" defaultOpen>
            <LayerTimingControls
              startSec={layer.startSec}
              endSec={layer.endSec}
              durationSec={durationSec}
              onChange={(patch) => onUpdate(patch)}
            />
            <div className="sb-prop-grid2">
              <div className="sb-prop-field">
                <span className="sb-prop-lbl">Source In</span>
                <StudioStepper
                  compact
                  value={effectiveSourceIn}
                  min={0}
                  max={maxSourceIn}
                  step={0.1}
                  decimals={2}
                  suffix="s"
                  onChange={(sourceInSec) => onUpdate({ sourceInSec })}
                />
              </div>
              <div className="sb-prop-field">
                <span className="sb-prop-lbl">Clip Speed</span>
                <StudioStepper
                  compact
                  value={effectiveSpeed}
                  min={0.25}
                  max={8}
                  step={0.05}
                  decimals={2}
                  suffix="x"
                  onChange={(speed) => onUpdate({ speed })}
                />
              </div>
            </div>
          </SectionBox>
        )}
      </div>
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
      <div className="sb-prop-primary-grid">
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
