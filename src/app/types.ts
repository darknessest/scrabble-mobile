// Contract between the app layer (src/app) and the view layer (src/ui).
// The view renders AppState and calls AppActions. It never touches game rules, network or storage directly.

import type { DraftTile, Evaluation, GameView, Language, MoveError, PlayerId, RuVariant } from '../core/types';
import type { SessionInfo, SessionSettings } from '../net/protocol';

export type Role = 'solo' | 'host' | 'client';
export type Screen = 'home' | 'pair' | 'game';
/** The table by day or by night; 'auto' follows the system. */
export type Theme = 'auto' | 'light' | 'dark';
export type DictKey = 'en' | 'ru' | 'ru-strict';
export type DictState = 'unknown' | 'missing' | 'downloading' | 'ready' | 'error';

/** Connection state in plain terms. 'reconnecting' covers transient ICE drops and relay re-joins. */
export type LinkStatus = 'idle' | 'waiting' | 'connecting' | 'connected' | 'reconnecting' | 'failed' | 'closed';

export interface LocalPlacement {
  x: number;
  y: number;
  tileId: string;
  letter: string; // resolved display letter (assigned letter for blanks)
  value: number;
  blank?: true;
}

export interface PairState {
  /** 'relay' = room code + join link (needs internet once); 'manual' = two-QR offline/same Wi-Fi exchange. */
  method: 'relay' | 'manual';
  room: string | null; // e.g. 'K7Q-XM2' (display form)
  joinUrl: string | null; // QR content for relay method
  offerCode: string | null; // manual: the host's offer (the host shows it; a client holds the one it answers, null when it needs one)
  answerCode: string | null; // manual: client shows this
  awaitingAnswer: boolean; // manual host waits for the client's answer code
  relayAvailable: boolean; // VITE_RELAY_URL configured and navigator.onLine
  error: string | null; // short, user-facing
}

export interface Toast {
  id: number;
  text: string;
  tone: 'info' | 'good' | 'bad';
}

/** Longest player name, in characters: prefs, the hello message and every name input. */
export const NAME_MAX = 16;

/** One resumable game on Home. */
export interface SavedGame {
  summary: string; // "142 : 118 · Sam", my score first; solo: "142"
  spoken: string; // the same in full: "Alex 142, Sam 118"
  moves: number; // turns played; 0 = nothing to lose by replacing it
  ended: boolean; // only a game with a friend: its results (and the rematch) can still be opened
  savedAt: number; // ms since the epoch
}

/** The session rev and rules a player was looking at when they agreed to play by them. */
export interface ShownRules {
  rev: number;
  settings: SessionSettings;
}

export interface AppState {
  screen: Screen;
  role: Role | null;
  me: PlayerId | null;
  opponent: PlayerId | null;
  session: SessionInfo | null;
  view: GameView | null;

  /** Local, uncommitted interaction state. Survives incoming state updates while moveNumber is unchanged. */
  local: {
    rackOrder: string[]; // tile ids in display order
    selected: string | null; // selected rack tile id
    placements: LocalPlacement[];
    evaluation: Evaluation | null; // live evaluation of placements (null when none)
    unchecked: boolean; // evaluation is ok, but no dictionary was consulted: geometry and score only, not the words
    exchange: { active: boolean; tileIds: string[] };
    awaitingHost: boolean; // client sent an intent and waits for state/reject
    rejects: number; // client: host rejections of my current move received so far; only grows (the UI diffs it)
  };
  remoteDraft: DraftTile[] | null;

  /**
   * Local wall-clock deadlines derived from ClockInfo at receive time. heldMs: the turn time left while the clock is held (the
   * other player is away, a solo hold); null while it runs and when the timer is off. Never set together with turnEndsAt.
   */
  clock: { turnEndsAt: number | null; startsAt: number | null; heldMs: number | null };

  link: { status: LinkStatus; detail: string | null };
  /** The other player left on purpose ('bye'), as opposed to a dropped link. False again once connected or on a new link. */
  gone: boolean;
  pair: PairState;

  dicts: Record<DictKey, { state: DictState; words?: number; progress?: number }>; // progress: download fraction 0..1
  /** The games Home can resume, one per kind. */
  saved: { solo: SavedGame | null; friend: SavedGame | null };
  /** Best solo scores by `${DictKey}:${minWordLength}` (this device). */
  best: Record<string, number>;
  /** The solo game that just ended set a record; previous: the one it beat (null: the first). Null in every other state. */
  newBest: { previous: number | null } | null;

