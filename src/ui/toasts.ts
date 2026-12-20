import type { AppState } from '../app/types';
import { h, icon } from './dom';

const SHOWN = 3;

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
    if (node) onDismiss(Number(node.dataset.id));
  });

  return {
    el,
    update(s) {
      const shown = s.ui.toasts.slice(-SHOWN);
      const keep = new Set(shown.map((t) => t.id));
      for (const [id, node] of nodes) {
        if (!keep.has(id)) {
          node.remove();
          nodes.delete(id);
        }
      }
      shown.forEach((t, i) => {
        let node = nodes.get(t.id);
        if (!node) {
          const mark = t.tone === 'bad' ? icon('alert') : t.tone === 'good' ? icon('check') : null;
          node = h('button', { class: `toast ${t.tone}`, 'data-id': t.id, 'aria-label': `${t.text}. Dismiss` }, mark, h('span', {}, t.text));
          nodes.set(t.id, node);
        }
        if (el.children[i] !== node) el.insertBefore(node, el.children[i] ?? null);
      });
    }
  };
}
