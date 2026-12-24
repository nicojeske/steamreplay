//! The app's settings store (`settings.json`): typed reads and writes of one key.

use serde::Serialize;
use tauri::AppHandle;
use tauri_plugin_store::StoreExt;

use steamreplay_core::app as app_dirs;
use steamreplay_core::error::{AppError, AppResult};
use steamreplay_core::ledger;

/// The value of `key`; `None` when it is unset or no longer parses as `T`.
pub fn read<T: serde::de::DeserializeOwned>(app: &AppHandle, key: &str) -> Option<T> {
    let store = app.store(app_dirs::SETTINGS_FILE).ok()?;
    serde_json::from_value(store.get(key)?).ok()
}

/// Stores `value` under `key`; `None` removes the key.
pub fn write<T: Serialize>(app: &AppHandle, key: &str, value: Option<T>) -> AppResult<()> {
    let store = app.store(app_dirs::SETTINGS_FILE).map_err(|e| AppError::Store(e.to_string()))?;
    match value.map(serde_json::to_value) {
        Some(Ok(v)) => store.set(key, v),
        Some(Err(e)) => return Err(AppError::Store(e.to_string())),
        None => {
            store.delete(key);
        }
    }
    store.save().map_err(|e| AppError::Store(e.to_string()))
}

const LEGACY_RECENT_EXPORTS_KEY: &str = "recentExports";

/// Imports the settings list `recentExports` of earlier versions into the Clip ledger on the first start
/// with it, then removes the key. A failed import leaves the key for the next start; it is only logged.
pub fn import_legacy_recent_exports(app: &AppHandle) {
    move_out(
        read::<serde_json::Value>(app, LEGACY_RECENT_EXPORTS_KEY),
        |legacy| ledger::import_recent_exports(&app_dirs::data_dir()?, legacy),
        || write::<serde_json::Value>(app, LEGACY_RECENT_EXPORTS_KEY, None),
    );
}

/// `import`s `legacy` if there is any, and only when that succeeds `remove`s it from the settings.
fn move_out(
    legacy: Option<serde_json::Value>,
    import: impl FnOnce(&serde_json::Value) -> AppResult<()>,
    remove: impl FnOnce() -> AppResult<()>,
) {
    let Some(legacy) = legacy else { return };
    match import(&legacy) {
        Ok(()) => {
            if let Err(e) = remove() {
                log::warn!("could not remove the imported recent exports from the settings: {}", e.full());
            }
        }
        Err(e) => log::warn!("could not import the recent exports into the Clip ledger: {}", e.full()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

    /// `move_out` with an import that `succeeds` or fails; how often the key was removed.
    fn removals(legacy: Option<serde_json::Value>, succeeds: bool) -> u32 {
        let removed = Cell::new(0);
        move_out(
            legacy,
            |_| if succeeds { Ok(()) } else { Err(AppError::Io("broken log".into())) },
            || {
                removed.set(removed.get() + 1);
                Ok(())
            },
        );
        removed.get()
    }

    #[test]
    fn the_legacy_key_is_removed_only_after_the_import_succeeded() {
        let legacy = Some(serde_json::json!([]));
        assert_eq!(removals(legacy.clone(), false), 0, "a failed import keeps the key");
        assert_eq!(removals(legacy, true), 1);
    }

    #[test]
    fn without_a_legacy_list_nothing_is_removed() {
        assert_eq!(removals(None, true), 0);
    }
}
