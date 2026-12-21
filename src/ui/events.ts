// UI events derived from consecutive AppStates. The view never reaches into the store to learn what just happened: index.ts
// diffs the previous and next state once per render and hands the events to fx (sound, haptics) and to the animating views.

import type { AppState, SessionSettings } from '../app/types';
import type { EndReason, PlayerId } from '../core/types';

export type Who = 'me' | 'them';
export interface Cell {
  x: number;
  y: number;
}

export type UiEvent =
  /** The rack turned face-up for a game: Solo start, Go after the countdown, a rematch; silent on resume or a first render. */
  | { t: 'deal'; ids: string[]; silent: boolean }
  /** New tiles reached my rack after my move or exchange (ids in rack order). */
  | { t: 'draw'; ids: string[] }
  /** A word was played; cells in reading order. */
  | { t: 'move'; by: Who; player: PlayerId; cells: Cell[]; score: number; bingo: boolean }
  | { t: 'pass'; by: Who; player: PlayerId; timeout: boolean }
  | { t: 'exchange'; by: Who; player: PlayerId; count: number }
  /** Two-player: the turn changed hands (after a move, pass, exchange or timeout). */
  | { t: 'turn'; mine: boolean }
  /** Guest: the host rejected my last intent. */
  | { t: 'reject' }
  | { t: 'ready'; by: Who }
  /** The rules changed before the start or after the end (rematch rules). by: who changed them (always the authority). */
  | { t: 'rules'; changed: (keyof SessionSettings)[]; by: Who }
  /** Two-player: the ready countdown finished. */
  | { t: 'start' }
  /** Two-player link: the other device connected for the first time, the link dropped, or it came back. */
  | { t: 'link'; status: 'joined' | 'lost' | 'restored' }
  | { t: 'over'; result: 'win' | 'lose' | 'draw' | 'solo'; reason: EndReason };

/** Pure: what happened between `prev` and `next`. Emits nothing (except a silent deal) on a first render or a role change. */
export function diffEvents(prev: AppState | null, next: AppState): UiEvent[] {
  void prev;
  void next;
  return [];
}
