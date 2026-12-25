// Pointer-event input for tiles: drag and drop (rack -> board, board -> board, board -> rack, rack -> rack) and taps.
// A touch or pen press that stays put is a tap the moment it ends. The click a browser makes of it comes late, and never while
// another finger is down, so fast two-thumb play would lose taps. Mouse, keyboard and screen readers keep the plain click.

import { focusOn } from './dom';
import { animate, EASE_OUT, reduced, T } from './motion';

export type DragSource =
  | { kind: 'rack'; tileId: string; index: number; el: HTMLElement }
  | { kind: 'board'; tileId: string; x: number; y: number; el: HTMLElement };
/** `el` is where the tile would lie: the cell, or its slot of the rack. */
export type DropTarget = { kind: 'cell'; x: number; y: number; el: HTMLElement } | { kind: 'rack'; index: number; el: HTMLElement };

export interface DragHooks {
  /** The draggable thing under a pointerdown, or null. */
  pick(target: Element, clientX: number, clientY: number): DragSource | null;
  /** The drop target at a viewport point, or null when dropping there would do nothing. Asked again with every move. */
  hit(clientX: number, clientY: number, src: DragSource): DropTarget | null;
  /** Returns whether the drop took: the tile then glides into the target, else back to its source. */
  drop(src: DragSource, target: DropTarget): boolean;
  /** A tap that no click has to repeat: what a click on `target` would do. Returns whether there was anything to tap. */
  tap(target: Element, clientX: number, clientY: number): boolean;
  /** The press became a drag (the tile left its place); for the pick-up cue. */
  lift?(src: DragSource): void;
  /** A drag is over; `took`: its drop did. */
  end?(took: boolean): void;
}

export interface Drag {
  /** Puts back the tile of a drag that is still running (a sheet opened over it, or the screen is going away). */
  cancel(): void;
}

/** Travel (px) that turns a press into a drag. A finger wobbles more than a mouse or a pen. */
const THRESHOLD = 6;
const THRESHOLD_TOUCH = 10;
/** A drag this short (px, ms) that ends on the tile it picked up was a sloppy tap. */
const SLOP = 14;
const QUICK = 250;
/** A touched tile floats above the finger so it stays visible, but at most this many tiles high; see rise(). */
const RISE = 0.75;
/** A button tapped while another finger is on the table waits this long (ms) for that finger's own tap to come first. */
const TURN_MS = 150;
/** The click of a press that was handled on release comes within this time (ms) and distance (px) of it, and is ignored. */
const CLICK_MS = 700;
const CLICK_PX = 30;
/** This close (px) to the left or right edge of the screen a finger is taken for a swipe to the page before or after. */
const EDGE = 32;
/** A Back that comes this long (ms) after the system took a finger off a tile is the end of that swipe, not a wish to go back. */
const STOLEN_MS = 2500;
/** The floating tile's scale off the board (a lifted tile is a touch bigger than the rack's). */
const LIFT = 1.08;
/** Over the board the floating tile shrinks toward this many cells wide, so the squares around the target stay visible. */
const OVER_BOARD = 1.3;
/** Premium classes of a cell (style.css) that colour the ring of the tile floating over it. */
const PREMIUMS = ['tw', 'tl', 'dl', 'dw'];
const EASE_BACK = 'cubic-bezier(.4,0,.2,1)';

/**
 * Where the floating tile is drawn: its top-left corner in viewport px and its scale. Positioned with the individual `translate`
 * and `scale` properties, so `scale` can ease (tiles.css) while `translate` follows the finger exactly; one `transform` where those
 * properties are unknown.
 */
interface Pose {
  x: number;
  y: number;
  k: number;
}

const individual = typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && CSS.supports('translate', '1px 1px') && CSS.supports('scale', '1');

function frame(p: Pose): Keyframe {
  return individual ? { translate: `${p.x}px ${p.y}px`, scale: String(p.k) } : { transform: `translate3d(${p.x}px, ${p.y}px, 0) scale(${p.k})` };
}

