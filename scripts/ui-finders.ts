// Everything the UI checks and the trial app look for in the app, named after what a person sees.
// It is the only place that knows the app's markup: a change to the markup adapts this file, and
// the checks stay as they are. A finder goes by role, label and visible text where the app has
// them, and by class only where it doesn't.
//
// Grouped by the place in the window: a new finder goes to its group, not to the end of the file.
// Some finders are XPaths, for `page.click` and `shows`; the others read from the page.

import { type Page, until } from "./ui-driver.ts";

// --- General: buttons, dialogs and toasts ---

/** A button by its whole text, or by its name if it only has an icon. */
export const button = (name: string) => `//button[@aria-label="${name}" or normalize-space(.)="${name}"]`;

/** Whether an XPath from above finds anything now. */
export const shows = (page: Page, xpath: string) =>
  page.js<boolean>(`return document.evaluate(arguments[0], document, null, XPathResult.BOOLEAN_TYPE, null).booleanValue`, `boolean(${xpath})`);

/** Waits until `xpath` finds something; `what` names it if it never does. */
export const seer = (page: Page) => (what: string, xpath: string) => until(what, () => shows(page, xpath), 30_000);

/** The same until it finds nothing any more. */
export const goner = (page: Page) => (what: string, xpath: string) => until(`${what} to go`, async () => !(await shows(page, xpath)), 30_000);

/** All the text of the page, also what is out of sight. */
export const pageText = (page: Page) => page.js<string>(`return document.body.textContent`);

/** The middle of what an XPath from above finds, to click what a dialog blocks: WebDriver refuses to do that by the element. */
export const middleOf = (page: Page, xpath: string) =>
  page.js<{ x: number; y: number }>(
    `const r = document.evaluate(arguments[0], document, null, XPathResult.FIRST_ORDERED_NODE_TYPE, null).singleNodeValue.getBoundingClientRect();
     return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }`,
    xpath,
  );

/** A person to tick, in the approve picker or the upload dialog; `ticked` finds them only while ticked, or not. */
export const personChip = (name: string, ticked?: boolean) =>
  `//button[@aria-pressed${ticked === undefined ? "" : `="${ticked}"`}][contains(.,"${name}")]`;

/** A toast that says `saying`. */
export const toast = (saying: string) => `//*[@role="status" or @role="alert"][contains(.,"${saying}")]`;

/** A button on the toast that says `saying`. */
export const toastButton = (saying: string, name: string) => `${toast(saying)}//button[@aria-label="${name}" or normalize-space(.)="${name}"]`;

/** The Copy beside an error that says `saying`, in a Jobs row, the settings or the clip editor. */
export const copyBeside = (saying: string) => `//*[contains(@class,"job-error") or contains(@class,"callout") or contains(@class,"empty-state")][contains(.,"${saying}")]//button[normalize-space(.)="Copy"]`;

/** The toasts on screen, the newest last. */
export const toastTexts = (page: Page) =>
  page.js<string[]>(`return [...document.querySelectorAll('[role="status"], [role="alert"]')].map((t) => t.innerText)`);

/** A button of the open dialog. */
export const dialogButton = (name: string) => `//*[@role="dialog"]//button[contains(.,"${name}")]`;
/** The open dialog's main button, once it can be pressed. */
export const dialogSubmit = `//*[@role="dialog"]//button[@type="submit"][not(@disabled)]`;

export const dialogSubmitText = (page: Page) =>
  page.js<string>(`return document.querySelector('[role="dialog"] button[type="submit"]').textContent`);

/** The clips the question "Already clipped" names. */
export const clippedNames = (page: Page) => page.js<string[]>(`return [...document.querySelectorAll('[role="dialog"] li')].map((e) => e.textContent)`);

/** What the list of keyboard shortcuts says `keys` does, while it is open. */
export const shortcutText = (page: Page, keys: string) =>
  page.js<string | null>(
    `return [...document.querySelectorAll('[role="dialog"] .shortcut-row')].find((r) => r.querySelector("dd").textContent === arguments[0])?.querySelector("dt").textContent ?? null`,
    keys,
  );

/** An open dialog or sheet by its title. */
export const dialog = (title: string) => `//*[@role="dialog"][.//h2[normalize-space(.)="${title}"]]`;

/** The same dialog, once it says `saying`. */
export const dialogSaying = (title: string, saying: string) => `${dialog(title)}[contains(.,"${saying}")]`;

/** A button of one dialog, by its whole text, while another one is open below or above it. */
export const buttonIn = (title: string, name: string) => `${dialog(title)}//button[normalize-space(.)="${name}"]`;

export type Box = { width: number; height: number; left: number; top: number; fromRight: number; fromBottom: number };

const boxOf = (page: Page, selector: string) =>
  page.js<Box>(
    `const r = document.querySelector(arguments[0]).getBoundingClientRect();
     return { width: r.width, height: r.height, left: r.left, top: r.top, fromRight: innerWidth - r.right, fromBottom: innerHeight - r.bottom }`,
    selector,
  );

/** Where the open dialog or sheet stands in the window. */
export const dialogBox = (page: Page) => boxOf(page, '[role="dialog"]');

/** Where the toasts stand in the window. */
export const toastsBox = (page: Page) => boxOf(page, ".toasts");

/** Watches the toasts from now on, every frame. The function it returns says how many frames had some, and how wide their scrollbar was at most. */
export async function watchToastScrollbar(page: Page) {
  await page.js(
    `const seen = window.toastFrames = { frames: 0, scrollbar: 0 };
     const look = () => {
       if (window.toastFrames !== seen) return;
       const stack = document.querySelector(".toasts");
       if (stack?.childElementCount) { seen.frames++; seen.scrollbar = Math.max(seen.scrollbar, stack.offsetWidth - stack.clientWidth); }
       requestAnimationFrame(look);
     };
     requestAnimationFrame(look)`,
  );
  return () => page.js<{ frames: number; scrollbar: number }>(`const seen = window.toastFrames; window.toastFrames = undefined; return seen`);
}

/** The keyboard is in the open dialog or sheet. */
export const focusInDialog = (page: Page) => page.js<boolean>(`return document.activeElement?.closest('[role="dialog"]') != null`);

/** The search field of the shortcuts sheet has the focus. */
export const focusInShortcutSearch = (page: Page) => page.js<boolean>(`return document.activeElement?.getAttribute("aria-label") === "Search shortcuts"`);

/** "1:02.5" as seconds. */
export const seconds = (time: string) => time.split(":").reduce((t, part) => t * 60 + Number(part), 0);

// --- The mouse, for what `page.click` can't do ---

/** Runs pointer actions, one after the other; a button stays down until a `buttonUp`. */
export const mouser = (page: Page) => (...actions: object[]) => page.perform({ type: "pointer", id: "mouse", actions });

export const buttonDown = (button = 0) => ({ type: "pointerDown", button });
export const buttonUp = (button = 0) => ({ type: "pointerUp", button });

/** A click where the pointer is: 2 is the right button. */
export const press = (button = 0) => [buttonDown(button), buttonUp(button)];

/** The pointer to `x`, `y` in `duration` ms. */
export const moveTo = ({ x, y }: { x: number; y: number }, duration = 100) => ({ type: "pointerMove", x: Math.round(x), y: Math.round(y), duration });

// --- Top bar, rails, panels and dividers ---

/** A tab of a panel. */
export const tab = (name: string) => `//*[@role="tab"][contains(normalize-space(.),"${name}")]`;

/** An icon at the window's edge, by its panel's name; with `lit`, only while it is lit or not. */
export const railIcon = (name: string, lit?: boolean) =>
  `//nav//button[@aria-label="${name}"]${lit === undefined ? "" : `[@aria-pressed="${lit}"]`}`;

/** The divider between two panels, by its name. */
export const divider = (name: string) => `//*[@role="separator"][@aria-label="${name}"]`;

/** The text marked in the window, as for copying it. */
export const markedText = (page: Page) => page.js<string>(`return getSelection().toString()`);

