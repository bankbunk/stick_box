import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { bridge, sanitizeAppSettings } from './bridge';
import { clamp, getTimelineMaxSec, isMultiVideoLayers, sanitizeBaseName } from './format';
import {
  CANVAS_SIZE,
  DEFAULT_APP_SETTINGS,
  DEFAULT_EXPORT_CONFIG,
  DEFAULT_TEXT_STYLE_DEFAULTS,
  type AppSettings,
  type BackdropMode,
  type CacheStats,
  type CanvasBgState,
  type EditorTool,
  type ExportConfig,
  type ExportFinishedEvent,
  type ExportOverlaySpec,
  type ExportProgressEvent,
  type ExportStickerRequest,
  type ExportVideoSpec,
  type FreehandLayer,
  type FreehandPoint,
  type ImageLayer,
  type Layer,
  type LoadedProject,
  type MediaAsset,
  type MediaProxyProgressEvent,
  type ProjectAssetRef,
  type ProjectAssetSource,
  type ProjectDocument,
  type ProjectSummary,
  type SaveProjectRequest,
  type ShapeKind,
  type ShapeLayer,
  type SystemFontInfo,
  type SystemProfile,
  type TaskProgressEvent,
  type TextLayer,
  type TextStyleDefaults,
  type TimelineState,
  type UpdateInfo,
  type VideoLayer,
} from '../types';

const MAX_HISTORY = 50;

export interface ToastItem {
  id: number;
  text: string;
  kind: 'ok' | 'err' | 'info';
}

export interface CanvasCaptureHandlers {
  renderTimedOverlays: () => Promise<ExportOverlaySpec[]>;
  renderProjectPreview: () => Promise<string>;
}

export interface EditorSnapshot {
  mediaBin: MediaAsset[];
  activeVideoId: string | null;
  canvasBg: CanvasBgState;
  layers: Layer[];
  longStickerMode: boolean;
  timeline: {
    inSec: number;
    durationSec: number;
    speed: number;
  };
}

export interface EditorState {
  // Workspace data
  mediaBin: MediaAsset[];
  activeVideoId: string | null;
  canvasBg: CanvasBgState;
  layers: Layer[];
  selectedLayerId: string | null;
  copiedLayer: Layer | null;

  // Interactive tool & canvas UI state
  tool: EditorTool;
  activeShapeKind: ShapeKind;
  brushColor: string;
  brushWidth: number;
  showSafeZone: boolean;
  snapEnabled: boolean;
  canvasZoom: number; // 1 = fit, 1.5, 2, etc.
  previewFontFamily: string | null; // transient hover preview in Font Picker

  // Timeline & playback
  timeline: TimelineState;

  // Export
  exportConfig: ExportConfig;
  exportActive: boolean;
  exportJobId: string | null;
  exportProgress: ExportProgressEvent | null;
  lastExport: ExportFinishedEvent | null;

  // Saved Project tracking (always starts fresh/unnamed on launch)
  activeProjectId: string | null;
  activeProjectName: string;
  isDirty: boolean;

  // History
  past: EditorSnapshot[];
  future: EditorSnapshot[];
}

