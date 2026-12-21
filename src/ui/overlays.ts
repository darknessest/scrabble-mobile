import type { AppActions, AppState } from '../app/types';
import type { EndReason } from '../core/types';
import { attr, h, icon, list, show, text } from './dom';
import type { UiEvent } from './events';
import { mmss, nameOf, points, seats } from './format';

export interface OverlayView {
  el: HTMLElement;
  update(s: AppState, ev?: UiEvent[]): void;
}

const END_REASON: Record<EndReason, string> = {
  out_of_tiles: 'Out of tiles',
  scoreless_turns: 'Scoreless turns',
  no_moves: 'No moves left'
};

function stage(label: string, role: 'dialog' | 'alertdialog', ...children: Node[]) {
  const section = h('section', { class: 'stage', role, 'aria-modal': 'true', 'aria-label': label }, ...children);
  return { el: h('div', { class: 'ov', hidden: true }, h('div', { class: 'scrim heavy' }), section), section };
}

const initial = (name: string) => (name.trim()[0] ?? '?').toUpperCase();

/** Two-player pre-game gate: both players tap Ready, then a 3-2-1 countdown from clock.startsAt. */
export function createReady(a: AppActions): OverlayView & { tick(s: AppState, now: number): boolean } {
  const player = () => {
    const ava = h('span', { class: 'ava' });
    const name = h('span');
    const mark = h('span', { class: 'ok' }, icon('check', 'ico sm'));
    return { el: h('div', { class: 'gp' }, ava, name, mark), ava, name, mark };
  };
  const p0 = player();
  const p1 = player();
  const ring = h('div', { class: 'ring', 'aria-live': 'polite' });
  const status = h('div', { class: 'sub' });
  const readyBtn = h('button', { class: 'play', onclick: () => a.ready() }, icon('check'), 'Ready');
  const leave = h('button', { class: 'ib flat back', 'aria-label': 'Leave', onclick: () => a.leave() }, icon('back'));
  const { el } = stage('Get ready', 'dialog', h('div', { class: 'gate' }, p0.el, ring, p1.el), status, readyBtn);
  el.append(leave);

  function tick(s: AppState, now: number): boolean {
    const at = s.clock.startsAt;
    const counting = at !== null && at > now;
    text(ring, counting ? String(Math.ceil((at - now) / 1000)) : '');
    ring.classList.toggle('go', counting);
    return counting;
  }

  return {
    el,
    tick,
    update(s) {
      const visible = s.screen === 'game' && s.role !== 'solo' && !!s.session && !s.session.started;
      show(el, visible);
      if (!visible || !s.session) return;
      const ready = s.session.ready;
      seats(s).forEach((id, i) => {
        const p = i === 0 ? p0 : p1;
        const name = nameOf(s, id);
        text(p.ava, initial(name));
        text(p.name, name);
        show(p.mark, !!ready[id]);
      });
      const connected = s.link.status === 'connected';
      const mine = !!(s.me && ready[s.me]);
      readyBtn.disabled = mine || !connected;
      readyBtn.classList.toggle('off', mine || !connected);
      text(status, !connected ? 'Connecting…' : mine && !(s.opponent && ready[s.opponent]) ? `Waiting for ${nameOf(s, s.opponent)}…` : '');
      tick(s, Date.now());
    }
  };
}

/** Scrim over a running two-player game while the link is down. */
export function createReconnect(a: AppActions): OverlayView {
  const spin = h('div', { class: 'spin' });
  const lost = icon('unlink', 'ico big');
  const title = h('div', { class: 'big-t' });
  const who = h('div', { class: 'sub' });
  const { el, section } = stage(
    'Reconnecting',
    'alertdialog',
    spin,
    lost,
    h('div', {}, title, who),
    h(
      'div',
      { class: 'acts' },
      h('button', { class: 'ghostbtn', onclick: () => a.reconnect() }, icon('again'), 'Retry'),
      h('button', { class: 'ghostbtn', onclick: () => a.leave() }, icon('door'), 'Leave')
    )
  );

  return {
    el,
    update(s) {
      const st = s.link.status;
      const visible =
        s.screen === 'game' && s.role !== 'solo' && !!s.session?.started && !s.view?.ended && st !== 'connected' && st !== 'idle';
      show(el, visible);
      if (!visible) return;
      const down = st === 'failed' || st === 'closed';
      show(spin, !down);
      show(lost, down);
      text(title, down ? 'Connection lost' : 'Reconnecting…');
      text(who, nameOf(s, s.opponent));
      attr(section, 'aria-label', `${down ? 'Connection lost' : 'Reconnecting'}: ${nameOf(s, s.opponent)}`);
    }
  };
}