/** The size of a panel by its name, or `null` while it is hidden. */
export const panelSize = (page: Page, name: string) =>
  page.js<{ width: number; height: number } | null>(
    `const r = document.querySelector('section[aria-label="' + arguments[0] + '"]')?.getBoundingClientRect();
     return r && r.width > 0 && r.height > 0 ? { width: Math.round(r.width), height: Math.round(r.height) } : null`,
    name,
  );

/** Waits for the panel `name` to be in sight, or to be gone. */
export const panelWaits = (page: Page) => ({
  shown: (name: string) => until(`the panel ${name}`, () => panelSize(page, name)),
  hidden: (name: string) => until(`the panel ${name} to go`, async () => (await panelSize(page, name)) === null),
});

/** Where a panel stands in the window, by its name. */
export const panelBox = (page: Page, name: string) => boxOf(page, `section[aria-label="${name}"]`);

/** The video's area, without its controls. */
export const videoBox = (page: Page) => boxOf(page, ".video-frame");

/**
 * The controls that the panel or the line they stand in cuts off at its left or right end, or that
 * leave the window there. Not what lies on the tracks, which show a part of the time.
 */
export const cutOffControls = (page: Page) =>
  page.js<string[]>(`return [...document.querySelectorAll("button, select, input")].filter((c) => {
    const r = c.getBoundingClientRect();
    if (r.width === 0 || r.height === 0 || c.closest(".track-lane")) return false;
    if (r.left < 0 || r.right > innerWidth) return true;
    for (let p = c.parentElement; p; p = p.parentElement) {
      const box = p.getBoundingClientRect();
      if (getComputedStyle(p).overflowX !== "visible" && (r.left < box.left - 1 || r.right > box.right + 1)) return true;
    }
    return false;
  }).map((c) => c.getAttribute("aria-label") ?? c.textContent)`);

/**
 * The buttons and recordings in sight in the panel `name` that something else covers at their left end, middle or
 * right end, so that a click there misses them. A scrollbar that floats over the content covers too.
 */
export const coveredControls = (page: Page, name: string) =>
  page.js<string[]>(
    `return [...document.querySelector('section[aria-label="' + arguments[0] + '"]').querySelectorAll('button, select, input, [role="option"]')].filter((c) => {
      const r = c.getBoundingClientRect();
      const y = r.top + r.height / 2;
      if (r.width === 0 || r.height === 0 || getComputedStyle(c).visibility !== "visible") return false;
      for (let p = c.parentElement; p; p = p.parentElement) {
        const box = p.getBoundingClientRect();
        if (getComputedStyle(p).overflowY !== "visible" && (y < box.top || y > box.bottom)) return false;
      }
      return [r.left + 3, r.left + r.width / 2, r.right - 3].some((x) => !c.contains(document.elementFromPoint(x, y)));
    }).map((c) => c.getAttribute("aria-label") ?? c.textContent)`,
    name,
  );

/** Whether all of what `xpath` finds is in sight, and not scrolled out of its panel. */
export const inSight = (page: Page, xpath: string) =>
  page.js<boolean>(
    `const e = document.evaluate(arguments[0], document, null, XPathResult.FIRST_ORDERED_NODE_TYPE, null).singleNodeValue;
     const r = e?.getBoundingClientRect();
     if (!r?.height) return false;
     for (let p = e.parentElement; p; p = p.parentElement) {
       const box = p.getBoundingClientRect();
       if (getComputedStyle(p).overflowY !== "visible" && (r.top < box.top - 1 || r.bottom > box.bottom + 1)) return false;
     }
     return true`,
    xpath,
  );

/** How far the content of the panel `name` can scroll, in pixels: 0 when all of it fits. */
export const scrollRoom = (page: Page, name: string) =>
  page.js<number>(
    `const panel = document.querySelector('section[aria-label="' + arguments[0] + '"]');
     return Math.max(0, ...[...panel.querySelectorAll("*")].filter((e) => /auto|scroll/.test(getComputedStyle(e).overflowY)).map((e) => e.scrollHeight - e.clientHeight))`,
    name,
  );

/** The active tabs of the panels at the right that are in sight, for example "Highlights" and "Export". */
export const activeTabs = (page: Page) =>
  page.js<string[]>(`return [...document.querySelectorAll('.column-right [role="tab"][aria-selected="true"]')].filter((t) => t.offsetParent).map((t) => t.firstChild.textContent)`);

/** A free spot of the top bar, which moves the window: the app's name. */
export const windowTitle = `//header//*[normalize-space(.)="SteamReplay"]`;

/** Where a button of the window stands, and how far it is from the window's right edge. */
export const windowButtonBox = (page: Page, name: "Minimise" | "Maximise" | "Restore" | "Close the window") =>
  page.js<{ width: number; height: number; top: number; fromRight: number }>(
    `const r = document.querySelector('header button[aria-label="' + arguments[0] + '"]').getBoundingClientRect();
     return { width: r.width, height: r.height, top: r.top, fromRight: innerWidth - r.right }`,
    name,
  );

/** The picture that glows behind the panels, or `null` on a plain ground. */
export const glow = (page: Page) =>
  page.js<string | null>(`const image = getComputedStyle(document.querySelector(".app")).backgroundImage; return image === "none" ? null : image`);

/** What the top bar says of the open recording; `null` without one, and while a clip is open. */
export const openRecordingText = (page: Page) => page.js<string | null>(`return document.querySelector("header .topbar-open")?.innerText ?? null`);

// --- Status bar ---

/** An item of the status bar that says `saying`. */
export const statusItem = (saying: string) => `//footer[@aria-label="Status"]//button[contains(normalize-space(.),"${saying}")]`;

export const statusText = (page: Page) => page.js<string>(`return document.querySelector('footer[aria-label="Status"]').innerText.replace(/\\s+/g, " ")`);

/** A choice of the theme in the settings. */
export const themeButton = (name: "System" | "Dark" | "Light") => `//*[@aria-label="Theme"]//button[normalize-space(.)="${name}"]`;

/** The open section of the settings, while they are open. */
export const settingsSection = (name: string) => `//*[@role="dialog"]//*[@role="tab"][@aria-selected="true"][normalize-space(.)="${name}"]`;

/** A section's name at the left of the settings. */
export const settingsTab = (name: string) => `//*[@role="dialog"]//*[@role="tab"][normalize-space(.)="${name}"]`;

/** What the open section of the settings says. */
export const settingsText = (page: Page) => page.js<string>(`return document.querySelector('[role="dialog"] [role="tabpanel"][data-state="active"]').innerText`);

export const serverField = `//input[@aria-label="Fireshare server URL"]`;

/** The heading in the Fireshare settings that opens the field for a token. */
export const pasteTokenHeading = `//summary[contains(., "Advanced: paste an API token")]`;

/** The code to approve in the browser, in the settings. */
export const connectCode = (code: string) => `${dialog("Settings")}//strong[normalize-space(.)="${code}"]`;

// --- No recording open, loading and failed ---

/** What the wide panel says while no recording is open; `null` while one is. */
export const noRecordingText = (page: Page) => page.js<string | null>(`return document.querySelector('section[aria-label="Recording"]')?.innerText ?? null`);

/** Retry in a panel, by the panel's name. */
export const retryIn = (panel: string) => `//section[@aria-label="${panel}"]//button[normalize-space(.)="Retry"]`;

// --- Library ---

/** What the Library says. */
export const libraryText = (page: Page) => page.js<string>(`return document.querySelector('section[aria-label="Library"]').innerText`);


/** A recording in the Library; part of its id is enough. */
export const recording = (id: string) => `//*[@role="option"][contains(@data-id,"${id}")]`;

/** That recording in the Library while it is the open one. */
export const recordingIsOpen = (id: string) => `${recording(id)}[@aria-selected="true"]`;

/** Gives the Library's first recording the keyboard, without a click, which would open it. False without one. */
export const focusFirstRecording = (page: Page) =>
  page.js<boolean>(`const card = document.querySelector('[role="option"][data-row]'); card?.focus(); return !!card && document.activeElement === card`);

/** Whether the Library marks a recording as the open one. */
export const recordingIsMarked = (page: Page) => page.js<boolean>(`return document.querySelector('[role="option"][aria-selected="true"]') !== null`);

// --- Highlights ---

