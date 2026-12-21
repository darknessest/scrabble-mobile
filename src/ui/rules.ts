// The rules line: a row of 44 px chips, each a label with an invisible native <select> on top. Used on Home (prefs), in the Ready
// gate and on the game-over stage (host or solo edits, guest reads), and read-only in the Menu.
// The native select gives every platform its own picker with keyboard and VoiceOver support; its 16 px font keeps iOS from
// zooming. A chip whose select has focus is never re-rendered, so an incoming state cannot close an open picker.

import type { DictState, SessionSettings } from '../app/types';
import { dictKeyFor } from '../dict/dictionary';
import { attr, h, icon, show, text } from './dom';
import { mmss } from './format';
import type { IconName } from './icons';
import { once } from './motion';

export interface RulesOptions {
  /** 'home': timer, min word, RU words (Home's EN/RU tiles pick the tile set). 'session': merged tile set, timer, min word. */
  layout: 'home' | 'session';
  tone: 'felt' | 'paper';
  onChange(patch: Partial<SessionSettings>): void;
}

export interface RulesUpdate {
  /** Chips are pickers; false draws plain read-only chips. */
  edit: boolean;
  /** Editable chips shown but disabled (the countdown is running). */
  locked?: boolean;
  /** The session dictionary, shown as a bar (downloading) or a red ring (error) under the tile-set chip. */
  dict?: { state: DictState; progress?: number };
  /**
   * What the values belong to (the session id). While edit is false, a chip whose value changed since the last update with the
   * same key flashes gold and the change is announced. A new key (or none) takes the values as they are, without a flash.
   */
  key?: string;
}

export interface RulesView {
  el: HTMLElement;
  update(settings: SessionSettings, opts: RulesUpdate): void;
}

type ChipKind = 'lang' | 'timer' | 'min' | 'ru';

interface ChipDef {
  icon: IconName;
  /** The select's accessible name. */
  aria: string;
  /** Short name for the read-only chip and the change announcement. */
  name: string;
  options: [value: string, label: string][];
  value(s: SessionSettings): string;
  label(s: SessionSettings): string;
  patch(value: string, s: SessionSettings): Partial<SessionSettings>;
}

const TIMER_OPTIONS: [string, string][] = [['off', 'Off'], ...Array.from({ length: 10 }, (_, i): [string, string] => [String((i + 1) * 60), `${i + 1}:00`])];
const MIN_OPTIONS: [string, string][] = Array.from({ length: 6 }, (_, i): [string, string] => [String(i + 2), `${i + 2}+`]);

const timerLabel = (s: SessionSettings) => (s.timer.enabled ? mmss(s.timer.seconds * 1000) : 'Off');
const TILE_SET: Record<string, string> = { en: 'EN', ru: 'RU', 'ru-strict': 'RU strict' };

const CHIPS: Record<ChipKind, ChipDef> = {
  lang: {
    icon: 'globe',
    aria: 'Tile set',
    name: 'Tile set',
    options: Object.entries(TILE_SET),
    value: (s) => dictKeyFor(s.language, s.ruVariant),
    label: (s) => TILE_SET[dictKeyFor(s.language, s.ruVariant)],
    patch: (v) => (v === 'en' ? { language: 'en' } : { language: 'ru', ruVariant: v === 'ru-strict' ? 'strict' : 'full' })
  },
  timer: {
    icon: 'timer',
    aria: 'Turn timer',
    name: 'Timer',
    options: TIMER_OPTIONS,
    value: (s) => (s.timer.enabled ? String(s.timer.seconds) : 'off'),
    label: timerLabel,
    // Off keeps the last seconds, so switching the timer back on restores them.
    patch: (v, s) => ({ timer: v === 'off' ? { enabled: false, seconds: s.timer.seconds } : { enabled: true, seconds: Number(v) } })
  },
  min: {
    icon: 'ruler',
    aria: 'Minimum word length',
    name: 'Min word',
    options: MIN_OPTIONS,
    value: (s) => String(s.minWordLength),
    label: (s) => `${s.minWordLength}+`,
    patch: (v) => ({ minWordLength: Number(v) })
  },
  ru: {
    icon: 'book',
    aria: 'Russian words',
    name: 'RU words',
    options: [['full', 'Full'], ['strict', 'Strict']],
    value: (s) => s.ruVariant,
    label: (s) => (s.ruVariant === 'strict' ? 'Strict' : 'Full'),
    patch: (v) => ({ ruVariant: v === 'strict' ? 'strict' : 'full' })
  }
};

