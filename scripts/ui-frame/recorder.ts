// The clip editor on a clip with Tracks: the Mic's Speaker is "Recorder", first in every list with the
// number key 1 and a colour of its own, the video plays the file's first audio stream, and a Speaker
// added next to the Recorder alone is `speaker_1`.

import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FireshareMock, Speaker, Transcript } from "../fireshare-mock.ts";
import type { Part } from "../ui-check-frame.ts";
import { type Page, check, until, ESC } from "../ui-driver.ts";
import {
  acceptAllButton,
  addLineButton,
  addSpeakerButton,
  clipAudioTracks,
  clipSoundHz,
  clipTracks,
  clipVideoShows,
  clipWords,
  menuEntryTexts,
  mergeSpeakerButton,
  newLineSpeakers,
  openMenu,
  pickClipAudioTrack,
  pickSpeakerPerson,
  reviewEntry,
  seer,
  shows,
  speakerHeaders,
  tab,
  transcript,
  transcriptWord,
  turnSpeakerChoices,
  wordFinder,
} from "../ui-finders.ts";
import { screenshotThemes, setTheme } from "../ui-lanes.ts";
import { day } from "../ui-review.ts";

const [BOTH, ALONE] = ["b1", "b2"];
const OTHERS = "From others";

/** Five sounds as in a clip with Tracks; the first is mono and unmarked, so no player takes it for being the default. */
function fiveStreams(): Buffer {
  const dir = mkdtempSync(join(tmpdir(), "steamreplay-tracks-"));
  try {
    const file = join(dir, "video.mp4");
    const tones = [400, 1000, 1600, 2200, 2800];
    execFileSync("ffmpeg", [
      ..."-hide_banner -nostdin -v error -f lavfi -i testsrc2=size=640x360:rate=30:duration=6".split(" "),
      ...tones.flatMap((hz) => ["-f", "lavfi", "-i", `sine=frequency=${hz}:sample_rate=48000:duration=6`]),
      ...["-map", "0:v", ...tones.flatMap((_, i) => ["-map", `${i + 1}:a`])],
      ..."-c:v libx264 -preset ultrafast -pix_fmt yuv420p -c:a aac -ac 2 -ac:a:0 1 -disposition:a:0 0 -disposition:a:2 default -movflags +faststart".split(" "),
      file,
    ]);
    return readFileSync(file);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const speaker = (label: string): Speaker => ({ label, name: null, person_id: null, status: "anonymous", score: null, has_voice: true });
const line = (text: string, start: number, label: string) => text.split(" ").map((t, i) => ({ text: t, start: start + i * 0.4, end: start + i * 0.4 + 0.35, speaker: label, logprob: -0.1 }));
const said = (...words: Transcript["words"]): Transcript => ({ language: "en", speakers: [...new Set(words.map((w) => w.speaker))].map(speaker), words });

async function steps(page: Page, fireshare: FireshareMock) {
  const see = seer(page);
  const names = async () => (await clipTracks(page)).map((t) => t.name).join(", ");
  const tracksAre = (wanted: string) => until(`the tracks ${wanted}`, async () => (await names()) === wanted);
  const headers = async () => (await speakerHeaders(page)).map((h) => `${h.key} ${h.name} [${h.shown}]`).join(", ");
  const stored = (id: string) => fireshare.clips.get(id)?.correction?.transcript;
  const word = wordFinder(page);

  await page.click(tab("To review"));
  await page.click(reviewEntry("Both", OTHERS));
  await see("the transcript", transcript("hello"));
  await until("the video", () => clipVideoShows(page), 30_000);
  // The Voice's Speaker talks first; the Recorder is the first row all the same.
  await tracksAre("Recorder, Speaker 2, Add Speaker, Audio, Laughter");
  check(`the headers: ${await headers()}`, (await headers()) === "1 Recorder [Recorder], 2 Speaker 2 [Speaker 2]");
  const colors = (await speakerHeaders(page)).map((h) => h.color);
  check(`each in its own colour: ${colors.join(" and ")}`, colors[0] !== colors[1] && colors[0] === "rgb(229, 56, 59)");
  check("there is nothing to accept", !(await shows(page, acceptAllButton)));
  // WebKitGTK picks the first stream by itself; another webview need not, so the app says it.
  await pickClipAudioTrack(page, 2);
  const playing = await clipAudioTracks(page);
  check(`the video plays the first audio stream alone, also when the player had picked the third: ${playing}`, playing?.join() === "true,false,false,false,false");
  await screenshotThemes(page, "recorder ");
  const hz = await clipSoundHz(page);
  check(`what plays is the first stream's 400 Hz tone: ${hz} Hz`, Math.abs(hz - 400) < 10);

  const moveTo = await turnSpeakerChoices(page, 1);
  check(`a turn's Speaker picker lists the Recorder first: ${moveTo}`, moveTo.join() === "Recorder,Speaker 2,New Speaker");
  await page.click(mergeSpeakerButton("Speaker 2"));
  await see("the merge menu", openMenu("Merge Speaker 2 into"));
  check(`merging offers the Recorder: ${await menuEntryTexts(page)}`, (await menuEntryTexts(page)).join() === "Recorder");
  await page.key(ESC);
  await page.click(addLineButton(1));
  await until("the new line's Speakers", async () => (await newLineSpeakers(page)).length > 0);
  check(`a new line offers: ${await newLineSpeakers(page)}`, (await newLineSpeakers(page)).join() === "1 Recorder,2 Speaker 2,N new");
  await page.key(ESC);

  await page.click(transcriptWord("hello"));
  await page.key("1");
  await until("the word to be the Recorder's", async () => (await word("hello")).speaker === "Recorder");
  console.log("ok  key 1 moves the selected word to the Recorder");

  // Once it has a Person, the Speaker shows that name.
  await pickSpeakerPerson(page, "Recorder", 1);
  await tracksAre("Ana, Speaker 2, Add Speaker, Audio, Laughter");
  check("the named Recorder keeps the colour", (await speakerHeaders(page))[0].color === colors[0]);
  check("and its words say the name", (await clipWords(page)).filter((w) => w.speaker === "Ana").length > 0);
  await page.key(ESC);

  await page.click(reviewEntry("Alone", OTHERS));
  await see("the second clip", transcript("solo"));
  await tracksAre("Recorder, Add Speaker, Audio, Laughter");
  await page.click(addSpeakerButton);
  await tracksAre("Recorder, Speaker 2, Add Speaker, Audio, Laughter");
  await until("the added Speaker to be stored", () => stored(ALONE)?.speakers.length === 2);
  const labels = stored(ALONE)!.speakers.map((s) => s.label).join();
  check(`a Speaker added next to the Recorder alone is stored as: ${labels}`, labels === "mic,speaker_1");
  await setTheme(page, "Dark");
}

const clip = (title: string, i: number, t: Transcript) => ({ title, uploader: "tim", heldAt: day(i), duration: 6, game: "Portal", transcript: t, video: fiveStreams() });

export default {
  fireshare: {
    persons: [{ id: 1, name: "Ana" }],
    clips: {
      [BOTH]: clip("Both", 1, said(...line("hello there", 0.5, "speaker_1"), ...line("I am recording", 2, "mic"))),
      [ALONE]: clip("Alone", 2, said(...line("solo words here", 0.5, "mic"))),
    },
  },
  steps,
} satisfies Part;