/** A row of the Highlights tab by its title; with `saying`, only while it shows each of these texts. */
export const highlightRow = (title: string, ...saying: string[]) =>
  `//li[contains(@class,"highlight")][.//*[contains(@class,"highlight-title")][contains(.,"${title}")]]` +
  saying.map((text) => `[contains(.,"${text}")]`).join("");

/** A button in that row. */
export const rowButton = (title: string, name: string) => `${highlightRow(title)}//button[contains(.,"${name}")]`;

/** The same by the whole name, for a button that is only an icon as well. */
export const rowIconButton = (title: string, name: string) => `${highlightRow(title)}${button(name)}`;

/** The header of a running gag by its title; with `saying`, only while it shows each of these texts. */
export const gagHeader = (title: string, ...saying: string[]) => `${highlightRow(title, ...saying)}[contains(@class,"gag-header")]`;

/** The same while the gag is the selected row. */
export const selectedGagHeader = (title: string) => `${gagHeader(title)}[@aria-current="true"]`;

export const gagButton = (title: string, name: string) => `${gagHeader(title)}${button(name)}`;

/** The name in a gag's name field while the keyboard is in it, else null. */
export const gagNameField = (page: Page) =>
  page.js<string | null>(`const a = document.activeElement; return a?.getAttribute("aria-label") === "Running gag title" ? a.value : null`);

/** A button of the gag whose name field is open, and which so has no title to find it by. */
export const namingGagButton = (name: string) => `//li[contains(@class,"gag-header")][.//input]${button(name)}`;

/** The texts of the gag picker in the selected row; null without one. */
export const gagChoices = (page: Page) =>
  page.js<string[] | null>(`const s = document.querySelector("li.highlight.selected:not(.gag-header) .gag-picker"); return s && [...s.options].map((o) => o.text)`);

/** Chooses `name` there as its menu does, which WebDriver can't press: the system draws it. */
export const chooseGag = (page: Page, name: string) =>
  page.js(
    `const s = document.querySelector("li.highlight.selected:not(.gag-header) .gag-picker");
     s.focus(); s.value = [...s.options].find((o) => o.text === arguments[0]).value; s.dispatchEvent(new Event("change", { bubbles: true }))`,
    name,
  );

/** The "You are" choice in the Fireshare settings: who is chosen and who is offered. */
export const youAre = (page: Page) =>
  page.js<{ chosen: string; offered: string[]; off: boolean } | null>(
    `const s = document.querySelector('[role="dialog"] select[aria-label="You are"]');
     return s && { chosen: s.selectedOptions[0]?.text, offered: [...s.options].map((o) => o.text), off: s.disabled }`,
  );

export const chooseYouAre = (page: Page, name: string) =>
  page.js(
    `const s = document.querySelector('[role="dialog"] select[aria-label="You are"]');
     s.focus(); s.value = [...s.options].find((o) => o.text === arguments[0]).value; s.dispatchEvent(new Event("change", { bubbles: true }))`,
    name,
  );

/** Which rows and gag headers of the Highlights list have buttons for their file, with the names of these, as "Title: Play in …, …". */
export const fileButtons = (page: Page) =>
  page.js<string[]>(`return [...document.querySelectorAll("li.highlight")].filter((li) => li.querySelector(".path-actions")).map((li) =>
    li.querySelector(".highlight-title").textContent + ": " + [...li.querySelectorAll(".path-actions button")].map((b) => b.getAttribute("aria-label")).join(", "))`);

/** The row's badge for where its Clip transcript stands; a click opens the clip editor. */
export const reviewChip = (title: string) => `${highlightRow(title)}//button[contains(@class,"review-chip")]`;

/** The button beside "All 6 are ignored". */
export const showIgnoredButton = `//section[@aria-label="Highlights and Moments"]//button[normalize-space(.)="Show"]`;

/** The box "Show ignored" above the list. */
export const showIgnoredBox = `//section[@aria-label="Highlights and Moments"]//label[contains(.,"Show ignored")]//input`;

/** What the Highlights tab is called, with its count. */
export const highlightsTabName = async (page: Page) =>
  (await page.js<string>(`return document.querySelector('section[aria-label="Highlights and Moments"] [role="tab"]').innerText`)).replace(/\s+/g, " ");

/** The title field of the approve picker. */
export const titleField = `//input[@aria-label="Highlight title"]`;

/** The approve picker's choice of the game on Fireshare. */
export const gameSelect = `//select[@aria-label="Fireshare game"]`;

const PICKER = `//*[@role="group"][@aria-label="Approve"]`;

/** Cancel or Approve in the approve picker. */
export const pickerButton = (name: "Cancel" | "Approve") => `${PICKER}//button[normalize-space(.)="${name}"]`;

/** What the open approve picker says; `null` while it is closed. */
export const pickerText = (page: Page) => page.js<string | null>(`return document.querySelector('[role="group"][aria-label="Approve"]')?.innerText ?? null`);

/** What has the keyboard in the approve picker, by its name: "Highlight title", "People", "Fireshare game" or a button's text. */
export const pickerFocus = (page: Page) =>
  page.js<string | null>(
    `const a = document.activeElement;
     return a?.closest('[role="group"][aria-label="Approve"]') ? (a.getAttribute("aria-label") ?? a.textContent) : null`,
  );

/** The row with the open approve picker: what it says, its height, and whether all of it is in sight in the list. */
export const pickerRow = (page: Page) =>
  page.js<{ text: string; height: number; inSight: boolean }>(
    `const row = document.querySelector('[role="group"][aria-label="Approve"]').closest("li");
     const r = row.getBoundingClientRect(), list = row.closest('[role="tabpanel"]').getBoundingClientRect();
     return { text: row.innerText, height: Math.round(r.height), inSight: r.top >= list.top - 1 && r.bottom <= list.bottom + 1 }`,
  );

export type HighlightRow = {
  title: string;
  status: string;
  /** The ranges of its segments, as shown; segments are joined by "+". */
  times: string;
  selected: boolean;
  /** Marked as no longer having the stored range. */
  changed: boolean;
};

/** The Moments list shows only the laughs once this is pressed. */
export const laughsFilter = `//section[@aria-label="Highlights and Moments"]//button[normalize-space(.)="Laughs"]`;

/** What the Highlights tab says, all of it. */
export const highlightsText = (page: Page) =>
  page.js<string>(`return document.querySelector('section[aria-label="Highlights and Moments"] [role="tabpanel"][data-state="active"]').innerText`);

/** The rows of the Highlights tab. A row has no title while its approve picker is open. */
export const highlightRows = (page: Page) =>
  page.js<HighlightRow[]>(`return [...document.querySelectorAll("li.highlight")].map((li) => ({
    title: li.querySelector(".highlight-title")?.textContent ?? "",
    status: li.querySelector(".highlight-status")?.textContent ?? "",
    times: li.querySelector(".highlight-head .highlight-times")?.textContent ?? "",
    selected: li.getAttribute("aria-current") === "true",
    changed: !!li.querySelector(".highlight-changed") }))`);

export const highlightRowByTitle = async (page: Page, title: string) => (await highlightRows(page)).find((r) => r.title.includes(title));

export const selectedHighlightRow = async (page: Page) => (await highlightRows(page)).find((r) => r.selected);

/** The title in the approve picker's field, once the keyboard is in it. */
export const focusedTitle = (page: Page) =>
  page.js<string | null>(`const a = document.activeElement; return a?.getAttribute("aria-label") === "Highlight title" ? a.value : null`);

/** The text of what has the focus, or its tag if it has none; "BODY" once the focus is lost. */
export const focusedText = (page: Page) => page.js<string>(`const a = document.activeElement; return (a !== document.body && a.innerText.trim()) || a.tagName`);

// --- Player and selection ---

/** What the player says of a recording whose Tracks can't be used; `null` with nothing to say. */
export const tracksNote = (page: Page) =>
  page.js<string | null>(`return document.querySelector('[aria-label="Player"] .tracks-note')?.innerText ?? null`);

