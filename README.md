# SteamReplay

Finds the good moments in your **Steam Game Recording** background recordings, and in those of Nightcap, and exports them as MP4 clips.

- A library of Steam's background recordings and saved clips and of Nightcap's recordings (found by themselves), with thumbnails, game groups and a search by game and date.
- An editor-style workspace: a large video preview with a timeline below it that has a track each for highlights, moments, your exports and the recording's markers, and in a Nightcap recording for each of its Tracks (hover it to see the video at that point). The moments where people laugh are ranked in a side panel (found by a small audio model that runs offline; the loud parts are the fallback). Detection can be tuned per game. Every panel can be resized or hidden.
- Set in and out points and export exactly that range: it is re-encoded to H.264, HEVC or AV1 and cut on the frames you chose, at original quality or with a size preset such as Discord. Press `C` at the start and the end of a dull stretch to cut it out; the clip joins what is left with short crossfades. Exports and uploads run in the background while you keep browsing; the Jobs panel shows how far they are, and *Copy file* there puts a finished clip on the clipboard, ready to paste into a chat.
- Keyboard-driven (`?` lists every shortcut), with dark and light themes. The ground behind the panels takes its colours from the open recording.

Everything runs locally. SteamReplay only reads Steam's and Nightcap's folders and never changes them.

<!-- TODO: screenshot (docs/screenshot.png) -->

## Install on Windows