function setPose(el: HTMLElement, p: Pose): void {
  for (const [prop, value] of Object.entries(frame(p))) el.style.setProperty(prop, String(value));
}

/** Distance from a point to a box; 0 inside it. */
function outside(r: DOMRect, x: number, y: number): number {
  return Math.hypot(Math.max(r.left - x, 0, x - r.right), Math.max(r.top - y, 0, y - r.bottom));
}

/** When the system last took a finger that held a tile (0: nothing to forgive), and how many tiles fingers hold now. */
let stolen = 0;
let held = 0;
// Whatever the player touches next is meant, and so is the Back after it.
addEventListener('pointerdown', () => (stolen = 0), true);
/**
 * Was the Back that has just come made by a finger moving a tile? Where the edge swipe is the system's own (Android), a page cannot
 * decline it; it can only not act on it (index.ts). One swipe is one Back: the next one is wanted.
 */
export function swipedWithTile(): boolean {
  const swiped = stolen > 0 && performance.now() - stolen < STOLEN_MS;
  stolen = 0;
  return swiped || held > 0;
}

/** `layer` hosts the floating tile (it must define the --t tile size and have no transformed ancestor). */
export function enableDrag(layer: HTMLElement, surfaces: HTMLElement[], hooks: DragHooks): Drag {
  /** Ends the drag that is running, if any: only one tile floats at a time, whichever finger lifted it. */
  let running: (() => void) | null = null;
  /** Tiles still gliding to where the last drag left them, by id, and how to land them at once. */
  const landing = new Map<string, () => void>();
  /** A mouse drag ends with a click on some common ancestor: ignore that one click. */
  let swallowClick = false;
  /** Touch presses handled on release whose click may still come. */
  let handled: { x: number; y: number; at: number }[] = [];
  /** The touch that is just beginning is the page's alone: it is on a tile, or at the edge of the screen. */
  let ours = false;

  const covered = () => layer.hidden || layer.inert;

  // iOS swipes to the page before with a finger that starts at the screen's edge, and took the leftmost tiles along. A page declines
  // that by preventing the touchstart. No click follows then: on the board and the rack a press is handled as the finger lifts, and
  // elsewhere only the bare felt is guarded. A touch that no pointerdown announced (VoiceOver makes such) keeps its click.
  const atEdge = (x: number) => x < EDGE || x > innerWidth - EDGE;
  layer.addEventListener(
    'touchstart',
    (e) => {
      const at = e.target instanceof Element ? e.target : null;
      const table = surfaces.some((s) => s.contains(at));
      if (table ? ours : !at?.closest('button, a, input, select, label') && e.touches.length === 1 && atEdge(e.touches[0].clientX)) e.preventDefault();
      ours = false;
    },
    { passive: false }
  );

  for (const surface of surfaces) {
    surface.addEventListener('pointerdown', (e) => press(surface, e));
    surface.addEventListener(
      'click',
      (e) => {
        if (swallowClick) {
          swallowClick = false;
          return e.stopPropagation();
        }
        // A click without a press (keyboard, a screen reader) or far from the last ones is an activation of its own.
        handled = handled.filter((h) => performance.now() - h.at < CLICK_MS);
        const i = e.detail === 0 ? -1 : handled.findIndex((h) => Math.hypot(e.clientX - h.x, e.clientY - h.y) < CLICK_PX);
        if (i < 0) return;
        handled.splice(i, 1);
        e.stopPropagation();
      },
      true
    );
    surface.addEventListener('keydown', () => (swallowClick = false));
  }

  function press(surface: HTMLElement, down: PointerEvent): void {
    swallowClick = false;
    if (down.button !== 0 || !(down.target instanceof Element)) return;
    const from = down.target;
    const mouse = down.pointerType === 'mouse';
    const touch = down.pointerType === 'touch';
    const src = hooks.pick(from, down.clientX, down.clientY);
    if (!src && mouse) return;
    const guarded = (ours = touch && (!!src || atEdge(down.clientX)));
    if (src && !mouse) {
      held++;
      src.el.dataset.press = ''; // :active may not come once the touchstart is prevented
    }

    const began = performance.now();
    let moved = false;
    let fly: HTMLElement | null = null;
    let size = 0;
    let target: DropTarget | null = null;
    let pose: Pose = { x: 0, y: 0, k: LIFT };
    // The boxes a drag needs, measured once when it starts (nothing moves under a drag).
    let board: DOMRect | null = null;
    let home: DOMRect | null = null;
    /** The lower edge of the screen, or of what the home indicator leaves of it. */
    let floor = Infinity;
    let cellSize = 0;
    let small = LIFT;

    const travelled = (e: PointerEvent) => Math.hypot(e.clientX - down.clientX, e.clientY - down.clientY);

    /**
     * How far above the finger the tile is drawn, and dropped. It grows with the movement, so a level drag sorts the rack instead
     * of reaching for the board, and a small nudge on the board stays small.
     */
    function rise(e: PointerEvent): number {
      if (!touch || !src) return 0;
      // Out of the rack the distance to it counts too: in landscape the board is beside the rack, not above it.
      const away = home ? outside(home, e.clientX, e.clientY) : 0;
      const want = src.kind === 'board' ? travelled(e) - cellSize : Math.max(down.clientY - e.clientY, away);
      return Math.min(RISE * size, Math.max(0, want));
    }
    /**
     * The height the tile is at. In landscape the board ends right above the screen's lower edge: with less room under the finger
     * than the tile floats above it, the tile comes down to the finger, or the last row would be out of reach.
     */
    function level(e: PointerEvent): number {
      const up = rise(e);
      const y = e.clientY - up;
      if (!board || e.clientX < board.left || e.clientX > board.right) return y;
      return Math.max(y, Math.min(e.clientY - Math.min(up, Math.max(0, floor - e.clientY)), board.bottom - 1));
    }

    function lift(from: DragSource, e: PointerEvent): HTMLElement {
      landing.get(from.tileId)?.(); // picked up again before it had landed: one tile, not two
      const f = makeFly(layer, from);
      size = f.offsetWidth;
      const cell = layer.querySelector<HTMLElement>('.board .c');
      board = cell?.parentElement?.getBoundingClientRect() ?? null;
      home = surface.getBoundingClientRect();
      floor = innerHeight - (parseFloat(getComputedStyle(layer).getPropertyValue('--sb')) || 0);
      cellSize = cell?.getBoundingClientRect().width ?? 0;
      if (cellSize && size) small = Math.min(LIFT, (OVER_BOARD * cellSize) / size);
      from.el.dataset.lift = '';
      delete from.el.dataset.press;
      if (mouse) document.documentElement.dataset.grabbing = '';
      surface.setPointerCapture(e.pointerId);
      surface.addEventListener('lostpointercapture', lost);
      running = () => finish(null);
      hooks.lift?.(from);
      return f;
    }

    const move = (e: PointerEvent) => {
      if (e.pointerId !== down.pointerId) return;
      if (covered()) return finish(null);
      if (!fly) {
        if (travelled(e) < (touch ? THRESHOLD_TOUCH : THRESHOLD)) return;
        moved = true;
        if (!src || running) return;
        fly = lift(src, e);
      }
      const cx = e.clientX;
      const cy = level(e);
      const over = !!board && outside(board, cx, cy) === 0;
      // It measures the page, so it comes before the tile is moved: the browser then lays out once a frame, not twice.
      const next = hooks.hit(cx, cy, src!);
      pose = { x: cx - size / 2, y: cy - size / 2, k: over ? small : LIFT };
      setPose(fly, pose);
      if (next?.el !== target?.el) {
        if (target) delete target.el.dataset.drop;
        if (next) next.el.dataset.drop = '';
        // The tile covers the square it is over, so its ring takes the square's premium colour (tiles.css).
        const on = next?.kind === 'cell' ? next.el.classList : null;
        fly.dataset.sq = (on && !on.contains('st') && PREMIUMS.find((c) => on.contains(c))) || '';
      }
      target = next;
    };

    const up = (e: PointerEvent) => {
      if (e.pointerId !== down.pointerId) return;
      if (src && !mouse && e.type === 'pointercancel') stolen = performance.now();
      finish(e.type === 'pointerup' && !covered() ? e : null);
    };
    // lostpointercapture bubbles: taking capture from the touched tile fires it on that tile, which is not a cancel.
    const lost = (e: PointerEvent) => {
      if (e.pointerId === down.pointerId && e.target === surface) up(e);
    };

    /** The press is over: `e` is where it was released, null when it was cancelled. */
    function finish(e: PointerEvent | null): void {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      surface.removeEventListener('lostpointercapture', lost);
      if (src && !mouse) {
        held--;
        delete src.el.dataset.press;
      }
      const quick = !!e && travelled(e) < SLOP && performance.now() - began < QUICK;
      if (!fly || !src) {
        if (e && !mouse && (!moved || quick)) tap(e);
        return;
      }
      running = null;
      delete document.documentElement.dataset.grabbing;
      if (target) delete target.el.dataset.drop;
      // From here on the drag holds nothing: input is free while the floating tile lands. The source stays dimmed (data-land)
      // until the tile reaches it, so it is never drawn twice.
      delete src.el.dataset.lift;
      if (mouse) swallowClick = true;
      if (e && quick && onSource(e)) {
        fly.remove();
        hooks.end?.(false);
        return tap(e);
      }
      if (e && !mouse) handled.push({ x: e.clientX, y: e.clientY, at: performance.now() });
      src.el.dataset.land = '';
      const to = e ? target : null;
      const took = !!to && hooks.drop(src, to);
      hooks.end?.(took);
      settle(fly, src, took ? to : null);
    }

    /** The tile would come down where it was picked up: the finger is still on it, or it is over the same rack slot. */
    function onSource(e: PointerEvent): boolean {
      if (target?.kind === 'rack' && src?.kind === 'rack' && target.index === src.index) return true;
      return outside(src!.el.getBoundingClientRect(), e.clientX, e.clientY) === 0;
    }

    function tap(e: PointerEvent): void {
      if (hooks.tap(from, down.clientX, down.clientY) && !mouse) handled.push({ x: e.clientX, y: e.clientY, at: performance.now() });
      // The focus would have come here with the mouse events a prevented touch does not make. Left on a button used before (Menu),
      // it would give that button the next Enter.
      const el = guarded ? from.closest('button') : null;
      if (el?.isConnected) focusOn(el);
    }

    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);

    /** Glides the floating tile into where the drop put it, or back to its source, then removes it. */
    function settle(f: HTMLElement, from: DragSource, to: DropTarget | null): void {
      let dest: HTMLElement | null = null;
      let timer = 0;
      let landed = false;
      const done = () => {
        if (landed) return;
        landed = true;
        clearTimeout(timer);
        if (landing.get(from.tileId) === done) landing.delete(from.tileId);
        f.remove();
        delete from.el.dataset.land;
        if (dest) delete dest.dataset.land;
      };
      if (reduced()) return done();
      landing.set(from.tileId, done);
      // The store renders on the next animation frame; this callback runs right after that render and before the paint.
      requestAnimationFrame(() => {
        if (landed) return;
        // The cell has its tile now, or the well has turned back into one.
        if (to?.el.isConnected && (to.kind === 'cell' ? to.el.classList.contains('full') : !to.el.classList.contains('well'))) dest = to.el;
        // No target, or the drop did not take: the tile goes home.
        const back = !dest;
        // The square it left is empty now, or holds the tile it traded places with.
        if (!back && from.kind === 'board') delete from.el.dataset.land;
        const box = (dest ?? from.el).getBoundingClientRect();
        if (!(dest ?? from.el).isConnected || !box.width || !size) return done();
        // The rack well that turns back into a tile stays dimmed until the floating tile reaches it.
        if (dest && to?.kind === 'rack' && dest !== from.el) dest.dataset.land = '';
        const k = box.width / size;
        const rest: Pose = { x: box.left + box.width / 2 - size / 2, y: box.top + box.height / 2 - size / 2, k };
        const now = individual ? Number.parseFloat(getComputedStyle(f).scale) : NaN;
        const ms = back ? T.dur.back : T.dur.drop;
        const anim = animate(f, [frame({ ...pose, k: Number.isFinite(now) ? now : pose.k }), frame(rest)], {
          duration: ms,
          easing: back ? EASE_BACK : EASE_OUT,
          fill: 'forwards'
        });
        if (!anim) return done();
        anim.onfinish = done;
        anim.oncancel = done;
        timer = window.setTimeout(done, ms + 200);
      });
    }
  }

  return { cancel: () => running?.() };
}

