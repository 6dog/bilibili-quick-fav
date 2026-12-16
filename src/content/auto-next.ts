import { isSupportedPlaybackPage } from "./route";

// Capture the non-bubbling media event before the native player's target
// listeners can start a recommendation countdown or advance a playlist.
// No navigation/click interception: manually choosing a video still works.
const MAIN_VIDEO_SELECTOR = [
  ".bpx-player-video-wrap video",
  ".bpx-player-primary-area video",
  "#bilibili-player video",
  ".bilibili-player-video video",
  ".squirtle-video-wrap video",
].join(",");

export class AutoNextController {
  #enabled = true;

  start(enabled: boolean): void {
    this.#enabled = enabled;
    window.addEventListener("ended", this.onEnded, true);
  }

  setEnabled(enabled: boolean): void {
    this.#enabled = enabled;
  }

  readonly onEnded = (event: Event): void => {
    if (!this.#enabled || !isSupportedPlaybackPage()) return;
    const video = event.target;
    if (!(video instanceof HTMLVideoElement) || !video.matches(MAIN_VIDEO_SELECTOR)) return;
    if (!video.isConnected || video.getClientRects().length === 0) return;
    event.stopImmediatePropagation();
  };

  destroy(): void {
    window.removeEventListener("ended", this.onEnded, true);
  }
}
