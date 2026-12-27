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
  ArrowRight,
  Badge as BadgeIcon,
  Circle,
  Film,
  Frame,
  Hand,
  ImagePlus,
  Loader2,
  Magnet,
  Minus,
  MousePointer2,
  PenTool,
  Plus,
  RotateCcw,
  Shapes,
  Sparkles,
  Square,
  SquareRoundCorner,
  Star,
  Type,
  Upload,
} from 'lucide-react';
import { bridge } from '../lib/bridge';
import {
  ImageCache,
  getClipTimeSec,
  getFreehandLocalBounds,
  getLayerBounds,
  getSourceDimensions,
  hitTestOverlayLayers,
  hitTestVideoLayer,
  isLayerActiveAtTime,
  measureTextLayout,
  renderCompositeFrame,
  renderProjectPreviewPng,
  renderTimedOverlayPngs,
  type LayerBounds,
  type LiveStrokePreview,
  type VideoDrawSource,
} from '../lib/canvasRenderer';
import { clamp, isMultiVideoLayers, resolveTextDirection } from '../lib/format';
import { useEditor, type EditorSnapshot } from '../lib/store';
import { useAnchoredPopover } from '../lib/useAnchoredPopover';
import {
  CANVAS_SIZE,
  type BackdropMode,
  type FreehandLayer,
  type FreehandPoint,
  type ImageLayer,
  type Layer,
  type ShapeKind,
  type ShapeLayer,
  type TextLayer,
  type VideoLayer,
} from '../types';

type ResizeHandleId = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';

interface SnapGuide {
  axis: 'x' | 'y';
  pos: number;
  kind: 'center' | 'edge' | 'layer';
}

interface SnapTarget {
  pos: number;
  kind: 'center' | 'edge' | 'layer';
}

interface DragMoveState {
  mode: 'move';
  layerId: string;
  startCanvas: { x: number; y: number };
  origX: number;
  origY: number;
  origBounds: LayerBounds;
  snapshot: EditorSnapshot | null;
  moved: boolean;
}

interface DragResizeState {
  mode: 'resize';
  layerId: string;
  handle: ResizeHandleId;
  startCanvas: { x: number; y: number };
  origLayer: Layer;
  origBounds: LayerBounds;
  snapshot: EditorSnapshot;
  moved: boolean;
}

interface DragRotateState {
  mode: 'rotate';
  layerId: string;
  center: { x: number; y: number };
  startAngleDeg: number;
  origRotationDeg: number;
  snapshot: EditorSnapshot;
  moved: boolean;
}

interface DragPanVideoState {
  mode: 'pan-video';
  layerId: string;
  startCanvas: { x: number; y: number };
  origPanX: number;
  origPanY: number;
  snapshot: EditorSnapshot;
  moved: boolean;
}

interface DragDrawPenState {
  mode: 'draw-pen';
  points: FreehandPoint[];
}

interface DragDrawShapeState {
  mode: 'draw-shape';
  startCanvas: { x: number; y: number };
  currentCanvas: { x: number; y: number };
}

type ActiveDrag =
  | DragMoveState
  | DragResizeState
  | DragRotateState
  | DragPanVideoState
  | DragDrawPenState
  | DragDrawShapeState;

const SNAP_THRESHOLD = 6;
const SAFE_MARGIN = 24;

const SHAPE_ITEMS: Array<{ kind: ShapeKind; label: string; icon: typeof Square }> = [
  { kind: 'rounded-rect', label: 'Rounded Box', icon: SquareRoundCorner },
  { kind: 'rect', label: 'Rectangle', icon: Square },
  { kind: 'ellipse', label: 'Circle / Oval', icon: Circle },
  { kind: 'line', label: 'Line', icon: Minus },
  { kind: 'arrow', label: 'Arrow', icon: ArrowRight },
  { kind: 'star', label: 'Star', icon: Star },
  { kind: 'badge', label: 'Seal Badge', icon: BadgeIcon },
];

const PEN_SWATCHES = ['#D32F2F', '#2D2D2D', '#FFFFFF', '#F5B700', '#1976D2', '#2E7D32'];

const HANDLE_OFFSETS: Array<{ id: ResizeHandleId; ux: number; uy: number; cursor: string }> = [
  { id: 'nw', ux: -0.5, uy: -0.5, cursor: 'nwse-resize' },
  { id: 'n', ux: 0, uy: -0.5, cursor: 'ns-resize' },
  { id: 'ne', ux: 0.5, uy: -0.5, cursor: 'nesw-resize' },
  { id: 'e', ux: 0.5, uy: 0, cursor: 'ew-resize' },
  { id: 'se', ux: 0.5, uy: 0.5, cursor: 'nwse-resize' },
  { id: 's', ux: 0, uy: 0.5, cursor: 'ns-resize' },
  { id: 'sw', ux: -0.5, uy: 0.5, cursor: 'nesw-resize' },
  { id: 'w', ux: -0.5, uy: 0, cursor: 'ew-resize' },
];

function computeSnap(
  cx: number,
  cy: number,
  width: number,
  height: number,
  xTargets: SnapTarget[],
  yTargets: SnapTarget[],
): { cx: number; cy: number; guides: SnapGuide[] } {
  const hw = width / 2;
  const hh = height / 2;
  const guides: SnapGuide[] = [];

  let bestDx = Infinity;
  let bestXGuide: SnapGuide | null = null;
  const xProbes = [cx, cx - hw, cx + hw];
  for (const target of xTargets) {
    for (const probe of xProbes) {
      const diff = target.pos - probe;
      if (Math.abs(diff) <= SNAP_THRESHOLD && Math.abs(diff) < Math.abs(bestDx)) {
        bestDx = diff;
        bestXGuide = { axis: 'x', pos: target.pos, kind: target.kind };
      }
    }
  }

  let bestDy = Infinity;
  let bestYGuide: SnapGuide | null = null;
  const yProbes = [cy, cy - hh, cy + hh];
  for (const target of yTargets) {
    for (const probe of yProbes) {
      const diff = target.pos - probe;
      if (Math.abs(diff) <= SNAP_THRESHOLD && Math.abs(diff) < Math.abs(bestDy)) {
        bestDy = diff;
        bestYGuide = { axis: 'y', pos: target.pos, kind: target.kind };
      }
    }
  }

  const nextCx = bestXGuide ? cx + bestDx : cx;
  const nextCy = bestYGuide ? cy + bestDy : cy;
  if (bestXGuide) guides.push(bestXGuide);
  if (bestYGuide) guides.push(bestYGuide);

  return { cx: nextCx, cy: nextCy, guides };
}

function safeSetPointerCapture(el: Element | null, pointerId: number): void {
  if (!el) return;
  try {
    el.setPointerCapture(pointerId);
  } catch {
    // ignore synthetic/headless pointer capture errors
  }
}

function safeReleasePointerCapture(el: Element | null, pointerId: number): void {
  if (!el) return;
  try {
    if (el.hasPointerCapture(pointerId)) {
      el.releasePointerCapture(pointerId);
    }
  } catch {
    // ignore
  }
}

