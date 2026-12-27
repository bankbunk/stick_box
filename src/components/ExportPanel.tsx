import {
  AlertTriangle,
  CheckCircle2,
  ChevronRight,
  Eye,
  Film,
  RotateCcw,
  SlidersHorizontal,
  Sparkles,
  Square,
} from 'lucide-react';
import { estimateQualityBudget, formatKiB } from '../lib/format';
import { useEditor } from '../lib/store';
import { useAnchoredPopover } from '../lib/useAnchoredPopover';
import {
  CANVAS_SIZE,
  DEFAULT_EXPORT_CONFIG,
  type ScalingAlgo,
  type VideoLayer,
} from '../types';
import { StudioStepper } from './StudioStepper';

interface ExportPanelProps {
  onOpenFfmpegSettings?: () => void;
}

export function ExportPanel({ onOpenFfmpegSettings }: ExportPanelProps) {
  const {
    state,
    system,
    settings,
    setDurationSec,
    setExportConfig,
    startExport,
    cancelExport,
    setExportPreviewOpen,
    pushToast,
  } = useEditor();

  const resetPop = useAnchoredPopover({ align: 'end' });

  const { exportConfig, timeline, canvasBg, exportActive, exportProgress, lastExport } = state;

  const videoLayer = state.layers.find((l): l is VideoLayer => l.type === 'video' && l.visible);
  // #23: resolve dimensions & alpha directly from the first visible VideoLayer's asset
  const visibleVideoAsset = videoLayer
    ? state.mediaBin.find((a) => a.id === videoLayer.assetId) ?? null
    : null;
  const hasVideo = Boolean(visibleVideoAsset && videoLayer);
  const videoHasTransparentEdges = (() => {
    if (!videoLayer || !visibleVideoAsset) return false;
    if (videoLayer.maskKind !== 'none') return true;
    if (videoLayer.opacity < 0.999) return true;
    if (Math.abs(((videoLayer.rotationDeg % 360) + 360) % 360) > 0.01) return true;
    const vw = Math.max(1, visibleVideoAsset.width);
    const vh = Math.max(1, visibleVideoAsset.height);
    const baseScale = Math.max(CANVAS_SIZE / vw, CANVAS_SIZE / vh);
    const sw = vw * baseScale * videoLayer.zoom;
    const sh = vh * baseScale * videoLayer.zoom;
    const left = CANVAS_SIZE / 2 + videoLayer.panX - sw / 2;
    const top = CANVAS_SIZE / 2 + videoLayer.panY - sh / 2;
    return left > 0.5 || left + sw < CANVAS_SIZE - 0.5 || top > 0.5 || top + sh < CANVAS_SIZE - 0.5;
  })();

  const hasAlpha =
    canvasBg.mode === 'transparent' &&
    (!hasVideo || videoHasTransparentEdges || Boolean(visibleVideoAsset?.hasAlpha));

  const budget = estimateQualityBudget(timeline.durationSec, exportConfig, hasAlpha, hasVideo);
  const maxDuration = exportConfig.longStickerMode ? 60 : 3;
  const isLongClip = timeline.durationSec > 3.0;
  const ffmpegMissing = system !== null && !system.ffmpegReady;

  return (
    <section className="export-panel" aria-label="Export Configuration">
      <div className="panel-head">
        <h2 className="panel-title">
          <span>Export</span>
        </h2>
        <span className={`badge ${exportConfig.mode === 'auto_fit' ? 'ok' : 'warn'}`}>
          {exportConfig.mode === 'auto_fit' ? 'Auto ≤ 255.4 KiB' : 'Manual'}
        </span>
      </div>

      <div className="export-body scroller">
        {ffmpegMissing && (
          <div className="ffmpeg-warn-banner" role="alert">
            <span className="row" style={{ gap: 5 }}>
              <AlertTriangle size={14} color="var(--warn)" />
              <span>FFmpeg not installed</span>
            </span>
            {onOpenFfmpegSettings && (
              <button
                type="button"
                className="btn btn-xs btn-ink"
                onClick={onOpenFfmpegSettings}
              >
                Install
              </button>
            )}
          </div>
        )}

        {/* Live Smart Quality Budget Card */}
        <div className="autofit-card">
          <div className="row-between">
            <span className="section-label">
              <Sparkles size={12} />
              <span>Quality Budget</span>
            </span>
            <span
              className={`badge ${
                budget.tier === 'crisp'
                  ? 'ok'
                  : budget.tier === 'over'
                    ? 'accent'
                    : 'warn'
              }`}
            >
              {budget.tierLabel}
            </span>
          </div>

          <div className="budget-track" aria-label="Estimated quality budget">
            <div
              className={`budget-fill ${budget.tier}`}
              style={{ width: `${budget.fillPct}%` }}
            />
          </div>

          <div className="row-between" style={{ fontSize: 10.5 }}>
            <span className="mono muted">{budget.hint}</span>
            <span className="mono" style={{ fontWeight: 700 }}>
              512×512
            </span>
          </div>
        </div>

        {/* Sticker Duration */}
        <div className="stack-xs">
          <div className="section-label">
            <span>Duration (sec)</span>
            <span className="mono subtle">0.5s – {maxDuration}s</span>
          </div>
          <StudioStepper
            value={timeline.durationSec}
            min={0.5}
            max={maxDuration}
            step={0.1}
            decimals={3}
            suffix="s"
            disabled={exportActive}
            ariaLabel="Sticker duration in seconds"
            onChange={(v) => setDurationSec(v, true)}
          />
        </div>

        {/* Long Sticker Mode (>3s) */}
        <label className="toggle-row">
          <div className="stack-xs" style={{ gap: 1 }}>
            <span style={{ fontSize: 11.5, fontWeight: 700 }}>Long Sticker Mode (&gt;3s)</span>
            <span style={{ fontSize: 10, color: 'var(--ink-muted)' }}>
              {isLongClip
                ? 'Matroska patched → 0.42s for Telegram'
                : 'Allows 3s–60s clips under 256 KiB'}
            </span>
          </div>
          <input
            type="checkbox"
            checked={exportConfig.longStickerMode}
            disabled={exportActive}
            onChange={(e) => setExportConfig({ longStickerMode: e.target.checked })}
            style={{ position: 'absolute', opacity: 0, pointerEvents: 'none' }}
          />
          <span className={`toggle-pill${exportConfig.longStickerMode ? ' on' : ''}`} />
        </label>

        {isLongClip && (
          <div className="export-warn" role="status">
            Long sticker ({timeline.durationSec.toFixed(1)}s) · Duration patched to 420.69ms for
            Telegram
          </div>
        )}

        {/* Collapsible Advanced / Manual Overrides */}
        <details className="studio-details">
          <summary>
            <span className="row">
              <SlidersHorizontal size={12} />
              <span>Advanced Overrides</span>
            </span>
            <ChevronRight size={13} className="details-chevron" />
          </summary>
          <div className="studio-details-body">
            <div className="row-between">
              <span className="section-label">Rate Control Mode</span>
              <button
                ref={resetPop.triggerRef}
                id={resetPop.triggerId}
                type="button"
                className="btn btn-icon-xs btn-ghost"
                disabled={exportActive}
                style={resetPop.triggerStyle}
                popoverTarget={resetPop.popoverId}
                onMouseDown={(e) => e.preventDefault()}
                title="Reset export overrides to defaults"
                aria-label="Reset export overrides"
              >
                <RotateCcw size={11} />
              </button>
              <div
                ref={resetPop.popoverRef}
                id={resetPop.popoverId}
                className={`pop-panel confirm-pop ${resetPop.alignClass}`}
                style={resetPop.popoverStyle}
                {...({ popover: 'auto' } as Record<string, string>)}
              >
                <div className="confirm-pop-text">Reset export overrides to defaults?</div>
                <div className="row" style={{ justifyContent: 'flex-end' }}>
                  <button
                    type="button"
                    className="btn btn-xs btn-soft"
                    onClick={() => resetPop.close()}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    className="btn btn-xs btn-ink"
                    onClick={() => {
                      setExportConfig({
                        ...DEFAULT_EXPORT_CONFIG,
                        longStickerMode: settings.longStickerMode,
                        targetMaxBytes: settings.targetMaxBytes,
                        sweetSpotMinBytes: settings.sweetSpotMinBytes,
                        patchDurationMs: settings.patchDurationMs,
                        scalingAlgo: settings.scalingAlgo,
                        cpuUsed: settings.defaultCpuUsed,
                      });
                      resetPop.close();
                      pushToast('Export overrides reset', 'info');
                    }}
                  >
                    Reset
                  </button>
                </div>
              </div>
            </div>
            <div className="stack-xs">
              <div className="segmented" role="group" aria-label="Rate control mode">
                <button
                  type="button"
                  className={`seg-btn${exportConfig.mode === 'auto_fit' ? ' active' : ''}`}
                  disabled={exportActive}
                  onClick={() => setExportConfig({ mode: 'auto_fit' })}
                >
                  Auto-Fit 255 KiB
                </button>
                <button
                  type="button"
                  className={`seg-btn${exportConfig.mode === 'manual' ? ' active' : ''}`}
                  disabled={exportActive}
                  onClick={() => setExportConfig({ mode: 'manual' })}
                >
                  Manual
                </button>
              </div>
            </div>

            {exportConfig.mode === 'manual' && (
              <>
                <div className="grid-2">
                  <div className="stack-xs">
                    <span className="section-label">CRF (15–50)</span>
                    <StudioStepper
                      compact
                      value={exportConfig.manualCrf}
                      min={15}
                      max={50}
                      step={1}
                      disabled={exportActive}
                      ariaLabel="Manual CRF"
                      onChange={(v) => setExportConfig({ manualCrf: v })}
                    />
                  </div>
                  <div className="stack-xs">
                    <span className="section-label">Bitrate (kbps)</span>
                    <StudioStepper
                      compact
                      value={exportConfig.manualBitrateKbps}
                      min={60}
                      max={2000}
                      step={20}
                      disabled={exportActive}
                      ariaLabel="Manual bitrate kbps"
                      onChange={(v) => setExportConfig({ manualBitrateKbps: v })}
                    />
                  </div>
                </div>

                <div className="grid-2">
                  <div className="stack-xs">
                    <span className="section-label">FPS Cap</span>
                    <StudioStepper
                      compact
                      value={exportConfig.manualFps}
                      min={10}
                      max={30}
                      step={1}
                      disabled={exportActive}
                      ariaLabel="Manual FPS"
                      onChange={(v) => setExportConfig({ manualFps: v })}
                    />
                  </div>
                  <label className="check-line" style={{ alignSelf: 'end', paddingBottom: 4 }}>
                    <input
                      type="checkbox"
                      checked={exportConfig.twoPass}
                      disabled={exportActive}
                      onChange={(e) => setExportConfig({ twoPass: e.target.checked })}
                    />
                    <span>2-Pass</span>
                  </label>
                </div>
              </>
            )}

            <div className="stack-xs">
              <div className="section-label">
                <span>VP9 Speed (cpu-used)</span>
                <span className="mono">{exportConfig.cpuUsed}</span>
              </div>
              <input
                type="range"
                className="studio-range"
                min={0}
                max={5}
                step={1}
                disabled={exportActive}
                value={exportConfig.cpuUsed}
                onChange={(e) => setExportConfig({ cpuUsed: Number(e.target.value) })}
              />
              <div className="row-between" style={{ fontSize: 9.5, color: 'var(--ink-subtle)' }}>
                <span>0 · Best quality</span>
                <span>5 · Fastest</span>
              </div>
            </div>

            <label className="stack-xs">
              <span className="section-label">Scaling Algorithm</span>
              <select
                className="select sm"
                disabled={exportActive}
                value={exportConfig.scalingAlgo}
                onChange={(e) => setExportConfig({ scalingAlgo: e.target.value as ScalingAlgo })}
              >
                <option value="lanczos">Lanczos (Sharpest)</option>
                <option value="bicubic">Bicubic (Balanced)</option>
                <option value="bilinear">Bilinear (Smooth)</option>
              </select>
            </label>
          </div>
        </details>
      </div>

      {/* Sticky Footer: Last Result Pill + Primary Generate CTA / Live Progress */}
      <div className="export-foot">
        {lastExport?.ok && !exportActive && (
          <button
            type="button"
            className={`last-export-pill${lastExport.withinLimit === false ? ' warn' : ''}`}
            onClick={() => setExportPreviewOpen(true)}
            title="Preview exported .webm sticker"
          >
            <span className="row">
              <CheckCircle2 size={13} />
              <span>
                {lastExport.sizeBytes != null ? formatKiB(lastExport.sizeBytes) : 'Exported'}
                {lastExport.actualFps ? ` · ${lastExport.actualFps}fps` : ''}
              </span>
            </span>
            <span className="row">
              <Eye size={12} />
              <span>Preview</span>
            </span>
          </button>
        )}

        {exportActive && exportProgress ? (
          <div className="export-progress-box">
            <div className="row-between">
              <span style={{ fontSize: 11, fontWeight: 800, textTransform: 'uppercase' }}>
                {exportProgress.phase === 'refining'
                  ? `Refining #${exportProgress.attempt}`
                  : exportProgress.phase === 'patching'
                    ? 'Patching WebM'
                    : `Pass ${exportProgress.passNumber}/${exportProgress.totalPasses}`}
              </span>
              <span className="mono" style={{ fontSize: 11, fontWeight: 700 }}>
                {Math.round(exportProgress.pct)}%
              </span>
            </div>

            <div className="export-bar-track">
              <div
                className="export-bar-fill"
                style={{ width: `${Math.max(4, Math.min(100, exportProgress.pct))}%` }}
              />
            </div>

            <div className="row-between" style={{ fontSize: 10, color: 'var(--ink-muted)' }}>
              <span className="mono">
                {exportProgress.bitrateKbps}k · {exportProgress.fps}fps
                {exportProgress.estBytes ? ` · ~${formatKiB(exportProgress.estBytes)}` : ''}
              </span>
              <button
                type="button"
                className="btn btn-xs btn-accent"
                onClick={cancelExport}
              >
                <Square size={9} />
                <span>Cancel</span>
              </button>
            </div>
          </div>
        ) : (
          <button
            type="button"
            className="btn btn-ink btn-cta-generate"
            disabled={ffmpegMissing}
            title={ffmpegMissing ? 'Install FFmpeg in Settings → Updates & System to export' : undefined}
            onClick={startExport}
          >
            <Film size={15} />
            <span>Generate Sticker</span>
          </button>
        )}
      </div>
    </section>
  );
}
