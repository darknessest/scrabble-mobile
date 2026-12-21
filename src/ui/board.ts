import type { AppState } from '../app/types';
import { BOARD_SIZE, CENTER, PREMIUMS } from '../core/board';
import type { Premium } from '../core/types';
import { h, text } from './dom';
import type { UiEvent } from './events';
import { cellName } from './format';
import { once, T } from './motion';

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

/** One-shot tile classes (tiles.css). patch() keeps them when it rewrites a tile's class, so a running beat is not cut short. */
const FX = ['land', 'stamp', 'reveal', 'shake', 'sheen'];
/** Extra time a one-shot class waits for its animationend before the fallback timer removes it. */
const SLACK = 300;
/** Opacity a revealed tile starts from when that cell showed the opponent's dashed draft (the ghost's fill alpha). */
const GHOST_ALPHA = 0.42;
/** The one-shots that animate the tile box itself share its `animation` property. */
const OWN = ['land', 'stamp', 'reveal', 'shake'];

/** Starts one of OWN and ends the others: a beat cut short by a newer one would otherwise start over when the newer one ends. */
function beat(tile: HTMLElement, cls: string, fallbackMs: number, name: string): void {
  for (const c of OWN) if (c !== cls) tile.classList.remove(c);
  once(tile, cls, fallbackMs, name);
}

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
  // The keyframes in tiles.css stagger by --i times these, so sound (fx) can schedule clacks on the same grid.
  grid.style.setProperty('--stg-stamp', `${T.stagger.stamp}ms`);
  grid.style.setProperty('--stg-reveal', `${T.stagger.reveal}ms`);
  grid.style.setProperty('--stg-sheen', `${T.stagger.sheen}ms`);
  const zone = h('div', { class: 'zone' }, grid);
  const badge = h('span', { class: 'badge', 'aria-hidden': 'true' });
  const cells: Cell[] = [];
  /** Cells that showed the opponent's dashed draft on the previous render (their reveal starts from the ghost's opacity). */
  let ghostsBefore = new Set<number>();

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
    const wasPending = cell.key.startsWith('pend|');
    cell.key = key;
    cell.tile.hidden = !look;
    cell.btn.classList.toggle('full', !!look);
    if (!look) {
      cell.btn.setAttribute('aria-label', cell.emptyLabel);
      return;
    }
    const running = FX.filter((c) => cell.tile.classList.contains(c)).map((c) => ` ${c}`).join('');
    cell.tile.className = `tile${look.kind ? ` ${look.kind}` : ''}${look.blank ? ' bl' : ''}${look.last ? ' last' : ''}${running}`;
    // Tap, drop or move: the tile settles into the pending lift.
    if (look.kind === 'pend' && !wasPending) beat(cell.tile, 'land', T.dur.land + SLACK, 'tLand');
    text(cell.letter, look.letter);
    text(cell.value, look.value);
    const at = cell.emptyLabel.split(' ')[0];
    const what = look.kind === 'q' ? 'blank tile, choose a letter' : look.letter;
    const note =
      look.kind === 'pend' ? ' (placed)' : look.kind === 'ghost' ? ' (opponent drafting)' : look.last ? ' (last move)' : '';
    cell.btn.setAttribute('aria-label', `${at} ${what}${note}`);
  }

  /** A word was played: my tiles stamp, the opponent's drop in, a +N chip rises from the last tile; a bingo adds the sheen. */
  function playMove(e: Extract<UiEvent, { t: 'move' }>): void {
    const mine = e.by === 'me';
    const cls = mine ? 'stamp' : 'reveal';
    const step = mine ? T.stagger.stamp : T.stagger.reveal;
    const dur = mine ? T.dur.stamp : T.dur.reveal;
    const tiles: HTMLElement[] = [];
    e.cells.forEach((c, i) => {
      const cell = cells[c.y * N + c.x];
      if (!cell || cell.tile.hidden) return;
      const t = cell.tile;
      t.style.setProperty('--i', String(i));
      if (!mine) t.style.setProperty('--o0', ghostsBefore.has(c.y * N + c.x) ? String(GHOST_ALPHA) : '0');
      beat(t, cls, dur + i * step + SLACK, mine ? 'tStamp' : 'tReveal');
      tiles.push(t);
    });
    const n = e.cells.length;
    const settled = Math.max(0, n - 1) * step + dur;
    if (e.bingo) {
      for (const t of tiles) {
        t.style.setProperty('--sheen0', `${settled}ms`);
        once(t, 'sheen', settled + T.dur.sheen + n * T.stagger.sheen + SLACK, 'tSheen');
      }
    }
    const end = e.cells[n - 1];
    const host = end ? cells[end.y * N + end.x]?.btn : null;
    if (host) gain(host, e.score, e.bingo, Math.max(0, n - 1) * step + dur / 2);
  }

  /** The '+N' chip: pops on the word's last tile, then rises and fades. Removed on its animationend or a fallback timer. */
  function gain(host: HTMLElement, score: number, bingo: boolean, delay: number): void {
    const chip = h('span', { class: `gain${bingo ? ' bingo' : ''}`, 'aria-hidden': 'true' }, `+${score}`);
    chip.style.setProperty('--gd', `${Math.round(delay)}ms`);
    host.append(chip);
    let timer = 0;
    const done = (ev?: AnimationEvent) => {
      if (ev && ev.target !== chip) return;
      clearTimeout(timer);
      chip.remove();
    };
    chip.addEventListener('animationend', done);
    timer = window.setTimeout(done, delay + T.dur.chip + 1000);
  }

  function update(s: AppState, events: UiEvent[] = []): void {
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

    for (const e of events) if (e.t === 'move') playMove(e);
    const shown = new Set<number>();
    for (const i of ghosts.keys()) if (cells[i].key.startsWith('ghost|')) shown.add(i);
    ghostsBefore = shown;

    // The score chip sits on the last pending tile in reading order (the end of the word); it re-pops when its value changes.
    const ev = s.local.evaluation;
    const end = s.local.placements.reduce((m, p) => Math.max(m, key(p.x, p.y)), -1);
    if (ev && end >= 0) {
      const label = ev.ok ? `+${ev.score}` : '✕';
      const moved = badge.parentElement !== cells[end].btn;
      if (moved) cells[end].btn.append(badge);
      if (moved || badge.textContent !== label) once(badge, 'bump', T.med + SLACK, 'bBump');
      text(badge, label);
    } else {
      badge.remove();
    }
    zone.classList.toggle('bad', ev?.ok === false);
    zone.classList.toggle('armed', s.local.selected !== null && !s.local.exchange.active);
  }

  return {
    zone,
    update,
    tileRects(s) {
      const rects = new Map<string, DOMRect>();
      for (const p of s.local.placements) {
        const cell = cells[p.y * N + p.x];
        if (cell && !cell.tile.hidden) rects.set(p.tileId, cell.tile.getBoundingClientRect());
      }
      return rects;
    },
    shake() {
      for (const cell of cells) if (cell.key.startsWith('pend|')) beat(cell.tile, 'shake', T.dur.shake + SLACK, 'tShake');
    },
    cellAt(target) {
      const i = indexOf(target);
      return i < 0 ? null : { x: i % N, y: (i / N) | 0, btn: cells[i].btn };
    }
  };
}
