import { clamp, isMultiVideoLayers, resolveTextDirection } from './format';
import {
  CANVAS_SIZE,
  type CanvasBgState,
  type ExportOverlaySpec,
  type FreehandLayer,
  type FreehandPoint,
  type ImageLayer,
  type Layer,
  type ShapeLayer,
  type TextLayer,
  type VideoLayer,
} from '../types';

export type VideoDrawSource = HTMLVideoElement | HTMLImageElement | HTMLCanvasElement | null;
export type VideoSourceMap = Map<string, VideoDrawSource> | Record<string, VideoDrawSource>;

export interface LayerBounds {
  cx: number;
  cy: number;
  width: number;
  height: number;
  rotationDeg: number;
}

export interface TextLayoutMetrics {
  lines: string[];
  dir: 'rtl' | 'ltr';
  fontStr: string;
  lineHeightPx: number;
  maxLineWidth: number;
  contentHeight: number;
  boxWidth: number;
  boxHeight: number;
}

export interface LiveStrokePreview {
  points: FreehandPoint[];
  color: string;
  width: number;
}

export interface CompositeRenderOptions {
  canvasBg: CanvasBgState;
  layers: Layer[];
  /** Clip-relative time in seconds [0..durationSec], or null to ignore layer timing */
  clipTimeSec: number | null;
  /** Primary video draw source (backward-compatible single-video fallback) */
  videoSource: VideoDrawSource;
  /** Optional per-VideoLayer.id draw source map for multi-video sequential & PiP playback */
  videoSources?: VideoSourceMap;
  imageCache: ImageCache;
  /** Optional transient hover font preview on a specific text layer */
  previewFontLayerId?: string | null;
  previewFontFamily?: string | null;
  /** Active freehand brush stroke currently being drawn */
  liveStroke?: LiveStrokePreview | null;
  /** Optional layer ID to skip during live preview (e.g. text layer being inline-edited) */
  hiddenLayerId?: string | null;
  /** Toggle individual passes (useful for overlay-only export) */
  renderBg?: boolean;
  renderVideo?: boolean;
  renderOverlays?: boolean;
  /** Draw subtle placeholder frame if an image layer is still loading (live preview only) */
  showLoadingPlaceholders?: boolean;
}

export interface ProjectPreviewInput {
  canvasBg: CanvasBgState;
  layers: Layer[];
  timeline: {
    playheadSec: number;
    inSec: number;
    durationSec: number;
    speed: number;
  };
  activeVideoId: string | null;
}

/**
 * Taint-free HTMLImageElement cache using `crossOrigin = "anonymous"`.
 * MediaServer serves images with `Access-Control-Allow-Origin: *`, so
 * `canvas.toDataURL('image/png')` is guaranteed never to throw SecurityError.
 */
export class ImageCache {
  private loaded = new Map<string, HTMLImageElement>();
  private pending = new Map<string, Promise<HTMLImageElement | null>>();
  private failed = new Set<string>();

  getSync(url: string): HTMLImageElement | null {
    if (!url) return null;
    const img = this.loaded.get(url);
    if (img && img.complete && img.naturalWidth > 0) {
      return img;
    }
    return null;
  }

  ensureLoaded(url: string, onReady?: () => void): Promise<HTMLImageElement | null> {
    if (!url) return Promise.resolve(null);
    const existing = this.getSync(url);
    if (existing) return Promise.resolve(existing);

    const inflight = this.pending.get(url);
    if (inflight) {
      if (onReady) {
        inflight.then((img) => {
          if (img) onReady();
        });
      }
      return inflight;
    }

    if (this.failed.has(url)) {
      return Promise.resolve(null);
    }

    const promise = new Promise<HTMLImageElement | null>((resolve) => {
      const img = new Image();
      // Must be set BEFORE src so CORS headers are requested for MediaServer URLs
      img.crossOrigin = 'anonymous';
      img.decoding = 'async';

      img.onload = () => {
        this.pending.delete(url);
        this.failed.delete(url);
        this.loaded.set(url, img);
        onReady?.();
        resolve(img);
      };

      img.onerror = () => {
        this.pending.delete(url);
        this.failed.add(url);
        resolve(null);
      };

      img.src = url;
    });

    this.pending.set(url, promise);
    return promise;
  }

  retryFailed(url: string): void {
    this.failed.delete(url);
  }

  clear(): void {
    this.loaded.clear();
    this.pending.clear();
    this.failed.clear();
  }
}

export async function preloadLayerImages(
  layers: Layer[],
  imageCache: ImageCache,
): Promise<void> {
  const urls = new Set<string>();
  for (const layer of layers) {
    if (layer.type === 'image' && layer.visible && layer.srcUrl) {
      urls.add(layer.srcUrl);
    }
  }
  if (urls.size === 0) return;
  await Promise.all(Array.from(urls, (url) => imageCache.ensureLoaded(url)));
}

export function isLayerActiveAtTime(
  layer: Layer,
  clipTimeSec: number | null,
  hasMultipleVideos = false,
): boolean {
  if (!layer.visible) return false;
  if (clipTimeSec === null) return true;
  // In single-video mode, always keep the sole VideoLayer visible while scrubbing anywhere
  // across the full source video (e.g. picking Start/End Frame or dragging trim handles).
  if (layer.type === 'video' && !hasMultipleVideos) return true;
  const eps = 1e-3;
  return clipTimeSec >= layer.startSec - eps && clipTimeSec <= layer.endSec + eps;
}

export function resolveVideoSourceForLayer(
  layerId: string,
  videoSources: VideoSourceMap | undefined,
  fallbackSource: VideoDrawSource,
): VideoDrawSource {
  if (videoSources) {
    if (videoSources instanceof Map) {
      if (videoSources.has(layerId)) return videoSources.get(layerId) ?? null;
    } else if (layerId in videoSources) {
      return videoSources[layerId] ?? null;
    }
  }
  return fallbackSource;
}

