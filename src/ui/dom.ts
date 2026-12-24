import type { IconName } from './icons';

type Child = Node | string | null | false;
type Props = Record<string, string | number | boolean | null | ((e: Event) => void)>;

/** Creates an element. `on*` function props become listeners; `true` sets an empty attribute; null/false skip. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (v === true) el.setAttribute(k, '');
    else if (v !== null && v !== false) el.setAttribute(k, String(v));
  }
  el.append(...children.filter((c): c is Node | string => c !== null && c !== false));
  return el;
}

let keyed = false;
addEventListener(
  'keydown',
  (e) => {
    // Typing into a field says nothing about it: a phone's own keyboard sends the same keys.
    const typing = e.key !== 'Tab' && e.target instanceof Element && e.target.matches('input:not([type="checkbox"], [type="radio"])');
    if (!typing) keyed = true;
  },
  true
);
addEventListener('pointerdown', () => (keyed = false), true);

/**
 * The last input was a key, not a pointer. A screen, stage or sheet it opened then moves focus to its first control; after a
 * touch only the container itself takes focus, so no ring appears.
 */
export const byKey = (): boolean => keyed;

/** Focuses without scrolling; the ring shows only when the last input was a key (the browsers guess differently). */
export function focusOn(el: HTMLElement): void {
  el.focus({ preventScroll: true, focusVisible: keyed } as FocusOptions);
}

/** Moves focus into something that has just opened: `first` after a key press, else `box` itself (tabindex -1). */
export function enter(box: HTMLElement, first: HTMLElement | null): void {
  focusOn(keyed && first ? first : box);
}

let pressed: Element | null = null;
addEventListener('click', (e) => (pressed = e.target instanceof Element ? e.target.closest('button') : null), true);

/** What has the focus, to give it back later. Safari does not focus a button it taps but the screen around it: then the button pressed last. */
export function focused(): Element | null {
  const at = document.activeElement;
  return at && at !== document.body && !at.matches('.screen') ? at : pressed;
}

/** An element on its way out: see leaving(). */
export interface Leaving {
  start(): void;
  /** Stops an exit still running, so the element can be shown again; false when there was none. */
  cancel(): boolean;
  running(): boolean;
}

const ios = typeof CSS !== 'undefined' && CSS.supports('-webkit-touch-callout', 'none');
/**
 * iOS tints Safari's bars, and the status strip beside the page on a folded phone turned sideways, with the colour of what is fixed
 * at that edge, and keeps a sheet's paper or its shade after the sheet has gone. It looks again when something new is fixed there:
 * for a moment, a strip of felt too faint to see along every edge (1 px, or one layer over the whole page, is not enough for it).
 */
function retint(): void {
  if (!ios) return;
  const strips = ['top', 'right', 'bottom', 'left'].map((edge) => h('div', { class: `retint ${edge}`, 'aria-hidden': 'true' }));
  window.setTimeout(() => document.body.append(...strips), 80);
  window.setTimeout(() => strips.forEach((s) => s.remove()), 280);
}

/** Lets `el` play its exit (class `out`, input passes through it) for `ms` before it is hidden. */
export function leaving(el: HTMLElement, ms: number): Leaving {
  let timer = 0;
  const cancel = () => {
    if (!timer) return false;
    clearTimeout(timer);
    timer = 0;
    el.classList.remove('out');
    el.inert = false;
    return true;
  };
  return {
    cancel,
    running: () => timer !== 0,
    start() {
      if (timer) return;
      el.inert = true;
      el.classList.add('out');
      timer = window.setTimeout(() => {
        show(el, false);
        cancel();
        retint();
      }, ms);
    }
  };
}

const SVG_NS = 'http://www.w3.org/2000/svg';

export function icon(name: IconName, cls = 'ico'): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', cls);
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(SVG_NS, 'use');
  use.setAttribute('href', `#i-${name}`);
  svg.append(use);
  return svg;
}

export function setIcon(svg: SVGSVGElement, name: IconName): void {
  attr(svg.firstElementChild as Element, 'href', `#i-${name}`);
}

export function text(el: Node, value: string): void {
  if (el.textContent !== value) el.textContent = value;
}

/** Sets or (with null) removes an attribute, touching the DOM only on change. */
export function attr(el: Element, name: string, value: string | null): void {
  if (value === null) {
    if (el.hasAttribute(name)) el.removeAttribute(name);
  } else if (el.getAttribute(name) !== value) {
    el.setAttribute(name, value);
  }
}

export function show(el: Element, visible: boolean): void {
  attr(el, 'hidden', visible ? null : '');
}

const listKeys = new WeakMap<Element, string>();

/** Rebuilds an element's children only when `key` (a digest of the data they show) changes. */
export function list(el: Element, key: string, build: () => Node[]): void {
  if (listKeys.get(el) === key) return;
  listKeys.set(el, key);
  el.replaceChildren(...build());
}