const LAYOUTS: Record<RulesOptions['layout'], ChipKind[]> = { home: ['timer', 'min', 'ru'], session: ['lang', 'timer', 'min'] };

interface Chip {
  kind: ChipKind;
  def: ChipDef;
  el: HTMLElement;
  face: HTMLElement;
  value: HTMLElement;
  chev: SVGSVGElement;
  select: HTMLSelectElement;
  bar: HTMLElement | null;
  fill: HTMLElement | null;
  /** The value shown by the last update, for the change flash. */
  last: string | null;
}

export function createRules(o: RulesOptions): RulesView {
  const live = h('span', { class: 'vh', 'aria-live': 'polite' });
  const el = h('div', { class: `rules ${o.tone}`, role: 'group', 'aria-label': 'Rules' });
  let current: { settings: SessionSettings; opts: RulesUpdate } | null = null;
  let lastKey: string | undefined;
  let lastEdit: boolean | null = null;

  const chips: Chip[] = LAYOUTS[o.layout].map((kind) => {
    const def = CHIPS[kind];
    const value = h('span', { class: 'rv' });
    const face = h('span', { class: 'rf' }, h('span', { class: 'vh' }, `${def.name} `), value);
    const chev = icon('chev', 'ico cv');
    const select = h('select', { 'aria-label': def.aria });
    for (const [v, label] of def.options) select.add(new Option(label, v));
    const bar = kind === 'lang' ? h('span', { class: 'dbar', hidden: true }) : null;
    const fill = bar ? h('span') : null;
    if (bar && fill) bar.append(fill);
    const chipEl = h('span', { class: `rc ${kind === 'lang' ? 'tset' : kind}` }, icon(def.icon), face, chev, select, bar);
    const chip: Chip = { kind, def, el: chipEl, face, value, chev, select, bar, fill, last: null };

    select.addEventListener('change', () => {
      if (!current) return;
      // Echo at once: the chip is not re-rendered while its select keeps focus.
      text(value, select.selectedOptions[0]?.text ?? '');
      o.onChange(def.patch(select.value, current.settings));
    });
    // The picker closed: show the latest state again.
    select.addEventListener('blur', () => {
      if (current) render(chip, current.settings, current.opts);
    });
    return chip;
  });
  el.append(...chips.map((c) => c.el), live);

  function render(c: Chip, s: SessionSettings, opts: RulesUpdate) {
    const v = c.def.value(s);
    const label = c.def.label(s);
    text(c.value, label);
    attr(c.face, 'aria-hidden', opts.edit ? 'true' : null);
    show(c.chev, opts.edit);
    show(c.select, opts.edit);
    c.select.disabled = !opts.edit || !!opts.locked;
    c.el.classList.toggle('lock', opts.edit && !!opts.locked);
    // A value outside the list (an older build's prefs, a host's odd timer) still shows as itself.
    if (![...c.select.options].some((op) => op.value === v)) c.select.add(new Option(label, v));
    if (c.select.value !== v) c.select.value = v;
    if (c.bar && c.fill) {
      const state = opts.dict?.state;
      show(c.bar, state === 'downloading');
      c.fill.style.width = `${Math.round((opts.dict?.progress ?? 0) * 100)}%`;
      c.el.classList.toggle('derr', state === 'error');
    }
  }

  return {
    el,
    update(settings, opts) {
      current = { settings, opts };
      el.classList.toggle('ro', !opts.edit);
      const compare = !opts.edit && lastEdit === false && opts.key !== undefined && opts.key === lastKey;
      const changed: string[] = [];
      for (const c of chips) {
        const visible = c.kind !== 'ru' || settings.language === 'ru';
        show(c.el, visible);
        if (document.activeElement === c.select) continue;
        const v = visible ? c.def.value(settings) : null;
        if (compare && v !== null && c.last !== null && v !== c.last) {
          once(c.el, 'flash', 900);
          changed.push(`${c.def.name} ${c.def.label(settings)}`);
        }
        c.last = v;
        render(c, settings, opts);
      }
      if (changed.length) text(live, changed.join(', '));
      lastKey = opts.key;
      lastEdit = opts.edit;
    }
  };
}
