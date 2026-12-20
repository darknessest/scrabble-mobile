// Migration of the previous app's 'last-session' snapshot (IndexedDB version 3) into a schema 4 Snapshot.
// Only solo and host games carry the full state; a client re-syncs from its host, so its snapshot is dropped.

import type { Board, EndReason, GameEnded, GameState, HistoryEntry, LastMove, PlayerId, Tile } from '../core/types';
import { endIfScoreless } from '../core/rules';
import type { Snapshot } from './persist';

interface LegacyTile {
  id: string;
  letter: string; // ' ' for an unassigned blank
  value: number;
  blank?: boolean;
}

type LegacyHistoryEntry =
  | { type: 'MOVE'; moveNumber: number; playerId: string; scoreDelta: number; words: string[]; placedTiles: number; timestamp: number }
  | { type: 'PASS'; moveNumber: number; playerId: string; timestamp: number }
  | { type: 'EXCHANGE'; moveNumber: number; playerId: string; exchangedTiles: number; timestamp: number };

interface LegacyState {
  sessionId: string;
  language: string;
  board: Array<Array<{ tile: LegacyTile | null }>>;
  bag: LegacyTile[];
  racks: Record<string, LegacyTile[]>;
  scores: Record<string, number>;
  currentPlayer: string;
  players: string[];
  moveNumber: number;
  lastMove?: { moveNumber: number; playerId: string; placed: Array<{ x: number; y: number }> } | null;
  history: LegacyHistoryEntry[];
}

interface LegacyMeta {
  mode: 'solo' | 'host' | 'client';
  localPlayerId: string;
  minWordLength?: number;
  timerEnabled?: boolean;
  timerDurationSec?: number;
  turnDeadline?: number | null;
  lastTurnEvent?: { type: 'timeout'; playerId: string; moveNumber: number };
  gameOver?: { reason: 'four_passes' | 'no_moves_bag_empty' | 'rack_empty_bag_empty' };
  russianDictionaryVariant?: 'full' | 'strict';
  readyState?: Record<string, boolean>;
  /** undefined: started (pre-ready-gate snapshot); null: waiting for both players to be ready. */
  gameStartAt?: number | null;
  rematch?: { requestedBy: Record<string, boolean> };
}

interface LegacyPayload {
  state: LegacyState;
  meta: LegacyMeta;
  labels?: Record<string, string>;
}

const END_REASONS: Record<NonNullable<LegacyMeta['gameOver']>['reason'], EndReason> = {
  four_passes: 'scoreless_turns',
  rack_empty_bag_empty: 'out_of_tiles',
  no_moves_bag_empty: 'no_moves',
};

/** Returns null for client snapshots and for records that do not have the expected shape. */
export function migrateLegacySession(record: unknown): Snapshot | null {
  try {
    return migrate(record);
  } catch (err) {
    console.warn('[persist] dropping unreadable legacy snapshot', err);
    return null;
  }
}

