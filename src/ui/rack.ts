import type { AppState } from '../app/types';
import { attr, h, text } from './dom';
import type { UiEvent } from './events';
import { refillDelay } from './fx';
import { points } from './format';
import { animate, EASE_IN, EASE_OUT, flip, fromRect, measure, once, reduced, T } from './motion';

interface Slot {
  btn: HTMLButtonElement;
  letter: HTMLElement;
  value: HTMLElement;
  /** Showed a well on the last render (placed on the board, or before the deal). */
  well: boolean;
}

/** How the rack shows whose turn it is: dimmed while I wait, a gold lip on the ledge while it is mine; '' in solo or no game. */
export type RackTurn = '' | 'wait' | 'mine';

export interface RackView {
  el: HTMLElement;
  /** `home`: where the tiles that have just come back from the board were (rects by tile id); they glide into their slots. */
  update(s: AppState, ev?: UiEvent[], home?: Map<string, DOMRect>): void;
  /**
   * Tile `id` is dragged over the rack at `clientX`: the others part where it would land, and that slot is returned. A null
   * `clientX` means its own slot, whatever the pointer does (a tile from the board goes back into its well).
   */
  part(id: string, clientX: number | null): { index: number; el: HTMLElement };
  /** The dragged tile left the rack, or did not land: the others close up again. */
  close(): void;
  /** The tile (not a well) a press at `clientX` on `target` means: also from the gaps and the ledge right under it. */
  tileAt(target: Element | null, clientX: number): { id: string; index: number; el: HTMLElement } | null;
  /** A drop at this viewport point belongs to the rack: on it, or let go a little below it. */
  catches(clientX: number, clientY: number): boolean;
  /** What a click on a tile does, for a tap taken on release (drag.ts). False when no tile is there. */
  tap(target: Element, clientX: number): boolean;
  /** `cue`: my turn has just arrived, so the lip grows out of the middle instead of simply being there. */
  setTurn(turn: RackTurn, cue?: boolean): void;
  /** The tiles hop once in order: it is my turn. */
  hop(): void;
  /** The last seconds of my turn: the lip runs out with them. `ends` names the deadline, null: no such hurry. */
  drain(ends: number | null, left?: number): void;
  /** The middle tile leans toward `to` and goes back (the first game's hint). Returns how to stop it. */
  lean(to: Element): () => void;
}

/** The clock is low, and the lip drains, from this much of my turn on (ms). */
export const LOW_MS = 15_000;
/** A dragged tile changes its slot at the centre of the next tile, give or take this (px), so a resting finger never flickers. */
const STICK = 3;
/** The ledge covers this much of the rack's box from below, and a picked tile stands out this much above it (px, style.css). */
const LEDGE = 18;
const RAISED = 18;
/** A press this close (px) beside a tile, in the gap between two, still means that tile. */
const NEAR = 6;
/** A tile let go this far (px) below the rack still lands in it: a thumb sorting tiles sinks as it moves sideways. */
const BELOW = 48;
/** The tiles that stay close up this long (ms) after the last swapped one began to sink, so no two lie on each other. */
const CLOSE_UP = 130;
/** One-shot classes that update() keeps when it rewrites a slot's class. */
const FX = ['rise', 'hop'];

/**
 * Rack slots are keyed by tile id and moved, never rebuilt. A tile placed on the board leaves an empty well. `layer` (fixed, over
 * the screen) takes the tiles of an exchange on their way out.
 */
