// PROTOTYPE, throwaway: pictures of every way on real clips, on a hidden display with a copy of the profile. Nothing is played.
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { dataDir, profile, sleep, until, withApp, withFakeOpeners } from "./ui-driver.ts";

const app = "de.steamreplay.app";
function seed() {
  mkdirSync(join(dataDir, "highlights"), { recursive: true });
  mkdirSync(join(profile.XDG_CACHE_HOME, app), { recursive: true });
  const own = join(homedir(), ".local/share", app);
  execFileSync("cp", ["-r", "--reflink=auto", join(own, "settings.json"), join(own, "exports"), dataDir]);
  execFileSync("sh", ["-c", `cp --reflink=auto "${own}"/highlights/*.json "${dataDir}/highlights/"`]);
  execFileSync("cp", ["-r", "--reflink=auto", join(homedir(), ".cache", app, "steamreplay"), join(profile.XDG_CACHE_HOME, app)]);
  return { PATH: withFakeOpeners() };
}

await withApp(
  async (page) => {
    const text = (sel: string) => page.js<string>(`return document.querySelector(arguments[0])?.textContent ?? ""`, sel);
    await until("the queue", async () => (await text(".sw-switcher")).includes("Open a clip"), 60_000);
    // The clip with the most words per second among 12 of the queue, with two Speakers or more.
    console.log("clip", await page.js(`
      return (async () => {
        const { reviewQueueNow } = await import("/src/state/reviewStates.ts");
        const { listedEntries } = await import("/src/lib/reviewQueue.ts");
        const { openClipEditor } = await import("/src/state/clipEditor.ts");
        const { commands } = await import("/src/bindings.ts");
        const entries = listedEntries(reviewQueueNow()).slice(0, 12);
        const got = await Promise.all(entries.map((e) => commands.fireshareClipContext(e.videoId)));
        const rated = got.map((g, i) => {
          const words = g.status === "ok" ? (g.data.transcript?.words ?? []) : [];
          const lengths = words.map((w) => w.end - w.start).sort((a, b) => a - b);
          return { i, n: words.length, speakers: new Set(words.map((w) => w.speaker)).size, perS: words.length / (g.data?.duration || 60), p5: lengths[Math.floor(lengths.length * 0.05)], p25: lengths[Math.floor(lengths.length * 0.25)], p50: lengths[Math.floor(lengths.length / 2)], under90ms: lengths.filter((l) => l < 0.0934).length };
        });
        const best = rated.filter((r) => r.speakers > 1).sort((a, b) => b.perS - a.perS)[0] ?? rated[0];
        void openClipEditor(entries[best.i]);
        return { best, all: { words: rated.reduce((n, r) => n + r.n, 0), under90ms: rated.reduce((n, r) => n + r.under90ms, 0) } };
      })();`));
    await until("words", () => page.js<boolean>(`return document.querySelectorAll(".sl-block").length > 10`), 60_000);
    await sleep(1500);
    await sleep(4000); // The video and its waveform.
    // To where the most words are.
    const t = await page.js<number>(`
      const xs = [...document.querySelectorAll(".sl-block")].map((b) => parseFloat(b.style.left)).sort((a, b) => a - b);
      let best = [0, 0];
      xs.forEach((x, i) => { const n = xs.filter((y) => y >= x && y < x + 5).length; if (n > best[0]) best = [n, x + 2.5]; });
      return best[1];`);
    for (const pps of [100, 200, 400, 1200]) {
      await page.js(`
        const lane = document.querySelector(".sl-layer").getBoundingClientRect();
        const now = () => parseInt(document.querySelector(".sw-switcher").textContent.match(/(\\d+) px/)[1]);
        const [t, want] = arguments;
        return (async () => {
          const wait = () => new Promise((r) => setTimeout(r, 60));
          const wheel = (dy, x, shiftKey = false) => document.querySelector(".tracks-main").dispatchEvent(new WheelEvent("wheel", { deltaY: dy, clientX: x, clientY: lane.top + 5, shiftKey, bubbles: true, cancelable: true }));
          for (let i = 0; i < 60 && now() < want * 0.97; i++) {
            const sheet = document.querySelector(".sl-sheet").getBoundingClientRect();
            const x = Math.min(lane.right - 2, Math.max(lane.left + 2, sheet.left + (sheet.width * t) / 100));
            wheel(-Math.min(120, Math.log(want / now()) / 0.0015), x);
            await wait();
          }
        })();`, t, pps);
      for (const way of ["A", "B", "C", "0"]) {
        await until(way, async () => {
          if ((await text(".sw-switcher b")) === way) return true;
          await page.js(`document.querySelector('.sw-switcher [aria-label="Next way"]').click()`);
          return false;
        });
        if (way === "B") {
          // A small word in the middle of the lanes: click selects it.
          await page.js(`
            const l = document.querySelector(".sl-layer").getBoundingClientRect();
            const b = [...document.querySelectorAll(".sl-block")].map((e) => [e, e.getBoundingClientRect()]).filter(([, r]) => r.left > l.left + l.width * 0.3 && r.left < l.left + l.width * 0.8 && r.width < 30)[0];
            b?.[0].setAttribute("data-shot", "1");`);
          if (await page.js<boolean>(`return !!document.querySelector("[data-shot]")`)) await page.click(`(//*[@data-shot])[1]`);
          await page.js(`document.querySelectorAll("[data-shot]").forEach((e) => e.removeAttribute("data-shot"))`);
        }
        await sleep(300);
        console.log(pps, way, await text(".sw-switcher"));
        console.log(await page.screenshot(`${pps}-${way}`));
      }
      await page.key("\uE00C"); // Esc clears the selection.
    }
  },
  { seed },
);
