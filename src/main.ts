import { checkStuck } from './app/endgame';
import { createApp } from './app/store';
import { dictStatus, ensureDict } from './dict/dictionary';
import { createManualClient, createManualHost, createRelayLink } from './net/peer';
import { joinUrl, newRoomCode, normalizeRoomCode, relayToken, roomFromLocation } from './net/room';
import { applyUpdate, registerServiceWorker } from './platform/sw';
import { clearSnapshot, loadSnapshot, saveSnapshot } from './storage/persist';
import { mountUi } from './ui/index';

const relayUrl = import.meta.env.VITE_RELAY_URL;
if (relayUrl) relayToken(); // minted at startup, before any tab can join

const app = createApp({
  version: __APP_VERSION__,
  dict: {
    status: dictStatus,
    ensure: (key, onProgress) => ensureDict(key, (loaded, total) => onProgress(total ? loaded / total : 0)),
  },
  storage: { save: saveSnapshot, load: loadSnapshot, clear: clearSnapshot },
  net: {
    relay: relayUrl ? (room, role, log) => createRelayLink({ relayUrl, room, role, token: relayToken(), log }) : null,
    manualHost: (log) => createManualHost({ log }),
    manualClient: (offerCode, log) => createManualClient(offerCode, { log }),
    newRoomCode,
    normalizeRoomCode,
    joinUrl,
    roomFromLocation,
  },
  checkStuck,
  sw: { register: registerServiceWorker, applyUpdate },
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
    copy: (text) => navigator.clipboard.writeText(text),
    showRoom(room) {
      if (room) history.replaceState(null, '', joinUrl(room));
      else if (roomFromLocation()) history.replaceState(null, '', location.pathname);
    },
  },
});

// A join link opened in a tab (or installed app window) that already runs the app only changes the hash.
addEventListener('hashchange', () => {
  const room = roomFromLocation();
  if (room) app.actions.join(room);
});

mountUi(document.getElementById('app')!, app);
