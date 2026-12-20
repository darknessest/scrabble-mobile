// Core game types. Pure data: no DOM, no network, no storage.

export type Language = 'en' | 'ru';
export type RuVariant = 'full' | 'strict';
export type Premium = 'TW' | 'DW' | 'TL' | 'DL' | 'CENTER';

/** Player ids are fixed: 'p1' in solo, 'host' and 'client' in a two-player session. */
export type PlayerId = string;

export interface Tile {
  id: string;
  /** Uppercase letter. For a blank on a rack this is '' (unassigned); on the board it is the assigned letter. */
  letter: string;
  value: number;
  blank?: true;
}

/** A placement as sent by a player: refers to a rack tile by id. `letter` is required for blanks; omit it otherwise (a letter that differs from the tile's own is rejected). */
export interface Placement {
  x: number;
  y: number;
  tileId: string;
  letter?: string;
}

/** Display-only tile used for the opponent's in-progress draft (ghost tiles). Never trusted for game logic. */
export interface DraftTile {
  x: number;
  y: number;
  letter: string;
  value: number;
  blank?: true;
}

export type Board = (Tile | null)[][]; // board[y][x], 15x15

export interface Rules {
  /** Minimum length of the main word of a move. Always >= 2. */
  minWordLength: number;
}

export type EndReason = 'scoreless_turns' | 'out_of_tiles' | 'no_moves';

export interface GameEnded {
  reason: EndReason;
  /** Points subtracted (negative) or added (positive) at game end per player. */
  adjustments: Record<PlayerId, number>;
  finalScores: Record<PlayerId, number>;
  winners: PlayerId[]; // more than one on a draw
}

export type HistoryEntry =
  | { type: 'move'; moveNumber: number; player: PlayerId; words: string[]; score: number; tiles: number; bingo: boolean; at: number }
  | { type: 'pass'; moveNumber: number; player: PlayerId; timeout?: true; at: number }
  | { type: 'exchange'; moveNumber: number; player: PlayerId; count: number; at: number };

export interface LastMove {
  player: PlayerId;
  moveNumber: number;
  cells: Array<{ x: number; y: number }>;
  words: string[];
  score: number;
}

/** Full authoritative state. Lives only on the host (or the solo device). */
export interface GameState {
  sessionId: string;
  language: Language;
  rules: Rules;
  players: PlayerId[];
  board: Board;
  bag: Tile[];
  racks: Record<PlayerId, Tile[]>;
  scores: Record<PlayerId, number>;
  currentPlayer: PlayerId;
  /** Increments on every successful move, pass or exchange. */
  moveNumber: number;
  /** Consecutive scoreless turns (pass, exchange, timeout). Reset by a scoring move. */
  scorelessTurns: number;
  lastMove: LastMove | null;
  history: HistoryEntry[]; // uncapped
  ended: GameEnded | null;
}

/** What one player is allowed to see. The host renders from its own view too. */
export interface GameView extends Omit<GameState, 'bag' | 'racks'> {
  viewer: PlayerId;
  bagCount: number;
  rack: Tile[]; // viewer's own rack only
  rackCounts: Record<PlayerId, number>;
}

export type Action =
  | { type: 'move'; placements: Placement[] }
  | { type: 'pass' }
  | { type: 'exchange'; tileIds: string[] }
  | { type: 'timeout' }; // host-only: auto-pass of the current player

export type MoveError =
  | 'game_over'
  | 'not_your_turn'
  | 'no_tiles'
  | 'bad_cell'
  | 'duplicate_cell'
  | 'not_in_rack'
  | 'bad_letter'
  | 'occupied'
  | 'not_aligned'
  | 'gap'
  | 'must_cover_center'
  | 'not_connected'
  | 'too_short'
  | 'invalid_word'
  | 'bag_too_small'
  | 'no_dictionary';

export interface WordScore {
  word: string;
  cells: Array<{ x: number; y: number }>;
  score: number;
}

export type Evaluation =
  | { ok: true; words: WordScore[]; score: number; bingo: boolean; cells: Array<{ x: number; y: number }> }
  | { ok: false; error: MoveError; word?: string; cells?: Array<{ x: number; y: number }> };

export type ApplyResult =
  | { ok: true; state: GameState; evaluation?: Evaluation & { ok: true } }
  | { ok: false; error: MoveError; word?: string };

/** Synchronous word lookup. Words are uppercase. */
export interface WordList {
  has(word: string): boolean;
}
