import { useEffect, useId, useRef, useState } from 'react';
import {
  ArrowDownToLine,
  FolderOpen,
  RefreshCw,
  RotateCcw,
  Trash2,
  X,
} from 'lucide-react';
import { bridge } from '../lib/bridge';
import { formatBytes } from '../lib/format';
import { useEditor } from '../lib/store';
import { useAnchoredPopover } from '../lib/useAnchoredPopover';
import { useModalDialog } from '../lib/useModalDialog';
import type {
  AppSettings,
  ExportDestination,
  FfmpegUpdateInfo,
  ScalingAlgo,
  UpdateInfo,
} from '../types';
import { StudioStepper } from './StudioStepper';

export type SettingsTab = 'output' | 'cache' | 'updates' | 'shortcuts';

interface SettingsDialogProps {
  open: boolean;
  tab: SettingsTab;
  onTabChange: (tab: SettingsTab) => void;
  onClose: () => void;
}

const SHORTCUTS: Array<[string, string]> = [
  ['Space', 'Play / Pause sticker loop'],
  ['Home', 'Jump playhead to loop start'],
  ['← / →', 'Step 1 frame backward / forward'],
  ['Shift + ← / →', 'Step 10 frames backward / forward'],
  ['J / K / L', 'Shuttle reverse / pause / forward'],
  ['Ctrl + B / S', 'Split selected clip at playhead'],
  ['Ctrl + C / V', 'Copy / Smart paste next on lane'],
  ['Alt + Drag', 'Duplicate clip on canvas or timeline'],
  ['Ctrl + D', 'Duplicate selected layer'],
  ['Ctrl + Z / Y', 'Undo / Redo'],
  ['V / H', 'Select / Video Pan & Crop tool'],
  ['T / U / P / I', 'Text / Shape / Pen / Image overlay'],
  ['Delete', 'Delete selected layer'],
  ['Ctrl + S', 'Save project'],
  ['Ctrl + Shift + S', 'Save project as…'],
  ['Ctrl + N / O', 'New canvas / Import media'],
];