/** Whether that note is within the player's panel, and the height the video keeps beside it. */
export const tracksNoteRoom = (page: Page) =>
  page.js<{ inside: boolean; video: number }>(`const p = document.querySelector('[aria-label="Player"]').getBoundingClientRect();
    const n = document.querySelector('.tracks-note').getBoundingClientRect();
    return { inside: n.bottom <= p.bottom && n.left >= p.left && n.right <= p.right, video: document.querySelector('.video-frame').getBoundingClientRect().height }`);

export const playSelectionButton = button("Play the selection");
/** The scissors before the first mark of a cut. */
export const cutStartButton = `//button[contains(@aria-label,"Cut a part out")]`;
/** The scissors once the cut has its first mark. */
export const cutEndButton = `//button[contains(@aria-label,"Cut out from the mark")]`;

/** The time under the video, in seconds. */
export const playheadSeconds = async (page: Page) =>
  seconds(await page.js<string>(`return document.querySelector(".timecode .num").textContent`));

/** The open recording's length beside it, "/ 1:00" for example. */
export const lengthText = (page: Page) => page.js<string>(`return document.querySelector(".timecode .faint").textContent`);

/** True once the video stands still: paused, with no seek under way. */
export const videoStandsStill = (page: Page) =>
  page.js<boolean>(`const v = document.querySelector("video"); return v.paused && !v.seeking && v.readyState > 1`);

/** The in and out times in the timeline's toolbar, as shown; none without a selection. */
export const selectionTimes = (page: Page) =>
  page.js<string[]>(`return [...document.querySelectorAll(".selection-readout .num:not(.selection-length)")].map((e) => e.textContent)`);

/** All of the selection in the timeline's toolbar, "No selection" included. */
export const selectionText = (page: Page) => page.js<string>(`return document.querySelector(".selection-readout").textContent`);

/** The volume slider of a Nightcap Recording's Track. */
export const trackSlider = (name: string) => `//*[@role="slider"][@aria-label="${name} volume"]`;

/** What the four Track sliders stand at (%), in their order. */
export const trackSliderValues = (page: Page) =>
  page.js<number[]>(`return [...document.querySelectorAll('.track-volumes [role="slider"]')].map((e) => Number(e.getAttribute("aria-valuenow")))`);

/** Puts the focus on a Track's slider, for its keys. */
export const focusTrackSlider = (page: Page, name: string) => page.js(`document.querySelector('[role="slider"][aria-label="${name} volume"]').focus()`);

/** Takes the focus off whatever has it. */
export const leaveFocus = (page: Page) => page.js(`document.activeElement.blur()`);

/** What opens the Track sliders, whatever they stand at. */
export const trackVolumesButton = `//button[starts-with(@aria-label,"Track volumes")]`;

/** Keeps hold of the elements that play the Tracks from now on, which are in no document, for `trackOffsets`. */
export const catchTracks = (page: Page) =>
  page.js(`const Real = window.Audio; window.caughtTracks = [];
    window.Audio = function (...args) { const el = new Real(...args); window.caughtTracks.push(el); return el; }; return null`);

/** What the page says about the video and each Track's element, for a failure to show. */
export const trackStates = (page: Page) =>
  page.js<string>(`const of = (m) => m && { t: Math.round(m.currentTime * 100) / 100, paused: m.paused, ended: m.ended, seeking: m.seeking,
      ready: m.readyState, volume: m.volume, muted: m.muted, rate: m.playbackRate,
      buffered: Array.from({ length: m.buffered.length }, (_, i) => m.buffered.start(i).toFixed(1) + "-" + m.buffered.end(i).toFixed(1)).join(",") };
    return JSON.stringify({ video: of(document.querySelector(".player video")), tracks: window.caughtTracks.slice(-4).map(of) })`);

/** Each Track's element reports silence, as WebKitGTK does when an old volume of it arrives late. */
export const dropTrackVolumes = (page: Page) => page.js(`for (const t of window.caughtTracks.slice(-4)) t.volume = 0`);

/**
 * How far the sound of each Track is ahead of the picture (ms). `null` while the video doesn't run, as at the end of
 * the recording: the elements' times say nothing then, and WebKitGTK can report a Track seconds off there.
 */
export const trackOffsets = (page: Page) =>
  page.js<number[] | null>(`const v = document.querySelector(".player video");
    return v.paused ? null : window.caughtTracks.slice(-4).map((a) => Math.round((a.currentTime - v.currentTime) * 1000))`);

/** What the open Track sliders say below them. */
export const trackVolumesNote = (page: Page) => page.js<string>(`return document.querySelector(".track-volumes-note")?.textContent ?? ""`);

/** The outline of the panel with the Track sliders, `none` when it has no ring. */
export const trackPanelOutline = (page: Page) => page.js<string>(`return getComputedStyle(document.querySelector(".track-volumes")).outlineStyle`);

// --- Timeline ---

/** True once the recording can be played and its audio is analysed, so the timeline has its waveform. */
export const recordingIsReady = (page: Page) =>
  page.js<boolean>(`const play = document.querySelector('button[aria-label="Play"], button[aria-label="Pause"]');
    return !!document.querySelector('[aria-label="Timeline"] .moments-lane canvas') && document.querySelector("video")?.readyState >= 3 && play?.disabled === false`);

/** The made-up recording's length: the timeline shows all of it, unless zoomed. */
const SHOWN_S = 60;

/** The point of the waveform (the Moments track) at `t` seconds, near its bottom. */
export const waveformPoint = (page: Page, t: number) =>
  page.js<{ x: number; y: number }>(
    `const r = document.querySelector('.moments-lane canvas').getBoundingClientRect();
     return { x: Math.round(r.left + r.width * arguments[0] / arguments[1]), y: Math.round(r.top + r.height - 12) }`,
    t,
    SHOWN_S,
  );

/** What the Moments track says instead of the waveform, "Analysing audio…" for example; empty once that is there. */
export const analysisText = (page: Page) => page.js<string>(`return document.querySelector(".track-moments .analysis-status")?.innerText ?? ""`);

/** A button in the Moments track: "Cancel" or "Analyse again". */
export const analysisButton = (name: string) => `//*[@aria-label="Timeline"]//*[contains(@class,"track-moments")]//button[normalize-space(.)="${name}"]`;

/** The point of the Exports track at `t` seconds. */
export const exportsTrackPoint = (page: Page, t: number) => trackPoint(page, "Exports", t);

/** True once something is on the Exports track. */
export const hasExportsTrack = (page: Page) => page.js<boolean>(`return !!document.querySelector('[aria-label="Exports"] .block')`);

/** `note`: why a thin one has nothing on it, such as "silent". */
export type Track = { name: string; count: string; note: string; height: number };

/** The timeline's tracks from top to bottom; a hidden or empty one is 18 px high. */
export const tracks = (page: Page) =>
  page.js<Track[]>(`return [...document.querySelectorAll('[aria-label="Timeline"] .track')].map((t) => ({
    name: t.getAttribute("aria-label"),
    count: t.querySelector(".track-count")?.textContent ?? "",
    note: t.querySelector(".track-note")?.textContent ?? "",
    height: Math.round(t.getBoundingClientRect().height) }))`);

/** The button of the timeline's toolbar that switches the Track lanes off and on. */
export const lanesButton = `//button[starts-with(@aria-label, "Track lanes")]`;
/** "true" or "false" as that button is pressed or not; `null`: there is none. */
export const lanesPressed = (page: Page) =>
  page.js<string | null>(`return document.querySelector('button[aria-label^="Track lanes"]')?.getAttribute("aria-pressed") ?? null`);

/** The area of the timeline's rows: its height, how much of them is out of sight below, and how high they are together, px. */
export const rowsRoom = (page: Page) =>
  page.js<{ height: number; scrolls: number; used: number }>(
    `const el = document.querySelector('[aria-label="Timeline"] .tracks-scroll');
     const used = [...el.querySelectorAll('.track')].reduce((sum, t) => sum + t.getBoundingClientRect().height, 0);
     return { height: el.clientHeight, scrolls: el.scrollHeight - el.clientHeight, used: Math.round(used) }`,
  );

/** How much of the timeline's toolbar is free, px. */
export const toolbarSpare = (page: Page) =>
  page.js<number>(`return Math.round(document.querySelector(".timeline-toolbar .spacer").getBoundingClientRect().width)`);

