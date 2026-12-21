import './style.css';
import './flow.css';
import './tiles.css';
import './lobby.css';
import './chrome.css';
import './sheets.css';
import './contrast.css';
import type { AppActions, AppState } from '../app/types';
import { diffEvents } from './events';
import { handle as fxHandle, setFx } from './fx';
import { createGame } from './game';
import { createHome, createJoin } from './home';
import { installIcons } from './icons';
import { createGameOver, createReady, createReconnect } from './overlays';
import { createPair } from './pair';
import { createScanner } from './scanner';
import { createBlankPicker, createMenu, createUnseen } from './sheets';
import { createToasts } from './toasts';
import { createWake } from './wake';

export interface UiApp {
  getState(): AppState;
  actions: AppActions;
  subscribe(fn: (s: AppState) => void): () => void;
}

/** Marks the history entry pushed while a sheet or the Join screen is open, so Back closes it instead of leaving the app. */
const OVERLAY = 'scrabbleOverlay';
/** On an overlay entry a link navigated away from: true when the next arrival comes from below (Forward goes on to the link). */
const AHEAD = 'scrabbleAhead';
const TURN_MARK = '● ';

const twoPlayerTurn = (s: AppState) =>
  (s.role === 'host' || s.role === 'client') && !!s.view && !s.view.ended && !!s.session?.started && s.view.currentPlayer === s.me;

