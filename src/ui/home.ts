import type { AppActions, AppState } from '../app/types';
import type { Language, RuVariant } from '../core/types';
import { attr, h, icon, show, text } from './dom';
import { mmss } from './format';
import type { UiApp } from './index';
import type { Scanner } from './scanner';

const MIN_TIMER = 1;
const MAX_TIMER = 10;
const MIN_WORD = 2;
const MAX_WORD = 7;

function stepper(label: string, onStep: (d: number) => void) {
  const minus = h('button', { 'aria-label': `Less ${label}`, onclick: () => onStep(-1) }, '−');
  const plus = h('button', { 'aria-label': `More ${label}`, onclick: () => onStep(1) }, '+');
  const out = h('output');
  return { el: h('span', { class: 'step', role: 'group', 'aria-label': label }, minus, out, plus), minus, plus, out };
}

function radio<T extends string>(label: string, cls: string, options: [T, string, string][], onPick: (v: T) => void) {
  const buttons = options.map(([value, caption, aria]) =>
    h('button', { role: 'radio', 'aria-label': aria, 'data-v': value, onclick: () => onPick(value) }, caption)
  );
  const el = h('span', { class: cls, role: 'radiogroup', 'aria-label': label }, ...buttons);
  return {
    el,
    set(value: T) {
      for (const b of buttons) attr(b, 'aria-checked', String(b.dataset.v === value));
    }
  };
}

function orow(iconName: 'timer' | 'ruler' | 'book', label: string, ...controls: Node[]) {
  return h('div', { class: 'orow' }, h('span', { class: 'ol' }, icon(iconName), label), h('span', { class: 'r' }, ...controls));
}

export interface ScreenView {
  el: HTMLElement;
  update(s: AppState): void;
}

