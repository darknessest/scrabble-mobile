import type { AppState } from '../app/types';
import { BOARD_SIZE, CENTER, PREMIUMS } from '../core/board';
import type { Board, PlayerId, Premium } from '../core/types';
import { attr, focusOn, h, icon, text } from './dom';
import type { UiEvent } from './events';
import { canFly, type Flights } from './flight';
import { cellName, num } from './format';
import { once, reduced, T } from './motion';
import { createOutlines } from './outline';

const N = BOARD_SIZE;
/** Tiles after the seventh share the stagger of a seven-tile word (a catch-up reveals many moves' tiles as one). */
const MAX_STEPS = 6;
const START = CENTER * N + CENTER;

const PREMIUM: Record<Premium, { cls: string; mark: string; name: string }> = {
  TW: { cls: 'tw', mark: 'TW', name: 'triple word' },
  DW: { cls: 'dw', mark: 'DW', name: 'double word' },
  TL: { cls: 'tl', mark: 'TL', name: 'triple letter' },
  DL: { cls: 'dl', mark: 'DL', name: 'double letter' },
  CENTER: { cls: 'dw st', mark: '★', name: 'start' }
};

const STEP: Record<string, number | undefined> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -N, ArrowDown: N };

/** Letters that take the whole width of their tile (style.css moves them away from the value). */
const WIDE = /[ЖШЩЫЮW]/;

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

/**
 * How the word in progress looks (game.ts decides, the zone carries it as data-word). '': no tiles placed; building: not a legal
 * move yet, which is no mistake; ok; unchecked: legal, but there is no dictionary to look it up in; wrong: not in the dictionary;
 * refused: Play was tapped on a move that does not count, or the host turned it down.
 */
export type WordLook = '' | 'building' | 'ok' | 'unchecked' | 'wrong' | 'refused';

interface Look {
  kind: 'pend' | 'ghost' | 'q' | '';
  /** My pending tile: another tile taking its cell lands anew. */
  id?: string;
  letter: string;
  value: string;
  blank: boolean;
  last: boolean;
}

type Spot = { x: number; y: number };

/** The typing cursor (cursor.ts): the square the next letter goes to, and which way the word runs. */
export interface Cursor extends Spot {
  down: boolean;
}

interface Cell {
  btn: HTMLButtonElement;
  tile: HTMLSpanElement;
  letter: HTMLElement;
  value: HTMLElement;
  emptyLabel: string;
  /** What it says of its square, before name() adds what a tap would do there. */
  label: string;
  key: string;
}

/** A score flight update() started: the plaque it flies to holds its count-up until `landed` reports it. */
export interface Launch {
  session: string;
  player: PlayerId;
  moveNumber: number;
  /** The player's score with this word in it: what the plaque counts to when the chip lands. */
  total: number;
}

/** The score flight's ends that the game screen owns: the plaques, and the layer the chips fly in. */
export interface FlightHooks {
  flights: Flights;
  /** The score a move by `player` flies to; null when that plaque is not on screen (the chip then rises in place). */
  target(player: PlayerId): HTMLElement | null;
  /** A launch reached its score, or was settled early: its plaque counts up now. Called exactly once per launch. */
  landed(launch: Launch): void;
}

export interface BoardView {
  zone: HTMLElement;
  /** Patches the board and plays this render's events; returns the score flights it started (one per move that flies). */
  update(s: AppState, ev?: UiEvent[]): Launch[];
  /** Viewport rects of the pending (placed, uncommitted) tiles of the state drawn last, by tile id. */
  tileRects(s: AppState): Map<string, DOMRect>;
  /** Outlines the word in progress and shows its badge: the score, or a cross on a word that does not count. */
  judge(s: AppState, look: WordLook): void;
  /** Shakes the pending tiles (an invalid Play). */
  shake(): void;
  /** Moves focus to the board's current square: the last one that had it, the start square at first. */
  focusSquare(): void;
  /** Shows the typing cursor, or none. Its square becomes the current one, and takes the focus if a square has it. */
  setCursor(c: Cursor | null): void;
  /** Shakes the cursor's arrow: no tile for that letter. */
  deny(): void;
  /** The start square, and one gold pulse of its ring (the first game's hint); returns how to stop it. */
  start: HTMLElement;
  pulse(): () => void;
  /** Board cell under an element, if any; with viewport coordinates also in the thin gaps between cells. */
  cellAt(target: Element | null, clientX?: number, clientY?: number): { x: number; y: number; btn: HTMLButtonElement } | null;
  /** What a click on a cell does, for a tap taken on release (drag.ts). False when no cell is there. */
  tap(target: Element, clientX: number, clientY: number): boolean;
}

