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
import { clamp, sanitizeBaseName } from './format';
import {
  CANVAS_SIZE,
  DEFAULT_APP_SETTINGS,
  DEFAULT_EXPORT_CONFIG,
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
    timeline: {
      inSec: state.timeline.inSec,
      durationSec: state.timeline.durationSec,
      speed: state.timeline.speed,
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

function createVideoLayer(asset: MediaAsset, durationSec: number): VideoLayer {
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
    panX: 0,
    panY: 0,
    zoom: 1,
    rotationDeg: 0,
    flipH: false,
    flipV: false,
    maskKind: 'none',
    maskRadiusPx: 48,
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
  | { type: 'REORDER_LAYERS'; fromIndex: number; toIndex: number }
  | { type: 'SELECT_LAYER'; layerId: string | null }
  | { type: 'SET_CANVAS_BG'; patch: Partial<CanvasBgState>; recordHistory?: boolean }
  | { type: 'SET_TOOL'; tool: EditorTool }
  | { type: 'SET_SHAPE_KIND'; shape: ShapeKind }
  | { type: 'SET_BRUSH'; color?: string; width?: number }
  | { type: 'SET_STAGE_VIEW'; patch: Partial<Pick<EditorState, 'showSafeZone' | 'snapEnabled' | 'canvasZoom'>> }
  | { type: 'SET_PREVIEW_FONT'; fontFamily: string | null }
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
      const newlyAdded: MediaAsset[] = [];

      for (const a of action.assets) {
        const key = a.path.toLowerCase();
        if (existingByPath.has(key)) {
          const existing = existingByPath.get(key)!;
          const idx = merged.findIndex((m) => m.id === existing.id);
          if (idx >= 0) merged[idx] = { ...existing, ...a, id: existing.id };
        } else {
          merged.push(a);
          newlyAdded.push(a);
        }
      }

      // CRITICAL REQUIREMENT:
      // If a video is ALREADY active, dropping/importing more videos or images MUST NOT replace it!
      // Only auto-activate the first imported video when NO video is currently active.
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
        const firstVid = newlyAdded.find((a) => a.kind === 'video');
        if (firstVid) {
          historyPart = pushHistory(state, true);
          activeVideoId = firstVid.id;
          const maxDur = state.exportConfig.longStickerMode ? 60 : 3;
          const nextDur = firstVid.durationSec
            ? clamp(Number(firstVid.durationSec.toFixed(3)), 0.5, maxDur)
            : 3.0;
          const vidLayer = createVideoLayer(firstVid, nextDur);
          layers = [vidLayer, ...layers.filter((l) => l.type !== 'video')];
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
      const nextBin = state.mediaBin.filter((a) => a.id !== action.assetId);
      const removedActiveVideo = state.activeVideoId === action.assetId;
      const nextLayers = state.layers.filter((l) => {
        if (l.type === 'video' && l.assetId === action.assetId) return false;
        if (l.type === 'image' && l.assetId === action.assetId) return false;
        return true;
      });
      const hist = pushHistory(state, true);
      return {
        ...state,
        ...hist,
        mediaBin: nextBin,
        activeVideoId: removedActiveVideo ? null : state.activeVideoId,
        layers: nextLayers,
        selectedLayerId: nextLayers.some((l) => l.id === state.selectedLayerId)
          ? state.selectedLayerId
          : null,
        timeline: removedActiveVideo
          ? { ...state.timeline, playheadSec: 0, inSec: 0, isPlaying: false }
          : state.timeline,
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
      const nextLayers = [...state.layers];
      if (existingVidIdx >= 0) {
        nextLayers[existingVidIdx] = newVidLayer;
      } else {
        nextLayers.unshift(newVidLayer);
      }
      return {
        ...state,
        ...hist,
        activeVideoId: asset.id,
        layers: nextLayers,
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
        timeline: { ...state.timeline, playheadSec: 0, inSec: 0, isPlaying: false },
      };
    }

    case 'PATCH_MEDIA_ASSET': {
      return {
        ...state,
        mediaBin: state.mediaBin.map((a) =>
          a.id === action.assetId ? { ...a, ...action.patch } : a,
        ),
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
      const hist = pushHistory(state, true);
      const nextLayers = state.layers.filter((l) => l.id !== action.layerId);
      const clearedVideo = target.type === 'video';
      return {
        ...state,
        ...hist,
        activeVideoId: clearedVideo ? null : state.activeVideoId,
        layers: nextLayers,
        selectedLayerId: state.selectedLayerId === action.layerId ? null : state.selectedLayerId,
        timeline: clearedVideo
          ? { ...state.timeline, playheadSec: 0, inSec: 0, isPlaying: false }
          : state.timeline,
      };
    }

    case 'DUPLICATE_LAYER': {
      const idx = state.layers.findIndex((l) => l.id === action.layerId);
      if (idx < 0) return state;
      const orig = state.layers[idx];
      if (orig.type === 'video') return state; // single active video track
      const hist = pushHistory(state, true);
      const clone = structuredClone(orig);
      clone.id = makeUid(orig.type.slice(0, 3));
      clone.name = `${orig.name} Copy`;
      if (clone.type === 'freehand') {
        clone.x = clamp(clone.x + 16, -CANVAS_SIZE, CANVAS_SIZE);
        clone.y = clamp(clone.y + 16, -CANVAS_SIZE, CANVAS_SIZE);
      } else if ('x' in clone && 'y' in clone) {
        clone.x = clamp(clone.x + 16, 16, CANVAS_SIZE - 16);
        clone.y = clamp(clone.y + 16, 16, CANVAS_SIZE - 16);
      }
      const nextLayers = [...state.layers];
      nextLayers.splice(idx + 1, 0, clone);
      return {
        ...state,
        ...hist,
        layers: nextLayers,
        selectedLayerId: clone.id,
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

    case 'SET_TIMELINE': {
      const hist = action.recordHistory ? pushHistory(state, true) : null;
      const merged: TimelineState = { ...state.timeline, ...action.patch };
      const vid = state.mediaBin.find((a) => a.id === state.activeVideoId);
      const vidDur = vid?.durationSec ?? 0;
      let nextLayers = state.layers;

      if (vidDur > 0 && (action.patch.inSec !== undefined || action.patch.speed !== undefined)) {
        const speed = clamp(merged.speed, 0.25, 8.0);
        merged.speed = speed;
        merged.inSec = clamp(merged.inSec, 0, Math.max(0, vidDur - 0.05));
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
      const vid = state.mediaBin.find((a) => a.id === state.activeVideoId);
      const vidDur = vid?.durationSec ?? 0;
      const maxModeDur = state.exportConfig.longStickerMode ? 60.0 : 3.0;
      const maxPlayable =
        vidDur > 0
          ? Math.max(0.5, (vidDur - state.timeline.inSec) / Math.max(0.25, state.timeline.speed))
          : maxModeDur;
      const maxDur = Math.min(maxModeDur, maxPlayable);
      const nextDur = clamp(Number(action.durationSec.toFixed(3)), 0.5, maxDur);
      const prevDur = state.timeline.durationSec;
      const hist = action.recordHistory ? pushHistory(state, true) : null;
      // Keep full-clip overlay layers synchronized with the new sticker duration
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
      if (!nextCfg.longStickerMode && state.timeline.durationSec > 3.0) {
        nextTimeline = { ...state.timeline, durationSec: 3.0 };
        nextLayers = state.layers.map((l) => ({
          ...l,
          startSec: clamp(l.startSec, 0, 2.95),
          endSec: clamp(l.endSec, 0.05, 3.0),
        })) as Layer[];
      }
      return {
        ...state,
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
      return {
        ...state,
        mediaBin: prev.mediaBin.map((a) => {
          const live = state.mediaBin.find((m) => m.id === a.id);
          return live ? { ...a, proxyStatus: live.proxyStatus, proxyProgressPct: live.proxyProgressPct, proxyUrl: live.proxyUrl ?? a.proxyUrl, filmstrip: live.filmstrip ?? a.filmstrip } : { ...a };
        }),
        activeVideoId: prev.activeVideoId,
        canvasBg: { ...prev.canvasBg },
        layers: structuredClone(prev.layers),
        selectedLayerId: prev.layers.some((l) => l.id === state.selectedLayerId)
          ? state.selectedLayerId
          : null,
        timeline: {
          ...state.timeline,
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
      return {
        ...state,
        mediaBin: next.mediaBin.map((a) => {
          const live = state.mediaBin.find((m) => m.id === a.id);
          return live ? { ...a, proxyStatus: live.proxyStatus, proxyProgressPct: live.proxyProgressPct, proxyUrl: live.proxyUrl ?? a.proxyUrl, filmstrip: live.filmstrip ?? a.filmstrip } : { ...a };
        }),
        activeVideoId: next.activeVideoId,
        canvasBg: { ...next.canvasBg },
        layers: structuredClone(next.layers),
        selectedLayerId: next.layers.some((l) => l.id === state.selectedLayerId)
          ? state.selectedLayerId
          : null,
        timeline: {
          ...state.timeline,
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
      // Re-hydrate live CORS-safe srcUrl on ImageLayers from loaded MediaAssets
      const hydratedLayers: Layer[] = document.layers.map((l) => {
        if (l.type === 'image') {
          const asset = assetById.get(l.assetId);
          return {
            ...l,
            srcUrl: asset?.srcUrl || asset?.thumbUrl || l.srcUrl || '',
          };
        }
        return l;
      });
      return {
        ...createInitialState(),
        mediaBin: mediaAssets,
        activeVideoId: document.activeVideoId,
        canvasBg: { ...document.canvasBg },
        layers: hydratedLayers,
        selectedLayerId: hydratedLayers.length > 0 ? hydratedLayers[hydratedLayers.length - 1].id : null,
        timeline: {
          playheadSec: document.timeline.playheadSec,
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
  clearCache: () => Promise<void>;
  refreshBootstrap: () => Promise<void>;
  refreshFonts: (force?: boolean) => Promise<void>;

  // Media bin
  importPaths: (paths: string[]) => Promise<MediaAsset[]>;
  pickAndImportMedia: (kind?: 'all' | 'video' | 'image') => Promise<MediaAsset[]>;
  removeAsset: (assetId: string) => void;
  activateVideoAsset: (assetId: string) => void;
  clearVideoLayer: () => void;

  // Layers
  addTextLayer: (initialText?: string) => TextLayer;
  addShapeLayer: (shape?: ShapeKind, x?: number, y?: number) => ShapeLayer;
  addFreehandLayer: (points: FreehandPoint[]) => FreehandLayer;
  addImageLayerFromAsset: (asset: MediaAsset) => ImageLayer;
  updateLayer: (layerId: string, patch: Partial<Layer>, recordHistory?: boolean) => void;
  beginSnapshot: () => EditorSnapshot;
  commitSnapshot: (snapshot: EditorSnapshot) => void;
  deleteLayer: (layerId: string) => void;
  duplicateLayer: (layerId: string) => void;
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
  seekPlayhead: (sec: number) => void;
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
          },
        });
      })
      .then((u) => unlisteners.push(u));

    bridge
      .onExportProgress((ev) => {
        if (!mounted) return;
        dispatch({ type: 'EXPORT_PROGRESS', ev });
      })
      .then((u) => unlisteners.push(u));

    bridge
      .onExportFinished((ev) => {
        if (!mounted) return;
        const activeJobId = stateRef.current.exportJobId;
        if (activeJobId === null || ev.jobId !== activeJobId) return;
        exportBusyRef.current = false;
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

  const clearVideoLayer = useCallback(() => {
    dispatch({ type: 'CLEAR_VIDEO_LAYER' });
  }, []);

  const addTextLayer = useCallback((initialText = 'New Text'): TextLayer => {
    const s = settingsRef.current;
    const dur = stateRef.current.timeline.durationSec;
    const layer: TextLayer = {
      id: makeUid('txt'),
      type: 'text',
      name: initialText,
      visible: true,
      locked: false,
      opacity: 1,
      startSec: 0,
      endSec: dur,
      text: initialText,
      dir: 'auto',
      fontFamily: s.lastFontFamily || 'Segoe UI',
      fontSize: s.lastFontSize || 56,
      fontWeight: s.lastFontWeight || 700,
      italic: false,
      align: 'center',
      lineHeight: 1.2,
      color: s.lastTextColor || '#FFFFFF',
      strokeEnabled: true,
      strokeColor: '#2D2D2D',
      strokeWidth: 5,
      shadowEnabled: true,
      shadowColor: 'rgba(0,0,0,0.55)',
      shadowBlur: 6,
      shadowX: 2,
      shadowY: 3,
      bgEnabled: false,
      bgColor: '#2D2D2D',
      bgOpacity: 0.78,
      bgPaddingX: 16,
      bgPaddingY: 8,
      bgRadius: 12,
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
    const kind = shape ?? stateRef.current.activeShapeKind;
    const dur = stateRef.current.timeline.durationSec;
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
    const layer: FreehandLayer = {
      id: makeUid('pen'),
      type: 'freehand',
      name: 'Brush Stroke',
      visible: true,
      locked: false,
      opacity: 1,
      startSec: 0,
      endSec: st.timeline.durationSec,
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
    const dur = stateRef.current.timeline.durationSec;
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

  const seekPlayhead = useCallback((sec: number) => {
    const st = stateRef.current;
    const vid = st.mediaBin.find((a) => a.id === st.activeVideoId);
    const maxSec = vid?.durationSec ?? st.timeline.durationSec;
    dispatch({
      type: 'SET_TIMELINE',
      patch: { playheadSec: clamp(sec, 0, Math.max(0, maxSec)) },
    });
  }, []);

  const stepFrame = useCallback((deltaFrames: number) => {
    const st = stateRef.current;
    const vid = st.mediaBin.find((a) => a.id === st.activeVideoId);
    const fps = vid?.fps && vid.fps > 0 ? vid.fps : 30;
    const maxSec = vid?.durationSec ?? st.timeline.durationSec;
    const next = clamp(st.timeline.playheadSec + deltaFrames / fps, 0, Math.max(0, maxSec));
    dispatch({
      type: 'SET_TIMELINE',
      patch: { playheadSec: next, isPlaying: false },
    });
  }, []);

  const setInSec = useCallback((inSec: number, recordHistory = false) => {
    const st = stateRef.current;
    const vid = st.mediaBin.find((a) => a.id === st.activeVideoId);
    const maxIn = vid?.durationSec ? Math.max(0, vid.durationSec - 0.1) : 0;
    const clamped = clamp(inSec, 0, maxIn);
    dispatch({
      type: 'SET_TIMELINE',
      patch: { inSec: clamped, playheadSec: clamped },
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

    const vidLayer = st.layers.find((l): l is VideoLayer => l.type === 'video' && l.visible);
    const vidAsset = vidLayer ? st.mediaBin.find((a) => a.id === vidLayer.assetId) : null;
    const visibleOverlays = st.layers.filter((l) => l.type !== 'video' && l.visible);

    if (!vidAsset && visibleOverlays.length === 0 && st.canvasBg.mode === 'transparent') {
      pushToast('Add a video, text, shape, or image before generating a sticker', 'err');
      return;
    }

    exportBusyRef.current = true;

    const baseName = sanitizeBaseName(
      st.activeProjectName || vidAsset?.fileName || 'transparent_sticker',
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

    try {
      const overlays: ExportOverlaySpec[] = captureRef.current
        ? await captureRef.current.renderTimedOverlays()
        : [];

      const request: ExportStickerRequest = {
        outputPath: explicitOutputPath,
        suggestedName: baseName,
        video:
          vidLayer && vidAsset
            ? {
                path: vidAsset.path,
                startSec: st.timeline.inSec,
                durationSec: st.timeline.durationSec,
                speed: st.timeline.speed,
                panX: vidLayer.panX,
                panY: vidLayer.panY,
                zoom: vidLayer.zoom,
                rotationDeg: vidLayer.rotationDeg,
                flipH: vidLayer.flipH,
                flipV: vidLayer.flipV,
                opacity: vidLayer.opacity,
                maskKind: vidLayer.maskKind,
                maskRadiusPx: vidLayer.maskRadiusPx,
              }
            : null,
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

      const ack = await bridge.exportSticker(request);
      dispatch({ type: 'EXPORT_STARTED', jobId: ack.jobId });
    } catch (e) {
      exportBusyRef.current = false;
      pushToast(`Export failed to start: ${String(e)}`, 'err');
    }
  }, [pushToast]);

  const cancelExport = useCallback(async () => {
    const jobId = stateRef.current.exportJobId;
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
    const activeJobId = stateRef.current.exportJobId;
    if (activeJobId) {
      void bridge.cancelExport(activeJobId);
    }
    exportBusyRef.current = false;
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
        const activeJobId = stateRef.current.exportJobId;
        if (activeJobId) {
          void bridge.cancelExport(activeJobId);
        }
        exportBusyRef.current = false;
        const loaded = await bridge.loadProject(id);
        dispatch({ type: 'LOAD_PROJECT', loaded });
        if (loaded.document.activeVideoId) {
          ensurePlaybackPrepared(loaded.document.activeVideoId);
        }
        pushToast(`Opened "${loaded.summary.name}"`, 'ok');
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
      clearCache,
      refreshBootstrap,
      refreshFonts,
      importPaths,
      pickAndImportMedia,
      removeAsset,
      activateVideoAsset,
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
      clearCache,
      refreshBootstrap,
      refreshFonts,
      importPaths,
      pickAndImportMedia,
      removeAsset,
      activateVideoAsset,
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
