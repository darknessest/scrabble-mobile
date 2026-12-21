import type { AppActions, AppState, DictKey } from '../app/types';
import type { Language } from '../core/types';
import { alphabet } from '../core/tiles';
import { attr, h, icon, list, show, text } from './dom';
import { entryNodes, mmss, nameOf, scoreRows, seats } from './format';

const DICTS: [DictKey, string][] = [
  ['en', 'EN'],
  ['ru', 'RU'],
  ['ru-strict', 'RU strict']
];

export interface SheetView {
  el: HTMLElement;
  update(s: AppState): void;
}

function sheet(label: string, onClose: () => void, ...body: Node[]) {
  const closeBtn = h('button', { class: 'ib dark', 'aria-label': 'Close', onclick: onClose }, icon('x'));
  const section = h('section', { class: 'sheet', role: 'dialog', 'aria-modal': 'true', 'aria-label': label }, h('div', { class: 'grab' }), ...body);
  const el = h('div', { class: 'ov', hidden: true }, h('button', { class: 'scrim', tabindex: -1, 'aria-label': 'Close', onclick: onClose }), section);
  let opener: Element | null = null;
  /** Shows or hides the sheet; returns true on the render that opens it. Focus goes back to the opener on close. */
  const toggle = (open: boolean): boolean => {
    if (open === !el.hidden) return false;
    show(el, open);
    if (open) opener = document.activeElement;
    else if (opener instanceof HTMLElement && (el.contains(document.activeElement) || document.activeElement === document.body)) opener.focus();
    return open;
  };
  return { el, closeBtn, toggle };
}

/** Plain-words connection line. */
function connection(s: AppState): { text: string; dot: string } {
  if (s.screen !== 'game') return s.diag.online ? { text: 'Online', dot: 'ok' } : { text: 'Offline', dot: '' };
  if (s.role === 'solo') return { text: 'Solo game', dot: '' };
  const who = nameOf(s, s.opponent);
  switch (s.link.status) {
    case 'connected':
      return { text: `Connected to ${who}`, dot: 'ok' };
    case 'waiting':
      return { text: `Waiting for ${who}…`, dot: 'warn pulse' };
    case 'connecting':
    case 'reconnecting':
      return { text: `Reconnecting to ${who}…`, dot: 'warn pulse' };
    default:
      return { text: 'Not connected', dot: 'bad' };
  }
}

function wordsCount(n: number): string {
  return n >= 1000 ? `${Math.round(n / 1000)}k` : String(n);
}

