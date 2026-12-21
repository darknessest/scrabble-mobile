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
addEventListener('keydown', () => (keyed = true), true);
addEventListener('pointerdown', () => (keyed = false), true);

/**
 * The last input was a key, not a pointer. A screen, stage or sheet it opened then moves focus to its first control; after a
 * touch only the container itself takes focus, so no ring appears.
 */
export const byKey = (): boolean => keyed;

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
