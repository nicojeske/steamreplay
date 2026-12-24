import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppErrorKind } from "../bindings";
import { IpcError } from "./ipc";
import { createNameSaver } from "./speakerNames";

type Call = { label: string; personId: number | null; resolve: () => void; reject: (e: unknown) => void };

const fakeServer = () => {
  const calls: Call[] = [];
  const send = vi.fn((label: string, personId: number | null) => new Promise<void>((resolve, reject) => calls.push({ label, personId, resolve, reject })));
  /** What was sent so far, as `label=person`. */
  const sent = () => calls.map((c) => `${c.label}=${c.personId}`);
  return { send, calls, sent };
};

const down = (kind: AppErrorKind = "unreachable") => new IpcError({ kind, message: "Cannot reach the server." });
const refused = () => new IpcError({ kind: "fireshare", message: "Person not found." });
const tick = () => vi.advanceTimersByTimeAsync(0);
const minute = 60_000;

describe("createNameSaver", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("sends one name per Speaker at once, one after the other", async () => {
    const { send, calls, sent } = fakeServer();
    const saver = createNameSaver({ send });
    saver.edit({ a: 1, b: null });
    await tick();
    expect(sent()).toEqual(["a=1"]);
    calls[0].resolve();
    await tick();
    expect(sent()).toEqual(["a=1", "b=null"]);
    calls[1].resolve();
    await tick();
    expect(saver.state()).toEqual({ status: "saved", error: null });
  });

  it.each(["unreachable", "serverError"] as const)("keeps a name that failed as %s and sends it again by itself, but not the ones stored already", async (kind) => {
    const { send, calls, sent } = fakeServer();
    const saver = createNameSaver({ send });
    saver.edit({ a: 1, b: 2 });
    await tick();
    calls[0].resolve();
    await tick();
    calls[1].reject(down(kind));
    await tick();
    expect(saver.state()).toEqual({ status: "error", error: "Cannot reach the server." });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(sent()).toEqual(["a=1", "b=2", "b=2"]);
    calls[2].resolve();
    await vi.advanceTimersByTimeAsync(10 * minute);
    expect(calls).toHaveLength(3);
    expect(saver.dirty()).toBe(false);
  });

  it("sends the newest name of each Speaker", async () => {
    const { send, calls, sent } = fakeServer();
    const saver = createNameSaver({ send });
    saver.edit({ a: 1 });
    await tick();
    calls[0].reject(down());
    await tick();
    saver.edit({ b: 5 });
    saver.edit({ a: 2 });
    await tick();
    calls[1].resolve();
    await tick();
    calls[2].resolve();
    await vi.advanceTimersByTimeAsync(10 * minute);
    expect(sent()).toEqual(["a=1", "a=2", "b=5"]);
  });

  it("does not repeat a refused name by itself, but flush sends it", async () => {
    const { send, calls, sent } = fakeServer();
    const saver = createNameSaver({ send });
    saver.edit({ a: 1 });
    await tick();
    calls[0].reject(refused());
    await vi.advanceTimersByTimeAsync(10 * minute);
    expect(calls).toHaveLength(1);
    expect(saver.state()).toEqual({ status: "error", error: "Person not found." });
    saver.flush();
    await tick();
    expect(sent()).toEqual(["a=1", "a=1"]);
  });

  it("stores the other Speakers' names when one is refused, and still says so", async () => {
    const { send, calls, sent } = fakeServer();
    const saver = createNameSaver({ send });
    saver.edit({ a: 1, b: 2 });
    await tick();
    calls[0].reject(refused());
    await tick();
    calls[1].resolve();
    await vi.advanceTimersByTimeAsync(10 * minute);
    expect(sent()).toEqual(["a=1", "b=2"]);
    expect(saver.state()).toEqual({ status: "error", error: "Person not found." });
    expect(saver.dirty()).toBe(true);
  });

  it("forgets the names a Correction save stores, also one in flight that fails", async () => {
    const { send, calls } = fakeServer();
    const saver = createNameSaver({ send });
    saver.edit({ a: 1 });
    await tick();
    saver.drop();
    calls[0].reject(down());
    await vi.advanceTimersByTimeAsync(10 * minute);
    expect(calls).toHaveLength(1);
    expect(saver.state().error).toBeNull();
    expect(saver.dirty()).toBe(false);
  });
});
