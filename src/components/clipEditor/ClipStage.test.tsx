import { Tooltip } from "radix-ui";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { ClipStage } from "./ClipStage";

const videoTag = (src: string) => {
  const html = renderToStaticMarkup(
    <Tooltip.Provider>
      <ClipStage src={src} onUnplayable={() => {}} onToggleLoop={() => {}} />
    </Tooltip.Provider>,
  );
  return /<video[^>]*>/.exec(html)?.[0];
};

// Pins the workaround only: the mangled picture itself shows up nowhere but in the AppImage's WebKit.
test("a blob is never preloaded in full, which mangles the picture in the AppImage", () => {
  expect(videoTag("blob:tauri://localhost/1")).toContain('preload="metadata"');
});

test("a clip played by URL is preloaded", () => {
  expect(videoTag("replay://localhost/clip/1.mp4")).toContain('preload="auto"');
});
