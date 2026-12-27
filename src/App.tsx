import { useCallback, useEffect, useId, useRef, useState, type CSSProperties } from 'react';
import { Upload } from 'lucide-react';
import { ExportPanel } from './components/ExportPanel';
import { ExportPreviewModal } from './components/ExportPreviewModal';
import { LayersPanel } from './components/LayersPanel';
import { MediaBin } from './components/MediaBin';
import { ProjectsDialog, type ProjectsModalMode } from './components/ProjectsDialog';
import { PropertiesPanel } from './components/PropertiesPanel';
import { SettingsDialog, type SettingsTab } from './components/SettingsDialog';
import { StageCanvas } from './components/StageCanvas';
import { TimelineDock } from './components/TimelineDock';
import { TitleBar } from './components/TitleBar';
import { bridge } from './lib/bridge';
import { clamp, isMultiVideoLayers } from './lib/format';
import { EditorProvider, useEditor } from './lib/store';
import { useModalDialog } from './lib/useModalDialog';

const LEFT_DOCK_MIN = 256;
const LEFT_DOCK_MAX = 380;
const RIGHT_DOCK_MIN = 288;
const RIGHT_DOCK_MAX = 560;
const STAGE_MIN_W = 440;
const RESIZERS_W = 10; // two 5px vertical resizers
const DOCK_WIDTHS_STORAGE_KEY = 'stickbox_dock_widths_v1';

interface CachedDockWidths {
  leftDockWidth: number | null;
  rightDockWidth: number | null;
}

function readCachedDockWidths(): CachedDockWidths {
  if (typeof window === 'undefined') {
    return { leftDockWidth: null, rightDockWidth: null };
  }
  try {
    const raw = window.localStorage.getItem(DOCK_WIDTHS_STORAGE_KEY);
    if (!raw) return { leftDockWidth: null, rightDockWidth: null };
    const parsed = JSON.parse(raw) as Partial<CachedDockWidths>;
    return {
      leftDockWidth:
        typeof parsed.leftDockWidth === 'number' && Number.isFinite(parsed.leftDockWidth)
          ? Math.round(clamp(parsed.leftDockWidth, LEFT_DOCK_MIN, LEFT_DOCK_MAX))
          : null,
      rightDockWidth:
        typeof parsed.rightDockWidth === 'number' && Number.isFinite(parsed.rightDockWidth)
          ? Math.round(clamp(parsed.rightDockWidth, RIGHT_DOCK_MIN, RIGHT_DOCK_MAX))
          : null,
    };
  } catch {
    return { leftDockWidth: null, rightDockWidth: null };
  }
}

