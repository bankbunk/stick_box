export const CANVAS_SIZE = 512;
export const TELEGRAM_MAX_BYTES = 262_144; // 256 KiB hard limit
export const TELEGRAM_SAFE_CAP_BYTES = 261_500; // 255.4 KiB safe target cap
export const TELEGRAM_SWEET_SPOT_MIN_BYTES = 253_952; // 248 KiB lower auto-fit bound
export const LONG_STICKER_PATCH_MS = 420.69;

export type ExportDestination = 'desktop' | 'same_folder' | 'custom' | 'ask';
export type ScalingAlgo = 'lanczos' | 'bicubic' | 'bilinear';
export type ExportMode = 'auto_fit' | 'manual';
export type BackdropMode = 'checker' | 'tg-light' | 'tg-dark';
export type CanvasBgMode = 'transparent' | 'solid';
export type VideoMaskKind = 'none' | 'rounded' | 'circle';
export type TextDirection = 'auto' | 'ltr' | 'rtl';
export type TextAlign = 'left' | 'center' | 'right';
export type ShapeKind =
  | 'rect'
  | 'rounded-rect'
  | 'ellipse'
  | 'line'
  | 'arrow'
  | 'star'
  | 'badge';
export type EditorTool = 'select' | 'pan' | 'text' | 'shape' | 'pen';

/** Persisted default style applied to newly created Text layers. */
export interface TextStyleDefaults {
  fontFamily: string;
  fontWeight: number;
  italic: boolean;
  fontSize: number;
  lineHeight: number;
  color: string;
  align: TextAlign;
  direction: TextDirection;
  strokeEnabled: boolean;
  strokeColor: string;
  strokeWidth: number;
  shadowEnabled: boolean;
  shadowColor: string;
  shadowBlur: number;
  shadowOffsetX: number;
  shadowOffsetY: number;
  bgEnabled: boolean;
  bgColor: string;
  bgOpacity: number;
  bgPaddingX: number;
  bgPaddingY: number;
  bgRadius: number;
}

export const DEFAULT_TEXT_STYLE_DEFAULTS: TextStyleDefaults = {
  fontFamily: 'Segoe UI',
  fontWeight: 700,
  italic: false,
  fontSize: 56,
  lineHeight: 1.2,
  color: '#FFFFFF',
  align: 'center',
  direction: 'auto',
  strokeEnabled: true,
  strokeColor: '#2D2D2D',
  strokeWidth: 5,
  shadowEnabled: true,
  shadowColor: 'rgba(0,0,0,0.55)',
  shadowBlur: 6,
  shadowOffsetX: 2,
  shadowOffsetY: 3,
  bgEnabled: false,
  bgColor: '#2D2D2D',
  bgOpacity: 0.78,
  bgPaddingX: 16,
  bgPaddingY: 8,
  bgRadius: 12,
};

/** Matches Rust `models::AppSettings` (`#[serde(rename_all = "camelCase")]`). */
export interface AppSettings {
  exportDestination: ExportDestination;
  customOutputDir: string | null;
  filenameSuffix?: string;
  maxProxyCacheMb: number;
  maxProxyAgeDays: number;
  targetMaxBytes: number;
  sweetSpotMinBytes: number;
  longStickerMode: boolean;
  patchDurationMs: number;
  defaultCpuUsed: number;
  scalingAlgo: ScalingAlgo;
  lastFontFamily: string;
  lastFontWeight: number;
  lastFontSize: number;
  lastTextColor: string;
  autoCheckUpdates: boolean;
  windowWidth?: number | null;
  windowHeight?: number | null;
  windowMaximized?: boolean;
  leftDockWidth?: number | null;
  rightDockWidth?: number | null;
  textDefaults?: TextStyleDefaults | null;
}

export const DEFAULT_APP_SETTINGS: AppSettings = {
  exportDestination: 'desktop',
  customOutputDir: null,
  maxProxyCacheMb: 1536,
  maxProxyAgeDays: 14,
  targetMaxBytes: TELEGRAM_SAFE_CAP_BYTES,
  sweetSpotMinBytes: TELEGRAM_SWEET_SPOT_MIN_BYTES,
  longStickerMode: true,
  patchDurationMs: LONG_STICKER_PATCH_MS,
  defaultCpuUsed: 2,
  scalingAlgo: 'lanczos',
  lastFontFamily: 'Segoe UI',
  lastFontWeight: 700,
  lastFontSize: 56,
  lastTextColor: '#FFFFFF',
  autoCheckUpdates: true,
  windowWidth: null,
  windowHeight: null,
  windowMaximized: false,
  leftDockWidth: null,
  rightDockWidth: null,
  textDefaults: null,
};