/**
 * Returns sticker-relative clip time in seconds.
 * - Multi-video mode: playheadSec is ALREADY sticker-relative [0..durationSec].
 * - Single-video mode: returns UNCLAMPED `(playhead - inSec) / speed` so scrubbing
 *   outside `[inSec, outSec]` cleanly hides overlays outside the trim range (#21.1).
 * - Video-less transparent canvas: returns playheadSec directly.
 */
export function getClipTimeSec(
  state: ProjectPreviewInput,
  overridePlayheadSec?: number,
): number {
  const playhead =
    overridePlayheadSec !== undefined && Number.isFinite(overridePlayheadSec)
      ? overridePlayheadSec
      : state.timeline.playheadSec;
  if (!state.activeVideoId || isMultiVideoLayers(state.layers)) {
    return playhead;
  }
  const speed = Math.max(0.05, state.timeline.speed || 1);
  return (playhead - state.timeline.inSec) / speed;
}

export function getSourceDimensions(source: VideoDrawSource): { w: number; h: number } | null {
  if (!source) return null;
  if (source instanceof HTMLVideoElement) {
    if (source.readyState < 2 || source.videoWidth <= 0 || source.videoHeight <= 0) {
      return null;
    }
    return { w: source.videoWidth, h: source.videoHeight };
  }
  if (source instanceof HTMLCanvasElement) {
    if (source.width <= 0 || source.height <= 0) return null;
    return { w: source.width, h: source.height };
  }
  if (!source.complete || source.naturalWidth <= 0 || source.naturalHeight <= 0) {
    return null;
  }
  return { w: source.naturalWidth, h: source.naturalHeight };
}

export function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number,
): void {
  const r = clamp(radius, 0, Math.min(w, h) / 2);
  ctx.beginPath();
  if (r <= 0.01) {
    ctx.rect(x, y, w, h);
    return;
  }
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.arcTo(x + w, y, x + w, y + r, r);
  ctx.lineTo(x + w, y + h - r);
  ctx.arcTo(x + w, y + h, x + w - r, y + h, r);
  ctx.lineTo(x + r, y + h);
  ctx.arcTo(x, y + h, x, y + h - r, r);
  ctx.lineTo(x, y + r);
  ctx.arcTo(x, y, x + r, y, r);
  ctx.closePath();
}

function buildCanvasFontString(
  family: string,
  size: number,
  weight: number,
  italic: boolean,
): string {
  const safeFamily = (family || 'Segoe UI').replace(/["\\]/g, '').trim() || 'Segoe UI';
  const safeWeight = clamp(Math.round(weight || 700), 100, 950);
  const safeSize = clamp(size || 48, 8, 280);
  return `${italic ? 'italic ' : ''}${safeWeight} ${safeSize}px "${safeFamily}", "Segoe UI", Tahoma, sans-serif`;
}

function wrapParagraph(
  ctx: CanvasRenderingContext2D,
  paragraph: string,
  maxWidth: number,
): string[] {
  if (!paragraph) return [''];
  if (ctx.measureText(paragraph).width <= maxWidth) {
    return [paragraph];
  }

  const tokens = paragraph.split(/(\s+)/);
  const lines: string[] = [];
  let current = '';

  const pushBrokenWord = (word: string) => {
    let chunk = '';
    for (const ch of Array.from(word)) {
      const candidate = chunk + ch;
      if (chunk && ctx.measureText(candidate).width > maxWidth) {
        lines.push(chunk);
        chunk = ch;
      } else {
        chunk = candidate;
      }
    }
    if (chunk) current = chunk;
  };

  for (const token of tokens) {
    if (!token) continue;
    const candidate = current ? current + token : token.trimStart();
    if (!candidate) continue;

    if (ctx.measureText(candidate).width <= maxWidth) {
      current = candidate;
    } else if (current) {
      lines.push(current.trimEnd());
      const trimmed = token.trimStart();
      if (!trimmed) {
        current = '';
      } else if (ctx.measureText(trimmed).width <= maxWidth) {
        current = trimmed;
      } else {
        current = '';
        pushBrokenWord(trimmed);
      }
    } else {
      pushBrokenWord(token.trimStart());
    }
  }

  if (current) {
    lines.push(current.trimEnd());
  }

  return lines.length > 0 ? lines : [''];
}

export function measureTextLayout(
  ctx: CanvasRenderingContext2D,
  layer: TextLayer,
  fontFamilyOverride?: string | null,
): TextLayoutMetrics {
  const fontFamily = fontFamilyOverride || layer.fontFamily || 'Segoe UI';
  const fontStr = buildCanvasFontString(fontFamily, layer.fontSize, layer.fontWeight, layer.italic);
  const dir = resolveTextDirection(layer.text || '', layer.dir);
  const maxWidth = clamp(layer.width || 400, 48, CANVAS_SIZE * 2);

  ctx.save();
  ctx.font = fontStr;
  ctx.direction = dir;

  const rawText = layer.text ?? '';
  const paragraphs = rawText.split(/\r?\n/);
  const lines: string[] = [];

  for (const para of paragraphs) {
    const wrapped = wrapParagraph(ctx, para, maxWidth);
    lines.push(...wrapped);
  }
  if (lines.length === 0) {
    lines.push('');
  }

  let maxLineWidth = 0;
  for (const line of lines) {
    const w = ctx.measureText(line || ' ').width;
    if (w > maxLineWidth) maxLineWidth = w;
  }

  ctx.restore();

  const lineHeightPx = Math.max(10, layer.fontSize * clamp(layer.lineHeight || 1.2, 0.8, 2.5));
  const contentHeight = Math.max(lineHeightPx, lines.length * lineHeightPx);
  const strokePad = layer.strokeEnabled ? Math.max(0, layer.strokeWidth) * 2 : 0;
  const padX = layer.bgEnabled ? Math.max(0, layer.bgPaddingX) * 2 : 8;
  const padY = layer.bgEnabled ? Math.max(0, layer.bgPaddingY) * 2 : 6;

  const boxWidth = Math.max(36, maxLineWidth + strokePad + padX);
  const boxHeight = Math.max(24, contentHeight + strokePad + padY);

  return {
    lines,
    dir,
    fontStr,
    lineHeightPx,
    maxLineWidth,
    contentHeight,
    boxWidth,
    boxHeight,
  };
}

export function getFreehandLocalBounds(layer: FreehandLayer): {
  localCx: number;
  localCy: number;
  localWidth: number;
  localHeight: number;
} {
  if (!layer.points || layer.points.length === 0) {
    return { localCx: CANVAS_SIZE / 2, localCy: CANVAS_SIZE / 2, localWidth: 24, localHeight: 24 };
  }
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const pt of layer.points) {
    if (pt.x < minX) minX = pt.x;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.y < minY) minY = pt.y;
    if (pt.y > maxY) maxY = pt.y;
  }
  const pad = Math.max(6, layer.strokeWidth);
  return {
    localCx: (minX + maxX) / 2,
    localCy: (minY + maxY) / 2,
    localWidth: Math.max(16, maxX - minX + pad),
    localHeight: Math.max(16, maxY - minY + pad),
  };
}