function writeCachedDockWidths(
  leftDockWidth: number | null | undefined,
  rightDockWidth: number | null | undefined,
): void {
  if (typeof window === 'undefined') return;
  try {
    const payload: CachedDockWidths = {
      leftDockWidth:
        typeof leftDockWidth === 'number' && Number.isFinite(leftDockWidth)
          ? Math.round(clamp(leftDockWidth, LEFT_DOCK_MIN, LEFT_DOCK_MAX))
          : null,
      rightDockWidth:
        typeof rightDockWidth === 'number' && Number.isFinite(rightDockWidth)
          ? Math.round(clamp(rightDockWidth, RIGHT_DOCK_MIN, RIGHT_DOCK_MAX))
          : null,
    };
    window.localStorage.setItem(DOCK_WIDTHS_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

function computeSmartRightDockWidth(viewportW: number): number {
  if (viewportW >= 1600) return 440;
  if (viewportW >= 1500) return 360;
  return 300;
}

function clampDockWidthsForViewport(
  rawLeft: number,
  rawRight: number,
  viewportW: number,
): { left: number; right: number } {
  let left = clamp(rawLeft, LEFT_DOCK_MIN, LEFT_DOCK_MAX);
  let right = clamp(rawRight, RIGHT_DOCK_MIN, RIGHT_DOCK_MAX);
  const availForDocks = Math.max(LEFT_DOCK_MIN + RIGHT_DOCK_MIN, viewportW - STAGE_MIN_W - RESIZERS_W);
  if (left + right > availForDocks) {
    let overflow = left + right - availForDocks;
    const shrinkRight = Math.min(overflow, right - RIGHT_DOCK_MIN);
    right -= shrinkRight;
    overflow -= shrinkRight;
    if (overflow > 0) {
      const shrinkLeft = Math.min(overflow, left - LEFT_DOCK_MIN);
      left -= shrinkLeft;
    }
  }
  return { left: Math.round(left), right: Math.round(right) };
}

function CloseConfirmDialog({
  open,
  onKeep,
  onQuit,
}: {
  open: boolean;
  onKeep: () => void;
  onQuit: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useModalDialog(ref, open, onKeep, true);

  return (
    <dialog
      ref={ref}
      className="studio-dialog narrow"
      aria-labelledby={titleId}
      {...({ closedby: 'any' } as Record<string, string>)}
    >
      <div className="dlg-head">
        <h1 id={titleId} className="dlg-title">
          Export in Progress
        </h1>
      </div>
      <div className="dlg-body">
        <p style={{ margin: 0, lineHeight: 1.5 }}>
          A Telegram sticker is currently encoding. Closing now will cancel the active FFmpeg
          process and clean up temporary files.
        </p>
      </div>
      <div className="dlg-foot">
        <button type="button" className="btn btn-sm btn-accent" onClick={onQuit}>
          Quit &amp; Cancel Export
        </button>
        <button type="button" className="btn btn-sm btn-ink" onClick={onKeep} data-autofocus>
          Keep Encoding
        </button>
      </div>
    </dialog>
  );
}

function UnsavedNewDialog({
  open,
  onCancel,
  onDiscard,
  onSaveFirst,
}: {
  open: boolean;
  onCancel: () => void;
  onDiscard: () => void;
  onSaveFirst: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useModalDialog(ref, open, onCancel, true);

  return (
    <dialog
      ref={ref}
      className="studio-dialog narrow"
      aria-labelledby={titleId}
      {...({ closedby: 'any' } as Record<string, string>)}
    >
      <div className="dlg-head">
        <h1 id={titleId} className="dlg-title">
          Unsaved Changes
        </h1>
      </div>
      <div className="dlg-body">
        <p style={{ margin: 0, lineHeight: 1.5 }}>
          Start a fresh blank canvas? Your current unsaved sticker edits will be discarded unless
          you save them as a project first.
        </p>
      </div>
      <div className="dlg-foot">
        <button type="button" className="btn btn-sm btn-accent" onClick={onDiscard}>
          Discard &amp; New
        </button>
        <div className="row">
          <button type="button" className="btn btn-sm btn-soft" onClick={onCancel}>
            Cancel
          </button>
          <button type="button" className="btn btn-sm btn-ink" onClick={onSaveFirst} data-autofocus>
            Save Project First
          </button>
        </div>
      </div>
    </dialog>
  );
}

function StudioWorkspace() {
  const {
    state,
    system,
    settings,
    activeVideoAsset,
    toasts,
    saveSettings,
    importPaths,
    pickAndImportMedia,
    addTextLayer,
    deleteLayer,
    duplicateLayer,
    copySelectedLayer,
    pasteLayerSmart,
    splitLayerAtPlayhead,
    setTool,
    seekPlayhead,
    stepFrame,
    togglePlayback,
    setTimeline,
    undo,
    redo,
    newCanvas,
    saveCurrentProject,
  } = useEditor();

  const [draggingFiles, setDraggingFiles] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('output');
  const [projectsOpen, setProjectsOpen] = useState(false);
  const [projectsMode, setProjectsMode] = useState<ProjectsModalMode>('browse');
  const [closeConfirmOpen, setCloseConfirmOpen] = useState(false);
  const [newConfirmOpen, setNewConfirmOpen] = useState(false);
  const [viewportW, setViewportW] = useState<number>(() =>
    typeof window !== 'undefined' ? window.innerWidth : 1320,
  );
  const [leftDockW, setLeftDockW] = useState<number>(() => {
    const cached = readCachedDockWidths();
    return cached.leftDockWidth ?? 272;
  });
  const [rightDockW, setRightDockW] = useState<number>(() => {
    const cached = readCachedDockWidths();
    return (
      cached.rightDockWidth ??
      computeSmartRightDockWidth(typeof window !== 'undefined' ? window.innerWidth : 1320)
    );
  });
  const [resizingSide, setResizingSide] = useState<'left' | 'right' | null>(null);
  const toastRef = useRef<HTMLDivElement>(null);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const dockPrefsRef = useRef<CachedDockWidths>(readCachedDockWidths());
  const effectiveDocks = clampDockWidthsForViewport(leftDockW, rightDockW, viewportW);
  const dockSizesRef = useRef({ left: effectiveDocks.left, right: effectiveDocks.right });
  dockSizesRef.current = { left: effectiveDocks.left, right: effectiveDocks.right };

  // Hydrate persisted dock widths once bootstrap settings load (avoids frame-1 flash)
  useEffect(() => {
    if (!system) return;
    const nextLeft =
      typeof settings.leftDockWidth === 'number'
        ? Math.round(clamp(settings.leftDockWidth, LEFT_DOCK_MIN, LEFT_DOCK_MAX))
        : null;
    const nextRight =
      typeof settings.rightDockWidth === 'number'
        ? Math.round(clamp(settings.rightDockWidth, RIGHT_DOCK_MIN, RIGHT_DOCK_MAX))
        : null;
    dockPrefsRef.current = { leftDockWidth: nextLeft, rightDockWidth: nextRight };
    setLeftDockW(nextLeft ?? 272);
    setRightDockW(nextRight ?? computeSmartRightDockWidth(window.innerWidth));
    writeCachedDockWidths(nextLeft, nextRight);
  }, [system, settings.leftDockWidth, settings.rightDockWidth]);

  // Flush latest dock widths synchronously on page unload so fast closes never lose them
  useEffect(() => {
    const flushDockPrefs = () => {
      writeCachedDockWidths(
        dockPrefsRef.current.leftDockWidth,
        dockPrefsRef.current.rightDockWidth,
      );
    };
    window.addEventListener('beforeunload', flushDockPrefs);
    return () => window.removeEventListener('beforeunload', flushDockPrefs);
  }, []);

  // Track viewport width to clamp rendered docks without clobbering saved/cached preferences
  useEffect(() => {
    const onResize = () => {
      setViewportW(window.innerWidth);
      if (dockPrefsRef.current.rightDockWidth == null && settingsRef.current.rightDockWidth == null) {
        setRightDockW(computeSmartRightDockWidth(window.innerWidth));
      }
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const startDockResize = useCallback(
    (side: 'left' | 'right', e: React.PointerEvent<HTMLDivElement>) => {
      e.preventDefault();
      const startX = e.clientX;
      const startLeft = dockSizesRef.current.left;
      const startRight = dockSizesRef.current.right;
      setResizingSide(side);
      document.body.style.cursor = 'col-resize';

      const onMove = (ev: PointerEvent) => {
        const dx = ev.clientX - startX;
        if (side === 'left') {
          const maxLeft = Math.max(
            LEFT_DOCK_MIN,
            Math.min(LEFT_DOCK_MAX, window.innerWidth - startRight - RESIZERS_W - STAGE_MIN_W),
          );
          const next = Math.round(clamp(startLeft + dx, LEFT_DOCK_MIN, maxLeft));
          setLeftDockW(next);
          dockPrefsRef.current = { ...dockPrefsRef.current, leftDockWidth: next };
        } else {
          const maxRight = Math.max(
            RIGHT_DOCK_MIN,
            Math.min(RIGHT_DOCK_MAX, window.innerWidth - startLeft - RESIZERS_W - STAGE_MIN_W),
          );
          const next = Math.round(clamp(startRight - dx, RIGHT_DOCK_MIN, maxRight));
          setRightDockW(next);
          dockPrefsRef.current = { ...dockPrefsRef.current, rightDockWidth: next };
        }
      };

      const onEnd = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onEnd);
        window.removeEventListener('pointercancel', onEnd);
        document.body.style.cursor = '';
        setResizingSide(null);
        const cur = settingsRef.current;
        const savedLeft = dockSizesRef.current.left;
        const savedRight = dockSizesRef.current.right;
        dockPrefsRef.current = { leftDockWidth: savedLeft, rightDockWidth: savedRight };
        writeCachedDockWidths(savedLeft, savedRight);
        void saveSettings({
          ...cur,
          leftDockWidth: savedLeft,
          rightDockWidth: savedRight,
        });
      };

      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onEnd);
      window.addEventListener('pointercancel', onEnd);
    },
    [saveSettings],
  );

  const resetDockWidth = useCallback(
    (side: 'left' | 'right') => {
      const cur = settingsRef.current;
      if (side === 'left') {
        setLeftDockW(272);
        dockPrefsRef.current = { ...dockPrefsRef.current, leftDockWidth: null };
        writeCachedDockWidths(null, dockPrefsRef.current.rightDockWidth);
        void saveSettings({ ...cur, leftDockWidth: null });
      } else {
        setRightDockW(computeSmartRightDockWidth(window.innerWidth));
        dockPrefsRef.current = { ...dockPrefsRef.current, rightDockWidth: null };
        writeCachedDockWidths(dockPrefsRef.current.leftDockWidth, null);
        void saveSettings({ ...cur, rightDockWidth: null });
      }
    },
    [saveSettings],
  );

  // Manage top-layer manual popover for toasts
  useEffect(() => {
    const el = toastRef.current;
    if (!el || typeof el.showPopover !== 'function') return;
    try {
      if (toasts.length > 0) {
        if (el.matches(':popover-open')) el.hidePopover();
        el.showPopover();
      } else if (el.matches(':popover-open')) {
        el.hidePopover();
      }
    } catch {
      // Fallback for environments without popover="manual"
    }
  }, [toasts]);

  // Native Tauri drag-and-drop -> ALWAYS adds to Media Bin (never replaces active clip)
  useEffect(() => {
    let mounted = true;
    const unlisteners: Array<() => void> = [];

    bridge
      .onDragDrop({
        onEnter: () => mounted && setDraggingFiles(true),
        onLeave: () => mounted && setDraggingFiles(false),
        onDrop: (paths) => {
          if (mounted) void importPaths(paths);
        },
      })
      .then((u) => unlisteners.push(u));

    bridge
      .onCloseRequested(() => {
        if (mounted) setCloseConfirmOpen(true);
      })
      .then((u) => unlisteners.push(u));

    return () => {
      mounted = false;
      for (const u of unlisteners) u();
    };
  }, [importPaths]);

  const openProjects = useCallback((mode: ProjectsModalMode = 'browse') => {
    setProjectsMode(mode);
    setProjectsOpen(true);
  }, []);

  const openSettings = useCallback((tab: SettingsTab = 'output') => {
    setSettingsTab(tab);
    setSettingsOpen(true);
  }, []);

  const handleQuickSave = useCallback(() => {
    if (state.activeProjectId) {
      void saveCurrentProject({ saveAs: false });
    } else {
      openProjects('save');
    }
  }, [state.activeProjectId, saveCurrentProject, openProjects]);

  const handleRequestNewCanvas = useCallback(() => {
    if (state.isDirty) {
      setNewConfirmOpen(true);
    } else {
      newCanvas();
    }
  }, [state.isDirty, newCanvas]);

  // Global Studio Keyboard Shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // H11: Block ALL workspace shortcuts (including Ctrl+S/N/O/Z/Y/D) whenever any native <dialog> is open
      if (document.querySelector('dialog[open]')) return;

      const target = e.target as HTMLElement | null;
      const isTextField =
        target != null &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);

      const mod = e.ctrlKey || e.metaKey;

      if (mod) {
        const k = e.key.toLowerCase();
        if (k === 's') {
          e.preventDefault();
          if (e.shiftKey) openProjects('save-as');
          else handleQuickSave();
          return;
        }
        if (k === 'n') {
          e.preventDefault();
          handleRequestNewCanvas();
          return;
        }
        if (k === 'o') {
          e.preventDefault();
          void pickAndImportMedia('all');
          return;
        }
        if (isTextField) return;
        if (k === 'z') {
          e.preventDefault();
          if (e.shiftKey) redo();
          else undo();
          return;
        }
        if (k === 'y') {
          e.preventDefault();
          redo();
          return;
        }
        if (k === 'd' && state.selectedLayerId) {
          e.preventDefault();
          duplicateLayer(state.selectedLayerId);
          return;
        }
        if (k === 'c' && state.selectedLayerId) {
          e.preventDefault();
          copySelectedLayer(state.selectedLayerId);
          return;
        }
        if (k === 'v') {
          e.preventDefault();
          pasteLayerSmart();
          return;
        }
        if (k === 'b' && state.selectedLayerId) {
          e.preventDefault();
          splitLayerAtPlayhead(state.selectedLayerId);
          return;
        }
        return;
      }

      if (isTextField || settingsOpen || projectsOpen) return;

      // Blur any mouse-focused <button> when transport/navigation shortcuts run so stray focus rings never linger
      const isTransportKey =
        e.key === ' ' ||
        e.key === 'ArrowLeft' ||
        e.key === 'ArrowRight' ||
        e.key === 'Home' ||
        e.key === 'j' ||
        e.key === 'J' ||
        e.key === 'k' ||
        e.key === 'K' ||
        e.key === 'l' ||
        e.key === 'L';
      if (isTransportKey && document.activeElement instanceof HTMLButtonElement) {
        document.activeElement.blur();
      }

      switch (e.key) {
        case ' ':
          e.preventDefault();
          togglePlayback();
          break;
        case 'Home':
          e.preventDefault();
          seekPlayhead(
            !isMultiVideoLayers(state.layers) && activeVideoAsset ? state.timeline.inSec : 0,
            true,
          );
          break;
        case 'ArrowLeft':
          e.preventDefault();
          stepFrame(e.shiftKey ? -10 : -1);
          break;
        case 'ArrowRight':
          e.preventDefault();
          stepFrame(e.shiftKey ? 10 : 1);
          break;
        case 'j':
        case 'J':
          e.preventDefault();
          setTimeline({
            isPlaying: true,
            shuttleRate: state.timeline.shuttleRate <= -1 ? -2 : -1,
          });
          break;
        case 'k':
        case 'K':
          e.preventDefault();
          setTimeline({ isPlaying: false, shuttleRate: 1 });
          break;
        case 'l':
        case 'L':
          e.preventDefault();
          setTimeline({
            isPlaying: true,
            shuttleRate: state.timeline.shuttleRate >= 1 && state.timeline.isPlaying ? 2 : 1,
          });
          break;
        case 's':
        case 'S':
          if (state.selectedLayerId) {
            e.preventDefault();
            splitLayerAtPlayhead(state.selectedLayerId);
          }
          break;
        case 'v':
        case 'V':
          setTool('select');
          break;
        case 'h':
        case 'H':
          setTool('pan');
          break;
        case 't':
        case 'T':
          e.preventDefault();
          addTextLayer();
          break;
        case 'u':
        case 'U':
          setTool('shape');
          break;
        case 'p':
        case 'P':
          setTool('pen');
          break;
        case 'i':
        case 'I':
          void pickAndImportMedia('image');
          break;
        case 'Delete':
        case 'Backspace': {
          const sel = state.layers.find((l) => l.id === state.selectedLayerId);
          if (sel && !sel.locked) {
            e.preventDefault();
            deleteLayer(sel.id);
          }
          break;
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    state.selectedLayerId,
    state.layers,
    state.timeline.isPlaying,
    state.timeline.shuttleRate,
    state.timeline.inSec,
    activeVideoAsset,
    settingsOpen,
    projectsOpen,
    openProjects,
    handleQuickSave,
    handleRequestNewCanvas,
    pickAndImportMedia,
    undo,
    redo,
    duplicateLayer,
    copySelectedLayer,
    pasteLayerSmart,
    splitLayerAtPlayhead,
    seekPlayhead,
    togglePlayback,
    stepFrame,
    setTimeline,
    setTool,
    addTextLayer,
    deleteLayer,
  ]);

  const shellStyle = {
    '--left-dock-w': `${effectiveDocks.left}px`,
    '--right-dock-w': `${effectiveDocks.right}px`,
  } as CSSProperties;

  return (
    <div className="studio-shell" style={shellStyle}>
      <TitleBar
        onOpenProjects={openProjects}
        onOpenSettings={openSettings}
        onRequestNewCanvas={handleRequestNewCanvas}
        onQuickSave={handleQuickSave}
      />

      <aside className="dock-left" aria-label="Media Bin and Export Controls">
        <MediaBin />
        <ExportPanel onOpenFfmpegSettings={() => openSettings('updates')} />
      </aside>

      <div
        className={`dock-resizer left${resizingSide === 'left' ? ' dragging' : ''}`}
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize left dock"
        title="Drag to resize Media Bin & Export panel (double-click to reset)"
        onPointerDown={(e) => startDockResize('left', e)}
        onDoubleClick={() => resetDockWidth('left')}
      />

      <main className="dock-stage" aria-label="Sticker Canvas Workspace">
        <StageCanvas />
      </main>

      <div
        className={`dock-resizer right${resizingSide === 'right' ? ' dragging' : ''}`}
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize right dock"
        title="Drag to resize Properties & Layers panel (double-click to reset)"
        onPointerDown={(e) => startDockResize('right', e)}
        onDoubleClick={() => resetDockWidth('right')}
      />

      <aside className="dock-right" aria-label="Properties and Layers">
        <div className="right-top">
          <PropertiesPanel />
        </div>
        <div className="right-bottom">
          <LayersPanel />
        </div>
      </aside>

      <section className="dock-timeline" aria-label="Timeline">
        <TimelineDock />
      </section>

      {draggingFiles && (
        <div className="drag-overlay" role="status">
          <Upload size={42} color="var(--accent)" strokeWidth={2.5} />
          <div className="drag-overlay-title">Drop to Add to Media Bin</div>
          <div className="drag-overlay-sub">
            {state.activeVideoId
              ? 'Your current active video & layers stay untouched'
              : 'Supports MP4, MKV, WebM, MOV, AVI, PNG, WebP, JPG'}
          </div>
        </div>
      )}

      <SettingsDialog
        open={settingsOpen}
        tab={settingsTab}
        onTabChange={setSettingsTab}
        onClose={() => setSettingsOpen(false)}
      />

      <ProjectsDialog
        open={projectsOpen}
        mode={projectsMode}
        onClose={() => setProjectsOpen(false)}
        onRequestNewCanvas={handleRequestNewCanvas}
      />

      <ExportPreviewModal />

      <CloseConfirmDialog
        open={closeConfirmOpen}
        onKeep={() => setCloseConfirmOpen(false)}
        onQuit={() => {
          setCloseConfirmOpen(false);
          void bridge.confirmCloseApp();
        }}
      />

      <UnsavedNewDialog
        open={newConfirmOpen}
        onCancel={() => setNewConfirmOpen(false)}
        onDiscard={() => {
          setNewConfirmOpen(false);
          newCanvas();
        }}
        onSaveFirst={() => {
          setNewConfirmOpen(false);
          openProjects('save');
        }}
      />

      <div
        ref={toastRef}
        className={`toast-wrap${toasts.length === 0 ? ' empty' : ''}`}
        aria-live="polite"
        {...({ popover: 'manual' } as Record<string, string>)}
      >
        {toasts.map((t) => (
          <div key={t.id} className={`toast ${t.kind}`}>
            {t.text}
          </div>
        ))}
      </div>
    </div>
  );
}

export function App() {
  return (
    <EditorProvider>
      <StudioWorkspace />
    </EditorProvider>
  );
}
