// The sentences errors are told with.

/** What the app could not do with a clip, a highlight or a gag video. */
export type Deed = "export" | "upload" | "copy" | "save the clip" | "make the video" | "upload the video";

/** `text` as a whole sentence. */
export const sentence = (text: string) => (/[.!?…]$/.test(text.trimEnd()) ? text : `${text}.`);

/**
 * "Could not upload “Party time”: Fireshare had an error (500)." `name`: what it was done to, `null`
 * where that stands beside the sentence, as in a row of the Jobs panel.
 */
export function couldNot(deed: Deed, name: string | null, reason: string): string {
  const of = deed.includes(" ") ? " of" : "";
  return sentence(`Could not ${deed}${name === null ? "" : `${of} “${name}”`}: ${reason}`);
}

/** What Copy puts on the clipboard. */
export const withDetails = (text: string, details: string | undefined) => (details ? `${text}\n\n${details}` : text);
