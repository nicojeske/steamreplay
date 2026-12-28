//! The appid that per-game settings are kept under. Steam names a non-Steam shortcut's folders with a
//! 64-bit id, Nightcap with the 32-bit appid in its upper half; both mean the same game.

use super::recordings::{SessionKind, parse_folder_name};

/// The 32-bit appid of a folder name's `appid`: a shortcut's 64-bit id `>> 32`, any other as it is.
pub fn settings_appid(appid: u64) -> u32 {
    u32::try_from(appid).unwrap_or((appid >> 32) as u32)
}

/// The settings appid of an `appId` as the recording list has it.
pub fn of_app_id(app_id: &str) -> Option<u32> {
    app_id.parse().ok().map(settings_appid)
}

/// The settings appid of the recording with session id `id`, from the folder name in it, so that it
/// is known also when the recording is gone.
pub fn of_session_id(id: &str) -> Option<u32> {
    let mut parts = id.splitn(3, '/').skip(1);
    let kind = SessionKind::from_tag(parts.next()?)?;
    let prefix = match kind {
        SessionKind::Background => "bg_",
        SessionKind::Clip => "clip_",
    };
    parse_folder_name(parts.next()?, prefix).map(|(appid, _)| settings_appid(appid))
}

#[cfg(test)]
mod tests {
    use super::*;

    const SHORTCUT: u64 = 17_456_775_015_620_935_680;
    const SHORTCUT_APPID: u32 = (SHORTCUT >> 32) as u32;

    #[test]
    fn a_shortcuts_64_bit_id_gives_its_upper_half() {
        assert_eq!(settings_appid(SHORTCUT), 4_064_472_163);
        assert_eq!(of_app_id("17456775015620935680"), Some(SHORTCUT_APPID));
    }

    #[test]
    fn a_32_bit_appid_stays_as_it_is() {
        assert_eq!(settings_appid(1_445_790), 1_445_790);
        assert_eq!(settings_appid(u64::from(SHORTCUT_APPID)), SHORTCUT_APPID);
        assert_eq!(of_app_id("x"), None);
    }

    #[test]
    fn a_session_id_names_its_appid() {
        let bg = format!("115461900/bg/bg_{SHORTCUT}_20261222_201530");
        assert_eq!(of_session_id(&bg), Some(SHORTCUT_APPID));
        assert_eq!(of_session_id("custom/clip/clip_730_20261222_201530"), Some(730));
        assert_eq!(of_session_id(&format!("nightcap/bg/bg_{SHORTCUT_APPID}_20261222_201530")), Some(SHORTCUT_APPID));
        assert_eq!(of_session_id("rec"), None);
    }
}