/** The point at `t` seconds on a track by its name, or on a strip ("Whole recording", "Whole clip"). For a track, all of the recording or clip, `shown` seconds long, must be in sight. */
export const trackPoint = (page: Page, name: string, t: number, shown = SHOWN_S) =>
  page.js<{ x: number; y: number }>(
    `const r = document.querySelector('[role="group"][aria-label="' + arguments[0] + '"] .track-lane').getBoundingClientRect();
     return { x: Math.round(r.left + r.width * arguments[1] / arguments[2]), y: Math.round(r.top + r.height / 2) }`,
    name,
    t,
    shown,
  );

/** What is written on a track of the timeline, such as why it could not be read, and its Retry. */
export const laneText = (page: Page, name: string) =>
  page.js<string>(`return document.querySelector('[aria-label="Timeline"] .track[aria-label="' + arguments[0] + '"] .track-lane').innerText`, name);
export const retryOnTrack = (name: string) => `//*[@aria-label="Timeline"]//*[@aria-label="${name}"]//button[normalize-space(.)="Retry"]`;

/** How high the waveform is drawn on a track of the timeline between two times, px: its highest column. As in `trackPoint`, `shown` seconds are in sight. */
export const waveHeight = (page: Page, name: string, from: number, to: number, shown = SHOWN_S) =>
  page.js<number>(
    `const canvas = document.querySelector('[aria-label="Timeline"] .track[aria-label="' + arguments[0] + '"] canvas');
     if (!canvas) return 0;
     const { width, height } = canvas;
     const [x0, x1] = [arguments[1], arguments[2]].map((t) => Math.round(width * t / arguments[3]));
     const { data } = canvas.getContext("2d").getImageData(x0, 0, x1 - x0, height);
     let highest = 0;
     for (let x = 0; x < x1 - x0; x++) {
       let drawn = 0;
       for (let y = 0; y < height; y++) if (data[(y * (x1 - x0) + x) * 4 + 3] > 0) drawn++;
       highest = Math.max(highest, drawn);
     }
     return highest * canvas.getBoundingClientRect().height / height`,
    name,
    from,
    to,
    shown,
  );

/** What the header of each track that has one says about how loud it is set, such as "50 %", or "", from top to bottom. */
export const lanePercentages = (page: Page) =>
  page.js<string[]>(`return [...document.querySelectorAll('[aria-label="Timeline"] .track')].filter((t) => ["Game", "Mic", "Voice", "Other"].includes(t.getAttribute("aria-label")))
    .map((t) => t.querySelector(".track-percent")?.textContent ?? "")`);

/** Whether every header of the timeline with a percentage holds all of it and of the name. */
export const headersFit = (page: Page) =>
  page.js<boolean>(`return [...document.querySelectorAll('[aria-label="Timeline"] .track-percent')].every((p) => {
    const head = p.closest(".track-head"), name = head.querySelector(".track-name");
    return p.getBoundingClientRect().right <= head.getBoundingClientRect().right - 4 && name.scrollWidth <= name.clientWidth;
  })`);

/** How opaque the waveform of a track of the timeline is drawn, 0 to 1. */
export const waveOpacity = (page: Page, name: string) =>
  page.js<number>(`return Number(getComputedStyle(document.querySelector('[aria-label="Timeline"] .track[aria-label="' + arguments[0] + '"] canvas')).opacity)`, name);

/** The pixel columns of a track's waveform that have pink in them: the colour of moments, at any strength. */
export const pinkColumns = (page: Page, name: string) =>
  page.js<number[]>(
    `const canvas = document.querySelector('[aria-label="Timeline"] .track[aria-label="' + arguments[0] + '"] canvas');
     if (!canvas) return [];
     const { width, height } = canvas;
     const { data } = canvas.getContext("2d").getImageData(0, 0, width, height);
     const pink = (i) => data[i + 3] > 0 && data[i] - data[i + 1] > 40;
     return [...Array(width).keys()].filter((x) => [...Array(height).keys()].some((y) => pink((y * width + x) * 4)));`,
    name,
  );

/** How many things lie on a track of the timeline beside its waveform, such as a number or something with a tooltip. */
export const onTrackBesideWave = (page: Page, name: string) =>
  page.js<number>(`return document.querySelectorAll('[aria-label="Timeline"] .track[aria-label="' + arguments[0] + '"] .track-lane *:not(canvas)').length`, name);

/** The width of the timeline's lanes, px. */
export const laneWidth = (page: Page) => page.js<number>(`return document.querySelector('[aria-label="Timeline"] .tracks-measure').getBoundingClientRect().width`);

export type TrackBlock = { label: string; title: string; selected: boolean; width: number };

/** The blocks in sight on the Highlights or Exports track. `label` says title, kind, status and times; `title` is what stands in or beside the block. */
export const trackBlocks = (page: Page, name: string) =>
  page.js<TrackBlock[]>(
    `return [...document.querySelectorAll('[aria-label="Timeline"] [aria-label="' + arguments[0] + '"] .block')].map((b) => ({
      label: b.getAttribute("aria-label"),
      title: b.querySelector(".block-title")?.textContent ?? "",
      selected: b.getAttribute("aria-current") === "true",
      width: b.getBoundingClientRect().width }))`,
    name,
  );

/** The markers in sight on the timeline: "First Win, 0:15". */
export const markerLabels = (page: Page) =>
  page.js<string[]>(`return [...document.querySelectorAll('[aria-label="Timeline"] [aria-label="Markers"] .marker-pin')].map((m) => m.getAttribute("aria-label"))`);

/** Puts the keyboard on the block of a track with this title. */
export const focusBlock = (page: Page, name: string, title: string) =>
  page.js(
    `[...document.querySelectorAll('[aria-label="Timeline"] [aria-label="' + arguments[0] + '"] .block')].find((b) => b.getAttribute("aria-label").includes(arguments[1])).focus()`,
    name,
    title,
  );

/** What the card at the pointer says over the timeline; null while there is none. */
export const hoverCardText = (page: Page) => page.js<string | null>(`return document.querySelector(".timeline-frame")?.innerText ?? null`);

/** The times on the ruler. */
export const rulerTimes = (page: Page) =>
  page.js<string[]>(`return [...document.querySelectorAll(".track-tick")].map((e) => e.textContent)`).then((times) => times.map(seconds));

/** A button in the popover of a clip on the Exports track. */
export const exportDetailsButton = (name: string) => `//*[contains(@class,"mark-details")]${button(name)}`;

/** The popover of a clip on the Exports track, while it is open. */
export const exportDetailsText = (page: Page) =>
  page.js<string | null>(`return document.querySelector(".mark-details")?.textContent ?? null`);

// --- Export ---

export const exportClipButton = `//button[contains(.,"Export clip")]`;
export const exportAndUploadButton = `//button[contains(.,"Export & upload")]`;

/** The main button in the title line of the folded panel. */
export const foldedExportButton = (name: string) => `//section[@aria-label="Export and Info"]/header//button[normalize-space(.)="${name}"]`;

/** All of the Export form's row for the selection. */
export const exportCardText = (page: Page) => page.js<string>(`return document.querySelector(".export-selection").textContent`);

/** The range in that row, "in → out". */
export const exportCardRange = (page: Page) => page.js<string>(`return document.querySelector(".export-range").textContent`);

/** The buttons of the Export form that are wholly in sight, the main one first, with their keys. */
export const exportButtonsInSight = (page: Page) =>
  page.js<string[]>(`const panel = document.querySelector('section[aria-label="Export and Info"]').getBoundingClientRect();
    return [...document.querySelectorAll(".export-actions button")].filter((b) => {
      const r = b.getBoundingClientRect();
      return r.height > 0 && r.top >= panel.top && r.bottom <= Math.min(panel.bottom, innerHeight) && b.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
    }).map((b) => b.textContent)`);

/** Chooses the preset `name` in the Export form as its menu does, which WebDriver can't press. */
export const choosePreset = (page: Page, name: string) =>
  page.js(
    `const s = [...document.querySelectorAll(".export-row")].find((r) => r.firstElementChild.textContent === "Preset").querySelector("select");
     s.value = [...s.options].find((o) => o.text === arguments[0]).value; s.dispatchEvent(new Event("change", { bubbles: true }))`,
    name,
  );