/** Matches Rust `models::SystemProfile`. */
export interface SystemProfile {
  appVersion: string;
  portableMode: boolean;
  dataDir: string;
  exeDir: string;
  cpuName: string;
  logicalCores: number;
  physicalCores: number;
  ffmpegPath: string | null;
  ffprobePath: string | null;
  ffmpegVersion: string | null;
  ffmpegReady: boolean;
}

/** Matches Rust `models::CacheStats`. */
export interface CacheStats {
  proxyBytes: number;
  proxyCount: number;
  thumbBytes: number;
  thumbCount: number;
  tempBytes: number;
  totalBytes: number;
  totalFiles: number;
}

export interface BootstrapPayload {
  system: SystemProfile;
  settings: AppSettings;
  cache: CacheStats;
}

export interface FilmstripInfo {
  spriteUrl: string;
  cols: number;
  rows: number;
  tileW: number;
  tileH: number;
  count: number;
  intervalSec: number;
}

export type ProxyStatus = 'none' | 'building' | 'ready' | 'error';

/** Matches Rust `models::MediaAsset` + UI playback state fields. */
export interface MediaAsset {
  id: string;
  path: string;
  fileName: string;
  kind: 'video' | 'image';
  width: number;
  height: number;
  durationSec: number | null;
  fps: number | null;
  frameCount: number | null;
  codec: string | null;
  pixFmt: string | null;
  avgGopFrames?: number | null;
  needsProxy?: boolean;
  hasAlpha: boolean;
  sizeBytes: number;
  mtimeMs?: number;
  srcUrl: string;
  thumbUrl: string | null;
  proxyUrl: string | null;
  // Frontend-enriched reactive playback fields
  proxyStatus: ProxyStatus;
  proxyProgressPct: number;
  filmstrip: FilmstripInfo | null;
}

export interface PreparePlaybackAck {
  assetId: string;
  status: string;
  proxyUrl: string | null;
  filmstrip: FilmstripInfo | null;
  thumbUrl?: string | null;
}

export interface MediaProxyProgressEvent {
  assetId: string;
  stage: string;
  pct: number;
  proxyUrl?: string | null;
  filmstrip?: FilmstripInfo | null;
  thumbUrl?: string | null;
  error?: string | null;
}

export interface SystemFontInfo {
  family: string;
  hasArabicPersian: boolean;
  weights: number[];
  styles: string[];
}

export interface FontsEnrichedEvent {
  fonts: SystemFontInfo[];
}

/**
 * Canonical 512x512 Layer Models.
 *
 * Video transform coordinate convention (shared 1:1 with canvasRenderer.ts & vp9_encoder.rs):
 *   baseScale = max(512 / videoW, 512 / videoH)
 *   scaledW   = videoW * baseScale * zoom
 *   scaledH   = videoH * baseScale * zoom
 *   center    = (256 + panX, 256 + panY)
 *   topLeft   = (256 + panX - scaledW / 2, 256 + panY - scaledH / 2)
 */
export interface LayerBase {
  id: string;
  name: string;
  visible: boolean;
  locked: boolean;
  opacity: number; // 0..1
  startSec: number; // relative to clip start [0..durationSec]
  endSec: number; // relative to clip start [0..durationSec]
  trackIndex?: number; // shared timeline lane index (0 = first lane)
}

export interface VideoLayer extends LayerBase {
  type: 'video';
  assetId: string;
  sourceInSec?: number; // independent source seek start (defaults to timeline.inSec for primary clip)
  speed?: number; // independent clip speed multiplier (defaults to timeline.speed for primary clip)
  panX: number;
  panY: number;
  zoom: number;
  rotationDeg: number;
  flipH: boolean;
  flipV: boolean;
  maskKind: VideoMaskKind;
  maskRadiusPx: number;
}

