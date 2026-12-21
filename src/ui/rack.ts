import type { AppState } from '../app/types';
import { attr, h, text } from './dom';
import type { UiEvent } from './events';
import { refillDelay } from './fx';
import { points } from './format';
import { flip, fromRect, measure, once, reduced, T } from './motion';

interface Slot {
  btn: HTMLButtonElement;
  letter: HTMLElement;
  value: HTMLElement;
  /** Showed a well on the last render (placed on the board, or before the deal). */
  well: boolean;
}

export interface RackView {
  el: HTMLElement;
  update(s: AppState, ev?: UiEvent[]): void;
  /** The next update glides the slots of these tile ids from the given rects (their board cells) home. */
  glideFrom(rects: Map<string, DOMRect>): void;
  /** Rack slot index nearest to a viewport x coordinate. */
  indexAt(clientX: number): number;
}

/** A glideFrom() entry waits this long for its slot to turn back into a tile, then is dropped. */
const GLIDE_TTL = 600;

/** Rack slots are keyed by tile id and moved, never rebuilt. A tile placed on the board leaves an empty well. */
export function createRack(onTap: (tileId: string) => void): RackView {
  const el = h('div', { class: 'rack', role: 'group', 'aria-label': 'Your tiles' });
  el.style.setProperty('--stg-deal', `${T.stagger.deal}ms`);
  const slots = new Map<string, Slot>();
  /** The session whose hand has been shown face-up (the deal rises once per session). */
  let dealtFor: string | null = null;
  /** Running FLIP and recall glides, cancelled when a finger comes down so a drag starts from true positions. */
  let anims: Animation[] = [];
  const glides = new Map<string, { rect: DOMRect; at: number }>();

  el.addEventListener('click', (e) => {
    const btn = e.target instanceof Element ? e.target.closest<HTMLElement>('.rt') : null;
    if (btn?.dataset.id && !btn.classList.contains('well')) onTap(btn.dataset.id);
  });
  el.addEventListener('pointerdown', () => stopMotion(), true);
  // iOS applies :active (the press lift) only when a touch listener exists on the path.
  el.addEventListener('touchstart', () => undefined, { passive: true });

  function stopMotion(): void {
    for (const a of anims) a.cancel();
    anims = [];
  }

  function slot(id: string): Slot {
    let s = slots.get(id);
    if (!s) {
      const letter = h('b');
      const value = h('i');
      s = { btn: h('button', { class: 'rt', 'data-id': id }, letter, value), letter, value, well: true };
      slots.set(id, s);
    }
    return s;
  }

  function update(s: AppState, ev: UiEvent[] = []): void {
    const rack = s.view?.rack ?? [];
    const byId = new Map(rack.map((t) => [t.id, t]));
    const order = s.local.rackOrder.filter((id) => byId.has(id));
    for (const t of rack) if (!order.includes(t.id)) order.push(t.id);

    // Before the start every slot is an empty well: the hand is dealt at Go, never flashed behind the ready gate.
    const faceUp = !!s.view && (s.session ? s.session.started : true);
    const game = s.session?.id ?? s.view?.sessionId ?? null;
    attr(el, 'aria-label', faceUp || !rack.length ? 'Your tiles' : 'Tiles are dealt at the start');

    const placed = new Set(s.local.placements.map((p) => p.tileId));
    if (s.ui.blankFor) placed.add(s.ui.blankFor.tileId);
    const ex = s.local.exchange;
    const now = performance.now();
    for (const [id, g] of glides) if (now - g.at > GLIDE_TTL || !byId.has(id)) glides.delete(id);

    // Which new tiles rise from behind the ledge.
    const rise = new Set<string>();
    let silent = false;
    for (const e of ev) {
      if (e.t === 'deal') {
        if (e.silent) silent = true;
        else for (const id of e.ids) rise.add(id);
      } else if (e.t === 'draw') for (const id of e.ids) rise.add(id);
    }
    const firstFaceUp = faceUp && game !== null && dealtFor !== game;
    if (firstFaceUp) {
      dealtFor = game;
      // A first face-up render without a deal event (the screen was hidden when it came) still deals a fresh game.
      if (!silent && !rise.size && (s.view?.moveNumber ?? 0) === 0) for (const id of order) rise.add(id);
    }
    if (silent || !faceUp) rise.clear();

    // FLIP only when the order actually changes, never while a finger holds a tile (data-lift), and never across the deal itself.
    // A tile a drag is landing in (data-land) stays put: the floating tile glides into it.
    const dom = [...el.children] as HTMLElement[];
    const changed = dom.length !== order.length || order.some((id, i) => dom[i]?.dataset.id !== id);
    let before: Map<HTMLElement, DOMRect> | null = null;
    let jitter = 0;
    if (changed && faceUp && !firstFaceUp && !reduced() && !document.querySelector('[data-lift]')) {
      const kept = order.filter((id) => slots.has(id) && !glides.has(id) && !rise.has(id)).map((id) => slots.get(id)!.btn);
      const moving = kept.filter((b) => !b.hasAttribute('data-land'));
      if (moving.length) {
        before = measure(moving);
        stopMotion();
        const was = dom.map((n) => n.dataset.id ?? '');
        if (sameSet(was, order) && !singleMove(was, order)) jitter = 30; // a shuffle reads as a hand mixing, not a slide
      }
    }

    for (const [id, sl] of slots) {
      if (!byId.has(id)) {
        sl.btn.remove();
        slots.delete(id);
      }
    }
    const back: Slot[] = [];
    const risen: Slot[] = [];
    order.forEach((id, i) => {
      const t = byId.get(id);
      if (!t) return;
      const sl = slot(id);
      const well = !faceUp || placed.has(id);
      const picked = ex.active && ex.tileIds.includes(id);
      const cls = `rt${well ? ' well' : ''}${t.blank && !well ? ' bl' : ''}${picked ? ' x' : ''}`;
      const keep = [...sl.btn.classList].filter((c) => c === 'rise').join(' ');
      attr(sl.btn, 'class', `${cls}${!ex.active && s.local.selected === id ? ' sel' : ''}${keep ? ` ${keep}` : ''}`);
      sl.btn.disabled = well;
      text(sl.letter, well ? '' : t.letter);
      text(sl.value, well || t.blank ? '' : String(t.value));
      attr(sl.btn, 'aria-label', well ? 'Empty slot' : t.blank ? 'Blank tile' : `${t.letter}, ${points(t.value)}`);
      attr(sl.btn, 'aria-pressed', ex.active ? String(picked) : null);
      if (el.children[i] !== sl.btn) el.insertBefore(sl.btn, el.children[i] ?? null);
      if (sl.well && !well && glides.has(id)) back.push(sl);
      if (!well && rise.has(id)) risen.push(sl);
      sl.well = well;
    });

    if (before) anims.push(...flip(before, { duration: T.dur.flip, jitter }));

    // Recall: slots that turn from wells back into tiles glide in from their board cells.
    back.forEach((sl, i) => {
      const id = sl.btn.dataset.id ?? '';
      const g = glides.get(id);
      glides.delete(id);
      if (!g) return;
      const a = fromRect(sl.btn, g.rect, { duration: T.dur.recall, delay: i * T.stagger.recall });
      if (a) anims.push(a);
    });

    // Deal and refill: CSS keyframes staggered by --i, one-shot so a re-shown screen does not replay them.
    // A refill waits for my word to stamp (and its bingo) so it rises with its own deal cue; reduced motion drops the delay.
    // Any other deal takes the game screen's --rise0, if index.ts set one (Go: the gate starts to leave first).
    const lead = risen.length && !reduced() ? Math.round(refillDelay(ev)) : 0;
    risen.forEach((sl, i) => {
      sl.btn.style.setProperty('--i', String(i));
      if (lead) sl.btn.style.setProperty('--rise0', `${lead}ms`);
      else sl.btn.style.removeProperty('--rise0');
      once(sl.btn, 'rise', lead + T.dur.rise + i * T.stagger.deal + 300, 'rtRise');
    });
    anims = anims.filter((a) => a.playState !== 'finished');
  }

  return {
    el,
    update,
    glideFrom(rects) {
      const at = performance.now();
      for (const [id, rect] of rects) glides.set(id, { rect, at });
    },
    indexAt(clientX) {
      const nodes = [...el.children];
      const i = nodes.findIndex((n) => clientX < n.getBoundingClientRect().right);
      return i < 0 ? nodes.length - 1 : i;
    }
  };
}

function sameSet(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  const set = new Set(a);
  return b.every((id) => set.has(id));
}

/** b is a with exactly one tile moved (a drag reorder), as opposed to a shuffle. */
function singleMove(a: string[], b: string[]): boolean {
  for (const id of a) {
    const ra = a.filter((x) => x !== id);
    const rb = b.filter((x) => x !== id);
    if (ra.every((x, i) => rb[i] === x)) return true;
  }
  return false;
}
