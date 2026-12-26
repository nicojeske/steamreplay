import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AppError } from "../bindings";
import type { JobEnd } from "../lib/jobs";

const mocks = vi.hoisted(() => ({
  getFireshareConfig: vi.fn(),
  fireshareOptions: vi.fn(),
  fireshareCheck: vi.fn(),
  fireshareConnectStart: vi.fn(),
  fireshareConnectWait: vi.fn(),
  cancelJob: vi.fn(),
}));
const openUrl = vi.hoisted(() => vi.fn());
vi.mock("../bindings", () => ({ commands: mocks }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl }));

import { askingItsServer, checkFireshare, fireshareCall, fireshareJob, fireshareStatus, startConnect, useFireshare } from "./fireshare";
import { useSettingsDialog } from "./settingsDialog";
import { useToasts } from "./toasts";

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
    await call(fails("unreachable"));
    expect(status()).toBe("unreachable");
    await call(fails("tokenRejected"));
    expect(status()).toBe("rejected");
    await call(ok(null));
    expect(status()).toBe("connected");
  });

  it("tells a server that failed itself from one that doesn't answer", async () => {
    await call(fails("serverError"));
    expect(status()).toBe("serverError");
    await call(fails("unreachable"));
    expect(status()).toBe("unreachable");
    await fireshareJob(Promise.resolve(uploadFailed("serverError")));
    expect(status()).toBe("serverError");
  });

  it("is connected when Fireshare answered with a refusal", async () => {
    await call(fails("unreachable"));
    await call(fails("fireshare"));
    expect(status()).toBe("connected");
  });

  it("doesn't change with a failure that says nothing about Fireshare", async () => {
    await call(fails("unreachable"));
    await call(fails("cancelled"));
    await call(fails("io"));
    expect(status()).toBe("unreachable");
  });

  it("hands on the answer and the error of a call", async () => {
    await expect(fireshareCall(ok(7))).resolves.toBe(7);
    await expect(fireshareCall(fails("unreachable"))).rejects.toMatchObject({ kind: "unreachable" });
  });

  it("follows the upload of a job, not its export", async () => {
    await fireshareJob(Promise.resolve(uploadFailed("unreachable")));
    expect(status()).toBe("unreachable");
    await fireshareJob(Promise.resolve({ ...uploaded, upload: null }));
    await fireshareJob(Promise.resolve({ kind: "failed", phase: "export", error: { kind: "ffmpeg", message: "" }, path: null }));
    await fireshareJob(Promise.resolve({ kind: "cancelled" }));
    expect(status()).toBe("unreachable");
    expect(await fireshareJob(Promise.resolve(uploaded))).toBe(uploaded);
    expect(status()).toBe("connected");
  });

  it("follows the games and tags an upload asks for, and the test in the settings", async () => {
    mocks.fireshareOptions.mockReturnValue(fails("unreachable"));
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

  it("is not reachable after connecting again to a server that doesn't answer, but is still connected when another one doesn't", async () => {
    mocks.fireshareConnectStart.mockReturnValue(fails("unreachable"));
    mocks.getFireshareConfig.mockReturnValue(ok({ ...connected }));
    await expect(startConnect("https://other.example")).rejects.toMatchObject({ kind: "unreachable" });
    expect(status()).toBe("connected");
    await expect(startConnect(SERVER)).rejects.toMatchObject({ kind: "unreachable" });
    expect(status()).toBe("unreachable");
  });
});