1. Download `SteamReplay_x.y.z_x64-setup.exe` from the [latest release](https://github.com/nicojeske/steamreplay/releases/latest).
2. Run it. It installs for your user only, so it does **not** need admin rights and shows no UAC prompt.
3. **SmartScreen:** Windows may show "Windows protected your PC". Click **More info → Run anyway**. This appears because the installer is not code-signed. It is not a sign of a problem.
4. Start SteamReplay from the Start menu.

ffmpeg comes with the installer. If WebView2 is missing (rare on Windows 10/11), the installer installs it.

If you installed an older test build from a CI artifact, uninstall it first (*Settings → Apps*), because it may be a per-machine install that would sit next to the new one.

Antivirus software may scan the bundled `ffmpeg.exe` the first time it runs. That only makes the first analysis slower.

### Updates
SteamReplay checks for a new version a few seconds after it starts. When there is one, it offers **Install and restart**. If an export or upload is running, the update waits until it is done. You can also check by hand in *Settings → About*, where the installed version is shown too.

## Install on Linux

### Arch Linux and derivatives (recommended)

Install [`steamreplay-bin`](https://aur.archlinux.org/packages/steamreplay-bin) from the AUR, e.g. `paru -S steamreplay-bin`. It uses the system WebKitGTK, GStreamer and ffmpeg, so video decoding is hardware-accelerated like in `pnpm tauri dev`. Updates come through the AUR helper; the in-app updater is off.

### AppImage (distros with glibc 2.43 or newer)

That is Ubuntu 26.04 and anything as new; `ldd --version` shows yours. On an older distro the app does not start.

The AppImage brings its own WebKitGTK and GStreamer, so the preview may play at a low frame rate without hardware decoding.

Download `SteamReplay_x.y.z_amd64.AppImage` from the [latest release](https://github.com/nicojeske/steamreplay/releases/latest), make it executable and run it:

```sh
chmod +x SteamReplay_*.AppImage
./SteamReplay_*.AppImage
```

- It needs a system **ffmpeg** with HEVC, AAC and libx264 (most distro builds have them). The AppImage does not include ffmpeg.
- Without FUSE, run it with `--appimage-extract-and-run`.
- On NVIDIA + Wayland, the app sets `__NV_DISABLE_EXPLICIT_SYNC=1` by itself (avoids the `Error 71` crash and keeps hardware compositing). Elsewhere it sets `WEBKIT_DISABLE_DMABUF_RENDERER=1`. If the window is blank or flickers, start it with `WEBKIT_DISABLE_DMABUF_RENDERER=1`.
- The AppImage updates itself like the Windows build. A `.deb` built from source does not.

## Where files go

| What | Windows | Linux |
|---|---|---|
| Exports (default) | Steam's export folder (*Steam → Settings → Game Recording*), else *Videos*. Can be changed in Settings. | same |
| Caches (waveforms, thumbnails, preview videos) | `%LOCALAPPDATA%\de.steamreplay.app` | `~/.cache/de.steamreplay.app` |
| Settings | `%APPDATA%\de.steamreplay.app` | `~/.local/share/de.steamreplay.app` |
| Logs | `%LOCALAPPDATA%\de.steamreplay.app\logs` | `~/.local/share/de.steamreplay.app/logs` |

You can clear the caches in *Settings → Storage*. Uninstalling does not delete settings or caches.

## Development

Tauri 2 (Rust) with a React and TypeScript frontend, plus ffmpeg as an external process.

You need Rust (stable), Node (LTS), pnpm and the [Tauri prerequisites](https://tauri.app/start/prerequisites/). On Linux you also need a system ffmpeg.

```sh
pnpm install
pnpm fetch-ffmpeg     # Windows only: downloads the bundled ffmpeg sidecar
pnpm fetch-model      # the laughter model (needs `gh auth login` or GH_TOKEN: the repo is private)
pnpm tauri dev
```

Checks (CI runs the same ones): `pnpm check` runs rustfmt, clippy, the Rust tests, the `bindings.ts` diff, ESLint and tsc, and fails on the first problem. `pnpm check:rust` runs only the Rust part.

Without the model, the app falls back to loud moments and the model tests are skipped. `cargo test` regenerates `src/bindings.ts`. Commit it when it changes.

The Rust code is a workspace: the app in `src-tauri`, the Tauri-free `steamreplay-core` in `src-tauri/core`, and `steamreplay-cli` in `src-tauri/cli`, a JSON command line for Claude Code that works with the app closed. Install it with `cargo install --path src-tauri/cli`, then run `steamreplay-cli info` to see which folders, ffmpeg and model it finds.

**Gathering highlights with Claude Code.** Install the CLI as above (again after pulling CLI changes), fetch the models with `pnpm fetch-model` and `pnpm fetch-asr-model`, and check that `steamreplay-cli info` finds ffmpeg, `laughterModel`, `asrModel` and `vadModel`. Then open Claude Code in the repo and type `/gather-highlights`, optionally with a hint such as `Friday` or `again <game>`. The skill (`.claude/skills/gather-highlights`) starts one `highlight-reader` subagent (`.claude/agents`, on Opus) per recording. The permission allow rules live in `.claude/settings.json`.

Every push to `main` runs the checks on Linux and Windows and, in a job of its own, builds the app for release on both, with the Windows installer as a workflow artifact (`.github/workflows/build.yml`). The release builds also save the Rust caches that the release workflow restores.

## Releasing

1. `pnpm check:ui` (Linux): drives the real app through its main flows. CI doesn't run it. What it needs is in `research/ui-driving.md`.
2. `pnpm bump 0.3.0`: sets the version in `package.json`, `Cargo.toml` and `Cargo.lock`, commits `release: v0.3.0` and tags `v0.3.0`.
3. `git push --follow-tags`: the `release` workflow builds a **draft** release with the installer, the AppImage, their `.sig` files and `latest.json`. A tag that does not match `package.json` fails the build. Tags with a suffix (`v0.3.0-rc.1`) become pre-releases.
4. Check the draft (install it once), then **publish** it. Installed apps only see published releases.
5. AUR: in `packaging/aur/steamreplay-bin`, set `pkgver` (and `pkgrel=1`), run `updpkgsums && makepkg --printsrcinfo > .SRCINFO`, commit, and push `PKGBUILD` and `.SRCINFO` to `ssh://aur@aur.archlinux.org/steamreplay-bin.git`. This needs the published release, because the PKGBUILD downloads its `.deb`.

**Updater signing key.** Updates are signed with a private key stored in the repo secrets `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`. The public key is in `src-tauri/tauri.conf.json`. **Keep a backup of the private key.** If it is lost, installed copies can never be updated again; everyone would have to reinstall by hand. This key is not Windows code signing. It only proves that an update comes from this repo.

## Licence

SteamReplay is licensed under the [GNU General Public License v3.0](LICENSE).

The Windows build bundles a GPL build of ffmpeg from [BtbN/FFmpeg-Builds](https://github.com/BtbN/FFmpeg-Builds). See `src-tauri/resources/ffmpeg/NOTICE.txt` (installed next to the app) for the version, licence and source.

The app ships the font [IBM Plex Sans](https://github.com/IBM/plex) under the SIL Open Font License 1.1. Its licence is `src/assets/fonts/ibm-plex-sans/OFL.txt` (installed as `licenses/IBM-Plex-Sans-OFL.txt`).
