// Sound and haptic feedback behind one facade, so the two never drift apart. Every call is safe: it never throws and is a no-op
// while the matching switch is off, the page is hidden, or audio is not unlocked yet.

import type { AppState } from '../app/types';
import type { UiEvent } from './events';
import { T } from './motion';
import { play, prime, setSound } from './sound';
import { commitSeconds, recipes } from './voices';
import type { Hit } from './voices';

export type FxName =
  | 'pick' // a drag lifts a tile
  | 'place' // a tile lands on the board (tap, drop, move)
  | 'rack' // a tile goes back onto the rack, or a reorder
  | 'recall' // Recall all (opts.n tiles)
  | 'shuffle'
  | 'commit' // my word accepted (opts.n tiles)
  | 'reveal' // the opponent's word arrives (opts.n tiles); doubles as the your-turn cue
  | 'bingo' // seven tiles (opts.mine)
  | 'invalid' // Play refused, locally or by the host
  | 'exchange'
  | 'pass' // a pass or a timeout
  | 'turn' // the turn came back to me without a reveal (opponent passed, exchanged or timed out)
  | 'deal' // hand dealt / refilled (opts.n tiles)
  | 'count' // ready countdown digit (opts.n = 3, 2, 1)
  | 'go' // countdown reached zero
  | 'low' // last ten seconds of my own turn, once per second
  | 'tick' // opponent ready, rules changed
  | 'joined' // the guest connected (host)
  | 'lost'
  | 'restored'
  | 'win' // also the solo game end
  | 'lose'; // lose or draw

export interface FxOptions {
  n?: number;
  /** bingo: my own (true) or the opponent's. reveal: the word made it my turn (only then does it vibrate). */
  mine?: boolean;
}

/** A touch device with navigator.vibrate (Android; desktop Chromium has the call but no motor): only there the switch shows. */
export const canVibrate =
  typeof navigator !== 'undefined' &&
  typeof navigator.vibrate === 'function' &&
  typeof matchMedia === 'function' &&
  matchMedia('(any-pointer: coarse)').matches;

let haptics = true;
let lastLow = -Infinity;
let tock = false;
/** Delayed pulses not yet fired; hiding the page cancels them, so none lands on return. */
const pending = new Set<number>();
let listening = false;

const visible = () => typeof document === 'undefined' || document.visibilityState === 'visible';
const shift = (hits: Hit[], after: number): Hit[] => (after > 0 ? hits.map((h) => ({ ...h, at: (h.at ?? 0) + after })) : hits);
const revealSeconds = (n: number) => (T.stagger.reveal * (Math.max(1, n) - 1) + T.dur.reveal) / 1000;
const BINGO_SECONDS = 0.24 + 0.3; // four notes 80 ms apart, then let the last ring a little
const EXCHANGE_SECONDS = 0.29; // the swapped tiles are gone, and the rest have closed up

/** Short discrete pulses only (Apple HIG / Material): nothing on pick, shuffle, rack or chrome taps. */
function pattern(name: FxName, opts: FxOptions, firstLow: boolean): number | number[] | null {
  switch (name) {
    case 'place':
      return 6;
    case 'commit':
      return 12;
    case 'reveal':
      return opts.mine ? 10 : null;
    case 'invalid':
      return [18, 40, 18];
    case 'bingo':
      return opts.mine === false ? null : [12, 50, 24];
    case 'go':
      return 8;
    case 'low':
      return firstLow ? 15 : null; // once, at the start of the last ten seconds
    case 'win':
      return [10, 40, 20];
    default:
      return null;
  }
}

function sounds(name: FxName, opts: FxOptions): Hit[] {
  const n = opts.n ?? 1;
  switch (name) {
    case 'pick':
      return recipes.pick();
    case 'place':
      return recipes.place();
    case 'rack':
      return recipes.rack();
    case 'recall':
      return recipes.recall(n);
    case 'shuffle':
      return recipes.shuffle();
    case 'commit':
      return recipes.commit(n);
    case 'reveal':
      return recipes.reveal(n);
    case 'bingo':
      return recipes.bingo(opts.mine !== false, 0);
    case 'invalid':
      return recipes.invalid();
    case 'exchange':
      return recipes.exchange();
    case 'pass':
      return recipes.pass();
    case 'turn':
      return recipes.turn();
    case 'deal':
      return recipes.deal(opts.n ?? 7);
    case 'count':
      return recipes.count(n);
    case 'go':
      return recipes.go();
    case 'low':
      return recipes.low(tock);
    case 'tick':
      return recipes.tick();
    case 'joined':
    case 'restored':
      return recipes.joined();
    case 'lost':
      return recipes.lost();
    case 'win':
      return recipes.win();
    case 'lose':
      return recipes.lose();
  }
}

function cancelPending(): void {
  if (visible()) return;
  for (const id of pending) window.clearTimeout(id);
  pending.clear();
}

