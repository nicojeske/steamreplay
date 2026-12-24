type NameKey = { key: string; repeat: boolean; nativeEvent: { isComposing: boolean } };

/** Enter in the Name field runs `exportMain`, as Ctrl+E does. Held down, it runs once. */
export function onNameKey(e: NameKey, exportMain: () => void) {
  if (e.key === "Enter" && !e.repeat && !e.nativeEvent.isComposing) exportMain();
}