export function createHome(app: UiApp, openJoin: () => void): ScreenView {
  const a = app.actions;
  const prefs = () => app.getState().prefs;
  // resume strip
  const resumeSummary = h('small');
  const resume = h(
    'div',
    { class: 'resume' },
    h('button', { class: 'go', onclick: () => a.resume() }, h('span', { class: 'gb' }, icon('play')), h('span', {}, h('b', {}, 'Resume'), resumeSummary)),
    h('button', { class: 'ib flat', 'aria-label': 'Discard saved game', onclick: () => a.discardSaved() }, icon('x'))
  );

  // who: avatar, name, tile set
  const ava = h('span', { class: 'ava', 'aria-hidden': 'true' });
  const name = h('input', {
    'aria-label': 'Your name',
    placeholder: 'Your name',
    maxlength: 16,
    autocomplete: 'nickname',
    spellcheck: 'false',
    enterkeyhint: 'done'
  });
  name.addEventListener('input', () => a.setPrefs({ name: name.value }));
  const lang = radio<Language>('Tile set', 'lang', [['en', 'EN', 'English'], ['ru', 'RU', 'Russian']], (language) => a.setPrefs({ language }));
  const dictBar = h('span', { class: 'bar' });
  const dictProgress = h('div', { class: 'progress', 'aria-hidden': 'true' }, dictBar);

  const mode = (iconName: 'user' | 'host' | 'scan', label: string, onclick: () => void) =>
    h('button', { class: 'mode', onclick }, icon(iconName), label);

  // options
  const summary = h('span');
  const timer = stepper('minutes per turn', (d) => {
    const t = prefs().timer;
    const min = Math.min(MAX_TIMER, Math.max(MIN_TIMER, Math.round(t.seconds / 60) + d));
    a.setPrefs({ timer: { ...t, seconds: min * 60 } });
  });
  const timerSwitch = h('button', {
    class: 'sw',
    role: 'switch',
    'aria-label': 'Turn timer',
    onclick: () => a.setPrefs({ timer: { ...prefs().timer, enabled: !prefs().timer.enabled } })
  });
  const minWord = stepper('minimum word length', (d) =>
    a.setPrefs({ minWordLength: Math.min(MAX_WORD, Math.max(MIN_WORD, prefs().minWordLength + d)) })
  );
  const variant = radio<RuVariant>('Russian dictionary', 'seg', [['full', 'Full', 'Full'], ['strict', 'Strict', 'Strict']], (ruVariant) =>
    a.setPrefs({ ruVariant })
  );
  const ruRow = orow('book', 'RU words', variant.el);
  const timerRow = orow('timer', 'Timer', timer.el, timerSwitch);

  const el = h(
    'main',
    { class: 'screen flow', 'aria-label': 'Home' },
    h('button', { class: 'ib flat corner', 'aria-label': 'Menu', onclick: () => a.openSheet('menu') }, icon('menu')),
    h(
      'div',
      { class: 'col' },
      resume,
      h('div', { class: 'who' }, ava, name, h('div', { class: 'langwrap' }, lang.el, dictProgress)),
      h('div', { class: 'modes' }, mode('user', 'Solo', () => a.startSolo()), mode('host', 'Host', () => a.host()), mode('scan', 'Join', openJoin)),
      h(
        'details',
        { class: 'opts' },
        h('summary', {}, icon('sliders'), summary, icon('chev', 'ico chev')),
        timerRow,
        orow('ruler', 'Min word', minWord.el),
        ruRow
      )
    )
  );

  return {
    el,
    update(s) {
      const p = s.prefs;
      show(resume, s.saved.exists);
      text(resumeSummary, s.saved.summary ?? '');
      text(ava, (p.name.trim()[0] ?? '?').toUpperCase());
      if (document.activeElement !== name && name.value !== p.name) name.value = p.name;
      lang.set(p.language);

      const dict = s.dicts[p.language === 'en' ? 'en' : p.ruVariant === 'strict' ? 'ru-strict' : 'ru'];
      show(dictProgress, dict.state === 'downloading');
      dictBar.style.width = `${Math.round((dict.progress ?? 0) * 100)}%`;

      const minutes = Math.round(p.timer.seconds / 60);
      text(timer.out, String(minutes));
      timer.minus.disabled = !p.timer.enabled || minutes <= MIN_TIMER;
      timer.plus.disabled = !p.timer.enabled || minutes >= MAX_TIMER;
      attr(timerSwitch, 'aria-checked', String(p.timer.enabled));
      timerRow.classList.toggle('dim', !p.timer.enabled);
      text(minWord.out, String(p.minWordLength));
      minWord.minus.disabled = p.minWordLength <= MIN_WORD;
      minWord.plus.disabled = p.minWordLength >= MAX_WORD;
      variant.set(p.ruVariant);
      show(ruRow, p.language === 'ru');
      const parts = [p.timer.enabled ? mmss(p.timer.seconds * 1000) : 'No timer', `${p.minWordLength}+ letters`];
      if (p.language === 'ru') parts.push(p.ruVariant === 'strict' ? 'Strict' : 'Full');
      text(summary, parts.join(' · '));
    }
  };
}

export function createJoin(a: AppActions, scanner: Scanner, close: () => void): ScreenView {
  const input = h('input', {
    'aria-label': 'Room code',
    placeholder: 'K7Q-XM2',
    autocapitalize: 'characters',
    autocomplete: 'off',
    spellcheck: 'false',
    enterkeyhint: 'go'
  });
  const error = h('p', { class: 'err', role: 'alert' });
  const form = h(
    'form',
    { class: 'codein' },
    input,
    h('button', { class: 'ib', type: 'submit', 'aria-label': 'Join' }, icon('arrow'))
  );
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (input.value.trim()) a.join(input.value.trim());
  });

  const el = h(
    'main',
    { class: 'screen flow pair', 'aria-label': 'Join a game' },
    h('button', { class: 'ib flat back', 'aria-label': 'Back', onclick: close }, icon('back')),
    h(
      'div',
      { class: 'col' },
      h('button', { class: 'scanbig', onclick: () => scanner.open((code) => a.join(code)) }, icon('scan'), 'Scan'),
      h('div', { class: 'or' }, 'or'),
      form,
      error
    )
  );

  return {
    el,
    update(s) {
      text(error, s.pair.error ?? '');
      show(error, !!s.pair.error);
    }
  };
}
