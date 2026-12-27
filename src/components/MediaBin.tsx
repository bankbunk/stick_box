import {
  Check,
  Film,
  Image as ImageIcon,
  Layers,
  ListPlus,
  PictureInPicture2,
  Plus,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { formatDurationShort } from '../lib/format';
import { useEditor } from '../lib/store';

export function MediaBin() {
  const {
    state,
    pickAndImportMedia,
    activateVideoAsset,
    appendVideoClip,
    addVideoOverlayLayer,
    addImageLayerFromAsset,
    clearVideoLayer,
    removeAsset,
  } = useEditor();

  return (
    <section className="media-bin" aria-label="Media Bin">
      <div className="panel-head">
        <h2 className="panel-title">
          <span>Media Bin</span>
          <span className="badge">{state.mediaBin.length}</span>
        </h2>
        <div className="row">
          {state.activeVideoId && (
            <button
              type="button"
              className="btn btn-xs btn-ghost"
              onClick={clearVideoLayer}
              title="Detach video to work on a pure transparent canvas"
            >
              <Sparkles size={11} />
              <span>Blank</span>
            </button>
          )}
          <button
            type="button"
            className="btn btn-xs btn-soft"
            onClick={() => pickAndImportMedia('all')}
            title="Add videos or images to Media Bin"
          >
            <Plus size={12} />
            <span>Add</span>
          </button>
        </div>
      </div>

      <div className="media-bin-body scroller">
        {state.mediaBin.length === 0 ? (
          <div className="media-bin-empty">
            <p className="media-bin-empty-title">Drop videos or PNG/WebP images</p>
            <p className="media-bin-empty-sub">
              Dropping new files adds them here without replacing your active clip. Or start
              drawing on a transparent canvas!
            </p>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => pickAndImportMedia('all')}
            >
              <Plus size={12} />
              <span>Import Media</span>
            </button>
          </div>
        ) : (
          state.mediaBin.map((asset) => {
            const isActiveVideo = asset.kind === 'video' && state.activeVideoId === asset.id;
            const isBuilding = asset.kind === 'video' && asset.proxyStatus === 'building';
            // H7: NEVER feed video .mp4/.mkv srcUrl into <img>; only render video thumbUrl when available.
            const imgThumbSrc =
              asset.kind === 'video'
                ? asset.thumbUrl || null
                : asset.thumbUrl || asset.srcUrl || null;

            return (
              <div
                key={asset.id}
                className={`media-card${isActiveVideo ? ' active' : ''}`}
                onDoubleClick={() => {
                  if (asset.kind === 'video') activateVideoAsset(asset.id);
                  else addImageLayerFromAsset(asset);
                }}
              >
                <div className="media-card-top">
                  <div
                    className={`media-thumb${asset.kind === 'image' ? ' checker-bg' : ''}`}
                    style={asset.kind === 'video' ? { background: '#222' } : undefined}
                  >
                    {imgThumbSrc ? (
                      <img
                        src={imgThumbSrc}
                        alt=""
                        loading="lazy"
                      />
                    ) : asset.kind === 'video' ? (
                      <Film size={16} color="#E8E4D9" />
                    ) : (
                      <ImageIcon size={16} color="#625E55" />
                    )}
                    <span className="media-thumb-tag">
                      {asset.kind === 'video'
                        ? asset.durationSec != null
                          ? formatDurationShort(asset.durationSec)
                          : 'VID'
                        : 'IMG'}
                    </span>
                  </div>

                  <div className="media-info">
                    <div className="media-name" title={asset.fileName}>
                      {asset.fileName}
                    </div>
                    <div className="media-meta">
                      <span>
                        {asset.width}×{asset.height}
                      </span>
                      {asset.codec && <span>· {asset.codec.toUpperCase()}</span>}
                      {asset.kind === 'video' && isBuilding && (
                        <span style={{ color: 'var(--selection)' }}>
                          · Proxy {Math.round(asset.proxyProgressPct)}%
                        </span>
                      )}
                    </div>
                    {isBuilding && (
                      <div className="media-proxy-bar">
                        <div
                          className="media-proxy-fill"
                          style={{ width: `${Math.max(6, Math.min(100, asset.proxyProgressPct))}%` }}
                        />
                      </div>
                    )}
                  </div>

                  <button
                    type="button"
                    className="btn btn-icon-xs btn-danger-ghost"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => removeAsset(asset.id)}
                    title="Remove from Media Bin"
                    aria-label={`Remove ${asset.fileName}`}
                  >
                    <Trash2 size={11} />
                  </button>
                </div>

                <div className="media-card-actions">
                  {asset.kind === 'video' ? (
                    <>
                      <button
                        type="button"
                        className={`btn btn-xs media-act-grow${isActiveVideo ? ' active' : ' btn-soft'}`}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => activateVideoAsset(asset.id)}
                        title={isActiveVideo ? 'Primary timeline clip' : 'Set as primary video clip'}
                      >
                        {isActiveVideo ? <Check size={10} /> : <Film size={10} />}
                        <span>{isActiveVideo ? 'Active' : 'Use'}</span>
                      </button>
                      <button
                        type="button"
                        className="btn btn-xs btn-soft media-act-grow"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => appendVideoClip(asset.id)}
                        title="Append sequentially after the current video clip on the timeline"
                      >
                        <ListPlus size={10} />
                        <span>+ Clip</span>
                      </button>
                      <button
                        type="button"
                        className="btn btn-xs btn-soft media-act-grow"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => addVideoOverlayLayer(asset.id)}
                        title="Add video/GIF as a Picture-in-Picture overlay layer"
                      >
                        <PictureInPicture2 size={10} />
                        <span>+ PiP</span>
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-xs btn-soft media-act-grow"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => addImageLayerFromAsset(asset)}
                      title="Add image as overlay layer on canvas"
                    >
                      <Layers size={10} />
                      <span>+ Add as Overlay</span>
                    </button>
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>
    </section>
  );
}
