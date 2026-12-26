/** One piece of sound that is laid over the next, and how far it may be moved to fit the one before, in samples at 48 kHz. */
const PIECE = 1200;
const SEARCH = 384;
/** The search looks at every so many places and samples first, then closely around the best. */
const COARSE = 6;

/**
 * The sound of `channels` played at `rate` times its speed, with its pitch, as the video element does it. It is
 * exactly as long as it should be, starts with the first sample and ends with the last: for a loop on a word of 0.1 s.
 *
 * Pieces of 25 ms are laid over each other by half; each is taken from where the sound should be by then, moved by up
 * to 8 ms to where it goes on best from the piece before (WSOLA).
 */
export function stretch(channels: readonly Float32Array[], rate: number): Float32Array[] {
  const from = channels[0]?.length ?? 0;
  const to = Math.round(from / rate);
  if (rate === 1 || from === 0 || to === 0) return channels.map((c) => c.slice());
  const piece = Math.max(2, Math.min(PIECE, 2 * Math.floor(Math.min(from, to) / 4)));
  const hop = piece / 2;
  const mono = channels.length === 1 ? channels[0] : channels[0].map((_, i) => channels.reduce((sum, c) => sum + c[i], 0));
  // Never 0, so that the very first and last samples, which lie in one piece only, come out whole.
  const window = Float32Array.from({ length: piece }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * (i + 0.5)) / piece) + 1e-4);
  const out = channels.map(() => new Float32Array(to));
  const weight = new Float32Array(to);
  let before = 0;
  for (let at = 0; ; at += hop) {
    const last = at + piece >= to;
    // The last piece ends with the sound, and lies over more of the one before it. Of the others, the middle is where it should be.
    const place = last ? to - piece : at;
    const source = at === 0 ? 0 : last ? from - piece : bestSource(mono, before + hop, Math.round((place + hop) * rate) - hop, hop, from - piece);
    for (let i = 0; i < piece; i++) {
      weight[place + i] += window[i];
      for (let c = 0; c < out.length; c++) out[c][place + i] += channels[c][source + i] * window[i];
    }
    before = source;
    if (last) break;
  }
  for (const c of out) for (let i = 0; i < to; i++) c[i] /= weight[i];
  return out;
}

/** The start near `wanted`, at most `max`, whose next `length` samples are most like those from `natural` on, which would go on without a seam. */
function bestSource(x: Float32Array, natural: number, wanted: number, length: number, max: number): number {
  const clamp = (s: number) => Math.min(max, Math.max(0, s));
  const size = Math.min(length, x.length - natural);
  const likeness = (s: number, step: number) => {
    let product = 0;
    let energy = 1e-9;
    for (let i = 0; i < size; i += step) {
      product += x[natural + i] * x[s + i];
      energy += x[s + i] * x[s + i];
    }
    return product / Math.sqrt(energy);
  };
  const best = (first: number, end: number, move: number, step: number) => {
    let found = first;
    let most = -Infinity;
    for (let s = first; s <= end; s += move) {
      const l = likeness(s, step);
      if (l > most) [most, found] = [l, s];
    }
    return found;
  };
  const near = best(clamp(wanted - SEARCH), clamp(wanted + SEARCH), COARSE, COARSE);
  return best(clamp(near - COARSE), clamp(near + COARSE), 1, 2);
}
