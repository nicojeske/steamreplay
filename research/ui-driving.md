# How can an agent drive and observe the SteamReplay UI? (issue #43)

2026-12-23. The setup below was built and run on the dev machine (CachyOS, KDE Wayland, NVIDIA, WebKitGTK 2.54.5, tauri-driver 2.2.0). Nothing was run on Windows, in CI or under Xvfb. **[U]** = unverified or inferred.

## Recommendation

**Drive the real debug app with `tauri-driver`, on a headless display, with a seeded throwaway profile.** One command does the M5 sweep (select a suggestion, `A`, Enter, the row becomes kept) in about 8 s:

```sh
(cd src-tauri && cargo build --workspace)
node scripts/ui-check.ts            # headless
node scripts/ui-check.ts --visible  # on your display; add --slow to follow each step (about 13 s)
pnpm check:ui                       # builds, then runs every scripts/ui-check*.ts and lists what failed
```

Why this one:

- It tests the real thing: Rust commands, `replay://`, the highlights file, the exported clip, in WebKitGTK, the engine Linux users get (though not the same build as in the AppImage).
- Keys and clicks are trusted events made by the engine, so focus and shortcuts behave as for a person. The newer in-app WebDriver plugin, which Tauri's docs now recommend, emulates them in JavaScript (section 4).
- It needs no change to the app and no mock backend to keep in step with some 80 commands.

Keep vitest for logic. On Windows, Playwright over CDP looks best, but it is untested and first needs a way to keep the run out of the person's real profile (see Windows).

## The setup

