// The app state store. Solo and host devices are the session authority: every action, local or remote, goes through
// core/rules applyAction here. A client only sends intents and drafts and renders what the host broadcasts.

import { applyAction, endIfScoreless, endNoMoves, evaluate, newGame, resolvePlacements, toView } from '../core/rules';
import { alphabet, shuffle } from '../core/tiles';
import type { Action, ApplyResult, Evaluation, GameState, GameView, MoveError, PlayerId } from '../core/types';
import { dictKeyFor } from '../dict/stored';
import { PROTOCOL_VERSION } from '../net/protocol';
import type { ClientIntent, ClockInfo, SessionInfo, SessionSettings, WireMessage } from '../net/protocol';
import { byHand, inviteOf, outranks, playedAt, slotOf } from '../storage/persist';
import type { SavedSlot, Snapshot } from '../storage/persist';
import type { AppDeps, Dictionary, Link } from './deps';
import { ERROR_TEXT, errorText } from './errors';
import { moveItem, reconcileOrder, sanitizeDraft, toDraft, toPlacement } from './local';
import { loadBest, loadPrefs, saveBest, savePrefs, sanitizePrefs, sanitizeSettings } from './prefs';
import { NAME_MAX } from './types';
import type { AppActions, AppState, DictKey, LinkStatus, LocalPlacement, PairState, SavedGame, Toast } from './types';

const TOAST_MS = 3500;
const PERSIST_MS = 150;
const DRAFT_MS = 120;
/** The ticker during the ready countdown. */
const TICK_MS = 250;
/** The ticker over the last second of a turn; before that it sleeps, but never longer than TICK_MAX_MS: the device may sleep too. */
const TICK_FAST_MS = 100;
const TICK_MAX_MS = 5000;
/** A ticker this late means that the page was asleep (a hidden tab's timers may be a second late). */
const SLEPT_MS = 1200;
/** Later than this it certainly was: a browser that slows down a hidden tab lets its timers run once a minute. */
const SLOW_MS = 65_000;
/** A finished word on my board is played by itself with this long left on my clock, so a guest's still reaches the host in time. */
const BUZZER_MS = 400;
/** Host: how long after the deadline the guest may still be heard, for a word played at 0:00 over a slow link. */
const LATE_MS = 1000;
/** A guest's word waits at most this long for the list the host is still reading. */
const EARLY_MS = 15_000;
const COUNTDOWN_MS = 3000;
const LOG_LINES = 200;
/** How long the link of a game I just left stays open, so the goodbye still goes out on it. */
const BYE_MS = 250;
/** The relay keeps an idle room this long: an invite or a finished game older than that has nobody left to meet in it. */
const ROOM_MS = 30 * 60_000;
/** A new game waits at most this long for the saved ones to be read: it must not replace one nobody was asked about. */
const LOAD_MS = 3000;
/** Home waits at most this long for them before it is drawn without. */
const HOME_MS = 250;
/** The link's detail once another tab or window of this device has taken the seat (net/peer.ts). */
const TAKEN = 'Opened elsewhere';
const REMOTE_ACTIONS = new Set(['move', 'pass', 'exchange']);

export interface App {
  getState(): AppState;
  actions: AppActions;
  subscribe(fn: (state: AppState) => void): () => void;
  /** Resolves when the first picture can be drawn: at once, or with the saved games that Home will show. */
  drawable: Promise<unknown>;
}

type PlayerAction = Exclude<Action, { type: 'timeout' }>;

const emptyLocal = (rackOrder: string[] = [], rejects = 0): AppState['local'] => ({
  rackOrder,
  selected: null,
  placements: [],
  evaluation: null,
  unchecked: false,
  exchange: { active: false, tileIds: [] },
  awaitingHost: false,
  rejects,
});

const idlePair = (relayAvailable: boolean): PairState => ({
  method: relayAvailable ? 'relay' : 'manual',
  room: null,
  joinUrl: null,
  offerCode: null,
  answerCode: null,
  awaitingAnswer: false,
  relayAvailable,
  error: null,
});

const flags = (players: PlayerId[], on: boolean) => Object.fromEntries(players.map((p) => [p, on]));
// Every player's own flag, so a map missing a player (a migrated legacy save has an empty rematch map) is not agreement.
const everyone = (players: PlayerId[], marks: Record<PlayerId, boolean>) => players.every((p) => marks[p]);

/** Identifies one turn of one game; the turn clock is re-armed whenever it changes. */
const turnKey = (g: Pick<GameState, 'sessionId' | 'moveNumber' | 'ended'>, started: boolean) =>
  `${g.sessionId}:${g.moveNumber}:${started}:${g.ended !== null}`;

const describe = (e: unknown) => (e instanceof Error ? e.message : String(e));
// Same rules for play: ruVariant matters only through the dictionary it picks (it is ignored for EN).
const sameRules = (a: SessionSettings, b: SessionSettings) =>
  dictKeyFor(a.language, a.ruVariant) === dictKeyFor(b.language, b.ruVariant) &&
  a.minWordLength === b.minWordLength &&
  a.timer.enabled === b.timer.enabled &&
  a.timer.seconds === b.timer.seconds;
// The shape of rules a guest echoes back, taken as they are: a resumed legacy save can hold values the sanitizer would clamp.
const isSettings = (x: unknown): x is SessionSettings => {
  if (!x || typeof x !== 'object') return false;
  const { language, ruVariant, minWordLength, timer } = x as Record<string, unknown>;
  if (!timer || typeof timer !== 'object') return false;
  const { enabled, seconds } = timer as Record<string, unknown>;
  return (
    (language === 'en' || language === 'ru') &&
    (ruVariant === 'full' || ruVariant === 'strict') &&
    typeof minWordLength === 'number' &&
    typeof enabled === 'boolean' &&
    typeof seconds === 'number'
  );
};

type SavedKind = keyof AppState['saved'];

/** What Home offers for a saved game; null when there is nothing to go back to. */
function savedGame(snap: Snapshot, now: number): SavedGame | null {
  const g = snap.game ?? snap.view;
  if (!g) return null;
  // Nothing played yet: Solo deals a fresh hand just as well.
  if (snap.role === 'solo' && g.moveNumber === 0) return null;
  // A finished solo game is over. One with a friend can still have its rematch while the room lasts.
  if (g.ended && (snap.role === 'solo' || now - snap.savedAt > ROOM_MS)) return null;
  const mineFirst = [...g.players].sort((a, b) => Number(b === snap.me) - Number(a === snap.me));
  const name = (p: PlayerId) => snap.session.names[p] ?? p;
  // The view writes a negative score with a real minus sign too (num in ui/format.ts).
  const score = (p: PlayerId) => String(g.scores[p] ?? 0).replace('-', '−');
  // The numbers first: only a long name can be cut off then. My own name says nothing here.
  const summary = [mineFirst.map(score).join(' : '), ...mineFirst.slice(1).map(name)].join(' · ');
  const spoken = mineFirst.map((p) => `${name(p)} ${score(p)}`).join(', ');
  return { summary, spoken, moves: g.moveNumber, ended: !!g.ended, savedAt: snap.savedAt };
}

