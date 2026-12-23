/**
 * The most a SourceBuffer gets in one `appendBuffer`. WebKitGTK refuses a large append even into an
 * empty buffer: 16.0 MB failed with a QuotaExceededError, 14.4 MB and twice 8 MB did not (#121, B1).
 */
export const MAX_PIECE_BYTES = 4 * 1024 * 1024;

/** `data` in pieces of at most `limit` bytes, in order. They are views, so nothing is copied. */
export function piecesOf(data: ArrayBuffer, limit = MAX_PIECE_BYTES): Uint8Array<ArrayBuffer>[] {
  const pieces: Uint8Array<ArrayBuffer>[] = [];
  for (let at = 0; at < data.byteLength; at += limit) {
    pieces.push(new Uint8Array(data, at, Math.min(limit, data.byteLength - at)));
  }
  return pieces;
}