export function StageCanvas() {
  const {
    state,
    activeVideoAsset,
    selectedLayer,
    pickAndImportMedia,
    addTextLayer,
    addShapeLayer,
    addFreehandLayer,
    addImageLayerFromAsset,
    duplicateLayerAt,
    updateLayer,
    beginSnapshot,
    commitSnapshot,
    selectLayer,
    setBackdrop,
    setTool,
    setShapeKind,
    setBrush,
    setStageView,
    seekPlayhead,
    registerCanvasCapture,
  } = useEditor();

  const viewportRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const secondaryVideoHostRef = useRef<HTMLDivElement>(null);
  const inlineTextareaRef = useRef<HTMLTextAreaElement>(null);

  const imageCacheRef = useRef<ImageCache>(new ImageCache());
  const fallbackImgRef = useRef<HTMLImageElement | null>(null);
  const lastVideoFrameCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const hasDecodedVideoFrameRef = useRef(false);
  const initialSeekDoneRef = useRef(false);
  const lastSeekTargetRef = useRef<number | null>(null);

  // Per-layer video players for additional sequential / PiP VideoLayers (keyed by VideoLayer.id)
  interface SecondaryVideoPlayer {
    video: HTMLVideoElement;
    url: string;
    ready: boolean;
    hasDecoded: boolean;
    lastFrame: HTMLCanvasElement | null;
    lastSeekTarget: number | null;
    pendingSeek: number | null;
    cleanup: () => void;
  }
  const secondaryPlayersRef = useRef<Map<string, SecondaryVideoPlayer>>(new Map());
  const [videoReady, setVideoReady] = useState(false);
  const [renderTick, setRenderTick] = useState(0);
  const [viewportSize, setViewportSize] = useState({ w: 620, h: 560 });
  const [snapGuides, setSnapGuides] = useState<SnapGuide[]>([]);
  const [liveStroke, setLiveStroke] = useState<LiveStrokePreview | null>(null);
  const [shapeDraftRect, setShapeDraftRect] = useState<{
    x: number;
    y: number;
    w: number;
    h: number;
  } | null>(null);
  const [rotateBadgeDeg, setRotateBadgeDeg] = useState<number | null>(null);
  const [editingTextId, setEditingTextId] = useState<string | null>(null);
  const [emptyDismissed, setEmptyDismissed] = useState(false);

  const editingSnapshotRef = useRef<EditorSnapshot | null>(null);
  const editingOrigTextRef = useRef<string>('');
  const editingIsNewRef = useRef<boolean>(false);
  const dragRef = useRef<ActiveDrag | null>(null);
  const pendingSeekRef = useRef<number | null>(null);
  const wheelSnapRef = useRef<EditorSnapshot | null>(null);
  const wheelSnapTimerRef = useRef<number | null>(null);
  const pendingJumpSecRef = useRef<number | null>(null);
  const lastHandledSeekNonceRef = useRef<number>(state.timeline.seekNonce);

  const stateRef = useRef(state);
  stateRef.current = state;
  const isPlayingRef = useRef(state.timeline.isPlaying);
  isPlayingRef.current = state.timeline.isPlaying;
  const videoReadyRef = useRef(videoReady);
  videoReadyRef.current = videoReady;
  const liveStrokeRef = useRef(liveStroke);
  liveStrokeRef.current = liveStroke;
  const editingTextIdRef = useRef(editingTextId);
  editingTextIdRef.current = editingTextId;

  const shapePopover = useAnchoredPopover({ align: 'start' });

  const videoLayers = useMemo(
    () => state.layers.filter((l): l is VideoLayer => l.type === 'video'),
    [state.layers],
  );

  const activeVideoLayer = videoLayers[0] ?? null;
  const primaryVideoLayerId = activeVideoLayer?.id ?? null;

  // #2: Derive the primary <video> element's asset directly from activeVideoLayer.assetId
  // so reordering video layers in LayersPanel always binds each <video> to its true MediaAsset!
  const primaryVideoAsset = useMemo(() => {
    if (!activeVideoLayer) return activeVideoAsset;
    return state.mediaBin.find((a) => a.id === activeVideoLayer.assetId) ?? activeVideoAsset;
  }, [activeVideoAsset, activeVideoLayer, state.mediaBin]);

  const primaryVideoAssetRef = useRef(primaryVideoAsset);
  primaryVideoAssetRef.current = primaryVideoAsset;

  const secondaryVideoSpecs = useMemo(() => {
    if (videoLayers.length <= 1) return [];
    return videoLayers.slice(1).map((layer) => {
      const asset = state.mediaBin.find((a) => a.id === layer.assetId) ?? null;
      const url =
        asset?.proxyUrl ||
        (asset?.proxyStatus === 'building' ? null : asset?.srcUrl || null);
      return { layerId: layer.id, assetId: layer.assetId, url };
    });
  }, [state.mediaBin, videoLayers]);

  const secondaryVideoKey = useMemo(
    () => secondaryVideoSpecs.map((s) => `${s.layerId}:${s.url ?? ''}`).join('|'),
    [secondaryVideoSpecs],
  );

  // #10: Derived timing key of all video layers so paused seek immediately reacts to clip moves / Source In / Speed edits
  const videoTimingKey = useMemo(
    () =>
      videoLayers
        .map(
          (l) =>
            `${l.id}:${l.assetId}:${l.startSec}:${l.endSec}:${l.sourceInSec ?? ''}:${l.speed ?? ''}`,
        )
        .join('|'),
    [videoLayers],
  );

  const primaryAssetId = primaryVideoAsset?.id ?? null;
  const primaryAssetThumbUrl = primaryVideoAsset?.thumbUrl ?? null;
  const primaryAssetProxyStatus = primaryVideoAsset?.proxyStatus ?? 'none';

  const videoSourceUrl =
    primaryVideoAsset?.proxyUrl ||
    (primaryVideoAsset?.proxyStatus === 'building' ? null : primaryVideoAsset?.srcUrl || null);

  const computeLayerSourceTime = useCallback(
    (layer: VideoLayer, clipTimeSec: number): number => {
      const st = stateRef.current;
      const srcIn = layer.sourceInSec ?? st.timeline.inSec;
      const spd = Math.max(0.05, layer.speed ?? st.timeline.speed);
      const localElapsed = Math.max(0, clipTimeSec - layer.startSec);
      return Math.max(0, srcIn + localElapsed * spd);
    },
    [],
  );

  // Capture last valid decoded <video> frame at its exact natural resolution so seeking never flickers/jumps width
  const captureValidVideoFrame = useCallback((vid: HTMLVideoElement): boolean => {
    if (vid.readyState < 2 || vid.videoWidth <= 0 || vid.videoHeight <= 0 || vid.seeking) {
      return false;
    }
    let buf = lastVideoFrameCanvasRef.current;
    if (!buf) {
      buf = document.createElement('canvas');
      lastVideoFrameCanvasRef.current = buf;
    }
    if (buf.width !== vid.videoWidth || buf.height !== vid.videoHeight) {
      buf.width = vid.videoWidth;
      buf.height = vid.videoHeight;
    }
    const bctx = buf.getContext('2d');
    if (bctx) {
      try {
        bctx.clearRect(0, 0, buf.width, buf.height);
        bctx.drawImage(vid, 0, 0, buf.width, buf.height);
        hasDecodedVideoFrameRef.current = true;
        return true;
      } catch {
        return false;
      }
    }
    return false;
  }, []);

  const captureSecondaryFrame = useCallback((entry: SecondaryVideoPlayer): boolean => {
    const vid = entry.video;
    if (vid.readyState < 2 || vid.videoWidth <= 0 || vid.videoHeight <= 0 || vid.seeking) {
      return false;
    }
    let buf = entry.lastFrame;
    if (!buf) {
      buf = document.createElement('canvas');
      entry.lastFrame = buf;
    }
    if (buf.width !== vid.videoWidth || buf.height !== vid.videoHeight) {
      buf.width = vid.videoWidth;
      buf.height = vid.videoHeight;
    }
    const bctx = buf.getContext('2d');
    if (bctx) {
      try {
        bctx.clearRect(0, 0, buf.width, buf.height);
        bctx.drawImage(vid, 0, 0, buf.width, buf.height);
        entry.hasDecoded = true;
        return true;
      } catch {
        return false;
      }
    }
    return false;
  }, []);

  const getLiveVideoSource = useCallback((): VideoDrawSource => {
    const vid = videoRef.current;
    if (
      vid &&
      videoReadyRef.current &&
      vid.readyState >= 2 &&
      vid.videoWidth > 0 &&
      !vid.seeking
    ) {
      // Only snapshot into the offscreen hold buffer while paused/scrubbing (zero extra full-frame copy during 60fps playback!)
      if (!isPlayingRef.current) {
        captureValidVideoFrame(vid);
      } else {
        hasDecodedVideoFrameRef.current = true;
      }
      return vid;
    }
    // Hold exact last decoded video frame during seeks / tool switches — ZERO width jump or flash!
    const buf = lastVideoFrameCanvasRef.current;
    if (buf && buf.width > 0 && buf.height > 0) {
      return buf;
    }
    // Only use fallback image BEFORE the <video> has decoded its first real frame
    if (!hasDecodedVideoFrameRef.current) {
      const fb = fallbackImgRef.current;
      if (fb && fb.complete && fb.naturalWidth > 0) {
        return fb;
      }
    }
    return null;
  }, [captureValidVideoFrame]);

  const getVideoSourcesMap = useCallback((): Map<string, VideoDrawSource> | undefined => {
    const players = secondaryPlayersRef.current;
    if (players.size === 0) return undefined;
    const map = new Map<string, VideoDrawSource>();
    const primaryLayer = stateRef.current.layers.find((l): l is VideoLayer => l.type === 'video');
    if (primaryLayer) {
      map.set(primaryLayer.id, getLiveVideoSource());
    }
    for (const [layerId, entry] of players.entries()) {
      const vid = entry.video;
      if (entry.ready && vid.readyState >= 2 && vid.videoWidth > 0 && !vid.seeking) {
        if (!isPlayingRef.current) {
          captureSecondaryFrame(entry);
        } else {
          entry.hasDecoded = true;
        }
        map.set(layerId, vid);
      } else if (entry.lastFrame && entry.lastFrame.width > 0 && entry.lastFrame.height > 0) {
        map.set(layerId, entry.lastFrame);
      } else {
        map.set(layerId, null);
      }
    }
    return map;
  }, [captureSecondaryFrame, getLiveVideoSource]);

  // Reset cached video frame & fallback ONLY when switching primary video asset (or clearing video)
  useEffect(() => {
    fallbackImgRef.current = null;
    lastVideoFrameCanvasRef.current = null;
    hasDecodedVideoFrameRef.current = false;
    lastSeekTargetRef.current = null;
    initialSeekDoneRef.current = false;
  }, [primaryAssetId]);

  // L7.4: Restore onboarding empty-state prompt on New Blank Canvas
  useEffect(() => {
    if (
      state.layers.length === 0 &&
      !state.activeVideoId &&
      state.mediaBin.length === 0 &&
      state.past.length === 0
    ) {
      setEmptyDismissed(false);
    }
  }, [state.activeVideoId, state.layers.length, state.mediaBin.length, state.past.length]);

  // Measure available stage area for responsive 512x512 canvas sizing
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const cr = entry.contentRect;
        setViewportSize({ w: Math.max(240, cr.width), h: Math.max(240, cr.height) });
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const baseDisplaySize = useMemo(() => {
    const usable = Math.min(viewportSize.w - 36, viewportSize.h - 36);
    return clamp(Math.floor(usable), 220, 680);
  }, [viewportSize]);

  const displaySize = useMemo(
    () => clamp(Math.round(baseDisplaySize * state.canvasZoom), 180, 1280),
    [baseDisplaySize, state.canvasZoom],
  );

  const canvasToDisplayScale = displaySize / CANVAS_SIZE;

  // Register WYSIWYG export + Saved Project thumbnail capture hooks into store.tsx
  useEffect(() => {
    registerCanvasCapture({
      renderTimedOverlays: () =>
        renderTimedOverlayPngs(
          stateRef.current.layers,
          stateRef.current.timeline.durationSec,
          imageCacheRef.current,
        ),
      renderProjectPreview: () =>
        renderProjectPreviewPng(
          stateRef.current,
          getLiveVideoSource(),
          imageCacheRef.current,
          getVideoSourcesMap(),
        ),
    });
    return () => registerCanvasCapture(null);
  }, [getLiveVideoSource, getVideoSourcesMap, registerCanvasCapture]);

  // Preload any new ImageLayer URLs into taint-free ImageCache
  useEffect(() => {
    let active = true;
    for (const layer of state.layers) {
      if (layer.type === 'image' && layer.srcUrl) {
        if (!imageCacheRef.current.getSync(layer.srcUrl)) {
          imageCacheRef.current.ensureLoaded(layer.srcUrl, () => {
            if (active) setRenderTick((t) => t + 1);
          });
        }
      }
    }
    return () => {
      active = false;
    };
  }, [state.layers]);

  // Draw canonical 512x512 frame onto HiDPI display canvas (accepts live playhead override for 60fps playback)
  const paintCanvas = useCallback(
    (overridePlayheadSec?: number) => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const targetPx = Math.round(CANVAS_SIZE * dpr);
      if (canvas.width !== targetPx || canvas.height !== targetPx) {
        canvas.width = targetPx;
        canvas.height = targetPx;
      }

      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const st = stateRef.current;
      const clipTimeSec = getClipTimeSec(st, overridePlayheadSec);
      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      renderCompositeFrame(ctx, {
        canvasBg: st.canvasBg,
        layers: st.layers,
        clipTimeSec,
        videoSource: getLiveVideoSource(),
        videoSources: getVideoSourcesMap(),
        imageCache: imageCacheRef.current,
        previewFontLayerId: st.selectedLayerId,
        previewFontFamily: st.previewFontFamily,
        liveStroke: liveStrokeRef.current,
        hiddenLayerId: editingTextIdRef.current,
        renderBg: true,
        renderVideo: true,
        renderOverlays: true,
        showLoadingPlaceholders: true,
      });

      ctx.restore();
    },
    [getLiveVideoSource, getVideoSourcesMap],
  );

  // Sync secondary <video> elements for multi-video sequential & PiP overlay layers
  useEffect(() => {
    const players = secondaryPlayersRef.current;
    const host = secondaryVideoHostRef.current;
    const wantedIds = new Set(secondaryVideoSpecs.map((s) => s.layerId));

    // Tear down removed secondary players
    for (const [id, entry] of Array.from(players.entries())) {
      if (!wantedIds.has(id)) {
        entry.cleanup();
        players.delete(id);
      }
    }

    // Create or swap URL for active secondary video layers
    for (const spec of secondaryVideoSpecs) {
      const existing = players.get(spec.layerId);
      if (existing && existing.url === (spec.url ?? '')) continue;
      if (existing) {
        existing.cleanup();
        players.delete(spec.layerId);
      }
      if (!spec.url) continue;

      const vid = document.createElement('video');
      vid.crossOrigin = 'anonymous';
      vid.preload = 'auto';
      vid.muted = true;
      vid.playsInline = true;
      vid.setAttribute('aria-hidden', 'true');
      vid.style.position = 'absolute';
      vid.style.width = '1px';
      vid.style.height = '1px';
      vid.style.opacity = '0.001';
      vid.style.pointerEvents = 'none';
      host?.appendChild(vid);

      const entry: SecondaryVideoPlayer = {
        video: vid,
        url: spec.url,
        ready: false,
        hasDecoded: false,
        lastFrame: null,
        lastSeekTarget: null,
        pendingSeek: null,
        cleanup: () => {},
      };

      const onLoadedData = () => {
        entry.ready = true;
        captureSecondaryFrame(entry);
        const layer = stateRef.current.layers.find(
          (l): l is VideoLayer => l.id === spec.layerId && l.type === 'video',
        );
        if (layer) {
          const clipTime = getClipTimeSec(stateRef.current);
          const maxSec = Number.isFinite(vid.duration) && vid.duration > 0 ? vid.duration - 0.004 : 9999;
          const target = clamp(computeLayerSourceTime(layer, clipTime), 0, Math.max(0, maxSec));
          entry.lastSeekTarget = target;
          if (Math.abs(vid.currentTime - target) > 0.012) {
            try {
              vid.currentTime = target;
              return;
            } catch {
              // ignore
            }
          }
        }
        paintCanvas();
      };

      const onSeeked = () => {
        if (entry.pendingSeek !== null && !vid.seeking) {
          const next = entry.pendingSeek;
          entry.pendingSeek = null;
          if (Math.abs(vid.currentTime - next) > 0.006) {
            try {
              vid.currentTime = next;
              return;
            } catch {
              // ignore
            }
          }
        }
        captureSecondaryFrame(entry);
        paintCanvas();
      };

      const onError = () => {
        entry.ready = false;
        paintCanvas();
      };

      vid.addEventListener('loadeddata', onLoadedData);
      vid.addEventListener('seeked', onSeeked);
      vid.addEventListener('error', onError);
      entry.cleanup = () => {
        vid.removeEventListener('loadeddata', onLoadedData);
        vid.removeEventListener('seeked', onSeeked);
        vid.removeEventListener('error', onError);
        vid.pause();
        vid.removeAttribute('src');
        vid.load();
        vid.remove();
      };

      players.set(spec.layerId, entry);
      vid.src = spec.url;
      vid.load();
    }
  }, [captureSecondaryFrame, computeLayerSourceTime, paintCanvas, secondaryVideoKey, secondaryVideoSpecs]);

  // Dispose all secondary video players and pending wheel-zoom undo timer on unmount
  useEffect(() => {
    return () => {
      for (const entry of secondaryPlayersRef.current.values()) {
        entry.cleanup();
      }
      secondaryPlayersRef.current.clear();
      if (wheelSnapTimerRef.current !== null) {
        window.clearTimeout(wheelSnapTimerRef.current);
        wheelSnapTimerRef.current = null;
      }
    };
  }, []);

  // Load / swap hidden <video> source when active video asset or proxyUrl updates
  useEffect(() => {
    const vid = videoRef.current;
    pendingSeekRef.current = null;
    initialSeekDoneRef.current = false;
    videoReadyRef.current = false;
    setVideoReady(false);

    if (!vid) return;
    if (!videoSourceUrl) {
      vid.pause();
      vid.removeAttribute('src');
      vid.load();
      paintCanvas();
      return;
    }

    // Listen ONLY to loadeddata (fires once per source load), NOT canplay (which fires on every seek/buffer!)
    const onLoadedData = () => {
      videoReadyRef.current = true;
      setVideoReady(true);
      captureValidVideoFrame(vid);

      if (!initialSeekDoneRef.current) {
        initialSeekDoneRef.current = true;
        const maxSec = Number.isFinite(vid.duration) && vid.duration > 0 ? vid.duration - 0.004 : 9999;
        const st = stateRef.current;
        const firstVidLayer = st.layers.find((l): l is VideoLayer => l.type === 'video');
        const rawTarget =
          isMultiVideoLayers(st.layers) && firstVidLayer
            ? computeLayerSourceTime(firstVidLayer, getClipTimeSec(st))
            : st.timeline.playheadSec;
        const targetSec = clamp(rawTarget, 0, Math.max(0, maxSec));
        lastSeekTargetRef.current = targetSec;
        if (Math.abs(vid.currentTime - targetSec) > 0.012) {
          try {
            vid.currentTime = targetSec;
            return;
          } catch {
            // ignore transient seek error
          }
        }
      }
      paintCanvas();
    };

    const onSeeked = () => {
      if (pendingSeekRef.current !== null && !vid.seeking) {
        const next = pendingSeekRef.current;
        pendingSeekRef.current = null;
        if (Math.abs(vid.currentTime - next) > 0.006) {
          try {
            vid.currentTime = next;
            return;
          } catch {
            // ignore
          }
        }
      }
      captureValidVideoFrame(vid);
      paintCanvas();
    };

    const onError = () => {
      videoReadyRef.current = false;
      setVideoReady(false);
      paintCanvas();
    };

    vid.addEventListener('loadeddata', onLoadedData);
    vid.addEventListener('seeked', onSeeked);
    vid.addEventListener('error', onError);

    vid.src = videoSourceUrl;
    vid.load();

    return () => {
      vid.removeEventListener('loadeddata', onLoadedData);
      vid.removeEventListener('seeked', onSeeked);
      vid.removeEventListener('error', onError);
    };
  }, [captureValidVideoFrame, paintCanvas, videoSourceUrl]);

  // Immediate fallback image (thumbUrl -> extract_exact_frame) ONLY before <video> decodes its first frame (M1.4)
  useEffect(() => {
    if (
      !primaryAssetId ||
      videoReady ||
      hasDecodedVideoFrameRef.current ||
      primaryAssetProxyStatus === 'ready'
    ) {
      return;
    }
    let cancelled = false;

    const loadFallbackUrl = (url: string) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        if (!cancelled && !hasDecodedVideoFrameRef.current) {
          fallbackImgRef.current = img;
          paintCanvas();
        }
      };
      img.src = url;
    };

    if (!fallbackImgRef.current && primaryAssetThumbUrl) {
      loadFallbackUrl(primaryAssetThumbUrl);
    }

    const timer = window.setTimeout(() => {
      if (cancelled || videoReadyRef.current || hasDecodedVideoFrameRef.current) return;
      const st = stateRef.current;
      const firstVidLayer = st.layers.find((l): l is VideoLayer => l.type === 'video');
      const frameSec =
        isMultiVideoLayers(st.layers) && firstVidLayer
          ? computeLayerSourceTime(firstVidLayer, getClipTimeSec(st))
          : st.timeline.playheadSec;
      bridge
        .extractExactFrame(primaryAssetId, frameSec)
        .then((frameUrl) => {
          if (!cancelled && !hasDecodedVideoFrameRef.current && frameUrl) {
            loadFallbackUrl(frameUrl);
          }
        })
        .catch(() => {});
    }, 120);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    computeLayerSourceTime,
    paintCanvas,
    primaryAssetId,
    primaryAssetProxyStatus,
    primaryAssetThumbUrl,
    state.timeline.playheadSec,
    videoReady,
  ]);

  // Sync <video> seek when playhead OR multi-video clip timing changes while paused (#1, #10)
  useEffect(() => {
    if (isPlayingRef.current || stateRef.current.timeline.isPlaying) return;
    const vid = videoRef.current;
    const st = stateRef.current;
    const multiVideo = isMultiVideoLayers(st.layers);
    const clipTime = getClipTimeSec(st);

    if (vid && videoReady && vid.readyState >= 1) {
      const maxSec = Number.isFinite(vid.duration) && vid.duration > 0 ? vid.duration - 0.004 : 9999;
      const primaryLayer = st.layers.find(
        (l): l is VideoLayer => l.id === primaryVideoLayerId && l.type === 'video',
      );
      const rawTarget =
        multiVideo && primaryLayer
          ? computeLayerSourceTime(primaryLayer, clipTime)
          : state.timeline.playheadSec;
      const target = clamp(rawTarget, 0, Math.max(0, maxSec));
      if (lastSeekTargetRef.current === null || Math.abs(target - lastSeekTargetRef.current) >= 0.0005) {
        lastSeekTargetRef.current = target;
        if (Math.abs(vid.currentTime - target) >= 0.004) {
          if (vid.seeking) {
            pendingSeekRef.current = target;
          } else {
            pendingSeekRef.current = null;
            try {
              vid.currentTime = target;
            } catch {
              // ignore transient seek errors
            }
          }
        }
      }
    }

    // Also seek any secondary sequential / PiP VideoLayers to their exact clip-relative source timestamp
    const players = secondaryPlayersRef.current;
    if (players.size > 0) {
      for (const layer of st.layers) {
        if (layer.type !== 'video' || layer.id === primaryVideoLayerId) continue;
        const entry = players.get(layer.id);
        if (!entry || !entry.ready || entry.video.readyState < 1) continue;
        const maxSec =
          Number.isFinite(entry.video.duration) && entry.video.duration > 0
            ? entry.video.duration - 0.004
            : 9999;
        const target = clamp(computeLayerSourceTime(layer, clipTime), 0, Math.max(0, maxSec));
        if (entry.lastSeekTarget !== null && Math.abs(target - entry.lastSeekTarget) < 0.0005) {
          continue;
        }
        entry.lastSeekTarget = target;
        if (Math.abs(entry.video.currentTime - target) < 0.004) continue;
        if (entry.video.seeking) {
          entry.pendingSeek = target;
        } else {
          entry.pendingSeek = null;
          try {
            entry.video.currentTime = target;
          } catch {
            // ignore
          }
        }
      }
    }
  }, [
    computeLayerSourceTime,
    primaryVideoLayerId,
    secondaryVideoKey,
    state.timeline.inSec,
    state.timeline.playheadSec,
    state.timeline.speed,
    videoReady,
    videoTimingKey,
  ]);

  // M1: Re-paint when editor state changes; skip redundant React paints during active playback (RAF loop drives 60fps painting!)
  useEffect(() => {
    if (isPlayingRef.current) return;
    paintCanvas();
  }, [
    paintCanvas,
    state.canvasBg,
    state.layers,
    state.selectedLayerId,
    state.previewFontFamily,
    state.timeline.playheadSec,
    state.timeline.inSec,
    state.timeline.durationSec,
    state.timeline.speed,
    videoReady,
    liveStroke,
    editingTextId,
    renderTick,
  ]);

  // Wave 7: When an explicit user seek occurs (⏮, Home, ruler click/drag, Start Frame) during active playback,
  // immediately jump the live RAF playhead & <video> elements without pausing playback!
  useEffect(() => {
    if (state.timeline.seekNonce === lastHandledSeekNonceRef.current) return;
    lastHandledSeekNonceRef.current = state.timeline.seekNonce;
    if (!isPlayingRef.current) return;

    const target = state.timeline.playheadSec;
    pendingJumpSecRef.current = target;

    const st = stateRef.current;
    const vid = videoRef.current;
    if (!isMultiVideoLayers(st.layers) && vid && videoReadyRef.current && vid.readyState >= 1) {
      const maxSec = Number.isFinite(vid.duration) && vid.duration > 0 ? vid.duration - 0.004 : target;
      try {
        vid.currentTime = clamp(target, 0, Math.max(0, maxSec));
        if (vid.paused && st.timeline.shuttleRate === 1 && st.timeline.speed >= 0.25 && st.timeline.speed <= 4.0) {
          void vid.play().catch(() => {});
        }
      } catch {
        // ignore transient seek errors
      }
    }
    paintCanvas(target);
  }, [paintCanvas, state.timeline.playheadSec, state.timeline.seekNonce]);

  // Smooth 60fps requestAnimationFrame loop playback (supports single-video, multi-video sequential/PiP, & video-less stickers)
  useEffect(() => {
    if (!state.timeline.isPlaying) {
      const vid = videoRef.current;
      if (vid && !vid.paused) vid.pause();
      for (const entry of secondaryPlayersRef.current.values()) {
        if (!entry.video.paused) entry.video.pause();
      }
      return;
    }

    let rafId = 0;
    let lastTs = performance.now();
    let curPlayhead = stateRef.current.timeline.playheadSec;

    const getLoopBounds = () => {
      const st = stateRef.current;
      const asset = primaryVideoAssetRef.current;
      if (!asset || isMultiVideoLayers(st.layers)) {
        // Video-less and multi-video modes both run strictly in sticker-relative [0..durationSec] (#1)
        return { start: 0, end: Math.max(0.1, st.timeline.durationSec) };
      }
      const start = Math.max(0, st.timeline.inSec);
      const speed = Math.max(0.1, st.timeline.speed);
      const requestedEnd = start + st.timeline.durationSec * speed;
      const vidDur = asset.durationSec ?? requestedEnd;
      const end = clamp(requestedEnd, start + 0.05, Math.max(start + 0.05, vidDur));
      return { start, end };
    };

    const initialBounds = getLoopBounds();
    if (curPlayhead < initialBounds.start || curPlayhead >= initialBounds.end - 0.01) {
      curPlayhead = initialBounds.start;
    }

    const canUseNative = (st: typeof stateRef.current, v: HTMLVideoElement | null): boolean => {
      if (isMultiVideoLayers(st.layers)) return false;
      return (
        Boolean(primaryVideoAssetRef.current) &&
        videoReadyRef.current &&
        Boolean(v) &&
        st.timeline.shuttleRate === 1 &&
        st.timeline.speed >= 0.25 &&
        st.timeline.speed <= 4.0
      );
    };

    const vid = videoRef.current;
    if (canUseNative(stateRef.current, vid) && vid) {
      try {
        if (Math.abs(vid.currentTime - curPlayhead) > 0.02) {
          vid.currentTime = curPlayhead;
        }
        vid.playbackRate = stateRef.current.timeline.speed;
        void vid.play().catch(() => {});
      } catch {
        // fallback handled inside tick
      }
    } else if (vid && !vid.paused) {
      vid.pause();
    }

    let lastStoreSync = performance.now();

    const syncMultiVideoPlayers = (st: typeof stateRef.current, playhead: number) => {
      const clipTime = getClipTimeSec(st, playhead);
      const shuttle = st.timeline.shuttleRate || 1;
      const allVideos = st.layers.filter((l): l is VideoLayer => l.type === 'video');
      const primaryId = allVideos[0]?.id ?? null;

      const syncOne = (
        vl: VideoLayer,
        v: HTMLVideoElement,
        activeNow: boolean,
        srcTime: number,
        effRate: number,
      ) => {
        const durLimit = Number.isFinite(v.duration) && v.duration > 0 ? v.duration - 0.004 : srcTime;
        const clampedSrc = clamp(srcTime, 0, Math.max(0, durLimit));
        if (activeNow && shuttle === 1 && effRate >= 0.25 && effRate <= 4.0) {
          if (Math.abs(v.playbackRate - effRate) > 0.02) v.playbackRate = effRate;
          if ((v.ended || Math.abs(v.currentTime - clampedSrc) > 0.14) && !v.seeking) {
            try {
              v.currentTime = clampedSrc;
            } catch {
              // ignore
            }
          }
          if (v.paused && !v.seeking) {
            void v.play().catch(() => {});
          }
        } else {
          if (!v.paused) v.pause();
          // #21.3: Pre-park inactive clips at their sourceInSec so loop replays never flash ending frames!
          const parkTarget = activeNow
            ? clampedSrc
            : clamp(vl.sourceInSec ?? 0, 0, Math.max(0, durLimit));
          if (!v.seeking && Math.abs(v.currentTime - parkTarget) > 0.02) {
            try {
              v.currentTime = parkTarget;
            } catch {
              // ignore
            }
          }
        }
      };

      for (const vl of allVideos) {
        const activeNow = vl.visible && clipTime >= vl.startSec - 0.01 && clipTime <= vl.endSec + 0.01;
        const srcTime = computeLayerSourceTime(vl, clipTime);
        const effRate = Math.max(0.05, vl.speed ?? st.timeline.speed) * shuttle;

        if (vl.id === primaryId) {
          const v = videoRef.current;
          if (!v || !videoReadyRef.current) continue;
          syncOne(vl, v, activeNow, srcTime, effRate);
          continue;
        }

        const entry = secondaryPlayersRef.current.get(vl.id);
        if (!entry || !entry.ready) continue;
        syncOne(vl, entry.video, activeNow, srcTime, effRate);
      }
    };

    const tick = (now: number) => {
      const dt = Math.min(0.1, Math.max(0, (now - lastTs) / 1000));
      lastTs = now;

      const st = stateRef.current;
      if (!st.timeline.isPlaying) return;

      const { start, end } = getLoopBounds();
      const span = Math.max(0.05, end - start);
      const v = videoRef.current;
      const hasMulti = isMultiVideoLayers(st.layers);
      const wantNative = canUseNative(st, v);

      // Wave 7: Honor explicit mid-playback jumps (⏮, Home, timeline ruler click/drag) immediately!
      if (pendingJumpSecRef.current !== null) {
        curPlayhead = pendingJumpSecRef.current;
        pendingJumpSecRef.current = null;
        if (!hasMulti && wantNative && v) {
          const maxSec = Number.isFinite(v.duration) && v.duration > 0 ? v.duration - 0.004 : curPlayhead;
          const clampedJump = clamp(curPlayhead, 0, Math.max(0, maxSec));
          if (Math.abs(v.currentTime - clampedJump) > 0.015) {
            try {
              v.currentTime = clampedJump;
            } catch {
              // ignore
            }
          }
          if (v.paused && !v.seeking) {
            void v.play().catch(() => {});
          }
        }
      }

      if (hasMulti) {
        // Multi-video playhead advances in real sticker seconds * shuttleRate (#1)
        const rate = st.timeline.shuttleRate || 1;
        curPlayhead += dt * rate;
        if (rate >= 0 && curPlayhead >= end) {
          curPlayhead = start + ((curPlayhead - start) % span);
        } else if (rate < 0 && curPlayhead < start) {
          curPlayhead = end - ((start - curPlayhead) % span);
        }
        syncMultiVideoPlayers(st, curPlayhead);
      } else if (wantNative && v) {
        if (Math.abs(v.playbackRate - st.timeline.speed) > 0.02) {
          v.playbackRate = st.timeline.speed;
        }
        // #21.2: Check v.ended BEFORE v.play() so EOF never flashes 0.0s before looping back to inSec!
        if (v.ended || v.currentTime >= end - 0.012 || v.currentTime < start - 0.05) {
          captureValidVideoFrame(v);
          curPlayhead = start;
          try {
            v.currentTime = start;
            if (v.paused) void v.play().catch(() => {});
          } catch {
            // ignore
          }
        } else {
          if (v.paused && !v.seeking) {
            try {
              if (Math.abs(v.currentTime - curPlayhead) > 0.03) {
                v.currentTime = curPlayhead;
              }
              void v.play().catch(() => {});
            } catch {
              // ignore
            }
          }
          curPlayhead = v.currentTime;
        }
      } else {
        if (v && !v.paused) {
          v.pause();
        }
        const rate = primaryVideoAssetRef.current
          ? st.timeline.speed * (st.timeline.shuttleRate || 1)
          : st.timeline.shuttleRate || 1;
        curPlayhead += dt * rate;
        if (rate >= 0 && curPlayhead >= end) {
          curPlayhead = start + ((curPlayhead - start) % span);
        } else if (rate < 0 && curPlayhead < start) {
          curPlayhead = end - ((start - curPlayhead) % span);
        }
        if (v && videoReadyRef.current && !v.seeking) {
          try {
            const target = clamp(curPlayhead, 0, v.duration || curPlayhead);
            if (Math.abs(v.currentTime - target) > 0.015) {
              v.currentTime = target;
            }
          } catch {
            // ignore
          }
        }
      }

      if (now - lastStoreSync >= 50) {
        lastStoreSync = now;
        seekPlayhead(curPlayhead, false);
      }
      paintCanvas(curPlayhead);
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(rafId);
      pendingJumpSecRef.current = null;
      const hasMulti = isMultiVideoLayers(stateRef.current.layers);
      const v = videoRef.current;
      if (v) {
        if (!v.paused) {
          if (!hasMulti) curPlayhead = v.currentTime;
          v.pause();
        }
        captureValidVideoFrame(v);
      }
      for (const entry of secondaryPlayersRef.current.values()) {
        if (!entry.video.paused) entry.video.pause();
        captureSecondaryFrame(entry);
      }
      // Flush exact paused playhead to store & lastSeekTargetRef so pausing never snaps backward!
      lastSeekTargetRef.current = curPlayhead;
      seekPlayhead(curPlayhead, false);
    };
  }, [
    captureSecondaryFrame,
    captureValidVideoFrame,
    computeLayerSourceTime,
    paintCanvas,
    seekPlayhead,
    state.timeline.isPlaying,
    state.timeline.shuttleRate,
    videoReady,
  ]);

  // Compute selected layer bounds in canonical 512x512 coordinates for the SVG gizmo
  const selectedBounds = useMemo<LayerBounds | null>(() => {
    if (!selectedLayer || selectedLayer.type === 'video' || !selectedLayer.visible) return null;
    const clipTimeSec = getClipTimeSec(state);
    if (!isLayerActiveAtTime(selectedLayer, clipTimeSec)) return null;

    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d') ?? document.createElement('canvas').getContext('2d');
    if (!ctx) return null;

    const fontOverride =
      selectedLayer.type === 'text' && state.selectedLayerId === selectedLayer.id
        ? state.previewFontFamily
        : null;
    return getLayerBounds(ctx, selectedLayer, fontOverride);
  }, [
    selectedLayer,
    state.selectedLayerId,
    state.previewFontFamily,
    state.timeline.playheadSec,
    state.timeline.inSec,
    state.timeline.durationSec,
    state.timeline.speed,
    state.activeVideoId,
  ]);

  const editingTextLayer = useMemo(
    () =>
      editingTextId
        ? (state.layers.find((l): l is TextLayer => l.id === editingTextId && l.type === 'text') ??
          null)
        : null,
    [editingTextId, state.layers],
  );

  // Focus inline textarea when entering inline text edit mode
  useEffect(() => {
    if (!editingTextId) return;
    const ta = inlineTextareaRef.current;
    if (ta) {
      ta.focus();
      ta.select();
    }
  }, [editingTextId]);

  // Auto-size inline textarea height so wrapped multiline text never clips
  useEffect(() => {
    const ta = inlineTextareaRef.current;
    if (!ta || !editingTextLayer) return;
    ta.style.height = 'auto';
    ta.style.height = `${Math.min(displaySize - 16, Math.max(36, ta.scrollHeight + 4))}px`;
  }, [
    editingTextLayer?.id,
    editingTextLayer?.text,
    editingTextLayer?.fontSize,
    editingTextLayer?.width,
    editingTextLayer?.lineHeight,
    displaySize,
  ]);

  const openInlineTextEdit = useCallback(
    (layer: TextLayer, isNewlyCreated = false) => {
      if (layer.locked) return;
      editingIsNewRef.current = isNewlyCreated;
      editingSnapshotRef.current = isNewlyCreated ? null : beginSnapshot();
      editingOrigTextRef.current = layer.text;
      selectLayer(layer.id);
      setEditingTextId(layer.id);
    },
    [beginSnapshot, selectLayer],
  );

  const commitInlineTextEdit = useCallback(() => {
    const id = editingTextIdRef.current;
    if (!id) return;
    const current = stateRef.current.layers.find((l): l is TextLayer => l.id === id && l.type === 'text');
    if (current && current.text !== editingOrigTextRef.current) {
      // M11: Coalesce newly created text edit into the creation snapshot; only push undo for existing layers
      if (!editingIsNewRef.current && editingSnapshotRef.current) {
        commitSnapshot(editingSnapshotRef.current);
      }
      const origFirstLine = editingOrigTextRef.current.trim().split('\n')[0]?.slice(0, 28) || '';
      const shouldSyncName =
        !current.name ||
        current.name === 'New Text' ||
        current.name === origFirstLine;
      const trimmedName = current.text.trim().split('\n')[0]?.slice(0, 28);
      if (shouldSyncName && trimmedName) {
        updateLayer(id, { name: trimmedName }, false);
      }
    }
    editingSnapshotRef.current = null;
    editingIsNewRef.current = false;
    setEditingTextId(null);
  }, [commitSnapshot, updateLayer]);

  const clientToCanvas = useCallback((clientX: number, clientY: number): { x: number; y: number } => {
    const el = frameRef.current;
    if (!el) return { x: CANVAS_SIZE / 2, y: CANVAS_SIZE / 2 };
    const rect = el.getBoundingClientRect();
    const x = ((clientX - rect.left) / Math.max(1, rect.width)) * CANVAS_SIZE;
    const y = ((clientY - rect.top) / Math.max(1, rect.height)) * CANVAS_SIZE;
    return { x, y };
  }, []);

  const collectSnapTargets = useCallback(
    (excludeLayerId: string): { xTargets: SnapTarget[]; yTargets: SnapTarget[] } => {
      const xTargets: SnapTarget[] = [
        { pos: CANVAS_SIZE / 2, kind: 'center' },
        { pos: 0, kind: 'edge' },
        { pos: CANVAS_SIZE, kind: 'edge' },
        { pos: SAFE_MARGIN, kind: 'edge' },
        { pos: CANVAS_SIZE - SAFE_MARGIN, kind: 'edge' },
      ];
      const yTargets: SnapTarget[] = [
        { pos: CANVAS_SIZE / 2, kind: 'center' },
        { pos: 0, kind: 'edge' },
        { pos: CANVAS_SIZE, kind: 'edge' },
        { pos: SAFE_MARGIN, kind: 'edge' },
        { pos: CANVAS_SIZE - SAFE_MARGIN, kind: 'edge' },
      ];

      const ctx = canvasRef.current?.getContext('2d');
      if (!ctx) return { xTargets, yTargets };
      const clipTime = getClipTimeSec(stateRef.current);

      for (const layer of stateRef.current.layers) {
        if (layer.id === excludeLayerId || layer.type === 'video' || !isLayerActiveAtTime(layer, clipTime)) {
          continue;
        }
        const b = getLayerBounds(ctx, layer);
        xTargets.push(
          { pos: b.cx, kind: 'layer' },
          { pos: b.cx - b.width / 2, kind: 'layer' },
          { pos: b.cx + b.width / 2, kind: 'layer' },
        );
        yTargets.push(
          { pos: b.cy, kind: 'layer' },
          { pos: b.cy - b.height / 2, kind: 'layer' },
          { pos: b.cy + b.height / 2, kind: 'layer' },
        );
      }

      return { xTargets, yTargets };
    },
    [],
  );

  // Canvas pointer down: dispatch based on active tool (Select, Pan, Text, Shape, Pen)
  const handleStagePointerDown = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      if (e.button !== 0 && e.button !== 1) return;
      // M11: Clicking outside inline textarea commits and stops without selecting/dragging underneath
      if (editingTextIdRef.current) {
        commitInlineTextEdit();
        return;
      }

      const pt = clientToCanvas(e.clientX, e.clientY);
      const st = stateRef.current;
      const effectiveTool = e.button === 1 ? 'pan' : st.tool;

      // 1. Freehand Pen tool
      if (effectiveTool === 'pen') {
        safeSetPointerCapture(e.currentTarget, e.pointerId);
        const startPt = { x: Number(pt.x.toFixed(1)), y: Number(pt.y.toFixed(1)) };
        dragRef.current = { mode: 'draw-pen', points: [startPt] };
        setLiveStroke({
          points: [startPt],
          color: st.brushColor,
          width: st.brushWidth,
        });
        setEmptyDismissed(true);
        return;
      }

      // 2. Text placement tool (click anywhere on canvas -> create & edit inline!)
      if (effectiveTool === 'text') {
        const created = addTextLayer('New Text');
        const nextX = clamp(Math.round(pt.x), 32, CANVAS_SIZE - 32);
        const nextY = clamp(Math.round(pt.y), 32, CANVAS_SIZE - 32);
        updateLayer(created.id, { x: nextX, y: nextY }, false);
        setEmptyDismissed(true);
        window.requestAnimationFrame(() => {
          openInlineTextEdit({ ...created, x: nextX, y: nextY }, true);
        });
        return;
      }

      // 3. Shape drag-draw tool
      if (effectiveTool === 'shape') {
        safeSetPointerCapture(e.currentTarget, e.pointerId);
        dragRef.current = {
          mode: 'draw-shape',
          startCanvas: pt,
          currentCanvas: pt,
        };
        setShapeDraftRect({ x: pt.x, y: pt.y, w: 0, h: 0 });
        setEmptyDismissed(true);
        return;
      }

      // Helper: hit-test ALL active visible VideoLayers in reverse z-order (PiP top video beats background video!)
      const findHitVideoLayer = (ignorePoint = false): VideoLayer | null => {
        const clipTime = getClipTimeSec(st);
        const hasMultipleVideos = isMultiVideoLayers(st.layers);
        const sourcesMap = getVideoSourcesMap();

        for (let i = st.layers.length - 1; i >= 0; i--) {
          const l = st.layers[i];
          if (l.type !== 'video' || !isLayerActiveAtTime(l, clipTime, hasMultipleVideos)) continue;
          if (ignorePoint) return l;

          const drawSrc =
            sourcesMap?.get(l.id) ?? (l.id === primaryVideoLayerId ? getLiveVideoSource() : null);
          const srcDims = getSourceDimensions(drawSrc);
          const asset = st.mediaBin.find((a) => a.id === l.assetId);
          const fallbackAssetDims =
            asset && asset.width > 0 && asset.height > 0
              ? { w: asset.width, h: asset.height }
              : null;
          if (hitTestVideoLayer(l, pt.x, pt.y, srcDims ?? fallbackAssetDims)) {
            return l;
          }
        }
        return null;
      };

      // 4. Video Pan / Crop tool (H or middle-click)
      if (effectiveTool === 'pan') {
        const vidLayer =
          (st.selectedLayerId
            ? st.layers.find(
                (l): l is VideoLayer =>
                  l.id === st.selectedLayerId && l.type === 'video' && l.visible,
              )
            : null) ??
          findHitVideoLayer(false) ??
          findHitVideoLayer(true);
        if (vidLayer) {
          selectLayer(vidLayer.id);
          if (!vidLayer.locked) {
            safeSetPointerCapture(e.currentTarget, e.pointerId);
            dragRef.current = {
              mode: 'pan-video',
              layerId: vidLayer.id,
              startCanvas: pt,
              origPanX: vidLayer.panX,
              origPanY: vidLayer.panY,
              snapshot: beginSnapshot(),
              moved: false,
            };
          }
        }
        return;
      }

      // 5. Select tool (V)
      const ctx = canvasRef.current?.getContext('2d');
      const clipTime = getClipTimeSec(st);
      const hit = ctx
        ? hitTestOverlayLayers(
            ctx,
            st.layers,
            pt.x,
            pt.y,
            clipTime,
            st.selectedLayerId,
            st.selectedLayerId,
            st.previewFontFamily,
          )
        : null;

      if (hit && hit.type !== 'video') {
        // Premiere Alt + Drag duplicate on canvas: clone layer & immediately drag the new copy!
        let dragLayer: Layer = hit;
        let snapshotForDrag: EditorSnapshot | null = beginSnapshot();
        if (e.altKey) {
          const cloned = duplicateLayerAt(hit.id, {});
          if (cloned && cloned.type !== 'video') {
            dragLayer = cloned;
            // duplicateLayerAt already recorded the pre-duplicate undo snapshot -> 1 clean undo step!
            snapshotForDrag = null;
          }
        } else {
          selectLayer(hit.id);
        }
        safeSetPointerCapture(e.currentTarget, e.pointerId);
        const origBounds = ctx
          ? getLayerBounds(ctx, dragLayer)
          : { cx: 256, cy: 256, width: 100, height: 100, rotationDeg: 0 };
        dragRef.current = {
          mode: 'move',
          layerId: dragLayer.id,
          startCanvas: pt,
          origX: dragLayer.x,
          origY: dragLayer.y,
          origBounds,
          snapshot: snapshotForDrag,
          moved: false,
        };
        return;
      }

      // Clicking any active visible VideoLayer (in reverse z-order: PiP over background!) selects & pans it
      const hitVideo = findHitVideoLayer(false);
      if (hitVideo) {
        selectLayer(hitVideo.id);
        if (!hitVideo.locked) {
          safeSetPointerCapture(e.currentTarget, e.pointerId);
          dragRef.current = {
            mode: 'pan-video',
            layerId: hitVideo.id,
            startCanvas: pt,
            origPanX: hitVideo.panX,
            origPanY: hitVideo.panY,
            snapshot: beginSnapshot(),
            moved: false,
          };
        }
        return;
      }

      // Clicked transparent empty canvas outside video -> show Canvas Background properties
      selectLayer(null);
    },
    [
      addTextLayer,
      beginSnapshot,
      clientToCanvas,
      commitInlineTextEdit,
      duplicateLayerAt,
      getLiveVideoSource,
      getVideoSourcesMap,
      openInlineTextEdit,
      primaryVideoLayerId,
      selectLayer,
      updateLayer,
    ],
  );

  const handleResizeHandleDown = useCallback(
    (e: ReactPointerEvent<SVGRectElement>, handle: ResizeHandleId) => {
      e.stopPropagation();
      if (e.button !== 0 || !selectedLayer || selectedLayer.type === 'video' || selectedLayer.locked || !selectedBounds) {
        return;
      }
      safeSetPointerCapture(frameRef.current, e.pointerId);
      const pt = clientToCanvas(e.clientX, e.clientY);
      dragRef.current = {
        mode: 'resize',
        layerId: selectedLayer.id,
        handle,
        startCanvas: pt,
        origLayer: structuredClone(selectedLayer),
        origBounds: { ...selectedBounds },
        snapshot: beginSnapshot(),
        moved: false,
      };
    },
    [beginSnapshot, clientToCanvas, selectedBounds, selectedLayer],
  );

  const handleRotateHandleDown = useCallback(
    (e: ReactPointerEvent<SVGCircleElement>) => {
      e.stopPropagation();
      if (e.button !== 0 || !selectedLayer || selectedLayer.type === 'video' || selectedLayer.locked || !selectedBounds) {
        return;
      }
      safeSetPointerCapture(frameRef.current, e.pointerId);
      const pt = clientToCanvas(e.clientX, e.clientY);
      const startAngleDeg = (Math.atan2(pt.y - selectedBounds.cy, pt.x - selectedBounds.cx) * 180) / Math.PI;
      dragRef.current = {
        mode: 'rotate',
        layerId: selectedLayer.id,
        center: { x: selectedBounds.cx, y: selectedBounds.cy },
        startAngleDeg,
        origRotationDeg: selectedLayer.rotationDeg,
        snapshot: beginSnapshot(),
        moved: false,
      };
      setRotateBadgeDeg(Math.round(selectedLayer.rotationDeg));
    },
    [beginSnapshot, clientToCanvas, selectedBounds, selectedLayer],
  );

  const handleStagePointerMove = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      const drag = dragRef.current;
      if (!drag) return;
      const pt = clientToCanvas(e.clientX, e.clientY);

      if (drag.mode === 'draw-pen') {
        const last = drag.points[drag.points.length - 1];
        const dx = pt.x - last.x;
        const dy = pt.y - last.y;
        if (dx * dx + dy * dy >= 4) {
          const nextPt = { x: Number(pt.x.toFixed(1)), y: Number(pt.y.toFixed(1)) };
          drag.points.push(nextPt);
          setLiveStroke({
            points: [...drag.points],
            color: stateRef.current.brushColor,
            width: stateRef.current.brushWidth,
          });
        }
        return;
      }

      if (drag.mode === 'draw-shape') {
        drag.currentCanvas = pt;
        const x = Math.min(drag.startCanvas.x, pt.x);
        const y = Math.min(drag.startCanvas.y, pt.y);
        const w = Math.abs(pt.x - drag.startCanvas.x);
        const h = Math.abs(pt.y - drag.startCanvas.y);
        setShapeDraftRect({ x, y, w, h });
        return;
      }

      if (drag.mode === 'pan-video') {
        const dx = pt.x - drag.startCanvas.x;
        const dy = pt.y - drag.startCanvas.y;
        // 2.5px deadzone so a clean click selects VideoLayer without nudging panX/panY
        if (!drag.moved && dx * dx + dy * dy < 6.25) return;
        drag.moved = true;
        let nextPanX = drag.origPanX + dx;
        let nextPanY = drag.origPanY + dy;
        const guides: SnapGuide[] = [];
        if (stateRef.current.snapEnabled && !e.altKey) {
          if (Math.abs(nextPanX) <= SNAP_THRESHOLD) {
            nextPanX = 0;
            guides.push({ axis: 'x', pos: CANVAS_SIZE / 2, kind: 'center' });
          }
          if (Math.abs(nextPanY) <= SNAP_THRESHOLD) {
            nextPanY = 0;
            guides.push({ axis: 'y', pos: CANVAS_SIZE / 2, kind: 'center' });
          }
        }
        setSnapGuides(guides);
        updateLayer(
          drag.layerId,
          { panX: Math.round(nextPanX), panY: Math.round(nextPanY) } as Partial<VideoLayer>,
          false,
        );
        return;
      }

      if (drag.mode === 'move') {
        const dx = pt.x - drag.startCanvas.x;
        const dy = pt.y - drag.startCanvas.y;
        if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) drag.moved = true;

        const targetCx = drag.origBounds.cx + dx;
        const targetCy = drag.origBounds.cy + dy;
        let snappedCx = targetCx;
        let snappedCy = targetCy;

        if (stateRef.current.snapEnabled && !e.altKey) {
          const { xTargets, yTargets } = collectSnapTargets(drag.layerId);
          const snapped = computeSnap(
            targetCx,
            targetCy,
            drag.origBounds.width,
            drag.origBounds.height,
            xTargets,
            yTargets,
          );
          snappedCx = snapped.cx;
          snappedCy = snapped.cy;
          setSnapGuides(snapped.guides);
        } else {
          setSnapGuides([]);
        }

        const shiftX = snappedCx - drag.origBounds.cx;
        const shiftY = snappedCy - drag.origBounds.cy;
        updateLayer(
          drag.layerId,
          {
            x: Math.round(drag.origX + shiftX),
            y: Math.round(drag.origY + shiftY),
          } as Partial<Layer>,
          false,
        );
        return;
      }

      if (drag.mode === 'rotate') {
        const curAngle = (Math.atan2(pt.y - drag.center.y, pt.x - drag.center.x) * 180) / Math.PI;
        let nextDeg = drag.origRotationDeg + (curAngle - drag.startAngleDeg);
        // Normalize to [-180, 180]
        nextDeg = ((nextDeg + 180) % 360 + 360) % 360 - 180;
        if (e.shiftKey) {
          nextDeg = Math.round(nextDeg / 15) * 15;
        } else if (stateRef.current.snapEnabled && !e.altKey) {
          for (const cardinal of [-180, -90, 0, 90, 180]) {
            if (Math.abs(nextDeg - cardinal) <= 3.5) {
              nextDeg = cardinal === -180 ? 180 : cardinal;
              break;
            }
          }
        }
        drag.moved = true;
        const rounded = Math.round(nextDeg);
        setRotateBadgeDeg(rounded);
        updateLayer(drag.layerId, { rotationDeg: rounded } as Partial<Layer>, false);
        return;
      }

      if (drag.mode === 'resize') {
        drag.moved = true;
        const orig = drag.origLayer;
        const b = drag.origBounds;
        const radInv = (-b.rotationDeg * Math.PI) / 180;
        const cosInv = Math.cos(radInv);
        const sinInv = Math.sin(radInv);
        const cosFwd = cosInv;
        const sinFwd = -sinInv;

        const rawDx = pt.x - drag.startCanvas.x;
        const rawDy = pt.y - drag.startCanvas.y;
        // Project pointer delta into layer's local unrotated axes
        const ldx = rawDx * cosInv - rawDy * sinInv;
        const ldy = rawDx * sinInv + rawDy * cosInv;

        const hasE = drag.handle.includes('e');
        const hasW = drag.handle.includes('w');
        const hasS = drag.handle.includes('s');
        const hasN = drag.handle.includes('n');
        const isCorner = (hasE || hasW) && (hasN || hasS);

        const signX = hasE ? 1 : hasW ? -1 : 0;
        const signY = hasS ? 1 : hasN ? -1 : 0;
        // M10: Anchor opposite edge/corner by default; hold Alt for center-symmetric scaling
        const symmetric = e.altKey;
        const scaleMult = symmetric ? 2 : 1;

        const shiftCenter = (deltaW: number, deltaH: number) => {
          if (symmetric) return { dx: 0, dy: 0 };
          const localShiftX = (signX * deltaW) / 2;
          const localShiftY = (signY * deltaH) / 2;
          return {
            dx: localShiftX * cosFwd - localShiftY * sinFwd,
            dy: localShiftX * sinFwd + localShiftY * cosFwd,
          };
        };

        if (orig.type === 'shape' || orig.type === 'image') {
          let nextW = clamp(orig.width + signX * ldx * scaleMult, 18, CANVAS_SIZE * 2);
          let nextH = clamp(orig.height + signY * ldy * scaleMult, 18, CANVAS_SIZE * 2);

          // Image corners preserve aspect ratio by default (Shift frees it); Shape corners lock aspect when Shift held
          const lockAspect =
            isCorner && (orig.type === 'image' ? !e.shiftKey : e.shiftKey) && orig.height > 0;
          if (lockAspect) {
            const aspect = orig.width / orig.height;
            const scaleW = nextW / orig.width;
            const scaleH = nextH / orig.height;
            const unified = Math.abs(scaleW - 1) >= Math.abs(scaleH - 1) ? scaleW : scaleH;
            nextW = clamp(orig.width * unified, 18, CANVAS_SIZE * 2);
            nextH = clamp(nextW / aspect, 18, CANVAS_SIZE * 2);
          }

          const shift = shiftCenter(nextW - orig.width, nextH - orig.height);
          updateLayer(
            orig.id,
            {
              x: Math.round(orig.x + shift.dx),
              y: Math.round(orig.y + shift.dy),
              width: Math.round(nextW),
              height: Math.round(nextH),
            } as Partial<ShapeLayer | ImageLayer>,
            false,
          );
          return;
        }

        if (orig.type === 'text') {
          if (isCorner) {
            const scaleX = Math.max(0.25, (b.width + signX * ldx * scaleMult) / Math.max(24, b.width));
            const scaleY = Math.max(0.25, (b.height + signY * ldy * scaleMult) / Math.max(24, b.height));
            const factor = (scaleX + scaleY) / 2;
            const nextFontSize = clamp(orig.fontSize * factor, 12, 220);
            const actualFactor = nextFontSize / Math.max(1, orig.fontSize);
            const nextWidth = clamp(orig.width * actualFactor, 80, CANVAS_SIZE * 1.6);
            const shift = shiftCenter(b.width * (actualFactor - 1), b.height * (actualFactor - 1));
            updateLayer(
              orig.id,
              {
                x: Math.round(orig.x + shift.dx),
                y: Math.round(orig.y + shift.dy),
                fontSize: Math.round(nextFontSize),
                width: Math.round(nextWidth),
              } as Partial<TextLayer>,
              false,
            );
          } else if (hasE || hasW) {
            // #17: Seed wrap width from rendered width so narrowing short unwrapped text never slides sideways
            const effectiveStartW = Math.min(orig.width, b.width);
            const nextWidth = Math.round(
              clamp(effectiveStartW + signX * ldx * scaleMult, 72, CANVAS_SIZE * 1.6),
            );
            const ctx = canvasRef.current?.getContext('2d');
            const nextMeasuredW = ctx
              ? measureTextLayout(ctx, { ...orig, width: nextWidth }).boxWidth
              : b.width;
            const actualDeltaW = nextMeasuredW - b.width;
            const shift = shiftCenter(actualDeltaW, 0);
            updateLayer(
              orig.id,
              {
                x: Math.round(orig.x + shift.dx),
                y: Math.round(orig.y + shift.dy),
                width: nextWidth,
              } as Partial<TextLayer>,
              false,
            );
          } else if (hasN || hasS) {
            const scaleY = Math.max(0.3, (b.height + signY * ldy * scaleMult) / Math.max(24, b.height));
            const nextFontSize = clamp(orig.fontSize * scaleY, 12, 220);
            const actualFactor = nextFontSize / Math.max(1, orig.fontSize);
            const shift = shiftCenter(0, b.height * (actualFactor - 1));
            updateLayer(
              orig.id,
              {
                x: Math.round(orig.x + shift.dx),
                y: Math.round(orig.y + shift.dy),
                fontSize: Math.round(nextFontSize),
              } as Partial<TextLayer>,
              false,
            );
          }
          return;
        }

        if (orig.type === 'freehand') {
          const fb = getFreehandLocalBounds(orig);
          const origSX = Math.abs(orig.scaleX || 1);
          const origSY = Math.abs(orig.scaleY || 1);
          const sxSign = orig.scaleX < 0 ? -1 : 1;
          const sySign = orig.scaleY < 0 ? -1 : 1;
          let nextSX = origSX;
          let nextSY = origSY;

          if (isCorner && !e.shiftKey) {
            // L7.6: Preserve existing FreehandLayer aspect ratio instead of snapping to 1:1
            const ratioX = (b.width + signX * ldx * scaleMult) / Math.max(16, b.width);
            const ratioY = (b.height + signY * ldy * scaleMult) / Math.max(16, b.height);
            const factor = Math.abs(ratioX - 1) >= Math.abs(ratioY - 1) ? ratioX : ratioY;
            const clampedFactor = clamp(factor, 0.15 / Math.min(origSX, origSY), 6 / Math.max(origSX, origSY));
            nextSX = clamp(origSX * clampedFactor, 0.15, 6);
            nextSY = clamp(origSY * clampedFactor, 0.15, 6);
          } else {
            if (signX !== 0) {
              const nextW = Math.max(18, b.width + signX * ldx * scaleMult);
              nextSX = clamp(nextW / Math.max(16, fb.localWidth), 0.15, 6);
            }
            if (signY !== 0) {
              const nextH = Math.max(18, b.height + signY * ldy * scaleMult);
              nextSY = clamp(nextH / Math.max(16, fb.localHeight), 0.15, 6);
            }
          }

          const newW = fb.localWidth * nextSX;
          const newH = fb.localHeight * nextSY;
          const shift = shiftCenter(newW - b.width, newH - b.height);
          updateLayer(
            orig.id,
            {
              x: Math.round(orig.x + shift.dx),
              y: Math.round(orig.y + shift.dy),
              scaleX: Number((sxSign * nextSX).toFixed(3)),
              scaleY: Number((sySign * nextSY).toFixed(3)),
            } as Partial<FreehandLayer>,
            false,
          );
        }
      }
    },
    [clientToCanvas, collectSnapTargets, updateLayer],
  );

  const handleStagePointerUp = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      const drag = dragRef.current;
      if (!drag) return;
      dragRef.current = null;
      safeReleasePointerCapture(e.currentTarget, e.pointerId);

      setSnapGuides([]);
      setRotateBadgeDeg(null);

      if (drag.mode === 'draw-pen') {
        setLiveStroke(null);
        if (drag.points.length > 0) {
          addFreehandLayer(drag.points);
        }
        return;
      }

      if (drag.mode === 'draw-shape') {
        setShapeDraftRect(null);
        const dx = Math.abs(drag.currentCanvas.x - drag.startCanvas.x);
        const dy = Math.abs(drag.currentCanvas.y - drag.startCanvas.y);
        if (dx < 10 && dy < 10) {
          addShapeLayer(
            stateRef.current.activeShapeKind,
            Math.round(drag.startCanvas.x),
            Math.round(drag.startCanvas.y),
          );
        } else {
          const cx = Math.round((drag.startCanvas.x + drag.currentCanvas.x) / 2);
          const cy = Math.round((drag.startCanvas.y + drag.currentCanvas.y) / 2);
          const created = addShapeLayer(stateRef.current.activeShapeKind, cx, cy);
          updateLayer(
            created.id,
            {
              width: Math.round(clamp(dx, 24, CANVAS_SIZE)),
              height: Math.round(clamp(dy, 20, CANVAS_SIZE)),
            } as Partial<ShapeLayer>,
            false,
          );
        }
        return;
      }

      if (drag.moved && drag.snapshot) {
        commitSnapshot(drag.snapshot);
      }
    },
    [addFreehandLayer, addShapeLayer, commitSnapshot, updateLayer],
  );

  const handleStageDoubleClick = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      const pt = clientToCanvas(e.clientX, e.clientY);
      const st = stateRef.current;
      const ctx = canvasRef.current?.getContext('2d');
      if (!ctx) return;

      const hit = hitTestOverlayLayers(
        ctx,
        st.layers,
        pt.x,
        pt.y,
        getClipTimeSec(st),
        st.selectedLayerId,
        st.selectedLayerId,
        st.previewFontFamily,
      );

      if (hit && hit.type === 'text' && !hit.locked) {
        openInlineTextEdit(hit);
      }
    },
    [clientToCanvas, openInlineTextEdit],
  );

  // Mouse wheel: Ctrl+Wheel zooms viewport; plain Wheel zooms active video (legacy CropCanvas feel!)
  const handleStageWheel = useCallback(
    (e: ReactWheelEvent<HTMLDivElement>) => {
      const delta = e.deltaY < 0 ? 1 : -1;

      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        const nextCanvasZoom = clamp(
          Number((stateRef.current.canvasZoom + delta * 0.15).toFixed(2)),
          0.5,
          2.5,
        );
        setStageView({ canvasZoom: nextCanvasZoom });
        return;
      }

      const selectedVid = stateRef.current.layers.find(
        (l): l is VideoLayer =>
          l.id === stateRef.current.selectedLayerId && l.type === 'video' && l.visible && !l.locked,
      );
      const vidLayer =
        selectedVid ??
        stateRef.current.layers.find(
          (l): l is VideoLayer => l.type === 'video' && l.visible && !l.locked,
        );
      if (
        vidLayer &&
        (stateRef.current.tool === 'pan' ||
          stateRef.current.selectedLayerId === vidLayer.id ||
          !stateRef.current.selectedLayerId)
      ) {
        e.preventDefault();
        // #18.2: Coalesce wheel-zoom undo snapshots with a 300ms idle debounce so wheel notches never flood undo history
        if (!wheelSnapRef.current) {
          wheelSnapRef.current = beginSnapshot();
        }
        if (wheelSnapTimerRef.current !== null) {
          window.clearTimeout(wheelSnapTimerRef.current);
        }
        const factor = delta > 0 ? 1.08 : 1 / 1.08;
        const nextZoom = clamp(Number((vidLayer.zoom * factor).toFixed(3)), 0.25, 6.0);
        updateLayer(vidLayer.id, { zoom: nextZoom } as Partial<VideoLayer>, false);
        wheelSnapTimerRef.current = window.setTimeout(() => {
          wheelSnapTimerRef.current = null;
          const snap = wheelSnapRef.current;
          wheelSnapRef.current = null;
          if (snap) commitSnapshot(snap);
        }, 300);
      }
    },
    [beginSnapshot, commitSnapshot, setStageView, updateLayer],
  );

  const handleRailAddText = useCallback(() => {
    const created = addTextLayer('New Text');
    setEmptyDismissed(true);
    window.requestAnimationFrame(() => {
      openInlineTextEdit(created, true);
    });
  }, [addTextLayer, openInlineTextEdit]);

  // H15: Use pickAndImportMedia('image') return value directly (handles already-imported images & multi-select)
  const handleRailAddImage = useCallback(async () => {
    const imported = await pickAndImportMedia('image');
    if (imported.length > 0) {
      for (const asset of imported) {
        if (asset.kind === 'image') {
          addImageLayerFromAsset(asset);
        }
      }
      setEmptyDismissed(true);
    }
  }, [addImageLayerFromAsset, pickAndImportMedia]);

  const handleResetVideoCrop = useCallback(() => {
    if (!activeVideoLayer) return;
    updateLayer(
      activeVideoLayer.id,
      { panX: 0, panY: 0, zoom: 1, rotationDeg: 0, flipH: false, flipV: false } as Partial<VideoLayer>,
      true,
    );
  }, [activeVideoLayer, updateLayer]);

  const backdropClass =
    state.canvasBg.previewBackdrop === 'tg-light'
      ? 'tg-light-bg'
      : state.canvasBg.previewBackdrop === 'tg-dark'
        ? 'tg-dark-bg'
        : 'checker-bg';

  const stageCursor = useMemo(() => {
    if (state.tool === 'pan') return 'grab';
    if (state.tool === 'pen' || state.tool === 'shape') return 'crosshair';
    if (state.tool === 'text') return 'text';
    return 'default';
  }, [state.tool]);

  const showEmptyPrompt =
    !activeVideoAsset &&
    state.layers.length === 0 &&
    state.canvasBg.mode === 'transparent' &&
    !emptyDismissed;

  const ActiveShapeIcon =
    SHAPE_ITEMS.find((s) => s.kind === state.activeShapeKind)?.icon ?? Shapes;

  // Screen-constant SVG stroke/handle sizes inside 512x512 viewBox
  const invScale = 1 / Math.max(0.35, canvasToDisplayScale);
  const handleHalf = 4.5 * invScale;
  const gizmoStroke = 1.5 * invScale;
  const rotStemLen = 24 * invScale;
  const rotHandleR = 5.5 * invScale;

  // Inline RTL-aware Text Editor box placement
  const inlineEditorStyle = useMemo<CSSProperties | null>(() => {
    if (!editingTextLayer) return null;
    const scaledWidth = clamp(editingTextLayer.width * canvasToDisplayScale + 24, 140, displaySize - 16);
    const scaledFontSize = clamp(editingTextLayer.fontSize * canvasToDisplayScale, 11, 140);
    return {
      position: 'absolute',
      left: `${(editingTextLayer.x / CANVAS_SIZE) * 100}%`,
      top: `${(editingTextLayer.y / CANVAS_SIZE) * 100}%`,
      width: `${scaledWidth}px`,
      minHeight: `${Math.max(40, scaledFontSize * 1.55)}px`,
      maxHeight: `${displaySize - 16}px`,
      transform: `translate(-50%, -50%) rotate(${editingTextLayer.rotationDeg}deg)`,
      fontFamily: `"${editingTextLayer.fontFamily}", "Segoe UI", Tahoma, sans-serif`,
      fontSize: `${scaledFontSize}px`,
      fontWeight: editingTextLayer.fontWeight,
      fontStyle: editingTextLayer.italic ? 'italic' : 'normal',
      lineHeight: editingTextLayer.lineHeight || 1.2,
      textAlign: editingTextLayer.align,
      whiteSpace: 'pre-wrap',
      wordBreak: 'break-word',
      color: '#1A1A1A',
      background: 'rgba(255, 255, 255, 0.95)',
      border: '2px solid var(--selection)',
      borderRadius: '6px',
      padding: '5px 9px',
      outline: 'none',
      resize: 'none',
      overflowY: 'auto',
      zIndex: 25,
      boxShadow: '0 6px 20px rgba(0, 0, 0, 0.24)',
    };
  }, [canvasToDisplayScale, displaySize, editingTextLayer]);

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        flex: 1,
        minWidth: 0,
        minHeight: 0,
        background: 'var(--bg-paper)',
        overflow: 'hidden',
      }}
    >
      {/* =====================================================================
          Compact 34px Stage Header (fits cleanly down to 1080x700 min window)
          ===================================================================== */}
      <div
        style={{
          height: 34,
          flexShrink: 0,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 6,
          padding: '0 7px',
          background: 'var(--bg-panel)',
          borderBottom: '1px solid var(--border-hair)',
          overflow: 'hidden',
        }}
      >
        {/* Left: Active Clip / Proxy Status */}
        <div className="row" style={{ minWidth: 0, flex: '1 1 auto', overflow: 'hidden', gap: 5 }}>
          {activeVideoAsset ? (
            activeVideoAsset.proxyStatus === 'building' ? (
              <span
                className="badge accent"
                style={{ fontSize: 9.5, padding: '1px 5px', flexShrink: 0 }}
                title="Building fast scrub proxy in background"
              >
                <Loader2 size={10} style={{ animation: 'spin 1s linear infinite' }} />
                Proxy {Math.round(activeVideoAsset.proxyProgressPct)}%
              </span>
            ) : (
              <span
                className="badge"
                style={{
                  fontSize: 9.5,
                  padding: '1px 5px',
                  maxWidth: 150,
                  minWidth: 0,
                  overflow: 'hidden',
                }}
                title={`${activeVideoAsset.fileName} (${activeVideoAsset.width}×${activeVideoAsset.height})`}
              >
                <Film size={10} style={{ flexShrink: 0 }} />
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {activeVideoAsset.fileName}
                </span>
              </span>
            )
          ) : (
            <span
              className="badge"
              style={{ fontSize: 9.5, padding: '1px 5px', flexShrink: 0 }}
              title={
                state.canvasBg.mode === 'transparent'
                  ? '512×512 Transparent Sticker Canvas'
                  : '512×512 Solid Background Canvas'
              }
            >
              <Sparkles size={10} style={{ flexShrink: 0 }} />
              <span>512×512 {state.canvasBg.mode === 'transparent' ? 'Alpha' : 'Solid'}</span>
            </span>
          )}

          {/* Contextual Video Pan Reset */}
          {state.tool === 'pan' && activeVideoLayer && (
            <button
              type="button"
              className="btn btn-soft btn-xs"
              style={{ padding: '0 5px', fontSize: 10, flexShrink: 0 }}
              onMouseDown={(e) => e.preventDefault()}
              onClick={handleResetVideoCrop}
              title="Reset video pan, zoom, and rotation"
            >
              <RotateCcw size={10} />
              Reset
            </button>
          )}
        </div>

        {/* Right: Backdrop Switcher, Safe Zone, Snap Guides, Zoom */}
        <div className="row" style={{ flexShrink: 0, gap: 4 }}>
          <div className="segmented" role="group" aria-label="Canvas preview backdrop">
            {(
              [
                ['checker', 'Checker', 'Checkerboard transparency preview'],
                ['tg-light', 'Light', 'Telegram Light chat backdrop'],
                ['tg-dark', 'Dark', 'Telegram Dark chat backdrop'],
              ] as Array<[BackdropMode, string, string]>
            ).map(([mode, label, tip]) => (
              <button
                key={mode}
                type="button"
                title={tip}
                className={`seg-btn${state.canvasBg.previewBackdrop === mode ? ' active' : ''}`}
                style={{ padding: '1px 6px', fontSize: 10 }}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => setBackdrop(mode)}
              >
                {label}
              </button>
            ))}
          </div>

          <button
            type="button"
            className={`btn btn-soft btn-xs${state.showSafeZone ? ' active' : ''}`}
            style={{ padding: '0 5px', fontSize: 10, gap: 3 }}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setStageView({ showSafeZone: !state.showSafeZone })}
            title="Toggle Telegram 10% Safe Zone guide"
          >
            <Frame size={11} />
            Safe
          </button>

          <button
            type="button"
            className={`btn btn-soft btn-xs${state.snapEnabled ? ' active' : ''}`}
            style={{ padding: '0 5px', fontSize: 10, gap: 3 }}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setStageView({ snapEnabled: !state.snapEnabled })}
            title="Toggle magnetic snap guides (hold Alt while dragging to bypass)"
          >
            <Magnet size={11} />
            Snap
          </button>

          <div
            className="row"
            style={{
              gap: 1,
              paddingLeft: 4,
              borderLeft: '1px solid var(--border-hair)',
              flexShrink: 0,
            }}
          >
            <button
              type="button"
              className="btn btn-ghost btn-icon-xs"
              style={{ width: 20, height: 22 }}
              title="Zoom out stage (Ctrl + Wheel)"
              aria-label="Zoom out stage"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() =>
                setStageView({ canvasZoom: clamp(Number((state.canvasZoom - 0.15).toFixed(2)), 0.5, 2.5) })
              }
            >
              <Minus size={10} />
            </button>
            <button
              type="button"
              className="btn btn-soft btn-xs mono"
              title="Reset stage zoom to 100%"
              style={{ minWidth: 38, padding: '0 4px', fontSize: 10, justifyContent: 'center' }}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => setStageView({ canvasZoom: 1 })}
            >
              {Math.round(state.canvasZoom * 100)}%
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-icon-xs"
              style={{ width: 20, height: 22 }}
              title="Zoom in stage (Ctrl + Wheel)"
              aria-label="Zoom in stage"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() =>
                setStageView({ canvasZoom: clamp(Number((state.canvasZoom + 0.15).toFixed(2)), 0.5, 2.5) })
              }
            >
              <Plus size={10} />
            </button>
          </div>
        </div>
      </div>

      {/* =====================================================================
          Main Stage Body: Left 46px Tool Rail + Centered 512x512 Canvas
          ===================================================================== */}
      <div style={{ display: 'flex', flex: 1, minWidth: 0, minHeight: 0, overflow: 'hidden' }}>
        {/* Left Vertical 46px Tactile Tool Rail */}
        <aside
          aria-label="Canvas tools"
          style={{
            width: 46,
            flexShrink: 0,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: 6,
            padding: '10px 5px',
            background: 'var(--bg-panel-deep)',
            borderRight: '1px solid var(--border-hair)',
          }}
        >
          <ToolRailButton
            icon={<MousePointer2 size={16} />}
            shortcut="V"
            title="Select & Transform (V)"
            active={state.tool === 'select'}
            onClick={() => setTool('select')}
          />

          <ToolRailButton
            icon={<Hand size={16} />}
            shortcut="H"
            title="Video Pan & Crop (H · or Middle-drag · Wheel zooms video)"
            active={state.tool === 'pan'}
            onClick={() => setTool('pan')}
          />

          <div style={{ width: 26, height: 1, background: 'var(--border-hair)', margin: '2px 0' }} />

          <ToolRailButton
            icon={<Type size={16} />}
            shortcut="T"
            title="Add Text Layer (T)"
            active={state.tool === 'text'}
            onClick={handleRailAddText}
          />

          {/* Shapes Popover Trigger */}
          <button
            ref={shapePopover.triggerRef}
            id={shapePopover.triggerId}
            type="button"
            popoverTarget={shapePopover.popoverId}
            onMouseDown={(e) => e.preventDefault()}
            style={{
              ...shapePopover.triggerStyle,
              position: 'relative',
              width: 34,
              height: 34,
              borderRadius: 'var(--r-sm)',
              border:
                state.tool === 'shape' || shapePopover.open
                  ? '2px solid var(--border-ink)'
                  : '1.5px solid var(--border-hair)',
              background:
                state.tool === 'shape' || shapePopover.open
                  ? 'var(--ink)'
                  : 'var(--bg-surface-warm)',
              color:
                state.tool === 'shape' || shapePopover.open ? '#FFFFFF' : 'var(--ink)',
              boxShadow:
                state.tool === 'shape' || shapePopover.open
                  ? 'var(--shadow-btn)'
                  : 'none',
              display: 'grid',
              placeItems: 'center',
              cursor: 'pointer',
              padding: 0,
              transition: 'background-color 110ms ease, border-color 110ms ease',
            }}
            title="Shapes (U)"
          >
            <ActiveShapeIcon size={16} />
            <span
              style={{
                position: 'absolute',
                right: 2,
                bottom: 1,
                fontSize: 8,
                fontWeight: 800,
                fontFamily: 'var(--font-mono)',
                opacity: 0.72,
                lineHeight: 1,
              }}
            >
              U
            </span>
          </button>

          {/* Native popover="auto" Shapes Flyout */}
          <div
            ref={shapePopover.popoverRef}
            id={shapePopover.popoverId}
            popover="auto"
            className={`pop-panel ${shapePopover.alignClass}`}
            style={{ ...shapePopover.popoverStyle, minWidth: 184, padding: 6 }}
          >
            <div
              style={{
                fontSize: 10,
                fontWeight: 900,
                letterSpacing: '0.07em',
                textTransform: 'uppercase',
                color: 'var(--ink-muted)',
                padding: '2px 6px 6px',
                borderBottom: '1px solid var(--border-soft)',
                marginBottom: 4,
              }}
            >
              Insert Shape
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
              {SHAPE_ITEMS.map((item) => {
                const Icon = item.icon;
                const isSelected = state.activeShapeKind === item.kind;
                return (
                  <button
                    key={item.kind}
                    type="button"
                    className={`btn btn-ghost btn-sm${isSelected ? ' active' : ''}`}
                    style={{ justifyContent: 'flex-start', width: '100%' }}
                    onClick={() => {
                      setShapeKind(item.kind);
                      addShapeLayer(item.kind);
                      setEmptyDismissed(true);
                      shapePopover.close();
                    }}
                  >
                    <Icon size={14} />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </div>
            <div
              style={{
                marginTop: 6,
                paddingTop: 6,
                borderTop: '1px solid var(--border-soft)',
              }}
            >
              <button
                type="button"
                className="btn btn-soft btn-xs"
                style={{ width: '100%' }}
                onClick={() => {
                  setTool('shape');
                  shapePopover.close();
                }}
              >
                Drag-Draw Mode (U)
              </button>
            </div>
          </div>

          <ToolRailButton
            icon={<PenTool size={16} />}
            shortcut="P"
            title="Freehand Brush Pen (P)"
            active={state.tool === 'pen'}
            onClick={() => {
              setTool('pen');
              setEmptyDismissed(true);
            }}
          />

          <ToolRailButton
            icon={<ImagePlus size={16} />}
            shortcut="I"
            title="Add Image / Sticker Overlay (I)"
            active={false}
            onClick={handleRailAddImage}
          />
        </aside>

        {/* Centered Responsive 512x512 Canvas Viewport */}
        <div
          ref={viewportRef}
          style={{
            flex: 1,
            minWidth: 0,
            minHeight: 0,
            overflow: 'auto',
            display: 'grid',
            placeItems: 'center',
            padding: 16,
            position: 'relative',
            background:
              'radial-gradient(circle at 1px 1px, rgba(45,45,45,0.08) 1px, transparent 0) 0 0 / 18px 18px, var(--bg-paper)',
          }}
        >
          {/* Floating Pen Brush HUD (#23: docked cleanly at bottom-center so it never covers top canvas edge at 720px) */}
          {state.tool === 'pen' && (
            <div
              className="row"
              style={{
                position: 'absolute',
                bottom: 8,
                left: '50%',
                transform: 'translateX(-50%)',
                zIndex: 20,
                gap: 6,
                padding: '4px 10px',
                borderRadius: 'var(--r-md)',
                border: '1.5px solid var(--border-ink)',
                background: 'var(--bg-surface)',
                boxShadow: 'var(--shadow-card)',
              }}
            >
              {PEN_SWATCHES.map((hex) => (
                <button
                  key={hex}
                  type="button"
                  title={`Brush ${hex}`}
                  onClick={() => setBrush(hex, undefined)}
                  style={{
                    width: 15,
                    height: 15,
                    borderRadius: '50%',
                    background: hex,
                    border:
                      state.brushColor.toLowerCase() === hex.toLowerCase()
                        ? '2px solid var(--selection)'
                        : '1.5px solid var(--border-ink)',
                    padding: 0,
                    cursor: 'pointer',
                    flexShrink: 0,
                  }}
                />
              ))}
              <input
                type="color"
                aria-label="Custom brush color"
                value={state.brushColor}
                onChange={(e) => setBrush(e.target.value, undefined)}
                style={{
                  width: 20,
                  height: 18,
                  padding: 0,
                  border: '1px solid var(--border-ink)',
                  borderRadius: 3,
                  background: 'transparent',
                  cursor: 'pointer',
                }}
              />
              <input
                type="range"
                className="studio-range"
                aria-label="Brush width"
                min={2}
                max={42}
                value={state.brushWidth}
                onChange={(e) => setBrush(undefined, Number(e.target.value))}
                style={{ width: 72 }}
              />
              <span className="mono" style={{ fontSize: 10, color: 'var(--ink-muted)', minWidth: 26 }}>
                {state.brushWidth}px
              </span>
            </div>
          )}
          {/* Synced <video> kept in active Blink compositor (not display:none!) for 60fps WebView2 decoding */}
          <video
            ref={videoRef}
            aria-hidden="true"
            crossOrigin="anonymous"
            preload="auto"
            muted
            playsInline
            style={{
              position: 'absolute',
              width: 1,
              height: 1,
              opacity: 0.001,
              pointerEvents: 'none',
              left: 0,
              top: 0,
              zIndex: -1,
            }}
          />
          {/* Host container for additional sequential / PiP <video> elements */}
          <div
            ref={secondaryVideoHostRef}
            aria-hidden="true"
            style={{
              position: 'absolute',
              width: 1,
              height: 1,
              overflow: 'hidden',
              pointerEvents: 'none',
              left: 0,
              top: 0,
              zIndex: -1,
            }}
          />

          {/* Interactive 512x512 Sticker Frame */}
          <div
            ref={frameRef}
            className={backdropClass}
            onPointerDown={handleStagePointerDown}
            onPointerMove={handleStagePointerMove}
            onPointerUp={handleStagePointerUp}
            onPointerCancel={handleStagePointerUp}
            onDoubleClick={handleStageDoubleClick}
            onWheel={handleStageWheel}
            style={{
              width: displaySize,
              height: displaySize,
              position: 'relative',
              flexShrink: 0,
              boxShadow: 'var(--shadow-canvas)',
              cursor: stageCursor,
              touchAction: 'none',
              userSelect: 'none',
            }}
          >
            {/* WYSIWYG 512x512 HTML5 Canvas */}
            <canvas
              ref={canvasRef}
              style={{
                width: '100%',
                height: '100%',
                display: 'block',
                pointerEvents: 'none',
              }}
            />

            {/* Vector Overlay: Safe Zone, Snap Guides, Shape Draft, Selection Gizmo */}
            <svg
              viewBox={`0 0 ${CANVAS_SIZE} ${CANVAS_SIZE}`}
              style={{
                position: 'absolute',
                inset: 0,
                width: '100%',
                height: '100%',
                overflow: 'visible',
                pointerEvents: 'none',
              }}
            >
              {/* Telegram 10% Safe Zone Guide */}
              {state.showSafeZone && (
                <g opacity={0.85}>
                  <rect
                    x={SAFE_MARGIN}
                    y={SAFE_MARGIN}
                    width={CANVAS_SIZE - SAFE_MARGIN * 2}
                    height={CANVAS_SIZE - SAFE_MARGIN * 2}
                    rx={12}
                    fill="none"
                    stroke="#D32F2F"
                    strokeWidth={1.25 * invScale}
                    strokeDasharray={`${6 * invScale} ${4 * invScale}`}
                  />
                  <line
                    x1={CANVAS_SIZE / 2 - 12}
                    y1={CANVAS_SIZE / 2}
                    x2={CANVAS_SIZE / 2 + 12}
                    y2={CANVAS_SIZE / 2}
                    stroke="#D32F2F"
                    strokeWidth={invScale}
                    opacity={0.55}
                  />
                  <line
                    x1={CANVAS_SIZE / 2}
                    y1={CANVAS_SIZE / 2 - 12}
                    x2={CANVAS_SIZE / 2}
                    y2={CANVAS_SIZE / 2 + 12}
                    stroke="#D32F2F"
                    strokeWidth={invScale}
                    opacity={0.55}
                  />
                </g>
              )}

              {/* Magnetic Snap Guide Lines */}
              {snapGuides.map((g, idx) => {
                const color = g.kind === 'center' ? '#D32F2F' : '#1976D2';
                const dash = g.kind === 'center' ? undefined : `${5 * invScale} ${3 * invScale}`;
                return g.axis === 'x' ? (
                  <line
                    key={`gx_${idx}`}
                    x1={g.pos}
                    y1={0}
                    x2={g.pos}
                    y2={CANVAS_SIZE}
                    stroke={color}
                    strokeWidth={1.3 * invScale}
                    strokeDasharray={dash}
                  />
                ) : (
                  <line
                    key={`gy_${idx}`}
                    x1={0}
                    y1={g.pos}
                    x2={CANVAS_SIZE}
                    y2={g.pos}
                    stroke={color}
                    strokeWidth={1.3 * invScale}
                    strokeDasharray={dash}
                  />
                );
              })}

              {/* Drag-Create Shape Rubber-Band Preview */}
              {shapeDraftRect && shapeDraftRect.w > 2 && shapeDraftRect.h > 2 && (
                <rect
                  x={shapeDraftRect.x}
                  y={shapeDraftRect.y}
                  width={shapeDraftRect.w}
                  height={shapeDraftRect.h}
                  fill="rgba(211, 47, 47, 0.10)"
                  stroke="#D32F2F"
                  strokeWidth={1.5 * invScale}
                  strokeDasharray={`${5 * invScale} ${3 * invScale}`}
                />
              )}

              {/* Selected Non-Video Layer Transform Gizmo */}
              {selectedLayer &&
                selectedLayer.type !== 'video' &&
                selectedBounds &&
                editingTextId !== selectedLayer.id && (
                  <g
                    transform={`translate(${selectedBounds.cx} ${selectedBounds.cy}) rotate(${selectedBounds.rotationDeg})`}
                  >
                    <rect
                      x={-selectedBounds.width / 2}
                      y={-selectedBounds.height / 2}
                      width={selectedBounds.width}
                      height={selectedBounds.height}
                      fill="none"
                      stroke={selectedLayer.locked ? '#C76A00' : '#1976D2'}
                      strokeWidth={gizmoStroke}
                      strokeDasharray={selectedLayer.locked ? `${5 * invScale} ${3 * invScale}` : undefined}
                    />

                    {!selectedLayer.locked && state.tool === 'select' && (
                      <>
                        {/* Top Rotation Handle */}
                        <line
                          x1={0}
                          y1={-selectedBounds.height / 2}
                          x2={0}
                          y2={-selectedBounds.height / 2 - rotStemLen}
                          stroke="#1976D2"
                          strokeWidth={gizmoStroke}
                        />
                        <circle
                          cx={0}
                          cy={-selectedBounds.height / 2 - rotStemLen}
                          r={rotHandleR}
                          fill="#FFFFFF"
                          stroke="#1976D2"
                          strokeWidth={1.8 * invScale}
                          style={{ pointerEvents: 'auto', cursor: 'grab' }}
                          onPointerDown={handleRotateHandleDown}
                        />

                        {/* 8 Corner & Edge Resize Handles */}
                        {HANDLE_OFFSETS.map((h) => (
                          <rect
                            key={h.id}
                            x={h.ux * selectedBounds.width - handleHalf}
                            y={h.uy * selectedBounds.height - handleHalf}
                            width={handleHalf * 2}
                            height={handleHalf * 2}
                            rx={1.5 * invScale}
                            fill="#FFFFFF"
                            stroke="#1976D2"
                            strokeWidth={1.6 * invScale}
                            style={{ pointerEvents: 'auto', cursor: h.cursor }}
                            onPointerDown={(ev) => handleResizeHandleDown(ev, h.id)}
                          />
                        ))}
                      </>
                    )}
                  </g>
                )}
            </svg>

            {/* Live Rotation Angle Pill */}
            {rotateBadgeDeg !== null && selectedBounds && (
              <div
                className="mono"
                style={{
                  position: 'absolute',
                  left: `${(selectedBounds.cx / CANVAS_SIZE) * 100}%`,
                  top: `${Math.max(6, ((selectedBounds.cy - selectedBounds.height / 2) / CANVAS_SIZE) * 100 - 10)}%`,
                  transform: 'translate(-50%, -100%)',
                  background: 'var(--ink)',
                  color: '#FFFFFF',
                  fontSize: 10.5,
                  fontWeight: 700,
                  padding: '2px 7px',
                  borderRadius: 'var(--r-xs)',
                  pointerEvents: 'none',
                  zIndex: 22,
                }}
              >
                {rotateBadgeDeg}°
              </div>
            )}

            {/* Inline RTL-Aware Text Editor Overlay (Double-Click Text Layer) */}
            {editingTextLayer && inlineEditorStyle && (
              <textarea
                ref={inlineTextareaRef}
                value={editingTextLayer.text}
                dir={resolveTextDirection(editingTextLayer.text, editingTextLayer.dir)}
                style={inlineEditorStyle}
                rows={Math.max(1, editingTextLayer.text.split('\n').length)}
                onPointerDown={(e) => e.stopPropagation()}
                onChange={(e) => {
                  updateLayer(editingTextLayer.id, { text: e.target.value } as Partial<TextLayer>, false);
                }}
                onBlur={commitInlineTextEdit}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.key === 'Escape' || (e.key === 'Enter' && (e.ctrlKey || e.metaKey))) {
                    e.preventDefault();
                    commitInlineTextEdit();
                  }
                }}
              />
            )}
          </div>

          {/* Empty-State Prompt (#23: mounted inside viewportRef so it never clips/overflows when canvasZoom < 1) */}
          {showEmptyPrompt && (
            <div
              style={{
                position: 'absolute',
                inset: 0,
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                padding: 20,
                textAlign: 'center',
                pointerEvents: 'none',
                zIndex: 18,
              }}
            >
              <div
                style={{
                  pointerEvents: 'auto',
                  maxWidth: 310,
                  padding: '16px 18px',
                  borderRadius: 'var(--r-lg)',
                  border: '2px solid var(--border-ink)',
                  background: 'rgba(243, 240, 232, 0.94)',
                  boxShadow: '4px 4px 0 rgba(45, 45, 45, 0.18)',
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  gap: 10,
                }}
                onPointerDown={(e) => e.stopPropagation()}
              >
                <div
                  style={{
                    fontFamily: 'var(--font-display)',
                    fontSize: 13,
                    fontWeight: 900,
                    letterSpacing: '0.07em',
                    textTransform: 'uppercase',
                    color: 'var(--ink)',
                  }}
                >
                  512×512 Sticker Canvas
                </div>
                <div style={{ fontSize: 11.5, color: 'var(--ink-muted)', lineHeight: 1.45 }}>
                  Drop any video or image here, or start crafting directly on a pure transparent
                  canvas.
                </div>

                <button
                  type="button"
                  className="btn btn-ink btn-sm"
                  style={{ width: '100%' }}
                  onClick={() => pickAndImportMedia('all')}
                >
                  <Upload size={13} />
                  Open Video / Image
                </button>

                <div
                  style={{
                    width: '100%',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    fontSize: 10,
                    fontWeight: 700,
                    color: 'var(--ink-subtle)',
                    textTransform: 'uppercase',
                    letterSpacing: '0.06em',
                  }}
                >
                  <span style={{ flex: 1, height: 1, background: 'var(--border-hair)' }} />
                  <span>or draw transparent</span>
                  <span style={{ flex: 1, height: 1, background: 'var(--border-hair)' }} />
                </div>

                <div className="row" style={{ width: '100%', gap: 6 }}>
                  <button
                    type="button"
                    className="btn btn-soft btn-xs"
                    style={{ flex: 1 }}
                    onClick={handleRailAddText}
                  >
                    <Type size={12} />
                    Text
                  </button>
                  <button
                    type="button"
                    className="btn btn-soft btn-xs"
                    style={{ flex: 1 }}
                    onClick={() => {
                      setEmptyDismissed(true);
                      addShapeLayer('star');
                    }}
                  >
                    <Shapes size={12} />
                    Shape
                  </button>
                  <button
                    type="button"
                    className="btn btn-soft btn-xs"
                    style={{ flex: 1 }}
                    onClick={() => {
                      setEmptyDismissed(true);
                      setTool('pen');
                    }}
                  >
                    <PenTool size={12} />
                    Brush
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      <style>{`@keyframes spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }`}</style>
    </div>
  );
}

interface ToolRailButtonProps {
  icon: React.ReactNode;
  shortcut: string;
  title: string;
  active: boolean;
  onClick: () => void;
}

function ToolRailButton({ icon, shortcut, title, active, onClick }: ToolRailButtonProps) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      aria-pressed={active}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
      style={{
        position: 'relative',
        width: 34,
        height: 34,
        borderRadius: 'var(--r-sm)',
        border: active ? '2px solid var(--border-ink)' : '1.5px solid var(--border-hair)',
        background: active ? 'var(--ink)' : 'var(--bg-surface-warm)',
        color: active ? '#FFFFFF' : 'var(--ink)',
        boxShadow: active ? 'var(--shadow-btn)' : 'none',
        display: 'grid',
        placeItems: 'center',
        cursor: 'pointer',
        padding: 0,
        transition: 'background-color 110ms ease, border-color 110ms ease',
      }}
    >
      {icon}
      <span
        style={{
          position: 'absolute',
          right: 2,
          bottom: 1,
          fontSize: 8,
          fontWeight: 800,
          fontFamily: 'var(--font-mono)',
          opacity: 0.72,
          lineHeight: 1,
        }}
      >
        {shortcut}
      </span>
    </button>
  );
}
