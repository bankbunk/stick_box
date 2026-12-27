import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  ArrowRight,
  Badge,
  Circle,
  Copy,
  Eye,
  EyeOff,
  Film,
  GripVertical,
  Image as ImageIcon,
  Lock,
  Minus,
  PenTool,
  Square,
  Star,
  Trash2,
  Type,
  Unlock,
} from 'lucide-react';
import { useEditor } from '../lib/store';
import type { Layer } from '../types';

const LAYERS_STYLES = `
.sb-lyr {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  background: var(--bg-panel, #E8E4D9);
  color: var(--ink, #2D2D2D);
  user-select: none;
  font-family: var(--font-sans, 'Segoe UI Variable', 'Segoe UI', system-ui, sans-serif);
}
.sb-lyr-hdr {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 7px 10px 6px;
  border-bottom: 1px solid var(--border-hair, #C8C2B4);
  flex-shrink: 0;
}
.sb-lyr-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  font-weight: 900;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--ink-strong, #1A1A1A);
}
.sb-lyr-count {
  font-family: var(--font-mono, monospace);
  font-size: 10px;
  font-weight: 800;
  padding: 1px 5px;
  border-radius: 999px;
  background: var(--bg-panel-deep, #DFD9CA);
  color: var(--ink-muted, #635F56);
}
.sb-lyr-quick {
  display: inline-flex;
  align-items: center;
  gap: 3px;
}
.sb-lyr-add-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 22px;
  padding: 0 5px;
  border: 1.5px solid var(--border-ink, #2D2D2D);
  border-radius: 4px;
  background: var(--bg-surface, #FFFFFF);
  color: var(--ink-strong, #1A1A1A);
  font-size: 10px;
  font-weight: 800;
  cursor: pointer;
  box-shadow: 0 1px 0 var(--border-ink, #2D2D2D);
}
.sb-lyr-add-btn:hover {
  background: var(--bg-surface-warm, #FAF8F3);
}
.sb-lyr-add-btn:active {
  transform: translateY(1px);
  box-shadow: none;
}
.sb-lyr-list {
  flex: 1 1 auto;
  overflow-y: auto;
  padding: 6px 7px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  background: var(--bg-surface-warm, #FAF8F3);
  margin: 6px 8px 4px;
  border: 1.5px solid var(--border-hair, #C8C2B4);
  border-radius: var(--r-sm, 4px);
}
.sb-lyr-row {
  position: relative;
  display: flex;
  align-items: center;
  gap: 5px;
  height: 32px;
  padding: 0 5px 0 3px;
  border: 1.5px solid transparent;
  border-radius: 4px;
  background: var(--bg-paper, #F3F0E8);
  cursor: pointer;
  flex-shrink: 0;
  transition: background 80ms ease, border-color 80ms ease;
}
.sb-lyr-row:hover {
  background: var(--bg-hover, #E2DDD0);
}
.sb-lyr-row.selected {
  background: var(--bg-surface, #FFFFFF);
  border-color: var(--border-ink, #2D2D2D);
  box-shadow: inset 3px 0 0 var(--selection, #1976D2), 1px 1px 0 rgba(45,45,45,0.12);
}
.sb-lyr-row.dragging {
  opacity: 0.45;
  border-style: dashed;
  border-color: var(--accent, #D32F2F);
}
.sb-lyr-row.hidden-layer {
  opacity: 0.55;
}
.sb-lyr-drop-line {
  position: absolute;
  left: 2px;
  right: 2px;
  height: 2.5px;
  background: var(--accent, #D32F2F);
  border-radius: 2px;
  pointer-events: none;
  z-index: 5;
}
.sb-lyr-drop-line.before { top: -3px; }
.sb-lyr-drop-line.after { bottom: -3px; }
.sb-lyr-grip {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 14px;
  height: 24px;
  color: var(--ink-subtle, #8C867B);
  cursor: grab;
  flex-shrink: 0;
}
.sb-lyr-grip:active {
  cursor: grabbing;
}
.sb-lyr-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  border-radius: 3px;
  background: var(--bg-panel-deep, #DFD9CA);
  color: var(--ink-strong, #1A1A1A);
  flex-shrink: 0;
}
.sb-lyr-name-wrap {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
}
.sb-lyr-name {
  font-size: 11.5px;
  font-weight: 700;
  color: var(--ink-strong, #1A1A1A);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sb-lyr-sub {
  font-family: var(--font-mono, monospace);
  font-size: 9.5px;
  color: var(--ink-muted, #635F56);
  line-height: 1;
}
.sb-lyr-rename-input {
  width: 100%;
  height: 22px;
  padding: 0 5px;
  border: 1.5px solid var(--selection, #1976D2);
  border-radius: 3px;
  background: #FFFFFF;
  color: var(--ink-strong, #1A1A1A);
  font-size: 11.5px;
  font-weight: 700;
  outline: none;
}
.sb-lyr-acts {
  display: inline-flex;
  align-items: center;
  gap: 1px;
  flex-shrink: 0;
}
.sb-lyr-act {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  border: none;
  border-radius: 3px;
  background: transparent;
  color: var(--ink-muted, #635F56);
  cursor: pointer;
  padding: 0;
}
.sb-lyr-act:hover:not(:disabled) {
  background: rgba(45,45,45,0.1);
  color: var(--ink-strong, #1A1A1A);
}
.sb-lyr-act.active-state {
  color: var(--ink-strong, #1A1A1A);
}
.sb-lyr-act.del:hover:not(:disabled) {
  background: var(--accent, #D32F2F);
  color: #FFFFFF;
}
.sb-lyr-act:disabled {
  opacity: 0.3;
  cursor: not-allowed;
}
.sb-lyr-empty {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  text-align: center;
  padding: 12px;
  font-size: 11px;
  color: var(--ink-subtle, #8C867B);
  font-style: italic;
}
.sb-lyr-bg-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin: 2px 8px 8px;
  padding: 6px 8px;
  border: 1.5px solid var(--border-hair, #C8C2B4);
  border-radius: var(--r-sm, 4px);
  background: var(--bg-paper, #F3F0E8);
  cursor: pointer;
  flex-shrink: 0;
}
.sb-lyr-bg-row.selected {
  background: var(--bg-surface, #FFFFFF);
  border-color: var(--border-ink, #2D2D2D);
  box-shadow: inset 3px 0 0 var(--selection, #1976D2);
}
.sb-lyr-checker {
  width: 18px;
  height: 18px;
  border-radius: 3px;
  border: 1.5px solid var(--border-ink, #2D2D2D);
  background-image:
    linear-gradient(45deg, #D8D3C8 25%, transparent 25%),
    linear-gradient(-45deg, #D8D3C8 25%, transparent 25%),
    linear-gradient(45deg, transparent 75%, #D8D3C8 75%),
    linear-gradient(-45deg, transparent 75%, #D8D3C8 75%);
  background-size: 8px 8px;
  background-position: 0 0, 0 4px, 4px -4px, -4px 0;
  background-color: #FFFFFF;
  flex-shrink: 0;
}
.sb-lyr-bg-toggle {
  height: 22px;
  padding: 0 7px;
  border: 1.5px solid var(--border-ink, #2D2D2D);
  border-radius: 999px;
  background: var(--bg-surface, #FFFFFF);
  color: var(--ink-strong, #1A1A1A);
  font-size: 10px;
  font-weight: 800;
  cursor: pointer;
}
.sb-lyr-bg-toggle:hover {
  background: var(--ink, #2D2D2D);
  color: #FFFFFF;
}
`;

