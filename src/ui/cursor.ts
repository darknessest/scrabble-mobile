// The typing cursor: pick an empty square, then tap rack tiles, or type letters, and they go down one after another. It belongs to
// the view alone; every tile it places goes through the same store actions as a drag or a tap.

import type { AppState } from '../app/types';
import { BOARD_SIZE } from '../core/board';
import { alphabet } from '../core/tiles';
import type { BoardView, Cursor } from './board';

const N = BOARD_SIZE;
const STEP: Record<string, [number, number] | undefined> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

export interface CursorHooks {
  state(): AppState;
  board: BoardView;
  rack: HTMLElement;
  /** Whether something covers the table, so that neither taps nor keys are meant for it. */
  covered(): boolean;
  /** Places a rack tile; false when it was refused, or when a blank asks for its letter first. */
  put(tileId: string, x: number, y: number, letter?: string): boolean;
  takeBack(x: number, y: number): void;
  play(): void;
}

export interface TypingCursor {
  on(): boolean;
  /** An empty square was tapped: the cursor comes across, then turns down, then goes. False: nothing can be placed now. */
  tap(x: number, y: number): boolean;
  /** Places this rack tile at the cursor, which moves on. */
  place(tileId: string): void;
  /** Takes the cursor away; false when there was none. */
  clear(): boolean;
  /** After every render: a new turn, a sheet or the end takes it away, and a blank that got its letter moves it on. */
  update(s: AppState): void;
}

export function createCursor({ state, board, rack, covered, put, takeBack, play }: CursorHooks): TypingCursor {
  let at: Cursor | null = null;
  /** The turn the cursor was set in. */
  let turn = '';
  /** A blank on the cursor's square is waiting for its letter. */
  let asking = false;
  /** The last letter filled the row: the cursor has run off the board, and which way it ran. Enter still plays. */
  let ran: boolean | null = null;

  const turnOf = (s: AppState) => `${s.view?.sessionId}:${s.view?.moveNumber}`;
  const ready = ({ view: v, local, session }: AppState) => !!v && !v.ended && !!session?.started && !local.exchange.active && !local.awaitingHost;

  function set(c: Cursor | null): void {
    at = c;
    ran = null;
    asking = false;
    turn = turnOf(state());
    board.setCursor(c);
  }
  function clear(): boolean {
    const was = at !== null;
    if (was) board.setCursor(null);
    at = ran = null;
    asking = false;
    return was;
  }

  const empty = (s: AppState, x: number, y: number) => s.view?.board[y][x] === null && !s.local.placements.some((p) => p.x === x && p.y === y);
  /** The cursor on the first empty square from `c` on; null when the row or column is full to its end. */
  function free(c: Cursor): Cursor | null {
    const s = state();
    let { x, y } = c;
    while (x < N && y < N && !empty(s, x, y)) {
      if (c.down) y++;
      else x++;
    }
    return x < N && y < N ? { ...c, x, y } : null;
  }
  function moveOn(from: Cursor): void {
    const next = free(from);
    if (next) return set(next);
    clear();
    ran = from.down;
  }

  function place(tileId: string, letter?: string): void {
    const c = at && free(at);
    if (!c) return;
    if (put(tileId, c.x, c.y, letter)) return moveOn(c);
    if (!state().ui.blankFor) return;
    set(c);
    asking = true;
  }

  function tap(x: number, y: number): boolean {
    if (!ready(state())) return false;
    if (at?.x !== x || at.y !== y) set({ x, y, down: false });
    else if (!at.down) set({ ...at, down: true });
    else clear();
    return true;
  }

  function type(key: string, from: Cursor): void {
    const s = state();
    const letter = key.toUpperCase();
    const used = new Set(s.local.placements.map((p) => p.tileId));
    const tiles = s.local.rackOrder.map((id) => s.view?.rack.find((t) => t.id === id)).filter((t) => t && !used.has(t.id));
    const known = !!s.view && alphabet(s.view.language).includes(letter);
    const tile = tiles.find((t) => !t?.blank && t?.letter === letter) ?? (known ? tiles.find((t) => t?.blank) : undefined);
    const c = free(from);
    if (!c) return;
    set(c);
    if (tile) place(tile.id, tile.blank ? letter : undefined);
    else board.deny();
  }

  document.addEventListener('keydown', (e) => {
    if (covered() || e.ctrlKey || e.metaKey || e.altKey || e.isComposing || !(e.target instanceof Element)) return;
    if (e.target.closest('input, textarea, select, [contenteditable]')) return;
    const s = state();
    if (s.ui.sheet !== null || !ready(s)) return;
    const cell = board.cellAt(e.target);
    const step = STEP[e.key];
    if (step) {
      if (!at) return;
      // The board has moved the focus already when a square had it (its own key handler): the cursor goes along.
      const to = board.cellAt(document.activeElement);
      if (cell && to) return set({ x: to.x, y: to.y, down: at.down });
      const [x, y] = [at.x + step[0], at.y + step[1]];
      if (x < 0 || y < 0 || x >= N || y >= N) return;
      e.preventDefault();
      set({ x, y, down: at.down });
      return board.focusSquare();
    }
    if (e.defaultPrevented) return;
    const here = !!at && cell?.x === at.x && cell.y === at.y;
    const typed = at !== null || ran !== null;
    if (e.key === 'Enter' && s.local.placements.length && (cell ? here || (typed && !s.local.selected) : !e.target.closest('button, a'))) {
      // A word is on the board: Enter plays it, from the square it was typed to as well.
      e.preventDefault();
      if (!e.repeat) play();
    } else if (at && here && (e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault();
      if (!e.repeat) set({ ...at, down: !at.down });
    } else if (e.key === 'Backspace') {
      const last = s.local.placements.at(-1);
      if (!last) return;
      e.preventDefault();
      const down = at?.down ?? ran ?? false;
      takeBack(last.x, last.y);
      if (typed || cell) set({ x: last.x, y: last.y, down });
    } else if (!e.repeat && /^\p{L}$/u.test(e.key)) {
      const from = at ?? (cell && { x: cell.x, y: cell.y, down: false });
      if (!from) return;
      e.preventDefault();
      type(e.key, from);
    }
  });

  // A press anywhere but on the board and the rack is about something else.
  document.addEventListener('pointerdown', (e) => {
    if (!at || covered() || !(e.target instanceof Node) || board.zone.contains(e.target) || rack.contains(e.target)) return;
    clear();
  });

  return {
    on: () => at !== null,
    tap,
    place,
    clear,
    update(s) {
      if (!at && ran === null) return;
      const covering = s.ui.sheet !== null && s.ui.sheet !== 'blank';
      if (covering || !ready(s) || turn !== turnOf(s)) clear();
      else if (asking && at && !s.ui.blankFor) {
        asking = false;
        if (!empty(s, at.x, at.y)) moveOn(at);
      }
    }
  };
}