function buzz(p: number | number[], afterMs: number): void {
  if (!haptics || !canVibrate || !visible()) return;
  // Chrome blocks (and warns about) vibrate before the page's first user activation.
  const ua = (navigator as Navigator & { userActivation?: { hasBeenActive: boolean } }).userActivation;
  if (ua && !ua.hasBeenActive) return;
  const run = () => {
    try {
      if (haptics && visible()) navigator.vibrate(p);
    } catch {
      // never throws
    }
  };
  if (afterMs <= 0) return run();
  if (!listening && typeof document !== 'undefined') {
    listening = true;
    document.addEventListener('visibilitychange', cancelPending);
  }
  const id = window.setTimeout(() => {
    pending.delete(id);
    run();
  }, afterMs);
  pending.add(id);
}

/** One cue, `after` seconds from now: its sound on the audio clock and its pulse on a timer, so the two line up. */
function cue(name: FxName, opts: FxOptions = {}, after = 0): void {
  try {
    let firstLow = false;
    if (name === 'low') {
      const now = performance.now();
      firstLow = now - lastLow > 1500;
      tock = firstLow ? false : !tock;
      lastLow = now;
    }
    play(shift(sounds(name, opts), after));
    const p = pattern(name, opts, firstLow);
    if (p !== null) buzz(p, after * 1000);
  } catch {
    // never throws
  }
}

/** Plays one cue now. */
export function fx(name: FxName, opts: FxOptions = {}): void {
  cue(name, opts);
}

type HistoryEvent = Extract<UiEvent, { t: 'move' | 'pass' | 'exchange' }>;
const isHistory = (e: UiEvent): e is HistoryEvent => e.t === 'move' || e.t === 'pass' || e.t === 'exchange';

/** Turns a render's events into cues (several moves in one frame play one cue). */
export function handle(events: UiEvent[], s: AppState): void {
  void s; // the events carry what the cues need
  if (!events.length) return;
  try {
    plan(events);
  } catch {
    // never throws
  }
}

/**
 * How long my own beat in this render (my word and its bingo, or my exchange) runs before the refill, in ms. plan() starts the
 * refill's deal cue after that beat, and rack.ts holds the rising tiles back by the same amount so sight and sound stay together.
 */
export function refillDelay(events: UiEvent[]): number {
  const history = events.filter(isHistory);
  const move = history.filter((e): e is Extract<HistoryEvent, { t: 'move' }> => e.t === 'move').pop();
  if (move) return move.by === 'me' ? (commitSeconds(move.cells.length) + (move.bingo ? BINGO_SECONDS : 0)) * 1000 : 0;
  const last = history[history.length - 1];
  return last?.by === 'me' && last.t === 'exchange' ? EXCHANGE_SECONDS * 1000 : 0;
}

function plan(events: UiEvent[]): void {
  let after = 0; // seconds: later cues of this render wait for the earlier ones
  const turnMine = events.some((e) => e.t === 'turn' && e.mine);

  // The table's one beat for this render: the latest word if any arrived, else the latest pass or exchange.
  const history = events.filter(isHistory);
  const moves = history.filter((e): e is Extract<HistoryEvent, { t: 'move' }> => e.t === 'move');
  const move = moves[moves.length - 1];
  if (move) {
    const n = Math.max(1, move.cells.length);
    const mine = move.by === 'me';
    cue(mine ? 'commit' : 'reveal', { n, mine: !mine && turnMine });
    after = mine ? commitSeconds(n) : revealSeconds(n);
    if (move.bingo) {
      cue('bingo', { mine }, after);
      after += BINGO_SECONDS;
    }
  } else if (history.length) {
    const last = history[history.length - 1];
    if (last.by === 'me') {
      cue(last.t === 'exchange' ? 'exchange' : 'pass');
      after = last.t === 'exchange' ? EXCHANGE_SECONDS : 0.1;
    } else if (turnMine) {
      cue('turn');
      after = 0.2;
    }
  }

  let ticked = false;
  const links = new Set<string>();
  for (const e of events) {
    switch (e.t) {
      case 'deal':
        if (!e.silent) cue('deal', { n: e.ids.length }, after);
        break;
      case 'draw':
        cue('deal', { n: e.ids.length }, after);
        after += (T.stagger.deal * (e.ids.length - 1) + T.dur.rise) / 1000;
        break;
      case 'reject':
        cue('invalid');
        break;
      case 'ready':
      case 'rules':
        if (e.by === 'them' && !ticked) {
          ticked = true;
          cue('tick');
        }
        break;
      case 'link':
        if (!links.has(e.status)) {
          links.add(e.status);
          cue(e.status);
        }
        break;
      case 'over':
        cue(e.result === 'win' || e.result === 'solo' ? 'win' : 'lose', {}, after);
        break;
      default:
        break;
    }
  }
}

/** Applies the device switches from prefs; called on every render. */
export function setFx(p: { sound: boolean; haptics: boolean }): void {
  haptics = p.haptics;
  setSound(p.sound);
}

/** Call synchronously inside the click that turns Sound on: unlocks audio on that gesture and plays a short preview. */
export function primeAudio(): void {
  try {
    prime(recipes.place());
  } catch {
    // never throws
  }
}
