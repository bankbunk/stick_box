import { useId, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, Copy, ExternalLink, FolderOpen, X } from 'lucide-react';
import { bridge } from '../lib/bridge';
import { formatKiB } from '../lib/format';
import { useEditor } from '../lib/store';
import { useModalDialog } from '../lib/useModalDialog';
import { TELEGRAM_MAX_BYTES, type BackdropMode } from '../types';

export function ExportPreviewModal() {
  const {
    state,
    exportPreviewOpen,
    setExportPreviewOpen,
    pushToast,
  } = useEditor();

  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [backdrop, setBackdrop] = useState<BackdropMode>('checker');

  const result = state.lastExport;
  const open = exportPreviewOpen && Boolean(result?.ok);

  useModalDialog(ref, open, () => setExportPreviewOpen(false), true);

  const sizeBytes = result?.sizeBytes ?? 0;
  const withinLimit = result?.withinLimit ?? sizeBytes <= TELEGRAM_MAX_BYTES;
  const backdropClass =
    backdrop === 'tg-dark'
      ? 'tg-dark-bg'
      : backdrop === 'tg-light'
        ? 'tg-light-bg'
        : 'checker-bg';

  const copyPath = async () => {
    if (!result?.outputPath) return;
    try {
      await navigator.clipboard.writeText(result.outputPath);
      pushToast('Copied sticker path to clipboard', 'ok');
    } catch {
      pushToast(result.outputPath, 'info');
    }
  };

  return (
    <dialog
      ref={ref}
      className="studio-dialog"
      aria-labelledby={titleId}
      {...({ closedby: 'any' } as Record<string, string>)}
    >
      <div className="dlg-head">
        <h1 id={titleId} className="dlg-title">
          Sticker Export Ready
        </h1>
        <button
          type="button"
          className="btn btn-icon btn-ghost"
          onClick={() => setExportPreviewOpen(false)}
          aria-label="Close Preview"
        >
          <X size={15} />
        </button>
      </div>

      <div className="dlg-body scroller">
        <div className="export-preview-stage">
          <div className="segmented" role="group" aria-label="Preview background">
            <button
              type="button"
              className={`seg-btn${backdrop === 'checker' ? ' active' : ''}`}
              onClick={() => setBackdrop('checker')}
            >
              Checkerboard
            </button>
            <button
              type="button"
              className={`seg-btn${backdrop === 'tg-light' ? ' active' : ''}`}
              onClick={() => setBackdrop('tg-light')}
            >
              Telegram Light
            </button>
            <button
              type="button"
              className={`seg-btn${backdrop === 'tg-dark' ? ' active' : ''}`}
              onClick={() => setBackdrop('tg-dark')}
            >
              Telegram Dark
            </button>
          </div>

          <div className={`export-preview-frame ${backdropClass}`}>
            {open && result?.previewUrl ? (
              <video
                key={result.previewUrl}
                src={result.previewUrl}
                autoPlay
                loop
                muted
                playsInline
              />
            ) : (
              <div className="stack-xs" style={{ textAlign: 'center', padding: 16 }}>
                <CheckCircle2 size={32} color="var(--ok)" style={{ margin: '0 auto' }} />
                <span style={{ fontWeight: 700, fontSize: 12 }}>
                  Exported WebM (Preview available in Tauri app)
                </span>
              </div>
            )}
          </div>

          <div className="export-stats-grid">
            <div className="stat-tile">
              <span className="stat-k">File Size</span>
              <span
                className="stat-v"
                style={{ color: withinLimit ? 'var(--ok)' : 'var(--accent)' }}
              >
                {formatKiB(sizeBytes)}
              </span>
            </div>
            <div className="stat-tile">
              <span className="stat-k">Duration</span>
              <span className="stat-v">
                {(result?.durationSec ?? 0).toFixed(2)}s
                {result?.patchedDurationMs ? ' ★' : ''}
              </span>
            </div>
            <div className="stat-tile">
              <span className="stat-k">Frame Rate</span>
              <span className="stat-v">
                {result?.actualFps ?? 30} fps{result?.hasAlpha ? ' · α' : ''}
              </span>
            </div>
            <div className="stat-tile">
              <span className="stat-k">Encode</span>
              <span className="stat-v">
                {result?.passesRun ?? 2}p · {((result?.elapsedMs ?? 0) / 1000).toFixed(1)}s
              </span>
            </div>
          </div>

          {!withinLimit && (
            <div
              className="export-warn"
              role="alert"
              style={{
                borderColor: 'var(--accent)',
                background: 'var(--accent-soft)',
                color: 'var(--accent)',
                display: 'flex',
                alignItems: 'center',
                gap: 7,
              }}
            >
              <AlertTriangle size={14} style={{ flexShrink: 0 }} />
              <span>
                Exceeds Telegram&apos;s 256 KiB limit ({formatKiB(sizeBytes)}). Shorten duration or
                enable Auto-Fit to fit under 256 KiB.
              </span>
            </div>
          )}

          {result?.patchedDurationMs != null && (
            <div className="badge warn" style={{ width: '100%', justifyContent: 'center' }}>
              Long Sticker Patch Applied: Matroska Duration set to {result.patchedDurationMs}ms
            </div>
          )}

          {result?.outputPath && (
            <div className="info-card" style={{ width: '100%' }}>
              <div className="row-between">
                <span className="info-k">Saved File</span>
                <button type="button" className="btn btn-xs btn-ghost" onClick={copyPath}>
                  <Copy size={11} />
                  <span>Copy Path</span>
                </button>
              </div>
              <div
                className="mono"
                style={{
                  fontSize: 11,
                  wordBreak: 'break-all',
                  color: 'var(--ink)',
                }}
              >
                {result.outputPath}
              </div>
            </div>
          )}
        </div>
      </div>

      <div className="dlg-foot">
        <div className="row">
          {result?.outputPath && (
            <>
              <button
                type="button"
                className="btn btn-sm btn-ink"
                onClick={() => {
                  bridge
                    .revealPath(result.outputPath!)
                    .catch((e) => pushToast(`Could not open folder: ${String(e)}`, 'err'));
                }}
              >
                <FolderOpen size={13} />
                <span>Reveal in Explorer</span>
              </button>
              <button
                type="button"
                className="btn btn-sm btn-soft"
                onClick={() => {
                  bridge
                    .openFile(result.outputPath!)
                    .catch((e) => pushToast(`Could not open file: ${String(e)}`, 'err'));
                }}
              >
                <ExternalLink size={13} />
                <span>Open File</span>
              </button>
            </>
          )}
        </div>
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => setExportPreviewOpen(false)}
          data-autofocus
        >
          Close
        </button>
      </div>
    </dialog>
  );
}
