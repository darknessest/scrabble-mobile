import { BOARD_SIZE, CENTER, PREMIUMS, emptyBoard } from './board';
import { alphabet, createBag, shuffle } from './tiles';
import type {
  Action,
  ApplyResult,
  Board,
  EndReason,
  Evaluation,
  GameState,
  GameView,
  Language,
  MoveError,
  Placement,
  PlayerId,
  Rules,
  Tile,
  WordList,
  WordScore
} from './types';

const RACK_SIZE = 7;
const BINGO_BONUS = 50;

export interface PlacedTile {
  x: number;
  y: number;
  tile: Tile;
}

export type Resolution = { ok: true; tiles: PlacedTile[] } | { ok: false; error: MoveError };

type Cell = { x: number; y: number };

export function newGame(options: {
  sessionId: string;
  players: PlayerId[];
  language: Language;
  rules: Rules;
  rng?: () => number;
}): GameState {
  const { sessionId, players, language, rules, rng } = options;
  const bag = createBag(language, rng);
  const racks: Record<PlayerId, Tile[]> = {};
  const scores: Record<PlayerId, number> = {};
  for (const player of players) {
    racks[player] = draw(bag, RACK_SIZE);
    scores[player] = 0;
  }
  return {
    sessionId,
    language,
    rules: { ...rules },
    players: [...players],
    board: emptyBoard(),
    bag,
    racks,
    scores,
    currentPlayer: players[0],
    moveNumber: 0,
    scorelessTurns: 0,
    lastMove: null,
    history: [],
    ended: null
  };
}

/** Turns wire placements into board tiles. Letters and values always come from the rack. */
export function resolvePlacements(rack: Tile[], placements: Placement[], language: Language): Resolution {
  if (placements.length === 0) return { ok: false, error: 'no_tiles' };
  const letters = alphabet(language);
  const cells = new Set<number>();
  const ids = new Set<string>();
  const tiles: PlacedTile[] = [];
  for (const { x, y, tileId, letter } of placements) {
    if (!isCell(x, y)) return { ok: false, error: 'bad_cell' };
    if (cells.has(y * BOARD_SIZE + x)) return { ok: false, error: 'duplicate_cell' };
    cells.add(y * BOARD_SIZE + x);
    const tile = ids.has(tileId) ? undefined : rack.find((t) => t.id === tileId);
    if (!tile) return { ok: false, error: 'not_in_rack' };
    ids.add(tileId);
    if (tile.blank) {
      if (typeof letter !== 'string' || !letters.includes(letter)) return { ok: false, error: 'bad_letter' };
      tiles.push({ x, y, tile: { ...tile, letter, value: 0 } });
    } else {
      // A non-blank may echo its own letter; anything else is a forged letter.
      if (letter !== undefined && letter !== tile.letter) return { ok: false, error: 'bad_letter' };
      tiles.push({ x, y, tile: { ...tile } });
    }
  }
  return { ok: true, tiles };
}

export function evaluate(board: Board, tiles: PlacedTile[], words: WordList | null, rules: Rules): Evaluation {
  if (tiles.length === 0) return { ok: false, error: 'no_tiles' };
  const grid = board.map((row) => row.slice());
  for (const { x, y, tile } of tiles) {
    if (!isCell(x, y)) return { ok: false, error: 'bad_cell' };
    if (board[y][x]) return { ok: false, error: 'occupied', cells: [{ x, y }] };
    if (grid[y][x]) return { ok: false, error: 'duplicate_cell', cells: [{ x, y }] };
    grid[y][x] = tile;
  }

  const horizontal = tiles.every((t) => t.y === tiles[0].y);
  const vertical = tiles.every((t) => t.x === tiles[0].x);
  if (!horizontal && !vertical) return { ok: false, error: 'not_aligned' };
  // A single tile may form words both ways; the longer one is the main word.
  const across =
    tiles.length === 1 ? run(grid, tiles[0], true).length >= run(grid, tiles[0], false).length : horizontal;
  const main = run(grid, tiles[0], across);
  if (!tiles.every((t) => main.some((c) => c.x === t.x && c.y === t.y))) return { ok: false, error: 'gap' };

  if (board.every((row) => row.every((cell) => cell === null))) {
    if (!tiles.some((t) => t.x === CENTER && t.y === CENTER)) return { ok: false, error: 'must_cover_center' };
  } else if (!tiles.some(({ x, y }) => [board[y - 1]?.[x], board[y + 1]?.[x], board[y][x - 1], board[y][x + 1]].some(Boolean))) {
    return { ok: false, error: 'not_connected' };
  }

  if (main.length < 2 || main.length < rules.minWordLength) {
    return { ok: false, error: 'too_short', word: spell(grid, main), cells: main };
  }
  const runs = [main, ...tiles.map((t) => run(grid, t, !across)).filter((r) => r.length >= 2)];

  const fresh = new Set(tiles.map((t) => t.y * BOARD_SIZE + t.x));
  const scored: WordScore[] = [];
  for (const cells of runs) {
    const word = spell(grid, cells);
    if (words && !words.has(word)) return { ok: false, error: 'invalid_word', word, cells };
    scored.push({ word, cells, score: scoreRun(grid, cells, fresh) });
  }
  const bingo = tiles.length === RACK_SIZE;
  const score = scored.reduce((sum, w) => sum + w.score, 0) + (bingo ? BINGO_BONUS : 0);
  return { ok: true, words: scored, score, bingo, cells: tiles.map(({ x, y }) => ({ x, y })) };
}