  ui: {
    sheet: null | 'menu' | 'blank' | 'over' | 'bag';
    blankFor: { x: number; y: number; tileId: string } | null;
    overDismissed: boolean;
    toasts: Toast[];
  };

  diag: { log: string[]; version: string; updateReady: boolean; online: boolean };

  /** Remembered setup choices and device feedback switches (persisted in localStorage by the app layer). */
  prefs: {
    name: string;
    language: Language;
    ruVariant: RuVariant;
    minWordLength: number;
    timer: { enabled: boolean; seconds: number };
    sound: boolean;
    haptics: boolean;
    /** The '+N' chip flies to the scorer's plaque (off under reduced motion, whatever this says). A device preference only. */
    scoreFlight: boolean;
    /** A device preference only, too. */
    theme: Theme;
  };
}

export interface AppActions {
  // home / pairing
  setPrefs(patch: Partial<AppState['prefs']>): void;
  startSolo(): void;
  host(method?: 'relay' | 'manual'): void;
  /** Join by room code, join URL or manual offer code (auto-detected). */
  join(input: string): void;
  /** Manual host: apply the client's answer code. */
  acceptAnswer(code: string): void;
  setPairMethod(method: 'relay' | 'manual'): void;
  renewOffer(): void; // manual host nobody has answered yet: a new code, for the network this device is on by now
  /**
   * What `input` is, without acting on it: a room code or join link, a host's offer code, a guest's answer code, or null for
   * anything else. For scanners and code fields, so a foreign QR code or a typo never leaves the screen.
   */
  accepts(input: string): 'room' | 'offer' | 'answer' | null;
  /** Host, before the start: back to the pair screen with the same invite (the link stays; a guest connecting opens the lobby). */
  showInvite(): void;
  /** From the pair screen back to the board of a running game; the link being made goes on. */
  showTable(): void;
  resume(kind: 'solo' | 'friend'): void;
  discardSaved(kind: 'solo' | 'friend'): void;
  leave(): void; // back to home; keeps the saved game

  // rack / board
  selectTile(tileId: string | null): void;
  /**
   * Place a rack tile at a cell. For a blank without `letter`, the app opens the blank sheet. On a cell that holds my own
   * pending tile, the new tile takes the cell and the old one goes back to the rack.
   */
  place(tileId: string, x: number, y: number, letter?: string): void;
  /** Move an already placed (pending) tile to another empty cell, or trade cells with another pending tile. */
  movePlacement(fromX: number, fromY: number, toX: number, toY: number): void;
  recallAt(x: number, y: number): void;
  recallAll(): void;
  shuffle(): void;
  reorderRack(tileId: string, toIndex: number): void;
  chooseBlank(letter: string | null): void; // null cancels

  // turn actions
  play(): void;
  /** moveNumber: the move the player meant to pass; nothing happens when the game has moved on since. */
  pass(moveNumber?: number): void;
  toggleExchange(): void;
  toggleExchangeTile(tileId: string): void;
  confirmExchange(): void;

  // session
  /**
   * Authority only. Before the ready countdown (host) or after the game ended (host or solo, before the rematch is agreed):
   * changes the session's rules and remembers them in prefs. Before start a tile-set change re-deals and a min-word change
   * patches the rules; any change clears both Ready marks (before start) or the rematch marks (after the end).
   */
  setSessionSettings(patch: Partial<SessionSettings>): void;
  /**
   * shown: the session.rev and rules this player was shown (the host ignores consent to rules that changed since). A client
   * sends both, falling back to the current session when omitted; the authority's own Ready and Rematch ignore it.
   */
  ready(shown?: ShownRules): void;
  rematch(shown?: ShownRules): void;
  reconnect(): void;

  // chrome
  openSheet(sheet: AppState['ui']['sheet']): void;
  closeSheet(): void;
  dismissOver(): void;
  dismissToast(id: number): void;
  downloadDict(key: DictKey): void;
  applyUpdate(): void;
  copy(text: string): void;
}

/** Short user-facing texts for move errors. Keep to a few words. */
export type ErrorText = Record<MoveError, string>;

export type { SessionInfo, SessionSettings };
