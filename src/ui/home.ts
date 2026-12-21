import { NAME_MAX } from '../app/types';
import type { AppActions, AppState } from '../app/types';
import type { Language } from '../core/types';
import { dictKeyFor } from '../dict/dictionary';
import { attr, h, icon, show, text } from './dom';
import type { UiApp } from './index';
import { createRules } from './rules';
import type { Scanner } from './scanner';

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

export interface ScreenView {
  el: HTMLElement;
  update(s: AppState): void;
}

export function createHome(app: UiApp, openJoin: () => void): ScreenView {
  const a = app.actions;
  // resume strip: the solo game, else the one with a friend
  let kind: keyof AppState['saved'] = 'solo';
  const resumeSummary = h('small');
  const resume = h(
    'div',
    { class: 'resume' },
    h('button', { class: 'go', onclick: () => a.resume(kind) }, h('span', { class: 'gb' }, icon('play')), h('span', {}, h('b', {}, 'Resume'), resumeSummary)),
    h('button', { class: 'ib flat', 'aria-label': 'Discard saved game', onclick: () => a.discardSaved(kind) }, icon('x'))
  );

  // who: avatar, name, tile set
  const ava = h('span', { class: 'ava', 'aria-hidden': 'true' });
  const name = h('input', {
    'aria-label': 'Your name',
    placeholder: 'Your name',
    maxlength: NAME_MAX,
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

  // The rules the next game starts with, always in view: timer, min word and (for RU) the word list. Each pick writes prefs.
  const rules = createRules({ layout: 'home', tone: 'felt', onChange: (patch) => a.setPrefs(patch) });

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
      rules.el
    )
  );

  return {
    el,
    update(s) {
      const p = s.prefs;
      kind = s.saved.solo ? 'solo' : 'friend';
      show(resume, !!s.saved[kind]);
      text(resumeSummary, s.saved[kind]?.summary ?? '');
      text(ava, (p.name.trim()[0] ?? '?').toUpperCase());
      if (document.activeElement !== name && name.value !== p.name) name.value = p.name;
      lang.set(p.language);

      const dict = s.dicts[dictKeyFor(p.language, p.ruVariant)];
      show(dictProgress, dict.state === 'downloading');
      dictBar.style.width = `${Math.round((dict.progress ?? 0) * 100)}%`;

      rules.update({ language: p.language, ruVariant: p.ruVariant, minWordLength: p.minWordLength, timer: p.timer }, { edit: true });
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
