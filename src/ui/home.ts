import { NAME_MAX } from '../app/types';
import type { AppActions, AppState } from '../app/types';
import type { Language } from '../core/types';
import { dictKeyFor } from '../dict/dictionary';
import { createCodeField } from './codefield';
import { attr, byKey, h, icon, setIcon, show, text } from './dom';
import type { UiApp } from './index';
import { flip, measure, once, reduced } from './motion';
import { createRules } from './rules';
import type { Scanner } from './scanner';

/** An armed button waits this long for the confirming tap, and ignores taps sooner than ARM_GUARD (the dock's Pass does the same). */
const ARM_MS = 3000;
const ARM_GUARD = 350;

type SavedKind = keyof AppState['saved'];
const KINDS: SavedKind[] = ['solo', 'friend'];

export interface ScreenView {
  el: HTMLElement;
  update(s: AppState): void;
  /** Where a keyboard goes on when the screen has opened. */
  entry(): HTMLElement;
}

/**
 * Buttons that would lose a saved game ask once, in place: the first tap arms, a second one confirms, any other tap or key, or
 * ARM_MS, disarms. One button at a time; `refresh` redraws after each change.
 */
export function createArming(refresh: () => void, say: (line: string) => void) {
  let armed: { btn: HTMLElement; at: number; timer: number } | null = null;
  function disarm(): void {
    if (!armed) return;
    clearTimeout(armed.timer);
    armed = null;
    refresh();
  }
  const elsewhere = (e: Event) => {
    if (armed && e.target instanceof Node && !armed.btn.contains(e.target)) disarm();
  };
  document.addEventListener('pointerdown', elsewhere, true);
  document.addEventListener('keydown', elsewhere, true);
  return {
    is: (btn: HTMLElement) => armed?.btn === btn,
    /** `ask`: what a second tap does, read out as the question appears; null when nothing would be lost: the first tap runs. */
    tap(btn: HTMLElement, ask: string | null, run: () => void): void {
      if (armed?.btn === btn) {
        if (performance.now() - armed.at < ARM_GUARD) return;
      } else if (ask) {
        disarm();
        armed = { btn, at: performance.now(), timer: window.setTimeout(disarm, ARM_MS) };
        say(ask);
        return refresh();
      }
      disarm();
      run();
    }
  };
}
/** What an armed button says of its second tap, as its name and out loud. */
export const REPLACE = 'New game? Press again to replace the saved one';
const REMOVE = 'Remove? Press again to delete the saved game';
/** A game that would be lost: turns were played and it is not over. */
export const unfinished = (s: AppState, kind: SavedKind): boolean => {
  const g = s.saved[kind];
  return !!g && g.moves > 0 && !g.ended;
};
/** A held Enter repeats the button's click: only a fresh key press may arm or confirm. */
export const freshKey = (btn: HTMLElement) =>
  btn.addEventListener('keydown', (e) => {
    if (e.repeat && e.key === 'Enter') e.preventDefault();
  });