/** Renders AppState into `root` and turns user input into AppActions. */
export function mountUi(root: HTMLElement, app: UiApp): void {
  installIcons();
  const raw = app.actions;
  let joinOpen = false;

  // ---- back gesture: one history entry while an overlay is open ----
  // The entry keeps the URL (and its #room hash) exactly. It is removed with history.back() only while it is still the current,
  // untouched entry: a new URL (env.showRoom naming another room or none, a join link's new hash entry) means the history moved
  // on, and going back then could land on an older #room and make the hashchange handler join it again. env.showRoom on the
  // same URL keeps the entry's state, so the marker survives a Resync (and main.ts restores it after a reload's rejoin); a
  // reload with the marker still on the current entry adopts it, so the first render pops it (or keeps it for an overlay
  // already open) instead of leaving a second entry for the same URL. After a reload that pop may load the entry below afresh.
  // A popped entry stays as a forward entry with its old URL, while a leaving action may rewrite the entry below (Leave clears
  // the room hash, a join names one): restHref follows that plain entry's URL, so a step forward onto the stale entry takes
  // that URL before stepping back over it. The back then changes no hash, and the hashchange of the step forward finds the
  // URL moved on (main.ts ignores it). A link followed while an overlay was open (a join link over the Join screen) leaves our
  // entry behind with the link's entry ahead of it: arrivals there alternate, Back from the link stepping back over it as over
  // any stale entry (so Leave still rewrites the plain entry below) and Forward from below stepping on to the link. A jump of
  // several entries across it puts the alternation one step out (that arrival steps the wrong way once); a reload on the link
  // before the first Back forgets the entry, so Forward bounces off it as before. Neither loops or rejoins a room left with Leave.
  let entry = 0; // id of our entry while it is the current one
  let entryHref = '';
  let restHref = location.href; // URL of the plain entry under our entries; a marked entry at mount sits above the same URL
  let seq = 0;
  let skipPops = 0; // pops caused by our own history.back()
  let afterPop: (() => void) | null = null;
  let afterPopTimer = 0;
  const leftBehind = new Set<number>(); // ids of our entries a link navigated away from

  const ourEntry = (st: unknown = history.state) =>
    !!st && typeof st === 'object' && (st as Record<string, unknown>)[OVERLAY] !== undefined;
  // A null state at the same URL is still our entry: a browser may replace it in place for a link to the very same URL (a join
  // link for the room already open), and the entry before ours has that same URL, so going back from it is safe.
  const isCurrent = () =>
    !!entry &&
    location.href === entryHref &&
    (history.state === null || (ourEntry() && (history.state as Record<string, unknown>)[OVERLAY] === entry));
  const overlayOpen = (s: AppState) => s.ui.sheet !== null || (s.screen === 'home' && joinOpen);

  function back(): void {
    skipPops++;
    try {
      history.back();
    } catch {
      skipPops--;
    }
  }

  /** On a plain entry with no back of ours on its way: remember its URL (renders follow every showRoom rewrite). */
  function noteRest(): void {
    if (!skipPops && !ourEntry()) restHref = location.href;
  }

  function syncHistory(s: AppState): void {
    if (skipPops) return; // a back is on its way; the popstate handler syncs again when it lands
    noteRest();
    const open = overlayOpen(s);
    if (open && !entry) {
      try {
        const id = ++seq;
        restHref = location.href;
        history.pushState({ [OVERLAY]: id }, '', location.href);
        entry = id;
        entryHref = location.href;
      } catch {
        // history unavailable (sandboxed frame): Back keeps its default
      }
    } else if (!open && entry) {
      const current = isCurrent();
      entry = 0;
      if (current) back();
    }
  }

  /** Runs an action that leaves the screen (and may rewrite the URL) only after our entry is gone, so history stays clean. */
  function afterBack(fn: () => void): void {
    if (afterPop) {
      afterPop = fn; // a second tap while the first waits: the latest wins
      return;
    }
    if (isCurrent()) {
      entry = 0;
      back();
    } else if (!skipPops) {
      return fn();
    }
    // Our back is on its way (just started, or started by a sheet closing a moment ago): run once it has landed.
    afterPop = fn;
    afterPopTimer = window.setTimeout(() => {
      // The pop never came: run it anyway.
      skipPops = Math.max(0, skipPops - 1);
      runAfterPop();
    }, 400);
  }

  function runAfterPop(): void {
    clearTimeout(afterPopTimer);
    const fn = afterPop;
    afterPop = null;
    fn?.();
  }

  /** Closes the top overlay the way Escape does; the scanner first, then the sheet, then the Join screen. */
  function closeTop(): void {
    const s = app.getState();
    if (scanner.isOpen()) scanner.close();
    else if (s.ui.sheet === 'blank') raw.chooseBlank(null);
    else if (s.ui.sheet === 'menu' || s.ui.sheet === 'bag') raw.closeSheet();
    else if (s.ui.sheet === 'over') raw.dismissOver();
    else if (s.screen === 'home' && joinOpen) {
      joinOpen = false;
      render(app.getState());
    }
  }

  addEventListener('popstate', (e) => {
    if (skipPops) {
      skipPops--;
      runAfterPop();
      syncHistory(app.getState()); // something opened while the back was on its way
      return;
    }
    if (entry) {
      // Back (Android back, browser back, an edge swipe) took our entry off the top. A new URL means a join link arrived
      // instead (a hash navigation); the hashchange handler owns that.
      const href = entryHref;
      const id = entry;
      entry = 0;
      if (location.href !== href) {
        leftBehind.add(id);
        return noteRest();
      }
      closeTop();
      syncHistory(app.getState()); // still open (a scanner closed over the Join screen): a fresh entry
      return;
    }
    if (!ourEntry(e.state) || overlayOpen(app.getState())) return noteRest();
    const st = e.state as Record<string, unknown>;
    if (st[AHEAD] === true) {
      // Forward from below onto an entry a link left behind: go on to the link. The entry takes the URL below first, so this
      // step's hashchange is stale and the join runs on the link's own entry, as without ours (a join run here would replace
      // our marker and leave a plain copy of the link's URL below it, which a later Leave would not rewrite).
      try {
        history.replaceState({ ...st, [AHEAD]: false }, '', restHref);
      } catch {
        // ignore: the next arrival goes forward again
      }
      history.forward();
      return;
    }
    const id = st[OVERLAY];
    const ahead = st[AHEAD] === false || (typeof id === 'number' && leftBehind.delete(id));
    // Forward onto an old overlay entry with nothing open, or Back onto one a link left behind: step back over it. If the entry
    // below was rewritten since, take its URL first, so the pop changes no hash, and the hashchange this step queued (fired
    // after popstate) reads that URL too.
    if (ahead || location.href !== restHref) {
      try {
        history.replaceState(ahead ? { ...st, [AHEAD]: true } : st, '', restHref);
      } catch {
        // ignore: a browser throttling replaceState leaves the stale URL, and the hashchange for this step may then join it
      }
    }
    back();
  });
  // A reload while a sheet was open restores our marker on the current entry, above an entry with the same URL: adopt it, so
  // the first render pops it (no hashchange; a browser that loads that entry afresh finds it unmarked) or keeps it for an
  // overlay already open. With no entry below (a tab restored alone) there is nothing to pop: make it a plain entry again.
  if (ourEntry()) {
    const id = (history.state as Record<string, unknown>)[OVERLAY];
    if (typeof id === 'number' && id > 0 && history.length > 1) {
      entry = id;
      entryHref = location.href;
      seq = Math.max(seq, id);
    } else {
      try {
        history.replaceState(null, '', location.href);
      } catch {
        // ignore
      }
    }
  }

  // Leaving actions wait for our entry to be popped first (see afterBack); everything else goes straight through.
  const a: AppActions = {
    ...raw,
    startSolo: () => afterBack(() => raw.startSolo()),
    host: (method) => afterBack(() => raw.host(method)),
    join: (input) => afterBack(() => raw.join(input)),
    resume: (kind) => afterBack(() => raw.resume(kind)),
    leave: () => afterBack(() => raw.leave()),
  };
  const ui: UiApp = { getState: () => app.getState(), actions: a, subscribe: (fn) => app.subscribe(fn) };

  const scanner = createScanner();
  const home = createHome(ui, () => {
    joinOpen = true;
    render(app.getState());
  });
  const join = createJoin(a, scanner, () => {
    joinOpen = false;
    render(app.getState());
  });
  const pair = createPair(ui, scanner);
  const game = createGame({ ...ui, rematchRules: (s) => over.rematchRules(s) });
  const toasts = createToasts((id) => a.dismissToast(id));
  const menu = createMenu(a);
  const blank = createBlankPicker(a);
  const unseen = createUnseen(a);
  const ready = createReady(a);
  const reconnect = createReconnect(a);
  const over = createGameOver(a);
  const screens = { home, join, pair, game };
  const wake = createWake(() => app.getState());

  root.replaceChildren(home.el, join.el, pair.el, game.el, ready.el, reconnect.el, over.el, menu.el, blank.el, unseen.el, scanner.el);
  for (const s of Object.values(screens)) s.el.hidden = true;

  let raf = 0;
  function frame(): void {
    const s = app.getState();
    const now = Date.now();
    // Countdowns only run while their element is on screen.
    const more = [!game.el.hidden && game.tick(s, now), !ready.el.hidden && ready.tick(s, now)].some(Boolean);
    raf = more ? requestAnimationFrame(frame) : 0;
  }

  let prev: AppState | null = null;
  function render(s: AppState): void {
    // What happened since the last render, for sound, haptics and the animating views.
    const ev = s === prev ? [] : diffEvents(prev, s);
    prev = s;
    setFx(s.prefs);
    fxHandle(ev, s);

    if (s.screen !== 'home') joinOpen = false;
    const current = s.screen === 'home' && joinOpen ? 'join' : s.screen;
    for (const [name, view] of Object.entries(screens)) {
      const visible = name === current;
      if (view.el.hidden === visible) {
        view.el.hidden = !visible;
        // Leaving the game lands its score flights at once, so no chip waits in the hidden screen.
        if (!visible && view === game) game.settle();
      }
      if (!visible) continue;
      if (view === game) game.update(s, ev);
      else view.update(s);
    }
    // Toasts float over the top of the board in a game, at the top of the screen elsewhere.
    const host = current === 'game' ? game.zone : root;
    if (toasts.el.parentElement !== host) host.append(toasts.el);
    toasts.el.classList.toggle('top', host === root);
    toasts.update(s);

    ready.update(s, ev);
    reconnect.update(s);
    over.update(s, ev);
    menu.update(s);
    blank.update(s);
    unseen.update(s);

    syncHistory(s);
    wake.sync();

    if (!raf) raf = requestAnimationFrame(frame);
  }

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    const s = app.getState();
    if (scanner.isOpen()) scanner.close();
    else if (s.ui.sheet === 'blank') a.chooseBlank(null);
    else if (s.ui.sheet === 'menu' || s.ui.sheet === 'bag') a.closeSheet();
    else if (s.ui.sheet === 'over') a.dismissOver();
    else if (s.screen === 'game') game.escape();
  });

  // ---- your-turn cue in a hidden tab ----
  // The store renders on requestAnimationFrame, which stops while the page is hidden, so this polls the state instead.
  let poll = 0;
  let wasMine = false;
  let cued = false;
  const badge = navigator as Navigator & { setAppBadge?: (n?: number) => Promise<void>; clearAppBadge?: () => Promise<void> };
  const setBadge = (on: boolean) => {
    try {
      void (on ? badge.setAppBadge?.(1) : badge.clearAppBadge?.())?.catch(() => undefined);
    } catch {
      // not an installed app
    }
  };
  function cueTurn(): void {
    if (cued) return;
    cued = true;
    if (!document.title.startsWith(TURN_MARK)) document.title = TURN_MARK + document.title;
    setBadge(true);
  }
  function clearTurnCue(): void {
    if (!cued) return;
    cued = false;
    if (document.title.startsWith(TURN_MARK)) document.title = document.title.slice(TURN_MARK.length);
    setBadge(false);
  }
  // The system may end a backgrounded app with the badge still set: a fresh launch clears it.
  setBadge(false);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      wasMine = twoPlayerTurn(app.getState());
      poll ||= window.setInterval(() => {
        const mine = twoPlayerTurn(app.getState());
        if (mine && !wasMine) cueTurn();
        wasMine = mine;
      }, 1000);
    } else {
      clearInterval(poll);
      poll = 0;
      clearTurnCue();
    }
  });

  // iOS applies :active styles only to pages that listen for touches.
  document.addEventListener('touchstart', () => undefined, { passive: true });

  app.subscribe(render);
  render(app.getState());
}
