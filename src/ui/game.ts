import type { AppActions, AppState, LocalPlacement, ShownRules } from '../app/types';
import type { PlayerId } from '../core/types';
import { dictKeyFor } from '../dict/dictionary';
import { createBoard, type FlightHooks, type Launch, type WordLook } from './board';
import { createCursor } from './cursor';
import { attr, byKey, h, icon, list, setIcon, show, text } from './dom';
import { enableDrag, enableTaps } from './drag';
import type { UiEvent } from './events';
import { createFlights } from './flight';
import { entryKey, entryNodes, linkOver, mmss, nameOf, nextSecond, num, points, relink, scoreRows, seats, tallied, tileCount } from './format';
import { fx } from './fx';
import type { IconName } from './icons';
import { countTo, once, reduced, T } from './motion';
import { createRack, LOW_MS } from './rack';

/** Plaque score count-up (ms); the bump after it is CSS (scBump). */
const COUNT_MS = 380;
/**
 * A plaque waiting for score flights counts up anyway after this long (ms). Each flight lands well before (the slowest, a
 * seven-tile word of the opponent's, about 1.35 s; flight.ts also has its own fallbacks): this only guards against a lost one.
 */
const HOLD_MAX = 3000;
/** An armed Pass waits this long for the confirming tap, and ignores taps sooner than ARM_GUARD after arming. */
const ARM_MS = 3000;
const ARM_GUARD = 350;
/** The big button ignores taps this long (ms) after it began to do something else: a double tap must not set off the new thing. */
const MODE_GUARD = 350;
/** The folded dock's right button ignores taps this long (ms) after it changed what it does. */
const ROLE_GUARD = 250;
/** The low-time tick plays at this many seconds left and below, on my own turn. */
const LOW_S = 10;
/** A second tap on a square this soon (ms) after a tile landed there was meant for the same tile, not to take it back. */
const LANDED_MS = 300;
/** A word the dictionary does not know reads as unfinished until no tile was placed for this long (ms). */
const WRONG_MS = 700;
/** My turn arrives this long (ms) after the friend's score chip landed, or after a turn without one (its reveal included). */
const AFTER_CHIP = 120;
const AFTER_TURN = 200;
/** A link down for less than this (ms) is a blip nobody needs to know of; from `long` on, waiting is no longer the best advice. */
export const DOWN = { shown: 1500, long: 15_000 };
/** The first game's hint comes after this long (ms) without input, in at most this many games. */
const HINT_MS = 4000;
const HINT_GAMES = 3;
/** localStorage: set for good with the first tile placed; and how many games have shown the hint until then. */
const HINTED = 'scrabble.hinted';
const HINTS = 'scrabble.hints';

/** Names whose score a plaque shows: the game and the player. */
const seatKey = (session: string, id: PlayerId) => `${session}:${id}`;

/**
 * Owns a plaque's score text. A change counts up from the number on screen (a new target mid-count retargets from there) and
 * ends with a small bump; screen readers get the final value at once through a visually hidden copy. While score flights are
 * on their way to it, the number waits: it counts up as each one lands (the last to the latest value, then `onRelease`).
 * `onLate` lands whatever is still in the air when one is overdue.
 */
function scoreTicker(sc: HTMLElement, onRelease: () => void, onLate: () => void) {
  const digits = h('span', { 'aria-hidden': 'true' });
  const spoken = h('span', { class: 'vh' });
  sc.append(digits, spoken);
  let key = '';
  /** The latest value (spoken at once), and the one the number on screen shows or is counting to. */
  let target = 0;
  let goal = 0;
  /** Flights on their way here, and the guard that counts up anyway if one is lost. */
  let aloft = 0;
  let guard = 0;
  let stop: (() => void) | null = null;

  function snap(value: number): void {
    stop?.();
    stop = null;
    goal = value;
    text(digits, num(value));
  }
  function count(to: number): void {
    // What the count shows right now, which may be on its way from the last change; num() writes a real minus sign.
    const from = Number(digits.textContent.replace('−', '-'));
    if (digits.textContent === '' || !Number.isFinite(from)) return snap(to);
    stop?.();
    goal = to;
    stop = countTo(digits, from, to, COUNT_MS, () => {
      stop = null;
      once(sc, 'bump', 400, 'scBump');
    });
  }
  /** Overdue: land the chips themselves, so none comes in later and counts for a newer one; then go on without a lost one. */
  function late(): void {
    onLate();
    if (aloft) release();
  }
  function release(): void {
    clearTimeout(guard);
    aloft = 0;
    if (goal !== target) count(target);
    onRelease();
  }

  return {
    /** The number's element: what a score flight aims at. */
    el: digits,
    /** A score flight is still on its way here. */
    waiting: () => aloft > 0,
    /**
     * `seat` names whose score this is (session and player); a different seat shows its value at once. `flights`: how many
     * score flights this render started toward it (the count waits for their landing).
     */
    set(value: number, seat: string, flights = 0): void {
      text(spoken, num(value));
      if (seat !== key) {
        clearTimeout(guard);
        aloft = 0;
        key = seat;
        target = value;
        return snap(value);
      }
      target = value;
      if (flights > 0) {
        aloft += flights;
        clearTimeout(guard);
        guard = window.setTimeout(late, HOLD_MAX);
      }
      if (aloft === 0 && value !== goal) count(value);
    },
    /** A flight for `seat` landed: count up to `total`, or to the latest value once none is left. Returns whether some are. */
    land(seat: string, total: number): boolean {
      if (seat !== key || aloft === 0) return false;
      aloft -= 1;
      if (aloft === 0) release();
      else count(total);
      return aloft > 0;
    }
  };
}

/** `onRelease`: the plaque's score flights have all landed (its last-turn line may change now). `onLate`: see scoreTicker. */
function plaque(right: boolean, onRelease: () => void, onLate: () => void) {
  const lost = icon('unlink', 'ico lost');
  show(lost, false);
  const crown = icon('crown', 'ico crn');
  const name = h('span');
  const score = h('span', { class: 'sc' });
  const el = h('div', { class: `plq${right ? ' r' : ''}` }, h('span', { class: 'nm' }, lost, crown, name), score, h('span', { class: 'lw' }));
  return { el, lost, crown, name, score, ticker: scoreTicker(score, onRelease, onLate), last: el.children[2] };
}