function migrate(record: unknown): Snapshot | null {
  // Stored as { key, payload, savedAt, ... } by the last version, as the bare payload by older ones.
  const wrapper = record as { payload?: LegacyPayload; savedAt?: number };
  const { state, meta, labels = {} } = wrapper.payload ?? (record as LegacyPayload);
  const savedAt = typeof wrapper.savedAt === 'number' ? wrapper.savedAt : Date.now();
  if (meta.mode !== 'solo' && meta.mode !== 'host') return null;
  if (state.language !== 'en' && state.language !== 'ru') return null;
  if (!state.players.includes(meta.localPlayerId)) return null;

  const { players, scores } = state;
  const racks: Record<PlayerId, Tile[]> = {};
  for (const p of players) racks[p] = (state.racks[p] ?? []).map(looseTile);
  const history = state.history.map(historyEntry);
  const minWordLength = Math.max(2, Math.floor(Number(meta.minWordLength) || 2));
  const ended = meta.gameOver ? endedState(END_REASONS[meta.gameOver.reason], players, racks, scores) : null;

  const game: GameState = endIfScoreless({
    sessionId: state.sessionId,
    language: state.language,
    rules: { minWordLength },
    players,
    board: state.board.map((row) => row.map((cell) => (cell.tile ? boardTile(cell.tile) : null))) as Board,
    bag: state.bag.map(looseTile),
    racks,
    scores: { ...scores },
    currentPlayer: state.currentPlayer,
    moveNumber: state.moveNumber,
    scorelessTurns: trailingScoreless(state.history),
    lastMove: lastMove(state.lastMove, history),
    history,
    ended,
  });

  const twoPlayer = players.length === 2;
  const started = !twoPlayer || meta.gameStartAt !== null;
  const timerOn = Boolean(meta.timerEnabled);
  return {
    schema: 4,
    savedAt,
    role: meta.mode,
    me: meta.localPlayerId,
    session: {
      id: state.sessionId,
      settings: {
        language: state.language,
        ruVariant: meta.russianDictionaryVariant === 'strict' ? 'strict' : 'full',
        minWordLength,
        timer: { enabled: timerOn, seconds: Math.min(600, Math.max(60, meta.timerDurationSec ?? 300)) },
      },
      names: Object.fromEntries(players.map((p) => [p, labels[p] ?? p])),
      ready: twoPlayer ? Object.fromEntries(players.map((p) => [p, started || Boolean(meta.readyState?.[p])])) : {},
      started,
      rematch: { ...meta.rematch?.requestedBy },
      rev: 0,
      lastTimeout: meta.lastTurnEvent ? { player: meta.lastTurnEvent.playerId, moveNumber: meta.lastTurnEvent.moveNumber } : null,
    },
    game,
    view: null,
    room: null,
    turnMsLeft: timerOn && !ended && typeof meta.turnDeadline === 'number' ? Math.max(0, meta.turnDeadline - savedAt) : null,
  };
}

/** A tile on a rack or in the bag: a blank has no letter yet. */
function looseTile(t: LegacyTile): Tile {
  return t.blank ? { id: t.id, letter: '', value: 0, blank: true } : { id: t.id, letter: t.letter, value: t.value };
}

/** A tile on the board: a blank keeps its assigned letter. */
function boardTile(t: LegacyTile): Tile {
  return t.blank ? { id: t.id, letter: t.letter, value: 0, blank: true } : { id: t.id, letter: t.letter, value: t.value };
}

function historyEntry(e: LegacyHistoryEntry): HistoryEntry {
  const base = { moveNumber: e.moveNumber, player: e.playerId, at: e.timestamp };
  switch (e.type) {
    case 'MOVE':
      return { type: 'move', ...base, words: e.words, score: e.scoreDelta, tiles: e.placedTiles, bingo: e.placedTiles === 7 };
    case 'PASS':
      return { type: 'pass', ...base };
    case 'EXCHANGE':
      return { type: 'exchange', ...base, count: e.exchangedTiles };
  }
}

/** Passes, exchanges and zero-point moves since the last scoring move. */
function trailingScoreless(history: LegacyHistoryEntry[]): number {
  let n = 0;
  while (n < history.length) {
    const e = history[history.length - 1 - n];
    if (e.type === 'MOVE' && e.scoreDelta !== 0) break;
    n++;
  }
  return n;
}

function lastMove(legacy: LegacyState['lastMove'], history: HistoryEntry[]): LastMove | null {
  if (!legacy) return null;
  const entry = history.find((h) => h.type === 'move' && h.moveNumber === legacy.moveNumber);
  return {
    player: legacy.playerId,
    moveNumber: legacy.moveNumber,
    cells: legacy.placed,
    words: entry?.type === 'move' ? entry.words : [],
    score: entry?.type === 'move' ? entry.score : 0,
  };
}

/** The old app had already applied the end-of-game rack adjustment to the scores; recompute it for display. */
function endedState(reason: EndReason, players: PlayerId[], racks: Record<PlayerId, Tile[]>, scores: Record<PlayerId, number>): GameEnded {
  const penalties = players.map((p) => racks[p].reduce((sum, t) => sum + t.value, 0));
  const total = penalties.reduce((a, b) => a + b, 0);
  const adjustments = Object.fromEntries(players.map((p, i) => [p, (racks[p].length === 0 ? total : 0) - penalties[i]]));
  const best = Math.max(...players.map((p) => scores[p]));
  return { reason, adjustments, finalScores: { ...scores }, winners: players.filter((p) => scores[p] === best) };
}
