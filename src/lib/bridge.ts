import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { open as dialogOpen, save as dialogSave } from '@tauri-apps/plugin-dialog';

import {
  DEFAULT_APP_SETTINGS,
  DEFAULT_TEXT_STYLE_DEFAULTS,
  type AppSettings,
  type BootstrapPayload,
  type ClearCacheResult,
  type ExportFinishedEvent,
  type ExportJobAck,
  type ExportProgressEvent,
  type ExportStickerRequest,
  type FfmpegUpdateInfo,
  type FfmpegUpdateResult,
  type FontsEnrichedEvent,
  type LoadedProject,
  type MediaAsset,
  type MediaProxyProgressEvent,
  type PreparePlaybackAck,
  type ProjectSummary,
  type SaveProjectRequest,
  type SystemFontInfo,
  type TaskProgressEvent,
  type TextStyleDefaults,
  type UpdateInfo,
} from '../types';

export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

export function normalizeMediaAsset(raw: Partial<MediaAsset> & Pick<MediaAsset, 'id' | 'path' | 'fileName' | 'kind'>): MediaAsset {
  const isVideo = raw.kind === 'video';
  const hasProxy = Boolean(raw.proxyUrl);
  const proxyStatus =
    raw.proxyStatus ??
    (!isVideo ? 'none' : hasProxy || raw.needsProxy === false ? 'ready' : 'none');

  return {
    id: raw.id,
    path: raw.path,
    fileName: raw.fileName,
    kind: raw.kind,
    width: raw.width ?? 512,
    height: raw.height ?? 512,
    durationSec: raw.durationSec ?? null,
    fps: raw.fps ?? null,
    frameCount: raw.frameCount ?? null,
    codec: raw.codec ?? null,
    pixFmt: raw.pixFmt ?? null,
    avgGopFrames: raw.avgGopFrames ?? null,
    needsProxy: raw.needsProxy ?? isVideo,
    hasAlpha: raw.hasAlpha ?? false,
    sizeBytes: raw.sizeBytes ?? 0,
    mtimeMs: raw.mtimeMs ?? 0,
    srcUrl: raw.srcUrl ?? '',
    thumbUrl: raw.thumbUrl ?? null,
    proxyUrl: raw.proxyUrl ?? null,
    proxyStatus,
    proxyProgressPct: raw.proxyProgressPct ?? (proxyStatus === 'ready' ? 100 : 0),
    filmstrip: raw.filmstrip ?? null,
  };
}

// ---------------------------------------------------------------------------
// Clean browser-preview mock fallback (for Vite dev / Chromium UI verification)
// ---------------------------------------------------------------------------
let mockSettings: AppSettings = { ...DEFAULT_APP_SETTINGS };
const mockExportProgressListeners = new Set<(ev: ExportProgressEvent) => void>();
const mockExportFinishedListeners = new Set<(ev: ExportFinishedEvent) => void>();
let mockProjects: Array<{ summary: ProjectSummary; req: SaveProjectRequest }> = [];

const MOCK_FONTS: SystemFontInfo[] = [
  { family: 'Segoe UI', hasArabicPersian: true, weights: [400, 600, 700, 800], styles: ['Regular', 'Bold'] },
  { family: 'Tahoma', hasArabicPersian: true, weights: [400, 700], styles: ['Regular', 'Bold'] },
  { family: 'Arial', hasArabicPersian: true, weights: [400, 700, 900], styles: ['Regular', 'Bold', 'Black'] },
  { family: 'Vazirmatn', hasArabicPersian: true, weights: [400, 500, 700, 900], styles: ['Regular', 'Bold'] },
  { family: 'Borna', hasArabicPersian: true, weights: [400, 700], styles: ['Regular', 'Bold'] },
  { family: 'Impact', hasArabicPersian: false, weights: [400, 700], styles: ['Regular'] },
  { family: 'Georgia', hasArabicPersian: false, weights: [400, 700], styles: ['Regular', 'Bold'] },
  { family: 'Cascadia Mono', hasArabicPersian: false, weights: [400, 700], styles: ['Regular', 'Bold'] },
  { family: 'Comic Sans MS', hasArabicPersian: false, weights: [400, 700], styles: ['Regular', 'Bold'] },
  { family: 'Times New Roman', hasArabicPersian: true, weights: [400, 700], styles: ['Regular', 'Bold'] },
];

