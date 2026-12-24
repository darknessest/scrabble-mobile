import type { AppState } from '../app/types';
import { attr, focusOn, h, icon } from './dom';

const SHOWN = 3;
/** Removal fallback for a leaving toast (its exit is 160 ms; animationend never fires while hidden or without animations). */
const OUT_MS = 250;

/** Free felt above the names (px) that is enough for a toast to float there instead of over the board. */
const FELT = 48;
const FELT_TOP = 10;
/** Over the board: this share of its side from the edge, and this much (px) for each toast further in should be free of the word. */
const INSET = 0.03;
const CLEAR = 48;

/** Where the toasts of a running game may go: the board's box, and the top of the names (GameScreen.namesTop). */
export interface GameArea {
  board: HTMLElement;
  namesTop(): number;
}

export interface ToastsView {
  el: HTMLElement;
  /** `game`: the running game with nothing over it; null elsewhere, where toasts float at the top of the screen. */
  update(s: AppState, game: GameArea | null): void;
}

/**
 * The newest few toasts, keyed by id so a toast is never re-created (or re-animated). Tap one to dismiss it. They live in the root
 * for good and are placed by hand: at the top of the screen, except over a game without free felt above the names. There they
 * float just inside the board's top edge (the bottom one where the word they may be about lies at the top) and let every tap
 * through to it.
 */
export function createToasts(onDismiss: (id: number) => void): ToastsView {
  const el = h('div', { class: 'toasts', role: 'status', 'aria-live': 'polite' });
  const nodes = new Map<number, HTMLElement>();

  el.addEventListener('click', (e) => {
    const node = e.target instanceof Element ? e.target.closest<HTMLElement>('.toast') : null;
    if (node && !node.classList.contains('out')) onDismiss(Number(node.dataset.id));
  });

  /** What had the focus before a toast took it: it goes back there with the toast. */
  let before: EventTarget | null = null;
  el.addEventListener('focusin', (e) => {
    if (!(e.relatedTarget instanceof Node && el.contains(e.relatedTarget))) before = e.relatedTarget;
  });

  /** Fades a toast out, then removes it. It stays in the DOM meanwhile, outside the ordering below. */
  function leave(node: HTMLElement): void {
    if (node === document.activeElement && before instanceof HTMLElement && before.isConnected) focusOn(before);
    node.classList.add('out');
    attr(node, 'aria-hidden', 'true');
    attr(node, 'tabindex', '-1');
    let timer = 0;
    const done = (e?: Event) => {
      if (e && (e.target !== node || (e as AnimationEvent).animationName !== 'toastOut')) return;
      node.removeEventListener('animationend', done);
      clearTimeout(timer);
      node.remove();
    };
    node.addEventListener('animationend', done);
    timer = window.setTimeout(done, OUT_MS);
  }

  /** The area this queue was placed for; undefined while there is nothing to place. */
  let placed: GameArea | null | undefined;
  /** The squares I had laid tiles on by then. */
  let laid: string[] = [];
  function place(area: GameArea | null): void {
    placed = area;
    el.style.top = area ? `calc(var(--st) + ${FELT_TOP}px)` : '';
    const inset = area ? parseFloat(getComputedStyle(el).top) - FELT_TOP : 0;
    const box = area && area.namesTop() - inset < FELT ? area.board.getBoundingClientRect() : null;
    el.style.bottom = '';
    if (area && box) {
      const top = box.top + box.height * INSET;
      // My tiles, and the word that was turned down: a queue that grows to its full height should leave them in view.
      const word = [...area.board.querySelectorAll('.full > .tile.pend, .c.bad .tile')].map((t) => t.getBoundingClientRect());
      const above = Math.min(...word.map((r) => r.top)) - top;
      const below = box.bottom - Math.max(...word.map((r) => r.bottom));
      const low = above < CLEAR * SHOWN && below > above;
      el.style.top = low ? 'auto' : `${top}px`;
      if (low) el.style.bottom = `${innerHeight - box.bottom + box.height * INSET}px`;
    }
    el.style.left = box ? `${box.left + box.width / 2}px` : '';
    el.style.maxWidth = box ? `${box.width * 0.92}px` : '';
    el.classList.toggle('over', !!box);
  }
  addEventListener('resize', () => {
    if (placed !== undefined) place(placed);
  });

  return {
    el,
    update(s, game) {
      const shown = s.ui.toasts.slice(-SHOWN);
      const keep = new Set(shown.map((t) => t.id));
      // Measured once per queue: a toast does not move while it is being read, unless the screen under it changes or I lay a tile,
      // which it could cover.
      const tiles = s.local.placements.map((p) => `${p.x},${p.y}`);
      if (!shown.length) placed = undefined;
      else if (placed !== game || tiles.some((t) => !laid.includes(t))) place(game);
      laid = tiles;
      for (const [id, node] of nodes) {
        if (!keep.has(id)) {
          nodes.delete(id);
          leave(node);
        }
      }
      shown.forEach((t, i) => {
        let node = nodes.get(t.id);
        if (!node) {
          const mark = t.tone === 'bad' ? icon('alert') : t.tone === 'good' ? icon('check') : null;
          node = h('button', { class: `toast ${t.tone}`, 'data-id': t.id, 'aria-label': `${t.text}. Dismiss` }, mark, h('span', {}, t.text));
          nodes.set(t.id, node);
        }
        // Order among the live toasts only: leaving ones keep their place until they are gone.
        const live = [...el.children].filter((n) => !n.classList.contains('out'));
        if (live[i] !== node) el.insertBefore(node, live[i] ?? null);
      });
    }
  };
}