export function applyAction(state: GameState, actor: PlayerId, action: Action, words: WordList | null): ApplyResult {
  if (state.ended) return { ok: false, error: 'game_over' };
  // A timeout is the host passing on behalf of whoever is to move.
  if (action.type !== 'timeout' && actor !== state.currentPlayer) return { ok: false, error: 'not_your_turn' };
  const player = state.currentPlayer;
  const at = Date.now();

  if (action.type === 'move') {
    if (!words) return { ok: false, error: 'no_dictionary' };
    const resolved = resolvePlacements(state.racks[player], action.placements, state.language);
    if (!resolved.ok) return resolved;
    const evaluation = evaluate(state.board, resolved.tiles, words, state.rules);
    if (!evaluation.ok) return { ok: false, error: evaluation.error, word: evaluation.word };

    const next = structuredClone(state);
    for (const { x, y, tile } of resolved.tiles) next.board[y][x] = tile;
    const used = new Set(resolved.tiles.map((t) => t.tile.id));
    const rack = next.racks[player].filter((t) => !used.has(t.id));
    rack.push(...draw(next.bag, RACK_SIZE - rack.length));
    next.racks[player] = rack;
    next.scores[player] += evaluation.score;
    next.moveNumber += 1;
    // A zero-point move (blanks only) is a scoreless turn too.
    next.scorelessTurns = evaluation.score === 0 ? next.scorelessTurns + 1 : 0;
    const played = evaluation.words.map((w) => w.word);
    next.lastMove = { player, moveNumber: next.moveNumber, cells: evaluation.cells, words: played, score: evaluation.score };
    next.history.push({
      type: 'move',
      moveNumber: next.moveNumber,
      player,
      words: played,
      score: evaluation.score,
      tiles: resolved.tiles.length,
      bingo: evaluation.bingo,
      at
    });
    next.currentPlayer = following(next, player);
    // The rack can only stay empty after drawing when the bag is empty too.
    if (rack.length === 0) finish(next, 'out_of_tiles', player);
    else if (next.scorelessTurns >= 2 * next.players.length) finish(next, 'scoreless_turns', null);
    return { ok: true, state: next, evaluation };
  }

  let next: GameState;
  if (action.type === 'exchange') {
    if (state.bag.length < RACK_SIZE) return { ok: false, error: 'bag_too_small' };
    const ids = action.tileIds;
    if (ids.length === 0) return { ok: false, error: 'no_tiles' };
    if (new Set(ids).size !== ids.length || !ids.every((id) => state.racks[player].some((t) => t.id === id))) {
      return { ok: false, error: 'not_in_rack' };
    }
    next = structuredClone(state);
    const returned = next.racks[player].filter((t) => ids.includes(t.id));
    // Draw before returning, so the player cannot draw their own tiles back.
    next.racks[player] = next.racks[player].filter((t) => !ids.includes(t.id)).concat(draw(next.bag, returned.length));
    next.bag.push(...returned);
    shuffle(next.bag);
    next.moveNumber += 1;
    next.history.push({ type: 'exchange', moveNumber: next.moveNumber, player, count: returned.length, at });
  } else {
    next = structuredClone(state);
    next.moveNumber += 1;
    next.history.push(
      action.type === 'timeout'
        ? { type: 'pass', moveNumber: next.moveNumber, player, timeout: true, at }
        : { type: 'pass', moveNumber: next.moveNumber, player, at }
    );
  }
  next.scorelessTurns += 1;
  next.currentPlayer = following(next, player);
  if (next.scorelessTurns >= 2 * next.players.length) finish(next, 'scoreless_turns', null);
  return { ok: true, state: next };
}