type Edge = 't' | 'r' | 'b' | 'l';

/**
 * The last cell of the word through `at`, and the side of it that the word's badge and '+N' chip sit on: above an across word and
 * right of a down word. Where a letter stands there, or the board ends, the other side; and only then the square the word grows
 * into. With letters all round it covers one.
 */
function wordEnd(at: Spot, down: boolean, taken: (x: number, y: number) => boolean): { i: number; edge: Edge } {
  let { x, y } = at;
  if (down) while (y + 1 < N && taken(x, y + 1)) y++;
  else while (x + 1 < N && taken(x + 1, y)) x++;
  const beside: Record<Edge, Spot> = { t: { x, y: y - 1 }, r: { x: x + 1, y }, b: { x, y: y + 1 }, l: { x: x - 1, y } };
  const sides: Edge[] = down ? ['r', 'l', 'b'] : ['t', 'b', 'r'];
  const inside = sides.filter((e) => beside[e].x >= 0 && beside[e].x < N && beside[e].y >= 0 && beside[e].y < N);
  return { i: y * N + x, edge: inside.find((e) => !taken(beside[e].x, beside[e].y)) ?? inside[0] };
}

/** Does the main word of these tiles read down? A single tile belongs to the longer of its two words, as in core/rules. */
function readsDown(cells: Spot[], taken: (x: number, y: number) => boolean): boolean {
  if (cells.length > 1) return cells[0].x === cells[1].x;
  const { x, y } = cells[0];
  const run = (dx: number, dy: number) => {
    let n = 0;
    while (taken(x + dx * (n + 1), y + dy * (n + 1))) n++;
    return n;
  };
  return run(0, 1) + run(0, -1) > run(1, 0) + run(-1, 0);
}

/**
 * The 225 cells are built once; update() patches only cells whose look changed. With `fly`, a played word's chip flies to the
 * scorer's plaque while the Score flight switch is on (and motion is not reduced); otherwise it rises in place.
 */
