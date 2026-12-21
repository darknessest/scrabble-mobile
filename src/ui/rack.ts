import type { AppState } from '../app/types';
import { attr, h, text } from './dom';
import type { UiEvent } from './events';
import { points } from './format';

interface Slot {
  btn: HTMLButtonElement;
  letter: HTMLElement;
  value: HTMLElement;
}

export interface RackView {
  el: HTMLElement;
  update(s: AppState, ev?: UiEvent[]): void;
  /** The next update glides the slots of these tile ids from the given rects (their board cells) home. */
  glideFrom(rects: Map<string, DOMRect>): void;
  /** Rack slot index nearest to a viewport x coordinate. */
  indexAt(clientX: number): number;
}

/** Rack slots are keyed by tile id and moved, never rebuilt. A tile placed on the board leaves an empty well. */
export function createRack(onTap: (tileId: string) => void): RackView {
  const el = h('div', { class: 'rack', role: 'group', 'aria-label': 'Your tiles' });
  const slots = new Map<string, Slot>();

  el.addEventListener('click', (e) => {
    const btn = e.target instanceof Element ? e.target.closest<HTMLElement>('.rt') : null;
    if (btn?.dataset.id && !btn.classList.contains('well')) onTap(btn.dataset.id);
  });

  function slot(id: string): Slot {
    let s = slots.get(id);
    if (!s) {
      const letter = h('b');
      const value = h('i');
      s = { btn: h('button', { class: 'rt', 'data-id': id }, letter, value), letter, value };
      slots.set(id, s);
    }
    return s;
  }

  function update(s: AppState, ev: UiEvent[] = []): void {
    void ev;
    const rack = s.view?.rack ?? [];
    const byId = new Map(rack.map((t) => [t.id, t]));
    const order = s.local.rackOrder.filter((id) => byId.has(id));
    for (const t of rack) if (!order.includes(t.id)) order.push(t.id);

    const placed = new Set(s.local.placements.map((p) => p.tileId));
    if (s.ui.blankFor) placed.add(s.ui.blankFor.tileId);
    const ex = s.local.exchange;

    for (const [id, sl] of slots) {
      if (!byId.has(id)) {
        sl.btn.remove();
        slots.delete(id);
      }
    }
    order.forEach((id, i) => {
      const t = byId.get(id);
      if (!t) return;
      const sl = slot(id);
      const well = placed.has(id);
      const picked = ex.active && ex.tileIds.includes(id);
      const cls = `rt${well ? ' well' : ''}${t.blank ? ' bl' : ''}${picked ? ' x' : ''}`;
      attr(sl.btn, 'class', `${cls}${!ex.active && s.local.selected === id ? ' sel' : ''}`);
      sl.btn.disabled = well;
      text(sl.letter, well ? '' : t.letter);
      text(sl.value, well || t.blank ? '' : String(t.value));
      attr(sl.btn, 'aria-label', well ? 'Empty slot' : t.blank ? 'Blank tile' : `${t.letter}, ${points(t.value)}`);
      attr(sl.btn, 'aria-pressed', ex.active ? String(picked) : null);
      if (el.children[i] !== sl.btn) el.insertBefore(sl.btn, el.children[i] ?? null);
    });
  }

  return {
    el,
    update,
    glideFrom() {},
    indexAt(clientX) {
      const nodes = [...el.children];
      const i = nodes.findIndex((n) => clientX < n.getBoundingClientRect().right);
      return i < 0 ? nodes.length - 1 : i;
    }
  };
}
