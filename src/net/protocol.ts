// Game protocol over the RTCDataChannel (reliable + ordered). JSON messages.
// The host is authoritative. The client only sends intents and drafts; the host never trusts
// any player id from the wire: every client message is attributed to the session's remote player.

import type { Action, DraftTile, GameView, Language, MoveError, PlayerId, RuVariant } from '../core/types';

export const PROTOCOL_VERSION = 2;

export interface SessionSettings {
  language: Language;
  ruVariant: RuVariant;
  minWordLength: number; // >= 2
  timer: { enabled: boolean; seconds: number }; // seconds clamped to 60..600
}

/** Host-owned session info, mirrored to the client. */
export interface SessionInfo {
  id: string; // equals GameState.sessionId of the current game; changes on rematch
  settings: SessionSettings;
  names: Record<PlayerId, string>;
  /** Two-player only: pre-game ready flags. Solo sessions start immediately. */
  ready: Record<PlayerId, boolean>;
  started: boolean; // true once the ready countdown finished (always true in solo)
  rematch: Record<PlayerId, boolean>;
  /** Games won in this session (a draw counts for nobody). Optional: older builds neither send nor read it; missing is 0. */
  wins?: Record<PlayerId, number>;
  /** Monotonic revision, incremented by the host on every change it broadcasts. */
  rev: number;
  /** Set when the host auto-passed someone on timeout; the app shows a one-off toast per (player, moveNumber). */
  lastTimeout: { player: PlayerId; moveNumber: number } | null;
}

/** Durations are relative to the moment the message was sent, so device clock skew does not matter. */
export interface ClockInfo {
  turnMsLeft: number | null; // null when the timer is off, paused or the game is over
  startMsLeft: number | null; // countdown to game start after both players are ready
}

/** The sender leaves on purpose (never sent on a reload or a drop). Older builds ignore it. */
export interface Bye {
  t: 'bye';
}

export type HostMessage =
  | { t: 'state'; v: typeof PROTOCOL_VERSION; session: SessionInfo; view: GameView; clock: ClockInfo }
  | { t: 'reject'; error: MoveError; word?: string; moveNumber: number }
  | { t: 'draft'; tiles: DraftTile[]; moveNumber: number }
  | Bye;

export type ClientIntent =
  | { type: 'action'; moveNumber: number; action: Exclude<Action, { type: 'timeout' }> }
  /**
   * rev: the SessionInfo.rev the guest was shown; the host ignores a ready or rematch older than its last rules change.
   * rules: the rules the guest was shown; the host ignores consent to any other rules (a rev alone is re-issued after a host
   * restart that lost its last save). A missing rev or rules (an older build) is accepted.
   */
  | { type: 'ready'; rev?: number; rules?: SessionSettings }
  | { type: 'rematch'; rev?: number; rules?: SessionSettings };

export type ClientMessage =
  | { t: 'hello'; v: typeof PROTOCOL_VERSION; name: string; sessionId: string | null }
  | { t: 'intent'; intent: ClientIntent }
  | { t: 'draft'; tiles: DraftTile[]; moveNumber: number }
  | Bye;

export type WireMessage = HostMessage | ClientMessage;