/**
 * The buttons in `bars` answer a touch that overlaps another one: browsers make no click of it, so with two thumbs Play would do
 * nothing. Such a tap runs the button's click as the finger lifts. A finger still on the table then may be about to put down the
 * last letter: it gets TURN_MS to do so first.
 */
export function enableTaps(...bars: HTMLElement[]): void {
  const touches = new Map<number, { btn: HTMLElement | null; crowded: boolean }>();
  let waiting: { run: () => void; timer: number } | null = null;
  /** The button that has just answered: a click the browser makes of the same tap after all is ignored. */
  let answered: { btn: HTMLElement; at: number } | null = null;

  function flush(): void {
    const w = waiting;
    waiting = null;
    clearTimeout(w?.timer);
    w?.run();
  }
  function end(e: PointerEvent): void {
    const t = touches.get(e.pointerId);
    touches.delete(e.pointerId);
    if (waiting) window.setTimeout(flush); // after that finger's own tap (see press above)
    const btn = t?.btn;
    if (!btn || !t.crowded || e.type !== 'pointerup' || outside(btn.getBoundingClientRect(), e.clientX, e.clientY) > 0) return;
    const run = () => {
      if (btn.closest('[inert]')) return;
      answered = { btn, at: performance.now() };
      btn.click();
    };
    flush();
    if (!touches.size) return run();
    waiting = { run, timer: window.setTimeout(flush, TURN_MS) };
  }
  document.addEventListener(
    'pointerdown',
    (e) => {
      if (e.pointerType === 'mouse') return;
      answered = null;
      if (e.isPrimary) touches.clear(); // the first finger down: whatever is left of earlier ones is stale
      for (const t of touches.values()) t.crowded = true;
      const at = e.target;
      const btn = at instanceof Element && bars.some((bar) => bar.contains(at)) ? at.closest('button') : null;
      touches.set(e.pointerId, { btn, crowded: touches.size > 0 });
    },
    true
  );
  for (const type of ['pointerup', 'pointercancel'] as const) document.addEventListener(type, end, true);
  const click = (e: MouseEvent) => {
    if (!answered || !e.isTrusted || e.detail === 0 || performance.now() - answered.at > CLICK_MS) return;
    if (e.target instanceof Node && answered.btn.contains(e.target)) e.stopPropagation();
  };
  for (const bar of bars) bar.addEventListener('click', click, true);
}

function makeFly(layer: HTMLElement, src: DragSource): HTMLElement {
  const fly = document.createElement('div');
  fly.className = ['fly', ...['bl', 'ten'].filter((c) => src.el.classList.contains(c))].join(' ');
  fly.setAttribute('aria-hidden', 'true');
  for (const part of src.el.querySelectorAll('b, i')) fly.append(part.cloneNode(true));
  layer.append(fly);
  return fly;
}