/** Ends a game whose scoreless streak already reached the limit (a migrated save can arrive that way). */
export function endIfScoreless(state: GameState): GameState {
  if (state.ended || state.scorelessTurns < 2 * state.players.length) return state;
  const next = structuredClone(state);
  finish(next, 'scoreless_turns', null);
  return next;
}

/** Ends the game because nobody can move (reported by the endgame scan). */
export function endNoMoves(state: GameState): GameState {
  if (state.ended) return state;
  const next = structuredClone(state);
  finish(next, 'no_moves', null);
  return next;
}

export function toView(state: GameState, viewer: PlayerId): GameView {
  const { bag, racks, ...shared } = structuredClone(state);
  const rackCounts: Record<PlayerId, number> = {};
  for (const player of state.players) rackCounts[player] = racks[player]?.length ?? 0;
  return { ...shared, viewer, bagCount: bag.length, rack: racks[viewer] ?? [], rackCounts };
}

/** Applies the end-of-game rack adjustments to `state` (a private copy) and marks it ended. */
function finish(state: GameState, reason: EndReason, wentOut: PlayerId | null): void {
  const adjustments: Record<PlayerId, number> = {};
  let leftover = 0;
  for (const player of state.players) {
    const value = state.racks[player].reduce((sum, t) => sum + t.value, 0);
    adjustments[player] = value > 0 ? -value : 0;
    leftover += value;
  }
  if (wentOut !== null) adjustments[wentOut] = leftover;
  for (const player of state.players) state.scores[player] += adjustments[player];
  const best = Math.max(...state.players.map((p) => state.scores[p]));
  state.ended = {
    reason,
    adjustments,
    finalScores: { ...state.scores },
    winners: state.players.filter((p) => state.scores[p] === best)
  };
}

function following(state: GameState, player: PlayerId): PlayerId {
  return state.players[(state.players.indexOf(player) + 1) % state.players.length];
}

function draw(bag: Tile[], count: number): Tile[] {
  return bag.splice(Math.max(0, bag.length - count));
}

function isCell(x: number, y: number): boolean {
  return Number.isInteger(x) && Number.isInteger(y) && x >= 0 && x < BOARD_SIZE && y >= 0 && y < BOARD_SIZE;
}

/** The maximal line of tiles through `from`, horizontal when `across`. */
function run(grid: Board, from: Cell, across: boolean): Cell[] {
  const dx = across ? 1 : 0;
  const dy = across ? 0 : 1;
  let { x, y } = from;
  while (grid[y - dy]?.[x - dx]) {
    x -= dx;
    y -= dy;
  }
  const cells: Cell[] = [];
  for (; grid[y]?.[x]; x += dx, y += dy) cells.push({ x, y });
  return cells;
}

function spell(grid: Board, cells: Cell[]): string {
  return cells.map(({ x, y }) => grid[y][x]!.letter).join('');
}

/** Letter premiums count only under new tiles; word premiums multiply the word once per new tile on them. */
function scoreRun(grid: Board, cells: Cell[], fresh: Set<number>): number {
  let sum = 0;
  let multiplier = 1;
  for (const { x, y } of cells) {
    const value = grid[y][x]!.value;
    if (!fresh.has(y * BOARD_SIZE + x)) {
      sum += value;
      continue;
    }
    const premium = PREMIUMS[y][x];
    sum += value * (premium === 'DL' ? 2 : premium === 'TL' ? 3 : 1);
    multiplier *= premium === 'TW' ? 3 : premium === 'DW' || premium === 'CENTER' ? 2 : 1;
  }
  return sum * multiplier;
}
