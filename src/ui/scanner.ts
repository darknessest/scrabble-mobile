import { scanFrames } from '../net/qr';
import { focused, focusOn, h, icon } from './dom';
import { canVibrate } from './fx';

/** A hit shows its check this long before the camera closes. */
const HIT_MS = 220;

export interface Scanner {
  el: HTMLElement;
  /**
   * Opens the camera. Codes `accept` turns down are ignored and it keeps looking; the first good one is confirmed on screen,
   * then the camera closes and `onCode` runs. When there is no camera to use it closes by itself and `onFail` gets the reason.
   */
  open(accept: (code: string) => boolean, onCode: (code: string) => void, onFail: (reason: string) => void): void;
  close(): void;
  isOpen(): boolean;
}

/** Full-screen camera dialog. The camera runs only while it is open. `haptics`: the Vibration switch; `onToggle`: opened or closed. */
export function createScanner(haptics: () => boolean, onToggle: () => void): Scanner {
  const video = h('video', { playsinline: true, muted: true, 'aria-hidden': 'true' });
  video.muted = true;
  const closeBtn = h('button', { class: 'ib cam-x', 'aria-label': 'Close camera', onclick: () => close() }, icon('x'));
  const el = h(
    'div',
    { class: 'ov cam', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Scan QR code', hidden: true },
    video,
    h('div', { class: 'frame', 'aria-hidden': 'true' }),
    h('div', { class: 'spin' }),
    h('span', { class: 'okmark', 'aria-hidden': 'true' }, icon('check')),
    closeBtn
  );

  let stream: MediaStream | null = null;
  let stopScan: (() => void) | null = null;
  let session = 0;
  let opener: Element | null = null;

  function close(): void {
    session++;
    stopScan?.();
    stopScan = null;
    stream?.getTracks().forEach((t) => t.stop());
    stream = null;
    video.srcObject = null;
    if (el.hidden) return;
    const held = el.contains(document.activeElement);
    el.hidden = true;
    onToggle(); // the screen behind can be reached again
    if (held && opener instanceof HTMLElement) focusOn(opener);
  }

  async function open(accept: (code: string) => boolean, onCode: (code: string) => void, onFail: (reason: string) => void): Promise<void> {
    close();
    const mine = session;
    opener = focused();
    // 'wait' (the permission question, the camera starting): a spinner instead of the frame.
    el.classList.remove('hit');
    el.classList.add('wait');
    el.hidden = false;
    focusOn(closeBtn);
    onToggle();
    try {
      const media = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
      if (mine !== session) {
        media.getTracks().forEach((t) => t.stop());
        return;
      }
      stream = media;
      video.srcObject = media;
      await video.play();
      if (mine !== session) return;
      el.classList.remove('wait');
      stopScan = scanFrames(video, (code) => {
        if (!accept(code)) return;
        stopScan?.();
        stopScan = null;
        video.pause();
        el.classList.add('hit');
        if (canVibrate && haptics()) navigator.vibrate(10);
        window.setTimeout(() => {
          if (mine !== session) return;
          close();
          onCode(code);
        }, HIT_MS);
      });
    } catch (e) {
      if (mine !== session) return;
      close();
      onFail(e instanceof DOMException && e.name === 'NotAllowedError' ? 'Camera is off for this app' : 'No camera');
    }
  }

  // Nobody is aiming it any more.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') close();
  });

  return {
    el,
    open: (accept, onCode, onFail) => void open(accept, onCode, onFail),
    close,
    isOpen: () => !el.hidden
  };
}