export function getLayerBounds(
  ctx: CanvasRenderingContext2D,
  layer: Layer,
  previewFontOverride?: string | null,
): LayerBounds {
  switch (layer.type) {
    case 'video':
      return {
        cx: CANVAS_SIZE / 2,
        cy: CANVAS_SIZE / 2,
        width: CANVAS_SIZE,
        height: CANVAS_SIZE,
        rotationDeg: 0,
      };
    case 'text': {
      const m = measureTextLayout(ctx, layer, previewFontOverride);
      return {
        cx: layer.x,
        cy: layer.y,
        width: m.boxWidth,
        height: m.boxHeight,
        rotationDeg: layer.rotationDeg,
      };
    }
    case 'shape':
      return {
        cx: layer.x,
        cy: layer.y,
        width: Math.max(12, layer.width),
        height: Math.max(12, layer.height),
        rotationDeg: layer.rotationDeg,
      };
    case 'image':
      return {
        cx: layer.x,
        cy: layer.y,
        width: Math.max(12, layer.width),
        height: Math.max(12, layer.height),
        rotationDeg: layer.rotationDeg,
      };
    case 'freehand': {
      const fb = getFreehandLocalBounds(layer);
      return {
        cx: fb.localCx + layer.x,
        cy: fb.localCy + layer.y,
        width: Math.max(16, fb.localWidth * Math.abs(layer.scaleX || 1)),
        height: Math.max(16, fb.localHeight * Math.abs(layer.scaleY || 1)),
        rotationDeg: layer.rotationDeg,
      };
    }
  }
}

function pointToSegmentDistSq(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-6) {
    const ex = px - ax;
    const ey = py - ay;
    return ex * ex + ey * ey;
  }
  const t = clamp(((px - ax) * dx + (py - ay) * dy) / lenSq, 0, 1);
  const cx = ax + t * dx;
  const cy = ay + t * dy;
  const ex = px - cx;
  const ey = py - cy;
  return ex * ex + ey * ey;
}

/**
 * Hit-tests visible, unlocked non-video layers from frontmost (top) to backmost.
 */
