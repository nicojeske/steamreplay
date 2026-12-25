// PROTOTYPE, throwaway: edits a clip, names nothing, marks it reviewed, closes it, and lists what reached the (fake) Fireshare.
import { mockFireshare } from "./fireshare-mock.ts";
import { check, DELETE, sleep, until, withApp } from "./ui-driver.ts";
const fireshare = await mockFireshare({ clips: { "7100": { title: "Tim's clutch", uploader: "tim", duration: 6 } } });
await withApp(async (page) => {
  const words = () => page.js<number>(`return document.querySelectorAll(".sl-block").length`);
  await page.click(`//div[contains(@class,"sw-switcher")]//button[.="Open a clip"]`);
  await until("words", async () => (await words()) > 0, 30_000);
  const before = await words();
  await page.click(`(//*[contains(@class,"sl-block")])[1]`);
  await page.key(DELETE);
  await until("the word to go", async () => (await words()) === before - 1);
  await sleep(4000);
  check("the edit counts as saved", await page.js<boolean>(`return document.querySelector(".clip-bar").textContent.includes("Saved")`));
  await page.key("r");
  await sleep(1500);
  await page.click(`//button[contains(.,"Close")]`);
  await sleep(1500);
  const writes = fireshare.requests.filter((r) => r.method !== "GET").map((r) => `${r.method} ${r.path}`);
  console.log("reached Fireshare besides GET:", [...new Set(writes)]);
}, { fireshare });