/** A notice of the Export form that says `saying`. */
export const exportNotice = (saying: string) => `//*[contains(@class,"export-notices")]//*[contains(@class,"callout")][contains(.,"${saying}")]`;

export const exportNameField = `//input[@aria-label="Clip name"]`;
export const exportFolderField = `//input[@aria-label="Export folder"]`;
export const exportFolder = (page: Page) => page.js<string>(`return document.querySelector('input[aria-label="Export folder"]').value`);

/** The Title field of the upload dialog. */
export const uploadTitleField = `//*[@role="dialog"]//label[contains(.,"Title")]//input`;

/** What the upload dialog says its keys do where the keyboard is. */
export const uploadHint = (page: Page) => page.js<string>(`return document.querySelector(".upload-hint").innerText.split("\\n").join(" · ")`);

/** What has the keyboard in the upload dialog, by its name or text; the people's chips with their number. */
export const uploadFocus = (page: Page) =>
  page.js<string | null>(
    `const a = document.activeElement;
     return a?.closest('[role="dialog"]') ? (a.getAttribute("aria-label") ?? (a.matches("input") ? "Title" : a.textContent)) : null`,
  );

/** What the upload dialog says it sends. */
export const uploadRangeText = (page: Page) =>
  page.js<string | null>(`return document.querySelector('[role="dialog"] .upload-range')?.textContent ?? null`);

// --- Jobs ---

/** A row of the Jobs panel by its title; with `saying`, only while it shows each of these texts. */
export const jobRow = (title: string, ...saying: string[]) =>
  `//section[@aria-label="Jobs"]//li[.//*[contains(@class,"job-title")][contains(.,"${title}")]]` + saying.map((text) => `[contains(.,"${text}")]`).join("");

/** A button in that row, by its name. */
export const jobButton = (title: string, name: string) => `${jobRow(title)}//button[@aria-label="${name}"]`;

/** A button of the Jobs panel by what it says, such as "Retry". */
export const jobsButton = (name: string) => `//section[@aria-label="Jobs"]//button[normalize-space(.)="${name}"]`;

/** All of the Jobs panel's open tab. */
export const jobsText = (page: Page) => page.js<string>(`return document.querySelector('section[aria-label="Jobs"] .jobs').innerText`);

/** The tabs of the Jobs panel with their counts, the active one in brackets: "Jobs 1", "[To review 2]". */
export const jobsTabs = (page: Page) =>
  page.js<string[]>(`return [...document.querySelectorAll('section[aria-label="Jobs"] [role="tab"]')].map((t) => {
    const text = [...t.childNodes].map((n) => n.textContent).join(" ");
    return t.getAttribute("aria-selected") === "true" ? "[" + text + "]" : text;
  })`);

/** The groups of To review from top to bottom, each clip as its row reads: "Clutch 0:32 tim · Portal edited Ana is reviewing". */
export const reviewGroups = (page: Page) =>
  page.js<[string, string[]][]>(`const text = (e) => e?.textContent.trim() ?? "";
    return [...document.querySelectorAll('section[aria-label="Jobs"] .jobs > section')].map((g) => [g.getAttribute("aria-label"),
      [...g.querySelectorAll("li")].map((li) => [".truncate", ".review-length", ".review-about > .truncate", ".review-about em", ".review-taken"].map((s) => text(li.querySelector(s))).filter(Boolean).join(" "))])`);

/**
 * A clip of To review, by its title, in the group "My clips", "From others" or "Transcription failed" (from a Fireshare
 * without the queue "Awaiting review" instead of the first two); a click opens it.
 */
export const reviewEntry = (title: string, group = "My clips") =>
  `//section[@aria-label="Jobs"]//section[@aria-label="${group}"]//li[contains(.,"${title}")]`;

/** That clip while it is marked as the open one. */
export const openReviewEntry = (title: string, group?: string) => `${reviewEntry(title, group)}[@aria-current="true"]`;

/** That clip while its row says `saying`. */
export const reviewEntryTitled = (title: string, saying: string, group?: string) => `${reviewEntry(title, group)}//button[contains(@title,"${saying}")]`;
export const reviewEntrySaying = (title: string, saying: string, group?: string) => `${reviewEntry(title, group)}[contains(.,"${saying}")]`;

/** What a clip whose transcription failed offers. */
export const reviewInFireshare = (title: string) => `${reviewEntry(title, "Transcription failed")}//button[@aria-label="Open in Fireshare"]`;

/** What the number on the Jobs icon counts, "1 failed" for example; `null` without one. */
export const jobsBadge = (page: Page) =>
  page.js<string | null>(`return document.querySelector('nav button[aria-label="Jobs"]').getAttribute("aria-description")`);

/** The rows of what was exported or uploaded, recent exports included. */
export const finishedJobTexts = (page: Page) =>
  page.js<string[]>(`return [...document.querySelectorAll(".job-done")].map((e) => e.textContent)`);

export type JobTitle = { title: string; tooltip: string; meta: string };

/** What the rows of Jobs call their clips, from top to bottom, with the title's tooltip and the second line. */
export const jobTitles = (page: Page) =>
  page.js<JobTitle[]>(`return [...document.querySelectorAll('section[aria-label="Jobs"] .job')].map((e) => ({
    title: e.querySelector(".job-title").textContent,
    tooltip: e.querySelector(".job-title").title,
    meta: e.querySelector(".job-meta").textContent }))`);

// --- Clip editor ---

/** The clip editor's transcript, once it shows `saying`. */
export const transcript = (saying: string) => `//*[@aria-label="Transcript"][contains(.,"${saying}")]`;

/** A notice above the transcript, about saving or the review, once it says `saying`. */
export const clipNotice = (saying: string) => `//*[contains(@class,"clip-notices")]//*[contains(@class,"callout")][contains(.,"${saying}")]`;

/** The button that takes such a notice away. */
export const dismissNotice = `//*[contains(@class,"clip-notices")]//button[normalize-space(.)="Dismiss"]`;

/** The bar over an open clip, once it shows `saying`. */
export const clipBar = (saying: string) => `//section[@aria-label="Clip"][contains(.,"${saying}")]`;

export const clipBarText = (page: Page) => page.js<string>(`return document.querySelector('section[aria-label="Clip"]').innerText.replace(/\\s+/g, " ")`);

/** Keeps hold of the clip's video element for `keptVideoIsEmptied`, once it has a picture. */
export const keepClipVideo = (page: Page) =>
  page.js<boolean>(`window.kept = document.querySelector("video"); return (window.kept?.readyState ?? 0) > 0`);

/** Whether that element is off the page and has let go of its file, and so of its decoder. */
export const keptVideoIsEmptied = (page: Page) =>
  page.js<boolean>(`return !window.kept.isConnected && !window.kept.hasAttribute("src") && window.kept.readyState === 0`);

/** A button of that bar, by its text or name. */
export const clipBarButton = (name: string) => `//section[@aria-label="Clip"]//button[@aria-label="${name}" or starts-with(normalize-space(.),"${name}")]`;

/** An entry of the open menu; with `enabled`, only while it can be picked or not. */
export const menuItem = (name: string, enabled?: boolean) =>
  `//*[@role="menuitem"][contains(normalize-space(.),"${name}")]${enabled === undefined ? "" : enabled ? "[not(@data-disabled)]" : "[@data-disabled]"}`;

/** What a key said it did, or why it did nothing. */
export const clipMessage = (saying: string) => `//section[@aria-label="Speaker tracks"]//*[contains(@class,"review-flash")][contains(.,"${saying}")]`;

/** The clip's player, once it shows `saying`. */
export const clipPlayer = (saying: string) => `//section[@aria-label="Player"][contains(.,"${saying}")]`;

/** What the player offers for a clip whose video isn't on this PC, with a Fireshare that can't send it. */
export const watchInFireshare = `${clipPlayer("isn't on this PC")}//button[normalize-space(.)="Open in Fireshare"]`;

