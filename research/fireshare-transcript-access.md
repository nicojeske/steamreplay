# How can SteamReplay read and write a clip's Transcript and Speakers on Fireshare?

Research for [#62](https://github.com/nicojeske/steamreplay/issues/62), part of map [#61](https://github.com/nicojeske/steamreplay/issues/61).

Sources: the Fireshare fork at `~/projects/fireshare`, commit `82d55e5` (v1.15.0), and this repo at `f47a65a` (v0.6.0). Fireshare paths below are relative to `app/server/fireshare/` unless they start with `app/`, `docs/`. Tauri facts come from the `tauri-2.12.4` crate source in the local cargo registry.

## Short answer

- SteamReplay holds an **upload token** (`fsk_`), bound to one Fireshare user. It reaches only the `/api/upload/token*` routes. It cannot read Clip Context, enrichment status or Speakers today.
- Clip Context (with `transcript`, `steps`) can be read three ways, none with an upload token: the library API with an admin session or an admin-minted `fsr_` read-only token, or `GET /api/clips/<id>/context` with any logged-in session.
- **No write path for a Transcript exists.** The only write is `PUT /api/clips/<id>/speakers/<label>` (set a Speaker's Person), session-only, gated on `edit_own`/`edit_any`. Reattributing words, splitting or merging Speakers, or editing words has no route, no table and no field.
- A client can tell scribe/embed are done from the `steps` section of Clip Context. There is no `skipped` status: a clip with no audio ends `done` with an empty Transcript. How long it takes after upload is not recorded anywhere in the code; only the mechanics are known (5 s poll, one step at a time server-wide, FIFO).
- A Tauri 2 window can load a Fireshare page as an external URL. It would need its own login (session cookie) inside that webview. No Fireshare route turns any token into a session.

## 1. Credentials: what each one reaches

### Upload token (`fsk_`), what SteamReplay holds

- SteamReplay stores one secret under the settings key `fireshareToken` (`src-tauri/src/commands.rs:1191`, written at `:1228` and `:1281`), in the Tauri store file (`commands.rs:709-723`). It gets it by the device-code connect flow (`src-tauri/src/fireshare/connect.rs:84-148`) or by pasting.
- Every call sends it as `Authorization: Bearer` (`src-tauri/src/fireshare/client.rs:202-203`, `:372-373`) to `/api/upload/token`, `/api/upload/token/options`, `/api/upload/token/exists`, `/api/upload/token/chunked` (`client.rs:228-264`, `:372`).
- Server side, the token is owned by exactly one user and carries no permissions of its own: every request re-reads the owner and requires the `upload` permission (`api/upload_tokens.py:5-9`, `:206-220`; model `models.py:715-722`).
- Only routes decorated with `upload_token_required` accept it (`api/upload_tokens.py:235-274`). Those are the upload, check, self-revoke, options and exists routes (`:533`, `:571`, `:692`, `:719`, `:775`, `:836`). It is not a Flask-Login session, so it does not satisfy `login_required` anywhere.
- The library API rejects it: its bearer check only looks up tokens that start with `fsr_` (`library_api/tokens.py:152`); anything else is a 401 and counts toward the failure throttle (`:154-156`).
- The upload route records the token's owner as the clip's uploader (`api/upload_tokens.py:515-516`, `--uploaded-by` in `api/upload.py:187-188`). So for clips SteamReplay uploaded, the token's user is the owner that `can_modify(video, 'edit')` checks with `edit_own` (`models.py:77-93`).

### Library API read-only token (`fsr_`), used by `fireshare-lib`

- Admin-managed: created, listed and revoked only by a strict admin (`library_api/tokens.py:164-198`, `strict_admin_required` in `api/decorators.py:36-48`). Shown once, sha256 at rest (`library_api/tokens.py:1-7`, `:179-185`).
- **Not bound to a user.** The row stores `created_by` only (`library_api/tokens.py:37`); the authenticator returns just `True` (`:139-159`), so a route behind it has no `current_user` to check `can_modify` against.
- Accepted only on the `library_api` blueprint (`/api/library/*`) (`library_api/__init__.py:14`, `library_api/auth.py:17-20`). Every other route refuses it (`library_api/tokens.py:5-7`).
- Routes today, all GET: `/token-check`, `/clips/<id>/context`, `/clips/context?from&to`, `/group-lore` (`library_api/routes.py:17-66`), and `/clips/<id>/video` (`library_api/video_download.py:25`).
- "Read-only" is a property of the routes, not of the check: the gate in `before_request` runs `versioning.check() or auth.check()` (`library_api/routes.py:12-14`), and `auth.check` never looks at the HTTP method (`library_api/auth.py:23-36`). A write route added to this blueprint would accept an `fsr_` token as it stands.
- The blueprint also accepts an admin session, and only an admin one: a non-admin session gets 403 (`library_api/auth.py:11-14`, `:34-35`).
- An optional `X-Fireshare-Client-Version` header is checked against a minimum version; a request without it passes (`library_api/versioning.py:21-38`).

### Session login (Flask-Login cookie), what the web UI uses

- Flask-Login with a `user_loader` that refuses disabled users (`__init__.py:460-476`). Login is `POST` username/password (`auth.py:92-109`, `remember=True`), the MFA step (`auth.py:155`), or Discord OAuth (`auth.py:451`, `remember=False`). Those are the only three `login_user` calls in the server.
- Cookies: `HttpOnly`, `SameSite=Lax`, `Secure` only with `SECURE_COOKIES` (`__init__.py:214-224`); `PERMANENT_SESSION_LIFETIME` is 1 hour (`__init__.py:212`). Discord-only accounts are logged out when their membership was last checked more than 24 h ago (`auth.py:33`, `:457-467`). `REMEMBER_COOKIE_DURATION` is not set anywhere in the fork, so Flask-Login's default applies.
- CORS is off unless `CORS_ORIGINS` lists origins (`__init__.py:169-184`). The frontend is same-origin and sends credentials (`app/client/src/services/Api.js:33`).
- Session routes relevant here:
  - `GET /api/clips/<id>/context`: any logged-in user, no private-clip check (`api/video.py:272-280`; tested in `app/server/tests/test_member_clip_context.py:6-29`).
  - `GET /api/clips/<id>/enrichment`: `{status, can_edit}` (`enrichment/clip_status.py:25-31`).
  - `GET /api/clips/<id>/speakers` and `PUT /api/clips/<id>/speakers/<label>` (`speakers/routes.py:31-62`).

### What a write path would need

Facts that bound the design (no recommendation):

- Nothing to write a Transcript exists. The Transcript is the `output` JSON of the `scribe` step row (`enrichment/models.py:23`; built by `enrichment/steps/scribe.py:83-113`, saved by `enrichment/runner.py:100`). There is no separate corrected copy, no edit route, and no column for a reviewed mark.
- The existing clip-edit rule is `current_user.can_modify(video, 'edit')`: `edit_any`, or `edit_own` on a clip whose `uploaded_by` is the user (`models.py:77-93`; used in `speakers/routes.py:48`). `edit_own` is in the `contributor` preset (`permissions.py:49`).
- Of the three credentials, only the session and the upload token resolve to a user that `can_modify` can be asked about. The upload token's own docstring scopes it to uploading (`api/upload_tokens.py:1`, model `models.py:716`); accepting it on an edit route would widen what it is for. The `fsr_` token has no user and is admin-minted.
- SteamReplay knows each uploaded clip's `video_id`: it hashes the file before uploading (`src-tauri/src/fireshare/client.rs:277-282`) and the share URL it keeps defaults to `/w/<video_id>` (`client.rs:283-286`). It persists that URL, not the id, in Recent Exports and the export log (`src-tauri/src/commands.rs:1368-1380`, field `src-tauri/src/media/export.rs:124-126`). The token upload reply also carries `video_id` (`api/upload_tokens.py:529`).

## 2. What already exists for reading

### Clip Context

`assemble_clip_context` builds `{clip, transcript, visual, audio_cues, steps, hints, used_in}` (`library_api/context.py:47-59`), served by both `/api/library/clips/<id>/context` (`library_api/routes.py:24-29`) and `/api/clips/<id>/context` (`api/video.py:272-280`).

`transcript` (`enrichment/context.py:15-27`):
- Read from the `scribe` row **only while its status is `done`** (`:20`). While scribe is pending, running or failed, `transcript` is `{}` (`:22-23`). That includes an admin re-run: the reset row keeps its old output (`enrichment/admin.py:103-105`) but is no longer `done`, so the Transcript disappears from Clip Context until the new run finishes.
- Shape: `language`, `speakers` (views, below), `turns`, `words` (`:24-27`). A word is `{text, start, end, speaker, logprob?}` (`enrichment/steps/scribe.py:104-107`), plus `unsure: true` when Scribe was unsure (`enrichment/context.py:27`). Laughter goes to `audio_cues`, not `transcript` (`enrichment/context.py:47-49`).
- Speaker labels are Scribe's `speaker_id` per word, or a fallback label (`scribe.py:99`); `speakers` is the sorted set of labels used by words (`scribe.py:112`).

Speaker views (`speakers/service.py:50-80`): `{label, name, person_id, status: confirmed|suggested|anonymous, score}`. Confirmed comes from the `speaker` row's `person_id`; a suggestion is computed at read time from the embedding and Voice Profiles and is never stored (`speakers/service.py:1-3`, `:37-47`).

### Speaker rows and endpoints

- `speaker` table: one row per clip and Scribe label, with `embedding`, `spans` and nullable `person_id` (`speakers/__init__.py:21-33`). `voice_sample` holds a Person's samples; a Voice Profile is their centroid (`speakers/__init__.py:36-48`, `speakers/service.py:25-34`).
- The `scribe` step creates the Speaker rows itself, without embeddings, so a confirmation carries over a re-run (`enrichment/steps/scribe.py:169-172`). `embed` replaces them again with embeddings (`enrichment/steps/embed.py:88-98`). Both go through `replace_speakers`, which deletes the old rows and lets a new Speaker inherit a confirmed Person when its spans overlap an old one's by at least 50% (`speakers/service.py:93-132`).
- `GET /api/clips/<id>/speakers` → `{speakers, persons}`; `PUT .../speakers/<label>` with `{person_id | null}` confirms, changes or clears the Person, needs `can_modify(video, 'edit')` (`speakers/routes.py:1-8`, `:31-62`). Setting a Person replaces that Speaker's voice sample, so confirming feeds the Voice Profile immediately (`speakers/service.py:83-90`).
- Both are `login_required` only (session). The web UI calls them from `app/client/src/services/ClipEnrichmentService.js:10-20`.

### Step rows

- `enrichment_step`: one row per clip per step, with `status`, `attempts`, `last_error`, `provider`, `model`, `prompt_version`, `lore_hash`, `output`, `not_before`, timestamps (`enrichment/models.py:8-27`).
- Statuses: `pending`, `running`, `done`, `failed` (`enrichment/models.py:5`).
- Steps and prerequisites: `ebur128` (none), `scribe` (none), `embed` (`scribe`), `gemini` (`scribe`) (`enrichment/steps/ebur128.py:73`, `scribe.py:177`, `embed.py:105`, `gemini.py:177`; import order `enrichment/steps/__init__.py:2-5`).
- Gemini reads the Transcript from the scribe output it gets as a prerequisite (`enrichment/steps/gemini.py:167`; prerequisites passed in `enrichment/runner.py:93-95`).

## 3. Telling that `scribe` and `embed` are done

### What a client can read

- `steps` in Clip Context: per step `{status, stale, provider, model, prompt_version, lore_hash, finished_at, error}` (`enrichment/context.py:6-12`). This is the only per-step view a client can reach. `error` is set only when `failed`.
- `GET /api/clips/<id>/enrichment` (session) gives one rolled-up status for the clip: `not_enriched` (no rows), `failed` (any failed), `done` (all done), else `in_progress` (`enrichment/clip_status.py:16-22`). It says nothing per step, so "scribe and embed done, gemini still running" reads as `in_progress`.
- Speakers' `status` tells whether suggestions are possible yet: a suggestion needs the embedding that `embed` adds (`speakers/service.py:60-62`).

### The cases

| Situation | What Clip Context shows | Source |
|---|---|---|
| Enrichment off (no `ELEVENLABS_API_KEY`/`OPENROUTER_API_KEY`) | no step rows: `steps: {}`, `transcript: {}` | `enrichment/ingest.py:12-13`, `enrichment/config.py:9-10`, `docs/EnvironmentVariables.md:45-46` |
| Highlight Compilation | no step rows | `enrichment/ingest.py:12-13` |
| Queued / running | `scribe.status` `pending`/`running`, `transcript: {}` | `enrichment/context.py:20-23` |
| Retrying after an error | `pending`, with `not_before` backoff (not exposed in `steps`) | `enrichment/runner.py:114-118` |
| Failed (3 attempts) | `scribe.status: failed`, `error` set, `transcript: {}`; `embed`/`gemini` stay `pending` forever (their prerequisite is never `done`) | `runner.py:19`, `:114-115`, `:47-52` |
| No audio stream ("skipped") | `scribe.status: done`, Transcript with empty `speakers`, `turns`, `words`; the skip reason is only in the raw file | `enrichment/steps/scribe.py:162-163`, `enrichment/runner.py:99-100` |
| No speech | `done`, empty Transcript ("a valid empty result") | `scribe.py:84-86` |
| Re-run (admin, stale, backfill) | back to `pending`, `transcript: {}` until done again; dependents reset too | `enrichment/admin.py:102-131` |

There is no `skipped` status. "Done and empty" is the only signal for a skipped or silent clip.

### How soon after upload

Not measured anywhere in the code or docs I found; the actual time is **unknown**. The mechanics:

- The upload returns once the file is saved; a separate `fireshare scan-video` process is started (`api/upload.py:180-192`). It inserts the Video row and creates the step rows right away (`cli.py:846-848`), before it applies tags and game (`cli.py:850-858`).
- A worker thread polls every 5 s (`enrichment/runner.py:21`, `:160-166`). It starts only when enrichment is on and `FIRESHARE_START_SCHEDULER=1` (`fork_ext.py:27-31`).
- One step runs at a time across the whole server, under a file lock (`enrichment/runner.py:122-133`). Pending rows are taken oldest first, skipping rows whose prerequisites aren't done (`runner.py:65-75`). So a new clip waits behind every older pending step, including a backfill or a mass re-run.
- Per clip: rows are created in registry order (`ingest.py:15-17`), so `ebur128` runs before `scribe`; then `embed` and `gemini` (both wait on `scribe`).
- Scribe: ffmpeg audio extract, then one HTTP call to ElevenLabs with a 600 s timeout (`enrichment/steps/scribe.py:117-137`, `:164-167`). Failures retry after 30 s and 120 s (`runner.py:19-20`).
- No push notification exists for step completion; the only signals are the polled reads above.

## 4. A Fireshare page inside a SteamReplay (Tauri) window

- SteamReplay uses Tauri `2` (`src-tauri/Cargo.toml:31`), locked to `2.12.4` (`src-tauri/Cargo.lock`). Its CSP is `null` (`src-tauri/tauri.conf.json:23`) and its one capability applies to the `main` window only, with no `remote` URLs (`src-tauri/capabilities/default.json:5-7`).
- Tauri 2 can open a window or webview on an external URL: `WebviewUrl::External(Url)` (`tauri-utils-2.10.2/src/config.rs:79`; example in `tauri-2.12.4/src/window/mod.rs:1212`). It has `on_navigation` to allow or block navigations (`tauri-2.12.4/src/webview/webview_window.rs:266`), per-webview `data_directory` (`:1089`), `data_store_identifier` on macOS ≥ 14 (`:1200`), `incognito` (`:1119`), and `cookies`, `cookies_for_url`, `set_cookie`, `delete_cookie` (`:2710-2756`).
- A Fireshare page loaded that way is a top-level, same-origin page, so its session cookie is first-party and `SameSite=Lax` (`fireshare __init__.py:220-223`) does not block it. No `X-Frame-Options` or `frame-ancestors` header is set in the server or in `app/nginx/prod.conf` (searched; none found), which matters only if the page were framed instead.
- **The same credential cannot log that page in.** The web UI authenticates by session cookie only. No Fireshare route exchanges an upload token (or an `fsr_` token) for a session: `login_user` is called only after a password, an MFA code, or Discord OAuth (`auth.py:107`, `:155`, `:451`). `set_cookie` could only plant a cookie the server had issued; SteamReplay never receives one (the connect flow returns only `{username, token}`, `api/connect.py:222-223`).
- So the user would log in inside the webview: password login, or Discord OAuth navigating to Discord and back (`auth.py:433-454`). Whether Discord's OAuth page works inside an embedded WKWebView/WebView2 was not tested here: **unknown**. The webview's cookies live in its own data store, not the system browser's where the connect flow's approval happened (SteamReplay hands `verification_url` to the system browser, `src-tauri/src/commands.rs:1250-1257`; `api/connect.py:3-6`), so that login does not carry over.
- How long the webview stays logged in follows the session rules above: remember-me for password logins, a 24 h re-check for Discord-only accounts (`auth.py:33`, `:457-467`).
- The Fireshare page that shows the Transcript and Speaker control is the watch page and the video modal (`app/client/src/views/Watch.js:17`, `app/client/src/components/modal/VideoModal.js:59`, route `/watch/:id` in `app/client/src/App.js:171`). No page exists to edit words or reattribute them.

## What this means for the map

- SteamReplay's only credential today, the upload token, reaches none of the read or write routes this needs. Reading Clip Context or Speakers from SteamReplay needs either a new route that accepts it, a different credential, or a session.
- The `fsr_` token can already read Clip Context, including `steps`, but has no user, so it cannot answer "may this person edit this clip", which every existing clip edit asks.
- Writing a corrected Transcript, reattributing words, splitting or merging Speakers, and a reviewed mark all have no route and no storage in Fireshare. The Transcript today is just the `scribe` step's `output`, which a re-run overwrites; keeping Scribe's original next to a correction is all new.
- A Scribe re-run hides the Transcript from Clip Context until it finishes (`transcript` is `{}` unless `scribe` is `done`). "Corrections survive re-runs" has to deal with this as well as with the overwrite.
- Speaker rows are rebuilt by both `scribe` and `embed` through `replace_speakers`, keyed on Scribe's labels and spans. A reattribution or split/merge stored on Speaker rows would be replaced by the next `embed` run as the code stands.
- A client can detect "scribe and embed done" from Clip Context `steps`, and must treat "done with an empty Transcript" as the skip case; there is no `skipped` status and no push.
- How long a clip waits before its Transcript is ready is not known from the code and depends on the whole server's queue.
- A Fireshare page can be shown in a Tauri window, but it needs its own web login in that window; one credential for both is not possible without a new token-to-session route.