export function hitTestOverlayLayers(
  ctx: CanvasRenderingContext2D,
  layers: Layer[],
  canvasX: number,
  canvasY: number,
  clipTimeSec: number | null,
  selectedLayerId: string | null,
  previewFontLayerId?: string | null,
  previewFontFamily?: string | null,
): Layer | null {
  for (let i = layers.length - 1; i >= 0; i--) {
    const layer = layers[i];
    if (layer.type === 'video' || layer.locked || !isLayerActiveAtTime(layer, clipTimeSec)) {
      continue;
    }

    const fontOverride =
      layer.type === 'text' && previewFontLayerId === layer.id ? previewFontFamily : null;
    const bounds = getLayerBounds(ctx, layer, fontOverride);

    const rad = (-bounds.rotationDeg * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const dx = canvasX - bounds.cx;
    const dy = canvasY - bounds.cy;
    const lx = dx * cos - dy * sin;
    const ly = dx * sin + dy * cos;

    const hitPad = 6;
    const inBox =
      Math.abs(lx) <= bounds.width / 2 + hitPad && Math.abs(ly) <= bounds.height / 2 + hitPad;

    if (!inBox) continue;

    if (layer.type === 'freehand' && layer.id !== selectedLayerId) {
      // Check actual stroke proximity so hollow/wide brush arcs don't block layers behind them
      const fb = getFreehandLocalBounds(layer);
      const sx = Math.abs(layer.scaleX || 1) > 0.01 ? layer.scaleX : 1;
      const sy = Math.abs(layer.scaleY || 1) > 0.01 ? layer.scaleY : 1;
      const localPtX = lx / sx + fb.localCx;
      const localPtY = ly / sy + fb.localCy;
      const tol = Math.max(10, layer.strokeWidth / 2 + 7);
      const tolSq = tol * tol;

      let hitStroke = false;
      const pts = layer.points;
      if (pts.length === 1) {
        const ddx = localPtX - pts[0].x;
        const ddy = localPtY - pts[0].y;
        hitStroke = ddx * ddx + ddy * ddy <= tolSq;
      } else {
        for (let p = 0; p < pts.length - 1; p++) {
          if (
            pointToSegmentDistSq(
              localPtX,
              localPtY,
              pts[p].x,
              pts[p].y,
              pts[p + 1].x,
              pts[p + 1].y,
            ) <= tolSq
          ) {
            hitStroke = true;
            break;
          }
        }
      }
      if (!hitStroke) continue;
    }

    return layer;
  }
  return null;
}

/**
 * Hit-tests whether a canonical 512x512 point falls inside the visible VideoLayer
 * (respecting pan, zoom, rotation, and either 512x512 frame-space mask for zoom >= 1.0
 * or layer-local PiP mask for zoom < 1.0 — matching drawVideoLayer & vp9_encoder.rs 1:1).
 */
export function hitTestVideoLayer(
  layer: VideoLayer,
  canvasX: number,
  canvasY: number,
  sourceDims: { w: number; h: number } | null,
): boolean {
  if (!layer.visible || layer.opacity <= 0.001) return false;
  if (canvasX < 0 || canvasX > CANVAS_SIZE || canvasY < 0 || canvasY > CANVAS_SIZE) {
    return false;
  }

  const zoom = Math.max(0.05, layer.zoom || 1);
  const isLocalPipMask = zoom < 1.0;

  // For zoom >= 1.0, apply sticker frame-space mask at [0..512]
  if (!isLocalPipMask) {
    if (layer.maskKind === 'circle') {
      const dx = canvasX - CANVAS_SIZE / 2;
      const dy = canvasY - CANVAS_SIZE / 2;
      if (dx * dx + dy * dy > (CANVAS_SIZE / 2) * (CANVAS_SIZE / 2)) {
        return false;
      }
    } else if (layer.maskKind === 'rounded') {
      const r = clamp(layer.maskRadiusPx, 0, CANVAS_SIZE / 2);
      if (r > 0) {
        const rx =
          canvasX < r ? r - canvasX : canvasX > CANVAS_SIZE - r ? canvasX - (CANVAS_SIZE - r) : 0;
        const ry =
          canvasY < r ? r - canvasY : canvasY > CANVAS_SIZE - r ? canvasY - (CANVAS_SIZE - r) : 0;
        if (rx > 0 && ry > 0 && rx * rx + ry * ry > r * r) {
          return false;
        }
      }
    }
  }

  // If dimensions aren't decoded yet, treat the entire frame as hittable
  if (!sourceDims || sourceDims.w <= 0 || sourceDims.h <= 0) {
    return true;
  }

  const baseScale = Math.max(CANVAS_SIZE / sourceDims.w, CANVAS_SIZE / sourceDims.h);
  const scaledW = sourceDims.w * baseScale * zoom;
  const scaledH = sourceDims.h * baseScale * zoom;
  const hw = scaledW / 2;
  const hh = scaledH / 2;

  const cx = CANVAS_SIZE / 2 + layer.panX;
  const cy = CANVAS_SIZE / 2 + layer.panY;
  const rad = (-layer.rotationDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const dx = canvasX - cx;
  const dy = canvasY - cy;
  const lx = dx * cos - dy * sin;
  const ly = dx * sin + dy * cos;

  if (Math.abs(lx) > hw || Math.abs(ly) > hh) {
    return false;
  }

  // For zoom < 1.0 (PiP / inset video), apply mask in layer-local space matching drawVideoLayer 1:1
  if (isLocalPipMask) {
    const minDim = Math.min(scaledW, scaledH);
    if (layer.maskKind === 'circle') {
      const r = minDim / 2;
      if (lx * lx + ly * ly > r * r) {
        return false;
      }
    } else if (layer.maskKind === 'rounded') {
      const r = clamp((layer.maskRadiusPx * minDim) / CANVAS_SIZE, 0, minDim / 2);
      if (r > 0) {
        const ax = Math.abs(lx);
        const ay = Math.abs(ly);
        const cornerX = hw - r;
        const cornerY = hh - r;
        if (ax > cornerX && ay > cornerY) {
          const cdx = ax - cornerX;
          const cdy = ay - cornerY;
          if (cdx * cdx + cdy * cdy > r * r) {
            return false;
          }
        }
      }
    }
  }

  return true;
}

/**
 * Renders the VideoLayer matching vp9_encoder.rs coordinate & mask math 1:1:
 *   baseScale = max(512 / videoW, 512 / videoH)
 *   scaledW   = videoW * baseScale * zoom
 *   scaledH   = videoH * baseScale * zoom
 *   center    = (256 + panX, 256 + panY)
 *   - zoom >= 1.0: rounded/circle mask clips the outer 512x512 sticker frame.
 *   - zoom < 1.0 (PiP): rounded/circle mask clips in layer-local space so it moves,
 *     zooms, and rotates with the inset video rectangle!
 */
export function drawVideoLayer(
  ctx: CanvasRenderingContext2D,
  layer: VideoLayer,
  source: VideoDrawSource,
): void {
  const dims = getSourceDimensions(source);
  if (!source || !dims) return;

  const baseScale = Math.max(CANVAS_SIZE / dims.w, CANVAS_SIZE / dims.h);
  const zoom = Math.max(0.05, layer.zoom || 1);
  const scaledW = dims.w * baseScale * zoom;
  const scaledH = dims.h * baseScale * zoom;
  const isLocalPipMask = zoom < 1.0;

  ctx.save();

  // Frame-space clip mask for normal full-frame stickers (zoom >= 1.0)
  if (!isLocalPipMask) {
    if (layer.maskKind === 'circle') {
      ctx.beginPath();
      ctx.arc(CANVAS_SIZE / 2, CANVAS_SIZE / 2, CANVAS_SIZE / 2, 0, Math.PI * 2);
      ctx.closePath();
      ctx.clip();
    } else if (layer.maskKind === 'rounded') {
      drawRoundedRectPath(ctx, 0, 0, CANVAS_SIZE, CANVAS_SIZE, layer.maskRadiusPx);
      ctx.clip();
    }
  }

  ctx.globalAlpha = clamp(layer.opacity, 0, 1);
  ctx.translate(CANVAS_SIZE / 2 + layer.panX, CANVAS_SIZE / 2 + layer.panY);
  if (layer.rotationDeg) {
    ctx.rotate((layer.rotationDeg * Math.PI) / 180);
  }
  if (layer.flipH || layer.flipV) {
    ctx.scale(layer.flipH ? -1 : 1, layer.flipV ? -1 : 1);
  }

  // Layer-local PiP clip mask (zoom < 1.0) — moves, pans, and rotates cleanly WITH the inset video!
  if (isLocalPipMask) {
    const minDim = Math.min(scaledW, scaledH);
    if (layer.maskKind === 'circle') {
      ctx.beginPath();
      ctx.arc(0, 0, minDim / 2, 0, Math.PI * 2);
      ctx.closePath();
      ctx.clip();
    } else if (layer.maskKind === 'rounded') {
      const localRadius = clamp((layer.maskRadiusPx * minDim) / CANVAS_SIZE, 0, minDim / 2);
      drawRoundedRectPath(ctx, -scaledW / 2, -scaledH / 2, scaledW, scaledH, localRadius);
      ctx.clip();
    }
  }

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, -scaledW / 2, -scaledH / 2, scaledW, scaledH);

  ctx.restore();
}

export function drawTextLayer(
  ctx: CanvasRenderingContext2D,
  layer: TextLayer,
  fontFamilyOverride?: string | null,
): void {
  const metrics = measureTextLayout(ctx, layer, fontFamilyOverride);
  const opacity = clamp(layer.opacity, 0, 1);
  if (opacity <= 0.001) return;

  ctx.save();
  ctx.globalAlpha = opacity;
  ctx.translate(layer.x, layer.y);
  if (layer.rotationDeg) {
    ctx.rotate((layer.rotationDeg * Math.PI) / 180);
  }

  // Optional rounded background pill behind text
  if (layer.bgEnabled && layer.bgOpacity > 0) {
    ctx.save();
    ctx.globalAlpha = opacity * clamp(layer.bgOpacity, 0, 1);
    ctx.fillStyle = layer.bgColor || '#2D2D2D';
    drawRoundedRectPath(
      ctx,
      -metrics.boxWidth / 2,
      -metrics.boxHeight / 2,
      metrics.boxWidth,
      metrics.boxHeight,
      layer.bgRadius,
    );
    ctx.fill();
    ctx.restore();
  }

  ctx.font = metrics.fontStr;
  ctx.direction = metrics.dir;
  ctx.textBaseline = 'middle';

  let anchorX = 0;
  if (layer.align === 'left') {
    ctx.textAlign = 'left';
    anchorX = -metrics.maxLineWidth / 2;
  } else if (layer.align === 'right') {
    ctx.textAlign = 'right';
    anchorX = metrics.maxLineWidth / 2;
  } else {
    ctx.textAlign = 'center';
    anchorX = 0;
  }

  const totalTextHeight = (metrics.lines.length - 1) * metrics.lineHeightPx;
  const startY = -totalTextHeight / 2;
  const hasStroke = layer.strokeEnabled && layer.strokeWidth > 0;

  // Outline pass (drawn beneath fill with lineWidth = strokeWidth * 2 so outer outline thickness == strokeWidth)
  if (hasStroke) {
    ctx.save();
    if (layer.shadowEnabled) {
      ctx.shadowColor = layer.shadowColor || 'rgba(0,0,0,0.55)';
      ctx.shadowBlur = Math.max(0, layer.shadowBlur);
      ctx.shadowOffsetX = layer.shadowX;
      ctx.shadowOffsetY = layer.shadowY;
    }
    ctx.strokeStyle = layer.strokeColor || '#2D2D2D';
    ctx.lineWidth = layer.strokeWidth * 2;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.miterLimit = 2;

    for (let i = 0; i < metrics.lines.length; i++) {
      const line = metrics.lines[i];
      if (!line) continue;
      ctx.strokeText(line, anchorX, startY + i * metrics.lineHeightPx);
    }
    ctx.restore();
  }

  // Fill pass
  ctx.save();
  if (layer.shadowEnabled && !hasStroke) {
    ctx.shadowColor = layer.shadowColor || 'rgba(0,0,0,0.55)';
    ctx.shadowBlur = Math.max(0, layer.shadowBlur);
    ctx.shadowOffsetX = layer.shadowX;
    ctx.shadowOffsetY = layer.shadowY;
  }
  ctx.fillStyle = layer.color || '#FFFFFF';
  for (let i = 0; i < metrics.lines.length; i++) {
    const line = metrics.lines[i];
    if (!line) continue;
    ctx.fillText(line, anchorX, startY + i * metrics.lineHeightPx);
  }
  ctx.restore();

  ctx.restore();
}

function buildStarOrBadgePath(
  ctx: CanvasRenderingContext2D,
  hw: number,
  hh: number,
  points: number,
  innerRatio: number,
  scalloped: boolean,
): void {
  const count = Math.max(3, Math.round(points));
  const ratio = clamp(innerRatio, 0.15, 0.96);
  const totalVertices = count * 2;
  const step = (Math.PI * 2) / totalVertices;
  const startAngle = -Math.PI / 2;

  ctx.beginPath();
  if (!scalloped) {
    for (let i = 0; i < totalVertices; i++) {
      const angle = startAngle + i * step;
      const rScale = i % 2 === 0 ? 1 : ratio;
      const px = Math.cos(angle) * hw * rScale;
      const py = Math.sin(angle) * hh * rScale;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    return;
  }

  // Scalloped badge seal using smooth quadratic curves between inner valleys and outer peaks
  const pts: Array<{ x: number; y: number }> = [];
  for (let i = 0; i < totalVertices; i++) {
    const angle = startAngle + i * step;
    const rScale = i % 2 === 0 ? 1 : ratio;
    pts.push({
      x: Math.cos(angle) * hw * rScale,
      y: Math.sin(angle) * hh * rScale,
    });
  }
  const last = pts[pts.length - 1];
  const first = pts[0];
  ctx.moveTo((last.x + first.x) / 2, (last.y + first.y) / 2);
  for (let i = 0; i < pts.length; i++) {
    const cur = pts[i];
    const next = pts[(i + 1) % pts.length];
    ctx.quadraticCurveTo(cur.x, cur.y, (cur.x + next.x) / 2, (cur.y + next.y) / 2);
  }
  ctx.closePath();
}

export function drawShapeLayer(ctx: CanvasRenderingContext2D, layer: ShapeLayer): void {
  const opacity = clamp(layer.opacity, 0, 1);
  if (opacity <= 0.001) return;

  const w = Math.max(4, layer.width);
  const h = Math.max(4, layer.height);
  const hw = w / 2;
  const hh = h / 2;

  ctx.save();
  ctx.globalAlpha = opacity;
  ctx.translate(layer.x, layer.y);
  if (layer.rotationDeg) {
    ctx.rotate((layer.rotationDeg * Math.PI) / 180);
  }

  const strokeW = Math.max(0, layer.strokeWidth);
  if (layer.dashed) {
    ctx.setLineDash([Math.max(8, strokeW * 2.2), Math.max(6, strokeW * 1.4)]);
  }
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.fillStyle = layer.fillColor || '#D32F2F';
  ctx.strokeStyle = layer.strokeColor || '#2D2D2D';
  ctx.lineWidth = strokeW;

  if (layer.shape === 'line') {
    ctx.beginPath();
    ctx.moveTo(-hw, 0);
    ctx.lineTo(hw, 0);
    if (layer.strokeEnabled && strokeW > 0) {
      ctx.stroke();
    } else if (layer.fillEnabled) {
      ctx.strokeStyle = layer.fillColor;
      ctx.lineWidth = Math.max(4, strokeW);
      ctx.stroke();
    }
    ctx.restore();
    return;
  }

  if (layer.shape === 'arrow') {
    const headLen = clamp(Math.min(w * 0.42, Math.max(h * 0.7, strokeW * 2.4)), 14, w * 0.65);
    const headStrokeW = layer.strokeEnabled && strokeW > 0 ? Math.max(2, strokeW * 0.55) : 0;
    // Keep arrowhead strictly inside the layer's height gizmo bounds (L7.5)
    const headHalfH = Math.max(4, hh - headStrokeW * 0.5);
    const shaftEnd = hw - headLen * 0.82;

    // Shaft
    ctx.beginPath();
    ctx.moveTo(-hw, 0);
    ctx.lineTo(shaftEnd, 0);
    if (layer.strokeEnabled && strokeW > 0) {
      ctx.lineWidth = Math.min(strokeW, Math.max(2, h * 0.55));
      ctx.stroke();
    } else {
      ctx.strokeStyle = layer.fillColor || '#D32F2F';
      ctx.lineWidth = Math.min(Math.max(6, strokeW), Math.max(2, h * 0.55));
      ctx.stroke();
    }

    // Solid arrowhead triangle
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.moveTo(hw, 0);
    ctx.lineTo(hw - headLen, -headHalfH);
    ctx.lineTo(hw - headLen * 0.72, 0);
    ctx.lineTo(hw - headLen, headHalfH);
    ctx.closePath();

    if (layer.fillEnabled) {
      ctx.fill();
    } else {
      ctx.fillStyle = layer.strokeColor || '#2D2D2D';
      ctx.fill();
    }
    if (headStrokeW > 0) {
      ctx.lineWidth = headStrokeW;
      ctx.stroke();
    }

    ctx.restore();
    return;
  }

  switch (layer.shape) {
    case 'rect':
      ctx.beginPath();
      ctx.rect(-hw, -hh, w, h);
      break;
    case 'rounded-rect':
      drawRoundedRectPath(ctx, -hw, -hh, w, h, layer.cornerRadius);
      break;
    case 'ellipse':
      ctx.beginPath();
      ctx.ellipse(0, 0, hw, hh, 0, 0, Math.PI * 2);
      break;
    case 'star':
      buildStarOrBadgePath(ctx, hw, hh, layer.starPoints || 5, layer.innerRatio || 0.46, false);
      break;
    case 'badge':
      buildStarOrBadgePath(ctx, hw, hh, layer.starPoints || 12, layer.innerRatio || 0.78, true);
      break;
  }

  if (layer.fillEnabled) {
    ctx.fill();
  }
  if (layer.strokeEnabled && strokeW > 0) {
    ctx.stroke();
  }

  ctx.restore();
}

export function drawSmoothStrokePoints(
  ctx: CanvasRenderingContext2D,
  points: FreehandPoint[],
  color: string,
  width: number,
): void {
  if (!points || points.length === 0) return;

  ctx.strokeStyle = color || '#D32F2F';
  ctx.fillStyle = color || '#D32F2F';
  ctx.lineWidth = Math.max(1, width);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  if (points.length === 1) {
    ctx.beginPath();
    ctx.arc(points[0].x, points[0].y, Math.max(1, width) / 2, 0, Math.PI * 2);
    ctx.fill();
    return;
  }

  if (points.length === 2) {
    ctx.beginPath();
    ctx.moveTo(points[0].x, points[0].y);
    ctx.lineTo(points[1].x, points[1].y);
    ctx.stroke();
    return;
  }

  // Smooth quadratic-curve midpoint interpolation
  ctx.beginPath();
  ctx.moveTo(points[0].x, points[0].y);
  for (let i = 1; i < points.length - 1; i++) {
    const midX = (points[i].x + points[i + 1].x) / 2;
    const midY = (points[i].y + points[i + 1].y) / 2;
    ctx.quadraticCurveTo(points[i].x, points[i].y, midX, midY);
  }
  const last = points[points.length - 1];
  ctx.lineTo(last.x, last.y);
  ctx.stroke();
}

export function drawFreehandLayer(ctx: CanvasRenderingContext2D, layer: FreehandLayer): void {
  const opacity = clamp(layer.opacity, 0, 1);
  if (opacity <= 0.001 || !layer.points || layer.points.length === 0) return;

  const fb = getFreehandLocalBounds(layer);
  ctx.save();
  ctx.globalAlpha = opacity;
  ctx.translate(fb.localCx + layer.x, fb.localCy + layer.y);
  if (layer.rotationDeg) {
    ctx.rotate((layer.rotationDeg * Math.PI) / 180);
  }
  const sx = layer.scaleX || 1;
  const sy = layer.scaleY || 1;
  if (sx !== 1 || sy !== 1) {
    ctx.scale(sx, sy);
  }
  ctx.translate(-fb.localCx, -fb.localCy);

  drawSmoothStrokePoints(ctx, layer.points, layer.strokeColor, layer.strokeWidth);
  ctx.restore();
}

// Cached scratch canvas for clipped shadowed images (#23: avoids per-frame canvas allocation at 60fps)
let imageShadowScratchCanvas: HTMLCanvasElement | null = null;

function getImageShadowScratchCanvas(w: number, h: number): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  if (!imageShadowScratchCanvas) {
    imageShadowScratchCanvas = document.createElement('canvas');
  }
  if (imageShadowScratchCanvas.width !== w || imageShadowScratchCanvas.height !== h) {
    imageShadowScratchCanvas.width = w;
    imageShadowScratchCanvas.height = h;
  }
  return imageShadowScratchCanvas;
}

export function drawImageLayer(
  ctx: CanvasRenderingContext2D,
  layer: ImageLayer,
  imageCache: ImageCache,
  showPlaceholder = false,
): void {
  const opacity = clamp(layer.opacity, 0, 1);
  if (opacity <= 0.001) return;

  const w = Math.max(4, layer.width);
  const h = Math.max(4, layer.height);
  const hw = w / 2;
  const hh = h / 2;
  const img = imageCache.getSync(layer.srcUrl);

  ctx.save();
  ctx.globalAlpha = opacity;
  ctx.translate(layer.x, layer.y);
  if (layer.rotationDeg) {
    ctx.rotate((layer.rotationDeg * Math.PI) / 180);
  }

  if (!img) {
    if (showPlaceholder) {
      ctx.fillStyle = 'rgba(232, 228, 217, 0.75)';
      ctx.strokeStyle = '#2D2D2D';
      ctx.lineWidth = 2;
      ctx.setLineDash([6, 4]);
      drawRoundedRectPath(ctx, -hw, -hh, w, h, Math.min(8, w / 4));
      ctx.fill();
      ctx.stroke();
    }
    ctx.restore();
    return;
  }

  const hasClip = layer.circleCrop || layer.cornerRadius > 0;

  // H8 + #23: Real visible silhouette drop shadow using reusable scratch canvas (zero 60fps allocation!)
  if (layer.shadowEnabled && hasClip) {
    const offW = Math.max(1, Math.ceil(w));
    const offH = Math.max(1, Math.ceil(h));
    const off = getImageShadowScratchCanvas(offW, offH);
    const offCtx = off?.getContext('2d') ?? null;
    if (off && offCtx) {
      offCtx.clearRect(0, 0, offW, offH);
      offCtx.save();
      if (layer.circleCrop) {
        offCtx.beginPath();
        offCtx.ellipse(offW / 2, offH / 2, offW / 2, offH / 2, 0, 0, Math.PI * 2);
        offCtx.closePath();
        offCtx.clip();
      } else {
        drawRoundedRectPath(offCtx, 0, 0, offW, offH, layer.cornerRadius);
        offCtx.clip();
      }
      if (layer.flipH || layer.flipV) {
        offCtx.translate(offW / 2, offH / 2);
        offCtx.scale(layer.flipH ? -1 : 1, layer.flipV ? -1 : 1);
        offCtx.translate(-offW / 2, -offH / 2);
      }
      offCtx.imageSmoothingEnabled = true;
      offCtx.imageSmoothingQuality = 'high';
      offCtx.drawImage(img, 0, 0, offW, offH);
      offCtx.restore();

      ctx.shadowColor = 'rgba(0, 0, 0, 0.45)';
      ctx.shadowBlur = 12;
      ctx.shadowOffsetX = 0;
      ctx.shadowOffsetY = 4;
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(off, -hw, -hh, w, h);
      ctx.restore();
      return;
    }
  }

  if (layer.circleCrop) {
    ctx.beginPath();
    ctx.ellipse(0, 0, hw, hh, 0, 0, Math.PI * 2);
    ctx.closePath();
    ctx.clip();
  } else if (layer.cornerRadius > 0) {
    drawRoundedRectPath(ctx, -hw, -hh, w, h, layer.cornerRadius);
    ctx.clip();
  }

  if (layer.shadowEnabled && !hasClip) {
    ctx.shadowColor = 'rgba(0, 0, 0, 0.45)';
    ctx.shadowBlur = 12;
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = 4;
  }

  if (layer.flipH || layer.flipV) {
    ctx.scale(layer.flipH ? -1 : 1, layer.flipV ? -1 : 1);
  }

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, -hw, -hh, w, h);
  ctx.restore();
}