export function SettingsDialog({ open, tab, onTabChange, onClose }: SettingsDialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useModalDialog(ref, open, onClose, true);

  const {
    system,
    settings,
    cacheStats,
    taskProgress,
    saveSettings,
    resetSettings,
    clearCache,
    refreshBootstrap,
    pushToast,
  } = useEditor();

  const [checkingApp, setCheckingApp] = useState(false);
  const [installingApp, setInstallingApp] = useState(false);
  const [appUpdate, setAppUpdate] = useState<UpdateInfo | null>(null);
  const [appMsg, setAppMsg] = useState<string | null>(null);

  const [checkingFfmpeg, setCheckingFfmpeg] = useState(false);
  const [ffmpegInfo, setFfmpegInfo] = useState<FfmpegUpdateInfo | null>(null);
  const [ffmpegMsg, setFfmpegMsg] = useState<string | null>(null);
  const [customDirDraft, setCustomDirDraft] = useState<string>(settings.customOutputDir ?? '');
  const reinstallPop = useAnchoredPopover({ align: 'end' });

  useEffect(() => {
    setCustomDirDraft(settings.customOutputDir ?? '');
  }, [settings.customOutputDir]);

  const patch = (partial: Partial<AppSettings>) => {
    void saveSettings({ ...settings, ...partial });
  };

  const commitCustomDir = () => {
    const trimmed = customDirDraft.trim();
    const nextVal = trimmed.length > 0 ? trimmed : null;
    if (nextVal !== (settings.customOutputDir ?? null)) {
      patch({ customOutputDir: nextVal });
    }
  };

  const browseCustomDir = async () => {
    const dir = await bridge.pickOutputFolder('Select default sticker export folder');
    if (dir) {
      setCustomDirDraft(dir);
      patch({ customOutputDir: dir, exportDestination: 'custom' });
    }
  };

  const handleCheckApp = async () => {
    setCheckingApp(true);
    setAppMsg(null);
    try {
      const info = await bridge.checkAppUpdate();
      setAppUpdate(info);
      setAppMsg(
        info.updateAvailable
          ? `Update v${info.latestVersion} available!`
          : `You're up to date (v${info.currentVersion}).`,
      );
    } catch (e) {
      setAppMsg(`Update check failed: ${String(e)}`);
    } finally {
      setCheckingApp(false);
    }
  };

  const handleInstallApp = async () => {
    if (installingApp) return;
    setInstallingApp(true);
    try {
      setAppMsg('Downloading update & launching Stick Box Updater…');
      await bridge.installAppUpdate();
    } catch (e) {
      setAppMsg(`Failed to start updater: ${String(e)}`);
      setInstallingApp(false);
    }
  };

  const handleCheckFfmpeg = async () => {
    setCheckingFfmpeg(true);
    setFfmpegMsg(null);
    try {
      const info = await bridge.checkFfmpegUpdate();
      setFfmpegInfo(info);
      setFfmpegMsg(
        info.updateAvailable
          ? `New FFmpeg build available: ${info.latestRelease}`
          : `FFmpeg is up to date (${info.installedVersion || info.latestRelease}).`,
      );
    } catch (e) {
      setFfmpegMsg(`FFmpeg check failed: ${String(e)}`);
    } finally {
      setCheckingFfmpeg(false);
    }
  };

  const handleUpdateFfmpeg = async (force = false) => {
    setCheckingFfmpeg(true);
    setFfmpegMsg(force ? 'Reinstalling local FFmpeg binaries…' : 'Downloading & installing FFmpeg…');
    try {
      const res = await bridge.updateFfmpeg(force);
      setFfmpegMsg(res.message);
      await refreshBootstrap();
      pushToast(res.message, 'ok');
    } catch (e) {
      setFfmpegMsg(`FFmpeg update failed: ${String(e)}`);
    } finally {
      setCheckingFfmpeg(false);
    }
  };

  return (
    <dialog
      ref={ref}
      className="studio-dialog settings-wide"
      aria-labelledby={titleId}
      {...({ closedby: 'any' } as Record<string, string>)}
    >
      <div className="dlg-head">
        <h1 id={titleId} className="dlg-title">
          Settings
        </h1>
        <button
          type="button"
          className="btn btn-icon btn-ghost"
          onClick={onClose}
          aria-label="Close Settings"
        >
          <X size={15} />
        </button>
      </div>

      <div className="dlg-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          className="dlg-tab"
          aria-selected={tab === 'output'}
          onClick={() => onTabChange('output')}
        >
          Output
        </button>
        <button
          type="button"
          role="tab"
          className="dlg-tab"
          aria-selected={tab === 'cache'}
          onClick={() => onTabChange('cache')}
        >
          Cache & Defaults
        </button>
        <button
          type="button"
          role="tab"
          className="dlg-tab"
          aria-selected={tab === 'updates'}
          onClick={() => onTabChange('updates')}
        >
          Updates & System
        </button>
        <button
          type="button"
          role="tab"
          className="dlg-tab"
          aria-selected={tab === 'shortcuts'}
          onClick={() => onTabChange('shortcuts')}
        >
          Shortcuts
        </button>
      </div>

      <div className="dlg-body scroller">
        {tab === 'output' && (
          <>
            <label className="stack-xs">
              <span className="section-label">Default Export Destination</span>
              <select
                className="select"
                value={settings.exportDestination}
                onChange={(e) =>
                  patch({ exportDestination: e.target.value as ExportDestination })
                }
              >
                <option value="desktop">Desktop (Default · 1-Click Instant Export)</option>
                <option value="same_folder">Same folder as source video (Desktop for blank stickers)</option>
                <option value="custom">Custom output folder</option>
                <option value="ask">Ask each time (Save As dialog)</option>
              </select>
            </label>

            {settings.exportDestination === 'custom' && (
              <div className="stack-xs">
                <span className="section-label">Custom Output Folder</span>
                <div className="row">
                  <input
                    className="input mono"
                    value={customDirDraft}
                    placeholder="D:\Stickers"
                    onChange={(e) => setCustomDirDraft(e.target.value)}
                    onBlur={commitCustomDir}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.currentTarget.blur();
                      }
                    }}
                  />
                  <button type="button" className="btn" onClick={browseCustomDir}>
                    <FolderOpen size={13} />
                    <span>Browse</span>
                  </button>
                </div>
              </div>
            )}

            <div className="info-card">
              <div className="section-label">Bi-Directional Smart Auto-Fit Targets</div>
              <div className="info-row">
                <span className="info-k">Telegram Hard Limit</span>
                <span className="info-v">256.0 KiB (262,144 bytes)</span>
              </div>
              <div className="info-row">
                <span className="info-k">Safe Auto-Fit Cap</span>
                <span className="info-v">
                  {(settings.targetMaxBytes / 1024).toFixed(1)} KiB ({settings.targetMaxBytes.toLocaleString()} B)
                </span>
              </div>
              <div className="info-row">
                <span className="info-k">Quality Floor (Scales UP below)</span>
                <span className="info-v">
                  {(settings.sweetSpotMinBytes / 1024).toFixed(1)} KiB
                </span>
              </div>
            </div>
          </>
        )}

        {tab === 'cache' && (
          <>
            <div className="info-card">
              <div className="row-between">
                <span className="section-label">Portable Media & Proxy Cache</span>
                <button type="button" className="btn btn-sm btn-accent" onClick={clearCache}>
                  <Trash2 size={12} />
                  <span>Clear Cache</span>
                </button>
              </div>
              <div className="info-row">
                <span className="info-k">Scrub Proxies ({cacheStats?.proxyCount ?? 0} files)</span>
                <span className="info-v">{formatBytes(cacheStats?.proxyBytes ?? 0)}</span>
              </div>
              <div className="info-row">
                <span className="info-k">Filmstrips & Thumbs ({cacheStats?.thumbCount ?? 0} files)</span>
                <span className="info-v">{formatBytes(cacheStats?.thumbBytes ?? 0)}</span>
              </div>
              <div className="info-row">
                <span className="info-k">Total Cache Disk Usage</span>
                <span className="info-v">{formatBytes(cacheStats?.totalBytes ?? 0)}</span>
              </div>
            </div>

            <div className="grid-2">
              <div className="stack-xs">
                <span className="section-label">Max Proxy Cache (MiB)</span>
                <StudioStepper
                  value={settings.maxProxyCacheMb}
                  min={256}
                  max={8192}
                  step={128}
                  ariaLabel="Max proxy cache in MiB"
                  onChange={(v) => patch({ maxProxyCacheMb: v })}
                />
              </div>
              <div className="stack-xs">
                <span className="section-label">Auto-Prune Older Than (Days)</span>
                <StudioStepper
                  value={settings.maxProxyAgeDays}
                  min={1}
                  max={90}
                  step={1}
                  ariaLabel="Auto prune cache age in days"
                  onChange={(v) => patch({ maxProxyAgeDays: v })}
                />
              </div>
            </div>

            <div className="grid-2">
              <label className="stack-xs">
                <span className="section-label">Default Scaling Algorithm</span>
                <select
                  className="select"
                  value={settings.scalingAlgo}
                  onChange={(e) => patch({ scalingAlgo: e.target.value as ScalingAlgo })}
                >
                  <option value="lanczos">Lanczos (Sharpest)</option>
                  <option value="bicubic">Bicubic</option>
                  <option value="bilinear">Bilinear</option>
                </select>
              </label>

              <div className="stack-xs">
                <span className="section-label">Default VP9 Speed (0–5)</span>
                <StudioStepper
                  value={settings.defaultCpuUsed}
                  min={0}
                  max={5}
                  step={1}
                  ariaLabel="Default VP9 cpu-used"
                  onChange={(v) => patch({ defaultCpuUsed: v })}
                />
              </div>
            </div>

            <label className="check-line">
              <input
                type="checkbox"
                checked={settings.longStickerMode}
                onChange={(e) => patch({ longStickerMode: e.target.checked })}
              />
              <span>
                Enable Long Sticker Mode (&gt;3s) by default
                <span className="check-desc">
                  Allows up to 60s stickers with Matroska duration patching (420.69ms).
                </span>
              </span>
            </label>
          </>
        )}

        {tab === 'updates' && (
          <>
            <div className="info-card">
              <div className="info-row">
                <span className="info-k">Stick Box Version</span>
                <span className="info-v">
                  v{system?.appVersion ?? '0.1.0'} ({system?.portableMode ? 'Portable' : 'Installed'})
                </span>
              </div>
              <div className="info-row">
                <span className="info-k">Data Directory</span>
                <span className="info-v" title={system?.dataDir}>
                  {system?.dataDir ?? '—'}
                </span>
              </div>
              <div className="info-row">
                <span className="info-k">CPU</span>
                <span className="info-v">
                  {system ? `${system.cpuName} (${system.physicalCores}c / ${system.logicalCores}t)` : '—'}
                </span>
              </div>
              <div className="info-row">
                <span className="info-k">FFmpeg</span>
                <span className="info-v">
                  {system?.ffmpegReady
                    ? system.ffmpegVersion || 'Ready'
                    : 'Not installed (click Update FFmpeg)'}
                </span>
              </div>
            </div>

            <div className="info-card">
              <div className="row-between">
                <span className="section-label">Stick Box App Updater</span>
                <div className="row">
                  <button
                    type="button"
                    className="btn btn-sm btn-soft"
                    disabled={checkingApp || installingApp}
                    onClick={handleCheckApp}
                  >
                    <RefreshCw size={12} />
                    <span>{checkingApp ? 'Checking…' : 'Check Updates'}</span>
                  </button>
                  {appUpdate?.updateAvailable && (
                    <button
                      type="button"
                      className="btn btn-sm btn-ink"
                      disabled={installingApp}
                      onClick={handleInstallApp}
                    >
                      <ArrowDownToLine size={12} />
                      <span>
                        {installingApp ? 'Installing…' : `Install v${appUpdate.latestVersion}`}
                      </span>
                    </button>
                  )}
                </div>
              </div>
              {appMsg && <div className="muted" style={{ fontSize: 11.5 }}>{appMsg}</div>}
              {taskProgress && taskProgress.kind === 'app_update' && (
                <div className="stack-xs" style={{ marginTop: 4 }}>
                  <div className="row-between" style={{ fontSize: 11 }}>
                    <span>{taskProgress.message}</span>
                    <span className="mono">{Math.round(taskProgress.pct)}%</span>
                  </div>
                  <div className="export-bar-track">
                    <div className="export-bar-fill" style={{ width: `${taskProgress.pct}%` }} />
                  </div>
                </div>
              )}
              <label className="check-line" style={{ marginTop: 4 }}>
                <input
                  type="checkbox"
                  checked={settings.autoCheckUpdates}
                  onChange={(e) => patch({ autoCheckUpdates: e.target.checked })}
                />
                <span>Check for app updates on startup</span>
              </label>
            </div>

            <div className="info-card">
              <div className="row-between" style={{ alignItems: 'flex-start' }}>
                <div className="stack-xs" style={{ gap: 2, minWidth: 0 }}>
                  <span className="section-label">FFmpeg (VP9 + H.264)</span>
                  <span className="mono" style={{ fontSize: 11, color: 'var(--ink-muted)' }}>
                    {system?.ffmpegReady
                      ? `${system.ffmpegVersion || 'Installed'} · VP9 & H.264 ready`
                      : 'Not installed in ./bin'}
                  </span>
                  <span style={{ fontSize: 10.5, color: 'var(--ink-subtle)' }}>
                    Stored locally inside ./bin (portable — never touches system PATH).
                  </span>
                </div>
                <div className="row" style={{ flexShrink: 0 }}>
                  <button
                    type="button"
                    className="btn btn-sm btn-soft"
                    disabled={checkingFfmpeg}
                    onClick={handleCheckFfmpeg}
                  >
                    <RefreshCw size={12} />
                    <span>{checkingFfmpeg ? 'Checking…' : 'Check'}</span>
                  </button>
                  {!system?.ffmpegReady && (
                    <button
                      type="button"
                      className="btn btn-sm btn-ink"
                      disabled={checkingFfmpeg}
                      onClick={() => handleUpdateFfmpeg(false)}
                    >
                      <ArrowDownToLine size={12} />
                      <span>Install FFmpeg</span>
                    </button>
                  )}
                  {system?.ffmpegReady && ffmpegInfo?.updateAvailable && (
                    <button
                      type="button"
                      className="btn btn-sm btn-ink"
                      disabled={checkingFfmpeg}
                      onClick={() => handleUpdateFfmpeg(false)}
                    >
                      <ArrowDownToLine size={12} />
                      <span>Update FFmpeg</span>
                    </button>
                  )}
                  {system?.ffmpegReady && !ffmpegInfo?.updateAvailable && (
                    <>
                      <button
                        ref={reinstallPop.triggerRef}
                        id={reinstallPop.triggerId}
                        type="button"
                        className="btn btn-icon btn-ghost"
                        disabled={checkingFfmpeg}
                        style={reinstallPop.triggerStyle}
                        popoverTarget={reinstallPop.popoverId}
                        title="Reinstall / Repair local FFmpeg"
                        aria-label="Reinstall FFmpeg"
                      >
                        <RotateCcw size={12} />
                      </button>
                      <div
                        ref={reinstallPop.popoverRef}
                        id={reinstallPop.popoverId}
                        className={`pop-panel confirm-pop ${reinstallPop.alignClass}`}
                        style={reinstallPop.popoverStyle}
                        {...({ popover: 'auto' } as Record<string, string>)}
                      >
                        <div className="confirm-pop-text">
                          Re-download &amp; reinstall local ./bin FFmpeg binaries?
                        </div>
                        <div className="row" style={{ justifyContent: 'flex-end' }}>
                          <button
                            type="button"
                            className="btn btn-xs btn-soft"
                            onClick={() => reinstallPop.close()}
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            className="btn btn-xs btn-ink"
                            onClick={() => {
                              reinstallPop.close();
                              void handleUpdateFfmpeg(true);
                            }}
                          >
                            Reinstall
                          </button>
                        </div>
                      </div>
                    </>
                  )}
                </div>
              </div>
              {ffmpegMsg && <div className="muted" style={{ fontSize: 11.5 }}>{ffmpegMsg}</div>}
              {taskProgress && taskProgress.kind === 'ffmpeg_update' && (
                <div className="stack-xs" style={{ marginTop: 4 }}>
                  <div className="row-between" style={{ fontSize: 11 }}>
                    <span>{taskProgress.message}</span>
                    <span className="mono">{Math.round(taskProgress.pct)}%</span>
                  </div>
                  <div className="export-bar-track">
                    <div className="export-bar-fill" style={{ width: `${taskProgress.pct}%` }} />
                  </div>
                </div>
              )}
            </div>
          </>
        )}

        {tab === 'shortcuts' && (
          <div className="info-card">
            <div className="grid-2" style={{ gap: '9px 18px' }}>
              {SHORTCUTS.map(([keys, desc]) => (
                <div key={keys} className="shortcut-row">
                  <span className="shortcut-desc">{desc}</span>
                  <kbd className="shortcut-kbd">{keys}</kbd>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      <div className="dlg-foot">
        <button type="button" className="btn btn-sm btn-soft" onClick={resetSettings}>
          <RotateCcw size={12} />
          <span>Reset Defaults</span>
        </button>
        <button type="button" className="btn btn-sm btn-ink" onClick={onClose} data-autofocus>
          Done
        </button>
      </div>
    </dialog>
  );
}
