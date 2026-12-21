// Pointer-event drag and drop for tiles: rack -> board, board -> board, board -> rack, rack -> rack.
// A press that never moves past the threshold stays a plain click (tap-to-select / tap-to-place).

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

    const move = (e: PointerEvent) => {
      if (e.pointerId !== down.pointerId) return;
      if (!fly) {
        if (Math.hypot(e.clientX - down.clientX, e.clientY - down.clientY) < THRESHOLD) return;
        fly = makeFly(layer, src);
        size = fly.offsetWidth;
        src.el.dataset.lift = '';
        surface.setPointerCapture(e.pointerId);
      }
      const cx = e.clientX;
      const cy = e.clientY - size * lift;
      fly.style.transform = `translate3d(${cx - size / 2}px, ${cy - size / 2}px, 0) scale(1.08)`;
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
      fly.remove();
      delete src.el.dataset.lift;
      if (target) delete target.el.dataset.drop;
      swallowClick = true;
      if (e.type === 'pointerup' && target) hooks.drop(src, target);
    };

    // lostpointercapture bubbles: taking capture from the touched tile fires it on that tile, which is not a cancel.
    const lost = (e: PointerEvent) => {
      if (e.target === surface) end(e);
    };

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
