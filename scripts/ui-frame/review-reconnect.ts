// Fireshare connected elsewhere while somebody else's clip is open: to another server, to the same one as
// another account, and anew after Disconnect. The old server's download and names go, another server is
// never told of the clip, and on the same server the clip works on.

import { type Clip, type FireshareMock, mockFireshare, sampleVideo } from "../fireshare-mock.ts";
import type { Part } from "../ui-check-frame.ts";
import { type Page, CTRL, DELETE, ENTER, ESC, check, combo, sleep, until } from "../ui-driver.ts";
import {
  buttonIn,
  clipBar,
  clipNotice,
  clipPlayer,
  clipVideoShows,
  dialog,
  goner,
  openReviewEntry,
  reviewEntry,
  reviewGroups,
  seer,
  serverField,
  settingsTab,
  settingsText,
  shows,
  tab,
  toast,
  transcript,
  transcriptWord,
} from "../ui-finders.ts";
import { clip } from "../ui-review.ts";

const OTHERS = "From others";
const UNSAVED = dialog("Your last edit is not saved");
const QUESTION = "Disconnect from Fireshare?";
/** Video ids that show in no other request by chance. */
const [OLD, SECOND, THERE, MINE] = ["abad1dea01", "abad1dea02", "feedface01", "feedface02"];