- `scripts/ui-driver.ts`: `withApp(steps)` seeds, starts everything, runs the steps, stops everything. `Page` has `click(xpath)` (the XPaths come from the finders), `key(value)`, `js(body)`, `drag(xpath, dx, dy)`, `reload()` and `screenshot(name)`.
- `scripts/ui-finders.ts`: everything the checks and the trial app look for, named after what a person sees (`highlightRow(title)`, `selectionTimes(page)`, `tab(name)`). They are grouped by place in the window. It is the only file that knows the app's markup, so **a change that alters markup, a label or a title adapts the finders there**, not the checks. A check has no selector or XPath of its own; a new thing to look for gets a finder. ESLint enforces it. A finder goes by role, label and visible text where the app has them, and by class only where it doesn't.
- `scripts/fireshare-mock.ts`: a fake Fireshare the app can be connected to (see below).
- `scripts/ui-check-fireshare.ts`: approving with people, game and upload (by keys, then with the buttons), a refused upload, and the transcript editor, in about 10 s.
- `scripts/ui-check-cuts.ts`: cutting twice out of a suggestion, playing across the join, undo, and the approved clip compared with the recording, in about 12 s.
- `scripts/ui-check-export-cuts.ts`: cutting twice out of a free selection, exporting it and then uploading that file, cutting a kept highlight for an export only, and a Shift+drag over a cut suggestion, which starts a selection of its own; the clips are compared with the recording and the Clip ledger, in about 30 s. It shares helpers with the check above in `scripts/ui-cutting.ts`; key codes and `combo` are in `ui-driver.ts`.
- `scripts/ui-check-frame.ts`: the window's frame, in about 10 s. It runs every file in `scripts/ui-frame/`, each from a freshly seeded app; `node scripts/ui-check-frame.ts panels` runs one. **To check another part of the window, add a file there** (a default export `{ steps, fireshare? }`, see `panels.ts`); nothing else has to change. A part that fails is reported and the next one still runs.
- `scripts/ui-check-nightcap.ts`: a recording of Nightcap's beside one of Steam's, found through the pointer file and without the folder override: name, markers, playing, exporting, and the longest length a size limit allows with and without Tracks, with an export near it, in about a minute. `scripts/ui-nightcap.ts` makes such recordings (six streams, a tone per Track) and measures the tones in a clip.
- `scripts/ui-check-tracks.ts`: the volumes of a Nightcap recording's Tracks in the preview, while it grows and is trimmed too, and the full Mix in what is exported and approved whatever they are, in about 4 minutes with `--visible`. It listens: `scripts/ui-sound.ts` starts a PipeWire server whose only output leads nowhere, lets the app play there and measures each Track's tone in what it recorded. Without PipeWire those steps are left out, with a note.
- `scripts/ui-check-nightcap-upload.ts`: uploads of clips from a Nightcap recording name the "You are" Person, after a first try that fails and with an approved highlight, in about a minute.
- `scripts/ui-check-mix-alone.ts`: exports, a joined one and an approval from Nightcap recordings with a broken or missing Track give the Mix alone and say so, in about a minute.
- `scripts/ui-check-mic-voice.ts`: laughs of a Nightcap recording are found on the Mic and Voice Tracks and not on Other. Without the laughter model it says so and is left out.
- `scripts/ui-check-nightcap-walk.ts`: Space, the focus ring and the "changed" label of the Track sliders, and a Refresh while a Nightcap recording plays (`scripts/ui-refresh.ts`, also the frame part `refresh-playing` for Steam's).
- `scripts/ui-check-nightcap-format.ts`: Nightcap recordings whose Tracks can't be used (another format version, an unreadable `nightcap.json`) play, analyse and export with the Mix, with a note.
- `scripts/ui-check.ts`: the sweep. To check another change, write a file like it that calls `withApp`.
- `scripts/ui-trial.ts` and `ui-trial-library.ts`: the app kept open on a larger made-up library, for walking through it by hand (see "A trial run").
- Needs: ffmpeg, `cargo install tauri-driver`, `WebKitWebDriver` (part of the WebKitGTK package on Arch, `webkit2gtk-driver` on Ubuntu), and `kwin_wayland` or `Xvfb` for headless. Ports 1420, 4544 and 4545 must be free, so stop `pnpm dev` first. The Rust side must be rebuilt after a Rust change; the frontend comes from Vite.
- Each run prints its temp folder. A run that passed keeps only its screenshots and logs there; one that failed keeps everything, 80 MB and more, until a run two days later deletes it. A failed step adds `<n>-failed.png` and exits 1.

How to observe: read the PNGs, read the DOM with `page.js`, read the files on disk (`storedRecords()`), and read the clipboard of the run's own display with `clipboard(type)`. That needs `wl-clipboard` and the headless KWin; a check asks `ownClipboard()` first, so that it never copies anything onto the dev's clipboard.

### Watching it

`--visible` opens the app on the current display, at full speed; `--slow` as well pauses 0.7 s after each action. WebDriver sends events straight into the webview and never moves the system's pointer, so the script draws a yellow pointer into the page. It follows the mouse events the page receives, a ring marks each click, and a caption names each key. Moving your own mouse over the window moves it too, and your input can disturb the run. The headless run does not add any of this, so it tests the unchanged page.

The drawn pointer can distort what WebKitGTK paints around it: in the trial of 2026-12-24 a selection on the timeline looked far too wide, three times out of three, and was right without the pointer. Before you report something that is only drawn wrongly, look at it again without that layer: hide the `popover="manual"` element at the end of `<body>`, or run headless. It also leaves old playhead lines on the timeline: with the layer there, jumps leave them behind, without it none (seen 2026-12-28).

While the app's window isn't the desktop's active one (someone works elsewhere during a `--visible` run), `document.hasFocus()` is false and `:focus` and `:focus-visible` match nothing. Steps that press keys then fail: `ui-check-frame:dialogs` (Ctrl+B goes into the search field), `:clip-keys` (Enter opens the word instead of pressing the button), at times `:gags` and `:clip-loop`. A person pressing keys has the window active. Run those without `--visible`.

### What is seeded, what is faked

| Part | In the run |
|---|---|
| Steam recording | 60 s test picture and tone in Steam's DASH layout, made with ffmpeg; `recordingsRootOverride` points at it. No Steam needed. |
| Suggestions | Added through `steamreplay-cli highlights suggest`, the real write path |
| Profile (settings, highlights, caches, localStorage) | `XDG_DATA_HOME`, `XDG_CACHE_HOME` and `XDG_CONFIG_HOME` (Nightcap's pointer file) point into the temp folder. The real profile stayed untouched (checked by file times). |
| Preview, clip export | Real, nothing faked |
| Analysis | Real. The loudness pass finishes and gives one moment. The laughter model then starts but is cancelled when the short run ends; a check of laughs must wait for it. It needs `pnpm fetch-model`; without it the app stays with loudness. |
| Fireshare | Not connected by default, so approving asks only for the title and uploads nothing. With `withApp(steps, { fireshare })` it is the mock, on a local port; the real server is never called. |

The game's name still comes from the machine's own Steam library when there is one, so don't assert on it.

### The Fireshare mock

```ts
const fireshare = await mockFireshare({ tags: [{ id: 12, name: "Ben", color: null }] });   // start data; all optional
fireshare.answer("POST /api/upload/token/chunked", { status: 400, body: { error: "The disk is full." } });
fireshare.answer("GET /api/clips/*/context", { delayMs: 3000 }, { times: 1 });             // slow once, then normal
await withApp(steps, { fireshare });
```

- It has every route SteamReplay calls and keeps state: an uploaded clip is there afterwards, with a sample transcript awaiting review. `uploadedClip` changes that, for example to a clip still transcribing. A clip in the start data with another `uploader` is someone else's, and `tokenQueue: false` makes it a Fireshare from before v1.19, without the list of all clips awaiting review. Names in a clip's `reviewing` are other people who have it open now, until the check takes them out; `reportedAt` has the clips the app reported as open.
- `answer(route, …)` replaces a route's answer (status, body, headers), delays it or drops the connection, for good, `times` times, or until the function it returns is called. It throws for a route the mock doesn't have; a new route goes into `ROUTES` first. It also takes a function of the request.
- Every clip has a video to download, `sampleVideo()` unless its `video` is another file or `null`. For that route `answer` also takes `cutAfter` (breaks off after so many bytes) and `pause` (waits there until a promise is done).
- `fireshare.requests`, `requestsTo(route)`, `uploads` and `clips` show what arrived and what the server now holds.
- Upload errors: the app retries 5xx and dropped connections for 13 s before it shows them. Use a 4xx to see an error at once.
- The state of a transcribing clip is read again only every 30 s, or after another upload.
- Speaker guesses in the picker come from a cache that `steamreplay-cli` fills. The mock answers that lookup with "nobody"; script `POST /api/voices/identify` for matches.
- "Open" and Connect hand a link to the system's browser. Every run puts stand-ins for the programs that do this first in the app's `PATH`, so no tab opens on your desktop; the links are in `openedLinks`. So are the files that Play on a kept highlight or a gag hands to the video player.
- **Never press "Show in folder" for a file that exists.** It goes over D-Bus to the file manager of your own desktop, and no stand-in catches it. `clip-files` and `copy-file` press it only for a file that is gone. By hand, start the whole trial with a `dbus-daemon` of its own (a config without service folders, so that nothing gets started) and a small script that owns `org.freedesktop.FileManager1` there.

The repo's opt-in live tests (`live_review`, `live_speakers`, `live_upload`, `live_connect`) pass against it, so its answers fit the real client. It imitates Fireshare from this repo's code and tests, not from the server itself: a green run doesn't prove the real server behaves the same. One known difference: taking a confirmed name off a Speaker does not bring its old suggestion back.

### A trial run

For exploring the app step by step, instead of one scripted check. First used for the UX trial run behind issue #121.

```sh
TMPDIR=/var/tmp node scripts/ui-trial.ts --visible     # ready after about 11 s; run it in the background
curl -s --data-binary @- http://127.0.0.1:4999/ <<'JS'
await page.click(recording(MAIN_RECORDING)); await page.click(tab("Highlights"));
await key("n"); await shot("next"); log(await toasts());
JS
```

- **Library:** eight recordings and a Steam clip in a fake Steam folder. They cover two accounts, a very long name, an unnamed game, a silent recording, lost chunks, a broken manifest and an emptied session. Two more are Nightcap's, one of a shortcut and one trimmed. The main recording has markers, ten suggestions and a running gag. Fireshare is the mock, already connected; to walk the connect flow, disconnect in the settings first.
- **Screenshots:** a step ends with `shots: <file>`, everything it took tiled in one picture (needs ImageMagick's `montage`), also when it failed halfway. Look at that one file.
- **Settings:** `log(await settings("Fireshare"))` opens a section and returns what it says.
- **Finders:** every finder of `ui-finders.ts` is there by name in a step (`highlightRows(page)`, `page.click(highlightRow("…"))`); `toasts()` and `text(selector)` are shorthands. `coveredControls(page, "Jobs")` names the buttons a click would miss.
- **`TMPDIR=/var/tmp`:** a run writes about 600 MB, and `/tmp` is in RAM on many machines. Ctrl+C or SIGTERM deletes the run folder with its screenshots; start with `--keep` to keep it.
- **`TRIAL_FOOTAGE=<video>`** replaces the test picture, looped to 12 minutes. Use it to judge moments, laughs or the look of the player. The made-up tone has no laughs.
- **Sound:** the app starts muted, also after `restart()`. With a recording open, `await key("m")` turns the sound on. To check what really comes out without a sound on the speakers, run it in a mount namespace that hides the sound devices, with its own `PIPEWIRE_RUNTIME_DIR`: `pipewire`, `wireplumber -p policy` (no hardware), `pipewire-pulse`, a `module-null-sink` as the default, and `PULSE_SERVER` pointing there. `pactl list sink-inputs` shows the mute, and `parec -d <sink>.monitor` records the level.
- **`answer(…)` ends with its step**, also when the step throws. Wait inside the step until the app has shown the failure; an approve first exports for some seconds.
- **Links** the app opens are written to `openedLinks` instead of a browser, as in the checks.
- **Clip editor:** on Linux every build plays clips from a blob, so a run here tests the route that AppImage users get. Windows plays them straight from their URL.
- **Real recordings**, for scale: set `recordingsRootOverride` in a separate profile, leave Fireshare unconnected, and compare a checksum of the folder's file list before and after.

### Evidence

- Every run on the unbroken app passed: headless in 7 to 8 s, visible in 12.5 s. No processes or ports were left behind, also when interrupted after 2, 4 and 6 s. In the visible run a screenshot shows the drawn pointer on the clicked row and the key caption.
- Negative control: with the `A` shortcut moved to another key, the check failed at "timed out waiting for the title field to take the focus" and exited 1.
- A page in plain Chromium without mocks stays empty: `Cannot read properties of undefined (reading 'convertFileSrc')`, from `src/lib/replay.ts` at module load.

### Limits

- On a German keyboard layout the driver's `y` arrives as `z`, so press Ctrl+Shift+Z for a redo, not Ctrl+Y.
- Native file dialogs and links opened in the browser are outside the webview: not visible, not clickable. The window's own buttons are in the page and a double-click on the top bar maximises, but moving the window or dragging its edges needs the system's pointer, which WebDriver doesn't have. `page.resize(width, height)` sets the window's size through WebDriver instead, down to the smallest one the app allows.
- Canvas content (the waveform and the curves of the timeline) is in the screenshots, but not in the DOM. Judge it by eye or read pixels.
- Screenshots do show video. A black picture is therefore a clue, not a limit of the tool: look at the window, or ask the person watching. Known causes: test footage whose pixels aren't square (`sample_aspect_ratio` not 1:1; WebKitGTK stayed black while `currentTime` and `readyState` looked fine), and a preview still being prepared.
- The recording is H.264 at 720p. Steam's HEVC and 5K recordings, and their transcoding, are not covered.
- This uses the system's WebKitGTK. The AppImage bundles its own (Ubuntu 26.04's since v0.10.3), which WebDriver can't attach to. It still refuses `replay://` in a video element, so its clip editor plays from a blob (checked in v0.10.3).

## Windows

Untested; from the sources and the code.

- **Best fit: Playwright on the real app over CDP.** Start the app with `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9222`, then use `connectOverCDP` or the Playwright MCP with `--cdp-endpoint http://localhost:9222` (section 3).
- `tauri-driver` works too, but needs an `msedgedriver` of the WebView2 runtime's major version (section 2). `Page` could be reused then; the display and process handling in `ui-driver.ts` could not.
- **Blocker for both: the profile can't be redirected by environment.** `dirs` asks Windows' Known Folder API ([dirs-sys](https://docs.rs/crate/dirs-sys/0.5.0/source/src/lib.rs)), so a run would use the person's real settings and highlights. Use a separate Windows user or a CI runner, or add a debug-only override of the data folder to the app first.

## CI

Not set up. It would fit the Linux job: `webkit2gtk-driver`, `xvfb`, ffmpeg and `tauri-driver` on top of what it installs, and an explicit `cargo build --workspace`: `cargo test` does not produce the app binary, because the app crate has no integration tests. `ui-driver.ts` has an Xvfb path, but it has never run. Try it by hand in a job before making it required.

## The browser with mocks

Useful later for fast layout work, not for verifying behaviour. It needs mocks installed before the app loads. All four parts must be faked there: fixture bytes for `replay://` (or no video), canned answers for the waveform and moments commands, an in-memory highlights store that turns a row kept, and the Fireshare commands. A green run says nothing about Rust or the IPC contract. The Playwright MCP needs Google Chrome (`/opt/google/chrome/chrome`; on Arch the AUR package `google-chrome`). It was missing here at first and works since it was installed.

## Options compared

"Keys and focus" means real input, not events made in JavaScript. Only the `tauri-driver` run time is measured.

| Option | Keys and focus | Timeline canvas | Media playback | Rust and IPC | Linux | Windows | Setup | Run time | CI |
|---|---|---|---|---|---|---|---|---|---|
| **tauri-driver** (this setup) | real | yes, in screenshots | yes | yes | yes | yes, with a matching msedgedriver | done here; seeded profile, driver | about 8 s plus the build | Linux: driver + Xvfb |
| CDP to the app (Playwright) | real | yes, in screenshots | yes | yes | no | yes | two env vars, seeded profile | similar **[U]** | Windows runner |
| Embedded WebDriver (wdio plugin) | emulated | yes, in screenshots | yes | yes | yes | yes | debug-only plugin in the app | similar **[U]** | no external driver |
| MCP bridge (hypothesi) | emulated | yes, in screenshots | yes | yes | yes | yes | plugin + `withGlobalTauri` | agent-paced | made for agents, not CI |
| Vite + mocked IPC + Playwright | real, in Chromium | yes, in Chromium | only with fixtures; no HEVC | no | yes | yes | mock backend for some 80 commands | seconds, no Rust build **[U]** | easy, browsers preinstalled |
| vitest browser mode | real with the Playwright provider | per component | only with fixtures | no | yes | yes | provider + IPC mocks | seconds **[U]** | easy |
| vitest + jsdom / happy-dom | simulated | no | no | no | yes | yes | a DOM library | under a second for today's 438 tests | runs today (without a DOM) |

## Sources by topic

### 1. IPC mocking (frontend in a plain browser)
- `@tauri-apps/api/mocks` has `mockIPC`, `mockWindows`, `mockConvertFileSrc`, `clearMocks`. [src](https://github.com/tauri-apps/tauri/blob/dev/packages/api/src/mocks.ts)
- Event mocking is opt-in with `shouldMockEvents`, since 2.7.0. `emitTo` is not mocked. [src](https://github.com/tauri-apps/tauri/blob/dev/packages/api/src/mocks.ts)
- `once`/`unlisten` in the event mock were fixed later (PR #16522). [changelog](https://github.com/tauri-apps/tauri/blob/dev/packages/api/CHANGELOG.md)
- Without Tauri there is no `window.__TAURI_INTERNALS__`. `invoke` and `convertFileSrc` read it directly, so they throw. [core.ts](https://github.com/tauri-apps/tauri/blob/dev/packages/api/src/core.ts)
- This app calls `convertFileSrc("", "replay")` at module load (`src/lib/replay.ts`). Mocks must be installed before the app's modules load (dev-only entry or init script).
- `mockConvertFileSrc("linux")` gives `replay://localhost/…`; `"windows"` gives `http://replay.localhost/…`. The real webview does the same. [mocks.ts](https://github.com/tauri-apps/tauri/blob/dev/packages/api/src/mocks.ts), [app.rs](https://github.com/tauri-apps/tauri/blob/dev/crates/tauri/src/app.rs)
- A browser cannot fetch an unknown scheme such as `replay:` (network error). [Fetch spec](https://fetch.spec.whatwg.org/#scheme-fetch)
- **[U]** The `http://replay.localhost/` shape can be answered by Playwright `page.route` ([docs](https://playwright.dev/docs/network)) or a fake server. Or the mock can make `convertFileSrc` point at files the Vite server serves.
- The app uses blob fetches and MSE on top of `replay://`, so video needs real fixture bytes.

### 2. tauri-driver / WebDriver
- Linux uses `WebKitWebDriver`, Windows uses `msedgedriver`. macOS has no WKWebView driver for `tauri-driver`. [docs](https://github.com/tauri-apps/tauri-docs/blob/v2/src/content/docs/develop/Tests/WebDriver/manual-setup.mdx)
- The README still says "pre-alpha". [README](https://github.com/tauri-apps/tauri/blob/dev/crates/tauri-driver/README.md) Latest stable 2.2.0 (2026-11-28); 3.0.0-alpha.2 exists. [crates.io](https://crates.io/crates/tauri-driver/versions)
- `tauri:options` = `application`, `args`, and on Windows `webviewOptions`. It becomes `webkitgtk:browserOptions` or `ms:edgeOptions` (`browserName: webview2`). [server.rs](https://github.com/tauri-apps/tauri/blob/dev/crates/tauri-driver/src/server.rs)
- Linux automation is switched on by `TAURI_WEBVIEW_AUTOMATION=true`, which tauri-driver sets. [env vars](https://github.com/tauri-apps/tauri/blob/dev/crates/tauri-cli/ENVIRONMENT_VARIABLES.md)
- msedgedriver must match the WebView2 runtime's major version, not the Edge browser's. A mismatch fails or hangs session creation. [WDIO](https://github.com/webdriverio/desktop-mobile/blob/main/packages/tauri-service/docs/edge-webdriver-windows.md), [docs](https://github.com/tauri-apps/tauri-docs/blob/v2/src/content/docs/develop/Tests/WebDriver/manual-setup.mdx)
- CI: Linux needs `webkit2gtk-driver` + `xvfb` and `xvfb-run`; Windows runs directly. [CI guide](https://github.com/tauri-apps/tauri-docs/blob/v2/src/content/docs/develop/Tests/WebDriver/ci.md)
- WebDriver actions must dispatch trusted events (`isTrusted` true), like real input. [spec](https://www.w3.org/TR/webdriver2/#actions)
- WebKitGTK synthesizes key and mouse events inside the engine. [source](https://github.com/WebKit/WebKit/blob/main/Source/WebKit/UIProcess/Automation/gtk/WebAutomationSessionGtk.cpp)
- Screenshot = the top-level page's framebuffer. No native window chrome or OS dialogs. [spec](https://www.w3.org/TR/webdriver2/#screen-capture)
- Whether a WebKitGTK screenshot contains video frames is not documented. In our runs it did (see Limits); under Xvfb **[U]**.
- **[U]** WebDriver has no command to emulate `prefers-*` media features; no statement found on focus under xvfb.

### 3. Playwright
- Playwright attaches to WebView2 with `connectOverCDP`, after `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=N`. Set a unique `WEBVIEW2_USER_DATA_FOLDER`. [guide](https://playwright.dev/docs/webview2)
- The env var is **appended** to the app's own arguments. wry sets some in code, so both apply. [MS API](https://learn.microsoft.com/en-us/microsoft-edge/webview2/reference/win32/webview2-idl#createcorewebview2environmentwithoptions), [wry](https://github.com/tauri-apps/wry/blob/dev/src/webview2/mod.rs)
- Elevated apps ignore env/registry flags. Flags "might be removed or altered at any time". [MS](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/webview-features-flags) I found no new restriction on this variable. **[U]**
- The Playwright MCP has `--cdp-endpoint`, `--init-script`, and `--caps=network` for routing. [README](https://github.com/microsoft/playwright-mcp)
- CDP is Chromium only. [connectOverCDP](https://playwright.dev/docs/api/class-browsertype#browser-type-connect-over-cdp)
- WebKitGTK has `WEBKIT_INSPECTOR_SERVER` / `WEBKIT_INSPECTOR_HTTP_SERVER` [source](https://github.com/WebKit/WebKit/blob/main/Source/WebKit/UIProcess/API/glib/WebKitInitialize.cpp). That is WebKit's own inspector protocol, not CDP.
- Playwright's WebKit is its own build from WebKit main with patches. It does not drive system WebKitGTK. [browsers](https://playwright.dev/docs/browsers#webkit) So: no Playwright attach to the Linux app.

### 4. In-app bridges and services
- **`@wdio/tauri-service` 2.0.0** (2026-12-19). Now the officially recommended route. [Tauri docs](https://github.com/tauri-apps/tauri-docs/blob/v2/src/content/docs/develop/Tests/WebDriver/index.mdx), [releases](https://github.com/webdriverio/desktop-mobile/releases)
  - Default "embedded" provider: `tauri-plugin-wdio-webdriver` runs a WebDriver server inside the app. No external driver. Linux, Windows, macOS. [README](https://github.com/webdriverio/desktop-mobile/blob/main/packages/tauri-plugin-webdriver/README.md)
  - The server starts only when `TAURI_WEBDRIVER_PORT` is set. It is plain W3C, so curl or Selenium work too. [README](https://github.com/webdriverio/desktop-mobile/blob/main/packages/tauri-plugin-webdriver/README.md)
  - Its keys are **JS-emulated**: Tab, Enter, typing are re-implemented, clicks have no pointer/mouse events. Differences from Chrome are listed. [README](https://github.com/webdriverio/desktop-mobile/blob/main/packages/tauri-plugin-webdriver/README.md#keyboard-events)
  - `browser.tauri.execute` / mocking also need `tauri-plugin-wdio`, `withGlobalTauri` and a frontend import. [setup](https://github.com/webdriverio/desktop-mobile/blob/main/packages/tauri-service/docs/plugin-setup.md)
  - "Browser mode": Chrome against the Vite server with mocked IPC, no app. [docs](https://github.com/webdriverio/desktop-mobile/blob/main/packages/tauri-service/docs/browser-mode.md)
- **`tauri-plugin-webdriver`** (Choochmeque) 0.2.5 (2026-12-15), upstream of the above, ~40 stars. Keys are JS `KeyboardEvent`s. [repo](https://github.com/Choochmeque/tauri-plugin-webdriver), [source](https://github.com/Choochmeque/tauri-plugin-webdriver/blob/main/src/platform/linux.rs)
- **`hypothesi/mcp-server-tauri`** 0.13.3 (2026-12-03), ~345 stars. MCP server + `tauri-plugin-mcp-bridge`: screenshot, DOM, click, keys, IPC monitor. Lists Claude Code. Keys and clicks are JS-dispatched; Linux screenshot uses the WebKitGTK snapshot API. [repo](https://github.com/hypothesi/mcp-server-tauri), [key script](https://github.com/hypothesi/mcp-server-tauri/blob/main/packages/mcp-server/src/driver/scripts/index.ts)
- **`srsholmes/tauri-playwright`** 0.4.1 (2026-06-20), ~40 stars. Playwright-like API (not real Playwright on Linux): modes `browser`, `tauri` (socket plugin), `cdp` (Windows). Needs `withGlobalTauri`. [repo](https://github.com/srsholmes/tauri-playwright)
- **`danielraffel/tauri-webdriver`**: aimed at macOS, last push 2026-02. Not relevant. [repo](https://github.com/danielraffel/tauri-webdriver)
- Synthetic (`dispatchEvent`) events have `isTrusted=false` and no default action. [DOM spec](https://dom.spec.whatwg.org/#dom-event-istrusted) The app's shortcuts are a `window` `keydown` listener with no trust check (`src/lib/shortcuts.ts`), so `A` should work either way **[U]**; focus, Tab and typing are where emulation differs.

### 5. Component level
- jsdom does no layout or rendering. [README](https://github.com/jsdom/jsdom#unimplemented-parts-of-the-web-platform) Media `play`/`pause`/`load` are "not implemented". [source](https://github.com/jsdom/jsdom/blob/main/lib/jsdom/living/nodes/HTMLMediaElement-impl.js) Canvas draws only with `@napi-rs/canvas` installed. [README](https://github.com/jsdom/jsdom#canvas-support)
- Vitest says happy-dom is faster but lacks some APIs, and both only simulate a browser. [env](https://vitest.dev/guide/environment), [caveat](https://vitest.dev/guide/browser/why)
- Testing Library `user-event` simulates interactions in the DOM; some aspects are not implemented. [intro](https://testing-library.com/docs/user-event/intro)
- Vitest browser mode with the Playwright or WebdriverIO provider sends input through CDP/WebDriver, so canvas, focus and keys are real. The `preview` provider simulates. [interactivity](https://vitest.dev/api/browser/interactivity), [guide](https://vitest.dev/guide/browser/)
- Browser mode tests components in Chromium/WebKit builds, not the app's webview, and still needs IPC mocks.

### 6. CI
- ubuntu-24.04 image: Chrome 158, Chromium, Edge 158 + Edge WebDriver, xvfb. No `webkit2gtk-driver` listed. [readme](https://github.com/actions/runner-images/blob/main/images/ubuntu/Ubuntu2404-Readme.md)
- `windows-latest` (Server 2025, VS2026): Chrome 159, Edge 159 + Edge Driver 159, `EDGEWEBDRIVER` set. [readme](https://github.com/actions/runner-images/blob/main/images/windows/Windows2025-VS2026-Readme.md)
- The preinstalled Edge Driver matches the Edge **browser**. The image readme lists no WebView2 runtime version, so check it in the job and fetch a matching driver. **[U]** that they ever differ on the image.
- Tauri's guide uses [msedgedriver-tool](https://github.com/chippers/msedgedriver-tool); the WDIO service's `external` provider downloads the matching driver itself.
- Playwright: Chromium lacks some proprietary codecs; use branded `chrome`/`msedge` for media. [codecs](https://playwright.dev/docs/browsers#media-codecs) Since 1.57 it ships Chrome for Testing builds. [notes](https://playwright.dev/docs/release-notes) **[U]** whether those decode H.264. The system Chromium and Google Chrome here say yes to H.264 and no to HEVC (`MediaSource.isTypeSupported`).
