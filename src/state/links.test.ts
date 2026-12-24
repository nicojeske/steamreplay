import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ openUrl: vi.fn(), writeText: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ Channel: class {} }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: mocks.openUrl }));
vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({ writeText: mocks.writeText }));

import { copyError, copyLink, openLink } from "./links";
import { useToasts } from "./toasts";

beforeEach(() => useToasts.setState({ toasts: [] }));

describe("a link that can't be opened or copied", () => {
  it("says so in one sentence, with the system's own text only in Copy", async () => {
    // The plugins reject with plain text.
    mocks.openUrl.mockRejectedValue("Launcher \"xdg-open\" failed with ExitStatus(3)");
    mocks.writeText.mockRejectedValue("The native clipboard is not accessible");
    await openLink("https://fireshare/w/1");
    await copyLink("https://fireshare/w/1");
    expect(useToasts.getState().toasts).toMatchObject([
      { kind: "error", text: "Could not open the link in the browser.", details: "Launcher \"xdg-open\" failed with ExitStatus(3)" },
      { kind: "error", text: "Could not copy the link.", details: "The native clipboard is not accessible" },
    ]);
  });
});

describe("copying an error", () => {
  it("copies the sentence with its details and says so", async () => {
    mocks.writeText.mockResolvedValue(undefined);
    await copyError("It failed.", "HTTP 500: boom");
    expect(mocks.writeText).toHaveBeenCalledWith("It failed.\n\nHTTP 500: boom");
    expect(useToasts.getState().toasts).toMatchObject([{ kind: "info", text: "Error copied" }]);
  });

  it("says in one sentence that it could not", async () => {
    mocks.writeText.mockRejectedValue("The native clipboard is not accessible");
    await copyError("It failed.", undefined);
    expect(useToasts.getState().toasts).toMatchObject([
      { kind: "error", text: "Could not copy the error.", details: "The native clipboard is not accessible" },
    ]);
  });
});