export function createBoard(onCell: (x: number, y: number) => void, fly?: FlightHooks): BoardView {
  const grid = h('div', { class: 'board', role: 'group', 'aria-label': 'Board' });
  // The keyframes in tiles.css stagger by --i times these, so sound (fx) can schedule clacks on the same grid.
  grid.style.setProperty('--stg-stamp', `${T.stagger.stamp}ms`);
  grid.style.setProperty('--stg-reveal', `${T.stagger.reveal}ms`);
  grid.style.setProperty('--stg-sheen', `${T.stagger.sheen}ms`);
  grid.style.setProperty('--chip-pop', `${T.dur.pop}ms`);
  const outlines = createOutlines();
  const zone = h('div', { class: 'zone' }, grid, outlines.el);
  const badge = h('span', { class: 'badge', 'aria-hidden': 'true' });
  const cells: Cell[] = [];
  /** Cells that showed the opponent's dashed draft on the previous render (their reveal starts from the ghost's opacity). */
  let ghostsBefore = new Set<number>();
  /** The game on the board; a new one (or none) lands whatever the last one still had in the air. */
  let session = '';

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
      prem ? h('span', { class: `g${p === 'CENTER' ? ' star' : ''}`, 'aria-hidden': 'true' }, prem.mark) : null
    );
    cells.push({ btn, tile, letter, value, emptyLabel, label: emptyLabel, key: '' });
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
    if (move) cells[i].btn.focus({ preventScroll: true });
  }

  // The typing cursor: a ring and an arrow in the square, on top of whatever is there.
  const arrow = icon('arrow', 'ico tip');
  const mark = h('span', { class: 'mark', 'aria-hidden': 'true' }, arrow);
  let cursor = -1;
  let down = false;
  /** The selected rack tile, as the empty squares read it out: 'place I'. */
  let holding = '';
  function name(i: number): void {
    const { btn, label, key } = cells[i];
    attr(btn, 'aria-label', `${label}${!key && holding ? `, place ${holding}` : ''}${i === cursor ? `, typing ${down ? 'down' : 'across'}` : ''}`);
  }
  function setCursor(c: Cursor | null): void {
    const was = cursor;
    cursor = c ? c.y * N + c.x : -1;
    down = !!c?.down;
    if (was >= 0 && was !== cursor) {
      cells[was].btn.classList.remove('cur', 'down');
      name(was);
      mark.remove();
    }
    if (cursor < 0) return;
    const { btn } = cells[cursor];
    if (was !== cursor) btn.append(mark);
    btn.classList.add('cur');
    btn.classList.toggle('down', down);
    name(cursor);
    setFocus(cursor, grid.contains(document.activeElement));
  }

  function cellAt(target: Element | null, clientX?: number, clientY?: number): ReturnType<BoardView['cellAt']> {
    let i = indexOf(target);
    if (i < 0 && target === grid && clientX !== undefined && clientY !== undefined) {
      // The gaps are a pixel wide: the square on either side will do.
      const r = grid.getBoundingClientRect();
      const nth = (d: number, size: number) => Math.min(N - 1, Math.max(0, Math.floor((d / size) * N)));
      i = nth(clientY - r.top, r.height) * N + nth(clientX - r.left, r.width);
    }
    return i < 0 ? null : { x: i % N, y: (i / N) | 0, btn: cells[i].btn };
  }

  function tap(target: Element, clientX: number, clientY: number): boolean {
    const c = cellAt(target, clientX, clientY);
    if (c) onCell(c.x, c.y);
    return !!c;
  }

  grid.addEventListener('click', (e) => {
    if (e.target instanceof Element) tap(e.target, e.clientX, e.clientY);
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

  function patch(i: number, look: Look | null): void {
    const cell = cells[i];
    const key = look ? `${look.kind}|${look.id ?? ''}|${look.letter}|${look.value}|${look.blank}|${look.last}` : '';
    if (cell.key === key) return;
    const wasPending = !!look?.id && cell.key.startsWith(`pend|${look.id}|`);
    cell.key = key;
    // Put in with its first letter: 225 hidden tiles would nearly double what the browser restyles with every sheet.
    if (look && !cell.tile.isConnected) cell.btn.prepend(cell.tile);
    cell.tile.hidden = !look;
    cell.btn.classList.toggle('full', !!look);
    if (!look) {
      cell.label = cell.emptyLabel;
      return name(i);
    }
    const running = FX.filter((c) => cell.tile.classList.contains(c)).map((c) => ` ${c}`).join('');
    cell.tile.className = `tile${look.kind ? ` ${look.kind}` : ''}${look.blank ? ' bl' : ''}${look.value.length > 1 ? ' ten' : ''}${look.value && WIDE.test(look.letter) ? ' wide' : ''}${look.last ? ' last' : ''}${running}`;
    // Tap, drop or move (or a swap with the tile that was here): the tile settles into the pending lift.
    if (look.kind === 'pend' && !wasPending) beat(cell.tile, 'land', T.dur.land + SLACK, 'tLand');
    text(cell.letter, look.letter);
    text(cell.value, look.value);
    const at = cell.emptyLabel.split(' ')[0];
    const what = look.kind === 'q' ? 'blank tile, choose a letter' : look.letter;
    const note =
      look.kind === 'pend' ? ' (placed)' : look.kind === 'ghost' ? ' (opponent drafting)' : look.last ? ' (last move)' : '';
    cell.label = `${at} ${what}${note}`;
    name(i);
  }

  /**
   * A word was played: my tiles stamp, the opponent's drop in, a +N chip pops on the last tile; a bingo adds the sheen. With
   * `total` (the scorer's score now) the chip then flies to their plaque, else it rises in place. An `earlier` word of a
   * catch-up has neither chip nor sheen: its cells may hold several words.
   */
  function playMove(e: Extract<UiEvent, { t: 'move' }>, board: Board, total: number | null, earlier: boolean): Launch | null {
    const mine = e.by === 'me';
    const cls = mine ? 'stamp' : 'reveal';
    const n = e.cells.length;
    // --i times the CSS stagger is each tile's delay: a long catch-up squeezes its tiles into a seven-tile word's time.
    const squeeze = Math.min(1, MAX_STEPS / Math.max(1, n - 1));
    const step = (mine ? T.stagger.stamp : T.stagger.reveal) * squeeze;
    const dur = mine ? T.dur.stamp : T.dur.reveal;
    const tiles: HTMLElement[] = [];
    e.cells.forEach((c, i) => {
      const cell = cells[c.y * N + c.x];
      if (!cell || cell.tile.hidden) return;
      const t = cell.tile;
      t.style.setProperty('--i', String(i * squeeze));
      if (!mine) t.style.setProperty('--o0', ghostsBefore.has(c.y * N + c.x) ? String(GHOST_ALPHA) : '0');
      beat(t, cls, dur + i * step + SLACK, mine ? 'tStamp' : 'tReveal');
      tiles.push(t);
    });
    const settled = Math.max(0, n - 1) * step + dur;
    // The friend's word lands first, then the line closes around it.
    if (!mine && !earlier) {
      for (const line of outlines.of('last')) {
        line.style.setProperty('--at', `${settled - dur / 2}ms`);
        once(line, 'drawn', settled + T.med + SLACK, 'runIn');
      }
    }
    if (e.bingo && !earlier) {
      for (const t of tiles) {
        t.style.setProperty('--sheen0', `${settled}ms`);
        once(t, 'sheen', settled + T.dur.sheen + n * T.stagger.sheen + SLACK, 'tSheen');
      }
    }
    if (!n || earlier) return null;
    const taken = (x: number, y: number) => !!board[y]?.[x];
    const { i: at, edge } = wordEnd(e.cells[n - 1], readsDown(e.cells, taken), taken);
    const host = cells[at].btn;
    const delay = Math.max(0, n - 1) * step + dur / 2;
    if (!fly || total === null || !fly.target(e.player)) {
      gain(host, edge, e.score, e.bingo, delay);
      return null;
    }
    // Pop, hold to be read, then fly.
    const launch: Launch = { session, player: e.player, moveNumber: e.moveNumber, total };
    const wait = delay + T.dur.pop + T.dur.hold;
    fly.flights.send(chip(host, edge, e.score, e.bingo, delay, true), wait, () => fly.target(e.player), () => fly.landed(launch));
    return launch;
  }

  /** The '+N' chip at the end of the word, popping after `delay` ms. `flight`: it only pops and stays (flight.ts takes it on). */
  function chip(host: HTMLElement, edge: Edge, score: number, bingo: boolean, delay: number, flight = false): HTMLElement {
    const el = h('span', { class: `gain${flight ? ' flight' : ''}${bingo ? ' bingo' : ''}`, 'data-edge': edge, 'aria-hidden': 'true' }, num(score, true));
    el.style.setProperty('--gd', `${Math.round(delay)}ms`);
    host.append(el);
    return el;
  }

  /** The in-place chip: pops on the word's last tile, then rises and fades. Removed on its animationend or a fallback timer. */
  function gain(host: HTMLElement, edge: Edge, score: number, bingo: boolean, delay: number): void {
    const el = chip(host, edge, score, bingo, delay);
    let timer = 0;
    const done = (ev?: AnimationEvent) => {
      if (ev && ev.target !== el) return;
      clearTimeout(timer);
      el.remove();
    };
    el.addEventListener('animationend', done);
    timer = window.setTimeout(done, delay + T.dur.chip + 1000);
  }

  function update(s: AppState, events: UiEvent[] = []): Launch[] {
    const v = s.view;
    if ((v?.sessionId ?? '') !== session) {
      session = v?.sessionId ?? '';
      fly?.flights.settle();
      setFocus(START, false);
    }
    const key = (x: number, y: number) => y * N + x;
    const pending = new Map(s.local.placements.map((p) => [key(p.x, p.y), p]));
    const ghosts = new Map((s.remoteDraft ?? []).map((d) => [key(d.x, d.y), d]));
    // The amber face marks the move just made: a pass or a swap after it clears it.
    const fresh = v?.lastMove?.moveNumber === v?.moveNumber ? v?.lastMove : null;
    const last = new Set((fresh?.cells ?? []).map((c) => key(c.x, c.y)));
    const tile = s.local.exchange.active ? undefined : v?.rack.find((t) => t.id === s.local.selected);
    const held = tile ? tile.letter || 'blank' : '';
    const renamed = held !== holding;
    holding = held;
    const asking = s.ui.sheet === 'blank' && s.ui.blankFor ? key(s.ui.blankFor.x, s.ui.blankFor.y) : -1;

    for (let i = 0; i < N * N; i++) {
      const placed = v?.board[(i / N) | 0][i % N] ?? null;
      const p = pending.get(i);
      const g = ghosts.get(i);
      let look: Look | null = null;
      // A blank waiting for its letter shows over the tile it may push out.
      if (i === asking) look = { kind: 'q', letter: '?', value: '', blank: true, last: false };
      else if (p) look = { kind: 'pend', id: p.tileId, letter: p.letter, value: p.blank ? '' : String(p.value), blank: !!p.blank, last: false };
      else if (placed)
        look = { kind: '', letter: placed.letter, value: placed.blank ? '' : String(placed.value), blank: !!placed.blank, last: last.has(i) };
      else if (g) look = { kind: 'ghost', letter: g.letter, value: '', blank: !!g.blank, last: false };
      patch(i, look);
      if (renamed && !look) name(i);
    }
    const mine = new Set(pending.keys());
    if (asking >= 0) mine.add(asking);
    outlines.draw({ pend: mine, last });

    // Chips fly only while the switch is on, motion is not reduced, the page shows and no sheet covers the board.
    const flying =
      !!fly && canFly && s.prefs.scoreFlight && !reduced() && s.ui.sheet === null && document.visibilityState === 'visible';
    // Catching up on several moves, only the newest word has a chip: the board knows its squares, while the earlier words share
    // one group of tiles. Their points count at once, or with the chip where it flies to the same plaque.
    const moves = events.filter((e) => e.t === 'move');
    const launches: Launch[] = [];
    for (const e of moves) {
      const launch = v && playMove(e, v.board, flying ? (v.scores[e.player] ?? 0) : null, e.moveNumber !== v.lastMove?.moveNumber);
      if (launch) launches.push(launch);
    }
    const shown = new Set<number>();
    for (const i of ghosts.keys()) if (cells[i].key.startsWith('ghost|')) shown.add(i);
    ghostsBefore = shown;

    zone.classList.toggle('armed', s.local.selected !== null && !s.local.exchange.active);
    return launches;
  }

  /** Cells outlined red as a word the dictionary does not know (committed tiles in it too). */
  let bad = new Set<number>();
  function judge(s: AppState, look: WordLook): void {
    attr(zone, 'data-word', look || null);
    const ev = s.local.evaluation;
    const red = look === 'wrong' || look === 'refused';
    // Only a real word gets a badge: tiles that do not form one yet have nothing to say.
    const word = ev?.ok ? ev.words[0]?.cells : ev?.error === 'invalid_word' && red ? ev.cells : undefined;
    const now = new Set(red && !ev?.ok ? (word ?? []).map((c) => c.y * N + c.x) : []);
    for (const i of bad) if (!now.has(i)) cells[i].btn.classList.remove('bad');
    for (const i of now) cells[i].btn.classList.add('bad');
    bad = now;
    outlines.draw({ bad });
    if (!word?.length) return badge.remove();
    // The badge sits at the end of the word and re-pops when it moves or its value changes.
    const taken = (x: number, y: number) => !!s.view?.board[y]?.[x] || s.local.placements.some((p) => p.x === x && p.y === y) || (s.ui.blankFor?.x === x && s.ui.blankFor.y === y);
    const { i, edge } = wordEnd(word[word.length - 1], word.length > 1 && word[0].x === word[1].x, taken);
    const label = red ? '✕' : ev?.ok ? num(ev.score, true) : '';
    const moved = badge.parentElement !== cells[i].btn || badge.dataset.edge !== edge;
    if (moved) cells[i].btn.append(badge);
    badge.dataset.edge = edge;
    if (moved || badge.textContent !== label) once(badge, 'bump', T.med + SLACK, 'bBump');
    text(badge, label);
  }

  return {
    zone,
    update,
    judge,
    tileRects(s) {
      const rects = new Map<string, DOMRect>();
      for (const p of s.local.placements) {
        const cell = cells[p.y * N + p.x];
        // A tile being dropped (data-land) is carried home by the floating one.
        if (cell && !cell.tile.hidden && !cell.tile.hasAttribute('data-land')) rects.set(p.tileId, cell.tile.getBoundingClientRect());
      }
      return rects;
    },
    shake() {
      // A word that does not count shakes as one: its line goes around the tiles that were there before as well.
      cells.forEach((cell, i) => {
        if (cell.key.startsWith('pend|') || bad.has(i)) beat(cell.tile, 'shake', T.dur.shake + SLACK, 'tShake');
      });
      for (const line of [...outlines.of('pend'), ...outlines.of('bad')]) once(line, 'shake', T.dur.shake + SLACK, 'tShake');
    },
    focusSquare: () => focusOn(cells[focus].btn),
    setCursor,
    deny: () => once(arrow, 'shake', T.dur.shake + SLACK, 'tShake'),
    start: cells[START].btn,
    pulse() {
      const { btn } = cells[START];
      once(btn, 'hint', 2 * T.dur.lean + T.dur.rest + SLACK, 'hintRing');
      return () => btn.classList.remove('hint');
    },
    cellAt,
    tap
  };
}