/**
 * Canonical 512x512 composite renderer shared 1:1 between live StageCanvas preview,
 * timed overlay PNG export, and 256x256 Saved Project thumbnail capture.
 */
export function renderCompositeFrame(
  ctx: CanvasRenderingContext2D,
  opts: CompositeRenderOptions,
): void {
  ctx.clearRect(0, 0, CANVAS_SIZE, CANVAS_SIZE);

  if (opts.renderBg !== false && opts.canvasBg.mode === 'solid') {
    ctx.save();
    ctx.fillStyle = opts.canvasBg.color || '#FFFFFF';
    ctx.fillRect(0, 0, CANVAS_SIZE, CANVAS_SIZE);
    ctx.restore();
  }

  const hasMultipleVideos = isMultiVideoLayers(opts.layers);
  for (const layer of opts.layers) {
    if (opts.hiddenLayerId && layer.id === opts.hiddenLayerId) continue;
    if (!isLayerActiveAtTime(layer, opts.clipTimeSec, hasMultipleVideos)) continue;

    if (layer.type === 'video') {
      if (opts.renderVideo !== false) {
        const src = resolveVideoSourceForLayer(layer.id, opts.videoSources, opts.videoSource);
        drawVideoLayer(ctx, layer, src);
      }
      continue;
    }

    if (opts.renderOverlays === false) continue;

    switch (layer.type) {
      case 'text': {
        const fontOverride =
          opts.previewFontLayerId === layer.id ? opts.previewFontFamily : null;
        drawTextLayer(ctx, layer, fontOverride);
        break;
      }
      case 'shape':
        drawShapeLayer(ctx, layer);
        break;
      case 'freehand':
        drawFreehandLayer(ctx, layer);
        break;
      case 'image':
        drawImageLayer(ctx, layer, opts.imageCache, opts.showLoadingPlaceholders);
        break;
    }
  }

  if (opts.liveStroke && opts.liveStroke.points.length > 0) {
    ctx.save();
    drawSmoothStrokePoints(
      ctx,
      opts.liveStroke.points,
      opts.liveStroke.color,
      opts.liveStroke.width,
    );
    ctx.restore();
  }
}