export function createMenu(a: AppActions): SheetView {
  const connDot = h('span', { class: 'dot' });
  const connText = h('span');
  const closeRow = h('div', { class: 'srow' }, h('span', { class: 'conn' }, connDot, connText));
  const padHead = h('tr');
  const padBody = h('tbody');
  const pad = h('table', { class: 'pad', 'aria-label': 'Score sheet' }, h('thead', {}, padHead), padBody);
  const chips = h('div', { class: 'chips', 'aria-label': 'Game settings' });
  const leave = h('button', { class: 'line danger', onclick: () => a.leave() }, icon('door'), 'Leave game');

  const dictRow = h('dd');
  const connRow = h('dd');
  const logs = h('pre', { class: 'logs' });
  const version = h('span', { class: 'mono' });
  const update = h('button', { class: 'mini gold', onclick: () => a.applyUpdate() }, icon('again', 'ico sm'), 'Update');
  const kv = (label: string, dd: HTMLElement) => h('div', {}, h('dt', {}, label), dd);
  const adv = h(
    'details',
    { class: 'adv' },
    h('summary', {}, icon('gear'), 'Advanced', icon('chev', 'ico chev')),
    h(
      'dl',
      { class: 'kv' },
      kv('Dictionaries', dictRow),
      kv('Connection', connRow),
      kv('Log', h('dd', {}, logs)),
      kv('Version', h('dd', {}, version, update))
    )
  );

  const { el, closeBtn, toggle } = sheet('Menu', () => a.closeSheet(), closeRow, pad, chips, leave, adv);
  closeRow.append(closeBtn);

  function updateDicts(s: AppState): void {
    const key = DICTS.map(([k]) => `${s.dicts[k].state}${s.dicts[k].words ?? ''}${Math.round((s.dicts[k].progress ?? 0) * 100)}`).join();
    list(dictRow, key, () =>
      DICTS.map(([k, label]) => {
        const d = s.dicts[k];
        if (d.state === 'ready') return h('span', { class: 'okc' }, `${label} ✓${d.words ? ` ${wordsCount(d.words)}` : ''}`);
        if (d.state === 'downloading') return h('span', {}, `${label} ${Math.round((d.progress ?? 0) * 100)}%`);
        return h(
          'button',
          { class: `mini${d.state === 'error' ? ' bad' : ''}`, onclick: () => a.downloadDict(k) },
          icon(d.state === 'error' ? 'again' : 'download', 'ico sm'),
          label
        );
      })
    );
  }

  function updateConnection(s: AppState): void {
    const p = s.pair;
    const role = s.role === 'host' ? 'Host' : s.role === 'client' ? 'Guest' : s.role === 'solo' ? 'Solo' : '—';
    const parts = [role];
    if (s.role === 'host' || s.role === 'client') parts.push(p.method === 'relay' ? 'room code' : 'same Wi-Fi', s.link.status);
    if (!s.diag.online) parts.push('offline');
    const key = [parts.join(), s.link.detail, p.room, p.offerCode, p.answerCode, s.screen].join('|');
    list(connRow, key, () => {
      const nodes: Node[] = [h('span', {}, parts.join(' · '))];
      if (p.room) nodes.push(h('span', { class: 'mono' }, p.room));
      if (s.link.detail) nodes.push(h('span', { class: 'muted' }, s.link.detail));
      if (p.offerCode && s.role === 'host') nodes.push(h('button', { class: 'mini', onclick: () => a.copy(p.offerCode ?? '') }, icon('copy', 'ico sm'), 'Offer code'));
      if (p.answerCode) nodes.push(h('button', { class: 'mini', onclick: () => a.copy(p.answerCode ?? '') }, icon('copy', 'ico sm'), 'Reply code'));
      if (s.screen === 'game' && s.role !== 'solo') nodes.push(h('button', { class: 'mini', onclick: () => a.reconnect() }, icon('again', 'ico sm'), 'Resync'));
      return nodes;
    });
  }

  function updatePad(s: AppState): void {
    const v = s.view;
    const cols = seats(s);
    list(padHead, `${cols.map((id) => `${nameOf(s, id)}${v?.scores[id] ?? 0}`).join()}`, () => [
      h('th', { class: 'n', scope: 'col' }, h('span', { class: 'vh' }, 'Turn')),
      ...cols.map((id) => h('th', { scope: 'col' }, nameOf(s, id), h('b', {}, String(v?.scores[id] ?? 0))))
    ]);
    const rows = v ? scoreRows(v.history, cols) : [];
    const latest = v?.history.at(-1) ?? null;
    list(padBody, `${v?.sessionId}:${v?.history.length ?? 0}:${cols.length}`, () =>
      rows.map((r, i) =>
        h(
          'tr',
          {},
          h('td', { class: 'n' }, String(i + 1)),
          ...r.map((e) => h('td', { class: e && e === latest ? 'now' : '' }, ...entryNodes(e)))
        )
      )
    );
  }

  return {
    el,
    update(s) {
      const opening = toggle(s.ui.sheet === 'menu');
      if (el.hidden) return;
      const inGame = s.screen === 'game' && !!s.view;
      if (opening) {
        adv.open = !inGame;
        closeBtn.focus();
      }
      const c = connection(s);
      connDot.className = `dot ${c.dot}`;
      text(connText, c.text);

      show(pad, inGame);
      show(chips, inGame);
      show(leave, s.screen !== 'home');
      if (inGame) {
        updatePad(s);
        const set = s.session?.settings;
        const chipKey = set ? `${set.language}${set.ruVariant}${set.timer.enabled}${set.timer.seconds}${set.minWordLength}` : '';
        list(chips, chipKey, () =>
          set
            ? [
                h('span', { class: 'chip' }, icon('globe'), set.language.toUpperCase() + (set.language === 'ru' && set.ruVariant === 'strict' ? ' strict' : '')),
                h('span', { class: 'chip' }, icon('timer'), set.timer.enabled ? mmss(set.timer.seconds * 1000) : 'off'),
                h('span', { class: 'chip' }, icon('ruler'), `${set.minWordLength}+`)
              ]
            : []
        );
      }

      updateDicts(s);
      updateConnection(s);
      text(logs, s.diag.log.join('\n'));
      text(version, s.diag.version);
      show(update, s.diag.updateReady);
    }
  };
}

/** Unseen tiles: the tile set minus the board minus my rack, opened from the bag counter (ui.sheet 'bag'). */
export function createUnseen(a: AppActions): SheetView {
  const { el, toggle } = sheet('Unseen tiles', () => a.closeSheet());
  return {
    el,
    update(s) {
      toggle(s.ui.sheet === 'bag');
    }
  };
}

export function createBlankPicker(a: AppActions): SheetView {
  const letters = h('div', { class: 'letters' });
  letters.addEventListener('click', (e) => {
    const b = e.target instanceof Element ? e.target.closest<HTMLElement>('.lt') : null;
    if (b?.dataset.l) a.chooseBlank(b.dataset.l);
  });
  const head = h('div', { class: 'srow' }, h('span', { class: 'bt', 'aria-hidden': 'true' }, h('span', { class: 'lt' }, '?'), icon('arrow')));
  const { el, closeBtn, toggle } = sheet('Choose a letter for the blank tile', () => a.chooseBlank(null), head, letters);
  head.append(closeBtn);
  attr(closeBtn, 'aria-label', 'Cancel');
  let lang: Language | null = null;

  return {
    el,
    update(s) {
      const opening = toggle(s.ui.sheet === 'blank');
      if (el.hidden) return;
      const language = s.view?.language ?? s.prefs.language;
      if (language !== lang) {
        lang = language;
        letters.replaceChildren(...alphabet(language).map((l) => h('button', { class: 'lt', 'data-l': l }, l)));
      }
      if (opening) (letters.firstElementChild as HTMLElement | null)?.focus();
    }
  };
}
