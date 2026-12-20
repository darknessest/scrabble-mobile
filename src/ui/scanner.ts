import { scanFrames } from '../net/qr';
import { h, icon, show, text } from './dom';

export interface Scanner {
  el: HTMLElement;
  open(onCode: (code: string) => void): void;
  close(): void;
  isOpen(): boolean;
}

/** Full-screen camera dialog. The camera runs only while it is open. */
export function createScanner(): Scanner {
  const video = h('video', { playsinline: true, muted: true, 'aria-hidden': 'true' });
  video.muted = true;
  const note = h('p', { class: 'camnote', role: 'alert' });
  const closeBtn = h('button', { class: 'ib cam-x', 'aria-label': 'Close camera', onclick: () => close() }, icon('x'));
  const el = h(
    'div',
    { class: 'ov cam', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Scan QR code', hidden: true },
    video,
    h('div', { class: 'frame', 'aria-hidden': 'true' }),
    note,
    closeBtn
  );

  let stream: MediaStream | null = null;
  let stopScan: (() => void) | null = null;
  let session = 0;

  function close(): void {
    session++;
    stopScan?.();
    stopScan = null;
    stream?.getTracks().forEach((t) => t.stop());
    stream = null;
    video.srcObject = null;
    el.hidden = true;
  }

  async function open(onCode: (code: string) => void): Promise<void> {
    close();
    const mine = session;
    el.hidden = false;
    show(note, false);
    closeBtn.focus();
    try {
      const media = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
      if (mine !== session) {
        media.getTracks().forEach((t) => t.stop());
        return;
      }
      stream = media;
      video.srcObject = media;
      await video.play();
      stopScan = scanFrames(video, (code) => {
        close();
        onCode(code);
      });
    } catch {
      if (mine !== session) return;
      text(note, 'No camera. Type or paste the code instead.');
      show(note, true);
    }
  }

  return {
    el,
    open: (onCode) => void open(onCode),
    close,
    isOpen: () => !el.hidden
  };
}
