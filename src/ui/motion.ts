// Motion helpers shared by the views. Durations come from T, so sound (fx) can schedule clacks on the same grid.
// Everything here animates transform/opacity only and degrades to "show the end state" when WAAPI or motion is unavailable.

export const T = {
  fast: 120,
  med: 200,
  slow: 320,
  stagger: { stamp: 35, reveal: 60, deal: 45, recall: 25 }
} as const;

export const EASE_OUT = 'cubic-bezier(.2,.8,.2,1)';
export const EASE_IN = 'cubic-bezier(.4,0,1,1)';

const motionQuery = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null;

/** The user asked for reduced motion (read live, so a settings change applies at once). */
export function reduced(): boolean {
  return !!motionQuery?.matches;
}

/**
 * Adds a one-shot class and removes it on the element's own animationend, or after `fallbackMs` (animationend never fires for
 * an element that is hidden or has no animation). Re-adding restarts the animation.
 */
export function once(el: HTMLElement, cls: string, fallbackMs = 700): void {
  el.classList.remove(cls);
  void el.offsetWidth; // restart the animation
  el.classList.add(cls);
  let timer = 0;
  const done = (e?: Event) => {
    if (e && e.target !== el) return;
    el.removeEventListener('animationend', done);
    clearTimeout(timer);
    el.classList.remove(cls);
  };
  el.addEventListener('animationend', done);
  timer = window.setTimeout(done, fallbackMs);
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
      duration: opts.duration ?? 220,
      delay: opts.jitter ? Math.random() * opts.jitter : 0,
      easing: EASE_OUT,
      fill: 'backwards'
    });
    if (anim) out.push(anim);
  }
  return out;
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