export function createHome(app: UiApp, openJoin: () => void, say: (line: string) => void): ScreenView {
  const a = app.actions;
  const arming = createArming(() => update(app.getState()), say);
  const lose = (kind: SavedKind, question: string) => (unfinished(app.getState(), kind) ? question : null);

  // resume strips: the solo game, then the one with a friend
  let removed = false;
  function remove(kind: SavedKind): void {
    removed = true;
    a.discardSaved(kind);
    // The button goes with its strip: a keyboard goes on with what is left.
    if (byKey()) (strips.find((r) => r.kind !== kind && !r.el.hidden)?.go ?? solo.el).focus();
  }
  const strip = (kind: SavedKind) => {
    const face = icon(kind === 'solo' ? 'user' : 'users');
    const title = h('b');
    const summary = h('small');
    const go = h('button', { class: 'go', onclick: () => a.resume(kind) }, h('span', { class: 'gb' }, face), h('span', {}, title, summary));
    const x = icon('x');
    const ask = h('span', {}, 'Remove?');
    const rm = h('button', { class: 'ib flat rm', onclick: () => arming.tap(rm, lose(kind, REMOVE), () => remove(kind)) }, x, ask);
    freshKey(rm);
    return { kind, face, title, summary, go, rm, x, ask, el: h('div', { class: 'resume', hidden: true }, go, rm) };
  };
  const strips = KINDS.map(strip);
  const resumes = h('div', { class: 'resumes', hidden: true }, ...strips.map((r) => r.el));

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
  name.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') name.blur();
  });
  // The iOS keyboard pans the visual viewport; put the fixed screen back where it belongs.
  name.addEventListener('blur', () => window.scrollTo(0, 0));

  // The tile sets. One whose dictionary is missing has a red ring; tapping it once it is chosen downloads it.
  const langButton = (language: Language, caption: string, label: string) => {
    const el = h('button', { onclick: () => pickLang(language) }, caption);
    return { el, language, label };
  };
  const langs = [langButton('en', 'EN', 'English'), langButton('ru', 'RU', 'Russian')];
  const lacksDict = (s: AppState, language: Language) => {
    const { state } = s.dicts[dictKeyFor(language, s.prefs.ruVariant)];
    return state === 'error' || (state === 'missing' && !s.diag.online);
  };
  function pickLang(language: Language): void {
    const s = app.getState();
    if (s.prefs.language !== language) a.setPrefs({ language });
    else if (lacksDict(s, language)) a.downloadDict(dictKeyFor(language, s.prefs.ruVariant));
  }
  const dictBar = h('span', { class: 'bar' });
  const dictProgress = h('div', { class: 'progress', 'aria-hidden': 'true' }, dictBar);
  const lang = h('span', { class: 'lang', role: 'group', 'aria-label': 'Tile set' }, ...langs.map((l) => l.el));

  // the modes: three tiles on a ledge
  const mode = (iconName: 'user' | 'host' | 'scan', caption: string, onclick: () => void) => {
    const label = h('span', {}, caption);
    return { el: h('button', { class: 'mode', onclick }, icon(iconName), label), caption, label };
  };
  const solo = mode('user', 'Solo', () => arming.tap(solo.el, lose('solo', REPLACE), () => a.startSolo()));
  const host = mode('host', 'Host', () => arming.tap(host.el, lose('friend', REPLACE), () => a.host()));
  const join = mode('scan', 'Join', openJoin);
  freshKey(solo.el);
  freshKey(host.el);
  const best = h('span');
  const bestLine = h('span', { class: 'best' }, icon('star'), best);
  solo.el.append(bestLine);
  const modes = h('div', { class: 'modes' }, solo.el, host.el, join.el);
  // A cold start on Home sets the three tiles down once, with the rack's own arrival.
  if (!reduced()) {
    [solo, host, join].forEach((m, i) => {
      m.el.style.setProperty('--i', String(i));
      once(m.el, 'set', 700, 'rtRise');
    });
  }

  // The rules the next game starts with, always in view: timer, min word and (for RU) the word list. Each pick writes prefs.
  const rules = createRules({ layout: 'home', tone: 'felt', onChange: (patch) => a.setPrefs(patch) });

  const menu = h('button', { class: 'ib flat corner', onclick: () => a.openSheet('menu') }, icon('menu'));
  const col = h('div', { class: 'col' }, resumes, h('div', { class: 'who' }, ava, name, h('div', { class: 'langwrap' }, lang, dictProgress)), modes, rules.el);
  const el = h('main', { class: 'screen flow home', 'aria-label': 'Home' }, menu, col);
  /** The button that opened what lay over Home last; the focus comes back to it. */
  let used: HTMLElement = solo.el;
  col.addEventListener('click', (e) => {
    const btn = e.target instanceof Element ? e.target.closest('button') : null;
    if (btn && (modes.contains(btn) || btn.matches('.go'))) used = btn;
  });

  function updateStrips(s: AppState): void {
    const shown = strips.filter((r) => s.saved[r.kind]);
    // What a removed strip leaves behind closes up instead of jumping.
    const glide = removed && shown.length < strips.filter((r) => !r.el.hidden).length;
    const before = glide ? measure([...strips.map((r) => r.el), ...col.children].filter((n): n is HTMLElement => n instanceof HTMLElement && n !== resumes)) : null;
    removed &&= !glide;
    show(resumes, shown.length > 0);
    resumes.classList.toggle('two', shown.length === 2);
    for (const r of strips) {
      const g = s.saved[r.kind];
      show(r.el, !!g);
      if (!g) continue;
      setIcon(r.face, g.ended ? 'crown' : r.kind === 'solo' ? 'user' : 'users');
      text(r.title, g.ended ? 'Results' : 'Resume');
      text(r.summary, g.summary);
      attr(r.go, 'aria-label', `${g.ended ? 'Results' : 'Resume'}, ${r.kind === 'solo' ? 'solo' : 'with a friend'}. ${g.spoken}`);
      const asking = arming.is(r.rm);
      r.rm.classList.toggle('armed', asking);
      show(r.x, !asking);
      show(r.ask, asking);
      attr(r.rm, 'aria-label', asking ? REMOVE : 'Remove saved game');
    }
    if (before) flip(before);
  }

  function updateModes(s: AppState): void {
    for (const m of [solo, host]) {
      const asking = arming.is(m.el);
      m.el.classList.toggle('armed', asking);
      text(m.label, asking ? 'New game?' : m.caption);
      attr(m.el, 'aria-label', asking ? REPLACE : null);
    }
    const p = s.prefs;
    const top = s.best[`${dictKeyFor(p.language, p.ruVariant)}:${p.minWordLength}`];
    show(bestLine, top !== undefined);
    modes.classList.toggle('scored', top !== undefined);
    text(best, String(top ?? ''));
    if (top !== undefined && !arming.is(solo.el)) attr(solo.el, 'aria-label', `Solo, best ${top}`);
  }

  function update(s: AppState): void {
    const p = s.prefs;
    menu.classList.toggle('upd', s.diag.updateReady);
    attr(menu, 'aria-label', s.diag.updateReady ? 'Menu, update available' : 'Menu');
    updateStrips(s);
    updateModes(s);
    text(ava, (p.name.trim()[0] ?? '?').toUpperCase());
    if (document.activeElement !== name && name.value !== p.name) name.value = p.name;

    for (const l of langs) {
      const chosen = p.language === l.language;
      const lacks = lacksDict(s, l.language);
      attr(l.el, 'aria-pressed', String(chosen));
      l.el.classList.toggle('derr', lacks);
      attr(l.el, 'aria-label', lacks ? `${l.label}, dictionary missing${chosen ? '. Tap to download' : ''}` : l.label);
    }
    const dict = s.dicts[dictKeyFor(p.language, p.ruVariant)];
    show(dictProgress, dict.state === 'downloading');
    dictBar.style.width = `${Math.round((dict.progress ?? 0) * 100)}%`;

    rules.update({ language: p.language, ruVariant: p.ruVariant, minWordLength: p.minWordLength, timer: p.timer }, { edit: true });
  }

  return { el, update, entry: () => (used.closest('[hidden]') ? solo.el : used) };
}

