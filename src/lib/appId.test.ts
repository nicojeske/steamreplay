import { expect, test } from "vitest";
import { settingsAppId } from "./appId";

test("a shortcut's 64-bit id gives its 32-bit appid", () => {
  expect(settingsAppId("17456775015620935680")).toBe("4064472163");
});

test("a 32-bit appid stays as it is", () => {
  expect(settingsAppId("730")).toBe("730");
  expect(settingsAppId("4064472163")).toBe("4064472163");
});