/** What the player offers after a failed download. */
export const clipBarButtonDisabled = (name: string) => `${clipBarButton(name)}[@disabled]`;
/** Anything on the page that says `saying`. */
export const anywhere = (saying: string) => `//*[contains(.,"${saying}")]`;
/** The clip bar's button `name` while it waits for something: busy, with a spinner. */
export const clipBarButtonWaiting = (name: string) => `${clipBarButton(name)}[@aria-busy="true" and .//*[contains(@class,"spinner")]]`;
export const failedDownloadButton = (name: "Retry" | "Open in Fireshare") => `${clipPlayer("Could not download the video")}//button[normalize-space(.)="${name}"]`;

/** Whether the clip's video can be played: its picture is there. */
export const clipVideoShows = (page: Page) =>
  page.js<boolean>(`const v = document.querySelector('section[aria-label="Player"] video'); return v !== null && v.readyState > 1 && v.videoWidth > 0`);

/** The height of the picture the clip editor's player shows, in px; 0 while it shows none. */
export const clipVideoHeight = (page: Page) => page.js<number>(`return document.querySelector('section[aria-label="Player"] video')?.videoHeight ?? 0`);

/** Whether the Audio track of the clip editor shows a waveform. */
export const clipWaveformShows = (page: Page) =>
  page.js<boolean>(`const c = document.querySelector('section[aria-label="Speaker tracks"] .track[aria-label="Audio"] canvas');
    return !!c && c.width > 0 && c.getContext("2d").getImageData(0, 0, c.width, c.height).data.some((v) => v > 0)`);

/** A word of that transcript. */
export const transcriptWord = (text: string) => `//*[@aria-label="Transcript"]//*[contains(concat(" ",@class," ")," transcript-word ")][normalize-space(.)="${text}"]`;

/** The time at the start of a transcript line: selects the line and seeks to it. */
export const transcriptTime = (time: string) => `//*[@aria-label="Transcript"]//button[contains(@class,"transcript-turn-seek")][normalize-space(.)="${time}"]`;

/** The transcript's "+ line" before its `n`th line, counted from 1. */
export const addLineButton = (n: number) => `(//*[@aria-label="Transcript"]//button[@aria-label="Add a line here"])[${n}]`;

/** The clip editor's tracks from top to bottom, those of the Speakers by name. */
export const clipTracks = (page: Page) =>
  page.js<{ name: string; height: number }[]>(`return [...document.querySelectorAll('section[aria-label="Speaker tracks"] .track')].map((t) => ({
    name: t.getAttribute("aria-label"),
    height: Math.round(t.getBoundingClientRect().height) }))`);

/** The buttons that accept a suggestion, as they read: "Ben? 79%". */
export const speakerSuggestionTexts = (page: Page) => page.js<string[]>(`return [...document.querySelectorAll(".speaker-accept")].map((b) => b.innerText.replace(/\\s+/g, " ").trim())`);

/** True while some of those tracks are out of sight. */
export const clipTracksScroll = (page: Page) =>
  page.js<boolean>(`const s = document.querySelector('section[aria-label="Speaker tracks"] .tracks-scroll'); return s.scrollHeight > s.clientHeight`);

/** The text above or below a word's block that is too narrow for it: its middle, how far it starts from the block (`offset`), and how its background and line look. */
export type WordLabel = { text: string; above: boolean; x: number; y: number; left: number; right: number; offset: number; background: string; line: string };
export type ClipWord = { text: string; speaker: string; showsText: boolean; wordLabel: WordLabel | null; selected: boolean; x: number; y: number; width: number };

/** The words on the Speakers' tracks in time order, with the point near the lower edge of each. */
export const clipWords = (page: Page) =>
  page.js<ClipWord[]>(`const tracks = [...document.querySelectorAll('section[aria-label="Speaker tracks"] .track')];
    const wordLabelOf = (label, block) => {
      if (!label) return null;
      const [b, css] = [label.getBoundingClientRect(), getComputedStyle(label)];
      return { text: label.innerText.trim(), above: b.bottom <= block.top, x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2),
        left: b.left, right: b.right, offset: b.left - block.left, background: css.backgroundColor, line: css.boxShadow };
    };
    return [...document.querySelectorAll(".sl-block")].map((w) => {
      const wordLabel = document.querySelector('.sl-word-label[data-word="' + w.dataset.word + '"]');
      const r = w.getBoundingClientRect();
      const y = Math.round(r.bottom - 3);
      return { text: w.innerText.trim() || w.title.replace(/ \\(.*$/, ""), showsText: w.innerText.trim() !== "", wordLabel: wordLabelOf(wordLabel, r), selected: w.classList.contains("selected"),
        speaker: tracks.find((t) => { const b = t.getBoundingClientRect(); return y >= b.top && y < b.bottom; })?.getAttribute("aria-label") ?? "",
        x: Math.round(r.left + r.width / 2), y, width: r.width };
    })`);

/** The word `text` on the clip editor's tracks. */
export const wordFinder = (page: Page) => async (text: string) => {
  const found = (await clipWords(page)).find((w) => w.text === text);
  if (!found) throw new Error(`no word "${text}"`);
  return found;
};

/** The texts in word blocks that are cut off with "…". */
export const cutBlockTexts = (page: Page) =>
  page.js<string[]>(`return [...document.querySelectorAll(".sl-block-text")].filter((t) => t.scrollWidth > t.clientWidth).map((t) => t.textContent)`);

/** The word labels that reach past the clip's end. */
export const wordLabelsPastTheEnd = (page: Page) =>
  page.js<string[]>(`const sheet = document.querySelector(".sl-sheet").getBoundingClientRect();
    return [...document.querySelectorAll(".sl-word-label")].filter((l) => l.getBoundingClientRect().right > sheet.right + 0.5).map((l) => l.textContent)`);

/** What covers what on the Speakers' rows while words are dragged: each dragged word label, against every other label and block, and Add Speaker's edges. */
export const draggedWordLabels = (page: Page) =>
  page.js<{ count: number; covering: string[] }>(`const box = (e) => e.getBoundingClientRect();
    const all = [...document.querySelectorAll(".sl-word-label, .sl-block")];
    const dragged = all.filter((e) => e.classList.contains("sl-word-label") && e.classList.contains("moving"));
    const add = box(document.querySelector('section[aria-label="Speaker tracks"] [aria-label="Add Speaker"]'));
    const covering = dragged.flatMap((l) => {
      const a = box(l);
      const outside = a.top < add.top - 0.5 || a.bottom > add.bottom + 0.5 ? [l.textContent + " leaves Add Speaker"] : [];
      return outside.concat(all.filter((e) => e !== l && e.dataset.word !== l.dataset.word).filter((e) => {
        const b = box(e);
        return a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
      }).map((e) => l.textContent + " covers " + e.textContent));
    });
    return { count: dragged.length, covering }`);

/** Whether the one selected word's block is wholly on the lane, seen sideways. */
export const selectedWordAcross = (page: Page) =>
  page.js<boolean>(`const lane = document.querySelector(".sl-layer").getBoundingClientRect();
    const word = document.querySelector(".sl-block.selected")?.getBoundingClientRect();
    return !!word && word.left >= lane.left - 0.5 && word.right <= lane.right + 0.5`);

/** A word block that the lane's left or right edge cuts, with a point on the part that shows; `null` without one. */
export const cutWord = (page: Page) =>
  page.js<{ text: string; x: number; y: number } | null>(`const lane = document.querySelector(".sl-layer").getBoundingClientRect();
    for (const w of document.querySelectorAll(".sl-block:not(.selected)")) {
      const r = w.getBoundingClientRect();
      const [left, right] = [Math.max(r.left, lane.left), Math.min(r.right, lane.right)];
      // Wide enough to click between the edge handles.
      if (right - left >= 30 && right - left < r.width - 1) return { text: w.innerText.trim(), x: Math.round((left + right) / 2), y: Math.round(r.top + r.height / 2) };
    }
    return null`);

/** Whether the selected word, and the field on the tracks if it is open, are wholly in sight and not scrolled away. */
export const selectedWordInSight = (page: Page) =>
  page.js<boolean>(`const seen = document.querySelector('section[aria-label="Speaker tracks"] .tracks-scroll').getBoundingClientRect();
    const shown = [...document.querySelectorAll(".sl-block.selected, .sl-field-input")].map((e) => e.getBoundingClientRect());
    return shown.length > 0 && shown.every((r) => r.top >= seen.top && r.bottom <= seen.bottom)`);