describe("connecting", () => {
  type Wait = { status: "ok"; data: string } | { status: "error"; error: AppError };
  const EXPIRED = "The code expired before it was approved. Click Connect again.";
  const info = { userCode: "BCDF-GH23", verificationUrl: `${SERVER}/connect?code=BCDF-GH23` };
  /** Ends the waits, the first one first. */
  let waits: ((end: Wait) => void)[];

  const store = () => useFireshare.getState();
  const settings = (open: boolean) => useSettingsDialog.getState().set(open);
  const toasts = () => useToasts.getState().toasts.map((t) => ({ kind: t.kind, text: t.text }));
  const approved = async (user = "nico") => {
    mocks.getFireshareConfig.mockReturnValue(ok(connected));
    return await ok(user);
  };
  const expired = { status: "error" as const, error: { kind: "fireshare" as const, message: EXPIRED } };
  /** Presses Connect; `ended` is done once the app knows how the wait ended. */
  const connect = async (url = SERVER) => {
    const before = waits.length;
    const ended = store().connect(url);
    await vi.waitFor(() => expect(waits.length).toBe(before + 1));
    return { ended };
  };

  beforeEach(() => {
    waits = [];
    openUrl.mockReset().mockResolvedValue(undefined);
    useToasts.setState({ toasts: [] });
    store().setConfig({ url: SERVER, hasToken: false });
    mocks.getFireshareConfig.mockReturnValue(ok({ url: SERVER, hasToken: false }));
    mocks.fireshareConnectStart.mockReturnValue(ok(info));
    mocks.fireshareConnectWait.mockImplementation(() => new Promise((end) => waits.push(end)));
    mocks.cancelJob.mockImplementation(async () => {
      waits[waits.length - 1]?.(await fails("cancelled"));
      return await ok(null);
    });
    settings(true);
  });

  it("goes on when the settings are closed, and a toast says that it worked", async () => {
    const { ended } = await connect();
    settings(false);
    expect(mocks.cancelJob).not.toHaveBeenCalled();
    expect(store().connecting).toEqual(info);
    waits[0](await approved());
    await ended;
    expect(status()).toBe("connected");
    expect(store().connecting).toBeNull();
    expect(toasts()).toEqual([{ kind: "success", text: "Connected to Fireshare as nico" }]);
  });

  it("stays with the server before until another one is approved", async () => {
    const other = "https://other.example";
    store().setConfig(connected);
    mocks.getFireshareConfig.mockReturnValue(ok({ ...connected }));
    const { ended } = await connect(other);
    expect(status()).toBe("connected");
    expect(await askingItsServer(`${SERVER}/w/aa`, async () => "answer")).toBe("answer");
    mocks.getFireshareConfig.mockReturnValue(ok({ url: other, hasToken: true }));
    waits[0](await ok("nico"));
    await ended;
    expect(store().config?.url).toBe(other);
    await expect(askingItsServer(`${SERVER}/w/aa`, async () => "answer")).rejects.toThrow("another server");
  });

  it("doesn't offer to connect again to the server before when another one fails", async () => {
    store().setConfig(connected);
    mocks.getFireshareConfig.mockReturnValue(ok({ ...connected }));
    const { ended } = await connect("https://other.example");
    waits[0](expired);
    await ended;
    expect(store().check).toMatchObject({ ok: false, message: EXPIRED, reconnect: false });
  });

  it("ends in a toast with the sentence when it fails while the settings are closed", async () => {
    const { ended } = await connect();
    settings(false);
    waits[0](expired);
    await ended;
    expect(toasts()).toEqual([{ kind: "error", text: EXPIRED }]);
    settings(true);
    expect(store().check).toBeNull();
  });

  it("keeps the technical details for Copy, in the toast and in the settings", async () => {
    const down = { status: "error", error: { kind: "serverError", message: "Fireshare had an error (502)", details: "HTTP 502: bad gateway" } } as const;
    const told = { message: "Fireshare had an error (502).", details: "HTTP 502: bad gateway" };
    const first = await connect();
    waits[0](down);
    await first.ended;
    expect(store().check).toMatchObject({ ok: false, ...told });
    const second = await connect();
    settings(false);
    waits[1](down);
    await second.ended;
    expect(useToasts.getState().toasts).toMatchObject([{ kind: "error", text: told.message, details: told.details }]);
  });

  it("ends in the settings, without a toast, while they are open", async () => {
    const first = await connect();
    waits[0](expired);
    await first.ended;
    expect(store().check).toMatchObject({ ok: false, message: EXPIRED });
    const second = await connect();
    expect(store().check).toBeNull();
    settings(false);
    settings(true);
    waits[1](await approved());
    await second.ended;
    expect(store().check).toEqual({ ok: true, user: "nico" });
    expect(toasts()).toEqual([]);
  });

  it("ends without a word on Cancel, also in settings opened again", async () => {
    const { ended } = await connect();
    settings(false);
    settings(true);
    store().cancelConnect();
    await ended;
    expect(store()).toMatchObject({ connecting: null, check: null });
    expect(toasts()).toEqual([]);
    expect(status()).toBe("notConnected");
  });

  it("offers to connect again after a cancelled try, when the stored token was rejected", async () => {
    store().setConfig(connected);
    mocks.getFireshareConfig.mockReturnValue(ok(connected));
    mocks.fireshareCheck.mockReturnValue(ok({ kind: "rejected", message: "no" }));
    await store().testConnection();
    const { ended } = await connect();
    settings(false);
    settings(true);
    store().cancelConnect();
    await ended;
    expect(store().check).toEqual({ ok: false, message: "no", reconnect: true });
  });

  it("doesn't let the late end of an earlier wait touch a newer one", async () => {
    mocks.cancelJob.mockReturnValue(ok(null));
    const first = await connect();
    const newer = { ...info, userCode: "NEWER" };
    mocks.fireshareConnectStart.mockReturnValue(ok(newer));
    const second = await connect();
    settings(false);
    waits[0](expired);
    await first.ended;
    expect(store().connecting).toEqual(newer);
    expect(toasts()).toEqual([]);
    waits[1](await approved());
    await second.ended;
    expect(toasts()).toEqual([{ kind: "success", text: "Connected to Fireshare as nico" }]);
  });

  it("drops the answer of a test that was asked before Connect or before the settings closed", async () => {
    for (const next of [() => connect(), async () => settings(false)]) {
      let answer: (v: unknown) => void = () => {};
      mocks.fireshareCheck.mockReturnValue(new Promise((r) => (answer = r)));
      const test = store().testConnection();
      expect(store().check).toBe("checking");
      await next();
      answer(await ok({ kind: "connected", user: "nico" }));
      await test;
      expect(store().check).toBeNull();
    }
  });
});

describe("asking about a clip", () => {
  const URL_OF = "https://clips.example.com/w/aa";
  const connected = (url: string, hasToken = true) => useFireshare.setState({ config: { url, hasToken } });

  it("asks the server the clip is from, and lets Rust say that nothing is connected", async () => {
    for (const [url, hasToken] of [["https://clips.example.com/", true], ["https://other.example", false]] as const) {
      connected(url, hasToken);
      expect(await askingItsServer(URL_OF, async () => "answer")).toBe("answer");
    }
  });

  it("never asks another server", async () => {
    connected("https://other.example");
    const call = vi.fn(async () => "answer");
    await expect(askingItsServer(URL_OF, call)).rejects.toThrow("another server");
    expect(call).not.toHaveBeenCalled();
  });
});
