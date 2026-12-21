import type { AppState } from '../app/types';
import { BOARD_SIZE, CENTER, PREMIUMS } from '../core/board';
import type { Premium } from '../core/types';
import { h, text } from './dom';
import type { UiEvent } from './events';
import { cellName } from './format';

const N = BOARD_SIZE;
const START = CENTER * N + CENTER;

const PREMIUM: Record<Premium, { cls: string; mark: string; name: string }> = {
  TW: { cls: 'tw', mark: 'TW', name: 'triple word' },
  DW: { cls: 'dw', mark: 'DW', name: 'double word' },
  TL: { cls: 'tl', mark: 'TL', name: 'triple letter' },
  DL: { cls: 'dl', mark: 'DL', name: 'double letter' },
  CENTER: { cls: 'dw st', mark: '★', name: 'start' }
};

const STEP: Record<string, number | undefined> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -N, ArrowDown: N };

interface Look {
  kind: 'pend' | 'ghost' | 'q' | '';
  letter: string;
  value: string;
  blank: boolean;
  last: boolean;
}

interface Cell {
  btn: HTMLButtonElement;
  tile: HTMLSpanElement;
  letter: HTMLElement;
  value: HTMLElement;
  emptyLabel: string;
  key: string;
}

export interface BoardView {
  zone: HTMLElement;
  update(s: AppState, ev?: UiEvent[]): void;
  /** Viewport rects of the pending (placed, uncommitted) tiles, keyed by tile id; read before a recall. */
  tileRects(s: AppState): Map<string, DOMRect>;
  /** Shakes the pending tiles (an invalid Play). */
  shake(): void;
  /** Board cell under an element, if any. */
  cellAt(target: Element | null): { x: number; y: number; btn: HTMLButtonElement } | null;
}

/** The 225 cells are built once; update() patches only cells whose look changed. */
export function createBoard(onCell: (x: number, y: number) => void): BoardView {
  const grid = h('div', { class: 'board', role: 'group', 'aria-label': 'Board' });
  const zone = h('div', { class: 'zone' }, grid);
  const badge = h('span', { class: 'badge', 'aria-hidden': 'true' });
  const cells: Cell[] = [];

  for (let i = 0; i < N * N; i++) {
    const x = i % N;
    const y = (i / N) | 0;
    const p = PREMIUMS[y][x];
    const prem = p ? PREMIUM[p] : null;
    const letter = h('b');
    const value = h('i');
    const tile = h('span', { class: 'tile', hidden: true }, letter, value);
    const emptyLabel = `${cellName(x, y)}${prem ? ` ${prem.name}` : ''}`;
    const btn = h(
      'button',
      { class: `c${prem ? ` ${prem.cls}` : ''}`, 'data-i': i, tabindex: i === START ? 0 : -1, 'aria-label': emptyLabel },
      prem ? h('span', { class: `g${p === 'CENTER' ? ' star' : ''}`, 'aria-hidden': 'true' }, prem.mark) : null,
      tile
    );
    cells.push({ btn, tile, letter, value, emptyLabel, key: '' });
    grid.append(btn);
  }

  function indexOf(target: EventTarget | Element | null): number {
    const btn = target instanceof Element ? target.closest<HTMLElement>('.c') : null;
    return btn && grid.contains(btn) ? Number(btn.dataset.i) : -1;
  }

  let focus = START;
  function setFocus(i: number, move: boolean): void {
    cells[focus].btn.tabIndex = -1;
    focus = i;
    cells[i].btn.tabIndex = 0;
    if (move) cells[i].btn.focus();
  }

  grid.addEventListener('click', (e) => {
    const i = indexOf(e.target);
    if (i >= 0) onCell(i % N, (i / N) | 0);
  });
  grid.addEventListener('focusin', (e) => {
    const i = indexOf(e.target);
    if (i >= 0 && i !== focus) setFocus(i, false);
  });
  grid.addEventListener('keydown', (e) => {
    const d = STEP[e.key];
    if (d === undefined) return;
    e.preventDefault();
    const x = focus % N;
    const next = focus + d;
    if ((d === -1 && x === 0) || (d === 1 && x === N - 1) || next < 0 || next >= N * N) return;
    setFocus(next, true);
  });

  function patch(cell: Cell, look: Look | null): void {
    const key = look ? `${look.kind}|${look.letter}|${look.value}|${look.blank}|${look.last}` : '';
    if (cell.key === key) return;
    cell.key = key;
    cell.tile.hidden = !look;
    cell.btn.classList.toggle('full', !!look);
    if (!look) {
      cell.btn.setAttribute('aria-label', cell.emptyLabel);
      return;
    }
    cell.tile.className = `tile${look.kind ? ` ${look.kind}` : ''}${look.blank ? ' bl' : ''}${look.last ? ' last' : ''}`;
    text(cell.letter, look.letter);
    text(cell.value, look.value);
    const at = cell.emptyLabel.split(' ')[0];
    const what = look.kind === 'q' ? 'blank tile, choose a letter' : look.letter;
    const note =
      look.kind === 'pend' ? ' (placed)' : look.kind === 'ghost' ? ' (opponent drafting)' : look.last ? ' (last move)' : '';
    cell.btn.setAttribute('aria-label', `${at} ${what}${note}`);
  }

  function update(s: AppState, events: UiEvent[] = []): void {
    void events;
    const v = s.view;
    const key = (x: number, y: number) => y * N + x;
    const pending = new Map(s.local.placements.map((p) => [key(p.x, p.y), p]));
    const ghosts = new Map((s.remoteDraft ?? []).map((d) => [key(d.x, d.y), d]));
    const last = new Set((v?.lastMove?.cells ?? []).map((c) => key(c.x, c.y)));
    const asking = s.ui.sheet === 'blank' && s.ui.blankFor ? key(s.ui.blankFor.x, s.ui.blankFor.y) : -1;

    for (let i = 0; i < N * N; i++) {
      const placed = v?.board[(i / N) | 0][i % N] ?? null;
      const p = pending.get(i);
      const g = ghosts.get(i);
      let look: Look | null = null;
      if (p) look = { kind: 'pend', letter: p.letter, value: p.blank ? '' : String(p.value), blank: !!p.blank, last: false };
      else if (placed)
        look = { kind: '', letter: placed.letter, value: placed.blank ? '' : String(placed.value), blank: !!placed.blank, last: last.has(i) };
      else if (i === asking) look = { kind: 'q', letter: '?', value: '', blank: true, last: false };
      else if (g) look = { kind: 'ghost', letter: g.letter, value: '', blank: !!g.blank, last: false };
      patch(cells[i], look);
    }

    // The score chip sits on the last pending tile in reading order (the end of the word).
    const ev = s.local.evaluation;
    const end = s.local.placements.reduce((m, p) => Math.max(m, key(p.x, p.y)), -1);
    if (ev && end >= 0) {
      if (badge.parentElement !== cells[end].btn) cells[end].btn.append(badge);
      text(badge, ev.ok ? `+${ev.score}` : '✕');
    } else {
      badge.remove();
    }
    zone.classList.toggle('bad', ev?.ok === false);
    zone.classList.toggle('armed', s.local.selected !== null && !s.local.exchange.active);
  }

  return {
    zone,
    update,
    tileRects() {
      return new Map();
    },
    shake() {},
    cellAt(target) {
      const i = indexOf(target);
      return i < 0 ? null : { x: i % N, y: (i / N) | 0, btn: cells[i].btn };
    }
  };
}