function canvasToRawPngBase64(canvas: HTMLCanvasElement): string {
  const dataUrl = canvas.toDataURL('image/png');
  const commaIdx = dataUrl.indexOf(',');
  return commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl;
}

/**
 * Renders visible non-video layers into minimal 512x512 RGBA PNGs for FFmpeg compositing.
 * Groups contiguous z-order runs (never merging across a visible VideoLayer!) sharing identical
 * (startSec, endSec) spans so:
 *  - Each run carries exact `zOrder` matching the index in `layers[]` (relative to every VideoLayer!)
 *  - Also preserves `behindVideo` for full single-video backward compatibility
 *  - When all overlays sit in one contiguous z-run and span [0, durationSec], produces exactly 1 PNG
 *  - Works identically for multi-video sequential / PiP / pure-transparent video-less stickers.
 */
export async function renderTimedOverlayPngs(
  layers: Layer[],
  durationSec: number,
  imageCache: ImageCache,
): Promise<ExportOverlaySpec[]> {
  const safeDur = Math.max(0.1, durationSec);
  const firstVideoIndex = layers.findIndex((l) => l.type === 'video' && l.visible);

  interface OverlayRun {
    startSec: number;
    endSec: number;
    behindVideo: boolean;
    zOrder: number;
    layers: Layer[];
  }

  const runs: OverlayRun[] = [];
  const allVisibleOverlays: Layer[] = [];
  let canMergeWithPrev = false;

  for (let i = 0; i < layers.length; i++) {
    const layer = layers[i];
    if (!layer.visible) continue;

    if (layer.type === 'video') {
      // A visible VideoLayer splits overlay runs so z-order relative to every video is 100% exact
      canMergeWithPrev = false;
      continue;
    }

    const startSec = Number(clamp(layer.startSec, 0, safeDur).toFixed(3));
    const endSec = Number(clamp(layer.endSec, startSec, safeDur).toFixed(3));
    if (endSec - startSec < 0.005) continue;

    allVisibleOverlays.push(layer);
    const behindVideo = firstVideoIndex >= 0 && i < firstVideoIndex;
    const prev = runs[runs.length - 1];

    if (
      canMergeWithPrev &&
      prev &&
      prev.behindVideo === behindVideo &&
      Math.abs(prev.startSec - startSec) < 0.002 &&
      Math.abs(prev.endSec - endSec) < 0.002
    ) {
      prev.layers.push(layer);
      prev.zOrder = i;
    } else {
      runs.push({ startSec, endSec, behindVideo, zOrder: i, layers: [layer] });
    }
    canMergeWithPrev = true;
  }

  if (runs.length === 0) return [];

  await preloadLayerImages(allVisibleOverlays, imageCache);

  const offscreen = document.createElement('canvas');
  offscreen.width = CANVAS_SIZE;
  offscreen.height = CANVAS_SIZE;
  const ctx = offscreen.getContext('2d');
  if (!ctx) return [];

  const results: ExportOverlaySpec[] = [];
  const transparentBg: CanvasBgState = {
    mode: 'transparent',
    color: '#FFFFFF',
    previewBackdrop: 'checker',
  };

  for (const run of runs) {
    renderCompositeFrame(ctx, {
      canvasBg: transparentBg,
      layers: run.layers,
      clipTimeSec: null,
      videoSource: null,
      imageCache,
      renderBg: false,
      renderVideo: false,
      renderOverlays: true,
      showLoadingPlaceholders: false,
    });

    results.push({
      pngBase64: canvasToRawPngBase64(offscreen),
      startSec: run.startSec,
      endSec: run.endSec,
      behindVideo: run.behindVideo,
      zOrder: run.zOrder,
    });
  }

  return results;
}