async function steps(page: Page, here: FireshareMock) {
  const see = seer(page);
  const gone = goner(page);
  const openSettings = async () => {
    await combo(page, CTRL, ",");
    await see("the settings", dialog("Settings"));
    await sleep(300); // They move in.
    await page.click(settingsTab("Fireshare"));
  };
  const closeSettings = async () => {
    await page.key(ESC);
    await gone("the settings", dialog("Settings"));
  };
  const settingsSay = (words: string) => until(`the settings to say "${words}"`, async () => (await settingsText(page)).includes(words));
  const listed = async (groups: [string, string[]][]) => {
    const want = JSON.stringify(groups);
    // Well before the next read by itself, 30 s later.
    await until(`the list ${want}`, async () => JSON.stringify((await reviewGroups(page)).map(([g, rows]) => [g, rows.map((r) => r.split(" 0:")[0])])) === want, 10_000);
  };

  const half = Math.floor(sampleVideo().length / 2);
  let goOn = () => {};
  here.answer("GET /api/clips/*/review-video", { pause: { after: half, until: new Promise<void>((go) => (goOn = go)) } }, { times: 1 });
  const there = await mockFireshare({
    clips: {
      [THERE]: clip("There", "ana", 1),
      [MINE]: clip("Mine there", "ui-check", 2),
    },
  });
  try {
    // Another server, while the video is on its way.
    await page.click(tab("To review"));
    await page.click(reviewEntry("Old", OTHERS));
    await see("the question about tim", dialog("tim is reviewing this clip"));
    await page.click(buttonIn("tim is reviewing this clip", "Open anyway"));
    await see("the download", clipPlayer("Downloading the video… 50%"));
    await see("who else has the clip", clipBar("tim is reviewing it, too"));
    await see("how many are left", clipBar("2 left to review"));

    // The approval on the new server's page takes a while, as it does for a person.
    there.connect = "pending";
    await openSettings();
    await page.click(serverField);
    await combo(page, CTRL, "a");
    for (const letter of there.url) await page.key(letter);
    await page.click(buttonIn("Settings", "Connect"));
    await until("the code", () => there.requestsTo("POST /api/connect/token").length > 0);
    await closeSettings();
    await see("the transcript", transcript("knap"));
    const named = () => there.requests.filter((r) => JSON.stringify([r.path, r.body]).includes("abad1dea")).map((r) => `${r.method} ${r.path}`);
    // Two more polls, so that whatever Connect set off has been asked by now.
    const polls = there.requestsTo("POST /api/connect/token").length;
    await until("the app to ask again", () => there.requestsTo("POST /api/connect/token").length > polls + 1);
    const early = there.requests.map((r) => `${r.method} ${r.path}`).filter((r) => !r.startsWith("POST /api/connect/"));
    check(`while the new server waits for approval, it hears of nothing else, so never the old token: ${early}`, early.length === 0);
    check("the clip's own server is still the connected one", await shows(page, clipBar("2 left to review")));
    there.connect = "approved";

    await see("the app to be connected", toast(`Connected to Fireshare as ${there.username}`));
    const revoked = (server: FireshareMock) => server.requestsTo("DELETE /api/upload/token").length;
    check("the old token is revoked on its own server, not on the new one", revoked(here) === 1 && revoked(there) === 0);
    await page.click(transcriptWord("knap"));
    await page.key(DELETE);
    await see("why the edit is not saved", clipNotice("Fireshare is connected to another server than this clip's"));
    await listed([["My clips", ["Mine there"]], [OTHERS, ["There"]]]);
    await gone("tim's name", clipBar("tim is reviewing"));
    check("no number is shown", !(await shows(page, clipBar("left to review"))));
    await gone("the download", clipPlayer("Downloading the video"));
    await page.screenshot("another server");

    // The unsaved edit: leaving asks, and Keep editing keeps it.
    await page.key(ESC);
    await see("the question about the edit", UNSAVED);
    await page.screenshot("unsaved edit");
    await page.click(buttonIn("Your last edit is not saved", "Keep editing"));
    await gone("the question", UNSAVED);
    check("the clip is still open with its edit", (await shows(page, clipBar("Old"))) && !(await shows(page, transcriptWord("knap"))));
    check(`the new server never heard of the clip: ${named()}`, named().length === 0);
    check("nor did the old one get the edit", here.clips.get(OLD)!.correction === null);

    await page.click(reviewEntry("There", OTHERS));
    await see("the question again", UNSAVED);
    await page.click(buttonIn("Your last edit is not saved", "Discard"));
    await see("the new server's clip", openReviewEntry("There", OTHERS));
    // One download runs at a time: this one waits for good if the old one, still held, did.
    await until("its video, while the old server's is still held back", () => clipVideoShows(page), 20_000);
    goOn();

    // The same server as another account.
    await see("its transcript", transcript("knap"));
    there.username = "ana";
    there.tokenRevoked = true;
    await openSettings();
    await page.click(buttonIn("Settings", "Test connection"));
    await see("Connect again to be offered", buttonIn("Settings", "Connect again"));
    // Connecting anew revokes the token before, which here is the very same one.
    const keepToken = there.answer("DELETE /api/upload/token", { status: 204 });
    await page.click(buttonIn("Settings", "Connect again"));
    await settingsSay("Connected as ana.");
    await closeSettings();
    keepToken();
    await listed([["My clips", ["There"]], [OTHERS, ["Mine there"]]]);
    const worksOn = async (who: string, word: string) => {
      const reports = () => there.requestsTo("PUT /api/clips/*/reviewing").length;
      const before = reports();
      await page.click(transcriptWord(word));
      await page.key(DELETE);
      await until(`the edit ${who} to be saved`, () => there.clips.get(THERE)!.correction?.transcript.words.every((w) => w.text !== word), 30_000);
      await until(`the clip to be reported ${who}`, () => reports() > before && there.reportedAt.has(THERE), 45_000);
      check(`the video plays ${who}`, await clipVideoShows(page));
    };
    await worksOn("as the other account", "knap");
    await page.screenshot("another account");

    // Disconnect, and connect again to the same server.
    await openSettings();
    await page.click(buttonIn("Settings", "Disconnect"));
    await page.click(buttonIn(QUESTION, "Disconnect"));
    await see("Connect to be offered", buttonIn("Settings", "Connect"));
    await closeSettings();
    await gone("the number", clipBar("left to review"));
    await openSettings();
    await page.click(serverField);
    await page.key(ENTER);
    await settingsSay("Connected as ana.");
    await closeSettings();
    await see("the number again", clipBar("2 left to review"));
    await worksOn("after connecting again", "Mann");
  } finally {
    goOn();
    there.close();
  }
}

export default {
  fireshare: {
    clips: {
      [OLD]: clip("Old", "tim", 1, { reviewing: ["tim"] }),
      [SECOND]: clip("Old too", "tim", 2),
    } satisfies Record<string, Partial<Clip>>,
  },
  steps,
} satisfies Part;
