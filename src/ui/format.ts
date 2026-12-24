import type { AppState } from '../app/types';
import { TILE_SETS } from '../core/tiles';
import type { GameView, HistoryEntry, PlayerId } from '../core/types';
import { h, icon } from './dom';
import type { IconName } from './icons';

export function mmss(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** ms until mmss(left) reads differently, for a clock running down. */
export const nextSecond = (left: number): number => left % 1000 || 1000;

/** A score or an adjustment in digits, with a real minus sign ('-' is a hyphen); `plus` also signs a gain: '+8', '−3'. */
export function num(n: number, plus = false): string {
  return n < 0 ? `−${-n}` : `${plus && n > 0 ? '+' : ''}${n}`;
}

export function nameOf(s: AppState, id: PlayerId | null): string {
  if (!id) return '';
  return s.session?.names[id] || (id === s.me ? s.prefs.name : '') || '?';
}

export function cellName(x: number, y: number): string {
  return String.fromCharCode(65 + x) + (y + 1);
}

/** Columns in display order: me first, then the opponent (if any). */
export function seats(s: AppState): PlayerId[] {
  return [s.me, s.opponent].filter((p): p is PlayerId => p !== null);
}

/** Score-pad rows: row i holds each player's i-th turn, one column per seat. */
export function scoreRows(history: HistoryEntry[], cols: PlayerId[]): (HistoryEntry | null)[][] {
  const rows: (HistoryEntry | null)[][] = [];
  const turns = new Map<PlayerId, number>();
  for (const e of history) {
    const col = cols.indexOf(e.player);
    if (col < 0) continue;
    const row = turns.get(e.player) ?? 0;
    turns.set(e.player, row + 1);
    rows[row] ??= cols.map(() => null);
    rows[row][col] = e;
  }
  return rows;
}

/** Compact rendering of one turn: WORD +score, or an icon for pass / exchange / timeout. */
export function entryNodes(e: HistoryEntry | null): Node[] {
  if (!e) return [];
  if (e.type === 'move') return [h('b', {}, e.words[0] ?? ''), h('span', {}, num(e.score))];
  if (e.type === 'exchange') return [icon('swap', 'ico sm'), h('span', {}, String(e.count))];
  return [icon(e.timeout ? 'timer' : 'pass', 'ico sm')];
}

export function entryKey(e: HistoryEntry | null): string {
  return e ? `${e.moveNumber}${e.type}` : '-';
}

/**
 * Waiting will not bring the friend back: the link has given up, or it was made on the same Wi-Fi, where only a new pair of codes
 * makes another (a dropped one mends itself or fails).
 */
export function linkOver({ link, pair }: AppState): boolean {
  const { status } = link;
  return status === 'failed' || status === 'closed' || status === 'idle' || (pair.method === 'manual' && status !== 'connected' && status !== 'reconnecting');
}

/**
 * What a.reconnect() does, as a button says it: the same room once more, or on the same Wi-Fi a new pair of codes. The spoken name
 * begins with the words on the button, for voice control.
 */
export function relink(s: AppState): { icon: IconName; label: string; aria: string } {
  const friend = nameOf(s, s.opponent);
  if (s.pair.method !== 'manual') return { icon: 'again', label: 'Retry', aria: `Retry. Connect to ${friend} again` };
  if (s.role === 'host') return { icon: 'host', label: 'New code', aria: `New code for ${friend}` };
  return { icon: 'scan', label: 'Scan code', aria: `Scan code on ${friend}'s phone` };
}

export function points(n: number): string {
  return `${num(n)} point${n === 1 ? '' : 's'}`;
}

export const tileCount = (n: number): string => `${n} tile${n === 1 ? '' : 's'}`;

/**
 * The game is over and its scores include the leftover-tile adjustments. False while index.ts holds the results back after the
 * last word (it passes the pre-adjustment scores then): a winner's crown and the adjustments wait for this.
 */
export function tallied(v: GameView): boolean {
  const end = v.ended;
  return !!end && v.players.every((p) => v.scores[p] === end.finalScores[p]);
}

/**
 * Tiles I have not seen, per letter in tile-set order ('' is the blank, last): the tile set minus the board (a blank on the
 * board counts as a blank, not as its letter) minus my rack. What the bag and the opponent's rack hold between them.
 */
export function unseen(v: GameView): { letter: string; count: number }[] {
  const left = new Map(TILE_SETS[v.language].map((t) => [t.letter, t.count]));
  const take = (letter: string) => {
    const n = left.get(letter);
    if (n !== undefined) left.set(letter, Math.max(0, n - 1));
  };
  for (const row of v.board) for (const t of row) if (t) take(t.blank ? '' : t.letter);
  for (const t of v.rack) take(t.blank ? '' : t.letter);
  return [...left].map(([letter, count]) => ({ letter, count }));
}