export interface TextLayer extends LayerBase {
  type: 'text';
  text: string;
  dir: TextDirection;
  fontFamily: string;
  fontSize: number;
  fontWeight: number;
  italic: boolean;
  align: TextAlign;
  lineHeight: number;
  color: string;
  strokeEnabled: boolean;
  strokeColor: string;
  strokeWidth: number;
  shadowEnabled: boolean;
  shadowColor: string;
  shadowBlur: number;
  shadowX: number;
  shadowY: number;
  bgEnabled: boolean;
  bgColor: string;
  bgOpacity: number;
  bgPaddingX: number;
  bgPaddingY: number;
  bgRadius: number;
  x: number; // center X in 512x512 canvas
  y: number; // center Y in 512x512 canvas
  width: number; // wrap box max width in 512x512 canvas
  rotationDeg: number;
}

export interface ShapeLayer extends LayerBase {
  type: 'shape';
  shape: ShapeKind;
  x: number;
  y: number;
  width: number;
  height: number;
  rotationDeg: number;
  fillEnabled: boolean;
  fillColor: string;
  strokeEnabled: boolean;
  strokeColor: string;
  strokeWidth: number;
  dashed: boolean;
  cornerRadius: number;
  starPoints: number;
  innerRatio: number;
}

export interface FreehandPoint {
  x: number;
  y: number;
}

export interface FreehandLayer extends LayerBase {
  type: 'freehand';
  points: FreehandPoint[];
  x: number;
  y: number;
  scaleX: number;
  scaleY: number;
  rotationDeg: number;
  strokeColor: string;
  strokeWidth: number;
  smoothing: number;
}

export interface ImageLayer extends LayerBase {
  type: 'image';
  assetId: string;
  srcUrl: string;
  x: number;
  y: number;
  width: number;
  height: number;
  rotationDeg: number;
  flipH: boolean;
  flipV: boolean;
  cornerRadius: number;
  circleCrop: boolean;
  shadowEnabled: boolean;
}

export type Layer = VideoLayer | TextLayer | ShapeLayer | FreehandLayer | ImageLayer;

export interface CanvasBgState {
  mode: CanvasBgMode;
  color: string;
  previewBackdrop: BackdropMode;
}

export interface TimelineState {
  playheadSec: number;
  seekNonce: number; // incremented on every explicit user seek (⏮, Home, ruler click/drag, 1f step)
  inSec: number;
  durationSec: number;
  speed: number;
  isPlaying: boolean;
  shuttleRate: number;
  zoom: number;
  showLayerTracks: boolean;
}

export interface ExportConfig {
  mode: ExportMode;
  longStickerMode: boolean;
  targetMaxBytes: number;
  sweetSpotMinBytes: number;
  patchDurationMs: number;
  manualCrf: number;
  manualBitrateKbps: number;
  manualFps: number;
  cpuUsed: number;
  scalingAlgo: ScalingAlgo;
  twoPass: boolean;
}

export const DEFAULT_EXPORT_CONFIG: ExportConfig = {
  mode: 'auto_fit',
  longStickerMode: true,
  targetMaxBytes: TELEGRAM_SAFE_CAP_BYTES,
  sweetSpotMinBytes: TELEGRAM_SWEET_SPOT_MIN_BYTES,
  patchDurationMs: LONG_STICKER_PATCH_MS,
  manualCrf: 30,
  manualBitrateKbps: 680,
  manualFps: 30,
  cpuUsed: 2,
  scalingAlgo: 'lanczos',
  twoPass: true,
};

export interface ExportVideoSpec {
  path: string;
  startSec: number;
  durationSec: number;
  timelineStartSec?: number;
  timelineEndSec?: number | null;
  zOrder?: number;
  speed: number;
  panX: number;
  panY: number;
  zoom: number;
  rotationDeg: number;
  flipH: boolean;
  flipV: boolean;
  opacity: number;
  maskKind: VideoMaskKind;
  maskRadiusPx: number;
}

export interface ExportCanvasBg {
  mode: CanvasBgMode;
  color: string;
}

export interface ExportOverlaySpec {
  pngBase64: string;
  startSec: number;
  endSec: number;
  behindVideo?: boolean;
  zOrder?: number;
}