export function createRack(onTap: (tileId: string) => void, layer: HTMLElement): RackView {
  const el = h('div', { class: 'rack', role: 'group', 'aria-label': 'Your tiles' });
  el.style.setProperty('--stg-deal', `${T.stagger.deal}ms`);
  el.style.setProperty('--stg-hop', `${T.stagger.hop}ms`);
  const slots = new Map<string, Slot>();
  /** The session whose hand has been shown face-up (the deal rises once per session). */
  let dealtFor: string | null = null;
  /** Running FLIP and recall glides, cancelled when a finger comes down so a drag starts from true positions. */
  let anims: Animation[] = [];
  /** The parted rack: the tile it opened for and the slot it would take. */
  let gap: { id: string; to: number } | null = null;
  /** The draining lip: the deadline it runs to, and its animation. */
  let lip: { ends: number; anim: Animation | null } | null = null;

  el.addEventListener('click', (e) => {
    if (e.target instanceof Element) tap(e.target, e.clientX);
  });
  el.addEventListener('pointerdown', () => stopMotion(), true);
  // iOS applies :active (the press lift) only when a touch listener exists on the path.
  el.addEventListener('touchstart', () => undefined, { passive: true });

  function stopMotion(): void {
    for (const a of anims) a.cancel();
    anims = [];
  }

  const children = () => [...el.children] as HTMLElement[];

  function part(id: string, clientX: number | null): ReturnType<RackView['part']> {
    const tiles = children();
    const from = Math.max(0, tiles.findIndex((b) => b.dataset.id === id));
    // Layout boxes: the tiles that have already moved aside still count where they belong.
    const mid = tiles.map((b) => b.offsetLeft + b.offsetWidth / 2);
    const was = gap?.id === id ? gap.to : from;
    let to = from;
    if (clientX !== null) {
      const x = clientX - el.getBoundingClientRect().left;
      while (to < tiles.length - 1 && x > mid[to + 1] + (to + 1 > was ? STICK : -STICK)) to++;
      while (to > 0 && x < mid[to - 1] - (to - 1 < was ? STICK : -STICK)) to--;
    }
    gap = { id, to };
    tiles.forEach((b, i) => {
      const at = i === from ? to : i > from && i <= to ? i - 1 : i < from && i >= to ? i + 1 : i;
      b.style.translate = at === i ? '' : `${mid[at] - mid[i]}px`;
    });
    return { index: to, el: tiles[from] };
  }

  function close(): void {
    gap = null;
    for (const b of children()) b.style.translate = '';
  }

  /** The tiles of my exchange sink behind the ledge: copies of them, cut off at its top edge. */
  function sink(tiles: HTMLElement[]): void {
    const r = el.getBoundingClientRect();
    const box = h('div', { class: 'sink' });
    Object.assign(box.style, { left: `${r.left}px`, top: `${r.top - RAISED}px`, width: `${r.width}px`, height: `${r.height + RAISED - LEDGE}px` });
    tiles.forEach((b, i) => {
      const copy = h('span', { class: b.className });
      copy.append(...[...b.childNodes].map((n) => n.cloneNode(true)));
      Object.assign(copy.style, { left: `${b.offsetLeft}px`, top: `${b.offsetTop + RAISED}px` });
      box.append(copy);
      animate(copy, [{ translate: '0 0', opacity: '1' }, { translate: '0 40px', opacity: '0' }], {
        duration: T.dur.sink,
        delay: i * T.stagger.recall,
        easing: EASE_IN,
        fill: 'both'
      });
    });
    layer.append(box);
    window.setTimeout(() => box.remove(), T.dur.sink + tiles.length * T.stagger.recall);
  }

  function tileAt(target: Element | null, clientX: number): ReturnType<RackView['tileAt']> {
    if (!target || !el.contains(target)) return null;
    let btn = target.closest<HTMLElement>('.rt');
    if (!btn) {
      btn = children().find((b) => clientX < b.getBoundingClientRect().right) ?? children().at(-1) ?? null;
      const r = btn?.getBoundingClientRect();
      if (!r || clientX < r.left - NEAR || clientX > r.right + NEAR) return null;
    }
    const id = btn?.dataset.id;
    return btn && id && !btn.classList.contains('well') ? { id, index: children().indexOf(btn), el: btn } : null;
  }

  function tap(target: Element, clientX: number): boolean {
    const t = tileAt(target, clientX);
    if (t) onTap(t.id);
    return !!t;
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

  function update(s: AppState, ev: UiEvent[] = [], home: Map<string, DOMRect> = new Map()): void {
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

    // Which new tiles are set down on the ledge.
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
    const lifted = !!document.querySelector('[data-lift]');
    const dom = children();
    const changed = dom.length !== order.length || order.some((id, i) => dom[i]?.dataset.id !== id);
    let before: Map<HTMLElement, DOMRect> | null = null;
    let jitter = 0;
    if (changed && faceUp && !firstFaceUp && !reduced() && !lifted) {
      const kept = order.filter((id) => slots.has(id) && !home.has(id) && !rise.has(id)).map((id) => slots.get(id)!.btn);
      const moving = kept.filter((b) => !b.hasAttribute('data-land'));
      if (moving.length) {
        before = measure(moving);
        stopMotion();
        const was = dom.map((n) => n.dataset.id ?? '');
        if (sameSet(was, order) && !singleMove(was, order)) jitter = 30; // a shuffle reads as a hand mixing, not a slide
      }
    }

    let closeUp = 0;
    if (!reduced() && ev.some((e) => e.t === 'exchange' && e.by === 'me')) {
      const swapped = [...slots].filter(([id, sl]) => !byId.has(id) && sl.btn.classList.contains('x')).map(([, sl]) => sl.btn);
      sink(swapped);
      closeUp = CLOSE_UP + (swapped.length - 1) * T.stagger.recall;
    }
    // The tile under the keyboard's focus goes to the board, or away with my word: the focus stays on the rack.
    const at = dom.findIndex((b) => b === document.activeElement);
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
      const cls = `rt${well ? ' well' : ''}${t.blank && !well ? ' bl' : ''}${t.value > 9 ? ' ten' : ''}${picked ? ' x' : ''}`;
      const keep = [...sl.btn.classList].filter((c) => FX.includes(c)).join(' ');
      attr(sl.btn, 'class', `${cls}${!ex.active && s.local.selected === id ? ' sel' : ''}${keep ? ` ${keep}` : ''}`);
      sl.btn.disabled = well;
      text(sl.letter, well ? '' : t.letter);
      text(sl.value, well || t.blank ? '' : String(t.value));
      attr(sl.btn, 'aria-label', well ? 'Empty slot' : t.blank ? 'Blank tile' : `${t.letter}, ${points(t.value)}`);
      attr(sl.btn, 'aria-pressed', well ? null : String(ex.active ? picked : s.local.selected === id));
      if (el.children[i] !== sl.btn) el.insertBefore(sl.btn, el.children[i] ?? null);
      if (sl.well && !well && home.has(id)) back.push(sl);
      if (!well && rise.has(id)) risen.push(sl);
      sl.well = well;
    });

    if (gap && !lifted) {
      // The tile was dropped into the gap: the new order puts every tile where it already stands, so nothing may slide.
      el.classList.add('still');
      close();
      void el.offsetWidth;
    }
    if (before) anims.push(...flip(before, { duration: T.dur.flip, delay: closeUp, jitter }));
    el.classList.remove('still');
    if (at >= 0 && (!dom[at].isConnected || dom[at].matches(':disabled'))) {
      const rest = children().filter((b) => !b.matches(':disabled'));
      (rest.find((b) => children().indexOf(b) >= at) ?? rest.at(-1))?.focus({ preventScroll: true });
    }

    // Recall: slots that turn from wells back into tiles glide in from their board cells.
    back.forEach((sl, i) => {
      const rect = home.get(sl.btn.dataset.id ?? '');
      const a = rect && fromRect(sl.btn, rect, { duration: T.dur.recall, delay: i * T.stagger.recall });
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
    part,
    close,
    tileAt,
    catches(clientX, clientY) {
      const r = el.getBoundingClientRect();
      return clientX >= r.left && clientX <= r.right && clientY >= r.top && clientY <= r.bottom + BELOW;
    },
    tap,
    setTurn(turn, cue = false) {
      el.classList.toggle('wait', turn === 'wait');
      const grow = turn === 'mine' && cue && !el.classList.contains('mine') && !reduced();
      el.classList.toggle('mine', turn === 'mine');
      if (grow) once(el, 'grow', T.slow + 300, 'lipGrow');
    },
    hop() {
      if (reduced()) return;
      const tiles = children().filter((b) => !b.classList.contains('well'));
      tiles.forEach((b, i) => {
        b.style.setProperty('--i', String(i));
        once(b, 'hop', T.dur.hop + i * T.stagger.hop + 300, 'rtHop');
      });
    },
    drain(ends, left = 0) {
      if (ends === (lip?.ends ?? null)) return;
      const old = lip?.anim;
      el.classList.toggle('low', ends !== null);
      if (ends === null) {
        lip = null;
        // It fades out as short as it has become, unless it goes on as the plain lip of a turn whose clock is held.
        old?.pause();
        window.setTimeout(() => old?.cancel(), el.classList.contains('mine') ? 0 : T.med);
        return;
      }
      old?.cancel();
      // Always the whole run, started where the clock is. Reduced motion: one step a second, with the digits.
      const anim = animate(el, [{ scale: '1 1' }, { scale: '0 1' }], {
        duration: LOW_MS,
        easing: reduced() ? `steps(${LOW_MS / 1000})` : 'linear',
        fill: 'forwards',
        pseudoElement: '::before'
      });
      if (anim) anim.currentTime = LOW_MS - left;
      lip = { ends, anim };
    },
    lean(to) {
      const tiles = children().filter((b) => !b.classList.contains('well'));
      const b = tiles[tiles.length >> 1];
      if (!b || reduced()) return () => undefined;
      const from = b.getBoundingClientRect();
      const star = to.getBoundingClientRect();
      const dx = 0.35 * (star.left + star.width / 2 - from.left - from.width / 2);
      const dy = 0.35 * (star.top + star.height / 2 - from.top - from.height / 2);
      const there = { translate: `${dx}px ${dy}px`, scale: '1.06' };
      const { lean, rest } = T.dur;
      const ms = 2 * lean + rest;
      const anim = animate(
        b,
        [
          { translate: '0 0', scale: '1', easing: EASE_OUT },
          { ...there, offset: lean / ms },
          { ...there, offset: (lean + rest) / ms, easing: EASE_OUT },
          { translate: '0 0', scale: '1' }
        ],
        { duration: ms }
      );
      return () => anim?.cancel();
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
