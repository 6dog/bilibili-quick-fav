import { afterEach, describe, expect, it, vi } from "vitest";
import { AutoNextController } from "../src/content/auto-next";

let controller: AutoNextController;
afterEach(() => {
  controller?.destroy();
  document.body.innerHTML = "";
  history.replaceState({}, "", "/");
});
function setup() {
  history.replaceState({}, "", "/video/BV1abc123/");
  document.body.innerHTML = '<div class="bpx-player-video-wrap"><video></video></div>';
  const video = document.querySelector("video")!;
  vi.spyOn(video, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList);
  const nativeEnd = vi.fn();
  video.addEventListener("ended", nativeEnd);
  controller = new AutoNextController();
  controller.start(true);
  return { video, nativeEnd };
}

describe("automatic next video", () => {
  it("blocks native ended handlers even if registered earlier; leaves manual navigation and playback events alone", () => {
    const { video, nativeEnd } = setup();
    const play = vi.fn();
    const click = vi.fn();
    video.addEventListener("play", play);
    document.addEventListener("click", click, { once: true });
    video.dispatchEvent(new Event("ended"));
    expect(nativeEnd).not.toHaveBeenCalled();
    video.dispatchEvent(new Event("play"));
    video.click();
    expect(play).toHaveBeenCalledOnce();
    expect(click).toHaveBeenCalledOnce();
  });
  it("can be disabled and re-enabled immediately, and removes its listener on destroy", () => {
    const { video, nativeEnd } = setup();
    controller.setEnabled(false);
    video.dispatchEvent(new Event("ended"));
    expect(nativeEnd).toHaveBeenCalledTimes(1);
    controller.setEnabled(true);
    video.dispatchEvent(new Event("ended"));
    expect(nativeEnd).toHaveBeenCalledTimes(1);
    controller.destroy();
    video.dispatchEvent(new Event("ended"));
    expect(nativeEnd).toHaveBeenCalledTimes(2);
  });
  it("handles replacement videos without observers and ignores previews or hidden videos", () => {
    const { video, nativeEnd } = setup();
    video.parentElement!.className = "preview";
    video.dispatchEvent(new Event("ended"));
    expect(nativeEnd).toHaveBeenCalledTimes(1);
    video.parentElement!.className = "bpx-player-video-wrap";
    vi.mocked(video.getClientRects).mockReturnValue([] as unknown as DOMRectList);
    video.dispatchEvent(new Event("ended"));
    expect(nativeEnd).toHaveBeenCalledTimes(2);
    const replacement = document.createElement("video");
    vi.spyOn(replacement, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList);
    replacement.addEventListener("ended", nativeEnd);
    video.replaceWith(replacement);
    replacement.dispatchEvent(new Event("ended"));
    expect(nativeEnd).toHaveBeenCalledTimes(2);
    history.replaceState({}, "", "/");
    replacement.dispatchEvent(new Event("ended"));
    expect(nativeEnd).toHaveBeenCalledTimes(3);
  });
});
