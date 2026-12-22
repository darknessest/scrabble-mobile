// UI events derived from consecutive AppStates. The view never reaches into the store to learn what just happened: index.ts
// diffs the previous and next state once per render and hands the events to fx (sound, haptics) and to the animating views.

import type { AppState, SessionSettings } from '../app/types';
import type { EndReason, GameView, HistoryEntry, PlayerId } from '../core/types';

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
  /** A word was played; cells in reading order (of an earlier move in a catch-up: everything else that appeared, or none). */
  | { t: 'move'; by: Who; player: PlayerId; moveNumber: number; cells: Cell[]; score: number; bingo: boolean }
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

const SETTING_KEYS: (keyof SessionSettings)[] = ['language', 'ruVariant', 'minWordLength', 'timer'];

/** The rack is on show: a game view whose session has started (solo always, two-player after Go). */
const faceUp = (s: AppState | null): s is AppState & { view: GameView } => !!s?.view && !!s.session?.started;

const readingOrder = (a: Cell, b: Cell) => a.y - b.y || a.x - b.x;

/** Rack ids in display order (the local order), with any id the order does not know yet appended in rack order. */
function rackIds(s: AppState & { view: GameView }, keep: (id: string) => boolean = () => true): string[] {
  const rack = new Set(s.view.rack.map((t) => t.id));
  const ordered = s.local.rackOrder.filter((id) => rack.has(id));
  const known = new Set(ordered);
  for (const t of s.view.rack) if (!known.has(t.id)) ordered.push(t.id);
  return ordered.filter(keep);
}

function deal(prev: AppState | null, next: AppState): UiEvent[] {
  if (!faceUp(next) || (faceUp(prev) && prev.view.sessionId === next.view.sessionId)) return [];
  const v = next.view;
  const fresh = v.moveNumber === 0 && v.history.length === 0;
  // From nothing (a first render, a resume, a guest's first state) the hand is only shown, except a brand-new solo game: there
  // the Solo tap itself deals. A rematch or Go deals a fresh game out loud.
  const fromNothing = !prev?.view;
  const silent = !fresh || !prev || (fromNothing && next.role !== 'solo');
  const ids = rackIds(next);
  return ids.length ? [{ t: 'deal', ids, silent }] : [];
}

/** The entries added to the history since `prev`, with the newly occupied cells of the board split between the moves. */
function historyEvents(prev: GameView, next: GameView, me: PlayerId | null): UiEvent[] {
  const added = next.history.slice(prev.history.length);
  if (!added.length) return [];
  const who = (p: PlayerId): Who => (p === me ? 'me' : 'them');
  const moves = added.filter((e): e is Extract<HistoryEntry, { type: 'move' }> => e.type === 'move');
  const last = next.lastMove;
  const lastCells = last && moves.some((m) => m.moveNumber === last.moveNumber) ? [...last.cells].sort(readingOrder) : [];
  // Earlier moves in the same render (a hidden tab catching up) get whatever else appeared on the board.
  let rest: Cell[] = [];
  if (moves.length > 1) {
    const taken = new Set(lastCells.map((c) => c.y * 15 + c.x));
    for (let y = 0; y < next.board.length; y++) {
      for (let x = 0; x < next.board[y].length; x++) {
        if (next.board[y][x] && !prev.board[y]?.[x] && !taken.has(y * 15 + x)) rest.push({ x, y });
      }
    }
  }
  const out: UiEvent[] = [];
  for (const e of added) {
    const by = who(e.player);
    if (e.type === 'pass') out.push({ t: 'pass', by, player: e.player, timeout: !!e.timeout });
    else if (e.type === 'exchange') out.push({ t: 'exchange', by, player: e.player, count: e.count });
    else {
      const isLast = !!last && e.moveNumber === last.moveNumber;
      const cells = isLast ? lastCells : rest;
      if (!isLast) rest = [];
      out.push({ t: 'move', by, player: e.player, moveNumber: e.moveNumber, cells, score: e.score, bingo: e.bingo });
    }
  }
  return out;
}

function changedSettings(a: SessionSettings, b: SessionSettings): (keyof SessionSettings)[] {
  return SETTING_KEYS.filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k]));
}

function overEvent(next: AppState & { view: GameView }): UiEvent | null {
  const end = next.view.ended;
  if (!end) return null;
  if (next.role === 'solo' || next.view.players.length < 2) return { t: 'over', result: 'solo', reason: end.reason };
  const me = next.me;
  const result = end.winners.length > 1 ? 'draw' : me !== null && end.winners.includes(me) ? 'win' : 'lose';
  return { t: 'over', result, reason: end.reason };
}

/** Pure: what happened between `prev` and `next`. Emits nothing (except a silent deal) on a first render or a role change. */
export function diffEvents(prev: AppState | null, next: AppState): UiEvent[] {
  const out = deal(prev, next);
  // A first render, a role change, or a session that appears from nothing (join, resume): only the hand is shown.
  if (!prev || prev.role !== next.role || !prev.session || !next.session) return out;
  // A new session id (a rematch): the deal above says it all.
  if (prev.session.id !== next.session.id) return out;

  const ps = prev.session;
  const ns = next.session;
  const pv = prev.view;
  const nv = next.view;
  const sameGame = !!pv && !!nv && pv.sessionId === nv.sessionId;
  const twoPlayer = next.role === 'host' || next.role === 'client';
  const authority = next.role === 'solo' || next.role === 'host';
  const running = !!nv && ns.started && !nv.ended;
  const who = (p: PlayerId): Who => (p === next.me ? 'me' : 'them');

  if (sameGame && faceUp(prev) && faceUp(next)) {
    const before = new Set(pv.rack.map((t) => t.id));
    const ids = rackIds(next, (id) => !before.has(id));
    if (ids.length) out.push({ t: 'draw', ids });
  }

  if (sameGame && nv.history.length > pv.history.length) out.push(...historyEvents(pv, nv, next.me));

  if (sameGame && twoPlayer && running && pv.currentPlayer !== nv.currentPlayer) {
    out.push({ t: 'turn', mine: nv.currentPlayer === next.me });
  }

  // The store counts the host's rejections of my current move, so one that lands before the next frame still shows.
  if (next.role === 'client' && sameGame && next.local.rejects > prev.local.rejects) out.push({ t: 'reject' });

  for (const p of Object.keys(ns.ready)) if (ns.ready[p] && !ps.ready[p]) out.push({ t: 'ready', by: who(p) });

  if (!ns.started || nv?.ended) {
    const changed = changedSettings(ps.settings, ns.settings);
    if (changed.length) out.push({ t: 'rules', changed, by: authority ? 'me' : 'them' });
  }

  if (twoPlayer && ns.started && !ps.started) out.push({ t: 'start' });

  if (twoPlayer) {
    const was = prev.link.status === 'connected';
    const is = next.link.status === 'connected';
    if (!was && is) {
      if (running) out.push({ t: 'link', status: 'restored' });
      else if (next.role === 'host' && !nv?.ended) out.push({ t: 'link', status: 'joined' });
    } else if (was && !is && running) {
      out.push({ t: 'link', status: 'lost' });
    }
  }

  if (sameGame && !pv.ended && nv.ended) {
    const over = overEvent(next as AppState & { view: GameView });
    if (over) out.push(over);
  }
  return out;
}
