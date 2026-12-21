// Motion helpers shared by the views. Durations come from T, so sound (fx) can schedule clacks on the same grid.
// Everything here animates transform/opacity only and degrades to "show the end state" when WAAPI or motion is unavailable.

export const T = {
  fast: 120,
  med: 200,
  slow: 320,
  /** Delay between consecutive tiles of one beat (ms). The CSS reads these as --stg-* custom properties set from here. */
  stagger: { stamp: 35, reveal: 60, deal: 45, recall: 25, sheen: 40 },
  /** Per-moment durations (ms), mirrored by the keyframes in tiles.css. */
  dur: { land: 130, stamp: 150, reveal: 180, rise: 200, flip: 220, recall: 200, drop: 140, back: 180, shake: 280, sheen: 500, chip: 800 }
} as const;

export const EASE_OUT = 'cubic-bezier(.2,.8,.2,1)';
export const EASE_IN = 'cubic-bezier(.4,0,1,1)';

/** A small-overshoot spring for WAAPI; the ease-out curve where linear() is unknown (an unknown easing makes animate() throw). */
export const SPRING =
  typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && CSS.supports('animation-timing-function', 'linear(0, 1)')
    ? 'linear(0, 0.22 6%, 0.6 15%, 0.9 25%, 1.04 35%, 1.06 43%, 1.03 55%, 1.005 70%, 0.998 84%, 1)'
    : EASE_OUT;

const motionQuery = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null;

/** The user asked for reduced motion (read live, so a settings change applies at once). */
export function reduced(): boolean {
  return !!motionQuery?.matches;
}

/** Running one-shot classes per element, so a repeated once() restarts cleanly instead of being cut short by the earlier timer. */
const running = new WeakMap<HTMLElement, Map<string, () => void>>();

/**
 * Adds a one-shot class and removes it on the element's own animationend, or after `fallbackMs` (animationend never fires for
 * an element that is hidden or has no animation). Re-adding restarts the animation. With `name`, only the end of that keyframes
 * animation counts (another animation on the same element, or on its ::before/::after, may end first).
 */
export function once(el: HTMLElement, cls: string, fallbackMs = 700, name?: string): void {
  let mine = running.get(el);
  mine?.get(cls)?.();
  if (el.classList.contains(cls)) {
    el.classList.remove(cls);
    void el.offsetWidth; // restart the animation
  }
  el.classList.add(cls);
  let timer = 0;
  const done = (e?: Event) => {
    if (e && (e.target !== el || (name && (e as AnimationEvent).animationName !== name))) return;
    stop();
    el.classList.remove(cls);
  };
  const stop = () => {
    el.removeEventListener('animationend', done);
    clearTimeout(timer);
    running.get(el)?.delete(cls);
  };
  el.addEventListener('animationend', done);
  timer = window.setTimeout(done, fallbackMs);
  if (!mine) running.set(el, (mine = new Map()));
  mine.set(cls, stop);
}

/** WAAPI with the sharp edges filed off: null when unsupported, the `finished` rejection on cancel is swallowed. */
export function animate(el: Element, keyframes: Keyframe[], opts: KeyframeAnimationOptions): Animation | null {
  if (typeof el.animate !== 'function') return null;
  try {
    const anim = el.animate(keyframes, opts);
    anim.finished.catch(() => undefined);
    return anim;
  } catch {
    return null;
  }
}

/** Viewport rects of `nodes`, for a FLIP measured before a DOM change. */
export function measure(nodes: Iterable<HTMLElement>): Map<HTMLElement, DOMRect> {
  const rects = new Map<HTMLElement, DOMRect>();
  for (const n of nodes) rects.set(n, n.getBoundingClientRect());
  return rects;
}

/**
 * FLIP: each node in `before` that moved glides from its old position to its new one (individual `translate`, so the node's own
 * transform keeps working). `jitter` adds up to that many ms of random delay per node.
 */
export function flip(before: Map<HTMLElement, DOMRect>, opts: { duration?: number; jitter?: number } = {}): Animation[] {
  if (reduced()) return [];
  const out: Animation[] = [];
  for (const [node, was] of before) {
    if (!node.isConnected) continue;
    const now = node.getBoundingClientRect();
    const dx = was.left - now.left;
    const dy = was.top - now.top;
    if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue;
    const anim = animate(node, [{ translate: `${dx}px ${dy}px` }, { translate: '0 0' }], {
      duration: opts.duration ?? T.dur.flip,
      delay: opts.jitter ? Math.random() * opts.jitter : 0,
      easing: EASE_OUT,
      fill: 'backwards'
    });
    if (anim) out.push(anim);
  }
  return out;
}

/**
 * Glides `el` from the viewport rect `from` (another element's box, e.g. a board cell) to where it is now: individual `translate`
 * plus `scale` (centre to centre, width to width). Null under reduced motion or without WAAPI; the element is simply in place.
 */
export function fromRect(el: HTMLElement, from: DOMRect, opts: { duration?: number; delay?: number; easing?: string } = {}): Animation | null {
  if (reduced()) return null;
  const to = el.getBoundingClientRect();
  if (!to.width || !from.width) return null;
  const dx = from.left + from.width / 2 - (to.left + to.width / 2);
  const dy = from.top + from.height / 2 - (to.top + to.height / 2);
  const k = from.width / to.width;
  return animate(el, [{ translate: `${dx}px ${dy}px`, scale: String(k) }, { translate: '0 0', scale: '1' }], {
    duration: opts.duration ?? T.dur.recall,
    delay: opts.delay ?? 0,
    easing: opts.easing ?? EASE_OUT,
    fill: 'backwards'
  });
}

/**
 * Counts `el`'s text from `from` to `to` with an ease-out cubic. Returns a cancel function that leaves the current number shown;
 * the caller decides the final text. Under reduced motion it writes `to` at once.
 */
export function countTo(el: Element, from: number, to: number, ms = 380, onDone?: () => void): () => void {
  if (reduced() || from === to || ms <= 0) {
    el.textContent = String(to);
    onDone?.();
    return () => undefined;
  }
  const start = performance.now();
  let raf = requestAnimationFrame(function step(now) {
    const p = Math.min(1, (now - start) / ms);
    const eased = 1 - (1 - p) ** 3;
    el.textContent = String(Math.round(from + (to - from) * eased));
    if (p < 1) raf = requestAnimationFrame(step);
    else onDone?.();
  });
  return () => cancelAnimationFrame(raf);
}