/** What a tap on the big button does. */
type Act = 'none' | 'pass' | 'results' | 'rematch' | 'leave' | 'link' | 'dict' | 'exchange' | 'play';

interface PlayMode {
  act: Act;
  icon: IconName | null;
  label: string;
  aria: string;
  pts?: string;
  look?: 'bad' | 'armed' | 'calling' | 'load';
  /** Looks idle, but a tap says why. */
  off?: boolean;
  disabled?: boolean;
  spin?: boolean;
  /** Share of the dictionary that has arrived (0..1), drawn along the bottom edge. */
  loaded?: number;
}

/** What the state alone does not say about the big button. */
interface PlayContext {
  armed: boolean;
  look: WordLook;
  /** The friend is out of reach: not (or only just), for a while, for long. */
  away: '' | 'away' | 'long';
  /** The rules the friend's wish for a rematch may be answered with here; undefined: only the results can. */
  rematch: ShownRules | undefined;
}

/**
 * What the big dock button shows and does: confirm an armed Pass, results or the friend's rematch, a lost link, waiting, exchange N,
 * a missing dictionary, or Play with the live score. Its spoken name begins with the words on it, for voice control.
 */
function playMode(s: AppState, { armed, look, away, rematch }: PlayContext): PlayMode {
  const v = s.view;
  const l = s.local;
  const ev = l.evaluation;
  const friend = nameOf(s, s.opponent);
  if (armed && v) {
    // This pass would be the last scoreless turn the game allows.
    const ends = v.scorelessTurns + 1 >= 2 * v.players.length;
    const label = ends ? 'End game?' : 'Pass?';
    return { act: 'pass', icon: null, label, aria: `${label} Press again${ends ? ' to pass' : ''}`, look: 'armed' };
  }
  if (v?.ended) {
    if (rematch) return { act: 'rematch', icon: 'again', label: 'Rematch', aria: `Rematch. ${friend} wants one`, look: 'calling' };
    return { act: 'results', icon: 'crown', label: 'Results', aria: 'Results' };
  }
  const live = !!v && !!s.session?.started;
  if (live && away) {
    if (s.gone) return { act: 'leave', icon: 'door', label: 'Leave', aria: `Leave. ${friend} left` };
    if (linkOver(s) || away === 'long') return { act: 'link', ...relink(s) };
    return { act: 'none', icon: null, label: friend, aria: `Reconnecting to ${friend}`, spin: true, disabled: true };
  }
  if (v && live && v.currentPlayer !== s.me) {
    const who = nameOf(s, v.currentPlayer);
    return { act: 'none', icon: 'hour', label: who, aria: `Waiting for ${who}`, disabled: true };
  }
  if (l.awaitingHost) return { act: 'none', icon: 'hour', label: 'Play', aria: 'Sending move', disabled: true };
  if (l.exchange.active) {
    const n = l.exchange.tileIds.length;
    return { act: 'exchange', icon: null, label: 'Exchange', pts: String(n), aria: `Exchange ${tileCount(n)}`, disabled: n === 0 };
  }
  if (!live || l.placements.length === 0) return { act: 'play', icon: null, label: 'Play', aria: 'Play', disabled: true };
  if (s.role !== 'client') {
    // This device judges every word: without the list nothing can be played.
    const dict = s.dicts[sessionDict(s)];
    if (dict.state === 'error' || dict.state === 'missing') return { act: 'dict', icon: 'again', label: 'Retry', aria: 'Retry. Load the dictionary again' };
    if (dict.state === 'downloading' || l.unchecked) {
      return { act: 'play', icon: null, label: 'Play', aria: 'Play. Dictionary loading', disabled: true, look: 'load', loaded: dict.progress ?? 0 };
    }
  }
  if (ev?.ok) return { act: 'play', icon: null, label: 'Play', pts: num(ev.score, true), aria: `Play ${ev.words[0]?.word ?? ''} for ${points(ev.score)}` };
  const ask = hostDecides(s) ? 'Play. Not in your dictionary. Ask the host' : null;
  if (look === 'building') return { act: 'play', icon: null, label: 'Play', aria: ask ?? 'Play. Move not valid yet. Show why', off: true };
  return { act: 'play', icon: 'alert', label: 'Play', aria: ask ?? 'Play. Move not valid. Show why', look: 'bad' };
}

const sessionDict = (s: AppState) => dictKeyFor(s.session?.settings.language ?? s.prefs.language, s.session?.settings.ruVariant ?? s.prefs.ruVariant);

/** A guest's word errors go to the host, whose dictionary decides: Play sends them anyway. */
function hostDecides(s: AppState): boolean {
  const ev = s.local.evaluation;
  return s.role === 'client' && ev?.ok === false && (ev.error === 'invalid_word' || ev.error === 'no_dictionary');
}

/** The game is running and it is my turn. */
function myTurn(s: AppState): boolean {
  const v = s.view;
  return !!v && !v.ended && !!s.session?.started && v.currentPlayer === s.me;
}

function iconButton(name: IconName, label: string, onclick: () => void, extra = '') {
  return h('button', { class: `ib${extra}`, 'aria-label': label, onclick }, icon(name));
}

export interface GameScreen {
  el: HTMLElement;
  /** Where toasts float: over the top of the board. */
  zone: HTMLElement;
  update(s: AppState, ev?: UiEvent[]): void;
  /** Visual clock refresh; returns when the digits change next (ms from now; Infinity: they stand still). */
  tick(s: AppState, now: number): number;
  /** Lands every score flight at once (the screen is going away); the plaques count up to their scores. */
  settle(): void;
  /** Escape with nothing over the game: undoes one thing (the typing cursor, an armed Pass, exchange, a selected tile, the word). */
  escape(): void;
  /** Moves focus to the board's current square (a stage or sheet that held it closed). */
  focusBoard(): void;
  /** Viewport y of the top of the names, also while the scoreboard is hidden behind the gate: the felt above it is free. */
  namesTop(): number;
}

