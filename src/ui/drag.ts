// Pointer-event drag and drop for tiles: rack -> board, board -> board, board -> rack, rack -> rack.
// A press that never moves past the threshold stays a plain click (tap-to-select / tap-to-place).

import { animate, EASE_OUT, reduced, T } from './motion';

export type DragSource = { kind: 'rack'; tileId: string; el: HTMLElement } | { kind: 'board'; x: number; y: number; el: HTMLElement };
export type DropTarget = { kind: 'cell'; x: number; y: number; el: HTMLElement } | { kind: 'rack'; index: number; el: HTMLElement };

export interface DragHooks {
  /** The draggable thing under a pointerdown target, or null. */
  pick(target: Element): DragSource | null;
  /** The drop target at a viewport point, or null when dropping there would do nothing. */
  hit(clientX: number, clientY: number, src: DragSource): DropTarget | null;
  drop(src: DragSource, target: DropTarget): void;
  /** The press became a drag (the tile left its place); for the pick-up cue. */
  lift?(src: DragSource): void;
}

const THRESHOLD = 6;
/** The floating tile's scale off the board (a lifted tile is a touch bigger than the rack's). */
const LIFT = 1.08;
/** Over the board the floating tile shrinks toward this many cells wide, so the squares around the target stay visible. */
const OVER_BOARD = 1.3;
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

/** `layer` hosts the floating tile (it must define the --t tile size and have no transformed ancestor). */
export function enableDrag(layer: HTMLElement, surfaces: HTMLElement[], hooks: DragHooks): void {
  let swallowClick = false;

  for (const surface of surfaces) {
    surface.addEventListener('pointerdown', (e) => start(surface, e));
    // A drag ends with a pointerup that some browsers turn into a click on the source: ignore that one click.
    surface.addEventListener(
      'click',
      (e) => {
        if (!swallowClick) return;
        swallowClick = false;
        e.stopPropagation();
      },
      true
    );
    surface.addEventListener('keydown', () => (swallowClick = false));
  }

  function start(surface: HTMLElement, down: PointerEvent): void {
    swallowClick = false;
    if (!down.isPrimary || down.button !== 0 || !(down.target instanceof Element)) return;
    const src = hooks.pick(down.target);
    if (!src) return;

    // Lift the tile above the finger on touch so it stays visible.
    const lift = down.pointerType === 'touch' ? 0.75 : 0;
    let fly: HTMLElement | null = null;
    let size = 0;
    let target: DropTarget | null = null;
    let pose: Pose = { x: 0, y: 0, k: LIFT };
    // The board's box and the floating tile's scale over it, measured once when the drag starts (nothing moves under a drag).
    let board: DOMRect | null = null;
    let small = LIFT;

    const move = (e: PointerEvent) => {
      if (e.pointerId !== down.pointerId) return;
      if (!fly) {
        if (Math.hypot(e.clientX - down.clientX, e.clientY - down.clientY) < THRESHOLD) return;
        fly = makeFly(layer, src);
        size = fly.offsetWidth;
        const cell = layer.querySelector<HTMLElement>('.board .c');
        board = cell?.parentElement?.getBoundingClientRect() ?? null;
        if (cell && size) small = Math.min(LIFT, (OVER_BOARD * cell.getBoundingClientRect().width) / size);
        src.el.dataset.lift = '';
        surface.setPointerCapture(e.pointerId);
        hooks.lift?.(src);
      }
      const cx = e.clientX;
      const cy = e.clientY - size * lift;
      const over = !!board && cx >= board.left && cx <= board.right && cy >= board.top && cy <= board.bottom;
      pose = { x: cx - size / 2, y: cy - size / 2, k: over ? small : LIFT };
      setPose(fly, pose);
      const next = hooks.hit(cx, cy, src);
      if (next?.el !== target?.el) {
        if (target) delete target.el.dataset.drop;
        if (next) next.el.dataset.drop = '';
      }
      target = next;
    };

    const end = (e: PointerEvent) => {
      if (e.pointerId !== down.pointerId) return;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      surface.removeEventListener('lostpointercapture', lost);
      if (!fly) return;
      if (target) delete target.el.dataset.drop;
      swallowClick = true;
      // From here on the drag holds nothing: input is free while the floating tile lands. The source stays dimmed (data-land)
      // until the tile reaches it, so it is never drawn twice.
      delete src.el.dataset.lift;
      src.el.dataset.land = '';
      const to = e.type === 'pointerup' ? target : null;
      // A board tile dropped on the rack lands in the well that turns back into a tile.
      const wells = to?.kind === 'rack' && src.kind === 'board' ? [...to.el.querySelectorAll<HTMLElement>('.rt.well')] : [];
      if (to) hooks.drop(src, to);
      settle(fly, src, to, wells);
    };

    // lostpointercapture bubbles: taking capture from the touched tile fires it on that tile, which is not a cancel.
    const lost = (e: PointerEvent) => {
      if (e.target === surface) end(e);
    };

    /** Glides the floating tile into where the drop put it, or back to its source, then removes it. */
    function settle(f: HTMLElement, from: DragSource, to: DropTarget | null, wells: HTMLElement[]): void {
      let dest: HTMLElement | null = null;
      const finish = () => {
        f.remove();
        delete from.el.dataset.land;
        if (dest) delete dest.dataset.land;
      };
      if (reduced()) return finish();
      // The store renders on the next animation frame; this callback runs right after that render and before the paint.
      requestAnimationFrame(() => {
        if (to?.kind === 'cell') dest = to.el.classList.contains('full') ? to.el : null;
        else if (to?.kind === 'rack') dest = from.kind === 'rack' ? from.el : (wells.find((w) => w.isConnected && !w.classList.contains('well')) ?? null);
        if (dest && !dest.isConnected) dest = null;
        // No target, or the drop did not take: the tile goes home.
        const home = !dest;
        const box = (dest ?? from.el).getBoundingClientRect();
        if (!(dest ?? from.el).isConnected || !box.width || !size) return finish();
        // The rack well that turns back into a tile stays dimmed until the floating tile reaches it.
        if (dest && to?.kind === 'rack' && dest !== from.el) dest.dataset.land = '';
        const k = box.width / size;
        const rest: Pose = { x: box.left + box.width / 2 - size / 2, y: box.top + box.height / 2 - size / 2, k };
        const now = individual ? Number.parseFloat(getComputedStyle(f).scale) : NaN;
        const anim = animate(f, [frame({ ...pose, k: Number.isFinite(now) ? now : pose.k }), frame(rest)], {
          duration: home ? T.dur.back : T.dur.drop,
          easing: home ? EASE_BACK : EASE_OUT,
          fill: 'forwards'
        });
        if (!anim) return finish();
        let timer = 0;
        const done = () => {
          clearTimeout(timer);
          anim.onfinish = null;
          anim.oncancel = null;
          finish();
        };
        anim.onfinish = done;
        anim.oncancel = done;
        timer = window.setTimeout(done, (home ? T.dur.back : T.dur.drop) + 200);
      });
    }

    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
    surface.addEventListener('lostpointercapture', lost);
  }
}

function makeFly(layer: HTMLElement, src: DragSource): HTMLElement {
  const fly = document.createElement('div');
  fly.className = `fly${src.el.classList.contains('bl') ? ' bl' : ''}`;
  fly.setAttribute('aria-hidden', 'true');
  for (const part of src.el.querySelectorAll('b, i')) fly.append(part.cloneNode(true));
  layer.append(fly);
  return fly;
}