/**
 * Renders a crisp 256x256 composite RGBA PNG (raw base64 without data: prefix)
 * of the live sticker canvas for Portable Saved Projects thumbnails.
 */
export async function renderProjectPreviewPng(
  state: ProjectPreviewInput,
  videoEl: VideoDrawSource,
  imageCache: ImageCache,
  videoSources?: VideoSourceMap,
): Promise<string> {
  await preloadLayerImages(state.layers, imageCache);

  const fullCanvas = document.createElement('canvas');
  fullCanvas.width = CANVAS_SIZE;
  fullCanvas.height = CANVAS_SIZE;
  const fullCtx = fullCanvas.getContext('2d');
  if (!fullCtx) return '';

  const rawClipTime = getClipTimeSec(state);
  const clipTimeSec = clamp(rawClipTime, 0, Math.max(0.05, state.timeline.durationSec));
  renderCompositeFrame(fullCtx, {
    canvasBg: state.canvasBg,
    layers: state.layers,
    clipTimeSec,
    videoSource: videoEl,
    videoSources,
    imageCache,
    renderBg: true,
    renderVideo: true,
    renderOverlays: true,
    showLoadingPlaceholders: false,
  });

  const thumbSize = 256;
  const thumbCanvas = document.createElement('canvas');
  thumbCanvas.width = thumbSize;
  thumbCanvas.height = thumbSize;
  const thumbCtx = thumbCanvas.getContext('2d');
  if (!thumbCtx) return '';

  thumbCtx.clearRect(0, 0, thumbSize, thumbSize);
  thumbCtx.imageSmoothingEnabled = true;
  thumbCtx.imageSmoothingQuality = 'high';
  thumbCtx.drawImage(fullCanvas, 0, 0, thumbSize, thumbSize);

  try {
    return canvasToRawPngBase64(thumbCanvas);
  } catch {
    // Fallback without video frame if an external video element ever lacked CORS headers
    renderCompositeFrame(fullCtx, {
      canvasBg: state.canvasBg,
      layers: state.layers,
      clipTimeSec,
      videoSource: null,
      imageCache,
      renderBg: true,
      renderVideo: false,
      renderOverlays: true,
      showLoadingPlaceholders: false,
    });
    thumbCtx.clearRect(0, 0, thumbSize, thumbSize);
    thumbCtx.drawImage(fullCanvas, 0, 0, thumbSize, thumbSize);
    try {
      return canvasToRawPngBase64(thumbCanvas);
    } catch {
      return '';
    }
  }
}
