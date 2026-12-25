import { checkStuck } from './app/endgame';
import { createApp } from './app/store';
import { dictStatus, ensureDict } from './dict/dictionary';
import { createManualClient, createManualHost, createRelayLink } from './net/peer';
import { preloadQr } from './net/qr';
import { joinUrl, newRoomCode, normalizeRoomCode, relayToken, roomFromLocation } from './net/room';
import { decodeSdp } from './net/sdpCodec';
import { applyUpdate, registerServiceWorker } from './platform/sw';
import { clearSnapshot, everSaved, loadSnapshots, saveSnapshot } from './storage/persist';
import { mountUi } from './ui/index';

const relayUrl = import.meta.env.VITE_RELAY_URL;
if (relayUrl) relayToken(); // minted at startup, before any tab can join

// A home-screen shortcut (?go=solo, ?go=host in the manifest) counts once: a reload must not start or resume a game again. A
// join link says more, so it wins. Other parameters (the ?ice=relay test setting) and the entry's state stay.
const launch = takeLaunch();
// Every history entry of the app carries a mark (ui/index.ts); one a link made has none.
const returning = history.state !== null;

function takeLaunch(): 'solo' | 'host' | null {
  const url = new URL(location.href);
  const go = url.searchParams.get('go');
  if (go === null || roomFromLocation()) return null;
  url.searchParams.delete('go');
  history.replaceState(history.state, '', url);
  return go === 'solo' || go === 'host' ? go : null;
}

/** A download that hangs must not keep the service worker from installing. */
const QR_WAIT_MS = 10_000;
// What the first picture does not need comes after it, one by one: the QR libraries, then the service worker. By then the browser's
// cache holds all that the page uses, so the install does not download it a second time.
const settled = new Promise((done) => addEventListener('load', done)).then(() =>
  Promise.race([preloadQr(), new Promise((done) => setTimeout(done, QR_WAIT_MS))]),
);

const app = createApp({
  version: __APP_VERSION__,
  dict: {
    status: dictStatus,
    ensure: (key, onProgress) => ensureDict(key, (loaded, total) => onProgress(total ? loaded / total : 0)),
  },
  storage: { save: saveSnapshot, load: loadSnapshots, everSaved, clear: clearSnapshot },
  net: {
    relay: relayUrl ? (room, role, log) => createRelayLink({ relayUrl, room, role, token: relayToken(), log }) : null,
    manualHost: (log) => createManualHost({ log }),
    manualClient: (offerCode, log) => createManualClient(offerCode, { log }),
    newRoomCode,
    normalizeRoomCode,
    codeType(text) {
      try {
        return decodeSdp(text).type === 'answer' ? 'answer' : 'offer';
      } catch {
        return null;
      }
    },
    joinUrl,
    roomFromLocation,
  },
  checkStuck,
  sw: { register: (onUpdateReady) => void settled.then(() => registerServiceWorker(onUpdateReady)), applyUpdate },
  clock: {
    now: () => Date.now(),
    setTimeout: (fn, ms) => window.setTimeout(fn, ms),
    clearTimeout: (id) => window.clearTimeout(id),
    frame: (fn) => requestAnimationFrame(() => fn()),
  },
  random: Math.random,
  prefs: {
    getItem: (key) => localStorage.getItem(key),
    setItem: (key, value) => localStorage.setItem(key, value),
  },
  env: {
    online: () => navigator.onLine,
    onOnlineChange(fn) {
      addEventListener('online', () => fn(true));
      addEventListener('offline', () => fn(false));
    },
    onHide(fn) {
      addEventListener('pagehide', () => fn());
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') fn();
      });
    },
    onShow(fn) {
      addEventListener('pageshow', () => fn());
      addEventListener('focus', () => fn()); // two windows side by side are both visible
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') fn();
      });
    },
    returning,
    launch,
    copy: (text) => navigator.clipboard.writeText(text),
    showRoom(room) {
      // The same URL keeps the entry's state, so a sheet's history entry keeps its marker through the Menu's Resync.
      if (room) {
        const url = joinUrl(room);
        history.replaceState(new URL(url, location.href).href === location.href ? history.state : null, '', url);
      } else if (roomFromLocation()) history.replaceState(null, '', location.pathname);
    },
  },
});

// A join link opened in a tab (or installed app window) that already runs the app only changes the hash. An event the URL has
// moved on from since is history traversal, never a join: mountUi rewrites a stale overlay entry it steps forward onto to the
// URL of the entry below before this runs, and a join link's own event always finds its URL current.
addEventListener('hashchange', (e) => {
  if (e.newURL !== location.href) return;
  const room = roomFromLocation();
  if (room) app.actions.join(room);
});

// The script in index.html has put the saved theme on the page; from here on it follows the Menu, and what another tab chose.
app.subscribe((s) => window.setTheme(s.prefs.theme));

mountUi(document.getElementById('app')!, app);
