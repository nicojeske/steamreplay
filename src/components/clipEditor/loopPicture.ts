/**
 * The clip's picture while the loop has the video: `canvas` lies over it and shows the last picture a seek brought.
 * The loop moves the paused video by seeking, and WebKitGTK shows black during some of the seeks.
 * `looping`: the loop has the video now.
 */
export function createLoopPicture(video: HTMLVideoElement, canvas: HTMLCanvasElement, looping: () => boolean) {
  const draw = () => {
    if (video.seeking || video.readyState < 2 || video.videoWidth === 0) return;
    // Not larger than it shows: a clip can have many more pixels than the player.
    const scale = Math.min(1, (video.clientWidth * devicePixelRatio) / video.videoWidth);
    const [width, height] = [Math.round(video.videoWidth * scale), Math.round(video.videoHeight * scale)];
    if (canvas.width !== width || canvas.height !== height) Object.assign(canvas, { width, height });
    canvas.getContext("2d")?.drawImage(video, 0, 0, width, height);
    canvas.hidden = false;
  };
  const hide = () => {
    canvas.hidden = true;
  };
  const update = () => (looping() ? draw() : hide());
  video.addEventListener("seeked", update);
  video.addEventListener("play", update);
  video.addEventListener("emptied", hide);
  return {
    /** Call before the loop takes the video, whose first seek could already be black. */
    cover: draw,
    /** The loop doesn't have the video. A seek still under way uncovers it at its end. */
    release() {
      if (!video.seeking) hide();
    },
    dispose() {
      hide();
      video.removeEventListener("seeked", update);
      video.removeEventListener("play", update);
      video.removeEventListener("emptied", hide);
    },
  };
}