function LayerTypeIcon({ layer }: { layer: Layer }) {
  if (layer.type === 'text') return <Type size={12} />;
  if (layer.type === 'freehand') return <PenTool size={12} />;
  if (layer.type === 'image') return <ImageIcon size={12} />;
  if (layer.type === 'video') return <Film size={12} />;
  // Shape layer sub-icons
  switch (layer.shape) {
    case 'ellipse':
      return <Circle size={12} />;
    case 'line':
      return <Minus size={12} />;
    case 'arrow':
      return <ArrowRight size={12} />;
    case 'star':
      return <Star size={12} />;
    case 'badge':
      return <Badge size={12} />;
    default:
      return <Square size={12} />;
  }
}

export function LayersPanel() {
  const {
    state,
    addTextLayer,
    addShapeLayer,
    addImageLayerFromAsset,
    pickAndImportMedia,
    updateLayer,
    duplicateLayer,
    deleteLayer,
    reorderLayers,
    selectLayer,
    setTool,
    setCanvasBg,
  } = useEditor();

  const { layers, selectedLayerId, canvasBg, timeline, mediaBin } = state;

  // Render top = frontmost (reverse of bottom-to-top state.layers array)
  const displayLayers = useMemo(() => [...layers].reverse(), [layers]);

  // Inline rename state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState('');

  // Auto-add newly imported image as an ImageLayer when clicking "+Img"
  const pendingImgImportRef = useRef<Set<string> | null>(null);
  useEffect(() => {
    const prevIds = pendingImgImportRef.current;
    if (!prevIds) return;
    const newlyAddedImg = mediaBin.find((a) => a.kind === 'image' && !prevIds.has(a.id));
    if (newlyAddedImg) {
      pendingImgImportRef.current = null;
      addImageLayerFromAsset(newlyAddedImg);
    }
  }, [mediaBin, addImageLayerFromAsset]);

  const handleAddImageClick = async () => {
    const existingImageIds = new Set(mediaBin.filter((a) => a.kind === 'image').map((a) => a.id));
    pendingImgImportRef.current = existingImageIds;
    await pickAndImportMedia('image');
    // Fallback if user cancelled or in browser mock mode with an existing image
    window.setTimeout(() => {
      if (pendingImgImportRef.current) {
        pendingImgImportRef.current = null;
      }
    }, 300);
  };

  // Pointer-based smooth drag-and-drop reordering (rock-solid in WebView2!)
  const rowRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const [dragFromDisplayIdx, setDragFromDisplayIdx] = useState<number | null>(null);
  const [dropSlot, setDropSlot] = useState<{ idx: number; pos: 'before' | 'after' } | null>(null);

  const startRowDrag = (e: ReactPointerEvent<HTMLElement>, displayIdx: number) => {
    if (e.button !== 0 || displayLayers.length < 2) return;
    e.preventDefault();
    e.stopPropagation();

    const target = e.currentTarget;
    try {
      target.setPointerCapture(e.pointerId);
    } catch {
      // Synthetic pointer events may lack an active pointer ID
    }
    const startY = e.clientY;
    let dragging = false;
    let latestSlot: { idx: number; pos: 'before' | 'after' } | null = null;

    const computeSlot = (clientY: number) => {
      let best: { idx: number; pos: 'before' | 'after'; dist: number } | null = null;
      displayLayers.forEach((l, i) => {
        const el = rowRefs.current.get(l.id);
        if (!el) return;
        const r = el.getBoundingClientRect();
        const mid = r.top + r.height / 2;
        const pos: 'before' | 'after' = clientY < mid ? 'before' : 'after';
        const dist = Math.abs(clientY - mid);
        if (!best || dist < best.dist) {
          best = { idx: i, pos, dist };
        }
      });
      return best ? { idx: (best as { idx: number; pos: 'before' | 'after' }).idx, pos: (best as { idx: number; pos: 'before' | 'after' }).pos } : null;
    };

    const onMove = (ev: PointerEvent) => {
      if (!dragging && Math.abs(ev.clientY - startY) < 4) return;
      if (!dragging) {
        dragging = true;
        setDragFromDisplayIdx(displayIdx);
      }
      latestSlot = computeSlot(ev.clientY);
      setDropSlot(latestSlot);
    };

    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);

      if (dragging && latestSlot) {
        let targetDisplayIdx =
          latestSlot.pos === 'before' ? latestSlot.idx : latestSlot.idx + 1;
        if (targetDisplayIdx > displayIdx) targetDisplayIdx -= 1;
        targetDisplayIdx = Math.max(0, Math.min(displayLayers.length - 1, targetDisplayIdx));

        if (targetDisplayIdx !== displayIdx) {
          const storeFrom = layers.length - 1 - displayIdx;
          const storeTo = layers.length - 1 - targetDisplayIdx;
          reorderLayers(storeFrom, storeTo);
        }
      }

      setDragFromDisplayIdx(null);
      setDropSlot(null);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  const commitRename = (layerId: string) => {
    const trimmed = editDraft.trim();
    if (trimmed) updateLayer(layerId, { name: trimmed });
    setEditingId(null);
  };

  return (
    <section className="layers-panel sb-lyr" aria-label="Layers Panel">
      <style>{LAYERS_STYLES}</style>

      {/* Header with Quick Add Mini-Buttons */}
      <div className="sb-lyr-hdr">
        <div className="sb-lyr-title">
          <span>LAYERS</span>
          <span className="sb-lyr-count">{layers.length}</span>
        </div>

        <div className="sb-lyr-quick">
          <button
            type="button"
            className="sb-lyr-add-btn"
            title="Add Text Layer (T)"
            onClick={() => addTextLayer()}
          >
            +T
          </button>
          <button
            type="button"
            className="sb-lyr-add-btn"
            title="Add Shape Layer (U)"
            onClick={() => addShapeLayer()}
          >
            +Shape
          </button>
          <button
            type="button"
            className="sb-lyr-add-btn"
            title="Freehand Brush Tool (P)"
            onClick={() => setTool('pen')}
          >
            +Draw
          </button>
          <button
            type="button"
            className="sb-lyr-add-btn"
            title="Add Image Overlay Layer (I)"
            onClick={handleAddImageClick}
          >
            +Img
          </button>
        </div>
      </div>

      {/* Reorderable Layer Stack (Top = Frontmost) */}
      <div className="sb-lyr-list" role="listbox" aria-label="Layer stack">
        {displayLayers.length === 0 ? (
          <div className="sb-lyr-empty">
            No layers yet — drop a video/image or click +T / +Shape above.
          </div>
        ) : (
          displayLayers.map((layer, displayIdx) => {
            const isSelected = layer.id === selectedLayerId;
            const isDragging = dragFromDisplayIdx === displayIdx;
            const hasCustomTiming =
              layer.type !== 'video' &&
              (layer.startSec > 0.02 || layer.endSec < timeline.durationSec - 0.02);

            return (
              <div
                key={layer.id}
                ref={(el) => {
                  if (el) rowRefs.current.set(layer.id, el);
                  else rowRefs.current.delete(layer.id);
                }}
                role="option"
                aria-selected={isSelected}
                className={`sb-lyr-row${isSelected ? ' selected' : ''}${
                  isDragging ? ' dragging' : ''
                }${!layer.visible ? ' hidden-layer' : ''}`}
                onClick={() => selectLayer(layer.id)}
                onDoubleClick={() => {
                  setEditingId(layer.id);
                  setEditDraft(layer.name);
                }}
              >
                {dropSlot?.idx === displayIdx && dropSlot.pos === 'before' && (
                  <div className="sb-lyr-drop-line before" />
                )}
                {dropSlot?.idx === displayIdx && dropSlot.pos === 'after' && (
                  <div className="sb-lyr-drop-line after" />
                )}

                <span
                  className="sb-lyr-grip"
                  title="Drag to reorder layer"
                  onPointerDown={(e) => startRowDrag(e, displayIdx)}
                >
                  <GripVertical size={12} />
                </span>

                <span className="sb-lyr-icon" title={layer.type}>
                  <LayerTypeIcon layer={layer} />
                </span>

                <div className="sb-lyr-name-wrap">
                  {editingId === layer.id ? (
                    <input
                      type="text"
                      className="sb-lyr-rename-input"
                      autoFocus
                      value={editDraft}
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => setEditDraft(e.target.value)}
                      onBlur={() => commitRename(layer.id)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') commitRename(layer.id);
                        else if (e.key === 'Escape') setEditingId(null);
                      }}
                    />
                  ) : (
                    <>
                      <span className="sb-lyr-name" title={`${layer.name} (double-click to rename)`}>
                        <bdi>{layer.name}</bdi>
                      </span>
                      {hasCustomTiming && (
                        <span className="sb-lyr-sub">
                          {layer.startSec.toFixed(1)}s–{layer.endSec.toFixed(1)}s
                        </span>
                      )}
                    </>
                  )}
                </div>

                <div className="sb-lyr-acts" onClick={(e) => e.stopPropagation()}>
                  <button
                    type="button"
                    className={`sb-lyr-act${!layer.visible ? ' active-state' : ''}`}
                    title={layer.visible ? 'Hide layer' : 'Show layer'}
                    aria-label={layer.visible ? 'Hide layer' : 'Show layer'}
                    onClick={() => updateLayer(layer.id, { visible: !layer.visible })}
                  >
                    {layer.visible ? <Eye size={13} /> : <EyeOff size={13} />}
                  </button>

                  <button
                    type="button"
                    className={`sb-lyr-act${layer.locked ? ' active-state' : ''}`}
                    title={layer.locked ? 'Unlock layer' : 'Lock layer'}
                    aria-label={layer.locked ? 'Unlock layer' : 'Lock layer'}
                    onClick={() => updateLayer(layer.id, { locked: !layer.locked })}
                  >
                    {layer.locked ? <Lock size={12} /> : <Unlock size={12} />}
                  </button>

                  <button
                    type="button"
                    className="sb-lyr-act"
                    disabled={layer.type === 'video'}
                    title={layer.type === 'video' ? 'Single video track' : 'Duplicate layer'}
                    aria-label="Duplicate layer"
                    onClick={() => duplicateLayer(layer.id)}
                  >
                    <Copy size={12} />
                  </button>

                  <button
                    type="button"
                    className="sb-lyr-act del"
                    title="Delete layer"
                    aria-label="Delete layer"
                    onClick={() => deleteLayer(layer.id)}
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Pinned Bottom Canvas Background Row with 1-Click Transparent / Solid Toggle */}
      <div
        className={`sb-lyr-bg-row${selectedLayerId === null ? ' selected' : ''}`}
        onClick={() => selectLayer(null)}
        title="Click to inspect Canvas Background"
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
          {canvasBg.mode === 'transparent' ? (
            <span className="sb-lyr-checker" />
          ) : (
            <span
              style={{
                width: 18,
                height: 18,
                borderRadius: 3,
                border: '1.5px solid var(--border-ink, #2D2D2D)',
                background: canvasBg.color,
                flexShrink: 0,
              }}
            />
          )}
          <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
            <span style={{ fontSize: 11.5, fontWeight: 800, color: 'var(--ink-strong, #1A1A1A)' }}>
              Canvas Background
            </span>
            <span style={{ fontSize: 10, color: 'var(--ink-muted, #635F56)' }}>
              {canvasBg.mode === 'transparent' ? 'Alpha Transparent' : `Solid ${canvasBg.color}`}
            </span>
          </div>
        </div>

        <button
          type="button"
          className="sb-lyr-bg-toggle"
          title="Toggle Transparent / Solid canvas background"
          onClick={(e) => {
            e.stopPropagation();
            setCanvasBg({
              mode: canvasBg.mode === 'transparent' ? 'solid' : 'transparent',
            });
          }}
        >
          {canvasBg.mode === 'transparent' ? 'Alpha' : 'Solid'}
        </button>
      </div>
    </section>
  );
}

export default LayersPanel;
