import type { AppState } from '../app/types';
import type { HistoryEntry, PlayerId } from '../core/types';
import { h, icon } from './dom';

export function mmss(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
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
  if (e.type === 'move') return [h('b', {}, e.words[0] ?? ''), h('span', {}, String(e.score))];
  if (e.type === 'exchange') return [icon('swap', 'ico sm'), h('span', {}, String(e.count))];
  return [icon(e.timeout ? 'timer' : 'pass', 'ico sm')];
}

export function entryKey(e: HistoryEntry | null): string {
  return e ? `${e.moveNumber}${e.type}` : '-';
}

export function points(n: number): string {
  return `${n} point${n === 1 ? '' : 's'}`;
}