export function createApp(deps: AppDeps): App {
  const { clock } = deps;
  const online = deps.env.online();

  let state: AppState = {
    screen: 'home',
    role: null,
    me: null,
    opponent: null,
    session: null,
    view: null,
    local: emptyLocal(),
    remoteDraft: null,
    clock: { turnEndsAt: null, startsAt: null, heldMs: null },
    link: { status: 'idle', detail: null },
    gone: false,
    pair: idlePair(!!deps.net.relay && online),
    dicts: { en: { state: 'unknown' }, ru: { state: 'unknown' }, 'ru-strict': { state: 'unknown' } },
    saved: { solo: null, friend: null },
    best: loadBest(deps.prefs),
    newBest: null,
    ui: { sheet: null, blankFor: null, overDismissed: false, toasts: [] },
    diag: { log: [], version: deps.version, updateReady: false, online },
    prefs: loadPrefs(deps.prefs),
  };
  const listeners = new Set<(s: AppState) => void>();
  let framePending = false;

  let game: GameState | null = null; // authority only
  let words: Dictionary | null = null; // session dictionary, once loaded
  let wordsKey: DictKey | null = null;
  let link: Link | null = null;
  let linkGen = 0; // callbacks from a replaced link are ignored
  let acceptManualAnswer: ((code: string) => Promise<void>) | null = null;
  let room: string | null = null;
  const saved: Record<SavedKind, Snapshot | null> = { solo: null, friend: null }; // what Home can resume
  const page = Math.random().toString(36).slice(2); // names the saves of this page (deps.random deals the tiles)
  let since = 0; // when this page last took up the session or saw a turn played
  let loaded = false; // the saved games have been read
  let unsaved = false; // the last save failed, and the player has been told
  let armedFor = '';
  // Solo clock: the player did something this turn; the clock ran out on a turn nobody touched and waits; the page is hidden.
  let touched = false;
  let idle = false;
  let hidden = false;
  // Client: the next state is the first one since the link came up.
  let resync = false;
  // Host: session rev of the last rules change. A ready or rematch the guest sent for an older rev consented to rules that
  // have since changed, so it is ignored. Not persisted: after a reload every rev counts (the ready flags are cleared anyway).
  let rulesRev = 0;
  // Host: Ready tapped while the stored session dictionary was still loading into memory; marked once it is in.
  let readyOnLoad: DictKey | null = null;
  // Authority: its Rematch, held while the next game's dictionary is not in memory yet; marked once it is in.
  let rematchOnLoad: DictKey | null = null;
  let early: { intent: ClientIntent; game: GameState; last: boolean } | null = null; // see judgeEarly
  let overShownFor = '';
  let timeoutShownFor = '';
  let toastSeq = 0;
  let toastTimer: number | null = null;
  const moveToasts = new Set<number>(); // move errors still in the queue; the player's next step makes them stale
  let leftToast = 0; // '<name> left', stale once a friend is connected again
  let buzzed: LocalPlacement[] | null = null; // the placements last played at the buzzer: tried once, whatever comes of it
  let buzzing = false; // that is happening now
  let laidAt = 0; // when I last laid, moved or took back a tile
  let persistTimer: number | null = null;
  let draftTimer: number | null = null;
  let tickTimer: number | null = null;
  let tickFor: number | null = null; // the deadline it waits for
  let tickAt = Infinity; // when it is due
  let woke = false; // it came after a sleep: when the next one is late too, the timers are slow (a hidden tab), not the page asleep

  // ---- state plumbing ----

  function set(patch: Partial<AppState>) {
    state = { ...state, ...patch };
    emit();
  }
  const setLocal = (patch: Partial<AppState['local']>) => {
    if (patch.placements) laidAt = clock.now();
    set({ local: { ...state.local, ...patch } });
  };
  const setUi = (patch: Partial<AppState['ui']>) => set({ ui: { ...state.ui, ...patch } });
  const setPair = (patch: Partial<PairState>) => set({ pair: { ...state.pair, ...patch } });
  const setClock = (patch: Partial<AppState['clock']>) => set({ clock: { ...state.clock, ...patch } });
  const setDict = (key: DictKey, entry: AppState['dicts'][DictKey]) => set({ dicts: { ...state.dicts, [key]: entry } });

  function emit() {
    syncTicker();
    if (framePending) return;
    framePending = true;
    clock.frame(() => {
      framePending = false;
      for (const fn of listeners) fn(state);
    });
  }

  function log(line: string) {
    const time = new Date(clock.now()).toISOString().slice(11, 19);
    set({ diag: { ...state.diag, log: [...state.diag.log.slice(1 - LOG_LINES), `${time} ${line}`] } });
  }

  /** Returns the id of the toast that says it: a new one, or the same text still in the queue. */
  function toast(text: string, tone: Toast['tone'] = 'info'): number {
    const same = state.ui.toasts.find((t) => t.text === text);
    if (same) return same.id;
    const id = ++toastSeq;
    setUi({ toasts: [...state.ui.toasts, { id, text, tone }] });
    armToast();
    return id;
  }

  /** Why the move was not played. It goes away as soon as the tiles or the turn change. */
  function moveToast(text: string) {
    moveToasts.add(toast(text, 'bad'));
  }

  function dropMoveToasts() {
    for (const id of moveToasts) dropToast(id);
    moveToasts.clear();
  }

  // Only the toast on screen (the head of the queue) counts down.
  function armToast() {
    const head = state.ui.toasts[0];
    if (!head || toastTimer !== null) return;
    toastTimer = clock.setTimeout(() => {
      toastTimer = null;
      dropToast(head.id);
    }, TOAST_MS);
  }

  function dropToast(id: number) {
    if (state.ui.toasts[0]?.id === id && toastTimer !== null) {
      clock.clearTimeout(toastTimer);
      toastTimer = null;
    }
    setUi({ toasts: state.ui.toasts.filter((t) => t.id !== id) });
    armToast();
  }

  const isAuthority = () => state.role === 'solo' || state.role === 'host';
  const relayAvailable = () => !!deps.net.relay && state.diag.online;
  const displayName = (fallback: string) => state.prefs.name.trim() || fallback;
  const nameOf = (p: PlayerId) => state.session?.names[p] ?? p;

  function myTurn() {
    const v = state.view;
    return !!v && !v.ended && !!state.session?.started && v.currentPlayer === state.me;
  }

  function canEdit() {
    const v = state.view;
    return !!v && !v.ended && !!state.session?.started && !state.local.exchange.active && !state.local.awaitingHost;
  }

  // ---- clock ----

  function clockInfo(): ClockInfo {
    const now = clock.now();
    const { turnEndsAt, startsAt } = state.clock;
    return {
      turnMsLeft: turnEndsAt === null ? null : Math.max(0, turnEndsAt - now),
      startMsLeft: startsAt === null ? null : Math.max(0, startsAt - now),
    };
  }

  /**
   * Whether the turn clock has to wait. Two players: while the other one is away. Solo: until the word list is in memory, while
   * the page is hidden, and after a turn nobody touched ran out.
   */
  const clockHeld = () => (state.role === 'solo' ? !words || hidden || idle : state.link.status !== 'connected' || state.gone);

  /** Runs the turn clock with `ms` left, or holds it at `ms`; null: no clock. */
  function runTurnClock(ms: number | null) {
    const hold = ms !== null && clockHeld();
    setClock({ turnEndsAt: ms === null || hold ? null : clock.now() + ms, heldMs: hold ? ms : null });
  }

  /** The guest's turn, as their host sees it. */
  const guestsTurn = () => state.role === 'host' && !!game && game.currentPlayer === state.opponent;

  /**
   * Host: this page slept through a part of the turn (a phone in the pocket). I was away for the guest, whose table waited, so
   * that time counts for neither of us: the clock goes on from where the ticker should have found it. Returns whether that was so.
   */
  function skipSleep(): boolean {
    const { turnEndsAt } = state.clock;
    if (state.role !== 'host' || turnEndsAt === null || clock.now() - tickAt < (woke ? SLOW_MS : SLEPT_MS)) return false;
    woke = true;
    runTurnClock(Math.max(0, turnEndsAt - tickAt));
    return true;
  }

  /** Holds or restarts the clock after something it waits for has changed. */
  function recheckClock() {
    skipSleep();
    const { turnEndsAt, heldMs } = state.clock;
    const held = clockHeld();
    if (turnEndsAt !== null && held) runTurnClock(Math.max(0, turnEndsAt - clock.now()));
    else if (heldMs !== null && !held) runTurnClock(heldMs);
  }

  const turnMs = (s: SessionInfo) => s.settings.timer.seconds * 1000;

  function armTurn() {
    const s = state.session;
    touched = idle = false;
    runTurnClock(!game || game.ended || !s?.started || !s.settings.timer.enabled ? null : turnMs(s));
  }

  /** The player did something on the table: a solo clock that ran out on an untouched turn starts again. */
  function touch() {
    touched = true;
    if (!idle) return;
    idle = false;
    recheckClock();
  }

  // One ticker for the whole app, alive only while a clock runs. The views draw the seconds themselves, so it sleeps until there is
  // something to do: the countdown, and the last second of a turn (the buzzer, the deadline, and the wait for a guest's last word).
  function syncTicker() {
    const { turnEndsAt, startsAt } = state.clock;
    const due = startsAt ?? turnEndsAt;
    if (due === tickFor && (due === null || tickTimer !== null)) return;
    if (tickTimer !== null) clock.clearTimeout(tickTimer);
    tickTimer = null;
    tickFor = due;
    tickAt = Infinity;
    if (due === null) return;
    const last = due - clock.now() - 1000;
    const wait = startsAt !== null ? TICK_MS : woke ? TICK_FAST_MS : Math.min(TICK_MAX_MS, Math.max(TICK_FAST_MS, last));
    tickAt = clock.now() + wait;
    tickTimer = clock.setTimeout(tick, wait);
  }

  function tick() {
    tickTimer = null;
    if (clock.now() - tickAt < SLEPT_MS) woke = false;
    const { startsAt } = state.clock;
    if (isAuthority() && game && startsAt !== null && clock.now() >= startsAt) {
      setClock({ startsAt: null });
      // The first move is an advantage: the draw is made only now, so nothing before Go can hint at it.
      game = { ...game, currentPlayer: game.players[deps.random() < 0.5 ? 0 : 1] };
      commit({ started: true });
    } else {
      if (skipSleep()) commit(); // the guest's own copy of the clock ran on
      playAtBuzzer();
      expireTurn();
    }
    syncTicker();
  }

  /** ms left on the clock of my own turn; Infinity when it is not my turn or no clock runs. */
  const myTurnLeft = () => (state.clock.turnEndsAt === null || !myTurn() ? Infinity : state.clock.turnEndsAt - clock.now());

  /**
   * My clock is about to reach zero: a finished word on the board that the dictionary knows is played, exactly as Play would. Any
   * other word loses the turn, also one finished after zero. A clock only runs while the other player is there, so the word can go
   * out.
   */
  function playAtBuzzer() {
    const { placements, evaluation, unchecked, exchange, awaitingHost } = state.local;
    const left = myTurnLeft();
    if (left > BUZZER_MS || laidAt > clock.now() + left) return;
    if (!evaluation?.ok || unchecked || exchange.active || awaitingHost || placements === buzzed) return;
    buzzed = placements;
    if (state.ui.sheet === 'blank') setUi({ sheet: null, blankFor: null }); // one tile more would have been too late
    buzzing = true;
    actions.play();
    buzzing = false;
  }

  // ---- persistence ----

  function snapshot(): Snapshot | null {
    const { role, me, session } = state;
    if (!role || !me || !session) return null;
    const now = clock.now();
    return {
      schema: 4,
      savedAt: now,
      role,
      me,
      session,
      game: role === 'client' ? null : game,
      view: role === 'client' ? state.view : null,
      // A host that switched to Same Wi-Fi keeps the room code for switching back, but resumes the method in use.
      room,
      method: state.pair.method,
      turnMsLeft: state.clock.turnEndsAt === null ? state.clock.heldMs : Math.max(0, state.clock.turnEndsAt - now),
      placements: state.local.placements,
      rackOrder: state.local.rackOrder,
      page,
      since,
    };
  }

  function persistSoon() {
    if (persistTimer === null) persistTimer = clock.setTimeout(() => persistNow(), PERSIST_MS);
  }

  /**
   * Saves the session, unless another tab or window has saved a newer one. `kept` then gets that one, and a solo game on the table
   * goes on from there. `leaving`: the page may be closing.
   */
  function persistNow({ leaving = false, kept }: { leaving?: boolean; kept?: (stored: Snapshot) => void } = {}): Snapshot | null {
    if (persistTimer !== null) clock.clearTimeout(persistTimer);
    persistTimer = null;
    const snap = snapshot();
    if (!snap || !slotOf(snap)) return snap;
    deps.storage.save(snap, leaving).then(
      (stored) => {
        unsaved = false;
        if (!stored || stored === snap) return;
        kept?.(stored);
        if (!hidden && follow(stored)) toast('Played on elsewhere');
      },
      (e) => {
        log(`save failed: ${describe(e)}`);
        if (!unsaved) toast('Game not saved', 'bad');
        unsaved = true;
      },
    );
    return snap;
  }

  // ---- dictionaries ----

  function fetchDict(key: DictKey) {
    if (state.dicts[key].state !== 'ready') setDict(key, { state: 'downloading', progress: 0 });
    deps.dict.ensure(key, (progress) => setDict(key, { state: 'downloading', progress })).then(
      (list) => {
        setDict(key, { state: 'ready', words: list.size });
        if (key !== wordsKey) return;
        words = list;
        judgeLocal();
        recheckClock();
        judgeEarly();
        checkEndgame();
        if (readyOnLoad === key && state.me) {
          readyOnLoad = null;
          markReady(state.me);
        }
        if (rematchOnLoad === key && state.me) {
          rematchOnLoad = null;
          markRematch(state.me);
        }
      },
      (e) => {
        if (readyOnLoad === key) readyOnLoad = null;
        if (rematchOnLoad === key) rematchOnLoad = null;
        setDict(key, { state: 'error' });
        if (key === wordsKey) judgeEarly();
        log(`dictionary ${key}: ${describe(e)}`);
        toast('Dictionary download failed', 'bad');
      },
    );
  }

  /** Offline-first: fetches the chosen tile set's dictionary while online, so a later offline game has it. */
  function prefetchDict() {
    const key = dictKeyFor(state.prefs.language, state.prefs.ruVariant);
    if (state.dicts[key].state === 'missing' && state.diag.online) fetchDict(key);
  }

  /** Once per session (a client calls it on every state). A failed download is retried by a new session, coming back
   * online, or the Menu's download button. */
  function ensureSessionDict(settings: SessionSettings) {
    const key = dictKeyFor(settings.language, settings.ruVariant);
    if (key === wordsKey) return;
    wordsKey = key;
    words = null;
    fetchDict(key);
  }

  // ---- views (shared by authority and client) ----

  function evaluateLocal(): Evaluation | null {
    const v = state.view;
    const { placements } = state.local;
    if (!v || v.ended || !state.session?.started || !placements.length) return null;
    const resolved = resolvePlacements(v.rack, placements.map(toPlacement), v.language);
    if (!resolved.ok) return { ok: false, error: resolved.error };
    return evaluate(v.board, resolved.tiles, words, v.rules);
  }

  /** Re-judges the placements after they, the board, the turn or the dictionary changed. */
  function judgeLocal() {
    const evaluation = evaluateLocal();
    setLocal({ evaluation, unchecked: !!evaluation?.ok && !words });
  }

  /** A move error in words, with the state of this device's session dictionary. */
  const moveError = (error: MoveError, word?: string) => errorText(error, word, wordsKey ? state.dicts[wordsKey].state : undefined);

  /**
   * The local state for a new turn. My own word or exchange, a new game and the end clear it; otherwise the friend's turn (or a
   * turn that ran out) leaves the planned tiles where they are, unless a square was taken: half a word is worse than none.
   */
  function nextLocal(prev: GameView | null, view: GameView): AppState['local'] {
    const { local } = state;
    const next = emptyLocal(reconcileOrder(local.rackOrder, view.rack), local.rejects);
    const added = prev?.sessionId === view.sessionId ? view.history.slice(prev.history.length) : null;
    if (!added || view.ended || added.some((e) => e.player === state.me && e.type !== 'pass')) return next;
    const onRack = (id: string) => view.rack.some((t) => t.id === id);
    const free = local.placements.every((p) => view.board[p.y][p.x] === null);
    return {
      ...next,
      placements: free ? local.placements.filter((p) => onRack(p.tileId)) : [],
      selected: local.selected !== null && onRack(local.selected) ? local.selected : null,
    };
  }

  /** The friend's pass or exchange leaves no mark on the board, so it is said once. Only as it happens: never while catching up. */
  function noteTheirTurn(prev: GameView, view: GameView) {
    const added = view.history.slice(prev.history.length);
    const [e] = added;
    if (added.length !== 1 || e.player === state.me || view.ended) return;
    if (e.type === 'pass' && !e.timeout) toast(`${nameOf(e.player)} passed`);
    if (e.type === 'exchange') toast(`${nameOf(e.player)} swapped ${e.count} tile${e.count === 1 ? '' : 's'}`);
  }

  /** Shows a new view. `live` is false when it is the first one after the link came up. */
  function showView(view: GameView, live = true) {
    const prev = state.view;
    const newGame = prev?.sessionId !== view.sessionId;
    const newTurn = newGame || prev?.moveNumber !== view.moveNumber;
    set({
      view,
      local: newTurn ? nextLocal(prev, view) : { ...state.local, rackOrder: reconcileOrder(state.local.rackOrder, view.rack) },
      remoteDraft: newTurn ? null : state.remoteDraft,
    });
    if (newTurn) dropMoveToasts();
    if (newGame) setUi({ overDismissed: false, sheet: state.ui.sheet === 'over' ? null : state.ui.sheet });
    const target = state.ui.blankFor;
    const pickerValid = !!target && !newGame && !view.ended && view.board[target.y][target.x] === null && view.rack.some((t) => t.id === target.tileId);
    if (state.ui.sheet === 'blank' && !pickerValid) setUi({ sheet: null, blankFor: null });
    if (view.ended && overShownFor !== view.sessionId) {
      overShownFor = view.sessionId;
      if (!state.ui.overDismissed) setUi({ sheet: 'over' });
    }
    const timedOut = state.session?.lastTimeout;
    const timeoutKey = timedOut ? `${view.sessionId}:${timedOut.moveNumber}` : '';
    if (timedOut && timedOut.moveNumber === view.moveNumber - 1 && timeoutKey !== timeoutShownFor) {
      timeoutShownFor = timeoutKey;
      toast(timedOut.player === state.me ? "Time's up: turn passed" : `${nameOf(timedOut.player)} ran out of time`);
    }
    if (prev && !newGame && live) noteTheirTurn(prev, view);
    // A plan kept from the friend's turn becomes my draft now.
    if (newTurn && state.local.placements.length) placementsChanged();
    else judgeLocal();
  }

  // ---- authority ----

  /** After every authoritative change: bump rev, re-arm the turn clock, show, broadcast, persist, check the endgame. */
  function commit(patch: Partial<SessionInfo> = {}) {
    if (!game || !state.session || !state.me) return;
    const justEnded = !!game.ended && state.view?.sessionId === game.sessionId && !state.view.ended;
    const wins = justEnded ? tally(game) : null;
    const session: SessionInfo = { ...state.session, ...patch, ...(wins && { wins }), rev: state.session.rev + 1 };
    if (justEnded) recordBest(game);
    else if (!game.ended && state.newBest) set({ newBest: null });
    set({ session });
    const key = turnKey(game, session.started);
    const turned = key !== armedFor;
    if (turned) {
      armedFor = key;
      armTurn();
    }
    showView(toView(game, state.me));
    if (state.role === 'host' && state.opponent) {
      send({ t: 'state', v: PROTOCOL_VERSION, session, view: toView(game, state.opponent), clock: clockInfo() });
    }
    // A window left open plays on by itself: a turn that ran out, or was played at the buzzer, does not make this the latest game.
    if (turned && !buzzing && byHand(game.history.at(-1))) since = clock.now();
    if (turned) persistNow();
    else persistSoon();
    checkEndgame();
  }

  /** The series between friends: one more win for a single winner, nothing for a draw. */
  function tally(g: GameState): SessionInfo['wins'] | null {
    const winners = g.ended?.winners ?? [];
    if (state.role !== 'host' || winners.length !== 1) return null;
    const wins = state.session?.wins ?? {};
    return { ...wins, [winners[0]]: (wins[winners[0]] ?? 0) + 1 };
  }

  /** Solo: a game played to its end can set the record for its word list and minimum length (one given up on cannot). */
  function recordBest(g: GameState) {
    const s = state.session;
    if (state.role !== 'solo' || !s || !state.me || !g.ended || g.ended.reason === 'scoreless_turns') return;
    const key = `${dictKeyFor(s.settings.language, s.settings.ruVariant)}:${s.settings.minWordLength}`;
    const score = g.ended.finalScores[state.me];
    const known = { ...state.best, ...loadBest(deps.prefs) }; // another tab may have set one
    const previous = known[key] ?? null;
    if (score <= (previous ?? 0)) return;
    const best = { ...known, [key]: score };
    saveBest(deps.prefs, best);
    set({ best, newBest: { previous } });
  }

  /** Authority: passes the turn once its clock ran out, even when the ticker has not fired yet (throttled tab). */
  function expireTurn(): boolean {
    if (skipSleep()) commit();
    const end = state.clock.turnEndsAt; // null while held
    if (!game || game.ended || !state.session?.started || end === null || early?.game === game) return false;
    // The guest's clock runs behind mine by the time a message takes: a word of theirs may be on its way.
    if (clock.now() < end + (guestsTurn() ? LATE_MS : 0)) return false;
    if (state.role === 'solo' && !touched) {
      // Nobody is playing: the turn waits for the player instead of being passed, so an idle game never ends itself.
      idle = true;
      runTurnClock(turnMs(state.session));
      return false;
    }
    act(game.currentPlayer, { type: 'timeout' });
    return true;
  }

  function act(actor: PlayerId, action: Action): ApplyResult {
    if (!game || !state.session?.started) return { ok: false, error: 'not_your_turn' };
    // An action that arrives after the deadline loses the turn instead. Not a word of my own: it would be played at the buzzer
    // anyway, when a sleeping page kept the ticker from doing it in time.
    const mine = actor === state.me && action.type === 'move';
    if (action.type !== 'timeout' && !mine && expireTurn()) return { ok: false, error: 'not_your_turn' };
    const before = game;
    const result = applyAction(game, actor, action, words);
    if (!result.ok) return result;
    game = result.state;
    commit(action.type === 'timeout' ? { lastTimeout: { player: actor, moveNumber: before.moveNumber } } : {});
    return result;
  }

  function checkEndgame() {
    const g = game;
    const s = state.session;
    if (!g || !s || g.ended || g.bag.length > 0 || !words) return; // asked again when the words are in
    // checkStuck answers once per sessionId:moveNumber; repeated calls share that answer.
    deps.checkStuck(g, s.settings.ruVariant).then(
      (result) => {
        if (result === 'unavailable') log('endgame check unavailable');
        if (result !== 'stuck' || game !== g) return;
        game = endNoMoves(g);
        commit();
      },
      (e) => log(`endgame check failed: ${describe(e)}`),
    );
  }

  function beginAuthority(role: 'solo' | 'host') {
    const p = state.prefs;
    const players = role === 'solo' ? ['p1'] : ['host', 'client'];
    const settings: SessionSettings = { language: p.language, ruVariant: p.ruVariant, minWordLength: p.minWordLength, timer: { ...p.timer } };
    const id = newId();
    game = newGame({ sessionId: id, players, language: settings.language, rules: { minWordLength: settings.minWordLength }, rng: deps.random });
    const names: Record<PlayerId, string> = role === 'solo' ? { p1: displayName('You') } : { host: displayName('Host'), client: 'Guest' };
    set({
      role,
      me: players[0],
      opponent: role === 'host' ? 'client' : null,
      session: { id, settings, names, ready: flags(players, role === 'solo'), started: role === 'solo', rematch: flags(players, false), rev: 0, lastTimeout: null },
    });
    ensureSessionDict(settings);
    commit();
  }

  function markReady(player: PlayerId) {
    const s = state.session;
    if (!s || s.started || s.ready[player]) return;
    // The host judges every word, so its own Ready waits for the session dictionary (the gate disables the button).
    if (state.role === 'host' && player === state.me && !words) return;
    const ready = { ...s.ready, [player]: true };
    if (Object.values(ready).every(Boolean)) {
      setClock({ startsAt: clock.now() + COUNTDOWN_MS });
      link?.seatOpen?.(false); // from here on the seat is the friend's
    }
    commit({ ready });
  }

  function markRematch(player: PlayerId) {
    const s = state.session;
    const me = state.me;
    if (!game?.ended || !s || !me || s.rematch[player]) return;
    const rematch = { ...s.rematch, [player]: true };
    // The authority judges every word of the next game, so its own mark counts only with the session dictionary in memory (a
    // changed tile set downloads one, a resumed session loads one). Until then the mark is held and lands once it is in.
    if (!words && rematch[me]) {
      rematchOnLoad = wordsKey;
      rematch[me] = false;
      if (player === me) return;
    }
    if (!everyone(game.players, rematch)) return commit({ rematch });
    // Everyone agreed: same players, the session's (possibly changed) settings, a new session id, no ready gate.
    const id = newId();
    const { language, minWordLength } = s.settings;
    const { players, history } = game;
    // Whoever did not start the last game starts this one.
    const lastStarter = history[0]?.player ?? players[0];
    const currentPlayer = players.find((p) => p !== lastStarter) ?? players[0];
    game = { ...newGame({ sessionId: id, players, language, rules: { minWordLength }, rng: deps.random }), currentPlayer };
    commit({ id, ready: flags(game.players, true), started: true, rematch: flags(game.players, false), lastTimeout: null });
  }

  function newId() {
    return Array.from({ length: 12 }, () => Math.floor(deps.random() * 36).toString(36)).join('');
  }

  // ---- link ----

  function send(msg: WireMessage) {
    if (!link || state.link.status !== 'connected') return;
    try {
      link.send(msg);
    } catch (e) {
      log(`send failed: ${describe(e)}`);
    }
  }

  function attach(next: Link) {
    link = next;
    set({ gone: false });
    const gen = linkGen;
    next.onStatus((status, detail) => {
      if (gen === linkGen) onLinkStatus(status, detail);
    });
    next.onMessage((msg) => {
      if (gen !== linkGen) return;
      try {
        onMessage(msg);
      } catch (e) {
        log(`bad message: ${describe(e)}`);
      }
    });
    // The room takes any guest until the countdown; from then on the seat is the friend's.
    if (state.role === 'host' && state.session) next.seatOpen?.(!state.session.started);
    onLinkStatus(next.status, null);
  }

  /** Tells the other player I am leaving on purpose. The link closes a moment later, once the message is out. */
  function sayBye() {
    const old = link;
    if (!old || state.link.status !== 'connected') return;
    send({ t: 'bye' });
    link = null; // closeLink detaches its callbacks but must not close it yet
    clock.setTimeout(() => old.close(), BYE_MS);
  }

  function closeLink() {
    linkGen++;
    const old = link;
    link = null;
    acceptManualAnswer = null;
    old?.close();
    onLinkStatus('idle', null);
  }

  function onLinkStatus(status: LinkStatus, detail: string | null) {
    const was = state.link.status;
    if (status === was && detail === state.link.detail) return;
    set({ link: { status, detail } });
    if (status === 'connected') {
      set({ gone: false });
      dropToast(leftToast);
      buzzed = null; // a word sent at the buzzer may have been lost with the old link
      if (state.role === 'client') {
        resync = true;
        return sendHello();
      }
      setPair({ awaitingAnswer: false, error: null });
      set({ screen: 'game' });
      recheckClock();
      commit();
      return sendDraft();
    }
    if (was === 'connected') {
      // An intent may have been lost with the link: let the player act again.
      setLocal({ awaitingHost: false });
      set({ remoteDraft: null });
      holdForFriend();
      if (state.clock.startsAt !== null) cancelStart();
      // The friend left the lobby on purpose: a fresh link shows the same room (or a new offer) to the next guest. Without a
      // link this is our own closeLink.
      if (link && state.gone && state.role === 'host' && !state.session?.started) return openHostLink(state.pair.method);
    }
    if (status === 'failed') setPair({ error: detail ?? 'Connection failed' });
  }

  /** Two players: the clock stops while the friend is away. A client's own copy stops too, until the host's next state. */
  function holdForFriend() {
    if (state.clock.turnEndsAt === null) return;
    recheckClock();
    persistSoon();
  }

  /** Before the start, without the friend: no countdown, and both players confirm again. */
  function cancelStart() {
    const s = state.session;
    if (!s || s.started) return;
    const ready = flags(Object.keys(s.ready), false);
    readyOnLoad = null;
    setClock({ startsAt: null });
    link?.seatOpen?.(true);
    if (isAuthority()) commit({ ready });
    else set({ session: { ...s, ready } }); // the host's next state says the same
  }

  /** The other player left on purpose. The game stays saved and the room open: they may still come back to it. */
  function onBye() {
    if (state.gone) return;
    set({ gone: true });
    const s = state.session;
    if (!s || state.view?.ended) return;
    if (s.started) {
      holdForFriend();
      leftToast = toast(`${nameOf(state.opponent ?? '')} left`);
      return;
    }
    cancelStart();
    if (state.role !== 'host') return; // the gate says it, with the way home
    set({ screen: 'pair' });
    leftToast = toast(`${nameOf(state.opponent ?? '')} left`);
  }

  function pairFailed(text: string, e: unknown) {
    setPair({ error: text });
    log(`${text}: ${describe(e)}`);
  }

  function openHostLink(method: 'relay' | 'manual') {
    closeLink();
    const relay = deps.net.relay;
    // A session that has its room keeps it without internet too: the link comes up by itself later, and the friend waits there.
    if (method === 'relay' && relay && (state.diag.online || room)) {
      room ??= deps.net.newRoomCode();
      setPair({ method, room, joinUrl: deps.net.joinUrl(room), offerCode: null, answerCode: null, awaitingAnswer: false, error: null });
      persistSoon(); // a reload offers the same room
      attach(relay(room, 'host', log));
      return;
    }
    setPair({ method: 'manual', room: null, joinUrl: null, offerCode: null, answerCode: null, awaitingAnswer: true, error: null });
    persistSoon();
    const gen = linkGen;
    deps.net.manualHost(log).then(
      (m) => {
        if (gen !== linkGen) return m.close();
        acceptManualAnswer = (code) => m.acceptAnswer(code);
        setPair({ offerCode: m.offerCode });
        attach(m);
      },
      (e) => {
        if (gen === linkGen) pairFailed('Could not create a code', e);
      },
    );
  }

  function openClientRelay(code: string) {
    closeLink();
    if (!deps.net.relay) return setPair({ method: 'relay', room: code, error: 'Room codes are not available here' });
    setPair({ method: 'relay', room: code, joinUrl: null, offerCode: null, answerCode: null, awaitingAnswer: false, error: null });
    deps.env.showRoom(code);
    // A link opened from outside may lead to a room this device already has a place in. The saves say so in some ten milliseconds;
    // until then nobody knocks: the relay keeps the guest's seat for the first device that asks for it.
    const gen = linkGen;
    const knock = () => gen === linkGen && deps.net.relay && attach(deps.net.relay(code, 'client', log));
    if (loaded) knock();
    else void savesRead().then(knock);
  }

  function openClientManual(offerCode: string) {
    closeLink();
    setPair({ method: 'manual', room: null, joinUrl: null, offerCode, answerCode: null, awaitingAnswer: false, error: null });
    const gen = linkGen;
    deps.net.manualClient(offerCode, log).then(
      (m) => {
        if (gen !== linkGen) return m.close();
        setPair({ answerCode: m.answerCode });
        attach(m);
      },
      (e) => {
        if (gen !== linkGen) return;
        setPair({ offerCode: null });
        pairFailed('Code not recognised', e);
      },
    );
  }

  /** Manual client without a working link: the pair screen asks for the host's new code. */
  function needOffer() {
    setPair({ method: 'manual', offerCode: null, answerCode: null, error: null });
  }

  function sendHello() {
    send({ t: 'hello', v: PROTOCOL_VERSION, name: displayName('Guest'), sessionId: state.session?.id ?? null });
  }

  function versionMismatch(v: unknown) {
    log(`protocol ${String(v)} != ${PROTOCOL_VERSION}`);
    toast('Update both devices', 'bad');
  }

  function onMessage(msg: WireMessage) {
    if (state.role === 'host') {
      switch (msg.t) {
        case 'hello': {
          const s = state.session;
          if (msg.v !== PROTOCOL_VERSION) return versionMismatch(msg.v);
          if (!s || !state.opponent) return;
          const name = (typeof msg.name === 'string' ? msg.name : '').trim().slice(0, NAME_MAX) || 'Guest';
          // Somebody new in the seat (a guest who was here before names the session) has not agreed to anything yet.
          const ready = s.started || msg.sessionId === s.id ? s.ready : { ...s.ready, [state.opponent]: false };
          return commit({ names: { ...s.names, [state.opponent]: name }, ready });
        }
        case 'intent':
          return onIntent(msg.intent);
        case 'draft':
          return onDraft(msg.tiles, msg.moveNumber);
        case 'bye':
          return onBye();
      }
      return;
    }
    switch (msg.t) {
      case 'state': {
        if (msg.v !== PROTOCOL_VERSION) return versionMismatch(msg.v);
        const now = clock.now();
        const { turnMsLeft, startMsLeft } = msg.clock;
        set({
          session: msg.session,
          screen: 'game',
          clock: { turnEndsAt: turnMsLeft === null ? null : now + turnMsLeft, startsAt: startMsLeft === null ? null : now + startMsLeft, heldMs: null },
        });
        const first = resync;
        resync = false;
        const prev = state.view;
        if (prev && msg.view.moveNumber > prev.moveNumber && byHand(msg.view.history.at(-1))) since = now;
        showView(msg.view, !first);
        // Back in the game I had to leave for the host's new code: with my tiles where they were.
        const { friend } = saved;
        if (!prev && friend?.role === 'client' && friend.session.id === msg.session.id) restoreLocal(friend);
        if (first) sendDraft(); // the host forgot my ghost tiles with the old link
        ensureSessionDict(msg.session.settings);
        return persistSoon();
      }
      case 'reject':
        if (msg.moveNumber !== state.view?.moveNumber) return;
        setLocal({ awaitingHost: false, rejects: state.local.rejects + 1 });
        return moveToast(errorText(msg.error, msg.word));
      case 'draft':
        return onDraft(msg.tiles, msg.moveNumber);
      case 'bye':
        return onBye();
    }
  }

  function onIntent(intent: ClientIntent) {
    const opponent = state.opponent;
    if (!opponent || !game) return;
    if (intent.type === 'ready' || intent.type === 'rematch') {
      // Consent given for rules that changed since (the guest gets the new rules in the broadcast it is about to receive), or
      // for a rev this host never issued. An omitted rev (an older build) counts.
      const { rev, rules } = intent;
      const issued = typeof rev === 'number' && Number.isSafeInteger(rev) && rev >= rulesRev && rev <= (state.session?.rev ?? 0);
      if (rev !== undefined && !issued) return log(`ignored ${intent.type} for rev ${String(rev)}`);
      // Revs are re-issued after a restart that lost the last save, so the rules shown must match too, exactly as the guest
      // echoes them (never clamped: the game enforces the stored values). Omitted rules count.
      const current = state.session?.settings;
      if (rules !== undefined && !(isSettings(rules) && current && sameRules(rules, current))) {
        return log(`ignored ${intent.type} for other rules`);
      }
      return intent.type === 'ready' ? markReady(opponent) : markRematch(opponent);
    }
    if (intent.type !== 'action') return;
    // Only intents for the current move count, so a repeated or late intent is a no-op.
    if (intent.moveNumber !== game.moveNumber || !REMOTE_ACTIONS.has(intent.action?.type)) {
      return log(`ignored ${intent.action?.type} for move ${intent.moveNumber}`);
    }
    // A late action is rejected for its own move number: the client already got the timed-out state and ignores it.
    const moveNumber = game.moveNumber;
    const result = act(opponent, intent.action);
    if (result.ok) return;
    if (result.error === 'no_dictionary' && wordsKey && state.dicts[wordsKey].state === 'ready' && !early?.last) {
      const held = game;
      if (early?.game !== held) clock.setTimeout(() => early?.game === held && judgeEarly(), EARLY_MS);
      early = { intent, game, last: false };
    } else send({ t: 'reject', error: result.error, word: result.word, moveNumber });
  }

  /**
   * The list is on this device but was still being read when a word of the guest's came: it is judged when that is done, or refused
   * after EARLY_MS. Not in a window that has lost its seat: the guest plays on in the other one.
   */
  function judgeEarly() {
    if (early && early.game === game && !takenOver()) {
      early.last = true;
      onIntent(early.intent);
    }
    early = null;
  }

  function onDraft(tiles: unknown, moveNumber: number) {
    const v = state.view;
    if (!v || moveNumber !== v.moveNumber || v.currentPlayer !== state.opponent) return;
    const draft = sanitizeDraft(tiles);
    set({ remoteDraft: draft.length ? draft : null });
  }

  // ---- local interaction ----

  function placementsChanged() {
    judgeLocal();
    dropMoveToasts();
    persistSoon();
    if (!state.opponent || !myTurn()) return;
    if (draftTimer !== null) clock.clearTimeout(draftTimer);
    draftTimer = clock.setTimeout(() => {
      draftTimer = null;
      const v = state.view;
      if (v && myTurn()) send({ t: 'draft', tiles: state.local.placements.map(toDraft), moveNumber: v.moveNumber });
    }, DRAFT_MS);
  }

  /** After a reconnect the other side has no ghost tiles of mine: it gets them once more. */
  function sendDraft() {
    if (state.opponent && state.local.placements.length) placementsChanged();
  }

  function submit(action: PlayerAction) {
    const v = state.view;
    if (!v || !state.me || state.local.awaitingHost) return;
    if (!myTurn()) return moveToast(ERROR_TEXT[v.ended ? 'game_over' : 'not_your_turn']);
    if (state.role === 'client') {
      if (state.link.status !== 'connected') return moveToast('Not connected');
      send({ t: 'intent', intent: { type: 'action', moveNumber: v.moveNumber, action } });
      return setLocal({ awaitingHost: true });
    }
    const result = act(state.me, action);
    // A changed move number means the turn timed out; the timeout toast says so.
    if (!result.ok && state.view?.moveNumber === v.moveNumber) moveToast(moveError(result.error, result.word));
  }

  /** Offers `snap` on Home when it holds a game to go back to. The other kind stays as it is. */
  function showSaved(kind: SavedKind, snap: Snapshot | null) {
    const entry = snap && savedGame(snap, clock.now());
    saved[kind] = entry ? snap : null;
    set({ saved: { ...state.saved, [kind]: entry } });
  }

  const clearSlot = (slot: SavedSlot, session: string | undefined) => deps.storage.clear(slot, session).catch((e) => log(`clear failed: ${describe(e)}`));

  /**
   * Drops the session (link, timers, game), saved in its own slot on the way out. An invite nobody played on is dropped. `next`: the
   * room the coming session shows as a guest; one the address names already stays there, and with it the mark of its history entry.
   */
  function endSession({ bye = true, next = null }: { bye?: boolean; next?: string | null } = {}) {
    const last = snapshot();
    const slot = last && slotOf(last);
    if (slot === 'invite') {
      // Open in another tab by now: the invite lives on there.
      if (!takenOver()) clearSlot(slot, last?.session.id);
    } else if (slot) {
      // Another tab is further: that is the game to go back to.
      const snap = persistNow({ kept: (stored) => state.role === null && showSaved(slot, stored) });
      showSaved(slot, snap);
    }
    if (bye) sayBye();
    closeLink();
    if (next === null || deps.net.roomFromLocation() !== next) deps.env.showRoom(null);
    for (const t of [persistTimer, draftTimer]) if (t !== null) clock.clearTimeout(t);
    persistTimer = draftTimer = null;
    game = null;
    words = null;
    wordsKey = null;
    room = null;
    rulesRev = 0;
    readyOnLoad = rematchOnLoad = null;
    touched = idle = resync = false;
    since = clock.now();
    // What was said about this game means nothing on Home or in the next one.
    moveToasts.clear();
    if (toastTimer !== null) clock.clearTimeout(toastTimer);
    toastTimer = null;
    armedFor = overShownFor = timeoutShownFor = '';
    set({
      role: null,
      me: null,
      opponent: null,
      session: null,
      view: null,
      local: emptyLocal(),
      remoteDraft: null,
      clock: { turnEndsAt: null, startsAt: null, heldMs: null },
      link: { status: 'idle', detail: null },
      gone: false,
      newBest: null,
      pair: idlePair(relayAvailable()),
      ui: { sheet: null, blankFor: null, overDismissed: false, toasts: [] },
    });
  }

  /** The tiles I had laid down and my rack's order, where they still fit the game on the table. */
  function restoreLocal({ placements = [], rackOrder = [] }: Snapshot) {
    const v = state.view;
    if (!v || v.ended) return;
    const fits = placements.every((p) => v.board[p.y]?.[p.x] === null && v.rack.some((t) => t.id === p.tileId));
    setLocal({ placements: fits ? placements : [], rackOrder: reconcileOrder(rackOrder, v.rack) });
    judgeLocal();
  }

  /** Another tab of mine sits in the host's seat now, and may have played on. */
  const takenOver = () => state.role === 'host' && state.link.detail === TAKEN;

  /** The host's seat back from another tab: with the game as that one left it, or the friend would be taken back with this one. */
  function takeBack() {
    const gen = linkGen;
    const open = () => openHostLink(state.pair.method);
    deps.storage.load().then(
      ({ friend, invite }) => {
        if (gen !== linkGen) return;
        const theirs = [friend, invite].find((s) => s?.role === 'host' && s.room === room);
        if (theirs && theirs.page !== page) restore(theirs);
        else open();
      },
      () => gen === linkGen && open(),
    );
  }

  /** A solo game open in two tabs: the one looked at again goes on from the last turn played, whichever tab that was in. */
  function followSolo() {
    const seen = game;
    if (unsaved || !seen) return;
    deps.storage.load().then(({ solo }) => game === seen && solo && follow(solo), () => undefined);
  }

  /** Takes over my solo game as another tab or window has saved it, when somebody played on there (a turn that ran out is no reason). */
  function follow(theirs: Snapshot): boolean {
    const mine = snapshot();
    if (mine?.role !== 'solo' || theirs.session.id !== mine.session.id) return false;
    if (!outranks(theirs, mine) || playedAt(theirs) === playedAt(mine)) return false;
    restore(theirs);
    return true;
  }

  /** Puts a saved session back on the table (or, not started yet, on the pair screen) and looks for the friend again. */
  function restore(snap: Snapshot) {
    // At most a newcomer's knock at the same room ends here, so nobody is told.
    endSession({ bye: false, next: snap.role === 'client' ? snap.room : null });
    const { role, me, session } = snap;
    room = snap.room;
    if (session.lastTimeout) timeoutShownFor = `${session.id}:${session.lastTimeout.moveNumber}`;
    ensureSessionDict(session.settings);
    if (role === 'client') {
      // Without a room, playing on takes the host's new code; the results of a finished game are shown first.
      const stay = !!room || !!snap.view?.ended;
      set({ role, me, opponent: 'host', session, screen: stay ? 'game' : 'pair' });
      if (snap.view) showView(snap.view);
      restoreLocal(snap);
      runTurnClock(session.settings.timer.enabled && !snap.view?.ended ? snap.turnMsLeft : null); // held until the host answers
      if (room) openClientRelay(room);
      else needOffer();
      return;
    }
    if (!snap.game) return;
    // A migrated save can arrive past the scoreless limit: end it here, so the game-over sheet shows the result.
    game = endIfScoreless(snap.game);
    const isHost = role === 'host';
    // A ready countdown does not survive a reload, so both players confirm again.
    const s = isHost && !session.started ? { ...session, ready: flags(game.players, false) } : session;
    // An unstarted host game waits on the pair screen, so the invite (room code or offer) can be shared again.
    set({ role, me, opponent: isHost ? 'client' : null, session: s, screen: isHost && !s.started ? 'pair' : 'game' });
    armedFor = turnKey(game, s.started);
    const full = s.started && !game.ended && s.settings.timer.enabled ? turnMs(s) : null;
    runTurnClock(full === null ? null : (snap.turnMsLeft ?? full));
    commit();
    restoreLocal(snap);
    if (!isHost) return;
    openHostLink(room ? (snap.method ?? 'relay') : 'manual');
    if (state.pair.method === 'manual' && !game.ended) set({ screen: 'pair' });
  }

  // ---- actions ----

  const actions: AppActions = {
    setPrefs(patch) {
      const before = state.prefs.name;
      const prefs = sanitizePrefs({ ...state.prefs, ...patch });
      savePrefs(deps.prefs, prefs);
      set({ prefs });
      prefetchDict();
      const { session, me } = state;
      if (prefs.name === before || !session || !me) return;
      if (state.role === 'client') sendHello();
      else commit({ names: { ...session.names, [me]: displayName(me === 'p1' ? 'You' : 'Host') } });
    },

    startSolo() {
      if (!loaded) return onceLoaded('solo', () => actions.startSolo());
      endSession();
      beginAuthority('solo');
      set({ screen: 'game' });
    },

    host(method) {
      if (!loaded) return onceLoaded('friend', () => actions.host(method));
      endSession();
      beginAuthority('host');
      set({ screen: 'pair' });
      openHostLink(method ?? (relayAvailable() ? 'relay' : 'manual'));
    },

    join(input) {
      const text = input.trim();
      if (!text) return;
      const code = deps.net.normalizeRoomCode(text);
      if (!code && /^https?:\/\//i.test(text)) return toast('No room in that link', 'bad');
      // My own invite: I am in that room already. Only the link's address has to go, or a reload would knock as a guest.
      if (state.role === 'host' && code !== null && code === room) {
        deps.env.showRoom(null);
        return emit();
      }
      // The room of my game with a friend: back to that game, whichever side of it I was on.
      if (state.role === null && code !== null && saved.friend?.room === code) return actions.resume('friend');
      // The link of the room I am already in only joins it again: that is not leaving.
      endSession({ bye: !(state.role === 'client' && code !== null && code === room), next: code });
      if (code !== null && saved.friend?.room === code) return restore(saved.friend);
      set({ role: 'client', me: 'client', opponent: 'host', screen: 'pair' });
      room = code;
      if (code) openClientRelay(code);
      else openClientManual(text);
    },

    acceptAnswer(code) {
      const accept = acceptManualAnswer;
      if (!accept) return;
      const gen = linkGen;
      accept(code.trim()).then(
        () => {
          if (gen === linkGen) setPair({ awaitingAnswer: false, error: null });
        },
        (e) => {
          if (gen === linkGen) pairFailed('Reply code not recognised', e);
        },
      );
    },

    setPairMethod(method) {
      if (state.role === 'host') {
        if (method !== state.pair.method) openHostLink(method);
      } else {
        setPair({ method, error: null });
      }
    },

    renewOffer() {
      if (state.role === 'host' && state.pair.awaitingAnswer) openHostLink('manual');
    },

    accepts(input) {
      const text = input.trim();
      return deps.net.normalizeRoomCode(text) ? 'room' : deps.net.codeType(text);
    },

    showInvite() {
      if (state.role === 'host' && state.session && !state.session.started) set({ screen: 'pair' });
    },

    showTable() {
      if (state.session?.started) set({ screen: 'game' });
    },

    resume(kind) {
      const mine = saved[kind];
      if (!mine) return;
      const go = (snap: Snapshot) => {
        if (state.role === null) restore(snap);
      };
      // Read afresh: the game may have gone on in another tab since this one saw it.
      deps.storage.load().then(
        (slots) => {
          // What this tab knows was read or saved there, so what is there now is as new; only a save that failed is not in it.
          go((!unsaved && slots[kind]) || mine);
        },
        () => go(mine),
      );
    },

    discardSaved(kind) {
      clearSlot(kind, saved[kind]?.session.id);
      showSaved(kind, null);
    },

    leave() {
      endSession();
      set({ screen: 'home' });
    },

    selectTile(tileId) {
      touch();
      if (tileId === null || state.view?.rack.some((t) => t.id === tileId)) setLocal({ selected: tileId });
    },

    place(tileId, x, y, letter) {
      touch();
      const v = state.view;
      if (!v || !canEdit()) return;
      const tile = v.rack.find((t) => t.id === tileId);
      // board[y][x] is undefined off the board and a Tile when taken.
      if (!tile || v.board[y]?.[x] !== null) return;
      if (tile.blank && !letter) return setUi({ sheet: 'blank', blankFor: { x, y, tileId } });
      const shown = tile.blank ? (letter ?? '').toUpperCase() : tile.letter;
      if (tile.blank && !alphabet(v.language).includes(shown)) return;
      const placement = { x, y, tileId, letter: shown, value: tile.value, ...(tile.blank ? { blank: true as const } : {}) };
      // My own pending tile on that cell goes back to the rack.
      const others = state.local.placements.filter((p) => p.tileId !== tileId && (p.x !== x || p.y !== y));
      setLocal({ placements: [...others, placement], selected: null });
      placementsChanged();
    },

    movePlacement(fromX, fromY, toX, toY) {
      touch();
      const v = state.view;
      const { placements } = state.local;
      const moving = placements.find((p) => p.x === fromX && p.y === fromY);
      const other = placements.find((p) => p.x === toX && p.y === toY);
      if (!v || !moving || moving === other || !canEdit() || v.board[toY]?.[toX] !== null) return;
      // Onto another of my pending tiles: the two trade cells.
      const moved = (p: LocalPlacement) =>
        p === moving ? { ...p, x: toX, y: toY } : p === other ? { ...p, x: fromX, y: fromY } : p;
      setLocal({ placements: placements.map(moved) });
      placementsChanged();
    },

    recallAt(x, y) {
      touch();
      if (!canEdit() || !state.local.placements.some((p) => p.x === x && p.y === y)) return;
      setLocal({ placements: state.local.placements.filter((p) => p.x !== x || p.y !== y) });
      placementsChanged();
    },

    recallAll() {
      touch();
      if (!canEdit() || !state.local.placements.length) return;
      setLocal({ placements: [] });
      placementsChanged();
    },

    shuffle() {
      touch();
      setLocal({ rackOrder: shuffle([...state.local.rackOrder], deps.random) });
      persistSoon();
    },

    reorderRack(tileId, toIndex) {
      touch();
      setLocal({ rackOrder: moveItem(state.local.rackOrder, tileId, toIndex) });
      persistSoon();
    },

    chooseBlank(letter) {
      const target = state.ui.blankFor;
      setUi({ sheet: null, blankFor: null });
      if (target && letter) actions.place(target.tileId, target.x, target.y, letter);
    },

    play() {
      if (!state.view) return;
      if (state.local.exchange.active) return actions.confirmExchange();
      const { placements, evaluation } = state.local;
      if (!placements.length) return toast(ERROR_TEXT.no_tiles);
      // Nobody can judge a word without the list: Play tries the failed download again (the toast then says it is loading).
      if (isAuthority() && !words && wordsKey && state.dicts[wordsKey].state === 'error') fetchDict(wordsKey);
      // The host is authoritative on words (its dictionary may differ from a stale local one), so a client sends anyway.
      const hostDecides = (e: MoveError) => state.role === 'client' && (e === 'invalid_word' || e === 'no_dictionary');
      if (evaluation && !evaluation.ok && !hostDecides(evaluation.error)) return moveToast(moveError(evaluation.error, evaluation.word));
      submit({ type: 'move', placements: placements.map(toPlacement) });
    },

    pass(moveNumber) {
      if (moveNumber !== undefined && moveNumber !== state.view?.moveNumber) return;
      submit({ type: 'pass' });
    },

    toggleExchange() {
      touch();
      const v = state.view;
      if (!v || state.local.awaitingHost) return;
      if (state.local.exchange.active) return setLocal({ exchange: { active: false, tileIds: [] } });
      if (!myTurn()) return toast(ERROR_TEXT.not_your_turn, 'bad');
      if (v.bagCount < 7) return toast(ERROR_TEXT.bag_too_small, 'bad');
      const hadPlacements = state.local.placements.length > 0;
      setLocal({ exchange: { active: true, tileIds: [] }, placements: [], selected: null });
      if (hadPlacements) placementsChanged();
    },

    toggleExchangeTile(tileId) {
      touch();
      const { active, tileIds } = state.local.exchange;
      if (!active || !state.view?.rack.some((t) => t.id === tileId)) return;
      setLocal({ exchange: { active, tileIds: tileIds.includes(tileId) ? tileIds.filter((id) => id !== tileId) : [...tileIds, tileId] } });
    },

    confirmExchange() {
      const { active, tileIds } = state.local.exchange;
      if (!active) return;
      if (!tileIds.length) return toast('Pick tiles to swap');
      submit({ type: 'exchange', tileIds });
    },

    setSessionSettings(patch) {
      const s = state.session;
      const me = state.me;
      if (!game || !s || !me) return;
      const beforeStart = state.role === 'host' && !s.started && state.clock.startsAt === null && !game.ended && game.moveNumber === 0;
      const afterEnd = isAuthority() && !!game.ended && !everyone(game.players, s.rematch);
      if (!beforeStart && !afterEnd) return;
      const prev = s.settings;
      const settings = sanitizeSettings({ ...prev, ...patch, timer: { ...prev.timer, ...patch.timer } });
      if (sameRules(settings, prev)) return;
      const changed = { language: settings.language !== prev.language, minWordLength: settings.minWordLength !== prev.minWordLength };

      const prefs = sanitizePrefs({ ...state.prefs, ...settings });
      savePrefs(deps.prefs, prefs);
      set({ prefs });
      ensureSessionDict(settings);
      readyOnLoad = null;
      rematchOnLoad = null;
      if (beforeStart) {
        // Nothing is played yet: a new tile set needs a new bag (same session id, move 0); a new minimum only patches the
        // rules; the timer applies when the countdown ends.
        if (changed.language) {
          game = newGame({ sessionId: s.id, players: game.players, language: settings.language, rules: { minWordLength: settings.minWordLength }, rng: deps.random });
          setLocal({ selected: null });
        } else if (changed.minWordLength) {
          game = { ...game, rules: { ...game.rules, minWordLength: settings.minWordLength } };
        }
        commit({ settings, ready: flags(game.players, false) });
      } else {
        // Between games: the next game is built from these settings; the other player agrees again through Rematch.
        commit({ settings, rematch: Object.fromEntries(game.players.map((p) => [p, p === me && s.rematch[p]])) });
      }
      rulesRev = state.session?.rev ?? 0;
    },

    ready(shown) {
      if (state.role === 'host' && state.me) {
        // A stored dictionary is still loading into memory: Ready lands once it is in.
        if (!words && wordsKey && state.dicts[wordsKey].state === 'ready') readyOnLoad = wordsKey;
        markReady(state.me);
      } else if (state.role === 'client') {
        send({ t: 'intent', intent: { type: 'ready', rev: shown?.rev ?? state.session?.rev, rules: shown?.settings ?? state.session?.settings } });
      }
    },

    rematch(shown) {
      if (isAuthority() && state.me) markRematch(state.me);
      else if (state.role === 'client') {
        send({ t: 'intent', intent: { type: 'rematch', rev: shown?.rev ?? state.session?.rev, rules: shown?.settings ?? state.session?.settings } });
      }
    },

    reconnect() {
      if (state.role === 'host') {
        if (takenOver()) return takeBack();
        // Nobody is there yet: the friend may still need the code, and may be scanning this very one (a new one would end that).
        const alone = state.link.status === 'waiting';
        const manual = state.pair.method === 'manual';
        if (!alone || !manual) openHostLink(state.pair.method);
        // Without internet the pair screen says so and has the other way (Same Wi-Fi); once linked, the game is back by itself.
        if (alone || manual || !state.diag.online) set({ screen: 'pair' });
      } else if (state.role === 'client') {
        if (room) {
          openClientRelay(room);
          if (!state.diag.online) set({ screen: 'pair' });
          return;
        }
        closeLink();
        set({ screen: 'pair' });
        needOffer();
      }
    },

    openSheet(sheet) {
      touch();
      setUi({ sheet });
    },

    closeSheet() {
      setUi({ sheet: null, blankFor: null, overDismissed: state.ui.overDismissed || state.ui.sheet === 'over' });
    },

    dismissOver() {
      setUi({ sheet: state.ui.sheet === 'over' ? null : state.ui.sheet, overDismissed: true });
    },

    dismissToast(id) {
      dropToast(id);
    },

    downloadDict(key) {
      fetchDict(key);
    },

    applyUpdate() {
      deps.sw.applyUpdate();
    },

    copy(text) {
      deps.env.copy(text).then(
        () => toast('Copied', 'good'),
        () => toast('Copy failed', 'bad'),
      );
    },
  };

  // ---- boot ----

  deps.sw.register(() => set({ diag: { ...state.diag, updateReady: true } }));
  deps.env.onOnlineChange((isOnline) => {
    set({ diag: { ...state.diag, online: isOnline } });
    setPair({ relayAvailable: relayAvailable() });
    if (isOnline && wordsKey && state.dicts[wordsKey].state === 'error') fetchDict(wordsKey);
    prefetchDict();
  });
  deps.env.onHide(() => {
    hidden = true;
    if (state.role === 'solo') recheckClock();
    persistNow({ leaving: true });
  });
  deps.env.onShow(() => {
    hidden = false;
    // Another tab may have changed the settings or set a record.
    set({ prefs: loadPrefs(deps.prefs, state.prefs), best: { ...state.best, ...loadBest(deps.prefs) } });
    prefetchDict();
    if (state.role === 'solo') {
      recheckClock();
      followSolo();
    }
    // Home offers what the saves hold by now, and the lobby asks about it: another tab may have played on. (Not when mine did not
    // land: it is the newer one.)
    if (!state.session?.started && loaded && !unsaved) {
      deps.storage.load().then(({ solo, friend }) => {
        if (state.session?.started) return;
        showSaved('solo', solo);
        showSaved('friend', friend);
      }, () => undefined);
    }
  });
  deps.dict.status().then(
    (status) => {
      // Keys already touched by a download keep their live state.
      const entry = (k: DictKey): AppState['dicts'][DictKey] =>
        state.dicts[k].state !== 'unknown' ? state.dicts[k] : status[k]?.ready ? { state: 'ready', words: status[k].words } : { state: 'missing' };
      set({ dicts: { en: entry('en'), ru: entry('ru'), 'ru-strict': entry('ru-strict') } });
      prefetchDict();
    },
    (e) => log(`dictionary status failed: ${describe(e)}`),
  );
  const reading = deps.storage.load().then(
    ({ solo, friend, invite }) => {
      loaded = true;
      if (solo && !state.saved.solo) showSaved('solo', solo);
      if (friend && !state.saved.friend) showSaved('friend', friend);
      // Its game has started, or nobody came. One that is older than my game with a friend may still be open in another tab, so it
      // stays for its own link, but this page does not begin with it.
      const recent = !!invite && clock.now() - invite.savedAt < ROOM_MS && !inviteOf(invite, friend);
      const fresh = recent && invite.savedAt > (friend?.savedAt ?? 0);
      if (invite && !recent) clearSlot('invite', invite.session.id);
      // Opened with the link of a room I already have a place in (my own invite, a guest's reload): that game, not a newcomer. A
      // host never keeps the room in the address, so after a reload it is the guest's, whatever its host in another tab has saved.
      const known =
        state.role === 'client' && !state.session && room
          ? [recent ? invite : null, saved.friend].find((s) => s?.room === room && !(deps.env.returning && s.role === 'host'))
          : null;
      if (known) return restore(known);
      if (state.role) return; // a join link, or a game begun meanwhile
      const { launch } = deps.env;
      if (launch === 'solo') {
        if (invite && fresh) clearSlot('invite', invite.session.id); // playing alone instead
        if (saved.solo) restore(saved.solo);
        else actions.startSolo();
      } else if (invite && fresh) {
        restore(invite); // the friend may be on the way: same room, same code
      } else if (launch === 'host' && !(state.saved.friend && state.saved.friend.moves > 0 && !state.saved.friend.ended)) {
        actions.host();
      }
    },
    (e) => {
      loaded = true;
      log(`load failed: ${describe(e)}`);
      if (state.role) return;
      if (deps.env.launch === 'solo') actions.startSolo();
      if (deps.env.launch === 'host') actions.host();
    },
  );
  /**
   * A new game asked for before the saved ones are known waits for them, and stays away when there is one it would replace: Home
   * now shows it, and asks.
   */
  function onceLoaded(kind: SavedKind, start: () => void) {
    void savesRead().then(() => {
      loaded = true;
      const g = state.saved[kind];
      if (!state.role && !(g && g.moves > 0 && !g.ended)) start();
    });
  }
  /** The saved games are known. Reading them takes some ten milliseconds; one that hangs is not waited for. */
  function savesRead(most = LOAD_MS): Promise<void> {
    return Promise.race([reading, new Promise<void>((done) => clock.setTimeout(done, most))]);
  }
  const joinRoom = deps.net.roomFromLocation();
  if (joinRoom) actions.join(joinRoom);
  // Home drawn without its saved games would jump as they come in.
  const wait = !state.role && !deps.env.launch && deps.storage.everSaved?.();

  return {
    drawable: wait ? savesRead(HOME_MS) : Promise.resolve(),
    getState: () => state,
    actions,
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}
