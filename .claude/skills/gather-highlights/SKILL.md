---
name: gather-highlights
description: Gather run - pick recent SteamReplay recordings, warm them up and have highlight-reader subagents suggest highlights, then report every suggestion.
disable-model-invocation: true
argument-hint: "[night, game or date] [again]"
---

A gather run: the dev picks recordings, you warm each one up, one `highlight-reader` subagent per recording reads it and stores suggestions, and you report what came out. Everything goes through `steamreplay-cli`; each call prints JSON on stdout, or `{kind, message}` on stderr with a non-zero exit code. Write to the dev in the language of the chat.

## 1. Preflight

1. Run `date -Iseconds` and keep the result as the **run start**.
2. Run `steamreplay-cli info`. Stop and quote the error when the command is not found, or when `ffmpeg`, `laughterModel`, `asrModel` or `vadModel` is `{"error": …}`. Point the dev at the README paragraph "Gathering highlights with Claude Code" for setup.
3. Run `git log -1 --format=%H -- src-tauri/cli src-tauri/core src-tauri/Cargo.toml src-tauri/Cargo.lock` (the same paths as `SOURCES` in `src-tauri/cli/build.rs`). When it differs from `info`'s `builtFrom`, the installed CLI is behind the checkout. Go on with it, and tell the dev in one line how many commits it is behind (`git rev-list --count <builtFrom>..HEAD -- <the same paths>`; "unknown" when that fails) and that `cargo install --path src-tauri/cli` updates it. Stop and ask for that update only when a CLI call fails because a file's version "is newer than this build knows".

## 2. Pick

1. List the candidates: `steamreplay-cli recordings --kind background --days 14 --min-length 120`. When the dev's hint names an older night or a game, swap `--days 14` for `--since YYYY-MM-DD --until YYYY-MM-DD` (gaming-night dates) or add `--game <text>`.
2. Keep entries with `gathered: false`. With "again" in the hint, or for a recording the dev names outright, keep gathered ones too.
3. If nothing is left, say so in one line and stop.
4. Show the table, newest first as the CLI lists them, grouped under one heading per `gamingNight` (weekday and date). Number rows across the whole table:

   | # | Start | Game | Length |
   |---|---|---|---|
   | 1 | 23:32 | Slay the Spire 2 | 1:22 |

   Start is `startedAt` as `HH:MM`, length is `durationS` as `h:mm`.
5. The dev answers with numbers, ranges or a night ("1-4", "3, 5", "all of Friday"). The picks, in table order, are the run's recordings. A pick is **"again"** when its `gathered` is true or its `counts` show any records; otherwise it is a **"first run"**.

## 3. Warm up and read

The warm-up runs one recording at a time, because transcription takes every core. Readers run alongside it and alongside each other.

For each pick, in table order:

1. Run `steamreplay-cli analyze --recording <id>` as a background Bash job, and wait for its notification. If it fails, run it once more. After a second failure, note the error and skip the recording. The reply's `steps.speakers` is `{cached, seconds, lines, named}`, or `{skipped: <reason>}` when Fireshare gave no Speaker guesses (such as `notConnected`, `unreachable`, `rejected`, `noRoute`, `unavailable`, `serverError`).
2. When `speakers` is skipped with `serverError` or `unreachable`, Fireshare is usually restarting or resizing and comes back within minutes. Retry until it answers: run this as one background Bash job and wait for its notification. A skip is not cached, so each try redoes only the `speakers` step; the other steps come from the cache.

   ```sh
   for i in $(seq 10); do sleep 60
     out=$(steamreplay-cli analyze --recording '<id>') || continue
     echo "$out"
     jq -e '.steps.speakers.skipped | IN("serverError", "unreachable") | not' <<<"$out" >/dev/null && break
   done
   ```

   The last line it prints is the latest reply. If `speakers` is still skipped with `serverError` or `unreachable`, ask the dev whether to keep waiting (run the loop again) or go on without names. The other reasons (`notConnected`, `rejected`, `noRoute`, `unavailable`) do not go away by waiting: go on at once. When going on without names, note the reason for the report.
3. Once the warm-up is done, start a `highlight-reader` subagent in the background with only: the recording id and "first run" or "again". Then go straight on to the next pick's warm-up. Do not start the reader before step 2 is settled: it reads the Speaker names from the pages. In Nightcap recordings the lines of the recorder's own microphone carry the "You are" Person from the app's settings, or `Recorder`, with or without Fireshare.

The step is done when every pick is skipped or its reader has returned, with the JSON summary defined in the reader's "Summary" section or without one (killed or crashed).

## 4. Report

For each recording, run `steamreplay-cli highlights list --recording <id> --since <run start> --lines` (the `date -Iseconds` value from the start). It prints this run's suggestions as plain lines in time order, `mm:ss–mm:ss | kind | rank | title` (`h:mm:ss` past an hour; a suggestion of several segments joins their ranges with ` + `), then one `gag | title | member ranges` line per running gag of the recording (one created this run, or with a member from this run), each with the ranges of all its members, earlier runs included, or nothing when there are none.

Write, per recording in table order:

1. One line: game, start, length, suggestions by kind (from `added`), overlaps dropped, running gags (from `gags`), the error if any, and, when the warm-up's `speakers` step was skipped, `no speaker names: <reason>` (the pages then have no names, except on the recorder's own microphone lines in Nightcap recordings). Name a recording **not gathered** when it was skipped at warm-up, its reader returned `closed: false`, or its reader returned no JSON summary, with the reason. For a reader without a summary, still list the suggestions created in this run from `highlights list`, marked as partial; the line's counts and drops are unknown.
2. Then every suggestion of this run, followed by the recording's running gags: paste the lines from `highlights list --lines` as they are, with no script and no reformatting.
3. Then the reader's lines on its strongest picks, in the chat's language.

End with one line: per recording, the counts above (running gags included) and its rank 4–5 picks.
