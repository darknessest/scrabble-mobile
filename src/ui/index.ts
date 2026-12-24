import './style.css';
import './flow.css';
import './tiles.css';
import './lobby.css';
import './chrome.css';
import './sheets.css';
import './dark.css';
import './contrast.css';
import type { AppActions, AppState } from '../app/types';
import { createAnnouncer } from './announce';
import { byKey, focusOn, h, leaving, type Leaving } from './dom';
import { enableTaps, swipedWithTile } from './drag';
import { diffEvents, type UiEvent } from './events';
import { canFly } from './flight';
import { handle as fxHandle, setFx } from './fx';
import { createGame, DOWN } from './game';
import { createHome, createJoin } from './home';
import { installIcons } from './icons';
import { reduced } from './motion';
import { createGameOver, createReady } from './overlays';
import { createPair } from './pair';
import { createScanner } from './scanner';
import { createBlankPicker, createMenu, createUnseen } from './sheets';
import { createToasts } from './toasts';
import { createWake } from './wake';

export interface UiApp {
  getState(): AppState;
  actions: AppActions;
  subscribe(fn: (s: AppState) => void): () => void;
  drawable: Promise<unknown>;
}

/** Marks the history entry pushed while anything but plain Home is open, so Back does what the arrow does instead of leaving the app. */
const OVERLAY = 'scrabbleOverlay';
/** Marks the plain entry under it. An entry without a mark was made by a link. */
const REST = 'scrabbleRest';
/** On an overlay entry a link navigated away from: true when the next arrival comes from below (Forward goes on to the link). */
const AHEAD = 'scrabbleAhead';
const TURN_MARK = '● ';

/**
 * How long the board keeps the last word before the results come (ms): until its chip has reached the score (the friend's tiles
 * also drop in first), or, without a flight, until the '+N' has been read. An end without a word waits QUIET.
 */
const HOLD = { mine: 1800, theirs: 2100, still: 1100, quiet: 800 };
/** The tap that brought the results at once must not press what appears under the finger; its click comes within this (ms). */
const CLICK_MS = 700;
/** Go, a rematch: the stage starts to leave this long (ms) before the hand is dealt. */
const DEAL_LAG = 120;
/** A leaving screen's fade (sheets.css) and a frame of slack. */
const SCREEN_MS = 150;
/** How deep a screen lies: a change to a lower one goes back. */
const DEPTH = { home: 0, join: 1, pair: 2, game: 3 };
type ScreenName = keyof typeof DEPTH;

const twoPlayerTurn = (s: AppState) =>
  (s.role === 'host' || s.role === 'client') && !!s.view && !s.view.ended && !!s.session?.started && s.view.currentPlayer === s.me;