export interface JoinView extends ScreenView {
  /** The screen just opened: an empty code field, or one holding a code to correct. */
  opened(code?: string): void;
}

export function createJoin(a: AppActions, scanner: Scanner, close: () => void): JoinView {
  /** What went wrong here (a typo, the camera), as opposed to the store's own pair.error. */
  let problem = '';
  let pairError = '';
  const error = h('p', { class: 'err', role: 'alert' });
  const setProblem = (value: string) => {
    problem = value;
    text(error, problem || pairError);
  };
  const field = createCodeField({ accepts: (input) => a.accepts(input), join: (input) => a.join(input), onError: setProblem });
  const invites = (code: string) => {
    const kind = a.accepts(code);
    return kind === 'room' || kind === 'offer';
  };
  const scan = () => {
    setProblem('');
    scanner.open(invites, (code) => a.join(code), (reason) => {
      setProblem(reason);
      field.focus();
    });
  };

  const el = h(
    'main',
    { class: 'screen flow pair join', 'aria-label': 'Join a game' },
    h('button', { class: 'ib flat back', 'aria-label': 'Back', onclick: close }, icon('back')),
    h(
      'div',
      { class: 'col' },
      h('button', { class: 'scanbig', onclick: scan }, icon('scan'), 'Scan'),
      h('div', { class: 'or' }, 'or'),
      h('div', { class: 'typed' }, field.el, error)
    )
  );

  return {
    el,
    entry: () => field.input,
    opened(code) {
      setProblem('');
      field.reset(code);
      // A phone's keyboard would cover the Scan button; with a mouse the field is ready to type in.
      if (matchMedia('(hover: hover)').matches) field.focus();
    },
    update(s) {
      pairError = s.pair.error ?? '';
      text(error, problem || pairError);
    }
  };
}
