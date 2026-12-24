import { expect, test, vi } from "vitest";
import { createGlow } from "./glow";

// It asks Tauri for its addresses, which only exist in the app.
vi.mock("../lib/replay", () => ({}));

const picture = (n: number) => new Uint8ClampedArray([n]);

/** Pictures that arrive when the test says so, and what was painted. */
function setUp() {
  const asked = new Map<string, { resolve: (picture: Uint8ClampedArray) => void; reject: (e: Error) => void }>();
  const painted: (number | null)[] = [];
  const glow = createGlow(
    (id) => new Promise((resolve, reject) => asked.set(id, { resolve, reject })),
    (p) => painted.push(p && p[0]),
  );
  return { asked, painted, glow };
}

test("the glow follows the recording and goes with it", async () => {
  const { asked, painted, glow } = setUp();
  glow.show("a");
  asked.get("a")!.resolve(picture(1));
  await vi.waitFor(() => expect(painted).toEqual([1]));
  glow.show(null);
  expect(painted).toEqual([1, null]);
});

test("a picture that comes late isn't shown for another recording, nor when none is open", async () => {
  const { asked, painted, glow } = setUp();
  glow.show("a");
  glow.show("b");
  asked.get("b")!.resolve(picture(2));
  await vi.waitFor(() => expect(painted).toEqual([2]));
  asked.get("a")!.resolve(picture(1));
  glow.show("c");
  glow.show(null);
  asked.get("c")!.resolve(picture(3));
  await new Promise((r) => setTimeout(r));
  expect(painted).toEqual([2, null]);
});

test("a recording without a picture has a plain ground", async () => {
  const { asked, painted, glow } = setUp();
  glow.show("a");
  asked.get("a")!.resolve(picture(1));
  await vi.waitFor(() => expect(painted).toEqual([1]));
  glow.show("b");
  asked.get("b")!.reject(new Error("404"));
  await vi.waitFor(() => expect(painted).toEqual([1, null]));
});

test("a change of theme paints what is there again, without asking for the picture", async () => {
  const { asked, painted, glow } = setUp();
  glow.repaint();
  expect(painted).toEqual([null]);
  glow.show("a");
  asked.get("a")!.resolve(picture(1));
  await vi.waitFor(() => expect(painted).toEqual([null, 1]));
  asked.clear();
  // The next one is on its way: what shows is still the first.
  glow.show("b");
  glow.repaint();
  expect(painted).toEqual([null, 1, 1]);
  expect([...asked.keys()]).toEqual(["b"]);
});
