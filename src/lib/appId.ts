/**
 * The appid that per-game settings are kept under: a non-Steam shortcut's 64-bit id, which Steam
 * names its folders with, `>> 32`; any other as it is. As `settings_appid` in Rust. A string: the
 * 64-bit id doesn't fit a number.
 */
export function settingsAppId(appId: string): string {
  if (!/^\d+$/.test(appId)) return appId;
  const id = BigInt(appId);
  return id > BigInt(0xffffffff) ? String(id >> BigInt(32)) : appId;
}
