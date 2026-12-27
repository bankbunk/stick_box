import { useCallback, useEffect, useId, useRef, useState } from 'react';
import {
  Check,
  Copy,
  FilePlus2,
  FolderOpen,
  Pencil,
  Save,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { bridge } from '../lib/bridge';
import { formatBytes, formatDurationShort, formatRelativeTime } from '../lib/format';
import { useEditor } from '../lib/store';
import { useModalDialog } from '../lib/useModalDialog';
import type { ProjectSummary } from '../types';

export type ProjectsModalMode = 'browse' | 'save' | 'save-as';

interface ProjectsDialogProps {
  open: boolean;
  mode: ProjectsModalMode;
  onClose: () => void;
  onRequestNewCanvas: () => void;
}

export function ProjectsDialog({
  open,
  mode,
  onClose,
  onRequestNewCanvas,
}: ProjectsDialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const saveInputRef = useRef<HTMLInputElement>(null);
  const titleId = useId();
  useModalDialog(ref, open, onClose, true);

  const {
    state,
    saveCurrentProject,
    loadSavedProject,
    syncRenamedProject,
    syncDeletedProject,
    pushToast,
  } = useEditor();

  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [search, setSearch] = useState('');
  const [showSaveBar, setShowSaveBar] = useState(false);
  const [saveName, setSaveName] = useState('');
  const [saveAsNew, setSaveAsNew] = useState(false);
  const [saving, setSaving] = useState(false);

  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [confirmOpenId, setConfirmOpenId] = useState<string | null>(null);

  const fetchProjects = useCallback(async () => {
    setLoading(true);
    try {
      const list = await bridge.listProjects();
      setProjects(list);
    } catch (e) {
      pushToast(`Failed to load projects: ${String(e)}`, 'err');
    } finally {
      setLoading(false);
    }
  }, [pushToast]);

  useEffect(() => {
    if (!open) return;
    setConfirmDeleteId(null);
    setConfirmOpenId(null);
    setRenamingId(null);
    if (mode === 'save' || mode === 'save-as') {
      setShowSaveBar(true);
      setSaveAsNew(mode === 'save-as' || !state.activeProjectId);
      setSaveName(
        mode === 'save-as' && state.activeProjectName
          ? `${state.activeProjectName} Copy`
          : state.activeProjectName || 'My Sticker',
      );
    } else {
      setShowSaveBar(false);
    }
    void fetchProjects();
  }, [open, mode, state.activeProjectId, state.activeProjectName, fetchProjects]);

  useEffect(() => {
    if (open && showSaveBar) {
      requestAnimationFrame(() => {
        saveInputRef.current?.focus({ preventScroll: true });
        saveInputRef.current?.select();
      });
    }
  }, [open, showSaveBar]);

  const handleSaveSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    const saved = await saveCurrentProject({
      saveAs: saveAsNew,
      name: saveName.trim() || 'Untitled Sticker',
    });
    setSaving(false);
    if (saved) {
      setShowSaveBar(false);
      await fetchProjects();
      if (mode === 'save' || mode === 'save-as') {
        onClose();
      }
    }
  };

  const handleOpenProject = async (id: string) => {
    if (state.isDirty && confirmOpenId !== id) {
      setConfirmOpenId(id);
      return;
    }
    setConfirmOpenId(null);
    await loadSavedProject(id);
    onClose();
  };

  const handleRenameSubmit = async (id: string) => {
    const trimmed = renameDraft.trim();
    if (!trimmed) {
      setRenamingId(null);
      return;
    }
    try {
      await bridge.renameProject(id, trimmed);
      syncRenamedProject(id, trimmed);
      setRenamingId(null);
      await fetchProjects();
      pushToast(`Renamed to "${trimmed}"`, 'ok');
    } catch (e) {
      pushToast(String(e), 'err');
    }
  };

  const handleDuplicate = async (p: ProjectSummary) => {
    try {
      await bridge.duplicateProject(p.id, `${p.name} Copy`);
      await fetchProjects();
      pushToast(`Duplicated "${p.name}"`, 'ok');
    } catch (e) {
      pushToast(String(e), 'err');
    }
  };

  const handleDelete = async (p: ProjectSummary) => {
    if (confirmDeleteId !== p.id) {
      setConfirmDeleteId(p.id);
      return;
    }
    try {
      await bridge.deleteProject(p.id);
      syncDeletedProject(p.id);
      setConfirmDeleteId(null);
      await fetchProjects();
      pushToast(
        state.activeProjectId === p.id
          ? `Deleted active project "${p.name}" (save again to keep your canvas)`
          : `Deleted "${p.name}"`,
        'info',
      );
    } catch (e) {
      pushToast(String(e), 'err');
    }
  };

  const filtered = projects.filter((p) =>
    p.name.toLowerCase().includes(search.trim().toLowerCase()),
  );

  return (
    <dialog
      ref={ref}
      className="studio-dialog wide"
      aria-labelledby={titleId}
      {...({ closedby: 'any' } as Record<string, string>)}
    >
      <div className="dlg-head">
        <h1 id={titleId} className="dlg-title">
          Portable Saved Projects
        </h1>
        <button
          type="button"
          className="btn btn-icon btn-ghost"
          onClick={onClose}
          aria-label="Close Saved Projects"
        >
          <X size={15} />
        </button>
      </div>

      <div className="dlg-body scroller">
        {/* Top Action & Search Bar */}
        <div className="row-between" style={{ flexWrap: 'wrap', gap: 8 }}>
          <div className="row" style={{ flex: '1 1 220px', maxWidth: 320, position: 'relative' }}>
            <Search
              size={13}
              style={{ position: 'absolute', left: 9, color: 'var(--ink-subtle)', pointerEvents: 'none' }}
            />
            <input
              type="search"
              className="input sm"
              style={{ paddingLeft: 28 }}
              placeholder="Filter saved projects…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>

          <div className="row">
            <button
              type="button"
              className="btn btn-sm btn-soft"
              onClick={() => {
                onClose();
                onRequestNewCanvas();
              }}
            >
              <FilePlus2 size={13} />
              <span>New Blank Canvas</span>
            </button>
            <button
              type="button"
              className="btn btn-sm btn-ink"
              onClick={() => {
                setShowSaveBar(true);
                setSaveAsNew(!state.activeProjectId);
                setSaveName(state.activeProjectName || 'My Sticker');
              }}
            >
              <Save size={13} />
              <span>Save Current</span>
            </button>
          </div>
        </div>

        {/* Inline Save / Save As Form */}
        {showSaveBar && (
          <form className="info-card" onSubmit={handleSaveSubmit}>
            <div className="row-between">
              <span className="section-label">
                {saveAsNew ? 'Save As New Portable Project' : `Update "${state.activeProjectName}"`}
              </span>
              {state.activeProjectId && (
                <label className="check-line" style={{ fontSize: 11 }}>
                  <input
                    type="checkbox"
                    checked={saveAsNew}
                    onChange={(e) => setSaveAsNew(e.target.checked)}
                  />
                  <span>Save as new copy</span>
                </label>
              )}
            </div>
            <div className="row">
              <input
                ref={saveInputRef}
                type="text"
                className="input"
                placeholder="Project name (e.g., Cat Reaction Persian)"
                value={saveName}
                onChange={(e) => setSaveName(e.target.value)}
                autoFocus
                data-autofocus
              />
              <button type="submit" className="btn btn-ink" disabled={saving}>
                <Check size={13} />
                <span>{saving ? 'Saving…' : 'Save'}</span>
              </button>
              <button
                type="button"
                className="btn btn-soft"
                onClick={() => setShowSaveBar(false)}
              >
                Cancel
              </button>
            </div>
          </form>
        )}

        {/* Visual Thumbnail Grid */}
        {loading ? (
          <div className="info-card" style={{ textAlign: 'center', padding: 28 }}>
            <span className="muted">Loading saved projects…</span>
          </div>
        ) : filtered.length === 0 ? (
          <div className="info-card" style={{ textAlign: 'center', padding: 28 }}>
            <strong style={{ fontSize: 13 }}>
              {projects.length === 0 ? 'No saved projects yet' : 'No projects match your search'}
            </strong>
            <span className="muted" style={{ fontSize: 11.5 }}>
              Projects are stored portably in <code>projects/</code> with cached canvas thumbnails
              and hardlinked assets — only when you explicitly click Save.
            </span>
          </div>
        ) : (
          <div className="projects-grid">
            {filtered.map((p) => {
              const isCurrent = state.activeProjectId === p.id;
              return (
                <article key={p.id} className="project-card">
                  <button
                    type="button"
                    className="project-card-thumb checker-bg"
                    onClick={() => handleOpenProject(p.id)}
                    title={`Open "${p.name}"`}
                  >
                    {p.previewUrl ? (
                      <img src={p.previewUrl} alt={p.name} loading="lazy" />
                    ) : (
                      <FolderOpen size={28} color="#8C867B" />
                    )}
                    {isCurrent && (
                      <span
                        className="badge ink"
                        style={{ position: 'absolute', top: 6, left: 6 }}
                      >
                        Active
                      </span>
                    )}
                  </button>

                  <div className="project-card-body">
                    {renamingId === p.id ? (
                      <form
                        className="row"
                        onSubmit={(e) => {
                          e.preventDefault();
                          void handleRenameSubmit(p.id);
                        }}
                      >
                        <input
                          className="input sm"
                          value={renameDraft}
                          autoFocus
                          onChange={(e) => setRenameDraft(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Escape') setRenamingId(null);
                          }}
                        />
                        <button type="submit" className="btn btn-xs btn-ink">
                          <Check size={11} />
                        </button>
                      </form>
                    ) : (
                      <div className="project-card-title" title={p.name}>
                        {p.name}
                      </div>
                    )}

                    <div className="project-card-meta">
                      {formatDurationShort(p.durationSec)} · {p.layerCount} layer
                      {p.layerCount === 1 ? '' : 's'} · {formatBytes(p.totalAssetsBytes)}
                    </div>
                    <div className="project-card-meta subtle">
                      Updated {formatRelativeTime(p.updatedAtMs)}
                    </div>

                    <div className="project-card-actions">
                      <button
                        type="button"
                        className={`btn btn-xs${confirmOpenId === p.id ? ' btn-accent' : ' btn-ink'}`}
                        onClick={() => handleOpenProject(p.id)}
                      >
                        <span>{confirmOpenId === p.id ? 'Discard & Open?' : 'Open'}</span>
                      </button>

                      <div className="row" style={{ gap: 2 }}>
                        <button
                          type="button"
                          className="btn btn-icon-xs btn-ghost"
                          title="Rename"
                          aria-label={`Rename ${p.name}`}
                          onClick={() => {
                            setRenamingId(p.id);
                            setRenameDraft(p.name);
                          }}
                        >
                          <Pencil size={11} />
                        </button>
                        <button
                          type="button"
                          className="btn btn-icon-xs btn-ghost"
                          title="Duplicate"
                          aria-label={`Duplicate ${p.name}`}
                          onClick={() => handleDuplicate(p)}
                        >
                          <Copy size={11} />
                        </button>
                        <button
                          type="button"
                          className={`btn btn-xs${confirmDeleteId === p.id ? ' btn-accent' : ' btn-danger-ghost'}`}
                          title={
                            confirmDeleteId === p.id
                              ? isCurrent
                                ? 'This is the open project — click again to delete permanently'
                                : 'Click again to delete permanently'
                              : 'Delete project'
                          }
                          aria-label={`Delete ${p.name}`}
                          onClick={() => handleDelete(p)}
                        >
                          {confirmDeleteId === p.id
                            ? isCurrent
                              ? 'Delete Active?'
                              : 'Sure?'
                            : <Trash2 size={11} />}
                        </button>
                      </div>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </div>

      <div className="dlg-foot">
        <span className="muted" style={{ fontSize: 11 }}>
          {projects.length} saved project{projects.length === 1 ? '' : 's'}
        </span>
        <button type="button" className="btn btn-sm btn-soft" onClick={onClose}>
          Close
        </button>
      </div>
    </dialog>
  );
}