/** Renders AppState into `root` and turns user input into AppActions. */
export function mountUi(root: HTMLElement, app: UiApp): void {
  installIcons();
  const raw = app.actions;
  let joinOpen = false;

  // ---- back gesture: one history entry while anything lies over plain Home ----
  // A sheet, the Join screen, pairing, the lobby, a game: Back takes the entry off the top, closeTop does what the arrow on screen
  // does (a game without a sheet opens the Menu), and a fresh entry follows while something is still open. So one swipe never
  // closes the app over an invite or a running game. Chrome on Android skips an entry that was pushed without a tap since the last
  // Back: there two quick Backs do leave the app (the game is saved).
  //
  // The entry keeps the URL (and its #room hash) exactly. It is removed with history.back() only while it is still the current,
  // untouched entry: a new URL (env.showRoom naming another room or none, a join link's new hash entry) means the history moved
  // on, and going back then could land on an older #room and make the hashchange handler join it again. env.showRoom on the
  // same URL keeps the entry's state, so the marker survives a Resync and a reload's rejoin; a reload with the marker still on
  // the current entry adopts it, so the first render pops it (or keeps it for whatever is already open) instead of leaving a
  // second entry for the same URL. After a reload that pop may load the entry below afresh.
  //
  // Every entry of ours carries a mark, the plain one below included, so arriving at a mark is Back or Forward and arriving at
  // none is a link. A link to the room already open replaces our entry in place: it gets its mark back, and nothing closes. A
  // link to another room adds its entry above ours, and main.ts joins it (hashchange). Back or Forward never joins a room: the
  // entry they reach takes the URL of the room on screen, or at Home the resting URL (restHref), before its hashchange runs, and
  // main.ts ignores a hashchange the URL has moved on from.
  //
  // A popped entry stays as a forward entry with its old URL, while a leaving action may rewrite the entry below (Leave clears
  // the room hash, a join names one): restHref follows that plain entry's URL, so a step forward onto the stale entry takes
  // that URL before stepping back over it. A link followed while something was open (a join link over the Join screen or over a
  // running game) leaves our entry behind with the link's entry ahead of it: arrivals there alternate, Back from the link
  // stepping back over it as over any stale entry and Forward from below stepping on to the link. A jump of several entries
  // across it puts the alternation one step out (that arrival steps the wrong way once); a reload on the link before the first
  // Back forgets the entry, so Forward bounces off it as before. Neither loops or rejoins a room that was left. One way does: a
  // jump out of the app (the browser's list of pages) past a link that another link has followed, then Forward: the page loads
  // afresh on the first link and joins it like any link.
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
  /** Changes the current entry in place. A browser may throttle that: then the entry stays as it is. */
  function rewrite(state: unknown, url = location.href): void {
    try {
      history.replaceState(state, '', url);
    } catch {
      // a stale URL left on it may then be joined by its hashchange
    }
  }
  // A null state at the same URL is still our entry: a browser may replace it in place for a link to the very same URL (a join
  // link for the room already open), and the entry before ours has that same URL, so going back from it is safe.
  const isCurrent = () =>
    !!entry &&
    location.href === entryHref &&
    (history.state === null || (ourEntry() && (history.state as Record<string, unknown>)[OVERLAY] === entry));
  const overlayOpen = (s: AppState) => s.screen !== 'home' || s.ui.sheet !== null || joinOpen;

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
    if (!open && !entry && history.state === null) rewrite({ [REST]: true });
    if (open && !entry) {
      try {
        const id = ++seq;
        restHref = location.href;
        if (history.state === null) history.replaceState({ [REST]: true }, '', location.href);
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

  /** Closes what lies on top (Escape does no more): the scanner, else the sheet, else the Join screen. False: nothing was open. */
  function closeLayer(): boolean {
    const s = staged(app.getState());
    if (scanner.isOpen()) scanner.close();
    else if (s.ui.sheet === 'blank') raw.chooseBlank(null);
    else if (s.ui.sheet === 'menu' || s.ui.sheet === 'bag') raw.closeSheet();
    else if (s.ui.sheet === 'over') raw.dismissOver();
    else if (s.screen === 'home' && joinOpen) {
      joinOpen = false;
      render(app.getState());
    } else return false;
    return true;
  }
  /** Back: closes the top layer; without one, leaves pairing or the lobby as their arrow does, and opens the Menu over a game. */
  function closeTop(): void {
    if (hold) return endHold();
    if (closeLayer()) return;
    const s = app.getState();
    if (s.screen === 'pair' && s.session?.started) raw.showTable();
    else if (s.screen === 'pair' || (s.screen === 'game' && !s.session?.started)) a.leave();
    else if (s.screen === 'game') raw.openSheet('menu');
  }

  addEventListener('popstate', (e) => {
    if (skipPops) {
      skipPops--;
      // Our step reached the entry of a room left through a link: it is not joined again.
      if (!ourEntry() && location.href !== restHref) rewrite(history.state, restHref);
      runAfterPop();
      syncHistory(app.getState()); // something opened while the back was on its way
      return;
    }
    if (entry) {
      const href = entryHref;
      const id = entry;
      if (e.state === null) {
        // A link (a hash navigation), to the room on screen or to another one; the hashchange handler owns the second.
        if (location.href === href) return rewrite({ [OVERLAY]: id });
        entry = 0;
        leftBehind.add(id);
        return noteRest();
      }
      // Back (Android back, browser back, an edge swipe) took our entry off the top. Where it went further than that, the entry
      // it reached may name another room: it is the plain one under this room now.
      entry = 0;
      if (location.href !== href || ourEntry()) rewrite({ [REST]: true }, href);
      if (!swipedWithTile()) closeTop();
      syncHistory(app.getState()); // still open (a scanner closed over the Join screen, a game): a fresh entry
      return;
    }
    if (e.state === null || overlayOpen(app.getState())) return noteRest();
    const st = e.state as Record<string, unknown>;
    if (!ourEntry(st)) {
      if (location.href !== restHref) rewrite(st, restHref);
      return;
    }
    if (st[AHEAD] === true) {
      // Forward from below onto an entry a link left behind: go on to the link. The entry takes the URL below first, so this
      // step's hashchange is stale.
      rewrite({ ...st, [AHEAD]: false }, restHref);
      history.forward();
      return;
    }
    const id = st[OVERLAY];
    const ahead = st[AHEAD] === false || (typeof id === 'number' && leftBehind.delete(id));
    // Forward onto an old overlay entry with nothing open, or Back onto one a link left behind: step back over it. If the entry
    // below was rewritten since, take its URL first, so the pop changes no hash, and the hashchange this step queued (fired
    // after popstate) reads that URL too.
    if (ahead || location.href !== restHref) rewrite(ahead ? { ...st, [AHEAD]: true } : st, restHref);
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
    } else rewrite(null);
  }

  // Leaving actions wait for our entry to be popped first (see afterBack); everything else goes straight through.
  const a: AppActions = {
    ...raw,
    startSolo: () => afterBack(() => raw.startSolo()),
    host: (method) => afterBack(() => raw.host(method)),
    join: (input) => afterBack(() => raw.join(input)),
    resume: (kind) => afterBack(() => raw.resume(kind)),
    leave: () => afterBack(() => raw.leave()),
    // The results are open already while they are held back.
    openSheet: (sheet) => (sheet === 'over' && hold ? endHold() : raw.openSheet(sheet))
  };
  const ui: UiApp = { ...app, actions: a };

  const scanner = createScanner(() => app.getState().prefs.haptics, () => render(app.getState()));
  /** Opens the Join screen, with a code to correct when there is one. */
  function openJoin(code?: string): void {
    joinOpen = true;
    render(app.getState());
    join.opened(code);
  }
  const say = (line: string) => announcer.say(line);
  const home = createHome(ui, () => openJoin(), say);
  const join = createJoin(a, scanner, () => {
    joinOpen = false;
    render(app.getState());
  });
  const pair = createPair(
    ui,
    scanner,
    (code) =>
      afterBack(() => {
        raw.leave();
        openJoin(code);
      }),
    say
  );
  const game = createGame({ ...ui, rematchRules: (s) => over.rematchRules(s), say });
  const toasts = createToasts((id) => a.dismissToast(id));
  const menu = createMenu(a);
  const blank = createBlankPicker(a);
  const unseen = createUnseen(a);
  const ready = createReady(ui, say);
  const over = createGameOver(a);
  const announcer = createAnnouncer();
  const screens = { home, join, pair, game };
  const exits = Object.fromEntries(Object.entries(screens).map(([name, v]) => [name, leaving(v.el, SCREEN_MS)])) as Record<ScreenName, Leaving>;
  /** Everything that can lie over a screen and hold the focus. */
  const layers = [ready.el, over.el, menu.el, blank.el, unseen.el, scanner.el];
  enableTaps(...layers);
  /** What a key press goes on with where nothing else has the focus. (The game screen sees to its own.) */
  const entries = { home: () => home.entry(), join: () => join.entry(), pair: () => pair.entry(), game: () => null };
  const wake = createWake(() => app.getState());
  const felt = { board: game.zone, namesTop: () => game.namesTop() };

  root.replaceChildren(home.el, join.el, pair.el, game.el, ...layers, toasts.el, announcer.el);
  for (const s of Object.values(screens)) {
    s.el.hidden = true;
    s.el.tabIndex = -1;
  }

  // ---- the last word of the game is seen before the results ----
  /** The results wait behind the last word: whose game it is, and the event their cue plays from once they open. */
  let hold: { game: string; over: UiEvent; timer: number } | null = null;
  /** Until when (performance.now()) the word on its way to the board and the score still moves. */
  let wordUntil = 0;
  /** A guest whose link is up again waits for its first state, which only catches up. */
  let catchingUp = false;

  function dropHold(): void {
    clearTimeout(hold?.timer);
    hold = null;
  }
  /** Opens the results now. */
  function endHold(): void {
    if (!hold) return;
    const { over: event } = hold;
    dropHold();
    playCues([event], app.getState());
    render(app.getState());
  }

  /** Starts the wait when this render ends the game, and drops it when that game is gone. Returns the events to play now. */
  function holdResults(ev: UiEvent[], was: AppState | null, s: AppState): UiEvent[] {
    if (hold && (s.view?.sessionId !== hold.game || s.ui.sheet !== 'over')) dropHold();
    if (was && s.role === 'client' && was.link.status !== 'connected' && s.link.status === 'connected') catchingUp = true;
    const late = catchingUp;
    if (was?.view !== s.view) catchingUp = false;
    const now = performance.now();
    const word = ev.filter((e) => e.t === 'move').at(-1);
    if (word) wordUntil = now + (reduced() || !canFly || !s.prefs.scoreFlight ? HOLD.still : word.by === 'me' ? HOLD.mine : HOLD.theirs);
    const end = ev.find((e) => e.t === 'over');
    if (!end || !s.view || s.ui.sheet !== 'over' || late || document.visibilityState !== 'visible') return ev;
    // 'No moves left' comes a moment after the word it follows, whose chip may still be on its way.
    hold = { game: s.view.sessionId, over: end, timer: window.setTimeout(endHold, Math.max(word ? 0 : HOLD.quiet, wordUntil - now)) };
    return ev.filter((e) => e !== end);
  }

  // A link that is back within moments was never lost, as far as anybody can tell: no cue and no word of it, as the table waits too.
  let blip = 0;
  function holdBlip(ev: UiEvent[], s: AppState): UiEvent[] {
    return ev.filter((e) => {
      if (e.t !== 'link') return true;
      const known = !blip;
      clearTimeout(blip);
      blip = 0;
      if (e.status !== 'lost' || s.gone) return known;
      blip = window.setTimeout(() => {
        blip = 0;
        const now = staged(app.getState());
        if (now.session?.id !== s.session?.id || now.link.status === 'connected') return;
        playCues([e], now);
        announcer.update(now, [e]);
      }, DOWN.shown);
      return false;
    });
  }

  /** The state as the views see it: results held back (or behind the pair screen) are not open, nor are the leftover tiles counted. */
  function staged(s: AppState): AppState {
    if (s.ui.sheet !== 'over' || !(hold || s.screen !== 'game')) return s;
    const next = { ...s, ui: { ...s.ui, sheet: null } };
    const end = s.view?.ended;
    if (!hold || !s.view || !end) return next;
    const scores = Object.fromEntries(s.view.players.map((p) => [p, end.finalScores[p] - (end.adjustments[p] ?? 0)]));
    return { ...next, view: { ...s.view, scores } };
  }

  // A touch or a key brings the results at once, and does nothing else.
  let swallowUntil = 0;
  addEventListener(
    'pointerdown',
    () => {
      swallowUntil = hold ? performance.now() + CLICK_MS : 0;
      endHold();
    },
    true
  );
  // The focus stays in the results, too.
  addEventListener('mousedown', (e) => performance.now() <= swallowUntil && e.preventDefault(), true);
  addEventListener(
    'click',
    (e) => {
      if (performance.now() > swallowUntil) return;
      swallowUntil = 0;
      e.stopPropagation();
      e.preventDefault();
    },
    true
  );
  addEventListener(
    'keydown',
    (e) => {
      if (!hold || e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
      e.stopPropagation();
      e.preventDefault();
      endHold();
    },
    true
  );

  /** A finished solo game has a cue only when it set a record. */
  function playCues(ev: UiEvent[], s: AppState): void {
    fxHandle(ev.filter((e) => e.t !== 'over' || e.result !== 'solo' || s.newBest), s);
  }

  let shown: ScreenName | null = null;
  /** Changes the screen: the old one fades out while the next comes in, upwards going forward and downwards going back. */
  function showScreen(name: ScreenName): void {
    const from = shown;
    if (name === from) return;
    shown = name;
    const back = from !== null && DEPTH[name] < DEPTH[from];
    const el = screens[name].el;
    exits[name].cancel();
    el.classList.toggle('return', back);
    el.classList.toggle('next', from !== null);
    el.hidden = false;
    if (from === null) return;
    // Leaving the game lands its score flights at once, so no chip waits in the hidden screen.
    if (from === 'game') game.settle();
    screens[from].el.classList.toggle('return', back);
    if (reduced()) screens[from].el.hidden = true;
    else exits[from].start();
  }

  let raf = 0;
  let nap = 0;
  let prev: AppState | null = null;
  function wakeFrame(): void {
    clearTimeout(nap);
    raf ||= requestAnimationFrame(frame);
  }
  /** Draws the clocks, and comes back when one of them reads differently: once a second, or with every frame of the countdown. */
  function frame(): void {
    raf = 0;
    // The state on screen, not the store's: a game that was just left keeps its last clock while it fades.
    const s = staged(prev ?? app.getState());
    const now = Date.now();
    // Countdowns only run while their element is on screen.
    const wait = Math.min(shown === 'game' ? game.tick(s, now) : Infinity, ready.isOpen() ? ready.tick(s, now) : Infinity, menu.tick(s, now));
    announcer.tick(s, now);
    clearTimeout(nap);
    if (wait === 0) wakeFrame();
    else if (wait < Infinity) nap = window.setTimeout(wakeFrame, wait);
  }

  const screenOf = (s: AppState): ScreenName => (s.screen === 'home' && joinOpen ? 'join' : s.screen);

  /** What lies under something else cannot be reached. A layer on its way out keeps its own inert. */
  const cover = (el: HTMLElement, on: boolean) => {
    if (!el.classList.contains('out')) el.inert = on;
  };

  /** Something lies over the screen on show. */
  let covered = false;

  function render(now: AppState): void {
    // The camera belongs to the screen that opened it, and that is about to go. (Closing it renders again.)
    if (scanner.isOpen() && screenOf(now) !== shown) return scanner.close();
    // What happened since the last render, for sound, haptics, the animating views and the live region.
    const ev = holdBlip(holdResults(now === prev ? [] : diffEvents(prev, now), prev, now), now);
    prev = now;
    const s = staged(now);

    if (s.screen !== 'home') joinOpen = false;
    const current = screenOf(s);
    const turned = current !== shown;
    const first = shown === null;
    const from = document.activeElement;
    // Before Go the lobby covers the game: the scoreboard behind it has nothing to say yet.
    const gated = s.screen === 'game' && s.role !== 'solo' && !s.session?.started;
    game.el.classList.toggle('gated', gated);

    // A hand dealt from behind a stage waits until that has begun to leave (with the screen, until that can be seen), and its
    // clatter with it.
    const deal = ev.some((e) => e.t === 'deal' && !e.silent);
    const lag = deal && (turned || ready.isOpen() || over.isOpen()) && !reduced() ? DEAL_LAG : 0;
    if (lag) game.el.style.setProperty('--rise0', `${lag}ms`);
    else if (deal) game.el.style.removeProperty('--rise0');
    setFx(s.prefs);
    if (lag) window.setTimeout(() => playCues(ev, s), lag);
    else playCues(ev, s);

    // Uncover first: a closing sheet gives the focus back to its opener. Cover last: a layer that opens takes the focus first.
    const sheetUp = s.ui.sheet !== null && s.ui.sheet !== 'over';
    const results = s.ui.sheet === 'over' && !!s.view?.ended;
    const stageUp = gated || results;
    game.el.classList.toggle('behind', results);
    covered = sheetUp || stageUp || scanner.isOpen();
    const held = layers.some((l) => l.contains(document.activeElement));
    showScreen(current);
    const top = screens[current].el;
    if (!covered) cover(top, false);
    if (!sheetUp) for (const stage of [ready.el, over.el]) cover(stage, false);

    if (current === 'game') game.update(s, ev);
    else screens[current].update(s);
    toasts.update(s, current === 'game' && !stageUp ? felt : null);
    announcer.update(s, ev);
    for (const view of [ready, over, menu, blank, unseen]) view.update(s);

    // Making a screen inert restyles all of it, every square of the board: a sheet over one already there is drawn first. Not so a
    // stage: the press that brings the results would leave the focus on the square under it.
    if (covered && !stageUp && !turned && !top.inert) requestAnimationFrame(() => covered && cover(top, true));
    else if (covered) cover(top, true);
    if (sheetUp) for (const stage of [ready.el, over.el]) cover(stage, true);
    // What held the focus has closed, and what opened it is gone: the board has it.
    // A key that changed the screen, or took away its own button there, goes on with the first step of what is there now. After a
    // tap the new screen itself has the focus, so a screen reader starts at its top. In a layer whose button went, the layer has it.
    const at = document.activeElement;
    if (!at || at === document.body || at.closest('[inert], [hidden]')) {
      const gone = !!from && from !== document.body; // the button just pressed
      const entry = !covered && byKey() && (turned || gone) ? entries[current]() : null;
      if (covered) {
        const box = gone ? layers.filter((l) => !l.closest('[hidden], [inert], .out')).pop() : null;
        if (box) focusOn(box.querySelector<HTMLElement>('[role="dialog"]') ?? box);
      } else if (entry) focusOn(entry);
      else if (held && current === 'game') game.focusBoard();
      else if ((turned && !first) || (gone && current !== 'game')) focusOn(screens[current].el);
    }

    syncHistory(now);
    wake.sync();

    wakeFrame();
  }

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !closeLayer() && app.getState().screen === 'game') game.escape();
  });

  // The system text size (iOS: Larger Text) scales the sheets, the toasts and Home. The board, the dock and the scoreboard have no
  // room to grow: they fill the screen as they are.
  function readTextSize(): void {
    if (!CSS.supports('font', '-apple-system-body')) return;
    const probe = h('span', { class: 'vh', style: 'font: -apple-system-body' });
    document.body.append(probe);
    const px = parseFloat(getComputedStyle(probe).fontSize);
    probe.remove();
    document.documentElement.style.setProperty('--fs', String(Math.min(1.35, Math.max(1, px / 17))));
  }
  readTextSize();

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
      // Nobody is watching the last word: the results are there on return.
      if (hold) {
        dropHold();
        render(app.getState());
      }
      const s = app.getState();
      wasMine = twoPlayerTurn(s);
      // Only a game with a friend can bring a turn meanwhile: a running one, or one that starts, which it does not without my Ready.
      if (s.role !== 'solo' && (s.session?.started || (s.me && s.session?.ready[s.me]))) {
        poll ||= window.setInterval(() => {
          const mine = twoPlayerTurn(app.getState());
          if (mine && !wasMine) cueTurn();
          wasMine = mine;
        }, 1000);
      }
    } else {
      clearInterval(poll);
      poll = 0;
      clearTurnCue();
      readTextSize();
    }
  });

  // iOS applies :active styles only to pages that listen for touches.
  document.addEventListener('touchstart', () => undefined, { passive: true });

  void app.drawable.then(() => {
    app.subscribe(render);
    render(app.getState());
  });
}
