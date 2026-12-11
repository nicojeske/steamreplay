# How should Claude Code reach SteamReplay?

Research for wayfinder ticket #4 (map #1). Feeds the grilling ticket #7, which makes the final choice.
Researched 2026-12-11 against the code at `0ce782d` (v0.5.0) and the primary docs linked inline.

## Gist

Almost all of the analysis code is already plain Rust; only `src-tauri/src/commands.rs` (a thin wrapper layer) and the preview stack depend on Tauri. Extracting a Tauri-free core crate is the main cost, and every option that works without the GUI needs it. On top of that core, a **JSON CLI + a Claude Code skill** is the cheapest path, works on Windows, and fits the plugin/marketplace flow on a private repo. An **MCP stdio server** is a thin second front-end over the same core (small extra effort) and mainly buys inline images and typed tools. An MCP server *inside the running Tauri app* is the weakest fit.

## 1. What can run headless today

Measured by reading `src-tauri/src` (10.2k lines).

| Area | Coupling to Tauri | Notes |
|---|---|---|
| `steam/` (`locate`, `recordings`, `mpd`, `timeline`) | None | Plain fns taking paths. `list_sessions`, `get_session`, `markers_for` are directly callable. Only the recordings-root override comes from the Tauri store (`commands::discover`). |
| `media/` analysis (`audio`, `pyramid`, `spikes`, `chunks`) | Almost none | One `tauri::async_runtime::spawn_blocking` in `media/mod.rs:267` (replace with `tokio::task::spawn_blocking`). Progress is a `ProgressFn` closure, not a Tauri `Channel`. |
| `media/laughter` (mel, tract model, curve, `regions`) | None | `Model::load(path)` and `analyze(paths, dir, inv, ..)` are plain. The command layer only resolves the model path via `app.path().resolve("models/mn10_as.onnx", Resource)`. |
| `media/ffmpeg.rs` | None | `locate(override_dir)` searches override dir, then next to `current_exe()`, then `PATH`. Works for any binary installed in the app folder. |
| `media/thumbs.rs` (`frame`, `create`) | None | Frame extraction by chunk index, cached JPEG. Granularity is one chunk, not arbitrary time; "frame at t" needs a small new fn. |
| `media/export.rs` | None in the fns; the command wrapper uses `PreviewState` for hwaccel capabilities | Clip export itself can run headless. |
| `labels.rs` | None | Atomic JSON files under a directory it is given. A good precedent for a highlights store. |
| `media/preview/` (live transcode, `replay://` protocol) | Heavy (`AppHandle`, URI scheme, `tauri::async_runtime::spawn`) | Not needed for Claude; stays in the app. |
| `commands.rs` (1335 lines, ~60 commands) | All of it | Resolves: settings store (`settings.json` via `tauri-plugin-store`), cache dir (`app_cache_dir()/steamreplay/{waveform,laughter,thumbs}`), data dir (labels), model resource path. Jobs/cancel via `MediaState` + `Channel<Progress>`. |

So headless needs (a) five path lookups (settings file, cache dir, data dir, model path, ffmpeg dir) as plain functions, and (b) the orchestration in `commands.rs` (cached analysis, laughter, regions) re-expressed without `State`/`Channel`. Cache files are plain files keyed by session id and chunk range, so a CLI and the app share caches if they use the same directories (the app identifier is `de.steamreplay.app`).

### Second binary vs workspace split

