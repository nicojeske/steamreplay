import { beforeEach, expect, test, vi } from "vitest";

/** The system's colour scheme, as the webview reports it. */
let system: { matches: boolean; change: (light: boolean) => void };
const root = { dataset: {} as Record<string, string> };

beforeEach(() => {
  vi.resetModules();
  root.dataset = {};
  const listeners = new Set<() => void>();
  system = {
    matches: false,
    change: (light) => {
      system.matches = light;
      listeners.forEach((l) => l());
    },
  };
  vi.stubGlobal("document", { documentElement: root });
  vi.stubGlobal("window", {
    matchMedia: (query: string) => {
      expect(query).toBe("(prefers-color-scheme: light)");
      return {
        get matches() {
          return system.matches;
        },
        addEventListener: (_: "change", l: () => void) => listeners.add(l),
      };
    },
  });
});

const load = () => import("./ui");

test("the system's theme shows until another is chosen, also when the system changes it", async () => {
  const { followTheme, useUi } = await load();
  followTheme();
  expect(root.dataset.theme).toBe("dark");
  system.change(true);
  expect(root.dataset.theme).toBe("light");

  useUi.getState().set({ theme: "dark" });
  expect(root.dataset.theme).toBe("dark");
  useUi.getState().set({ theme: "system" });
  expect(root.dataset.theme).toBe("light");
});

test("a canvas redraws once per change, when the new theme is on the page already", async () => {
  const { followTheme, onThemeChange, useUi } = await load();
  followTheme();
  const drawn: string[] = [];
  const stop = onThemeChange(() => drawn.push(root.dataset.theme));
  system.change(true);
  useUi.getState().set({ theme: "dark" });
  expect(drawn).toEqual(["light", "dark"]);

  // The chosen theme is what counts, and other settings aren't a change of theme.
  system.change(false);
  useUi.getState().set({ volume: 0.5 });
  expect(drawn).toEqual(["light", "dark"]);

  stop();
  useUi.getState().set({ theme: "light" });
  expect(drawn).toEqual(["light", "dark"]);
});