function makeUid(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

function createInitialState(): EditorState {
  return {
    mediaBin: [],
    activeVideoId: null,
    canvasBg: {
      mode: 'transparent',
      color: '#FFFFFF',
      previewBackdrop: 'checker',
    },
    layers: [],
    selectedLayerId: null,
    copiedLayer: null,
    tool: 'select',
    activeShapeKind: 'rounded-rect',
    brushColor: '#D32F2F',
    brushWidth: 8,
    showSafeZone: false,
    snapEnabled: true,
    canvasZoom: 1,
    previewFontFamily: null,
    timeline: {
      playheadSec: 0,
      seekNonce: 0,
      inSec: 0,
      durationSec: 3.0,
      speed: 1.0,
      isPlaying: false,
      shuttleRate: 1,
      zoom: 1,
      showLayerTracks: false,
    },
    exportConfig: { ...DEFAULT_EXPORT_CONFIG },
    exportActive: false,
    exportJobId: null,
    exportProgress: null,
    lastExport: null,
    activeProjectId: null,
    activeProjectName: '',
    isDirty: false,
    past: [],
    future: [],
  };
}

function takeSnapshot(state: EditorState): EditorSnapshot {
  return {
    mediaBin: state.mediaBin.map((a) => ({ ...a })),
    activeVideoId: state.activeVideoId,
    canvasBg: { ...state.canvasBg },
    layers: structuredClone(state.layers),
    longStickerMode: state.exportConfig.longStickerMode,
    timeline: {
      inSec: state.timeline.inSec,
      durationSec: state.timeline.durationSec,
      speed: state.timeline.speed,
    },
  };
}

function clampOverlayLayersToDuration(layers: Layer[], nextDur: number): Layer[] {
  return layers.map((l) => {
    if (l.type === 'video') return l;
    const nextEnd = clamp(l.endSec, 0.05, nextDur);
    const nextStart = clamp(l.startSec, 0, Math.max(0, nextEnd - 0.05));
    return { ...l, startSec: nextStart, endSec: nextEnd } as Layer;
  });
}

function stampVideoClipsForMultiVideo(layers: Layer[], timeline: TimelineState): Layer[] {
  return layers.map((l) => {
    if (l.type !== 'video') return l;
    return {
      ...l,
      sourceInSec: l.sourceInSec ?? timeline.inSec,
      speed: l.speed ?? timeline.speed,
      trackIndex: l.trackIndex ?? 0,
    };
  });
}

function normalizeSingleRemainingVideo(
  layers: Layer[],
  timeline: TimelineState,
): { layers: Layer[]; timeline: TimelineState } {
  const videoLayers = layers.filter((l): l is VideoLayer => l.type === 'video');
  if (videoLayers.length !== 1) return { layers, timeline };
  const sole = videoLayers[0];
  const nextIn = sole.sourceInSec ?? timeline.inSec;
  const nextSpeed = sole.speed ?? timeline.speed;
  const nextLayers = layers.map((l) =>
    l.id === sole.id
      ? {
          ...sole,
          startSec: 0,
          endSec: timeline.durationSec,
          trackIndex: 0,
        }
      : l,
  );
  const remappedPlayhead = clamp(
    nextIn + clamp(timeline.playheadSec, 0, timeline.durationSec) * nextSpeed,
    0,
    Math.max(nextIn + timeline.durationSec * nextSpeed, nextIn),
  );
  return {
    layers: nextLayers,
    timeline: {
      ...timeline,
      inSec: nextIn,
      speed: nextSpeed,
      playheadSec: remappedPlayhead,
    },
  };
}

function pushHistory(state: EditorState, record = true): Pick<EditorState, 'past' | 'future' | 'isDirty'> {
  if (!record) {
    return { past: state.past, future: state.future, isDirty: true };
  }
  const nextPast = [...state.past.slice(-(MAX_HISTORY - 1)), takeSnapshot(state)];
  return { past: nextPast, future: [], isDirty: true };
}

function createVideoLayer(
  asset: MediaAsset,
  durationSec: number,
  overrides: Partial<VideoLayer> = {},
): VideoLayer {
  return {
    id: makeUid('vid'),
    type: 'video',
    name: asset.fileName.replace(/\.[^.]+$/, ''),
    assetId: asset.id,
    visible: true,
    locked: false,
    opacity: 1,
    startSec: 0,
    endSec: durationSec,
    trackIndex: 0,
    sourceInSec: undefined,
    speed: undefined,
    panX: 0,
    panY: 0,
    zoom: 1,
    rotationDeg: 0,
    flipH: false,
    flipV: false,
    maskKind: 'none',
    maskRadiusPx: 48,
    ...overrides,
  };
}

function rangesOverlap(aStart: number, aEnd: number, bStart: number, bEnd: number): boolean {
  return aStart < bEnd - 0.01 && bStart < aEnd - 0.01;
}

function getEffectiveTrackIndex(layer: Layer, indexInOverlays: number): number {
  return typeof layer.trackIndex === 'number' && layer.trackIndex >= 0
    ? layer.trackIndex
    : indexInOverlays;
}

function findFreeOverlayLane(
  layers: Layer[],
  startSec: number,
  endSec: number,
  preferredLane?: number,
  ignoreLayerId?: string,
): number {
  const overlays = layers.filter((l) => l.type !== 'video' && l.id !== ignoreLayerId);
  const laneOccupied = (lane: number) =>
    overlays.some((l, idx) => {
      const lLane = getEffectiveTrackIndex(l, idx);
      return lLane === lane && rangesOverlap(startSec, endSec, l.startSec, l.endSec);
    });

  if (preferredLane !== undefined && preferredLane >= 0 && !laneOccupied(preferredLane)) {
    return preferredLane;
  }
  for (let lane = 0; lane < 32; lane++) {
    if (!laneOccupied(lane)) return lane;
  }
  return overlays.length;
}

function resolveEffectiveTextDefaults(s: AppSettings): TextStyleDefaults {
  const d = s.textDefaults;
  return {
    ...DEFAULT_TEXT_STYLE_DEFAULTS,
    fontFamily: d?.fontFamily || s.lastFontFamily || DEFAULT_TEXT_STYLE_DEFAULTS.fontFamily,
    fontWeight: d?.fontWeight ?? s.lastFontWeight ?? DEFAULT_TEXT_STYLE_DEFAULTS.fontWeight,
    fontSize: d?.fontSize ?? s.lastFontSize ?? DEFAULT_TEXT_STYLE_DEFAULTS.fontSize,
    color: d?.color || s.lastTextColor || DEFAULT_TEXT_STYLE_DEFAULTS.color,
    ...(d ?? {}),
  };
}

type Action =
  | { type: 'IMPORT_ASSETS'; assets: MediaAsset[] }
  | { type: 'REMOVE_ASSET'; assetId: string }
  | { type: 'ACTIVATE_VIDEO_ASSET'; assetId: string }
  | { type: 'CLEAR_VIDEO_LAYER' }
  | { type: 'PATCH_MEDIA_ASSET'; assetId: string; patch: Partial<MediaAsset> }
  | { type: 'ADD_LAYER'; layer: Layer; select?: boolean }
  | { type: 'UPDATE_LAYER'; layerId: string; patch: Partial<Layer>; recordHistory?: boolean }
  | { type: 'COMMIT_HISTORY_SNAPSHOT'; snapshot: EditorSnapshot }
  | { type: 'DELETE_LAYER'; layerId: string }
  | { type: 'DUPLICATE_LAYER'; layerId: string }
  | { type: 'INSERT_LAYER_AFTER'; afterLayerId: string | null; layer: Layer; select?: boolean }
  | { type: 'SPLIT_LAYER'; layerId: string; splitRelSec: number; secondId: string }
  | { type: 'SET_COPIED_LAYER'; layer: Layer | null }
  | { type: 'APPEND_VIDEO_CLIP'; assetId: string; layerId: string }
  | { type: 'ADD_VIDEO_OVERLAY'; assetId: string; layerId: string }
  | { type: 'REORDER_LAYERS'; fromIndex: number; toIndex: number }
  | { type: 'SELECT_LAYER'; layerId: string | null }
  | { type: 'SET_CANVAS_BG'; patch: Partial<CanvasBgState>; recordHistory?: boolean }
  | { type: 'SET_TOOL'; tool: EditorTool }
  | { type: 'SET_SHAPE_KIND'; shape: ShapeKind }
  | { type: 'SET_BRUSH'; color?: string; width?: number }
  | { type: 'SET_STAGE_VIEW'; patch: Partial<Pick<EditorState, 'showSafeZone' | 'snapEnabled' | 'canvasZoom'>> }
  | { type: 'SET_PREVIEW_FONT'; fontFamily: string | null }
  | { type: 'SEEK_PLAYHEAD'; sec: number; explicit: boolean }
  | { type: 'SET_TIMELINE'; patch: Partial<TimelineState>; recordHistory?: boolean }
  | { type: 'SET_DURATION_SEC'; durationSec: number; recordHistory?: boolean }
  | { type: 'SET_EXPORT_CONFIG'; patch: Partial<ExportConfig>; markDirty?: boolean }
  | { type: 'EXPORT_STARTED'; jobId: string }
  | { type: 'EXPORT_PROGRESS'; ev: ExportProgressEvent }
  | { type: 'EXPORT_FINISHED'; ev: ExportFinishedEvent }
  | { type: 'UNDO' }
  | { type: 'REDO' }
  | { type: 'NEW_CANVAS'; defaultSettings?: AppSettings }
  | { type: 'MARK_PROJECT_SAVED'; summary: ProjectSummary }
  | { type: 'SYNC_RENAMED_PROJECT'; id: string; name: string }
  | { type: 'SYNC_DELETED_PROJECT'; id: string }
  | { type: 'LOAD_PROJECT'; loaded: LoadedProject };

function editorReducer(state: EditorState, action: Action): EditorState {
  switch (action.type) {
    case 'IMPORT_ASSETS': {
      if (action.assets.length === 0) return state;
      const existingByPath = new Map(state.mediaBin.map((a) => [a.path.toLowerCase(), a]));
      const merged = [...state.mediaBin];
      const importedOrMatched: MediaAsset[] = [];

      for (const a of action.assets) {
        const key = a.path.toLowerCase();
        if (existingByPath.has(key)) {
          const existing = existingByPath.get(key)!;
          const idx = merged.findIndex((m) => m.id === existing.id);
          const mergedAsset: MediaAsset = {
            ...existing,
            ...a,
            id: existing.id,
            // #20: preserve live filmstrip/proxy/thumb state when re-importing a duplicate path
            filmstrip: a.filmstrip ?? existing.filmstrip,
            proxyUrl: a.proxyUrl ?? existing.proxyUrl,
            thumbUrl: a.thumbUrl ?? existing.thumbUrl,
            proxyStatus:
              existing.proxyStatus === 'ready'
                ? 'ready'
                : existing.proxyStatus === 'building' && a.proxyStatus === 'none'
                  ? 'building'
                  : a.proxyStatus,
            proxyProgressPct:
              existing.proxyStatus === 'ready'
                ? 100
                : Math.max(existing.proxyProgressPct, a.proxyProgressPct),
          };
          if (idx >= 0) merged[idx] = mergedAsset;
          importedOrMatched.push(mergedAsset);
        } else {
          merged.push(a);
          importedOrMatched.push(a);
        }
      }

      // CRITICAL REQUIREMENT:
      // If a video is ALREADY active, dropping/importing more videos or images MUST NOT replace it!
      // Only auto-activate the first imported (or re-imported!) video when NO video is currently active.
      let activeVideoId = state.activeVideoId;
      let layers = state.layers;
      let selectedLayerId = state.selectedLayerId;
      let timeline = state.timeline;
      let historyPart: Pick<EditorState, 'past' | 'future' | 'isDirty'> = {
        past: state.past,
        future: state.future,
        isDirty: state.isDirty,
      };

      if (!activeVideoId) {
        const firstVid = importedOrMatched.find((a) => a.kind === 'video');
        if (firstVid) {
          historyPart = pushHistory(state, true);
          activeVideoId = firstVid.id;
          const maxDur = state.exportConfig.longStickerMode ? 60 : 3;
          const nextDur = firstVid.durationSec
            ? clamp(Number(firstVid.durationSec.toFixed(3)), 0.5, maxDur)
            : 3.0;
          const vidLayer = createVideoLayer(firstVid, nextDur);
          const clampedOverlays = clampOverlayLayersToDuration(
            layers.filter((l) => l.type !== 'video'),
            nextDur,
          );
          layers = [vidLayer, ...clampedOverlays];
          selectedLayerId = vidLayer.id;
          timeline = {
            ...timeline,
            playheadSec: 0,
            inSec: 0,
            durationSec: nextDur,
            speed: 1.0,
            isPlaying: false,
          };
        }
      }

      return {
        ...state,
        ...historyPart,
        mediaBin: merged,
        activeVideoId,
        layers,
        selectedLayerId,
        timeline,
      };
    }

    case 'REMOVE_ASSET': {
      const wasMultiVideo = isMultiVideoLayers(state.layers);
      const nextBin = state.mediaBin.filter((a) => a.id !== action.assetId);
      const removedActiveVideo = state.activeVideoId === action.assetId;
      const filteredLayers = state.layers.filter((l) => {
        if (l.type === 'video' && l.assetId === action.assetId) return false;
        if (l.type === 'image' && l.assetId === action.assetId) return false;
        return true;
      });
      const remainingVideo = filteredLayers.find((l): l is VideoLayer => l.type === 'video');
      const clearedAllVideo = removedActiveVideo && !remainingVideo;
      const nextActiveVideoId = removedActiveVideo
        ? remainingVideo
          ? remainingVideo.assetId
          : null
        : state.activeVideoId;

      let nextLayers = filteredLayers;
      let nextTimeline = clearedAllVideo
        ? { ...state.timeline, playheadSec: 0, inSec: 0, speed: 1.0, isPlaying: false }
        : state.timeline;

      if (wasMultiVideo && !isMultiVideoLayers(nextLayers) && remainingVideo) {
        const norm = normalizeSingleRemainingVideo(nextLayers, nextTimeline);
        nextLayers = norm.layers;
        nextTimeline = norm.timeline;
      }

      const nextCopied =
        state.copiedLayer &&
        ((state.copiedLayer.type === 'video' && state.copiedLayer.assetId === action.assetId) ||
          (state.copiedLayer.type === 'image' && state.copiedLayer.assetId === action.assetId))
          ? null
          : state.copiedLayer;

      const hist = pushHistory(state, true);
      return {
        ...state,
        ...hist,
        mediaBin: nextBin,
        activeVideoId: nextActiveVideoId,
        layers: nextLayers,
        copiedLayer: nextCopied,
        selectedLayerId: nextLayers.some((l) => l.id === state.selectedLayerId)
          ? state.selectedLayerId
          : null,
        timeline: nextTimeline,
      };
    }

    case 'ACTIVATE_VIDEO_ASSET': {
      const asset = state.mediaBin.find((a) => a.id === action.assetId && a.kind === 'video');
      if (!asset) return state;
      const hist = pushHistory(state, true);
      const maxDur = state.exportConfig.longStickerMode ? 60 : 3;
      const nextDur = asset.durationSec
        ? clamp(Number(asset.durationSec.toFixed(3)), 0.5, maxDur)
        : 3.0;
      const existingVidIdx = state.layers.findIndex((l) => l.type === 'video');
      const newVidLayer = createVideoLayer(asset, nextDur);
      const clampedLayers = clampOverlayLayersToDuration(state.layers, nextDur);
      if (existingVidIdx >= 0) {
        clampedLayers[existingVidIdx] = newVidLayer;
      } else {
        clampedLayers.unshift(newVidLayer);
      }
      return {
        ...state,
        ...hist,
        activeVideoId: asset.id,
        layers: clampedLayers,
        selectedLayerId: newVidLayer.id,
        timeline: {
          ...state.timeline,
          playheadSec: 0,
          inSec: 0,
          durationSec: nextDur,
          speed: 1.0,
          isPlaying: false,
        },
      };
    }

    case 'CLEAR_VIDEO_LAYER': {
      const hist = pushHistory(state, true);
      const nextLayers = state.layers.filter((l) => l.type !== 'video');
      return {
        ...state,
        ...hist,
        activeVideoId: null,
        layers: nextLayers,
        selectedLayerId: nextLayers.some((l) => l.id === state.selectedLayerId)
          ? state.selectedLayerId
          : null,
        timeline: { ...state.timeline, playheadSec: 0, inSec: 0, speed: 1.0, isPlaying: false },
      };
    }

    case 'PATCH_MEDIA_ASSET': {
      return {
        ...state,
        mediaBin: state.mediaBin.map((a) => {
          if (a.id !== action.assetId) return a;
          const patch = { ...action.patch };
          // #8: Monotonic proxy status & progress (never downgrade 'ready' -> 'building' or regress pct)
          if (a.proxyStatus === 'ready' && (patch.proxyStatus === 'building' || patch.proxyStatus === 'none')) {
            delete patch.proxyStatus;
            delete patch.proxyProgressPct;
          } else if (
            a.proxyStatus === 'building' &&
            patch.proxyStatus === 'building' &&
            typeof patch.proxyProgressPct === 'number' &&
            patch.proxyProgressPct < a.proxyProgressPct
          ) {
            patch.proxyProgressPct = a.proxyProgressPct;
          }
          if (patch.proxyUrl === null && a.proxyUrl) delete patch.proxyUrl;
          if (patch.filmstrip === null && a.filmstrip) delete patch.filmstrip;
          if (patch.thumbUrl === null && a.thumbUrl) delete patch.thumbUrl;
          return { ...a, ...patch };
        }),
      };
    }

    case 'ADD_LAYER': {
      const hist = pushHistory(state, true);
      return {
        ...state,
        ...hist,
        layers: [...state.layers, action.layer],
        selectedLayerId: action.select === false ? state.selectedLayerId : action.layer.id,
      };
    }

    case 'UPDATE_LAYER': {
      const hist = pushHistory(state, action.recordHistory !== false);
      return {
        ...state,
        ...hist,
        layers: state.layers.map((l) =>
          l.id === action.layerId ? ({ ...l, ...action.patch } as Layer) : l,
        ),
      };
    }

    case 'COMMIT_HISTORY_SNAPSHOT': {
      const nextPast = [...state.past.slice(-(MAX_HISTORY - 1)), action.snapshot];
      return { ...state, past: nextPast, future: [], isDirty: true };
    }

    case 'DELETE_LAYER': {
      const target = state.layers.find((l) => l.id === action.layerId);
      if (!target) return state;
      const wasMultiVideo = isMultiVideoLayers(state.layers);
      const hist = pushHistory(state, true);
      let nextLayers = state.layers.filter((l) => l.id !== action.layerId);
      const remainingVideo = nextLayers.find((l): l is VideoLayer => l.type === 'video');
      const clearedAllVideo = target.type === 'video' && !remainingVideo;
      const nextActiveVideoId =
        target.type === 'video'
          ? remainingVideo
            ? remainingVideo.assetId
            : null
          : state.activeVideoId;

      let nextTimeline = clearedAllVideo
        ? { ...state.timeline, playheadSec: 0, inSec: 0, speed: 1.0, isPlaying: false }
        : state.timeline;

      if (wasMultiVideo && !isMultiVideoLayers(nextLayers) && remainingVideo) {
        const norm = normalizeSingleRemainingVideo(nextLayers, nextTimeline);
        nextLayers = norm.layers;
        nextTimeline = norm.timeline;
      }

      return {
        ...state,
        ...hist,
        activeVideoId: nextActiveVideoId,
        layers: nextLayers,
        selectedLayerId: state.selectedLayerId === action.layerId ? null : state.selectedLayerId,
        timeline: nextTimeline,
      };
    }

    case 'DUPLICATE_LAYER': {
      const idx = state.layers.findIndex((l) => l.id === action.layerId);
      if (idx < 0) return state;
      const orig = state.layers[idx];
      const wasSingleVideo = orig.type === 'video' && !isMultiVideoLayers(state.layers);
      const hist = pushHistory(state, true);
      const baseLayers = wasSingleVideo
        ? stampVideoClipsForMultiVideo(state.layers, state.timeline)
        : [...state.layers];
      const stampedOrig = baseLayers[idx];
      const clone = structuredClone(stampedOrig);
      clone.id = makeUid(orig.type.slice(0, 3));
      clone.name = `${orig.name} Copy`;
      if (clone.type === 'video') {
        clone.panX = clamp(clone.panX + 16, -CANVAS_SIZE, CANVAS_SIZE);
        clone.panY = clamp(clone.panY + 16, -CANVAS_SIZE, CANVAS_SIZE);
        clone.trackIndex = (stampedOrig.trackIndex ?? 0) + 1;
      } else if (clone.type === 'freehand') {
        clone.x = clamp(clone.x + 16, -CANVAS_SIZE, CANVAS_SIZE);
        clone.y = clamp(clone.y + 16, -CANVAS_SIZE, CANVAS_SIZE);
        clone.trackIndex = findFreeOverlayLane(baseLayers, clone.startSec, clone.endSec);
      } else if ('x' in clone && 'y' in clone) {
        clone.x = clamp(clone.x + 16, 16, CANVAS_SIZE - 16);
        clone.y = clamp(clone.y + 16, 16, CANVAS_SIZE - 16);
        clone.trackIndex = findFreeOverlayLane(baseLayers, clone.startSec, clone.endSec);
      }
      baseLayers.splice(idx + 1, 0, clone);

      const nextTimeline = wasSingleVideo
        ? {
            ...state.timeline,
            playheadSec: clamp(
              (state.timeline.playheadSec - state.timeline.inSec) /
                Math.max(0.25, state.timeline.speed),
              0,
              state.timeline.durationSec,
            ),
            inSec: 0,
            speed: 1.0,
            isPlaying: false,
          }
        : state.timeline;

      return {
        ...state,
        ...hist,
        layers: baseLayers,
        selectedLayerId: clone.id,
        timeline: nextTimeline,
      };
    }

    case 'INSERT_LAYER_AFTER': {
      const hist = pushHistory(state, true);
      const enteringMultiVideo =
        action.layer.type === 'video' &&
        !isMultiVideoLayers(state.layers) &&
        state.layers.some((l) => l.type === 'video');
      const nextLayers = enteringMultiVideo
        ? stampVideoClipsForMultiVideo(state.layers, state.timeline)
        : [...state.layers];
      const afterIdx = action.afterLayerId
        ? nextLayers.findIndex((l) => l.id === action.afterLayerId)
        : -1;
      if (afterIdx >= 0) {
        nextLayers.splice(afterIdx + 1, 0, action.layer);
      } else {
        nextLayers.push(action.layer);
      }
      const nextTimeline = enteringMultiVideo
        ? {
            ...state.timeline,
            playheadSec: clamp(
              (state.timeline.playheadSec - state.timeline.inSec) /
                Math.max(0.25, state.timeline.speed),
              0,
              state.timeline.durationSec,
            ),
            inSec: 0,
            speed: 1.0,
            isPlaying: false,
          }
        : state.timeline;
      return {
        ...state,
        ...hist,
        layers: nextLayers,
        selectedLayerId: action.select === false ? state.selectedLayerId : action.layer.id,
        timeline: nextTimeline,
      };
    }

    case 'SPLIT_LAYER': {
      const idx = state.layers.findIndex((l) => l.id === action.layerId);
      if (idx < 0) return state;
      const orig = state.layers[idx];
      const cut = Number(action.splitRelSec.toFixed(3));
      if (cut <= orig.startSec + 0.05 || cut >= orig.endSec - 0.05) return state;
      const hist = pushHistory(state, true);
      const enteringMultiVideo = orig.type === 'video' && !isMultiVideoLayers(state.layers);

      const overlayList = state.layers.filter((l) => l.type !== 'video');
      const fallbackLane =
        orig.type === 'video' ? 0 : overlayList.findIndex((l) => l.id === orig.id);
      const sharedLane = orig.trackIndex ?? Math.max(0, fallbackLane);

      const firstPart: Layer = {
        ...orig,
        endSec: cut,
        trackIndex: sharedLane,
      } as Layer;

      const secondPart: Layer = structuredClone(orig);
      secondPart.id = action.secondId;
      secondPart.startSec = cut;
      secondPart.endSec = orig.endSec;
      secondPart.trackIndex = sharedLane;
      if (secondPart.type === 'video' && orig.type === 'video') {
        const baseIn = orig.sourceInSec ?? state.timeline.inSec;
        const spd = orig.speed ?? state.timeline.speed;
        secondPart.sourceInSec = Number((baseIn + (cut - orig.startSec) * spd).toFixed(3));
        secondPart.speed = spd;
        if (firstPart.type === 'video') {
          firstPart.sourceInSec = baseIn;
          firstPart.speed = spd;
        }
      }

      const nextLayers = enteringMultiVideo
        ? stampVideoClipsForMultiVideo(state.layers, state.timeline)
        : [...state.layers];
      nextLayers[idx] = firstPart;
      nextLayers.splice(idx + 1, 0, secondPart);

      const nextTimeline = enteringMultiVideo
        ? {
            ...state.timeline,
            playheadSec: clamp(cut, 0, state.timeline.durationSec),
            inSec: 0,
            speed: 1.0,
            isPlaying: false,
          }
        : state.timeline;

      return {
        ...state,
        ...hist,
        layers: nextLayers,
        selectedLayerId: secondPart.id,
        timeline: nextTimeline,
      };
    }

    case 'SET_COPIED_LAYER':
      return { ...state, copiedLayer: action.layer };

    case 'APPEND_VIDEO_CLIP': {
      const asset = state.mediaBin.find((a) => a.id === action.assetId && a.kind === 'video');
      if (!asset) return state;
      const hist = pushHistory(state, true);
      const existingVideos = state.layers.filter((l): l is VideoLayer => l.type === 'video');
      const clipNaturalDur = clamp(Number((asset.durationSec ?? 3.0).toFixed(3)), 0.5, 60.0);

      if (existingVideos.length === 0) {
        const maxDur = state.exportConfig.longStickerMode ? 60 : 3;
        const dur = clamp(clipNaturalDur, 0.5, maxDur);
        const vidLayer = createVideoLayer(asset, dur, { id: action.layerId });
        return {
          ...state,
          ...hist,
          activeVideoId: asset.id,
          layers: [vidLayer, ...clampOverlayLayersToDuration(state.layers, dur)],
          selectedLayerId: vidLayer.id,
          timeline: {
            ...state.timeline,
            playheadSec: 0,
            inSec: 0,
            durationSec: dur,
            speed: 1.0,
            isPlaying: false,
          },
        };
      }

      const wasSingleVideo = existingVideos.length === 1;
      const updatedLayers = stampVideoClipsForMultiVideo(state.layers, state.timeline);
      let maxEnd = 0;
      for (const l of updatedLayers) {
        if (l.type === 'video') maxEnd = Math.max(maxEnd, l.endSec);
      }

      const startSec = Number(Math.min(59.5, maxEnd).toFixed(3));
      const endSec = Number(clamp(startSec + clipNaturalDur, startSec + 0.5, 60.0).toFixed(3));
      const newDuration = Math.max(state.timeline.durationSec, endSec);

      const appended = createVideoLayer(asset, endSec, {
        id: action.layerId,
        startSec,
        endSec,
        sourceInSec: 0,
        speed: 1.0,
        trackIndex: 0,
      });

      let insertIdx = 0;
      updatedLayers.forEach((l, i) => {
        if (l.type === 'video') insertIdx = i + 1;
      });
      updatedLayers.splice(insertIdx, 0, appended);

      const nextPlayhead = wasSingleVideo
        ? clamp(
            (state.timeline.playheadSec - state.timeline.inSec) /
              Math.max(0.25, state.timeline.speed),
            0,
            newDuration,
          )
        : clamp(state.timeline.playheadSec, 0, newDuration);

      return {
        ...state,
        ...hist,
        layers: updatedLayers,
        selectedLayerId: appended.id,
        exportConfig:
          newDuration > 3.0 && !state.exportConfig.longStickerMode
            ? { ...state.exportConfig, longStickerMode: true }
            : state.exportConfig,
        timeline: {
          ...state.timeline,
          playheadSec: nextPlayhead,
          inSec: 0,
          speed: 1.0,
          durationSec: newDuration,
          isPlaying: false,
        },
      };
    }

    case 'ADD_VIDEO_OVERLAY': {
      const asset = state.mediaBin.find((a) => a.id === action.assetId && a.kind === 'video');
      if (!asset) return state;
      const hist = pushHistory(state, true);
      const dur = state.timeline.durationSec;
      const endSec = asset.durationSec
        ? clamp(Number(asset.durationSec.toFixed(3)), 0.5, dur)
        : dur;
      const existingVideos = state.layers.filter((l): l is VideoLayer => l.type === 'video');
      const enteringMultiVideo = existingVideos.length === 1;
      const baseLayers =
        existingVideos.length > 0
          ? stampVideoClipsForMultiVideo(state.layers, state.timeline)
          : [...state.layers];
      const nextTrack =
        existingVideos.length > 0
          ? Math.max(...existingVideos.map((v) => v.trackIndex ?? 0)) + 1
          : 0;

      const pipLayer = createVideoLayer(asset, endSec, {
        id: action.layerId,
        name: `${asset.fileName.replace(/\.[^.]+$/, '')} (Overlay)`,
        startSec: 0,
        endSec,
        sourceInSec: 0,
        speed: 1.0,
        zoom: existingVideos.length > 0 ? 0.55 : 1.0,
        // #23: default maskKind to 'none' on PiP overlays (outer 512px rounded mask is a visual no-op at 0.55 zoom)
        maskKind: 'none',
        maskRadiusPx: 24,
        trackIndex: nextTrack,
      });

      const nextTimeline = enteringMultiVideo
        ? {
            ...state.timeline,
            playheadSec: clamp(
              (state.timeline.playheadSec - state.timeline.inSec) /
                Math.max(0.25, state.timeline.speed),
              0,
              dur,
            ),
            inSec: 0,
            speed: 1.0,
            isPlaying: false,
          }
        : state.timeline;

      return {
        ...state,
        ...hist,
        activeVideoId: state.activeVideoId ?? asset.id,
        layers: [...baseLayers, pipLayer],
        selectedLayerId: pipLayer.id,
        timeline: nextTimeline,
      };
    }

    case 'REORDER_LAYERS': {
      const { fromIndex, toIndex } = action;
      if (
        fromIndex === toIndex ||
        fromIndex < 0 ||
        toIndex < 0 ||
        fromIndex >= state.layers.length ||
        toIndex >= state.layers.length
      ) {
        return state;
      }
      const hist = pushHistory(state, true);
      const nextLayers = [...state.layers];
      const [moved] = nextLayers.splice(fromIndex, 1);
      nextLayers.splice(toIndex, 0, moved);
      return { ...state, ...hist, layers: nextLayers };
    }

    case 'SELECT_LAYER':
      return { ...state, selectedLayerId: action.layerId };

    case 'SET_CANVAS_BG': {
      const hist =
        action.recordHistory === false
          ? { past: state.past, future: state.future, isDirty: state.isDirty }
          : pushHistory(state, true);
      return {
        ...state,
        ...hist,
        canvasBg: { ...state.canvasBg, ...action.patch },
      };
    }

    case 'SET_TOOL':
      return { ...state, tool: action.tool };

    case 'SET_SHAPE_KIND':
      return { ...state, activeShapeKind: action.shape, tool: 'shape' };

    case 'SET_BRUSH':
      return {
        ...state,
        brushColor: action.color ?? state.brushColor,
        brushWidth: action.width ?? state.brushWidth,
      };

    case 'SET_STAGE_VIEW':
      return { ...state, ...action.patch };

    case 'SET_PREVIEW_FONT':
      return { ...state, previewFontFamily: action.fontFamily };

    case 'SEEK_PLAYHEAD': {
      const vid = state.mediaBin.find((a) => a.id === state.activeVideoId) ?? null;
      const maxSec = getTimelineMaxSec(state.layers, vid, state.timeline.durationSec);
      const nextSec = clamp(action.sec, 0, Math.max(0, maxSec));
      return {
        ...state,
        timeline: {
          ...state.timeline,
          playheadSec: nextSec,
          seekNonce: action.explicit ? state.timeline.seekNonce + 1 : state.timeline.seekNonce,
        },
      };
    }

    case 'SET_TIMELINE': {
      const hist = action.recordHistory ? pushHistory(state, true) : null;
      const merged: TimelineState = { ...state.timeline, ...action.patch };
      const vid = state.mediaBin.find((a) => a.id === state.activeVideoId);
      const vidDur = vid?.durationSec ?? 0;
      const multiVid = isMultiVideoLayers(state.layers);
      let nextLayers = state.layers;

      if (!multiVid && vidDur > 0 && (action.patch.inSec !== undefined || action.patch.speed !== undefined)) {
        const speed = clamp(merged.speed, 0.25, 8.0);
        merged.speed = speed;
        // #20: cap inSec so at least 0.5s * speed (or video end) remains playable
        const maxIn = Math.max(0, vidDur - 0.5 * speed);
        merged.inSec = clamp(merged.inSec, 0, maxIn);
        const maxPlayable = Math.max(0.5, (vidDur - merged.inSec) / speed);
        const maxDur = state.exportConfig.longStickerMode ? 60.0 : 3.0;
        const clampedDur = clamp(Number(merged.durationSec.toFixed(3)), 0.5, Math.min(maxDur, maxPlayable));
        if (Math.abs(clampedDur - merged.durationSec) > 0.001) {
          const prevDur = merged.durationSec;
          merged.durationSec = clampedDur;
          nextLayers = state.layers.map((l) => {
            const wasFullEnd = Math.abs(l.endSec - prevDur) < 0.02 || l.endSec > clampedDur;
            const nextEnd = wasFullEnd ? clampedDur : clamp(l.endSec, 0.05, clampedDur);
            const nextStart = clamp(l.startSec, 0, Math.max(0, nextEnd - 0.05));
            return { ...l, startSec: nextStart, endSec: nextEnd } as Layer;
          });
        }
      }

      return {
        ...state,
        ...(hist ?? {}),
        layers: nextLayers,
        timeline: merged,
      };
    }

    case 'SET_DURATION_SEC': {
      const videoLayers = state.layers.filter((l): l is VideoLayer => l.type === 'video');
      const isMultiVideo = videoLayers.length > 1;
      const vid = state.mediaBin.find((a) => a.id === state.activeVideoId);
      const vidDur = vid?.durationSec ?? 0;
      const maxModeDur = state.exportConfig.longStickerMode ? 60.0 : 3.0;
      const maxPlayable =
        !isMultiVideo && vidDur > 0
          ? Math.max(0.5, (vidDur - state.timeline.inSec) / Math.max(0.25, state.timeline.speed))
          : maxModeDur;
      const maxDur = Math.min(maxModeDur, maxPlayable);
      const nextDur = clamp(Number(action.durationSec.toFixed(3)), 0.5, maxDur);
      const prevDur = state.timeline.durationSec;
      const hist = action.recordHistory ? pushHistory(state, true) : null;
      // Keep full-clip layers synchronized with the new sticker duration
      const nextLayers = state.layers.map((l) => {
        const wasFullEnd = Math.abs(l.endSec - prevDur) < 0.02 || l.endSec > nextDur;
        const nextEnd = wasFullEnd ? nextDur : clamp(l.endSec, 0.05, nextDur);
        const nextStart = clamp(l.startSec, 0, Math.max(0, nextEnd - 0.05));
        return { ...l, startSec: nextStart, endSec: nextEnd } as Layer;
      });
      return {
        ...state,
        ...(hist ?? {}),
        layers: nextLayers,
        timeline: { ...state.timeline, durationSec: nextDur },
      };
    }

    case 'SET_EXPORT_CONFIG': {
      const nextCfg: ExportConfig = { ...state.exportConfig, ...action.patch };
      let nextTimeline = state.timeline;
      let nextLayers = state.layers;
      const willClampDuration = !nextCfg.longStickerMode && state.timeline.durationSec > 3.0;
      const hist =
        willClampDuration && action.markDirty !== false
          ? pushHistory(state, true)
          : null;
      if (willClampDuration) {
        nextTimeline = {
          ...state.timeline,
          durationSec: 3.0,
          playheadSec: clamp(
            state.timeline.playheadSec,
            0,
            getTimelineMaxSec(
              state.layers,
              state.mediaBin.find((a) => a.id === state.activeVideoId) ?? null,
              3.0,
            ),
          ),
        };
        nextLayers = state.layers.map((l) => ({
          ...l,
          startSec: clamp(l.startSec, 0, 2.95),
          endSec: clamp(l.endSec, 0.05, 3.0),
        })) as Layer[];
      }
      return {
        ...state,
        ...(hist ?? {}),
        exportConfig: nextCfg,
        timeline: nextTimeline,
        layers: nextLayers,
        isDirty: action.markDirty === false ? state.isDirty : true,
      };
    }

    case 'EXPORT_STARTED':
      return {
        ...state,
        exportActive: true,
        exportJobId: action.jobId,
        exportProgress: {
          jobId: action.jobId,
          phase: 'preparing',
          passNumber: 1,
          totalPasses: 2,
          attempt: 1,
          fps: 30,
          bitrateKbps: 650,
          pct: 0,
          message: 'Preparing canvas overlays…',
        },
      };

    case 'EXPORT_PROGRESS':
      if (state.exportJobId === null || action.ev.jobId !== state.exportJobId) return state;
      return { ...state, exportProgress: action.ev };

    case 'EXPORT_FINISHED':
      if (state.exportJobId === null || action.ev.jobId !== state.exportJobId) return state;
      return {
        ...state,
        exportActive: false,
        exportJobId: null,
        exportProgress: null,
        lastExport: action.ev.ok ? action.ev : state.lastExport,
      };

    case 'UNDO': {
      if (state.past.length === 0) return state;
      const prev = state.past[state.past.length - 1];
      const nextPast = state.past.slice(0, -1);
      const nextFuture = [takeSnapshot(state), ...state.future.slice(0, MAX_HISTORY - 1)];
      const restoredBin = prev.mediaBin.map((a) => {
        const live = state.mediaBin.find((m) => m.id === a.id);
        return live
          ? {
              ...a,
              proxyStatus: live.proxyStatus,
              proxyProgressPct: live.proxyProgressPct,
              proxyUrl: live.proxyUrl ?? a.proxyUrl,
              filmstrip: live.filmstrip ?? a.filmstrip,
              thumbUrl: live.thumbUrl ?? a.thumbUrl,
            }
          : { ...a };
      });
      const restoredVid = restoredBin.find((a) => a.id === prev.activeVideoId) ?? null;
      const maxSec = getTimelineMaxSec(prev.layers, restoredVid, prev.timeline.durationSec);
      return {
        ...state,
        mediaBin: restoredBin,
        activeVideoId: prev.activeVideoId,
        canvasBg: { ...prev.canvasBg },
        layers: structuredClone(prev.layers),
        exportConfig: {
          ...state.exportConfig,
          longStickerMode: prev.longStickerMode,
        },
        selectedLayerId: prev.layers.some((l) => l.id === state.selectedLayerId)
          ? state.selectedLayerId
          : null,
        timeline: {
          ...state.timeline,
          playheadSec: clamp(state.timeline.playheadSec, 0, maxSec),
          inSec: prev.timeline.inSec,
          durationSec: prev.timeline.durationSec,
          speed: prev.timeline.speed,
        },
        past: nextPast,
        future: nextFuture,
        isDirty: true,
      };
    }

    case 'REDO': {
      if (state.future.length === 0) return state;
      const next = state.future[0];
      const nextFuture = state.future.slice(1);
      const nextPast = [...state.past.slice(-(MAX_HISTORY - 1)), takeSnapshot(state)];
      const restoredBin = next.mediaBin.map((a) => {
        const live = state.mediaBin.find((m) => m.id === a.id);
        return live
          ? {
              ...a,
              proxyStatus: live.proxyStatus,
              proxyProgressPct: live.proxyProgressPct,
              proxyUrl: live.proxyUrl ?? a.proxyUrl,
              filmstrip: live.filmstrip ?? a.filmstrip,
              thumbUrl: live.thumbUrl ?? a.thumbUrl,
            }
          : { ...a };
      });
      const restoredVid = restoredBin.find((a) => a.id === next.activeVideoId) ?? null;
      const maxSec = getTimelineMaxSec(next.layers, restoredVid, next.timeline.durationSec);
      return {
        ...state,
        mediaBin: restoredBin,
        activeVideoId: next.activeVideoId,
        canvasBg: { ...next.canvasBg },
        layers: structuredClone(next.layers),
        exportConfig: {
          ...state.exportConfig,
          longStickerMode: next.longStickerMode,
        },
        selectedLayerId: next.layers.some((l) => l.id === state.selectedLayerId)
          ? state.selectedLayerId
          : null,
        timeline: {
          ...state.timeline,
          playheadSec: clamp(state.timeline.playheadSec, 0, maxSec),
          inSec: next.timeline.inSec,
          durationSec: next.timeline.durationSec,
          speed: next.timeline.speed,
        },
        past: nextPast,
        future: nextFuture,
        isDirty: true,
      };
    }

    case 'NEW_CANVAS': {
      const fresh = createInitialState();
      if (action.defaultSettings) {
        fresh.exportConfig = {
          ...fresh.exportConfig,
          longStickerMode: action.defaultSettings.longStickerMode,
          targetMaxBytes: action.defaultSettings.targetMaxBytes,
          sweetSpotMinBytes: action.defaultSettings.sweetSpotMinBytes,
          patchDurationMs: action.defaultSettings.patchDurationMs,
          scalingAlgo: action.defaultSettings.scalingAlgo,
          cpuUsed: action.defaultSettings.defaultCpuUsed,
        };
      }
      return fresh;
    }

    case 'MARK_PROJECT_SAVED':
      return {
        ...state,
        activeProjectId: action.summary.id,
        activeProjectName: action.summary.name,
        isDirty: false,
      };

    case 'SYNC_RENAMED_PROJECT':
      if (state.activeProjectId !== action.id) return state;
      return { ...state, activeProjectName: action.name };

    case 'SYNC_DELETED_PROJECT':
      if (state.activeProjectId !== action.id) return state;
      return {
        ...state,
        activeProjectId: null,
        activeProjectName: '',
        isDirty: true,
      };

    case 'LOAD_PROJECT': {
      const { summary, document, mediaAssets } = action.loaded;
      const assetById = new Map(mediaAssets.map((a) => [a.id, a]));
      // #19: prune dangling VideoLayer/ImageLayer entries whose asset file is missing on disk,
      // and re-hydrate live CORS-safe srcUrl on ImageLayers from loaded MediaAssets.
      const hydratedLayers: Layer[] = [];
      for (const l of document.layers) {
        if (l.type === 'video') {
          if (!assetById.has(l.assetId)) continue;
          hydratedLayers.push(l);
        } else if (l.type === 'image') {
          const asset = assetById.get(l.assetId);
          if (!asset) continue;
          hydratedLayers.push({
            ...l,
            srcUrl: asset.srcUrl || asset.thumbUrl || l.srcUrl || '',
          });
        } else {
          hydratedLayers.push(l);
        }
      }
      const firstValidVideo = hydratedLayers.find((l): l is VideoLayer => l.type === 'video');
      const resolvedActiveVideoId =
        document.activeVideoId && assetById.has(document.activeVideoId)
          ? document.activeVideoId
          : firstValidVideo?.assetId ?? null;
      return {
        ...createInitialState(),
        mediaBin: mediaAssets,
        activeVideoId: resolvedActiveVideoId,
        canvasBg: { ...document.canvasBg },
        layers: hydratedLayers,
        selectedLayerId: hydratedLayers.length > 0 ? hydratedLayers[hydratedLayers.length - 1].id : null,
        timeline: {
          playheadSec: document.timeline.playheadSec,
          seekNonce: 0,
          inSec: document.timeline.inSec,
          durationSec: document.timeline.durationSec,
          speed: document.timeline.speed,
          isPlaying: false,
          shuttleRate: 1,
          zoom: 1,
          showLayerTracks: document.timeline.showLayerTracks,
        },
        exportConfig: { ...DEFAULT_EXPORT_CONFIG, ...document.exportConfig },
        activeProjectId: summary.id,
        activeProjectName: summary.name,
        isDirty: false,
      };
    }

    default:
      return state;
  }
}

export interface EditorContextValue {
  state: EditorState;
  system: SystemProfile | null;
  settings: AppSettings;
  cacheStats: CacheStats | null;
  fonts: SystemFontInfo[];
  fontsLoaded: boolean;
  updateInfo: UpdateInfo | null;
  taskProgress: TaskProgressEvent | null;
  toasts: ToastItem[];
  activeVideoAsset: MediaAsset | null;
  selectedLayer: Layer | null;
  canUndo: boolean;
  canRedo: boolean;

  // Toast
  pushToast: (text: string, kind?: ToastItem['kind']) => void;

  // Settings & system
  saveSettings: (next: AppSettings) => Promise<void>;
  resetSettings: () => Promise<void>;
  updateTextDefaults: (partial: Partial<TextStyleDefaults>) => void;
  resetTextDefaults: () => void;
  clearCache: () => Promise<void>;
  refreshBootstrap: () => Promise<void>;
  refreshFonts: (force?: boolean) => Promise<void>;

  // Media bin & Multi-Video
  importPaths: (paths: string[]) => Promise<MediaAsset[]>;
  pickAndImportMedia: (kind?: 'all' | 'video' | 'image') => Promise<MediaAsset[]>;
  removeAsset: (assetId: string) => void;
  activateVideoAsset: (assetId: string) => void;
  appendVideoClip: (assetId: string) => void;
  addVideoOverlayLayer: (assetId: string) => void;
  clearVideoLayer: () => void;

  // Layers & NLE Clipboard / Editing
  addTextLayer: (initialText?: string) => TextLayer;
  addShapeLayer: (shape?: ShapeKind, x?: number, y?: number) => ShapeLayer;
  addFreehandLayer: (points: FreehandPoint[]) => FreehandLayer;
  addImageLayerFromAsset: (asset: MediaAsset) => ImageLayer;
  updateLayer: (layerId: string, patch: Partial<Layer>, recordHistory?: boolean) => void;
  beginSnapshot: () => EditorSnapshot;
  commitSnapshot: (snapshot: EditorSnapshot) => void;
  deleteLayer: (layerId: string) => void;
  duplicateLayer: (layerId: string) => void;
  duplicateLayerAt: (layerId: string, patch?: Partial<Layer>) => Layer | null;
  splitLayerAtPlayhead: (layerId?: string) => void;
  copySelectedLayer: (layerId?: string) => void;
  pasteLayerSmart: () => Layer | null;
  reorderLayers: (fromIndex: number, toIndex: number) => void;
  selectLayer: (layerId: string | null) => void;

  // Canvas & Tool
  setCanvasBg: (patch: Partial<CanvasBgState>, recordHistory?: boolean) => void;
  setBackdrop: (backdrop: BackdropMode) => void;
  setTool: (tool: EditorTool) => void;
  setShapeKind: (shape: ShapeKind) => void;
  setBrush: (color?: string, width?: number) => void;
  setStageView: (patch: Partial<Pick<EditorState, 'showSafeZone' | 'snapEnabled' | 'canvasZoom'>>) => void;
  setPreviewFontFamily: (fontFamily: string | null) => void;

  // Timeline
  setTimeline: (patch: Partial<TimelineState>, recordHistory?: boolean) => void;
  seekPlayhead: (sec: number, explicit?: boolean) => void;
  stepFrame: (deltaFrames: number) => void;
  setInSec: (inSec: number, recordHistory?: boolean) => void;
  setDurationSec: (durationSec: number, recordHistory?: boolean) => void;
  togglePlayback: () => void;

  // Export
  setExportConfig: (patch: Partial<ExportConfig>) => void;
  startExport: () => Promise<void>;
  cancelExport: () => Promise<void>;
  exportPreviewOpen: boolean;
  setExportPreviewOpen: (open: boolean) => void;

  // Undo / Redo
  undo: () => void;
  redo: () => void;

  // Projects
  newCanvas: () => void;
  saveCurrentProject: (options?: { saveAs?: boolean; name?: string }) => Promise<ProjectSummary | null>;
  loadSavedProject: (id: string) => Promise<void>;
  syncRenamedProject: (id: string, name: string) => void;
  syncDeletedProject: (id: string) => void;

  // Canvas capture bridge (registered by StageCanvas.tsx)
  registerCanvasCapture: (handlers: CanvasCaptureHandlers | null) => void;
}

const EditorContext = createContext<EditorContextValue | null>(null);

export function EditorProvider({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(editorReducer, undefined, createInitialState);
  const [system, setSystem] = useState<SystemProfile | null>(null);
  const [settings, setSettings] = useState<AppSettings>({ ...DEFAULT_APP_SETTINGS });
  const [cacheStats, setCacheStats] = useState<CacheStats | null>(null);
  const [fonts, setFonts] = useState<SystemFontInfo[]>([]);
  const [fontsLoaded, setFontsLoaded] = useState(false);
  const [updateInfo, setUpdateInfo] = useState<UpdateInfo | null>(null);
  const [taskProgress, setTaskProgress] = useState<TaskProgressEvent | null>(null);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [exportPreviewOpen, setExportPreviewOpen] = useState(false);

  const stateRef = useRef(state);
  stateRef.current = state;
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const toastSeq = useRef(1);
  const captureRef = useRef<CanvasCaptureHandlers | null>(null);
  const exportBusyRef = useRef(false);
  const exportJobIdRef = useRef<string | null>(null);
  const textDefaultsTimerRef = useRef<number | null>(null);

  const pushToast = useCallback((text: string, kind: ToastItem['kind'] = 'info') => {
    const id = toastSeq.current++;
    setToasts((prev) => [...prev.slice(-2), { id, text, kind }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 3600);
  }, []);

  const refreshBootstrap = useCallback(async () => {
    const boot = await bridge.getBootstrap();
    setSystem(boot.system);
    setSettings(sanitizeAppSettings(boot.settings));
    setCacheStats(boot.cache);
  }, []);

  const refreshFonts = useCallback(async (force = false) => {
    try {
      const list = await bridge.listSystemFonts(force);
      setFonts(list);
      setFontsLoaded(true);
    } catch {
      setFontsLoaded(true);
    }
  }, []);

  useEffect(() => {
    let mounted = true;
    const unlisteners: Array<() => void> = [];

    bridge.getBootstrap().then((boot) => {
      if (!mounted) return;
      setSystem(boot.system);
      const mergedSettings = sanitizeAppSettings(boot.settings);
      setSettings(mergedSettings);
      setCacheStats(boot.cache);
      dispatch({
        type: 'SET_EXPORT_CONFIG',
        markDirty: false,
        patch: {
          longStickerMode: mergedSettings.longStickerMode,
          targetMaxBytes: mergedSettings.targetMaxBytes,
          sweetSpotMinBytes: mergedSettings.sweetSpotMinBytes,
          patchDurationMs: mergedSettings.patchDurationMs,
          scalingAlgo: mergedSettings.scalingAlgo,
          cpuUsed: mergedSettings.defaultCpuUsed,
        },
      });

      if (mergedSettings.autoCheckUpdates) {
        bridge
          .checkAppUpdate()
          .then((u) => {
            if (mounted && u.updateAvailable) setUpdateInfo(u);
          })
          .catch(() => {});
      }
    });

    bridge
      .listSystemFonts(false)
      .then((list) => {
        if (!mounted) return;
        setFonts(list);
        setFontsLoaded(true);
      })
      .catch(() => {
        if (mounted) setFontsLoaded(true);
      });

    bridge
      .onMediaProxyProgress((ev: MediaProxyProgressEvent) => {
        if (!mounted) return;
        dispatch({
          type: 'PATCH_MEDIA_ASSET',
          assetId: ev.assetId,
          patch: {
            proxyStatus: ev.stage === 'ready' ? 'ready' : ev.stage === 'error' ? 'error' : 'building',
            proxyProgressPct: ev.pct,
            ...(ev.proxyUrl ? { proxyUrl: ev.proxyUrl } : {}),
            ...(ev.filmstrip ? { filmstrip: ev.filmstrip } : {}),
            ...(ev.thumbUrl ? { thumbUrl: ev.thumbUrl } : {}),
          },
        });
      })
      .then((u) => unlisteners.push(u));

    bridge
      .onExportProgress((ev) => {
        if (!mounted) return;
        if (exportJobIdRef.current !== null && ev.jobId !== exportJobIdRef.current) return;
        dispatch({ type: 'EXPORT_PROGRESS', ev });
      })
      .then((u) => unlisteners.push(u));

    bridge
      .onExportFinished((ev) => {
        if (!mounted) return;
        const activeJobId = exportJobIdRef.current ?? stateRef.current.exportJobId;
        if (activeJobId === null || ev.jobId !== activeJobId) return;
        exportBusyRef.current = false;
        exportJobIdRef.current = null;
        dispatch({ type: 'EXPORT_FINISHED', ev });
        if (ev.ok) {
          setExportPreviewOpen(true);
          const kb = ev.sizeBytes ? `${(ev.sizeBytes / 1024).toFixed(1)} KiB` : '';
          pushToast(`Sticker exported${kb ? ` (${kb})` : ''}!`, 'ok');
        } else if (ev.cancelled || (ev.error && /cancel/i.test(ev.error))) {
          pushToast('Export cancelled', 'info');
        } else {
          pushToast(ev.error || 'Export failed', 'err');
        }
      })
      .then((u) => unlisteners.push(u));

    bridge
      .onFontsEnriched((ev) => {
        if (!mounted) return;
        if (ev.fonts && ev.fonts.length > 0) setFonts(ev.fonts);
      })
      .then((u) => unlisteners.push(u));

    bridge
      .onTaskProgress((ev) => {
        if (!mounted) return;
        setTaskProgress(ev.pct >= 100 ? null : ev);
      })
      .then((u) => unlisteners.push(u));

    return () => {
      mounted = false;
      for (const u of unlisteners) u();
    };
  }, [pushToast]);

  const activeVideoAsset = useMemo(
    () => state.mediaBin.find((a) => a.id === state.activeVideoId) ?? null,
    [state.mediaBin, state.activeVideoId],
  );

  const selectedLayer = useMemo(
    () => state.layers.find((l) => l.id === state.selectedLayerId) ?? null,
    [state.layers, state.selectedLayerId],
  );

  const ensurePlaybackPrepared = useCallback((assetId: string) => {
    bridge
      .prepareVideoPlayback(assetId)
      .then((ack) => {
        const mappedStatus =
          ack.status === 'ready' || ack.status === 'building' || ack.status === 'error'
            ? ack.status
            : 'none';
        dispatch({
          type: 'PATCH_MEDIA_ASSET',
          assetId: ack.assetId,
          patch: {
            proxyStatus: mappedStatus,
            proxyProgressPct: mappedStatus === 'ready' ? 100 : 5,
            ...(ack.proxyUrl ? { proxyUrl: ack.proxyUrl } : {}),
            ...(ack.filmstrip ? { filmstrip: ack.filmstrip } : {}),
            ...(ack.thumbUrl ? { thumbUrl: ack.thumbUrl } : {}),
          },
        });
      })
      .catch(() => {});
  }, []);

  const saveSettings = useCallback(
    async (next: AppSettings) => {
      const clean = sanitizeAppSettings(next);
      setSettings(clean);
      try {
        const saved = await bridge.updateSettings(clean);
        setSettings(sanitizeAppSettings(saved));
      } catch (e) {
        pushToast(String(e), 'err');
      }
    },
    [pushToast],
  );

  const resetSettings = useCallback(async () => {
    try {
      const saved = await bridge.resetSettings();
      setSettings(saved);
      pushToast('Settings reset to defaults', 'ok');
    } catch (e) {
      pushToast(String(e), 'err');
    }
  }, [pushToast]);

  const updateTextDefaults = useCallback((partial: Partial<TextStyleDefaults>) => {
    const cur = settingsRef.current;
    const mergedDefaults: TextStyleDefaults = {
      ...resolveEffectiveTextDefaults(cur),
      ...partial,
    };
    const nextSettings: AppSettings = sanitizeAppSettings({
      ...cur,
      lastFontFamily: mergedDefaults.fontFamily,
      lastFontWeight: mergedDefaults.fontWeight,
      lastFontSize: mergedDefaults.fontSize,
      lastTextColor: mergedDefaults.color,
      textDefaults: mergedDefaults,
    });
    settingsRef.current = nextSettings;
    setSettings(nextSettings);

    if (textDefaultsTimerRef.current !== null) {
      window.clearTimeout(textDefaultsTimerRef.current);
    }
    textDefaultsTimerRef.current = window.setTimeout(() => {
      textDefaultsTimerRef.current = null;
      bridge.updateSettings(settingsRef.current).catch(() => {});
    }, 260);
  }, []);

  const resetTextDefaults = useCallback(() => {
    const cur = settingsRef.current;
    const nextSettings: AppSettings = sanitizeAppSettings({
      ...cur,
      lastFontFamily: DEFAULT_TEXT_STYLE_DEFAULTS.fontFamily,
      lastFontWeight: DEFAULT_TEXT_STYLE_DEFAULTS.fontWeight,
      lastFontSize: DEFAULT_TEXT_STYLE_DEFAULTS.fontSize,
      lastTextColor: DEFAULT_TEXT_STYLE_DEFAULTS.color,
      textDefaults: { ...DEFAULT_TEXT_STYLE_DEFAULTS },
    });
    settingsRef.current = nextSettings;
    setSettings(nextSettings);
    bridge.updateSettings(nextSettings).catch(() => {});
  }, []);

  const clearCache = useCallback(async () => {
    try {
      const res = await bridge.clearCache();
      await refreshBootstrap();
      pushToast(`Cleared ${res.filesRemoved} cached files (${(res.freedBytes / 1048576).toFixed(1)} MiB)`, 'ok');
    } catch (e) {
      pushToast(String(e), 'err');
    }
  }, [pushToast, refreshBootstrap]);

  const importPaths = useCallback(
    async (paths: string[]): Promise<MediaAsset[]> => {
      if (paths.length === 0) return [];
      try {
        const existingByPath = new Map(
          stateRef.current.mediaBin.map((a) => [a.path.toLowerCase(), a]),
        );
        const hadActiveVideo = stateRef.current.activeVideoId != null;
        const imported = await bridge.importMedia(paths);
        if (imported.length === 0) {
          pushToast('No supported video or image files found', 'err');
          return [];
        }
        // Resolve canonical IDs matching what IMPORT_ASSETS reducer keeps (dedup by path)
        const resolvedAssets = imported.map((a) => {
          const existing = existingByPath.get(a.path.toLowerCase());
          return existing ? { ...existing, ...a, id: existing.id } : a;
        });

        dispatch({ type: 'IMPORT_ASSETS', assets: imported });

        const firstVid = resolvedAssets.find((a) => a.kind === 'video');
        if (!hadActiveVideo && firstVid) {
          ensurePlaybackPrepared(firstVid.id);
          pushToast(`Loaded "${firstVid.fileName}"`, 'ok');
        } else {
          pushToast(
            `Added ${resolvedAssets.length} item${resolvedAssets.length > 1 ? 's' : ''} to Media Bin`,
            'ok',
          );
        }
        return resolvedAssets;
      } catch (e) {
        pushToast(`Import failed: ${String(e)}`, 'err');
        return [];
      }
    },
    [ensurePlaybackPrepared, pushToast],
  );

  const pickAndImportMedia = useCallback(
    async (kind: 'all' | 'video' | 'image' = 'all'): Promise<MediaAsset[]> => {
      const paths = await bridge.pickMediaFiles(kind);
      if (paths.length > 0) return importPaths(paths);
      return [];
    },
    [importPaths],
  );

  const removeAsset = useCallback((assetId: string) => {
    dispatch({ type: 'REMOVE_ASSET', assetId });
  }, []);

  const activateVideoAsset = useCallback(
    (assetId: string) => {
      dispatch({ type: 'ACTIVATE_VIDEO_ASSET', assetId });
      ensurePlaybackPrepared(assetId);
    },
    [ensurePlaybackPrepared],
  );

  const appendVideoClip = useCallback(
    (assetId: string) => {
      const asset = stateRef.current.mediaBin.find((a) => a.id === assetId && a.kind === 'video');
      if (!asset) return;
      dispatch({ type: 'APPEND_VIDEO_CLIP', assetId, layerId: makeUid('vid') });
      ensurePlaybackPrepared(assetId);
      pushToast(`Appended "${asset.fileName}" to timeline`, 'ok');
    },
    [ensurePlaybackPrepared, pushToast],
  );

  const addVideoOverlayLayer = useCallback(
    (assetId: string) => {
      const asset = stateRef.current.mediaBin.find((a) => a.id === assetId && a.kind === 'video');
      if (!asset) return;
      dispatch({ type: 'ADD_VIDEO_OVERLAY', assetId, layerId: makeUid('vid') });
      ensurePlaybackPrepared(assetId);
      pushToast(`Added "${asset.fileName}" as video overlay`, 'ok');
    },
    [ensurePlaybackPrepared, pushToast],
  );

  const clearVideoLayer = useCallback(() => {
    dispatch({ type: 'CLEAR_VIDEO_LAYER' });
  }, []);

  const addTextLayer = useCallback((initialText = 'New Text'): TextLayer => {
    const td = resolveEffectiveTextDefaults(settingsRef.current);
    const st = stateRef.current;
    const dur = st.timeline.durationSec;
    const lane = findFreeOverlayLane(st.layers, 0, dur);
    const layer: TextLayer = {
      id: makeUid('txt'),
      type: 'text',
      name: initialText,
      visible: true,
      locked: false,
      opacity: 1,
      startSec: 0,
      endSec: dur,
      trackIndex: lane,
      text: initialText,
      dir: td.direction,
      fontFamily: td.fontFamily,
      fontSize: td.fontSize,
      fontWeight: td.fontWeight,
      italic: td.italic,
      align: td.align,
      lineHeight: td.lineHeight,
      color: td.color,
      strokeEnabled: td.strokeEnabled,
      strokeColor: td.strokeColor,
      strokeWidth: td.strokeWidth,
      shadowEnabled: td.shadowEnabled,
      shadowColor: td.shadowColor,
      shadowBlur: td.shadowBlur,
      shadowX: td.shadowOffsetX,
      shadowY: td.shadowOffsetY,
      bgEnabled: td.bgEnabled,
      bgColor: td.bgColor,
      bgOpacity: td.bgOpacity,
      bgPaddingX: td.bgPaddingX,
      bgPaddingY: td.bgPaddingY,
      bgRadius: td.bgRadius,
      x: CANVAS_SIZE / 2,
      y: CANVAS_SIZE / 2,
      width: 400,
      rotationDeg: 0,
    };
    dispatch({ type: 'ADD_LAYER', layer, select: true });
    dispatch({ type: 'SET_TOOL', tool: 'select' });
    return layer;
  }, []);

  const addShapeLayer = useCallback((shape?: ShapeKind, x = 256, y = 256): ShapeLayer => {
    const st = stateRef.current;
    const kind = shape ?? st.activeShapeKind;
    const dur = st.timeline.durationSec;
    const labelMap: Record<ShapeKind, string> = {
      rect: 'Rectangle',
      'rounded-rect': 'Rounded Box',
      ellipse: 'Circle',
      line: 'Line',
      arrow: 'Arrow',
      star: 'Star',
      badge: 'Badge',
    };
    const isLineLike = kind === 'line' || kind === 'arrow';
    const layer: ShapeLayer = {
      id: makeUid('shp'),
      type: 'shape',
      name: labelMap[kind],
      visible: true,
      locked: false,
      opacity: 1,
      startSec: 0,
      endSec: dur,
      trackIndex: findFreeOverlayLane(st.layers, 0, dur),
      shape: kind,
      x,
      y,
      width: isLineLike ? 200 : 170,
      height: isLineLike ? 40 : 170,
      rotationDeg: 0,
      fillEnabled: !isLineLike,
      fillColor: kind === 'star' || kind === 'badge' ? '#F5B700' : '#D32F2F',
      strokeEnabled: true,
      strokeColor: '#2D2D2D',
      strokeWidth: isLineLike ? 8 : 5,
      dashed: false,
      cornerRadius: kind === 'rounded-rect' ? 24 : 0,
      starPoints: kind === 'badge' ? 12 : 5,
      innerRatio: kind === 'badge' ? 0.78 : 0.46,
    };
    dispatch({ type: 'ADD_LAYER', layer, select: true });
    dispatch({ type: 'SET_TOOL', tool: 'select' });
    return layer;
  }, []);

  const addFreehandLayer = useCallback((points: FreehandPoint[]): FreehandLayer => {
    const st = stateRef.current;
    const dur = st.timeline.durationSec;
    const layer: FreehandLayer = {
      id: makeUid('pen'),
      type: 'freehand',
      name: 'Brush Stroke',
      visible: true,
      locked: false,
      opacity: 1,
      startSec: 0,
      endSec: dur,
      trackIndex: findFreeOverlayLane(st.layers, 0, dur),
      points,
      x: 0,
      y: 0,
      scaleX: 1,
      scaleY: 1,
      rotationDeg: 0,
      strokeColor: st.brushColor,
      strokeWidth: st.brushWidth,
      smoothing: 0.5,
    };
    dispatch({ type: 'ADD_LAYER', layer, select: true });
    return layer;
  }, []);

  const addImageLayerFromAsset = useCallback((asset: MediaAsset): ImageLayer => {
    const st = stateRef.current;
    const dur = st.timeline.durationSec;
    const aspect = asset.width > 0 && asset.height > 0 ? asset.width / asset.height : 1;
    const maxDim = 280;
    const w = aspect >= 1 ? maxDim : Math.round(maxDim * aspect);
    const h = aspect >= 1 ? Math.round(maxDim / aspect) : maxDim;
    const layer: ImageLayer = {
      id: makeUid('img'),
      type: 'image',
      name: asset.fileName.replace(/\.[^.]+$/, ''),
      visible: true,
      locked: false,
      opacity: 1,
      startSec: 0,
      endSec: dur,
      trackIndex: findFreeOverlayLane(st.layers, 0, dur),
      assetId: asset.id,
      srcUrl: asset.srcUrl || asset.thumbUrl || '',
      x: CANVAS_SIZE / 2,
      y: CANVAS_SIZE / 2,
      width: w,
      height: h,
      rotationDeg: 0,
      flipH: false,
      flipV: false,
      cornerRadius: 0,
      circleCrop: false,
      shadowEnabled: false,
    };
    dispatch({ type: 'ADD_LAYER', layer, select: true });
    dispatch({ type: 'SET_TOOL', tool: 'select' });
    return layer;
  }, []);

  const updateLayer = useCallback(
    (layerId: string, patch: Partial<Layer>, recordHistory = true) => {
      dispatch({ type: 'UPDATE_LAYER', layerId, patch, recordHistory });
    },
    [],
  );

  const beginSnapshot = useCallback(() => takeSnapshot(stateRef.current), []);

  const commitSnapshot = useCallback((snapshot: EditorSnapshot) => {
    dispatch({ type: 'COMMIT_HISTORY_SNAPSHOT', snapshot });
  }, []);

  const deleteLayer = useCallback((layerId: string) => {
    dispatch({ type: 'DELETE_LAYER', layerId });
  }, []);

  const duplicateLayer = useCallback((layerId: string) => {
    dispatch({ type: 'DUPLICATE_LAYER', layerId });
  }, []);

  const duplicateLayerAt = useCallback((layerId: string, patch: Partial<Layer> = {}): Layer | null => {
    const st = stateRef.current;
    const orig = st.layers.find((l) => l.id === layerId);
    if (!orig) return null;
    const clone: Layer = {
      ...structuredClone(orig),
      ...patch,
      id: makeUid(orig.type.slice(0, 3)),
      name: patch.name ?? orig.name,
    } as Layer;
    // #16.1: when duplicating an overlay without explicit trackIndex (e.g. Canvas Alt+Drag),
    // automatically pick a non-overlapping free lane so clips never hide on top of each other.
    if (clone.type !== 'video' && patch.trackIndex === undefined) {
      clone.trackIndex = findFreeOverlayLane(st.layers, clone.startSec, clone.endSec);
    }
    dispatch({ type: 'INSERT_LAYER_AFTER', afterLayerId: layerId, layer: clone, select: true });
    return clone;
  }, []);

  const splitLayerAtPlayhead = useCallback(
    (layerId?: string) => {
      const st = stateRef.current;
      const targetId = layerId ?? st.selectedLayerId;
      if (!targetId) return;
      const target = st.layers.find((l) => l.id === targetId);
      if (!target) return;

      const hasVideo = Boolean(st.activeVideoId);
      const multiVid = isMultiVideoLayers(st.layers);
      const relPlayhead =
        hasVideo && !multiVid
          ? (st.timeline.playheadSec - st.timeline.inSec) / Math.max(0.25, st.timeline.speed)
          : st.timeline.playheadSec;

      if (relPlayhead <= target.startSec + 0.05 || relPlayhead >= target.endSec - 0.05) {
        pushToast('Move the playhead inside the clip to split it', 'info');
        return;
      }

      dispatch({
        type: 'SPLIT_LAYER',
        layerId: targetId,
        splitRelSec: relPlayhead,
        secondId: makeUid(target.type.slice(0, 3)),
      });
    },
    [pushToast],
  );

  const copySelectedLayer = useCallback(
    (layerId?: string) => {
      const st = stateRef.current;
      const targetId = layerId ?? st.selectedLayerId;
      if (!targetId) return;
      const target = st.layers.find((l) => l.id === targetId);
      if (!target) return;
      dispatch({ type: 'SET_COPIED_LAYER', layer: structuredClone(target) });
      pushToast(`Copied "${target.name}"`, 'info');
    },
    [pushToast],
  );

  const pasteLayerSmart = useCallback((): Layer | null => {
    const st = stateRef.current;
    const copied = st.copiedLayer;
    if (!copied) return null;

    // #20: ensure referenced video/image asset still exists in mediaBin before pasting
    if (
      (copied.type === 'video' || copied.type === 'image') &&
      !st.mediaBin.some((a) => a.id === copied.assetId)
    ) {
      pushToast('Cannot paste layer: its media file was removed from Media Bin', 'err');
      dispatch({ type: 'SET_COPIED_LAYER', layer: null });
      return null;
    }

    const dur = st.timeline.durationSec;
    const clone = structuredClone(copied);
    clone.id = makeUid(copied.type.slice(0, 3));

    const hasVideo = Boolean(st.activeVideoId);
    const multiVid = isMultiVideoLayers(st.layers);
    const relPlayhead = clamp(
      hasVideo && !multiVid
        ? (st.timeline.playheadSec - st.timeline.inSec) / Math.max(0.25, st.timeline.speed)
        : st.timeline.playheadSec,
      0,
      dur,
    );

    if (clone.type === 'video') {
      const clipLen = Math.max(0.2, copied.endSec - copied.startSec);
      const startSec = clamp(relPlayhead, 0, Math.max(0, dur - 0.1));
      const endSec = clamp(startSec + clipLen, startSec + 0.1, dur);
      clone.startSec = Number(startSec.toFixed(3));
      clone.endSec = Number(endSec.toFixed(3));
      clone.panX = clamp(clone.panX + 16, -CANVAS_SIZE, CANVAS_SIZE);
      clone.panY = clamp(clone.panY + 16, -CANVAS_SIZE, CANVAS_SIZE);
      clone.trackIndex = (copied.trackIndex ?? 0) + 1;
      dispatch({ type: 'INSERT_LAYER_AFTER', afterLayerId: st.selectedLayerId, layer: clone, select: true });
      return clone;
    }

    const overlayList = st.layers.filter((l) => l.type !== 'video');
    const origIdx = overlayList.findIndex((l) => l.id === copied.id);
    const preferredLane = copied.trackIndex ?? (origIdx >= 0 ? origIdx : 0);
    const clipLen = Math.max(0.2, copied.endSec - copied.startSec);
    const isFullDur = copied.startSec <= 0.05 && copied.endSec >= dur - 0.05;

    // 1) Try placing immediately adjacent after copied.endSec on the SAME lane with exact style & position
    const adjStart = Number(copied.endSec.toFixed(3));
    const adjEnd = Number(Math.min(dur, adjStart + clipLen).toFixed(3));
    const adjFitsOnSameLane =
      !isFullDur &&
      adjEnd - adjStart >= 0.1 &&
      !overlayList.some((l, idx) => {
        const lane = getEffectiveTrackIndex(l, idx);
        return lane === preferredLane && rangesOverlap(adjStart, adjEnd, l.startSec, l.endSec);
      });

    if (adjFitsOnSameLane) {
      clone.startSec = adjStart;
      clone.endSec = adjEnd;
      clone.trackIndex = preferredLane;
    } else if (!isFullDur) {
      // 2) Place at playhead on first free lane (keeping exact style & position)
      const pStart = Number(clamp(relPlayhead, 0, Math.max(0, dur - 0.1)).toFixed(3));
      const pEnd = Number(Math.min(dur, pStart + clipLen).toFixed(3));
      clone.startSec = pStart;
      clone.endSec = pEnd;
      clone.trackIndex = findFreeOverlayLane(st.layers, pStart, pEnd, preferredLane);
    } else {
      // 3) Full-duration overlay: paste full duration on first free lane with +16px offset
      clone.startSec = 0;
      clone.endSec = dur;
      clone.trackIndex = findFreeOverlayLane(st.layers, 0, dur);
      if (clone.type === 'freehand') {
        clone.x = clamp(clone.x + 16, -CANVAS_SIZE, CANVAS_SIZE);
        clone.y = clamp(clone.y + 16, -CANVAS_SIZE, CANVAS_SIZE);
      } else if ('x' in clone && 'y' in clone) {
        clone.x = clamp(clone.x + 16, 16, CANVAS_SIZE - 16);
        clone.y = clamp(clone.y + 16, 16, CANVAS_SIZE - 16);
      }
    }

    // Keep clipboard advancing to the newly pasted clip so repeated Ctrl+V chains clips smoothly
    dispatch({ type: 'INSERT_LAYER_AFTER', afterLayerId: st.selectedLayerId, layer: clone, select: true });
    dispatch({ type: 'SET_COPIED_LAYER', layer: structuredClone(clone) });
    return clone;
  }, []);

  const reorderLayers = useCallback((fromIndex: number, toIndex: number) => {
    dispatch({ type: 'REORDER_LAYERS', fromIndex, toIndex });
  }, []);

  const selectLayer = useCallback((layerId: string | null) => {
    dispatch({ type: 'SELECT_LAYER', layerId });
  }, []);

  const setCanvasBg = useCallback((patch: Partial<CanvasBgState>, recordHistory = true) => {
    dispatch({ type: 'SET_CANVAS_BG', patch, recordHistory });
  }, []);

  const setBackdrop = useCallback((previewBackdrop: BackdropMode) => {
    dispatch({ type: 'SET_CANVAS_BG', patch: { previewBackdrop }, recordHistory: false });
  }, []);

  const setTool = useCallback((tool: EditorTool) => {
    dispatch({ type: 'SET_TOOL', tool });
  }, []);

  const setShapeKind = useCallback((shape: ShapeKind) => {
    dispatch({ type: 'SET_SHAPE_KIND', shape });
  }, []);

  const setBrush = useCallback((color?: string, width?: number) => {
    dispatch({ type: 'SET_BRUSH', color, width });
  }, []);

  const setStageView = useCallback(
    (patch: Partial<Pick<EditorState, 'showSafeZone' | 'snapEnabled' | 'canvasZoom'>>) => {
      dispatch({ type: 'SET_STAGE_VIEW', patch });
    },
    [],
  );

  const setPreviewFontFamily = useCallback((fontFamily: string | null) => {
    dispatch({ type: 'SET_PREVIEW_FONT', fontFamily });
  }, []);

  const setTimeline = useCallback((patch: Partial<TimelineState>, recordHistory = false) => {
    dispatch({ type: 'SET_TIMELINE', patch, recordHistory });
  }, []);

  const seekPlayhead = useCallback((sec: number, explicit = true) => {
    dispatch({ type: 'SEEK_PLAYHEAD', sec, explicit });
  }, []);

  const stepFrame = useCallback((deltaFrames: number) => {
    const st = stateRef.current;
    const vid = st.mediaBin.find((a) => a.id === st.activeVideoId) ?? null;
    const fps = vid?.fps && vid.fps > 0 ? vid.fps : 30;
    const maxSec = getTimelineMaxSec(st.layers, vid, st.timeline.durationSec);
    const next = clamp(st.timeline.playheadSec + deltaFrames / fps, 0, Math.max(0, maxSec));
    dispatch({
      type: 'SET_TIMELINE',
      patch: {
        playheadSec: next,
        seekNonce: st.timeline.seekNonce + 1,
        isPlaying: false,
      },
    });
  }, []);

  const setInSec = useCallback((inSec: number, recordHistory = false) => {
    const st = stateRef.current;
    const vid = st.mediaBin.find((a) => a.id === st.activeVideoId);
    const maxIn = vid?.durationSec ? Math.max(0, vid.durationSec - 0.1) : 0;
    const clamped = clamp(inSec, 0, maxIn);
    dispatch({
      type: 'SET_TIMELINE',
      patch: {
        inSec: clamped,
        playheadSec: clamped,
        seekNonce: st.timeline.seekNonce + 1,
      },
      recordHistory,
    });
  }, []);

  const setDurationSec = useCallback((durationSec: number, recordHistory = false) => {
    dispatch({ type: 'SET_DURATION_SEC', durationSec, recordHistory });
  }, []);

  const togglePlayback = useCallback(() => {
    const st = stateRef.current;
    dispatch({
      type: 'SET_TIMELINE',
      patch: { isPlaying: !st.timeline.isPlaying, shuttleRate: 1 },
    });
  }, []);

  const setExportConfig = useCallback((patch: Partial<ExportConfig>) => {
    dispatch({ type: 'SET_EXPORT_CONFIG', patch });
  }, []);

  const startExport = useCallback(async () => {
    const st = stateRef.current;
    const curSettings = settingsRef.current;
    if (st.exportActive || exportBusyRef.current) return;

    const visibleVideos: Array<{ layer: VideoLayer; asset: MediaAsset; zOrder: number }> = [];
    st.layers.forEach((l, idx) => {
      if (l.type === 'video' && l.visible) {
        const asset = st.mediaBin.find((a) => a.id === l.assetId);
        if (asset) visibleVideos.push({ layer: l, asset, zOrder: idx });
      }
    });
    const primaryVid = visibleVideos[0] ?? null;
    const visibleOverlays = st.layers.filter((l) => l.type !== 'video' && l.visible);

    if (visibleVideos.length === 0 && visibleOverlays.length === 0 && st.canvasBg.mode === 'transparent') {
      pushToast('Add a video, text, shape, or image before generating a sticker', 'err');
      return;
    }

    exportBusyRef.current = true;

    const baseName = sanitizeBaseName(
      st.activeProjectName || primaryVid?.asset.fileName || 'transparent_sticker',
    );

    let explicitOutputPath: string | null = null;
    if (curSettings.exportDestination === 'ask') {
      const picked = await bridge.pickSaveStickerPath(`${baseName}_sticker.webm`);
      if (!picked) {
        exportBusyRef.current = false;
        return; // user cancelled save dialog
      }
      explicitOutputPath = picked;
    }

    // #3: Pre-assign jobId and register EXPORT_STARTED BEFORE awaiting bridge.exportSticker
    // so fast-fail backend `export-finished` events can never race ahead of state registration.
    const jobId = `exp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

    try {
      const overlays: ExportOverlaySpec[] = captureRef.current
        ? await captureRef.current.renderTimedOverlays()
        : [];

      const exportVideos: ExportVideoSpec[] = visibleVideos.map(({ layer, asset, zOrder }) => {
        const tlStart = clamp(layer.startSec, 0, st.timeline.durationSec);
        const tlEnd = clamp(layer.endSec, tlStart + 0.05, st.timeline.durationSec);
        return {
          path: asset.path,
          startSec: layer.sourceInSec ?? st.timeline.inSec,
          durationSec: Number((tlEnd - tlStart).toFixed(3)),
          timelineStartSec: tlStart,
          timelineEndSec: tlEnd,
          zOrder,
          speed: layer.speed ?? st.timeline.speed,
          panX: layer.panX,
          panY: layer.panY,
          zoom: layer.zoom,
          rotationDeg: layer.rotationDeg,
          flipH: layer.flipH,
          flipV: layer.flipV,
          opacity: layer.opacity,
          maskKind: layer.maskKind,
          maskRadiusPx: layer.maskRadiusPx,
        };
      });

      const request: ExportStickerRequest = {
        jobId,
        outputPath: explicitOutputPath,
        suggestedName: baseName,
        video: exportVideos.length === 1 ? exportVideos[0] : null,
        videos: exportVideos,
        durationSec: st.timeline.durationSec,
        canvasBg: {
          mode: st.canvasBg.mode,
          color: st.canvasBg.color,
        },
        overlays,
        encoding: {
          mode: st.exportConfig.mode,
          targetMaxBytes: st.exportConfig.targetMaxBytes,
          sweetSpotMinBytes: st.exportConfig.sweetSpotMinBytes,
          longStickerMode: st.exportConfig.longStickerMode,
          patchDurationMs: st.exportConfig.patchDurationMs,
          manualCrf: st.exportConfig.manualCrf,
          manualBitrateKbps: st.exportConfig.manualBitrateKbps,
          manualFps: st.exportConfig.manualFps,
          cpuUsed: st.exportConfig.cpuUsed,
          scalingAlgo: st.exportConfig.scalingAlgo,
          twoPass: st.exportConfig.twoPass,
        },
      };

      exportJobIdRef.current = jobId;
      dispatch({ type: 'EXPORT_STARTED', jobId });
      const ack = await bridge.exportSticker(request);
      if (ack.jobId && ack.jobId !== jobId) {
        exportJobIdRef.current = ack.jobId;
        dispatch({ type: 'EXPORT_STARTED', jobId: ack.jobId });
      }
    } catch (e) {
      exportBusyRef.current = false;
      exportJobIdRef.current = null;
      dispatch({
        type: 'EXPORT_FINISHED',
        ev: { jobId, ok: false, error: String(e) },
      });
      pushToast(`Export failed to start: ${String(e)}`, 'err');
    }
  }, [pushToast]);

  const cancelExport = useCallback(async () => {
    const jobId = exportJobIdRef.current ?? stateRef.current.exportJobId;
    if (!jobId) return;
    try {
      await bridge.cancelExport(jobId);
    } catch (e) {
      pushToast(String(e), 'err');
    }
  }, [pushToast]);

  const undo = useCallback(() => dispatch({ type: 'UNDO' }), []);
  const redo = useCallback(() => dispatch({ type: 'REDO' }), []);

  const newCanvas = useCallback(() => {
    const activeJobId = exportJobIdRef.current ?? stateRef.current.exportJobId;
    if (activeJobId) {
      void bridge.cancelExport(activeJobId);
    }
    exportBusyRef.current = false;
    exportJobIdRef.current = null;
    dispatch({ type: 'NEW_CANVAS', defaultSettings: settingsRef.current });
  }, []);

  const saveCurrentProject = useCallback(
    async (options?: { saveAs?: boolean; name?: string }): Promise<ProjectSummary | null> => {
      const st = stateRef.current;
      const targetId = options?.saveAs ? null : st.activeProjectId;
      const projectName = (options?.name ?? st.activeProjectName).trim() || 'Untitled Sticker';

      const previewPngBase64 = captureRef.current
        ? await captureRef.current.renderProjectPreview()
        : '';

      const assetRefs: ProjectAssetRef[] = st.mediaBin.map((a) => ({
        assetId: a.id,
        fileName: a.fileName,
        relPath: '',
        kind: a.kind,
        width: a.width,
        height: a.height,
        durationSec: a.durationSec,
        fps: a.fps,
        frameCount: a.frameCount,
        codec: a.codec,
        pixFmt: a.pixFmt,
        hasAlpha: a.hasAlpha,
        needsProxy: a.needsProxy ?? null,
        sizeBytes: a.sizeBytes,
      }));

      const assetSources: ProjectAssetSource[] = st.mediaBin.map((a) => ({
        assetId: a.id,
        sourcePath: a.path,
        fileName: a.fileName,
        kind: a.kind,
      }));

      // Strip ephemeral srcUrl from image layers before persisting
      const persistedLayers: Layer[] = st.layers.map((l) =>
        l.type === 'image' ? { ...l, srcUrl: '' } : l,
      );

      const document: ProjectDocument = {
        schemaVersion: 1,
        activeVideoId: st.activeVideoId,
        canvasBg: { ...st.canvasBg },
        layers: persistedLayers,
        timeline: {
          playheadSec: st.timeline.playheadSec,
          inSec: st.timeline.inSec,
          durationSec: st.timeline.durationSec,
          speed: st.timeline.speed,
          showLayerTracks: st.timeline.showLayerTracks,
        },
        exportConfig: { ...st.exportConfig },
        assetRefs,
      };

      const req: SaveProjectRequest = {
        id: targetId,
        name: projectName,
        previewPngBase64,
        document,
        assetSources,
      };

      try {
        const summary = await bridge.saveProject(req);
        dispatch({ type: 'MARK_PROJECT_SAVED', summary });
        pushToast(`Saved project "${summary.name}"`, 'ok');
        return summary;
      } catch (e) {
        pushToast(`Save failed: ${String(e)}`, 'err');
        return null;
      }
    },
    [pushToast],
  );

  const loadSavedProject = useCallback(
    async (id: string) => {
      try {
        const activeJobId = exportJobIdRef.current ?? stateRef.current.exportJobId;
        if (activeJobId) {
          void bridge.cancelExport(activeJobId);
        }
        exportBusyRef.current = false;
        exportJobIdRef.current = null;
        const loaded = await bridge.loadProject(id);
        dispatch({ type: 'LOAD_PROJECT', loaded });
        const videoAssetIds = new Set<string>();
        if (loaded.document.activeVideoId) videoAssetIds.add(loaded.document.activeVideoId);
        for (const l of loaded.document.layers) {
          if (l.type === 'video') videoAssetIds.add(l.assetId);
        }
        for (const vidId of videoAssetIds) {
          ensurePlaybackPrepared(vidId);
        }
        if (loaded.missingAssets && loaded.missingAssets.length > 0) {
          pushToast(
            `Opened "${loaded.summary.name}" (${loaded.missingAssets.length} missing asset file${loaded.missingAssets.length > 1 ? 's' : ''})`,
            'err',
          );
        } else {
          pushToast(`Opened "${loaded.summary.name}"`, 'ok');
        }
      } catch (e) {
        pushToast(`Failed to open project: ${String(e)}`, 'err');
      }
    },
    [ensurePlaybackPrepared, pushToast],
  );

  const syncRenamedProject = useCallback((id: string, name: string) => {
    dispatch({ type: 'SYNC_RENAMED_PROJECT', id, name });
  }, []);

  const syncDeletedProject = useCallback((id: string) => {
    dispatch({ type: 'SYNC_DELETED_PROJECT', id });
  }, []);

  const registerCanvasCapture = useCallback((handlers: CanvasCaptureHandlers | null) => {
    captureRef.current = handlers;
  }, []);

  const value = useMemo<EditorContextValue>(
    () => ({
      state,
      system,
      settings,
      cacheStats,
      fonts,
      fontsLoaded,
      updateInfo,
      taskProgress,
      toasts,
      activeVideoAsset,
      selectedLayer,
      canUndo: state.past.length > 0,
      canRedo: state.future.length > 0,
      pushToast,
      saveSettings,
      resetSettings,
      updateTextDefaults,
      resetTextDefaults,
      clearCache,
      refreshBootstrap,
      refreshFonts,
      importPaths,
      pickAndImportMedia,
      removeAsset,
      activateVideoAsset,
      appendVideoClip,
      addVideoOverlayLayer,
      clearVideoLayer,
      addTextLayer,
      addShapeLayer,
      addFreehandLayer,
      addImageLayerFromAsset,
      updateLayer,
      beginSnapshot,
      commitSnapshot,
      deleteLayer,
      duplicateLayer,
      duplicateLayerAt,
      splitLayerAtPlayhead,
      copySelectedLayer,
      pasteLayerSmart,
      reorderLayers,
      selectLayer,
      setCanvasBg,
      setBackdrop,
      setTool,
      setShapeKind,
      setBrush,
      setStageView,
      setPreviewFontFamily,
      setTimeline,
      seekPlayhead,
      stepFrame,
      setInSec,
      setDurationSec,
      togglePlayback,
      setExportConfig,
      startExport,
      cancelExport,
      exportPreviewOpen,
      setExportPreviewOpen,
      undo,
      redo,
      newCanvas,
      saveCurrentProject,
      loadSavedProject,
      syncRenamedProject,
      syncDeletedProject,
      registerCanvasCapture,
    }),
    [
      state,
      system,
      settings,
      cacheStats,
      fonts,
      fontsLoaded,
      updateInfo,
      taskProgress,
      toasts,
      activeVideoAsset,
      selectedLayer,
      pushToast,
      saveSettings,
      resetSettings,
      updateTextDefaults,
      resetTextDefaults,
      clearCache,
      refreshBootstrap,
      refreshFonts,
      importPaths,
      pickAndImportMedia,
      removeAsset,
      activateVideoAsset,
      appendVideoClip,
      addVideoOverlayLayer,
      clearVideoLayer,
      addTextLayer,
      addShapeLayer,
      addFreehandLayer,
      addImageLayerFromAsset,
      updateLayer,
      beginSnapshot,
      commitSnapshot,
      deleteLayer,
      duplicateLayer,
      duplicateLayerAt,
      splitLayerAtPlayhead,
      copySelectedLayer,
      pasteLayerSmart,
      reorderLayers,
      selectLayer,
      setCanvasBg,
      setBackdrop,
      setTool,
      setShapeKind,
      setBrush,
      setStageView,
      setPreviewFontFamily,
      setTimeline,
      seekPlayhead,
      stepFrame,
      setInSec,
      setDurationSec,
      togglePlayback,
      setExportConfig,
      startExport,
      cancelExport,
      exportPreviewOpen,
      undo,
      redo,
      newCanvas,
      saveCurrentProject,
      loadSavedProject,
      syncRenamedProject,
      syncDeletedProject,
      registerCanvasCapture,
    ],
  );

  return <EditorContext.Provider value={value}>{children}</EditorContext.Provider>;
}

export function useEditor(): EditorContextValue {
  const ctx = useContext(EditorContext);
  if (!ctx) throw new Error('useEditor must be used inside EditorProvider');
  return ctx;
}
