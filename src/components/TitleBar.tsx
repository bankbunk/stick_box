import { useEffect, useState } from 'react';
import {
  ArrowDownToLine,
  Copy,
  FilePlus2,
  FolderKanban,
  FolderPlus,
  Minus,
  Redo2,
  Save,
  SaveAll,
  Settings,
  Square,
  Undo2,
  X,
} from 'lucide-react';
import { bridge } from '../lib/bridge';
import { useEditor } from '../lib/store';

interface TitleBarProps {
  onOpenProjects: (mode?: 'browse' | 'save' | 'save-as') => void;
  onOpenSettings: (tab?: 'output' | 'cache' | 'updates' | 'shortcuts') => void;
  onRequestNewCanvas: () => void;
  onQuickSave: () => void;
}

export function TitleBar({
  onOpenProjects,
  onOpenSettings,
  onRequestNewCanvas,
  onQuickSave,
}: TitleBarProps) {
  const {
    state,
    system,
    updateInfo,
    canUndo,
    canRedo,
    undo,
    redo,
    pickAndImportMedia,
  } = useEditor();

  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    let mounted = true;
    const sync = () => {
      bridge.windowControls
        .isMaximized()
        .then((val) => {
          if (mounted) setMaximized(val);
        })
        .catch(() => {});
    };
    sync();
    let unlisten: (() => void) | null = null;
    bridge.windowControls
      .onResized(sync)
      .then((u) => {
        if (mounted) unlisten = u;
        else u();
      })
      .catch(() => {});
    return () => {
      mounted = false;
      if (unlisten) unlisten();
    };
  }, []);

  return (
    <header className="titlebar dock-titlebar" data-tauri-drag-region>
      <div className="tb-left" data-tauri-drag-region>
        <div className="brand" data-tauri-drag-region>
          <span className="brand-mark" aria-hidden="true">
            <svg viewBox="0 0 64 64" width="22" height="22">
              <rect
                x="4"
                y="4"
                width="56"
                height="56"
                rx="12"
                fill="#F3F0E8"
                stroke="#2D2D2D"
                strokeWidth="5"
              />
              <path d="M40 60 L60 40 L60 50 Q60 60 50 60 Z" fill="#D32F2F" />
              <path
                d="M40 60 L40 46 Q40 40 46 40 L60 40 Z"
                fill="#E8E4D9"
                stroke="#2D2D2D"
                strokeWidth="4"
                strokeLinejoin="round"
              />
              <polygon points="23,19 43,31 23,43" fill="#2D2D2D" />
              <circle cx="19" cy="19" r="3" fill="#D32F2F" />
            </svg>
          </span>
          <span>Stick Box</span>
          <button
            type="button"
            className="ver-pill-btn"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onOpenSettings('updates')}
            title="Updates & System"
          >
            v{system?.appVersion ?? '0.1.1'}
          </button>
        </div>

        <span className="tb-sep" aria-hidden="true" />

        <button
          type="button"
          className="btn btn-sm btn-soft"
          onClick={() => onOpenProjects('browse')}
          title="Saved Projects Gallery"
        >
          <FolderKanban size={13} />
          <span>Projects</span>
        </button>

        <button
          type="button"
          className="project-chip"
          onClick={() => onOpenProjects(state.activeProjectId ? 'browse' : 'save')}
          title={
            state.activeProjectName
              ? `Active project: ${state.activeProjectName}${state.isDirty ? ' (unsaved changes)' : ''}`
              : 'Unsaved canvas — click to save as project'
          }
        >
          <span className="project-chip-name">
            {state.activeProjectName || 'Untitled Sticker'}
          </span>
          {state.isDirty && <span className="dirty-dot" title="Unsaved changes" />}
        </button>

        <button
          type="button"
          className="btn btn-sm btn-ghost btn-icon"
          onMouseDown={(e) => e.preventDefault()}
          onClick={onQuickSave}
          title="Save Project (Ctrl+S)"
          aria-label="Save Project"
        >
          <Save size={14} />
        </button>
        <button
          type="button"
          className="btn btn-sm btn-ghost btn-icon"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => onOpenProjects('save-as')}
          title="Save Project As… (Ctrl+Shift+S)"
          aria-label="Save Project As"
        >
          <SaveAll size={14} />
        </button>
        <button
          type="button"
          className="btn btn-sm btn-ghost btn-icon"
          onMouseDown={(e) => e.preventDefault()}
          onClick={onRequestNewCanvas}
          title="New Blank Canvas (Ctrl+N)"
          aria-label="New Blank Canvas"
        >
          <FilePlus2 size={14} />
        </button>

        <span className="tb-sep" aria-hidden="true" />

        <button
          type="button"
          className="btn btn-sm btn-ghost btn-icon"
          onMouseDown={(e) => e.preventDefault()}
          onClick={undo}
          disabled={!canUndo}
          title="Undo (Ctrl+Z)"
          aria-label="Undo"
        >
          <Undo2 size={14} />
        </button>
        <button
          type="button"
          className="btn btn-sm btn-ghost btn-icon"
          onMouseDown={(e) => e.preventDefault()}
          onClick={redo}
          disabled={!canRedo}
          title="Redo (Ctrl+Y)"
          aria-label="Redo"
        >
          <Redo2 size={14} />
        </button>
      </div>

      <div className="tb-right">
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => pickAndImportMedia('all')}
          title="Import videos or images into Media Bin (Ctrl+O)"
        >
          <FolderPlus size={13} />
          <span>Import Media</span>
        </button>

        {updateInfo?.updateAvailable && (
          <button
            type="button"
            className="btn btn-sm btn-accent"
            onClick={() => onOpenSettings('updates')}
            title={`Update available: v${updateInfo.latestVersion}`}
          >
            <ArrowDownToLine size={12} />
            <span>v{updateInfo.latestVersion}</span>
          </button>
        )}

        <button
          type="button"
          className="btn btn-sm btn-ghost"
          onClick={() => onOpenSettings('output')}
          title="Settings, Cache & Updates"
          aria-label="Settings"
        >
          <Settings size={14} />
          <span>Settings</span>
        </button>

        <div className="win-controls">
          <button
            type="button"
            className="win-btn"
            onClick={() => bridge.windowControls.minimize()}
            aria-label="Minimize"
            title="Minimize"
          >
            <Minus size={14} />
          </button>
          <button
            type="button"
            className="win-btn"
            onClick={() => {
              void bridge.windowControls.toggleMaximize().then(() =>
                bridge.windowControls.isMaximized().then(setMaximized).catch(() => {}),
              );
            }}
            aria-label={maximized ? 'Restore Down' : 'Maximize'}
            title={maximized ? 'Restore Down' : 'Maximize'}
          >
            {maximized ? <Copy size={11} /> : <Square size={11} />}
          </button>
          <button
            type="button"
            className="win-btn close"
            onClick={() => bridge.windowControls.close()}
            aria-label="Close"
            title="Close"
          >
            <X size={14} />
          </button>
        </div>
      </div>
    </header>
  );
}