function makeMockBootstrap(): BootstrapPayload {
  return {
    system: {
      appVersion: '0.1.0',
      portableMode: true,
      dataDir: 'D:\\StickBox',
      exeDir: 'D:\\StickBox',
      cpuName: 'Intel Core i5-10400F',
      logicalCores: 12,
      physicalCores: 6,
      ffmpegPath: 'C:\\ffmpeg\\bin\\ffmpeg.exe',
      ffprobePath: 'C:\\ffmpeg\\bin\\ffprobe.exe',
      ffmpegVersion: '8.0-full_build',
      ffmpegReady: true,
    },
    settings: { ...mockSettings },
    cache: {
      proxyBytes: 22_000_000,
      proxyCount: 2,
      thumbBytes: 2_100_000,
      thumbCount: 4,
      tempBytes: 400_000,
      totalBytes: 24_500_000,
      totalFiles: 7,
    },
  };
}

function makeMockThumbDataUrl(label: string, accent = '#D32F2F'): string {
  const safe = label.slice(0, 18).replace(/[<>&'"]/g, '');
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='160' height='96' viewBox='0 0 160 96'><rect width='160' height='96' fill='#E8E4D9'/><rect x='6' y='6' width='148' height='84' rx='4' fill='#F3F0E8' stroke='#2D2D2D' stroke-width='2'/><circle cx='30' cy='48' r='12' fill='${accent}'/><text x='50' y='52' font-family='Segoe UI,sans-serif' font-size='11' font-weight='700' fill='#2D2D2D'>${safe}</text></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

export function sanitizeTextStyleDefaults(
  raw?: Partial<TextStyleDefaults> | null,
): TextStyleDefaults | null {
  if (!raw || typeof raw !== 'object') return null;
  return {
    fontFamily: typeof raw.fontFamily === 'string' && raw.fontFamily.trim()
      ? raw.fontFamily
      : DEFAULT_TEXT_STYLE_DEFAULTS.fontFamily,
    fontWeight: Number.isFinite(raw.fontWeight) ? Number(raw.fontWeight) : DEFAULT_TEXT_STYLE_DEFAULTS.fontWeight,
    italic: typeof raw.italic === 'boolean' ? raw.italic : DEFAULT_TEXT_STYLE_DEFAULTS.italic,
    fontSize: Number.isFinite(raw.fontSize) ? Number(raw.fontSize) : DEFAULT_TEXT_STYLE_DEFAULTS.fontSize,
    lineHeight: Number.isFinite(raw.lineHeight) ? Number(raw.lineHeight) : DEFAULT_TEXT_STYLE_DEFAULTS.lineHeight,
    color: typeof raw.color === 'string' && raw.color ? raw.color : DEFAULT_TEXT_STYLE_DEFAULTS.color,
    align: raw.align === 'left' || raw.align === 'right' || raw.align === 'center'
      ? raw.align
      : DEFAULT_TEXT_STYLE_DEFAULTS.align,
    direction: raw.direction === 'ltr' || raw.direction === 'rtl' || raw.direction === 'auto'
      ? raw.direction
      : DEFAULT_TEXT_STYLE_DEFAULTS.direction,
    strokeEnabled: typeof raw.strokeEnabled === 'boolean'
      ? raw.strokeEnabled
      : DEFAULT_TEXT_STYLE_DEFAULTS.strokeEnabled,
    strokeColor: typeof raw.strokeColor === 'string' && raw.strokeColor
      ? raw.strokeColor
      : DEFAULT_TEXT_STYLE_DEFAULTS.strokeColor,
    strokeWidth: Number.isFinite(raw.strokeWidth)
      ? Number(raw.strokeWidth)
      : DEFAULT_TEXT_STYLE_DEFAULTS.strokeWidth,
    shadowEnabled: typeof raw.shadowEnabled === 'boolean'
      ? raw.shadowEnabled
      : DEFAULT_TEXT_STYLE_DEFAULTS.shadowEnabled,
    shadowColor: typeof raw.shadowColor === 'string' && raw.shadowColor
      ? raw.shadowColor
      : DEFAULT_TEXT_STYLE_DEFAULTS.shadowColor,
    shadowBlur: Number.isFinite(raw.shadowBlur)
      ? Number(raw.shadowBlur)
      : DEFAULT_TEXT_STYLE_DEFAULTS.shadowBlur,
    shadowOffsetX: Number.isFinite(raw.shadowOffsetX)
      ? Number(raw.shadowOffsetX)
      : DEFAULT_TEXT_STYLE_DEFAULTS.shadowOffsetX,
    shadowOffsetY: Number.isFinite(raw.shadowOffsetY)
      ? Number(raw.shadowOffsetY)
      : DEFAULT_TEXT_STYLE_DEFAULTS.shadowOffsetY,
    bgEnabled: typeof raw.bgEnabled === 'boolean' ? raw.bgEnabled : DEFAULT_TEXT_STYLE_DEFAULTS.bgEnabled,
    bgColor: typeof raw.bgColor === 'string' && raw.bgColor ? raw.bgColor : DEFAULT_TEXT_STYLE_DEFAULTS.bgColor,
    bgOpacity: Number.isFinite(raw.bgOpacity) ? Number(raw.bgOpacity) : DEFAULT_TEXT_STYLE_DEFAULTS.bgOpacity,
    bgPaddingX: Number.isFinite(raw.bgPaddingX) ? Number(raw.bgPaddingX) : DEFAULT_TEXT_STYLE_DEFAULTS.bgPaddingX,
    bgPaddingY: Number.isFinite(raw.bgPaddingY) ? Number(raw.bgPaddingY) : DEFAULT_TEXT_STYLE_DEFAULTS.bgPaddingY,
    bgRadius: Number.isFinite(raw.bgRadius) ? Number(raw.bgRadius) : DEFAULT_TEXT_STYLE_DEFAULTS.bgRadius,
  };
}

export function sanitizeAppSettings(raw?: Partial<AppSettings> | null): AppSettings {
  const s = raw ?? {};
  const customDir =
    typeof s.customOutputDir === 'string' && s.customOutputDir.trim().length > 0
      ? s.customOutputDir.trim()
      : null;
  return {
    exportDestination: s.exportDestination ?? DEFAULT_APP_SETTINGS.exportDestination,
    customOutputDir: customDir,
    ...(typeof s.filenameSuffix === 'string' ? { filenameSuffix: s.filenameSuffix } : {}),
    maxProxyCacheMb: s.maxProxyCacheMb ?? DEFAULT_APP_SETTINGS.maxProxyCacheMb,
    maxProxyAgeDays: s.maxProxyAgeDays ?? DEFAULT_APP_SETTINGS.maxProxyAgeDays,
    targetMaxBytes: s.targetMaxBytes ?? DEFAULT_APP_SETTINGS.targetMaxBytes,
    sweetSpotMinBytes: s.sweetSpotMinBytes ?? DEFAULT_APP_SETTINGS.sweetSpotMinBytes,
    longStickerMode: s.longStickerMode ?? DEFAULT_APP_SETTINGS.longStickerMode,
    patchDurationMs: s.patchDurationMs ?? DEFAULT_APP_SETTINGS.patchDurationMs,
    defaultCpuUsed: s.defaultCpuUsed ?? DEFAULT_APP_SETTINGS.defaultCpuUsed,
    scalingAlgo: s.scalingAlgo ?? DEFAULT_APP_SETTINGS.scalingAlgo,
    lastFontFamily: s.lastFontFamily ?? DEFAULT_APP_SETTINGS.lastFontFamily,
    lastFontWeight: s.lastFontWeight ?? DEFAULT_APP_SETTINGS.lastFontWeight,
    lastFontSize: s.lastFontSize ?? DEFAULT_APP_SETTINGS.lastFontSize,
    lastTextColor: s.lastTextColor ?? DEFAULT_APP_SETTINGS.lastTextColor,
    autoCheckUpdates: s.autoCheckUpdates ?? DEFAULT_APP_SETTINGS.autoCheckUpdates,
    windowWidth: typeof s.windowWidth === 'number' && s.windowWidth >= 800 ? Math.round(s.windowWidth) : null,
    windowHeight: typeof s.windowHeight === 'number' && s.windowHeight >= 600 ? Math.round(s.windowHeight) : null,
    windowMaximized: Boolean(s.windowMaximized),
    leftDockWidth:
      typeof s.leftDockWidth === 'number' && s.leftDockWidth >= 220 ? Math.round(s.leftDockWidth) : null,
    rightDockWidth:
      typeof s.rightDockWidth === 'number' && s.rightDockWidth >= 240 ? Math.round(s.rightDockWidth) : null,
    textDefaults: sanitizeTextStyleDefaults(s.textDefaults),
  };
}

export const bridge = {
  async getBootstrap(): Promise<BootstrapPayload> {
    if (!isTauriRuntime()) return structuredClone(makeMockBootstrap());
    const boot = await invoke<BootstrapPayload>('get_bootstrap');
    return {
      ...boot,
      settings: sanitizeAppSettings(boot.settings),
    };
  },

  async updateSettings(settings: AppSettings): Promise<AppSettings> {
    const clean = sanitizeAppSettings(settings);
    if (!isTauriRuntime()) {
      mockSettings = { ...clean };
      return { ...mockSettings };
    }
    const saved = await invoke<AppSettings>('update_settings', { settings: clean });
    return sanitizeAppSettings(saved);
  },

  async resetSettings(): Promise<AppSettings> {
    if (!isTauriRuntime()) {
      mockSettings = { ...DEFAULT_APP_SETTINGS };
      return { ...mockSettings };
    }
    const saved = await invoke<AppSettings>('reset_settings');
    return sanitizeAppSettings(saved);
  },

  async importMedia(paths: string[]): Promise<MediaAsset[]> {
    if (!isTauriRuntime()) {
      return paths.map((p, idx) => {
        const fileName = p.split(/[\\/]/).pop() || `clip_${idx + 1}.mp4`;
        const isImg = /\.(png|jpe?g|webp|gif|bmp)$/i.test(fileName);
        return normalizeMediaAsset({
          id: `ast_${Date.now()}_${idx}`,
          path: p,
          fileName,
          kind: isImg ? 'image' : 'video',
          width: isImg ? 512 : 608,
          height: isImg ? 512 : 1080,
          durationSec: isImg ? null : 18.5,
          fps: isImg ? null : 30,
          frameCount: isImg ? null : 555,
          codec: isImg ? 'png' : 'h264',
          pixFmt: isImg ? 'rgba' : 'yuv420p',
          hasAlpha: isImg,
          sizeBytes: isImg ? 84_000 : 4_900_000,
          thumbUrl: makeMockThumbDataUrl(fileName),
          srcUrl: isImg ? makeMockThumbDataUrl(fileName, '#1976D2') : '',
          proxyStatus: isImg ? 'none' : 'ready',
          proxyProgressPct: 100,
        });
      });
    }
    const raw = await invoke<MediaAsset[]>('import_media', { paths });
    return raw.map((a) => normalizeMediaAsset(a));
  },

  async prepareVideoPlayback(assetId: string): Promise<PreparePlaybackAck> {
    if (!isTauriRuntime()) {
      return { assetId, status: 'ready', proxyUrl: null, filmstrip: null };
    }
    return invoke<PreparePlaybackAck>('prepare_video_playback', { assetId });
  },

  async extractExactFrame(assetId: string, timeSec: number): Promise<string> {
    if (!isTauriRuntime()) {
      return makeMockThumbDataUrl(`F @ ${timeSec.toFixed(2)}s`);
    }
    return invoke<string>('extract_exact_frame', { assetId, timeSec });
  },

  async listSystemFonts(forceRefresh = false): Promise<SystemFontInfo[]> {
    if (!isTauriRuntime()) return structuredClone(MOCK_FONTS);
    return invoke<SystemFontInfo[]>('list_system_fonts', { forceRefresh });
  },

  async exportSticker(request: ExportStickerRequest): Promise<ExportJobAck> {
    if (!isTauriRuntime()) {
      const jobId = request.jobId || `job_mock_${Date.now()}`;
      window.setTimeout(() => {
        for (const cb of mockExportProgressListeners) {
          cb({
            jobId,
            phase: 'pass1',
            passNumber: 1,
            totalPasses: 2,
            attempt: 1,
            fps: 30,
            bitrateKbps: 660,
            pct: 42,
            estBytes: 251_000,
            message: 'Pass 1/2 — analyzing scene complexity…',
          });
        }
      }, 250);
      window.setTimeout(() => {
        for (const cb of mockExportProgressListeners) {
          cb({
            jobId,
            phase: 'pass2',
            passNumber: 2,
            totalPasses: 2,
            attempt: 1,
            fps: 30,
            bitrateKbps: 668,
            pct: 88,
            estBytes: 257_400,
            message: 'Pass 2/2 — fitting 255.4 KiB target…',
          });
        }
      }, 650);
      window.setTimeout(() => {
        for (const cb of mockExportFinishedListeners) {
          cb({
            jobId,
            ok: true,
            outputPath: `C:\\Users\\Admin\\Desktop\\${request.suggestedName || 'sticker'}_sticker.webm`,
            previewUrl: null,
            sizeBytes: 257_400,
            withinLimit: true,
            durationSec: request.durationSec,
            patchedDurationMs:
              request.encoding.longStickerMode && request.durationSec > 3
                ? request.encoding.patchDurationMs
                : null,
            actualFps: 30,
            hasAlpha: request.canvasBg.mode === 'transparent',
            passesRun: 2,
            elapsedMs: 920,
            error: null,
          });
        }
      }, 1050);
      return { jobId };
    }
    return invoke<ExportJobAck>('export_sticker', { request });
  },

  async cancelExport(jobId: string): Promise<void> {
    if (!isTauriRuntime()) return;
    return invoke('cancel_export', { jobId });
  },

  async listProjects(): Promise<ProjectSummary[]> {
    if (!isTauriRuntime()) {
      return mockProjects
        .map((p) => p.summary)
        .sort((a, b) => b.updatedAtMs - a.updatedAtMs);
    }
    return invoke<ProjectSummary[]>('list_projects');
  },

  async saveProject(req: SaveProjectRequest): Promise<ProjectSummary> {
    if (!isTauriRuntime()) {
      const now = Date.now();
      const id = req.id || `prj_${Math.random().toString(36).slice(2, 10)}`;
      const existing = mockProjects.find((p) => p.summary.id === id);
      const summary: ProjectSummary = {
        id,
        name: req.name.trim() || 'Untitled Sticker',
        createdAtMs: existing ? existing.summary.createdAtMs : now,
        updatedAtMs: now,
        previewUrl: `data:image/png;base64,${req.previewPngBase64}`,
        hasVideo: req.document.activeVideoId != null,
        durationSec: req.document.timeline.durationSec,
        layerCount: req.document.layers.length,
        assetCount: req.document.assetRefs.length,
        totalAssetsBytes: req.document.assetRefs.reduce((s, a) => s + a.sizeBytes, 0),
      };
      mockProjects = [
        ...mockProjects.filter((p) => p.summary.id !== id),
        { summary, req: structuredClone(req) },
      ];
      return summary;
    }
    return invoke<ProjectSummary>('save_project', { req });
  },

  async loadProject(id: string): Promise<LoadedProject> {
    if (!isTauriRuntime()) {
      const found = mockProjects.find((p) => p.summary.id === id);
      if (!found) throw new Error('Project not found');
      const mediaAssets: MediaAsset[] = found.req.document.assetRefs.map((ref) =>
        normalizeMediaAsset({
          id: ref.assetId,
          path: ref.relPath,
          fileName: ref.fileName,
          kind: ref.kind,
          width: ref.width,
          height: ref.height,
          durationSec: ref.durationSec ?? null,
          fps: ref.fps ?? null,
          frameCount: ref.frameCount ?? null,
          codec: ref.codec ?? null,
          pixFmt: ref.pixFmt ?? null,
          hasAlpha: ref.hasAlpha,
          sizeBytes: ref.sizeBytes,
          thumbUrl: makeMockThumbDataUrl(ref.fileName),
          srcUrl: ref.kind === 'image' ? makeMockThumbDataUrl(ref.fileName, '#1976D2') : '',
          proxyStatus: ref.kind === 'video' ? 'ready' : 'none',
          proxyProgressPct: 100,
        }),
      );
      return {
        summary: structuredClone(found.summary),
        document: structuredClone(found.req.document),
        mediaAssets,
      };
    }
    const loaded = await invoke<LoadedProject>('load_project', { id });
    return {
      ...loaded,
      mediaAssets: loaded.mediaAssets.map((a) => normalizeMediaAsset(a)),
    };
  },

  async renameProject(id: string, name: string): Promise<ProjectSummary> {
    if (!isTauriRuntime()) {
      const found = mockProjects.find((p) => p.summary.id === id);
      if (!found) throw new Error('Project not found');
      found.summary.name = name.trim() || found.summary.name;
      found.summary.updatedAtMs = Date.now();
      return structuredClone(found.summary);
    }
    return invoke<ProjectSummary>('rename_project', { id, name });
  },

  async duplicateProject(id: string, newName?: string): Promise<ProjectSummary> {
    if (!isTauriRuntime()) {
      const found = mockProjects.find((p) => p.summary.id === id);
      if (!found) throw new Error('Project not found');
      const now = Date.now();
      const copyId = `prj_${Math.random().toString(36).slice(2, 10)}`;
      const summary: ProjectSummary = {
        ...structuredClone(found.summary),
        id: copyId,
        name: newName?.trim() || `${found.summary.name} Copy`,
        createdAtMs: now,
        updatedAtMs: now,
      };
      mockProjects.push({ summary, req: structuredClone(found.req) });
      return summary;
    }
    return invoke<ProjectSummary>('duplicate_project', { id, newName: newName ?? null });
  },

  async deleteProject(id: string): Promise<void> {
    if (!isTauriRuntime()) {
      mockProjects = mockProjects.filter((p) => p.summary.id !== id);
      return;
    }
    return invoke('delete_project', { id });
  },

  async clearCache(): Promise<ClearCacheResult> {
    if (!isTauriRuntime()) return { freedBytes: 24_500_000, filesRemoved: 7 };
    return invoke<ClearCacheResult>('clear_cache');
  },

  async revealPath(path: string): Promise<void> {
    if (!isTauriRuntime()) return;
    return invoke('reveal_path', { path });
  },

  async openFile(path: string): Promise<void> {
    if (!isTauriRuntime()) return;
    return invoke('open_file', { path });
  },

  async confirmCloseApp(): Promise<void> {
    if (!isTauriRuntime()) return;
    return invoke('confirm_close_app');
  },

  async checkAppUpdate(): Promise<UpdateInfo> {
    if (!isTauriRuntime()) {
      return {
        currentVersion: '0.1.0',
        latestVersion: '0.1.0',
        updateAvailable: false,
        releaseUrl: 'https://github.com/bankbunk/stick_box/releases',
        releaseNotes: 'You are running the latest version of Stick Box.',
        assetUrl: null,
        assetName: null,
        assetSize: null,
        sha256: null,
      };
    }
    return invoke<UpdateInfo>('check_app_update');
  },

  async installAppUpdate(): Promise<void> {
    if (!isTauriRuntime()) return;
    return invoke('install_app_update');
  },

  async checkFfmpegUpdate(): Promise<FfmpegUpdateInfo> {
    if (!isTauriRuntime()) {
      return {
        installedVersion: '8.0-full_build',
        installedRelease: '2026-12-01',
        latestRelease: '2026-12-01',
        updateAvailable: false,
        assetName: 'ffmpeg-master-latest-win64-gpl-shared.zip',
        assetUrl: '',
        assetSize: 94_000_000,
      };
    }
    return invoke<FfmpegUpdateInfo>('check_ffmpeg_update');
  },

  async updateFfmpeg(force = false): Promise<FfmpegUpdateResult> {
    if (!isTauriRuntime()) {
      return {
        updated: false,
        version: '8.0-full_build',
        releaseName: '2026-12-01',
        message: 'FFmpeg is already up to date.',
      };
    }
    return invoke<FfmpegUpdateResult>('update_ffmpeg', { force });
  },

  async pickMediaFiles(kind: 'all' | 'video' | 'image' = 'all'): Promise<string[]> {
    if (!isTauriRuntime()) return [];
    const videoExts = ['mp4', 'mkv', 'webm', 'mov', 'avi', 'm4v', 'gif', 'ts', 'wmv'];
    const imageExts = ['png', 'webp', 'jpg', 'jpeg', 'bmp', 'tiff', 'avif'];
    const filters =
      kind === 'video'
        ? [{ name: 'Videos', extensions: videoExts }]
        : kind === 'image'
          ? [{ name: 'Images & Stickers', extensions: imageExts }]
          : [
              { name: 'Videos & Images', extensions: [...videoExts, ...imageExts] },
              { name: 'Videos', extensions: videoExts },
              { name: 'Images', extensions: imageExts },
            ];
    const selected = await dialogOpen({
      multiple: true,
      directory: false,
      title: kind === 'image' ? 'Import images / sticker overlays' : 'Import media into Stick Box',
      filters,
    });
    if (!selected) return [];
    return Array.isArray(selected) ? selected : [selected];
  },

  async pickOutputFolder(title = 'Select output folder'): Promise<string | null> {
    if (!isTauriRuntime()) return null;
    const selected = await dialogOpen({ multiple: false, directory: true, title });
    return typeof selected === 'string' ? selected : null;
  },

  async pickSaveStickerPath(defaultName: string): Promise<string | null> {
    if (!isTauriRuntime()) return `C:\\Users\\Admin\\Desktop\\${defaultName}`;
    const selected = await dialogSave({
      title: 'Save Telegram Video Sticker',
      defaultPath: defaultName,
      filters: [{ name: 'Telegram Video Sticker (.webm)', extensions: ['webm'] }],
    });
    return typeof selected === 'string' ? selected : null;
  },

  async onMediaProxyProgress(cb: (ev: MediaProxyProgressEvent) => void): Promise<UnlistenFn> {
    if (!isTauriRuntime()) return () => {};
    return listen<MediaProxyProgressEvent>('media-proxy-progress', (e) => cb(e.payload));
  },

  async onExportProgress(cb: (ev: ExportProgressEvent) => void): Promise<UnlistenFn> {
    if (!isTauriRuntime()) {
      mockExportProgressListeners.add(cb);
      return () => {
        mockExportProgressListeners.delete(cb);
      };
    }
    return listen<ExportProgressEvent>('export-progress', (e) => cb(e.payload));
  },

  async onExportFinished(cb: (ev: ExportFinishedEvent) => void): Promise<UnlistenFn> {
    if (!isTauriRuntime()) {
      mockExportFinishedListeners.add(cb);
      return () => {
        mockExportFinishedListeners.delete(cb);
      };
    }
    return listen<ExportFinishedEvent>('export-finished', (e) => cb(e.payload));
  },

  async onFontsEnriched(cb: (ev: FontsEnrichedEvent) => void): Promise<UnlistenFn> {
    if (!isTauriRuntime()) return () => {};
    return listen<FontsEnrichedEvent>('fonts-enriched', (e) => cb(e.payload));
  },

  async onTaskProgress(cb: (ev: TaskProgressEvent) => void): Promise<UnlistenFn> {
    if (!isTauriRuntime()) return () => {};
    return listen<TaskProgressEvent>('task-progress', (e) => cb(e.payload));
  },

  async onCloseRequested(cb: () => void): Promise<UnlistenFn> {
    if (!isTauriRuntime()) return () => {};
    return listen('close-requested', () => cb());
  },

  async onDragDrop(handlers: {
    onEnter: () => void;
    onLeave: () => void;
    onDrop: (paths: string[]) => void;
  }): Promise<UnlistenFn> {
    if (!isTauriRuntime()) return () => {};
    return getCurrentWebview().onDragDropEvent((ev) => {
      const p = ev.payload;
      if (p.type === 'enter' || p.type === 'over') {
        handlers.onEnter();
      } else if (p.type === 'leave') {
        handlers.onLeave();
      } else if (p.type === 'drop') {
        handlers.onLeave();
        if (p.paths && p.paths.length > 0) {
          handlers.onDrop(p.paths);
        }
      }
    });
  },

  windowControls: {
    minimize: () => (isTauriRuntime() ? getCurrentWindow().minimize() : Promise.resolve()),
    toggleMaximize: () => (isTauriRuntime() ? getCurrentWindow().toggleMaximize() : Promise.resolve()),
    close: () => (isTauriRuntime() ? getCurrentWindow().close() : Promise.resolve()),
    isMaximized: () => (isTauriRuntime() ? getCurrentWindow().isMaximized() : Promise.resolve(false)),
    onResized: (cb: () => void): Promise<UnlistenFn> =>
      isTauriRuntime() ? getCurrentWindow().onResized(() => cb()) : Promise.resolve(() => {}),
  },
};