/** Whether the field that corrects a word on its track is open and has the keyboard. */
export const wordField = (page: Page) => page.js<boolean>(`return document.activeElement?.getAttribute("aria-label") === "Edit word on its track"`);

/** What stands in that field while it has the keyboard, else `null`. */
export const wordFieldText = async (page: Page) => ((await wordField(page)) ? page.js<string>(`return document.activeElement.value`) : null);

/** The key that Mark reviewed shows; empty while the button isn't there. */
export const markReviewedKey = (page: Page) =>
  page.js<string>(`const b = [...document.querySelectorAll('section[aria-label="Clip"] button')].find((b) => b.textContent.startsWith("Mark reviewed")); return b?.querySelector(".kbd").textContent ?? ""`);

/** What stands in the transcript's field for a word while it has the keyboard, else `null`. */
export const transcriptFieldText = (page: Page) =>
  page.js<string | null>(`const f = document.activeElement; return f?.getAttribute("aria-label") === "Edit word" && f.closest('[aria-label="Transcript"]') ? f.value : null`);

/** The words of the transcript, in its order; the one whose field is open is missing. */
export const transcriptWords = (page: Page) =>
  page.js<string[]>(`return [...document.querySelectorAll('[aria-label="Transcript"] .transcript-word')].map((w) => w.textContent.trim())`);

/** The texts of whole turns, which show while the words have no room for theirs. */
export const clipTurnTexts = (page: Page) => page.js<string[]>(`return [...document.querySelectorAll(".sl-turn-text")].map((t) => t.textContent)`);

const speakerTrack = (name: string) => `//section[@aria-label="Speaker tracks"]//*[@role="group"][@aria-label="${name}"]`;

/** Fireshare's suggestion in a Speaker's header; a click accepts it. */
export const speakerSuggestion = (name: string, saying: string) => `${speakerTrack(name)}//button[contains(normalize-space(.),"${saying}")]`;

/** Opens the menu that merges a Speaker into another. */
export const mergeSpeakerButton = (name: string) => `${speakerTrack(name)}//button[@aria-label="Merge ${name}"]`;

/** The open menu, once it says `saying`. */
export const openMenu = (saying: string) => `//*[@role="menu"][contains(.,"${saying}")]`;

/** The Person `name` in the merge menu's question who stays. */
export const stayingPerson = (name: string) => `${openMenu("Which Person stays?")}//*[@role="menuitem"][normalize-space(.)="${name}"]`;

export const addSpeakerButton = `${speakerTrack("Add Speaker")}//button`;
export const acceptAllButton = `//section[@aria-label="Speaker tracks"]//button[normalize-space(.)="Accept all"]`;

/** What the Add Speaker row says beside its button. */
export const addSpeakerHint = (page: Page) =>
  page.js<string>(`return document.querySelector('section[aria-label="Speaker tracks"] [aria-label="Add Speaker"] .track-lane').innerText.trim()`);

/** The playhead's time over the clip's tracks; `null` while the clip's length isn't known. */
export const clipPlayhead = (page: Page) =>
  page.js<string | null>(`return document.querySelector('section[aria-label="Speaker tracks"] .timeline-clock')?.textContent ?? null`).then((t) => (t === null ? null : seconds(t)));

/** What the clip's player shows for `ms` milliseconds: the playhead's time in seconds and whether it plays, frame by frame. */
export const watchClipPlayhead = (page: Page, ms: number) =>
  page
    .js<{ at: string; playing: boolean }[]>(
      `const player = document.querySelector('section[aria-label="Player"]'), seen = [], end = performance.now() + ${ms};
      return new Promise((done) => {
        const look = () => {
          seen.push({ at: player.querySelector(".timecode").firstChild.textContent, playing: !!player.querySelector('button[aria-label="Pause"]') });
          if (performance.now() < end) requestAnimationFrame(look);
          else done(seen);
        };
        look();
      })`,
    )
    .then((seen) => seen.map((s) => ({ t: seconds(s.at), playing: s.playing })));

/** The clip editor's button that loops the selected words, and whether it is pressed. */
export const loopButton = button("Loop the selected words");
export const loopIsOn = (page: Page) => page.js<boolean>(`return document.querySelector('button[aria-label="Loop the selected words"]')?.getAttribute("aria-pressed") === "true"`);

/** The Speakers' headers from top to bottom: the number key with its colour, and what the Person picker shows. */
export const speakerHeaders = (page: Page) =>
  page.js<{ name: string; key: string; color: string; shown: string; choices: string[] }[]>(`return [...document.querySelectorAll('section[aria-label="Speaker tracks"] .speaker-track')].map((t) => {
    const key = t.querySelector(".speaker-key"), picker = t.querySelector("select");
    return { name: t.getAttribute("aria-label"), key: key.textContent.trim(), color: getComputedStyle(key).backgroundColor,
      shown: picker.selectedOptions[0].textContent, choices: [...picker.options].map((o) => o.textContent) };
  })`);

/** What the transcript offers to move its `n`th turn (from 1) to. */
export const turnSpeakerChoices = (page: Page, n: number) =>
  page.js<string[]>(`const s = document.querySelectorAll('[aria-label="Transcript"] select.turn-speaker')[arguments[0]]; return s ? [...s.options].map((o) => o.textContent) : []`, n - 1);

/** The entries of the open menu, as they read. */
export const menuEntryTexts = (page: Page) => page.js<string[]>(`return [...document.querySelectorAll('[role="menu"] [role="menuitem"]')].map((e) => e.textContent.trim())`);

/** The buttons of the new line's "Speaker:" row. */
export const newLineSpeakers = (page: Page) => page.js<string[]>(`return [...document.querySelectorAll('[aria-label="Speaker of the new line"] button')].map((b) => b.textContent.trim())`);

/** Which of the video's audio streams play, in the file's order. */
export const clipAudioTracks = (page: Page) =>
  page.js<boolean[] | null>(`const a = document.querySelector('section[aria-label="Clip editor"] video, video')?.audioTracks; return a ? [...a].map((t) => t.enabled) : null`);

/**
 * Has the video's audio stream `n` play alone, as a player that picks another than the first would, and then loads
 * the video's details once more, as far as the app can tell.
 */
export const pickClipAudioTrack = (page: Page, n: number) =>
  page.js(`const video = document.querySelector('section[aria-label="Clip editor"] video, video');
    [...video.audioTracks].forEach((t, i) => (t.enabled = i === ${n}));
    video.dispatchEvent(new Event("loadedmetadata")); return null`);

/**
 * The loudest frequency in Hz of what the clip's video sounds while it plays. It is measured on the way to a gain of
 * nothing, so nothing is heard. The element's sound stays on that way until it is gone, so ask once per video.
 */
export const clipSoundHz = (page: Page) =>
  page.js<number>(`const video = document.querySelector("video");
    return (async () => {
      const context = new AudioContext(), analyser = context.createAnalyser(), silent = context.createGain();
      analyser.fftSize = 16384;
      silent.gain.value = 0;
      context.createMediaElementSource(video).connect(analyser).connect(silent).connect(context.destination);
      await context.resume();
      await video.play();
      await new Promise((done) => setTimeout(done, 1500));
      const levels = new Float32Array(analyser.frequencyBinCount);
      analyser.getFloatFrequencyData(levels);
      video.pause();
      video.currentTime = 0;
      const loudest = levels.indexOf(levels.reduce((a, b) => Math.max(a, b)));
      context.close();
      return Math.round(loudest * context.sampleRate / analyser.fftSize);
    })()`);

/** Picks the Person in the header of the Speaker called `name`, as choosing it in the list does. */
export const pickSpeakerPerson = (page: Page, name: string, personId: number | null) =>
  page.js(`const s = document.querySelector('section[aria-label="Speaker tracks"] select[aria-label="Person of ' + arguments[0] + '"]');
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(s, arguments[1]);
    s.dispatchEvent(new Event("change", { bubbles: true }))`, name, String(personId ?? ""));
