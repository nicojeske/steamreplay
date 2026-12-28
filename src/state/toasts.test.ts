import { beforeEach, expect, it } from "vitest";
import { toast, useToasts } from "./toasts";

const texts = () => useToasts.getState().toasts.map((t) => t.text);

beforeEach(() => useToasts.setState({ toasts: [] }));

it("says a hint once while it stands, when asked to", () => {
  const first = toast.infoOnce("Its footage is gone");
  expect(toast.infoOnce("Its footage is gone")).toBe(first);
  toast.info("Another one");
  expect(texts()).toEqual(["Its footage is gone", "Another one"]);
  toast.dismiss(first);
  toast.infoOnce("Its footage is gone");
  expect(texts()).toEqual(["Another one", "Its footage is gone"]);
});
