import { describe, expect, it } from "vitest";
import { errorMessage, IpcError } from "./ipc";

describe("errorMessage", () => {
  it("reads a command error as its message, without the kind", () => {
    const e = new IpcError({ kind: "io", message: "Could not write the file." });
    expect(errorMessage(e)).toBe("Could not write the file.");
    expect(e.kind).toBe("io");
  });
});
