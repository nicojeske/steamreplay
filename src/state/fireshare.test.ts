import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AppError } from "../bindings";
import type { JobEnd } from "../lib/jobs";

const mocks = vi.hoisted(() => ({
  getFireshareConfig: vi.fn(),
  fireshareOptions: vi.fn(),
  fireshareCheck: vi.fn(),
  fireshareConnectStart: vi.fn(),
}));
vi.mock("../bindings", () => ({ commands: mocks }));

import { checkFireshare, fireshareCall, fireshareJob, fireshareStatus, startConnect, useFireshare } from "./fireshare";

const SERVER = "https://clips.example.com";
const connected = { url: SERVER, hasToken: true };
const ok = <T>(data: T) => Promise.resolve({ status: "ok" as const, data });
const fails = (kind: AppError["kind"]) => Promise.resolve({ status: "error" as const, error: { kind, message: kind } });
const status = () => fireshareStatus(useFireshare.getState());
/** A call the app makes, with this answer. */
const call = (answer: Parameters<typeof fireshareCall>[0]) => fireshareCall(answer).catch(() => {});
const uploadFailed = (kind: AppError["kind"]): JobEnd => ({ kind: "failed", phase: "upload", error: { kind, message: kind }, path: null });
const uploaded: JobEnd = { kind: "done", export: null, record: null, upload: { videoId: "aa", url: `${SERVER}/w/aa`, duplicate: false } };

beforeEach(() => {
  for (const m of Object.values(mocks)) m.mockReset();
  useFireshare.getState().setConfig(connected);
});

describe("how Fireshare is doing", () => {
  it("is not connected without a server or a token", () => {
    useFireshare.getState().setConfig({ url: null, hasToken: false });
    expect(status()).toBe("notConnected");
    useFireshare.getState().setConfig({ url: SERVER, hasToken: false });
    expect(status()).toBe("notConnected");
  });

  it("is connected with both, until a call says otherwise", () => {
    expect(status()).toBe("connected");
  });

  it("follows the last call: not reachable, token rejected, connected again", async () => {
    await call(fails("unavailable"));
    expect(status()).toBe("unreachable");
    await call(fails("tokenRejected"));
    expect(status()).toBe("rejected");
    await call(ok(null));
    expect(status()).toBe("connected");
  });

  it("is connected when Fireshare answered with a refusal", async () => {
    await call(fails("unavailable"));
    await call(fails("fireshare"));
    expect(status()).toBe("connected");
  });

  it("doesn't change with a failure that says nothing about Fireshare", async () => {
    await call(fails("unavailable"));
    await call(fails("cancelled"));
    await call(fails("io"));
    expect(status()).toBe("unreachable");
  });

  it("hands on the answer and the error of a call", async () => {
    await expect(fireshareCall(ok(7))).resolves.toBe(7);
    await expect(fireshareCall(fails("unavailable"))).rejects.toMatchObject({ kind: "unavailable" });
  });

  it("follows the upload of a job, not its export", async () => {
    await fireshareJob(Promise.resolve(uploadFailed("unavailable")));
    expect(status()).toBe("unreachable");
    await fireshareJob(Promise.resolve({ ...uploaded, upload: null }));
    await fireshareJob(Promise.resolve({ kind: "failed", phase: "export", error: { kind: "ffmpeg", message: "" }, path: null }));
    await fireshareJob(Promise.resolve({ kind: "cancelled" }));
    expect(status()).toBe("unreachable");
    expect(await fireshareJob(Promise.resolve(uploaded))).toBe(uploaded);
    expect(status()).toBe("connected");
  });

  it("follows the games and tags an upload asks for, and the test in the settings", async () => {
    mocks.fireshareOptions.mockReturnValue(fails("unavailable"));
    await useFireshare.getState().loadOptions().catch(() => {});
    expect(status()).toBe("unreachable");
    mocks.fireshareCheck.mockReturnValue(ok({ kind: "rejected", message: "no" }));
    expect(await checkFireshare()).toEqual({ kind: "rejected", message: "no" });
    expect(status()).toBe("rejected");
    mocks.fireshareCheck.mockReturnValue(ok({ kind: "connected", user: "nico" }));
    await checkFireshare();
    expect(status()).toBe("connected");
  });

  it("starts over with a new token, and ignores a call made with the old one", async () => {
    await call(fails("tokenRejected"));
    let answer: (v: Awaited<ReturnType<typeof fails>>) => void = () => {};
    const old = call(new Promise((r) => (answer = r)));
    useFireshare.getState().setConfig(connected);
    expect(status()).toBe("connected");
    answer(await fails("tokenRejected"));
    await old;
    expect(status()).toBe("connected");
  });

  it("stays when the settings read the same connection again, and starts over with another server", async () => {
    await call(fails("tokenRejected"));
    mocks.getFireshareConfig.mockReturnValue(ok({ ...connected }));
    await useFireshare.getState().loadConfig();
    expect(status()).toBe("rejected");
    mocks.getFireshareConfig.mockReturnValue(ok({ url: "https://other.example", hasToken: true }));
    await useFireshare.getState().loadConfig();
    expect(status()).toBe("connected");
  });

  it("is not reachable after connecting to a server that doesn't answer", async () => {
    mocks.fireshareConnectStart.mockReturnValue(fails("unavailable"));
    mocks.getFireshareConfig.mockReturnValue(ok({ url: "https://other.example", hasToken: true }));
    await expect(startConnect("other.example")).rejects.toMatchObject({ kind: "unavailable" });
    expect(status()).toBe("unreachable");
  });
});