export interface ExportEncodingConfig {
  mode: ExportMode;
  targetMaxBytes: number;
  sweetSpotMinBytes: number;
  longStickerMode: boolean;
  patchDurationMs: number;
  manualCrf?: number;
  manualBitrateKbps?: number;
  manualFps?: number;
  cpuUsed: number;
  scalingAlgo: ScalingAlgo;
  twoPass: boolean;
}

/** Matches Rust `models::ExportStickerRequest`. */
export interface ExportStickerRequest {
  jobId?: string;
  outputPath?: string | null;
  suggestedName?: string | null;
  video?: ExportVideoSpec | null;
  videos?: ExportVideoSpec[];
  durationSec: number;
  canvasBg: ExportCanvasBg;
  overlays: ExportOverlaySpec[];
  encoding: ExportEncodingConfig;
}

export interface ExportJobAck {
  jobId: string;
}

export interface ExportProgressEvent {
  jobId: string;
  phase: string;
  passNumber: number;
  totalPasses: number;
  attempt: number;
  fps: number;
  bitrateKbps: number;
  pct: number;
  estBytes?: number | null;
  message: string;
}

export interface ExportFinishedEvent {
  jobId: string;
  ok: boolean;
  outputPath?: string | null;
  previewUrl?: string | null;
  sizeBytes?: number | null;
  withinLimit?: boolean | null;
  durationSec?: number | null;
  patchedDurationMs?: number | null;
  actualFps?: number | null;
  hasAlpha?: boolean | null;
  passesRun?: number | null;
  elapsedMs?: number | null;
  cancelled?: boolean | null;
  error?: string | null;
}

export interface ProjectSummary {
  id: string;
  name: string;
  createdAtMs: number;
  updatedAtMs: number;
  previewUrl: string;
  hasVideo: boolean;
  durationSec: number;
  layerCount: number;
  assetCount: number;
  totalAssetsBytes: number;
}

export interface ProjectAssetSource {
  assetId: string;
  sourcePath: string;
  fileName: string;
  kind: 'video' | 'image';
}

export interface ProjectAssetRef {
  assetId: string;
  fileName: string;
  relPath: string;
  kind: 'video' | 'image';
  width: number;
  height: number;
  durationSec?: number | null;
  fps?: number | null;
  frameCount?: number | null;
  codec?: string | null;
  pixFmt?: string | null;
  hasAlpha: boolean;
  needsProxy?: boolean | null;
  sizeBytes: number;
}

export interface ProjectDocument {
  schemaVersion: 1;
  activeVideoId: string | null;
  canvasBg: CanvasBgState;
  layers: Layer[];
  timeline: {
    playheadSec: number;
    inSec: number;
    durationSec: number;
    speed: number;
    showLayerTracks: boolean;
  };
  exportConfig: ExportConfig;
  assetRefs: ProjectAssetRef[];
}

export interface SaveProjectRequest {
  id?: string | null;
  name: string;
  previewPngBase64: string;
  document: ProjectDocument;
  assetSources: ProjectAssetSource[];
}

export interface LoadedProject {
  summary: ProjectSummary;
  document: ProjectDocument;
  mediaAssets: MediaAsset[];
  missingAssets?: string[];
}

/** Matches Rust `models::UpdateInfo`. */
export interface UpdateInfo {
  currentVersion: string;
  latestVersion: string;
  updateAvailable: boolean;
  releaseUrl: string;
  releaseNotes: string;
  assetUrl: string | null;
  assetName: string | null;
  assetSize: number | null;
  sha256: string | null;
}

/** Matches Rust `models::FfmpegUpdateInfo`. */
export interface FfmpegUpdateInfo {
  installedVersion: string | null;
  installedRelease: string | null;
  latestRelease: string;
  updateAvailable: boolean;
  assetName: string;
  assetUrl: string;
  assetSize: number | null;
}

/** Matches Rust `models::FfmpegUpdateResult`. */
export interface FfmpegUpdateResult {
  updated: boolean;
  version: string | null;
  releaseName: string;
  message: string;
}

export interface TaskProgressEvent {
  kind: string;
  pct: number;
  message: string;
}

export interface ClearCacheResult {
  freedBytes: number;
  filesRemoved: number;
}