/** Game over: winner, final scores with end adjustments, a few stats, Rematch / View board. */
export function createGameOver(a: AppActions): OverlayView {
  const crown = icon('crown', 'ico crown');
  const winner = h('div', { class: 'winner' });
  const reason = h('div', { class: 'sub' });
  const finals = h('div', { class: 'finals' });
  const stats = h('ul', { class: 'stats' });
  const rematchLabel = h('span', {}, 'Rematch');
  const rematch = h('button', { class: 'play', onclick: () => a.rematch() }, icon('again'), rematchLabel);
  const { el, section } = stage(
    'Game over',
    'dialog',
    crown,
    winner,
    reason,
    finals,
    stats,
    h(
      'div',
      { class: 'acts' },
      rematch,
      h('button', { class: 'ghostbtn', onclick: () => a.dismissOver() }, icon('eye'), 'Board')
    )
  );
  let wasOpen = false;

  return {
    el,
    update(s) {
      const v = s.view;
      const end = v?.ended;
      const visible = !!end && s.ui.sheet === 'over';
      show(el, visible);
      if (!visible || !v || !end) {
        wasOpen = false;
        return;
      }
      const cols = seats(s);
      const solo = cols.length === 1;
      const draw = end.winners.length > 1;
      text(winner, solo ? String(end.finalScores[cols[0]] ?? 0) : draw ? 'Draw' : nameOf(s, end.winners[0] ?? null));
      show(crown, !draw);
      text(reason, END_REASON[end.reason]);
      attr(
        section,
        'aria-label',
        `Game over. ${cols.map((id) => `${nameOf(s, id)} ${end.finalScores[id] ?? 0}`).join(', ')}`
      );

      list(finals, JSON.stringify([end, cols]), () =>
        solo
          ? []
          : cols.map((id) => {
              const adj = end.adjustments[id] ?? 0;
              return h(
                'div',
                { class: `fp${end.winners.includes(id) && !draw ? ' win' : ''}` },
                h('span', {}, nameOf(s, id)),
                h('b', {}, String(end.finalScores[id] ?? 0)),
                adj ? h('small', {}, adj > 0 ? `+${adj}` : `−${-adj}`) : null
              );
            })
      );

      const moves = v.history.flatMap((e) => (e.type === 'move' ? [e] : []));
      const best = moves.reduce<(typeof moves)[number] | null>((m, e) => (!m || e.score > m.score ? e : m), null);
      const first = v.history[0];
      const lastEntry = v.history.at(-1);
      const duration = first && lastEntry ? lastEntry.at - first.at : 0;
      list(stats, `${v.sessionId}:${v.history.length}`, () => [
        best
          ? h('li', { 'aria-label': `Best word ${best.words[0]}, ${points(best.score)}` }, icon('star'), h('b', {}, best.words[0] ?? ''), String(best.score))
          : null,
        duration > 0 ? h('li', { 'aria-label': `Game time ${mmss(duration)}` }, icon('timer'), mmss(duration)) : null,
        h('li', { 'aria-label': `${v.history.length} turns` }, icon('list'), String(v.history.length))
      ].filter((n): n is HTMLLIElement => n !== null));

      const mine = !!(s.me && s.session?.rematch[s.me]);
      const theirs = !!(s.opponent && s.session?.rematch[s.opponent]);
      rematch.disabled = mine;
      rematch.classList.toggle('off', mine);
      text(rematchLabel, mine ? `Waiting for ${nameOf(s, s.opponent)}…` : 'Rematch');
      rematch.classList.toggle('nudge', theirs && !mine);
      if (!wasOpen) {
        wasOpen = true;
        rematch.focus();
      }
    }
  };
}
