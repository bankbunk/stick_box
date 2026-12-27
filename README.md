# Stick Box

Portable desktop **Telegram Video Sticker Studio** for Windows, built with **Tauri v2**, **Rust**, **React 19 / TypeScript**, and **FFmpeg**.

## Highlights

- **Smart Bi-Directional 256 KiB Auto-Fit (`libvpx-vp9`)**: Automatically targets Telegram's 256 KiB (`262,144 B`) video sticker limit (`255.4 KiB` safe cap) in **both** directions — nudging bitrate down if an encode overshoots, and pushing quality **up** when a clip undershoots (with a saturation guard so visually lossless clips finish quickly), reusing Pass-1 statistics across retries.
- **Long Sticker Mode (> 3s)**: Supports clips up to 60 seconds with proactive Auto-FPS escalation (`30 → 24 → 20 → 15 → 12 → 10 fps`, strictly keeping `512×512`) and spec-compliant Matroska `Duration` header patching (`420.69 ms`).
- **True Transparency & Video-Less Stickers**: Export `yuva420p` transparent-background stickers with shapes, freehand drawings, image overlays, rounded/circle video masks, and text — with or without a video layer.
- **Zero-Lag Frame Scrubbing**: Automatic background H.264 short-GOP scrub proxies served over an in-process localhost HTTP/1.1 Range-206 media server + instant keyframe & dense timeline filmstrips.
- **Full RTL / Multilingual Typography & Fast System Fonts**: Two-tier Windows DirectWrite font enumerator with instant cached startup (`<3 ms` warm, `~24 ms` cold) and RTL script detection, plus 100% WYSIWYG HTML5 Canvas → RGBA PNG compositing.
- **Multi-File Media Bin & Portable Saved Projects**: Drag-and-drop multiple videos and images without replacing your active clip, and explicitly save visual projects (`projects/<id>/` with cached canvas thumbnails and zero-copy NTFS hardlinked assets).
- **100% Portable & Self-Updating**: Everything lives beside `StickBox.exe` — settings, saved projects, proxy/thumbnail cache, bundled FFmpeg, and a standalone SHA-256 verified in-place updater (`StickBox-Updater.exe`).

## Portable Folder Layout

```text
StickBox/
├── StickBox.exe                # Main Tauri v2 desktop app
├── StickBox-Updater.exe        # Standalone SHA-256 verified updater
├── version.txt                 # Installed version
├── settings.json               # User preferences
├── bin/                        # Bundled FFmpeg, ffprobe & runtime DLLs
│   ├── ffmpeg.exe
│   ├── ffprobe.exe
│   └── ffmpeg-release.json
├── projects/                   # Explicitly saved portable sticker projects
│   └── prj_<id>/
│       ├── project.json
│       ├── preview.png
│       └── assets/
└── cache/                      # Bounded auto-pruned runtime cache
    ├── proxies/                # Fast H.264 scrub proxies
    ├── thumbs/                 # Filmstrips & media thumbnails
    ├── fonts-cache.json        # DirectWrite system font index
    └── temp/                   # Ephemeral export scratch files
```

If the folder containing `StickBox.exe` is read-only, user data automatically falls back to `%APPDATA%\StickBox`.

## Auto-Updater

- **In-App**: Open **Settings → Updates & System** to check for Stick Box or FFmpeg updates and install with one click.
- **Standalone CLI**: Run `StickBox-Updater.exe` directly to update the app in place, or `StickBox-Updater.exe --ffmpeg` to refresh `./bin/` FFmpeg.
- Updates verify SHA-256 hashes against `SHA256SUMS.txt`, atomically swap `StickBox.exe` with automatic rollback on failure, and preserve `settings.json`, `projects/`, `cache/`, and `bin/`.

## Building from Source (Windows)

### Prerequisites
- Node.js 22+
- Rust stable (`x86_64-pc-windows-msvc`) + Visual Studio Build Tools (C++ workload + Windows SDK)
- `ffmpeg.exe` & `ffprobe.exe` (in `./bin/` or on `PATH`)

### Development & Production Commands

```powershell
# Install frontend dependencies
npm ci

# Run frontend dev server (with browser preview mock)
npm run dev

# Type-check & build frontend bundle
npm run build

# Run Rust unit tests
cargo test --manifest-path src-tauri/Cargo.toml
cargo test --manifest-path updater/Cargo.toml

# Build portable StickBox.exe & StickBox-Updater.exe
npx -y @tauri-apps/cli@2 build --no-bundle
cargo build --release --manifest-path updater/Cargo.toml
```

GitHub Actions (`.github/workflows/build-release.yml`) automatically runs tests, builds both executables on `windows-latest`, bundles FFmpeg (`libvpx-vp9` + `libx264`), uploads portable artifacts, and publishes GitHub Releases on `v*` tags.