export interface GameApp {
  getState(): AppState;
  actions: AppActions;
  /** What the dock's own Rematch may agree to; undefined when the results have to show the rules first (see createGameOver). */
  rematchRules(s: AppState): ShownRules | undefined;
  /** Reads a line out to screen readers. */
  say(line: string): void;
}

export function createGame(app: GameApp): GameScreen {
  const a = app.actions;

  // ---- scoreboard ----
  const bagCount = h('span');
  const bag = h('button', { class: 'bag', onclick: () => a.openSheet('bag') }, icon('bag'), bagCount);
  const me = plaque(false, () => lastLine(0), () => flights.settle());
  const opp = plaque(
    true,
    () => {
      lastLine(1);
      if (cue.chip) cueIn(AFTER_CHIP);
    },
    () => flights.settle()
  );
  const plaques = [me, opp];
  /** The plaque showing `id`'s score (seats: me first, then the opponent). */
  const plaqueOf = (id: PlayerId) => plaques[seats(app.getState()).indexOf(id)] ?? null;
  const clock = h('span', { class: 'clk' });
  const mid = h('div', { class: 'mid' }, h('div', { class: 'tm' }, h('span', { class: 'car l' }), clock, h('span', { class: 'car r' })));
  const menuBtn = iconButton('menu', 'Menu', () => a.openSheet('menu'), ' flat');
  const hud = h('header', { class: 'hud' }, bag, me.el, mid, opp.el, menuBtn);

  // ---- side score sheet (landscape) ----
  const histList = h('ol', { 'aria-label': 'Moves' });
  const hist = h('div', { class: 'hist' }, histList);
  /** Words whose chip is still on its way to the score, by move number: the list keeps their place but does not give them away. */
  const aloft = new Set<number>();

  // ---- board + rack ----
  // Score flights: the board launches the chips, flies them in this layer (a child of the screen, which is never transformed)
  // and reports each landing; the plaque holds its count-up until then.
  const flights = createFlights();
  const flight: FlightHooks = {
    flights,
    target: (id) => {
      const p = plaqueOf(id);
      return p && !p.el.hidden ? p.ticker.el : null;
    },
    // Every plaque is told and only the one holding that seat counts: Leave clears the seats before its flights are settled.
    // With another word still in the air, the last-turn line shows the one that just landed.
    landed: (f) => {
      plaques.forEach((p, i) => {
        if (p.ticker.land(seatKey(f.session, f.player), f.total)) lastLine(i, f.moveNumber);
      });
      aloft.delete(f.moveNumber);
      histList.querySelector(`[data-move="${f.moveNumber}"]`)?.classList.remove('aloft');
    }
  };
  const board = createBoard((x, y) => {
    const s = app.getState();
    const { selected, placements } = s.local;
    if (selected) {
      if (!s.view?.board[y][x]) setDown(x, y, () => a.place(selected, x, y));
    } else if (placements.some((p) => p.x === x && p.y === y)) {
      if (landed.x !== x || landed.y !== y || performance.now() - landed.at >= LANDED_MS) takeBack(x, y);
    } else if (!s.view?.board[y][x]) cursor.tap(x, y);
  }, flight);
  /** The square a tile was last set down on, and when. */
  let landed = { x: -1, y: -1, at: -Infinity };
  /**
   * Puts a tile on (x, y) through `run`, a store action. Actions are synchronous: a new placement list means it was accepted (a
   * blank opens its letter sheet instead). Returns whether it was.
   */
  function setDown(x: number, y: number, run: () => void): boolean {
    interact();
    const before = app.getState().local.placements;
    run();
    if (app.getState().local.placements === before) return false;
    landed = { x, y, at: performance.now() };
    fx('place');
    return true;
  }
  function takeBack(x: number, y: number): boolean {
    interact();
    const before = app.getState().local.placements;
    a.recallAt(x, y);
    const took = app.getState().local.placements !== before;
    if (took) fx('rack');
    return took;
  }
  const rack = createRack((id) => {
    const s = app.getState();
    if (s.local.exchange.active) a.toggleExchangeTile(id);
    else if (cursor.on()) cursor.place(id);
    else a.selectTile(s.local.selected === id ? null : id);
  }, flights.layer);
  const cursor = createCursor({
    state: () => app.getState(),
    board,
    rack: rack.el,
    dock: () => dock,
    covered: () => el.hidden || el.inert,
    put: (id, x, y, letter) => setDown(x, y, () => a.place(id, x, y, letter)),
    takeBack,
    play: () => onPlay(),
    missing: (letter) => app.say(`No ${letter}`)
  });

  // ---- dock: [exchange][pass] [play] [recall][shuffle], or folded: [⋯ or play][cancel, recall or shuffle] ----
  const swap = iconButton('swap', 'Exchange tiles', () => toggleExchange(), ' sec');
  const pass = iconButton('pass', 'Pass turn', () => onPass(), ' sec');
  const recall = iconButton('recall', 'Recall tiles', () => recallAll(), ' sec');
  const shuffle = iconButton('shuffle', 'Shuffle rack', () => shuffleRack(), ' sec');
  const playIcon = icon('alert');
  const playLabel = h('span');
  const playPts = h('span', { class: 'pts' });
  const playSpin = h('i', { class: 'spin', hidden: true });
  const play = h('button', { class: 'play', onclick: onPlay }, playSpin, playIcon, playLabel, playPts);

  // Folded, both buttons follow the state. Left: ⋯ (Exchange, Pass) while there is nothing to play, else the big button.
  const popItem = (name: IconName, label: string, run: () => void) =>
    h('button', { onclick: () => (setMore(false), run()) }, icon(name), h('span', {}, label));
  const pSwap = popItem('swap', 'Exchange', () => toggleExchange());
  const pPass = popItem('pass', 'Pass', () => onPass());
  const pop = h('div', { class: 'pop', hidden: true }, pSwap, pPass);
  const moreBtn = h(
    'button',
    { class: 'play off', 'aria-label': 'Exchange or pass', 'aria-expanded': 'false', onclick: () => setMore(pop.hidden) },
    icon('dots')
  );
  const more = h('div', { class: 'more' }, moreBtn, pop);
  // Right: the one thing to do with the tiles as they are.
  const ROLES = {
    cancel: { icon: 'x', label: 'Cancel exchange', run: toggleExchange },
    recall: { icon: 'recall', label: 'Recall tiles', run: recallAll },
    shuffle: { icon: 'shuffle', label: 'Shuffle rack', run: shuffleRack }
  } as const;
  let role: keyof typeof ROLES = 'shuffle';
  let roleAt = -Infinity;
  const side = iconButton('shuffle', 'Shuffle rack', () => {
    if (performance.now() - roleAt >= ROLE_GUARD) ROLES[role].run();
  }, ' side');
  const dock = h('div', { class: 'dock' }, swap, pass, play, recall, shuffle, more, side);
  enableTaps(dock, hud);

  function setMore(open: boolean): void {
    pop.hidden = !open;
    attr(moreBtn, 'aria-expanded', String(open));
  }
  document.addEventListener('pointerdown', (e) => {
    if (!pop.hidden && e.target instanceof Node && !more.contains(e.target)) setMore(false);
  });
  more.addEventListener('focusout', (e) => {
    if (e.relatedTarget instanceof Node && !more.contains(e.relatedTarget)) setMore(false);
  });

  const el = h('main', { class: 'screen game', 'aria-label': 'Game' }, hud, hist, board.zone, rack.el, dock, flights.layer);

  // ---- the friend is away ----
  /** Since when the link to the friend has been down (0: it is up), and the timer to the next thing to say about it. */
  const down = { since: 0, timer: 0 };

  function followLink(s: AppState): void {
    const now = s.role !== null && s.role !== 'solo' && (s.gone || s.link.status !== 'connected');
    if (now === down.since > 0) return;
    waitLink(now ? 0 : -1);
  }
  /** Counts from `ms` into the time without a link; -1: there is one. */
  function waitLink(ms: number): void {
    clearTimeout(down.timer);
    down.since = ms < 0 ? 0 : performance.now() - ms;
    if (ms < 0) return;
    const next = [DOWN.shown, DOWN.long].find((at) => at > ms);
    if (!next) return;
    down.timer = window.setTimeout(() => {
      waitLink(next);
      refresh();
      tick(app.getState(), Date.now());
    }, next - ms);
  }
  /** What the table says of it: nothing about a blip. A friend who left on purpose is no blip. */
  function awayNow(s: AppState): PlayContext['away'] {
    if (!down.since) return '';
    const ms = performance.now() - down.since;
    return ms >= DOWN.long ? 'long' : ms >= DOWN.shown || s.gone ? 'away' : '';
  }

  /** My turn with nothing in flight and the friend there: Pass, Exchange and Play can act. */
  const canAct = (s: AppState): boolean => myTurn(s) && !s.local.awaitingHost && !awayNow(s);

  // ---- Pass confirms on the big button ----
  /** An armed Pass: when it was armed, its 3 s timer, and the turn (and move number) it belongs to. */
  let armed: { at: number; timer: number; turn: string; move: number } | null = null;
  const turnKey = (s: AppState) => `${s.view?.sessionId ?? ''}:${s.view?.moveNumber ?? -1}`;

  function arm(): void {
    const s = app.getState();
    if (!canAct(s) || s.local.exchange.active) return;
    disarm();
    const timer = window.setTimeout(() => (disarm(), refresh()), ARM_MS);
    armed = { at: performance.now(), timer, turn: turnKey(s), move: s.view?.moveNumber ?? 0 };
    refresh();
    app.say(face(s).aria);
  }
  function disarm(): boolean {
    if (!armed) return false;
    clearTimeout(armed.timer);
    armed = null;
    return true;
  }
  function refresh(): void {
    const s = app.getState();
    updateDock(s);
    updateAway(s);
  }
  /** Any board or rack interaction drops an armed Pass. */
  function interact(): void {
    if (disarm()) refresh();
  }
  function onPass(): void {
    cursor.clear();
    if (armed) confirmPass();
    else arm();
  }
  function confirmPass(): void {
    // A double tap on Pass must not pass by accident.
    if (!armed || performance.now() - armed.at < ARM_GUARD) return;
    const { move } = armed;
    disarm();
    // The clock may have passed this turn since: then this is no longer the move to pass.
    a.pass(move);
    refresh();
  }
  // Taps anywhere but Play and Pass disarm; so does a key on the board or rack.
  document.addEventListener(
    'pointerdown',
    (e) => {
      if (!armed || el.hidden || el.inert || !(e.target instanceof Node)) return;
      if (play.contains(e.target) || pass.contains(e.target)) return;
      interact();
    },
    true
  );
  for (const surface of [board.zone, rack.el]) surface.addEventListener('keydown', () => interact(), true);
  // A held Enter repeats the button's click: only a fresh key press may arm or confirm a Pass.
  for (const b of [play, pass, pPass]) {
    b.addEventListener('keydown', (e) => {
      if (e.repeat && e.key === 'Enter') e.preventDefault();
    });
  }

  // ---- the word in progress ----
  /** The placements judged last, and what has been said about them; the next placement starts over. */
  const word = { of: [] as LocalPlacement[], timer: 0, wrong: false, refused: false };

  /** How the word in progress looks now. An unknown word counts as wrong only once no tile was placed for a while. */
  function wordLook(s: AppState): WordLook {
    const { placements, evaluation: ev, unchecked } = s.local;
    const unknown = ev?.ok === false && ev.error === 'invalid_word';
    if (placements !== word.of || !unknown) {
      clearTimeout(word.timer);
      word.timer = 0;
      word.wrong = false;
    }
    if (placements !== word.of) {
      word.of = placements;
      word.refused = false;
    }
    if (!placements.length) return '';
    if (unknown && !word.wrong && !word.timer) {
      word.timer = window.setTimeout(() => {
        word.wrong = true;
        judge();
      }, WRONG_MS);
    }
    if (s.ui.blankFor) return 'building'; // the next letter is being chosen
    if (word.refused) return 'refused';
    if (ev?.ok) return unchecked ? 'unchecked' : 'ok';
    return word.wrong ? 'wrong' : 'building';
  }

  /** Redraws the word's rings, badge and the big button, outside a render. */
  function judge(): void {
    const s = app.getState();
    board.judge(s, wordLook(s));
    updateDock(s);
  }

  /** The tiles turn red and shake: this move does not count. */
  function refuse(): void {
    wordLook(app.getState());
    word.refused = true;
    judge();
    board.shake();
  }

  /** What the big button does as drawn last, in which turn, and from when on it answers a tap. */
  const shown = { act: 'none' as Act, turn: '', from: -Infinity };
  const face = (s: AppState): PlayMode => {
    const wish = !!s.view?.ended && !!s.opponent && !!s.session?.rematch[s.opponent] && !(s.me && s.session.rematch[s.me]);
    // The host's next game needs its dictionary: while a changed one comes in, the results show that.
    const can = !down.since && (s.role === 'client' || s.dicts[sessionDict(s)].state === 'ready');
    const rematch = wish && can ? app.rematchRules(s) : undefined;
    return playMode(s, { armed: !!armed, look: wordLook(s), away: awayNow(s), rematch });
  };

  function onPlay(): void {
    const s = app.getState();
    const m = face(s);
    // The game may have moved on since the button was drawn, or the tap was meant for what it did a moment ago.
    if (m.disabled || m.act !== shown.act || performance.now() < shown.from) return;
    cursor.clear();
    switch (m.act) {
      case 'pass':
        return confirmPass();
      case 'results':
        return a.openSheet('over');
      case 'rematch':
        return a.rematch(app.rematchRules(s));
      case 'leave':
        return a.leave();
      case 'link':
        // The new attempt gets its time again before the button offers another one.
        waitLink(DOWN.shown);
        return a.reconnect();
      case 'dict':
        return a.downloadDict(sessionDict(s));
      case 'exchange':
        return a.confirmExchange();
      case 'play':
        if (s.local.evaluation?.ok === false && !hostDecides(s)) {
          fx('invalid');
          refuse();
        }
        return a.play();
    }
  }

  function toggleExchange(): void {
    const s = app.getState();
    if (!s.local.exchange.active && !canAct(s)) return;
    interact();
    cursor.clear();
    const n = app.getState().local.placements.length;
    a.toggleExchange();
    if (n && app.getState().local.exchange.active) fx('recall', { n });
  }

  function recallAll(): void {
    interact();
    cursor.clear();
    const before = app.getState().local.placements;
    if (!before.length) return;
    a.recallAll();
    if (app.getState().local.placements !== before) fx('recall', { n: before.length });
  }

  function shuffleRack(): void {
    interact();
    cursor.clear();
    a.shuffle();
    fx('shuffle');
  }

  /** The state drawn last, while the game is on screen. */
  let drawn: AppState | null = null;
  /** The tile a drag has lifted. */
  let lifted: string | null = null;

  /**
   * Tiles of mine that the coming render takes off the board and back to the rack, whatever the reason (taken back, pushed off by
   * another tile, exchange mode, a square the friend took), and where they are now: they glide home from there.
   */
  function goingHome(s: AppState): Map<string, DOMRect> {
    const was = drawn;
    if (!was?.view || was.view.sessionId !== s.view?.sessionId || was.local.placements === s.local.placements) return new Map();
    const placed = new Set(s.local.placements.map((p) => p.tileId));
    const mine = new Set(s.view.rack.map((t) => t.id));
    const rects = board.tileRects(was);
    for (const id of [...rects.keys()]) if (placed.has(id) || !mine.has(id)) rects.delete(id);
    // A lifted tile that goes home, or that was just played with its word (the buzzer), leaves the finger.
    if (lifted && (rects.has(lifted) || !mine.has(lifted))) drag.cancel();
    return rects;
  }

  const drag = enableDrag(el, [board.zone, rack.el], {
    pick(target, cx, cy) {
      const s = app.getState();
      if (s.local.exchange.active) return null;
      const tile = rack.tileAt(target, cx);
      if (tile) return { kind: 'rack', tileId: tile.id, index: tile.index, el: tile.el };
      const cell = board.cellAt(target, cx, cy);
      const tileOn = cell && s.local.placements.find((p) => p.x === cell.x && p.y === cell.y);
      if (!cell || !tileOn) return null;
      return { kind: 'board', tileId: tileOn.tileId, x: cell.x, y: cell.y, el: cell.btn.querySelector<HTMLElement>('.tile') ?? cell.btn };
    },
    hit(cx, cy, src) {
      // Over the rack its tiles part: at the pointer for one of theirs, at its own well for a tile from the board.
      if (rack.catches(cx, cy)) return { kind: 'rack', ...rack.part(src.tileId, src.kind === 'rack' ? cx : null) };
      rack.close();
      const cell = board.cellAt(document.elementFromPoint(cx, cy), cx, cy);
      if (!cell || app.getState().view?.board[cell.y][cell.x]) return null;
      // My own pending tiles are targets too: a tile from the rack takes the square, one from the board trades places.
      const self = src.kind === 'board' && src.x === cell.x && src.y === cell.y;
      return self ? null : { kind: 'cell', x: cell.x, y: cell.y, el: cell.btn };
    },
    lift(src) {
      lifted = src.tileId;
      cursor.clear();
      fx('pick');
    },
    end(took) {
      lifted = null;
      if (!took) rack.close();
    },
    drop(src, t) {
      if (t.kind === 'cell') {
        const took = setDown(t.x, t.y, () => {
          if (src.kind === 'rack') a.place(src.tileId, t.x, t.y);
          else a.movePlacement(src.x, src.y, t.x, t.y);
        });
        // A blank waits on the square for its letter.
        return took || app.getState().ui.blankFor !== null;
      }
      const before = app.getState().local.placements;
      if (src.kind === 'rack') a.reorderRack(src.tileId, t.index);
      else a.recallAt(src.x, src.y);
      // A reorder always lands; a board tile counts only when the store took it back.
      const took = src.kind === 'rack' || app.getState().local.placements !== before;
      if (took) fx('rack');
      return took;
    },
    tap: (target, cx, cy) => board.tap(target, cx, cy) || rack.tap(target, cx)
  });

  // ---- my turn arrives (two players) ----
  /**
   * `lit`: the turn (turnKey) the rack and dock already show as mine. `due`: my new turn, whose cue is still on its way, by a
   * timer or (`chip`) behind the friend's score chip; until then the rack stays dimmed as if I were waiting.
   */
  const cue = { lit: '', due: '', chip: false, timer: 0 };
  /** Fingers on the board or the rack: the hop does not move tiles under them. */
  const fingers = new Set<number>();

  /** The turn of mine that this state shows, '' when there is none to signal: solo, the friend's turn, no running game. */
  const mineNow = (s: AppState) => (s.role !== 'solo' && myTurn(s) ? turnKey(s) : '');

  function cueIn(ms: number): void {
    cue.chip = false;
    clearTimeout(cue.timer);
    cue.timer = window.setTimeout(() => arrive(), ms);
  }

  /** Starts, or drops, the cue of a new turn: after the move that brought it has been seen, at once when nothing was to see. */
  function followTurn(s: AppState, ev: UiEvent[], launched: Launch[]): void {
    const now = mineNow(s);
    if (now === (cue.due || cue.lit)) return;
    clearTimeout(cue.timer);
    cue.due = cue.lit = '';
    cue.chip = false;
    if (!now) return;
    const last = ev.filter((e) => e.t === 'move' || e.t === 'pass' || e.t === 'exchange').at(-1);
    const deal = ev.find((e) => e.t === 'deal');
    // A resume or a first render: it simply is my turn.
    if (deal ? deal.silent : !last) {
      cue.lit = now;
      return;
    }
    cue.due = now;
    if (deal) {
      const dealt = T.stagger.deal * (deal.ids.length - 1) + T.dur.rise;
      cueIn((Number.parseFloat(el.style.getPropertyValue('--rise0')) || 0) + dealt + AFTER_CHIP);
    } else if (launched.some((f) => f.player === s.opponent)) cue.chip = true;
    else cueIn(AFTER_TURN + (last?.t === 'move' ? T.stagger.reveal * (last.cells.length - 1) + T.dur.reveal : 0));
  }

  /** My turn is here: light returns to the rack, the lip grows and the tiles hop, unless the player is already at it. */
  function arrive(): void {
    const s = app.getState();
    clearTimeout(cue.timer);
    if (!cue.due || cue.due !== mineNow(s)) return;
    cue.lit = cue.due;
    cue.due = '';
    cue.chip = false;
    rack.setTurn('mine', true);
    const busy = fingers.size > 0 || !!s.local.selected || s.local.placements.length > 0 || s.local.exchange.active || cursor.on();
    if (!busy && s.ui.sheet === null) rack.hop();
    updateDock(s);
  }
  for (const surface of [board.zone, rack.el]) {
    surface.addEventListener(
      'pointerdown',
      (e) => {
        fingers.add(e.pointerId);
        arrive(); // a touch is quicker than the cue
      },
      true
    );
  }
  for (const type of ['pointerup', 'pointercancel'] as const) window.addEventListener(type, (e) => fingers.delete(e.pointerId), true);

  /** A small pass / exchange / timeout icon rises from that player's plaque (the only sign of it where .lw is hidden). */
  function float(score: HTMLElement, name: IconName): void {
    const f = icon(name, 'ico fl');
    score.append(f);
    let timer = 0;
    const done = (e?: Event) => {
      if (e && e.target !== f) return;
      f.removeEventListener('animationend', done);
      clearTimeout(timer);
      f.remove();
    };
    f.addEventListener('animationend', done);
    timer = window.setTimeout(done, 1200);
  }

  function updateHud(s: AppState, ev: UiEvent[], launched: Launch[]): void {
    const v = s.view;
    const started = s.session?.started ?? false;
    const n = v?.bagCount ?? 0;
    text(bagCount, String(v?.bagCount ?? ''));
    attr(bag, 'aria-label', `${tileCount(n)} in bag. Show unseen tiles`);
    bag.disabled = !v;
    const solo = s.role === 'solo';
    hud.classList.toggle('solo', solo);
    const seatsNow = seats(s);
    plaques.forEach((p, i) => {
      const id: PlayerId | undefined = seatsNow[i];
      show(p.el, !!id);
      if (!id) return;
      text(p.name, nameOf(s, id));
      const flying = launched.filter((f) => f.player === id).length;
      p.ticker.set(v?.scores[id] ?? 0, seatKey(v?.sessionId ?? '', id), flying);
      const on = !solo && !!v && started && !v.ended && v.currentPlayer === id;
      // The underline draws from the outer edge when the turn arrives (a one-shot, so a re-shown screen does not replay it).
      if (on && !p.el.classList.contains('on')) once(p.el, 'draw', 500, 'plqDraw');
      p.el.classList.toggle('on', on);
      show(p.crown, !!v && seatsNow.length > 1 && tallied(v) && v.ended?.winners.length === 1 && v.ended.winners[0] === id);
      // The last-turn line changes with the score: once its chip has landed, when one is flying here.
      if (!p.ticker.waiting()) lastLine(i);
    });
    for (const e of ev) {
      if (e.t !== 'pass' && e.t !== 'exchange') continue;
      const i = seatsNow.indexOf(e.player);
      if (i >= 0) float(plaques[i].score, e.t === 'exchange' ? 'swap' : e.timeout ? 'timer' : 'pass');
    }
    updateAway(s);
    menuBtn.classList.toggle('upd', s.diag.updateReady);
    attr(menuBtn, 'aria-label', s.diag.updateReady ? 'Menu, update available' : 'Menu');
  }

  /** The friend's plaque steps back while they are out of reach. */
  function updateAway(s: AppState): void {
    const away = awayNow(s) !== '';
    opp.el.classList.toggle('away', away);
    show(opp.lost, away);
  }

  /**
   * The plaque's last-turn line under the score (seat i: 0 me, 1 the opponent), up to move `upTo`. It reads the state on screen:
   * a chip lands between renders, when the store may already hold a word whose own chip has not left yet.
   */
  function lastLine(i: number, upTo = Infinity): void {
    const s = drawn ?? app.getState();
    const id = seats(s)[i];
    if (!id) return;
    const lastTurn = s.view?.history.filter((e) => e.player === id && e.moveNumber <= upTo).at(-1) ?? null;
    list(plaques[i].last, entryKey(lastTurn), () => entryNodes(lastTurn));
  }

  function updateHist(s: AppState): void {
    const v = s.view;
    const cols = seats(s);
    const rows = v ? scoreRows(v.history, cols) : [];
    // The leftover tiles come last, once they are in the scores.
    const adj = v?.ended && tallied(v) ? cols.map((id) => v.ended?.adjustments[id] ?? 0) : [];
    list(histList, `${cols.join()}:${v?.history.length ?? 0}:${v?.sessionId ?? ''}:${adj.join()}`, () => [
      ...rows.map((r) =>
        h('li', {}, ...r.map((e) => h('span', { 'data-move': e && e.moveNumber, class: e && aloft.has(e.moveNumber) && 'aloft' }, ...entryNodes(e))))
      ),
      ...(adj.some(Boolean) ? [h('li', {}, ...adj.map((n) => h('span', {}, icon('rack', 'ico sm'), h('span', {}, num(n, true)))))] : [])
    ]);
  }

  function updateDock(s: AppState): void {
    const v = s.view;
    const l = s.local;
    const ex = l.exchange.active;
    const act = canAct(s);
    // A turn change, an exchange or anything that stops me acting drops an armed Pass.
    if (armed && (!act || ex || armed.turn !== turnKey(s))) disarm();

    const m = face(s);
    if (m.act !== shown.act) {
      // My turn has come and the word I planned can go: the button did nothing before, so no earlier tap can be meant for that.
      const planned = shown.act === 'none' && m.act === 'play' && shown.turn !== turnKey(s);
      shown.act = m.act;
      shown.from = planned ? 0 : performance.now() + MODE_GUARD;
      once(playLabel, 'fresh', T.fast + 300, 'fade');
    }
    shown.turn = turnKey(s);
    // Nothing to play on my own turn: the button (folded: ⋯ in its place) wears a thin gold ring, so it never looks like waiting.
    const idle = act && !armed && !ex && l.placements.length === 0;
    const mine = idle && cue.lit !== '';
    const cls = ['play', m.look, m.off && 'off', m.pts && 'two', mine && 'mine'];
    attr(play, 'class', cls.filter(Boolean).join(' '));
    // The dock's buttons keep the focus while they have nothing to do, so they are never disabled in earnest.
    attr(play, 'aria-disabled', m.disabled ? 'true' : null);
    attr(play, 'aria-label', m.aria);
    play.style.setProperty('--loaded', String(m.loaded ?? 0));
    show(playSpin, !!m.spin);
    show(playIcon, m.icon !== null);
    if (m.icon) setIcon(playIcon, m.icon);
    text(playLabel, m.label);
    text(playPts, m.pts ?? '');
    show(playPts, !!m.pts);

    // Exchange mode clears the dock: only its Cancel and the big button stay.
    const held = dock.contains(document.activeElement) ? document.activeElement : null;
    const moved = dock.classList.contains('ex') !== ex || dock.classList.contains('idle') !== idle;
    dock.classList.toggle('ex', ex);
    dock.classList.toggle('idle', idle);
    for (const b of [pass, recall, shuffle]) show(b, !ex);

    // Exchange with a short bag looks off too, but a tap makes the store's toast say why.
    const short = !ex && act && (v?.bagCount ?? 0) < 7;
    attr(swap, 'aria-disabled', short || !(ex || act) ? 'true' : null);
    setIcon(swap.firstElementChild as SVGSVGElement, ex ? 'x' : 'swap');
    attr(swap, 'aria-label', ex ? 'Cancel exchange' : 'Exchange tiles');
    attr(pass, 'aria-disabled', act ? null : 'true');
    pass.classList.toggle('on', !!armed);
    attr(pass, 'aria-label', armed ? m.aria : 'Pass turn');
    attr(recall, 'aria-disabled', l.placements.length ? null : 'true');
    shuffle.disabled = (v?.rack.length ?? 0) < 2;

    moreBtn.classList.toggle('mine', mine);
    if (!idle) setMore(false);
    attr(pSwap, 'aria-disabled', short ? 'true' : null);
    const next = ex ? 'cancel' : l.placements.length ? 'recall' : 'shuffle';
    if (next !== role) {
      role = next;
      roleAt = performance.now();
      setIcon(side.firstElementChild as SVGSVGElement, ROLES[role].icon);
      attr(side, 'aria-label', ROLES[role].label);
    }
    side.disabled = role === 'shuffle' && shuffle.disabled;

    // A button that left under the keyboard's focus hands it to one that stayed.
    if (moved && held && !held.getClientRects().length) {
      [play, moreBtn, side, swap].find((b) => !b.disabled && b.getClientRects().length)?.focus({ preventScroll: true });
    }
  }

  // ---- the very first game: one tile shows where tiles go ----
  /** The hint's timer or its running motion, and the game it was last shown in. */
  const hint = { timer: 0, stop: null as (() => void) | null, game: '' };
  const stored = (key: string) => {
    try {
      return localStorage.getItem(key);
    } catch {
      return '1'; // no storage: nothing to remember it by, so no hint
    }
  };
  const store = (key: string, value: string) => {
    try {
      localStorage.setItem(key, value);
    } catch {
      // private browsing or blocked storage
    }
  };
  /** Known from the start, so most games never look again. */
  let hinted = stored(HINTED) !== null;

  /** My first move, and nothing on the table touched yet. */
  function untouched(s: AppState): boolean {
    const v = s.view;
    if (!v || el.hidden || el.inert || s.ui.sheet !== null || !canAct(s) || reduced()) return false;
    const { placements, selected, exchange } = s.local;
    return !v.history.length && v.board.every((row) => row.every((c) => !c)) && !placements.length && !selected && !exchange.active && !cursor.on();
  }
  /** Starts the wait, once per game, or drops it (and a hint in full motion) when the moment has passed. */
  function followHint(s: AppState): void {
    if (hinted) return;
    if (s.local.placements.length) {
      hinted = true;
      store(HINTED, '1');
    }
    if (!untouched(s)) return stopHint();
    if (!hint.timer && hint.game !== s.view?.sessionId) hint.timer = window.setTimeout(showHint, HINT_MS);
  }
  function stopHint(): void {
    clearTimeout(hint.timer);
    hint.timer = 0;
    hint.stop?.();
    hint.stop = null;
  }
  function showHint(): void {
    hint.timer = 0;
    const s = app.getState();
    if (!untouched(s)) return;
    hint.game = s.view?.sessionId ?? '';
    const n = Number(stored(HINTS)) + 1;
    store(HINTS, String(n));
    if (n >= HINT_GAMES) {
      hinted = true;
      store(HINTED, '1');
    }
    const stop = [rack.lean(board.start), board.pulse()];
    hint.stop = () => stop.forEach((fn) => fn());
  }
  for (const type of ['pointerdown', 'keydown'] as const) {
    document.addEventListener(
      type,
      () => {
        if (!hint.timer && !hint.stop) return;
        stopHint();
        followHint(app.getState());
      },
      true
    );
  }

  /** The last-ten-seconds second that already ticked (0 when none), and the low second whose beat has been shown. */
  let lowAt = 0;
  let beatAt = 0;

  function tick(s: AppState, now: number): number {
    const v = s.view;
    const timer = s.session?.settings.timer;
    const { turnEndsAt: ends, heldMs } = s.clock;
    const live = !!v && !v.ended && !!s.session?.started;
    const running = ends !== null && !!v && !v.ended;
    const left = running ? ends - now : 0;
    // Held, it shows the time there will be left; before the start, the full turn.
    const ms = running ? left : (heldMs ?? (timer?.enabled ? timer.seconds * 1000 : null));
    text(clock, v && !v.ended && ms !== null ? mmss(ms) : '');
    // The caret points at whoever's time is running: at nobody without a clock or while it is held (a blip is not worth a sign).
    const held = heldMs !== null && !(down.since && !awayNow(s));
    const turn = !live || ms === null || held ? null : s.role === 'solo' ? 'solo' : v.currentPlayer === s.me ? '0' : '1';
    attr(mid, 'data-turn', turn);
    attr(mid, 'role', ms === null ? null : 'timer');
    attr(mid, 'aria-label', running ? `${mmss(left)} left` : held && ms !== null ? `${mmss(ms)} left, paused` : null);
    // At 0:00 the clock stays low and the lip empty until the turn is over: a guest's last word may still be on its way.
    const low = running && left <= LOW_MS;
    mid.classList.toggle('low', low);
    // The clock ticks once per second over the last ten seconds of my own turn.
    const sec = Math.ceil(left / 1000);
    if (low && left > 0 && sec !== beatAt && !reduced()) once(clock, 'beat', 600, 'clkBeat');
    beatAt = low ? sec : 0;
    const mine = running && live && v.currentPlayer === s.me;
    rack.drain(mine && low ? ends : null, Math.max(0, left));
    if (mine && left > 0 && sec <= LOW_S) {
      if (sec !== lowAt) {
        lowAt = sec;
        fx('low');
      }
    } else lowAt = 0;
    return running && left > 0 ? nextSecond(left) : Infinity;
  }

  return {
    el,
    zone: board.zone,
    tick,
    settle() {
      drag.cancel();
      flights.settle();
      // The screen is going away: nothing of this game may still be waiting to happen.
      cursor.clear();
      stopHint();
      waitLink(-1);
      drawn = null;
    },
    escape() {
      const l = app.getState().local;
      if (!pop.hidden) {
        setMore(false);
        moreBtn.focus();
      } else if (cursor.clear()) return;
      else if (armed) interact();
      else if (l.exchange.active) a.toggleExchange();
      else if (l.selected) a.selectTile(null);
      else recallAll();
    },
    focusBoard: () => board.focusSquare(),
    namesTop: () => me.el.getBoundingClientRect().top,
    update(s, ev = []) {
      const opening = drawn === null;
      followLink(s);
      const home = goingHome(s);
      drawn = s;
      // The board first: the plaques need to know which of them a chip is flying to before they count up.
      const launched = board.update(s, ev);
      for (const f of launched) aloft.add(f.moveNumber);
      cursor.update(s);
      updateHud(s, ev, launched);
      followTurn(s, ev, launched);
      // A sheet over the game lands every chip still on its way (the plaques behind it count up to their scores).
      if (s.ui.sheet !== null) {
        flights.settle();
        drag.cancel();
      }
      updateHist(s);
      rack.update(s, ev, home);
      const running = !!s.view && !s.view.ended && !!s.session?.started;
      rack.setTurn(s.role === 'solo' || !running ? '' : cue.lit ? 'mine' : 'wait');
      board.judge(s, wordLook(s));
      // The host turned my move down (the guest's case; fx.handle plays the sound).
      if (ev.some((e) => e.t === 'reject')) refuse();
      updateDock(s);
      followHint(s);
      tick(s, Date.now());
      // Opened with a key, the game is played with keys. Behind the gate index.ts does this, once the gate has gone.
      if (opening && byKey() && running && s.ui.sheet === null) board.focusSquare();
    }
  };
}
