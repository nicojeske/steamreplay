import { expect, it } from "vitest";
import type { AnalysisStatus, LaughStatus } from "../components/editor/useAnalysis";
import { progressOf } from "./analysis";

const idle: LaughStatus = { kind: "idle" };
const ready = { kind: "ready", meta: {} } as AnalysisStatus;

it("shows the audio first, then the laughter search, each with its own progress", () => {
  expect(progressOf({ status: { kind: "running", fraction: null }, laugh: idle })).toEqual({ step: "audio", fraction: null });
  expect(progressOf({ status: { kind: "running", fraction: 0.4 }, laugh: { kind: "ready" } })).toEqual({ step: "audio", fraction: 0.4 });
  expect(progressOf({ status: ready, laugh: { kind: "running", fraction: 0.7 } })).toEqual({ step: "laughs", fraction: 0.7 });
});

it("is gone once done, cancelled or failed", () => {
  expect(progressOf({ status: ready, laugh: { kind: "ready" } })).toBeNull();
  expect(progressOf({ status: ready, laugh: { kind: "failed", message: "" } })).toBeNull();
  expect(progressOf({ status: { kind: "cancelled" }, laugh: idle })).toBeNull();
  expect(progressOf({ status: { kind: "failed", message: "" }, laugh: idle })).toBeNull();
});
