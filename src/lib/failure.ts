// The sentences errors are told with.

import { errorDetails, errorMessage, Failure } from "./ipc";

/** What a job could not do with a clip, a highlight or a gag video. */
export type Deed = "export" | "upload" | "save the clip" | "make the video" | "upload the video";

/** `text` as a whole sentence. */
export const sentence = (text: string) => (/[.!?…]$/.test(text.trimEnd()) ? text : `${text}.`);

/** A failure as a panel shows it: a sentence, and what Copy adds to it. */
export type Told = { message: string; details: string | undefined };

export const told = (e: unknown): Told => ({ message: sentence(errorMessage(e)), details: errorDetails(e) });

/**
 * "Could not upload “Party time”: Fireshare had an error (500)." `name`: what it was done to, `null`
 * where that stands beside the sentence, as in a row of the Jobs panel.
 */
export function couldNot(deed: Deed, name: string | null, reason: string): string {
  const of = deed.includes(" ") ? " of" : "";
  return sentence(`Could not ${deed}${name === null ? "" : `${of} “${name}”`}: ${reason}`);
}

/** `e` told as "Could not <what>: <why>.", with its technical details. */
export const failedTo = (what: string, e: unknown) => new Failure(sentence(`Could not ${what}: ${errorMessage(e)}`), errorDetails(e));

/** The same without the reason, for an error that is only the system's own text: that goes to the details. */
export const failedBySystem = (what: string, e: unknown) => new Failure(`Could not ${what}.`, errorMessage(e));

/** What Copy puts on the clipboard. */
export const withDetails = (text: string, details: string | undefined) => (details ? `${text}\n\n${details}` : text);
