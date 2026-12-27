import { useCallback, useEffect, useId, useRef, useState } from 'react';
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
import { EditorProvider, useEditor } from './lib/store';
import { useModalDialog } from './lib/useModalDialog';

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
    toasts,
    importPaths,
    pickAndImportMedia,
    addTextLayer,
    deleteLayer,
    duplicateLayer,
    setTool,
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
  const toastRef = useRef<HTMLDivElement>(null);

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
        return;
      }

      if (isTextField || settingsOpen || projectsOpen) return;

      switch (e.key) {
        case ' ':
          e.preventDefault();
          togglePlayback();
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
    settingsOpen,
    projectsOpen,
    openProjects,
    handleQuickSave,
    handleRequestNewCanvas,
    pickAndImportMedia,
    undo,
    redo,
    duplicateLayer,
    togglePlayback,
    stepFrame,
    setTimeline,
    setTool,
    addTextLayer,
    deleteLayer,
  ]);

  return (
    <div className="studio-shell">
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

      <main className="dock-stage" aria-label="Sticker Canvas Workspace">
        <StageCanvas />
      </main>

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
