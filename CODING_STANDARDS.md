# Coding standards

Judgement rules for review. Formatting, lints and types are enforced by `pnpm check`; this file holds only what tooling can't check.

## Tests

- **Same result on every machine.** A test passes or skips with a note whether or not the optional files (`src-tauri/asr-models/`, ffmpeg, a real recording) are installed. When a test needs a file to be missing, it points the lookup at an empty folder (as `TestEnv::hide_asr_models()` does) instead of relying on the machine not having it.
- **Behaviour through the seam.** CLI tests go through `run(args, stdin, env)` and assert on exit code, stdout/stderr JSON and whether cache files exist. Cache files a test needs are built with core's public save functions; to simulate an old or broken cache, use a core helper rather than editing the file's text.

## Async state

- **Late callbacks act on current state.** Code that runs after an `await`, in a `finally`, or from a toast action reads the record or map entry again before acting on it, and removes only the entry it added itself. A closure over the clip, title or people from an earlier moment is stale once the dev has undone, un-approved or re-approved.
