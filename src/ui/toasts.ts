import type { AppState } from '../app/types';
import { attr, h, icon } from './dom';

const SHOWN = 3;
/** Removal fallback for a leaving toast (its exit is 160 ms; animationend never fires while hidden or without animations). */
const OUT_MS = 250;

export interface ToastsView {
  el: HTMLElement;
  update(s: AppState): void;
}

/** The newest few toasts, keyed by id so a toast is never re-created (or re-animated). Tap one to dismiss it. */
export function createToasts(onDismiss: (id: number) => void): ToastsView {
  const el = h('div', { class: 'toasts', role: 'status', 'aria-live': 'polite' });
  const nodes = new Map<number, HTMLElement>();

  el.addEventListener('click', (e) => {
    const node = e.target instanceof Element ? e.target.closest<HTMLElement>('.toast') : null;
    if (node && !node.classList.contains('out')) onDismiss(Number(node.dataset.id));
  });

  /** Fades a toast out, then removes it. It stays in the DOM meanwhile, outside the ordering below. */
  function leave(node: HTMLElement): void {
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

  return {
    el,
    update(s) {
      const shown = s.ui.toasts.slice(-SHOWN);
      const keep = new Set(shown.map((t) => t.id));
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
