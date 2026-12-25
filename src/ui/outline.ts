import { BOARD_SIZE } from '../core/board';
import { h } from './dom';

const N = BOARD_SIZE;

/** What an outline says of its tiles: mine, not played yet; the move just made; a word that does not count. */
export type OutlineKind = 'pend' | 'last' | 'bad';

/** The red line first: my own tiles inside it need no other. */
const KINDS = ['bad', 'last', 'pend'] as const;

interface Run {
  x: number;
  y: number;
  n: number;
  down: boolean;
}

/** The straight runs that cover `cells` (board indexes). Where an across and a down run cross, a tile is in both. */
function runsOf(cells: Set<number>): Run[] {
  const has = (x: number, y: number) => x >= 0 && x < N && y >= 0 && y < N && cells.has(y * N + x);
  const out: Run[] = [];
  for (const i of cells) {
    const x = i % N;
    const y = (i / N) | 0;
    const down = has(x, y - 1) || has(x, y + 1);
    if (!has(x - 1, y) && (has(x + 1, y) || !down)) out.push({ x, y, n: length(1, 0), down: false });
    if (down && !has(x, y - 1)) out.push({ x, y, n: length(0, 1), down: true });
    function length(dx: number, dy: number): number {
      let n = 1;
      while (has(x + dx * n, y + dy * n)) n++;
      return n;
    }
  }
  return out;
}

const covers = (a: Run, b: Run) =>
  a.x <= b.x && a.y <= b.y && a.x + (a.down ? 1 : a.n) >= b.x + (b.down ? 1 : b.n) && a.y + (a.down ? a.n : 1) >= b.y + (b.down ? b.n : 1);

export interface Outlines {
  el: HTMLElement;
  /** Sets the cells of these kinds; a kind that is not named stays as it is. */
  draw(sets: Partial<Record<OutlineKind, Set<number>>>): void;
  of(kind: OutlineKind): HTMLElement[];
}

/**
 * One line around each group of tiles instead of one around every tile, which would cut into its neighbours. Each straight run has
 * an element, on a grid like the board's: it lies over the squares and under the faces of its tiles (style.css), so runs that cross
 * read as one shape. They are no children of the squares or the board, or each new letter would lay out all 225 again.
 */
export function createOutlines(): Outlines {
  const el = h('div', { class: 'runs', 'aria-hidden': 'true' });
  const now: Record<OutlineKind, Set<number>> = { pend: new Set(), last: new Set(), bad: new Set() };
  let shown: { el: HTMLElement; key: string; kind: OutlineKind }[] = [];

  return {
    el,
    of: (kind) => shown.filter((r) => r.kind === kind).map((r) => r.el),
    draw(sets) {
      Object.assign(now, sets);
      const want = new Map<string, { run: Run; kind: OutlineKind }>();
      const bad = runsOf(now.bad);
      for (const kind of KINDS) {
        for (const run of kind === 'bad' ? bad : runsOf(now[kind])) {
          // My tiles in a word that does not count are inside its line already.
          if (kind !== 'bad' && bad.some((b) => covers(b, run))) continue;
          want.set(`${run.x},${run.y},${run.n},${run.down}`, { run, kind });
        }
      }
      const old = shown;
      shown = [];
      const take = (fits: (r: (typeof old)[number]) => boolean) => {
        const i = old.findIndex(fits);
        return i < 0 ? null : old.splice(i, 1)[0].el;
      };
      // The line around the same squares only changes its colour (my word is accepted); one that grows by a letter stays itself.
      const same = new Map([...want.keys()].map((key) => [key, take((r) => r.key === key)]));
      for (const [key, { run, kind }] of want) {
        const line = same.get(key) ?? take((r) => r.kind === kind) ?? el.appendChild(h('i', { class: 'run' }));
        // Only the kind changes: a shake or a fade that runs on the line goes on (every render draws twice, update() and judge()).
        for (const k of KINDS) line.classList.toggle(k, k === kind);
        line.style.gridArea = `${run.y + 1} / ${run.x + 1} / span ${run.down ? run.n : 1} / span ${run.down ? 1 : run.n}`;
        shown.push({ el: line, key, kind });
      }
      for (const r of old) r.el.remove();
    }
  };
}