- **Second `[[bin]]` in the same crate:** feasible, but the crate's `[lib]` depends on `tauri` (+ plugins, `tauri-specta`), so a CLI linking the lib drags in the Tauri/GTK/WebKit stack on Linux. Making `tauri` optional behind a feature means gating `commands.rs`, `preview/protocol.rs`, `lib.rs` and `build.rs`. It also needs `default-run` in `Cargo.toml`; the Tauri CLI errors with "make sure you have a `package > default-run`" otherwise ([tauri-cli `rust.rs`](https://github.com/tauri-apps/tauri/blob/dev/crates/tauri-cli/src/interface/rust.rs)).
- **Workspace split (recommended):** `steamreplay-core` (steam/, media/ minus preview, labels, error), `src-tauri` (app: commands, preview, lib), plus a CLI (and later an MCP bin). `specta::Type` derives stay in core (specta is not Tauri). Mostly file moves, `pub` visibility and the handful of path/`spawn_blocking` replacements. This is the real prerequisite; roughly one milestone, mostly mechanical. The `src/bindings.ts` export test in `lib.rs` must keep working.
- **Bundling:** reading the bundler source, every non-main binary of the cargo package is packed into the installer (`settings.binaries()` is iterated in [`debian.rs`](https://github.com/tauri-apps/tauri/blob/dev/crates/tauri-bundler/src/bundle/linux/debian.rs) and [`nsis/mod.rs`](https://github.com/tauri-apps/tauri/blob/dev/crates/tauri-bundler/src/bundle/windows/nsis/mod.rs)); verify with one real build. A binary from a different workspace package would instead be an `externalBin` sidecar, named `<name>-<target-triple>[.exe]` ([Tauri sidecar docs](https://v2.tauri.app/develop/sidecar/)). So: CLI as an extra `[[bin]]` of the `src-tauri` package (depending on `steamreplay-core`, not using the Tauri lib) vs sidecar is an implementation detail for later.
- **Do not reuse the GUI exe with arguments.** `main.rs` sets `windows_subsystem = "windows"`, and Tauri's CLI plugin page says "production apps are not able to write text back to the calling console by default" ([plugin docs](https://v2.tauri.app/plugin/cli/)); that plugin is also not a headless mechanism (its JS path needs a window). A separate console-subsystem binary is the clean way on Windows.

### Locating ffmpeg and the model outside Tauri

- **ffmpeg/ffprobe:** `ffmpeg::locate` works unchanged. The Windows sidecar sits next to the app exe (`tauri.windows.conf.json` `externalBin`), so a CLI installed in the same folder finds it via `current_exe()`. Linux uses system ffmpeg (the AUR package has `depends=('ffmpeg' ...)`). Add an env var / flag mirroring the app's `ffmpegDir` setting.
- **Model `mn10_as.onnx`:** bundled as a Tauri resource (`resources/models/*` to `models/`). Outside Tauri the CLI must find the resource dir itself: next to the exe on Windows; on a Linux deb under `/usr/lib/<productName>/` (not verified against a built package). Use a fixed lookup order: `--model`, `STEAMREPLAY_MODEL`, `models/` next to the exe, the Linux resource dir, then `src-tauri/resources/models/` for dev. Any future transcription model needs the same logic.

## 2. What Claude Code gives us (primary sources)

Claude Code docs, fetched 2026-12-11.

- **MCP (stdio):** `claude mcp add [options] <name> -- <command> [args...]`. Scopes: local (default, `~/.claude.json`), project (`.mcp.json`, committed), user. Project servers prompt for approval in interactive sessions. `${VAR}` / `${VAR:-default}` expansion in `command`/`args`/`env`. On Windows, shutdown closes stdin then ends the process tree ([MCP docs](https://code.claude.com/docs/en/mcp)). Plugins can bundle MCP servers in `.mcp.json` using `${CLAUDE_PLUGIN_ROOT}`/`${CLAUDE_PLUGIN_DATA}`; tools are named `mcp__plugin_<plugin>_<server>__<tool>` ([components](https://code.claude.com/docs/en/plugins/components.md)).
- **MCP output limits:** warning above 10,000 tokens; default max 25,000 tokens (`MAX_MCP_OUTPUT_TOKENS`); text results over 50,000 characters are saved to a file and replaced by its path unless the tool sets `_meta["anthropic/maxResultSizeChars"]` (ceiling 500,000). Server instructions and upfront tool descriptions are cut at 4,096 characters; tool search defers tool definitions ([MCP docs](https://code.claude.com/docs/en/mcp), "MCP output limits and warnings", "Scale with MCP tool search").
- **MCP images:** PNG/JPEG/GIF/WebP in a tool result are shown inline (possibly downscaled); since v2.1.283 the original is also saved under `~/.claude/projects/.../tool-results/` and its path given to Claude; "Tools that return image data are still subject to `MAX_MCP_OUTPUT_TOKENS`" ([MCP docs](https://code.claude.com/docs/en/mcp#images-in-tool-results)). MCP spec: image content is base64 `data` + `mimeType` ([tools spec](https://modelcontextprotocol.io/specification/2025-06-18/server/tools)).
- **Reading images from disk:** Read returns PNG/JPEG/GIF/WebP "as visual content that Claude can see", resizing large ones; refuses files over 128 MB ([tools reference](https://code.claude.com/docs/en/tools-reference.md)). A CLI that writes JPEGs to a cache dir and prints their paths is enough; Claude can issue several Reads in parallel.
- **Large text via Bash:** inline up to about 30,000 characters by default (`BASH_MAX_OUTPUT_LENGTH`, ceiling 150,000; `bashOutputMaxChars` up to 128,000); beyond that Claude gets a file path plus a 2,000-character preview. Read: 25,000 tokens per call, 256 KB per file by default ([tools reference](https://code.claude.com/docs/en/tools-reference.md)). Design implication for CLI and MCP alike: compact, ranked, paged JSON (top-N moments, laughter curve downsampled or as regions), not raw arrays; a long recording's curve is thousands of floats.
- **Skills:** `SKILL.md` plus supporting files; `allowed-tools: Bash(steamreplay-cli *)` pre-approves commands while the skill is active; `${CLAUDE_SKILL_DIR}` for bundled scripts; keep `SKILL.md` under 500 lines ([skills docs](https://code.claude.com/docs/en/skills)). Project skills live in `.claude/skills/<name>/SKILL.md`, so committing one to the repo needs no distribution for the dev.
- **Plugins:** a directory with `.claude-plugin/plugin.json` bundling skills, agents, hooks, MCP servers and a `bin/` folder that is put on the Bash tool's `PATH` while the plugin is enabled ([components](https://code.claude.com/docs/en/plugins/components.md)). `CLAUDE_PLUGIN_DATA` survives updates. Nothing in the plugin system fetches per-OS binaries; shipping a Rust binary in `bin/` means managing per-OS builds yourself, so the CLI should come with the app install instead.
- **Marketplaces and private repos:** a marketplace is a git repo with `.claude-plugin/marketplace.json`; it can live in the app repo (relative `./` plugin source) and be private. Claude Code runs `git` with the user's existing credentials (SSH key, or an HTTPS credential helper such as `gh auth login` + `gh auth setup-git`); there is no token field; background auto-update is off by default; updates ship only when `version` changes ([create](https://code.claude.com/docs/en/plugins/create-marketplace.md), [host](https://code.claude.com/docs/en/plugins/host-marketplace.md)). For the dev alone, `--plugin-dir` or `.claude/skills` suffices.
- **Rust MCP SDK:** `rmcp` is "the official Rust SDK for the Model Context Protocol" (`modelcontextprotocol/rust-sdk`); crates.io 3.13.0, MSRV 1.88 (our edition-2024 code is fine); `#[tool_router]`/`#[tool]` macros, `service.serve(stdio())`, `CallToolResult` with image blocks ([repo](https://github.com/modelcontextprotocol/rust-sdk)). Stdio rule: the server MUST NOT write anything but MCP messages to stdout; logs go to stderr ([transport spec](https://modelcontextprotocol.io/specification/2025-06-18/basic/transports)). The app currently logs to stdout via `tauri-plugin-log`, so the core must log to stderr in MCP mode.
- **Streamable HTTP** (needed if MCP lived inside the running app, since Claude Code spawns stdio servers itself): the spec requires validating `Origin` and binding to 127.0.0.1 ([transports](https://modelcontextprotocol.io/specification/2025-06-18/basic/transports)); Claude Code connects with `--transport http`.

## 3. Options compared

Core-crate extraction is a shared prerequisite of every GUI-less option, so effort rows exclude it.

| | (a) MCP stdio, separate binary | (b) MCP inside running Tauri app | (c) JSON CLI + skill/plugin | (d) CLI first, MCP wrapper later (or both from day one) |
|---|---|---|---|---|
| Works without GUI | Yes | No: app must be open; Claude Code spawns stdio itself, so the app needs an HTTP listener (or a stdio shim talking to the app) | Yes | Yes |
| Windows | Console-subsystem bin; Claude Code closes stdin and kills the tree on exit | Loopback HTTP listener with Origin check; firewall behaviour untested | Console bin; paths with spaces/backslashes in skill commands; Bash tool vs PowerShell tool differences | As (c) |
| Distribution | Bin ships in installer; each user runs `claude mcp add` (or project `.mcp.json`, approval prompt); command path differs per OS | Fixed port/token to hand to `.mcp.json`; settings UI | CLI comes with the app (on `PATH` on Linux via deb/AUR; on Windows install dir must be on `PATH` or resolved by the skill); skill in repo `.claude/skills/` for the dev, same-repo private marketplace plugin for teammates | (c) now; MCP added later without changing the CLI |
| Frames to Claude | Inline MCP image content (base64) plus saved original path; counts against the 25k-token limit, so few frames per call; may also return paths | Same as (a) | JPEG files in cache, paths printed, Claude uses `Read`; one Read per image (parallelisable), or one contact-sheet JPEG per moment | As (c); MCP could add inline images |
| Large text | One result per call, paged by tool design; over 50k chars goes to a file (or raise via `maxResultSizeChars`) | Same | Bash inline up to ~30k chars, then file + preview; `--out file` for dumps | Same |
| Batch over recordings | Batch tool or per-recording calls; a long call blocks the turn, no progress to the model | n/a | Natural: shell loops, background Bash; also callable from the Python experiments in `experiments/moments/` (judge/label bonus) | Same as (c) |
| Permissions / UX | `mcp__...` permission rules; typed schemas; server instructions capped at 4,096 chars, so a skill is still needed for the workflow | Same as (a) | `allowed-tools: Bash(steamreplay-cli *)` through the skill; the dev can run the same commands by hand | Same |
| Effort | Small-medium (`rmcp` tools, image handling, stderr logging, paging) | Medium-large (HTTP listener, auth token, settings UI, shared state with GUI) | Small (`clap` + JSON of existing types, a frame fn, a highlights store, skill markdown) | (c); MCP wrapper small-medium extra |
| Main risks | Per-OS wiring for `claude mcp add`; image token cost; minutes-long laughter analysis inside one call; no CLI for scripts | Couples the workflow to the GUI; local HTTP surface | Windows `PATH`/shell quirks; one process spawn per call (model load about 1 s, but curves are cached on disk, so only a first run pays); needs output-size discipline | Two surfaces to keep consistent if both are built |

Cross-cutting notes:

- **Long analysis:** laughter over a full recording is the slow step; waveform from cache, spikes and markers are fast. Prime the cache before the interactive session (`analyze --all`, or from the app); the cache is shared, so "analyse in the app, query from Claude" already works.
- **Concurrent writers:** the app and the CLI may run together. Caches are write-once files; the settings store belongs to the app (CLI reads it read-only or uses its own config); the highlights store needs atomic writes as in `labels.rs`.
- **Highlights store:** the same for every option: a JSON file per recording in the app data dir (precedent: `labels.rs`, `app_data_dir/labels/`), written through one core function so CLI, MCP and later the app UI agree. Schema is a separate decision; a recap needs recording id, start/end, kind, reason, source signals, optional transcript quote, maybe frame paths.
- **Live recordings:** `commands::is_live` exists; the interface should tell Claude when a recording is still being written.

## 4. Recommendation (for #7 to confirm or overturn)

1. **Extract the core crate first** (workspace split, Tauri-free `steamreplay-core`, plain path-resolution fns). Required by (a), (c), (d); also the natural home for transcription and highlights code.
2. **Build (c)/(d): a `steamreplay-cli` console binary with JSON output, plus a Claude Code skill**, first as a project skill in this repo, later as a plugin in a same-repo private marketplace if teammates use Claude Code. Why: smallest effort; no per-OS `claude mcp add` wiring; works on Windows without the GUI; usable from scripts and the Python judge experiments; frames as JPEG paths read with the native `Read` tool; the workflow knowledge has to live in a skill anyway.
3. **Keep MCP as an optional thin layer** over the same core (rmcp, stdio), added only if Bash/Read proves clumsy (too many round trips for frames) or teammates want one-line install. Do not build (b): it needs the GUI open, adds an HTTP surface, and offers nothing the CLI does not.
4. Whatever the transport, shape the surface for Claude's limits: ranked and paged results, downsampled curves, `--out` files, small JPEG frames (optionally contact sheets), explicit `live`/`analysed` flags.

Illustrative commands (to be shaped in #7): `sessions`, `session <id>` (markers, duration, analysed flags), `analyze <id> [--laughter]`, `moments <id>` (spikes + laughs + markers, ranked), `curve <id> --kind laughter --from --to`, `frames <id> --at t1,t2 [--sheet]`, `transcript <id> --from --to`, `highlight add|list|rm`, `export <id> --from --to`.

## 5. New open questions for the map

- **Transcript ownership:** if transcription is a core/CLI command, the "shipping models on Windows" topic shares the model-location logic above.
- **CLI on Windows:** install dir on `PATH` or resolved by the skill; and how teammates get private-repo releases at all.
- **Frame API:** arbitrary-time frames and contact sheets are new code (`thumbs::frame` is chunk-granular); frames-per-moment budget belongs to the cost ticket.
- **Highlights store and app UI:** location, schema, and how the running app notices new highlights (file watch vs reload).
- **Core split side effects:** the `src/bindings.ts` export test in `lib.rs` and CI must survive it.
- **Unverified here:** the Linux resource dir of the model in the deb; whether extra `[[bin]]` targets ship in NSIS/deb (read from bundler source, needs one real build); Windows Bash-vs-PowerShell behaviour of Claude Code for the skill's command strings.
