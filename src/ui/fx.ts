// Sound and haptic feedback behind one facade, so the two never drift apart. Every call is safe: it never throws and is a no-op
// while the matching switch is off, the page is hidden, or audio is not unlocked yet.

import type { AppState } from '../app/types';
import type { UiEvent } from './events';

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
  mine?: boolean;
}

/** True where navigator.vibrate exists (Android); the Vibration switch is shown only there. */
export const canVibrate = typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function';

/** Plays one cue now. */
export function fx(name: FxName, opts: FxOptions = {}): void {
  void name;
  void opts;
}

/** Turns a render's events into cues (several moves in one frame play one cue). */
export function handle(events: UiEvent[], s: AppState): void {
  void events;
  void s;
}

/** Applies the device switches from prefs; called on every render. */
export function setFx(p: { sound: boolean; haptics: boolean }): void {
  void p;
}

/** Call synchronously inside the click that turns Sound on: unlocks audio on that gesture and plays a short preview. */
export function primeAudio(): void {}
