// Keeps the screen on while it matters: a game in progress (a dimmed phone drops the WebRTC link) and the host's invite (a friend
// fumbling with the camera). Solo, and a two-player game whose link is down, let the screen sleep after five idle minutes; a
// connected two-player game holds it the whole time, since one turn can run ten minutes. Feature-detected, failures ignored, no UI.

import type { AppState } from '../app/types';

const IDLE_MS = 5 * 60_000;

export interface Wake {
  /** Re-reads the state; call on every render. Cheap when nothing changed. */
  sync(): void;
}

export function createWake(getState: () => AppState): Wake {
  const api = typeof navigator !== 'undefined' ? navigator.wakeLock : undefined;
  if (!api || typeof api.request !== 'function') return { sync() {} };

  let lock: WakeLockSentinel | null = null;
  let pending = false;
  let blocked = false; // a request failed: retry on the next input or visibility change, never per render
  let lastInput = Date.now();
  let idleTimer = 0;

  function wanted(s: AppState): { want: boolean; idles: boolean } {
    if (document.visibilityState !== 'visible') return { want: false, idles: true };
    const v = s.view;
    const playing = s.screen === 'game' && !!v && !v.ended;
    // The host's invite (room QR or offer QR), and the guest's reply QR on the manual path.
    const inviting = s.screen === 'pair' && (s.role === 'host' || !!s.pair.answerCode);
    const linked = (s.role === 'host' || s.role === 'client') && s.link.status === 'connected';
    return { want: playing || inviting, idles: !(playing && linked) };
  }

  function acquire(): void {
    if ((lock && !lock.released) || pending || blocked) return;
    pending = true;
    api!.request('screen').then(
      (l) => {
        pending = false;
        lock = l;
        l.addEventListener('release', () => {
          if (lock === l) lock = null;
        });
        sync(); // the state may have moved on while the request was out
      },
      () => {
        pending = false;
        blocked = true;
      },
    );
  }

  function release(): void {
    const l = lock;
    lock = null;
    if (l && !l.released) l.release().catch(() => undefined);
  }

  function sync(): void {
    try {
      const { want, idles } = wanted(getState());
      const idleFor = Date.now() - lastInput;
      const hold = want && !(idles && idleFor >= IDLE_MS);
      if (hold) acquire();
      else release();
      clearTimeout(idleTimer);
      idleTimer = hold && idles ? window.setTimeout(sync, IDLE_MS - idleFor + 50) : 0;
    } catch {
      // never throws
    }
  }

  const onInput = () => {
    const wasIdle = Date.now() - lastInput >= IDLE_MS;
    lastInput = Date.now();
    // A touch after the idle release (or after a refused request) takes the lock again.
    if (wasIdle || blocked || (!lock && !pending)) {
      blocked = false;
      sync();
    }
  };
  const opts = { capture: true, passive: true } as const;
  document.addEventListener('pointerdown', onInput, opts);
  document.addEventListener('keydown', onInput, opts);
  document.addEventListener('visibilitychange', () => {
    blocked = false;
    sync();
  });

  return { sync };
}
