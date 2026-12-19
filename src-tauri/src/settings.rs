//! The app's settings store (`settings.json`): typed reads and writes of one key.

use serde::Serialize;
use tauri::AppHandle;
use tauri_plugin_store::StoreExt;

use steamreplay_core::app as app_dirs;
use steamreplay_core::error::{AppError, AppResult};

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
