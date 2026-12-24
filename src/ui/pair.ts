import type { AppState } from '../app/types';
import { qrDataUrl } from '../net/qr';
import { attr, h, icon, list, setIcon, show, text } from './dom';
import { nameOf } from './format';
import { createArming, freshKey, REPLACE, unfinished, type ScreenView } from './home';
import type { IconName } from './icons';
import type { UiApp } from './index';
import { once } from './motion';
import { createNearby } from './nearby';
import type { Scanner } from './scanner';

/** How long the copy icon and the code's dash show a check after a successful copy. */
const COPIED_MS = 1200;
/** A guest alone in the room: presence has had time to arrive, then time to doubt the code. */
const EMPTY_MS = 700;
const CHANGE_MS = 6000;
/** A relay out of reach for this long counts as no internet (a blip reconnects within a second or two). */
const DOWN_MS = 5000;
/** The code is tried again when the library that draws it did not load. */
const QR_RETRY_MS = 2000;

type Action = 'retry' | 'change' | 'scan' | 'host';
/** The status line under the code, and the step it offers. */
interface Status {
  line: string;
  dot?: 'warn pulse' | 'bad' | 'ok';
  action?: Action;
  /** Beside the action: correct the code, which was typed wrong as likely as not. */
  recode?: boolean;
  /** The action keeps its place but does not show yet. */
  later?: boolean;
  /** The other device has been found: the QR has done its work. */
  found?: boolean;
  offline?: boolean;
  /** The code shown has been used up with its link: nobody may scan it any more. */
  spent?: boolean;
  /** The two codes never met: what may have kept them apart. */
  unmet?: boolean;
}

const ACTIONS: Record<Action, { icon: IconName; label: string }> = {
  retry: { icon: 'again', label: 'Retry' },
  change: { icon: 'pencil', label: 'Change code' },
  scan: { icon: 'scan', label: 'Scan' },
  host: { icon: 'host', label: 'Host' }
};

/**
 * Host: relay = QR of the join link + room code; manual (same Wi-Fi / offline) = offer QR, then scan or paste the reply.
 * Client: room code while connecting, or (manual) the reply QR for the host to scan. `changeCode`: leave, and correct the code.
 */
export function createPair(app: UiApp, scanner: Scanner, changeCode: (code: string) => void, say: (line: string) => void): ScreenView {
  const a = app.actions;
  const arming = createArming(refresh, say);
  const canShare = typeof navigator.share === 'function';

  const img = h('img', { alt: '' });
  const spin = h('div', { class: 'spin' });
  const found = h('span', { class: 'okmark', 'aria-hidden': 'true' }, icon('check'));
  const qr = h('div', { class: 'qr', role: 'img' }, img, spin, found);

  // Same Wi-Fi: my phone (gold) and theirs, with an arrow the way the next code goes.
  const phones = h('span', { class: 'phones', 'aria-hidden': 'true' }, icon('phone', 'ico mine'), h('span', { class: 'way' }, h('span', {}, icon('arrow'))), icon('phone'));
  // The room code: the host's copies the link, a guest's only shows it.
  const codeBtn = h('button', { class: 'tiles', onclick: () => copy() });
  const codeShow = h('span', { class: 'tiles', role: 'img' });
  const sendBtn = h('button', { class: 'pill', 'aria-label': 'Send invite', onclick: () => void share() }, icon('share'), 'Send');
  const copyIco = icon('copy');
  const copyBtn = h('button', { class: 'ib flat', onclick: () => copy() }, copyIco);
  const code = h('div', { class: 'code' }, phones, codeBtn, codeShow, sendBtn, copyBtn);

  const line = h('span');
  const dot = h('span', { class: 'dot' });
  const status = h('div', { class: 'waiting', role: 'status' }, dot, line);
  const actIcon = icon('again');
  const actLabel = h('span');
  let action: Action | null = null;
  const act = h('button', { onclick: () => run() }, actIcon, actLabel);
  freshKey(act);
  const recode = () => changeCode(app.getState().pair.room ?? '');
  const recodeBtn = h('button', { class: 'ghostbtn', onclick: recode }, icon(ACTIONS.change.icon), ACTIONS.change.label);
  const acts = h('div', { class: 'acts' }, act, recodeBtn);
  function run(): void {
    if (action === 'retry') a.reconnect();
    else if (action === 'host') arming.tap(act, unfinished(app.getState(), 'friend') ? REPLACE : null, () => a.host());
    else if (action === 'scan') scan();
    else if (action === 'change') recode();
  }

  // Manual codes: the host takes the client's reply; a client that lost its link (or has no internet) takes the host's offer, or the
  // room code the host may be showing instead.
  const wants = (text: string) => {
    const kind = a.accepts(text);
    return app.getState().role === 'host' ? kind === 'answer' : kind === 'offer' || kind === 'room';
  };
  const useCode = (text: string) => (app.getState().role === 'host' ? a.acceptAnswer(text) : a.join(text));
  /** A camera failure shows under the paste field, which opens for it. */
  let problem = '';
  let pasting = false;
  function scan(): void {
    problem = '';
    scanner.open(wants, useCode, (reason) => {
      problem = reason;
      openReply();
    });
  }
  const scanLabel = h('span');
  const scanBtn = h('button', { class: 'bigbtn', onclick: scan }, icon('scan'), scanLabel);
  const pasteBtn = h('button', { class: 'ib', 'aria-label': 'Paste a code', onclick: () => (pasting ? closeReply() : openReply()) }, icon('paste'));
  const take = h('div', { class: 'take' }, scanBtn, pasteBtn);
  const replyInput = h('input', { autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', enterkeyhint: 'go' });
  const reply = h('form', { class: 'codein small' }, replyInput, h('button', { class: 'ib', type: 'submit', 'aria-label': 'Connect' }, icon('arrow')));
  function submitReply(): void {
    const value = replyInput.value.trim();
    if (!value) return;
    replyInput.value = '';
    problem = '';
    useCode(value);
    refresh();
  }
  reply.addEventListener('submit', (e) => {
    e.preventDefault();
    submitReply();
  });
  // These codes only ever arrive pasted: a good one needs no second tap.
  replyInput.addEventListener('input', () => {
    if (wants(replyInput.value)) submitReply();
  });
  replyInput.addEventListener('blur', () => window.scrollTo(0, 0));
  function openReply(): void {
    pasting = true;
    refresh();
    replyInput.focus({ preventScroll: true });
  }
  function closeReply(): void {
    pasting = false;
    problem = '';
    refresh();
  }

  const tabCode = h('button', { onclick: () => a.setPairMethod('relay') }, icon('globe'), 'Code');
  const tabLan = h(
    'button',
    { 'aria-label': 'Same Wi-Fi, works offline', onclick: () => a.setPairMethod('manual') },
    icon('wifi'),
    'Same Wi-Fi'
  );
  const tabs = h('div', { class: 'seg', role: 'group', 'aria-label': 'Connection type' }, tabCode, tabLan);

  // No Wi-Fi around: what else can join the two devices, in the place of the code.
  const nearby = createNearby();
  let how = false;
  const howBtn = h('button', { class: 'nowifi', onclick: () => toggleHow() });
  function toggleHow(): void {
    how = !how;
    if (!how) a.renewOffer(); // the code from before knows nothing of the network they may have made meanwhile
    refresh();
  }

  const error = h('p', { class: 'err', role: 'alert' });

  // A running game goes on from its board; only an invite is left behind.
  const goBack = () => (app.getState().session?.started ? a.showTable() : a.leave());
  const backBtn = h('button', { class: 'ib flat back', 'aria-label': 'Back', onclick: goBack }, icon('back'));
  const el = h(
    'main',
    { class: 'screen flow pair', 'aria-label': 'Pair' },
    backBtn,
    h('div', { class: 'col qrcol' }, qr, nearby.el, h('div', { class: 'side' }, code, status, acts, take, reply, error, tabs, howBtn))
  );

  // The spinner holds the square until the image has decoded; then the QR fades in over it instead of popping.
  let qrText = '';
  let qrReady = false;
  img.addEventListener('load', () => {
    if (!img.getAttribute('src') || qrReady) return;
    qrReady = true;
    paintQr();
    once(img, 'in', 500, 'qrIn');
  });
  function paintQr(): void {
    show(img, qrReady);
    show(spin, !qrReady);
  }
  paintQr();
  function setQr(value: string | null): void {
    if ((value ?? '') === qrText) return;
    qrText = value ?? '';
    qrReady = false;
    img.removeAttribute('src');
    paintQr();
    if (!value) return;
    drawQr(value);
  }
  function drawQr(value: string): void {
    qrDataUrl(value).then(
      (url) => {
        if (qrText === value) img.src = url;
      },
      () =>
        window.setTimeout(() => {
          if (qrText !== value) return;
          if (el.hidden) qrText = ''; // drawn when it is wanted again
          else drawQr(value);
        }, QR_RETRY_MS)
    );
  }

  function invite(): string {
    const { pair: p, role } = app.getState();
    if (p.method === 'relay') return p.joinUrl ?? p.room ?? '';
    return (role === 'host' ? p.offerCode : p.answerCode) ?? '';
  }
  // a.copy() reports through a toast: a good toast newer than the tap turns the copy icon and the code's dash into a check.
  let copyWatch: { after: number; until: number } | null = null;
  let copyTimer = 0;
  function copy(): void {
    const value = invite();
    if (!value) return;
    const toasts = app.getState().ui.toasts;
    copyWatch = { after: toasts.reduce((m, t) => Math.max(m, t.id), 0), until: Date.now() + 3000 };
    // An identical toast still on screen is not repeated, so a quick second copy has nothing new to wait for.
    if (toasts.some((t) => t.tone === 'good')) copied(true);
    a.copy(value);
  }
  function copied(ok: boolean): void {
    clearTimeout(copyTimer);
    setIcon(copyIco, ok ? 'check' : 'copy');
    codeBtn.classList.toggle('copied', ok);
    if (ok) copyTimer = window.setTimeout(() => copied(false), COPIED_MS);
  }
  async function share(): Promise<void> {
    const { pair: p, prefs } = app.getState();
    if (!p.joinUrl) return;
    const name = prefs.name.trim();
    try {
      await navigator.share({ title: 'Word game', text: `Word game${name ? ` with ${name}` : ''} · ${p.room}`, url: p.joinUrl });
    } catch (e) {
      // Closing the share sheet is not a failure; anything else still leaves the link to paste.
      if (!(e instanceof DOMException && e.name === 'AbortError')) copy();
    }
  }

  // ---- what is happening ----
  // Some lines appear only once a state has lasted: `phase` is that state, `since` when it began, and a timer redraws at the next
  // of its marks.
  const MARKS: Record<string, number[]> = { empty: [EMPTY_MS, CHANGE_MS], down: [DOWN_MS] };
  let phase = '';
  let since = 0;
  let phaseTimer = 0;
  function lasted(s: AppState): number {
    const { status: st, detail } = s.link;
    const next =
      s.pair.method !== 'relay' ? '' : detail?.startsWith('Relay unreachable') ? 'down' : s.role === 'client' && st === 'waiting' ? 'empty' : '';
    if (next !== phase) {
      phase = next;
      since = performance.now();
    }
    const ms = performance.now() - since;
    clearTimeout(phaseTimer);
    const mark = MARKS[phase]?.find((m) => m > ms);
    if (mark !== undefined) phaseTimer = window.setTimeout(refresh, mark - ms + 20);
    return ms;
  }

  function relayStatus(s: AppState, ms: number): Status {
    const { status: st, detail } = s.link;
    const isHost = s.role === 'host';
    const down = st === 'failed' || st === 'closed';
    if (down && detail === 'Game is full') return { line: detail, dot: 'bad', action: 'host', recode: true };
    if (!s.diag.online || (phase === 'down' && ms >= DOWN_MS)) return { line: 'No internet', dot: 'bad', offline: true, action: isHost ? undefined : 'scan' };
    if (down) return { line: detail ?? 'Not connected', dot: 'bad', action: 'retry' };
    // No link at all: this build has no relay to join a room through.
    if (st === 'idle' && s.pair.error) return { line: s.pair.error, dot: 'bad', action: 'change' };
    if (isHost) {
      const linking = detail === 'Linking' || detail === 'Restoring link';
      return linking ? { line: 'Friend found…', dot: 'ok', found: true } : { line: 'Waiting…', dot: 'warn pulse' };
    }
    const empty = phase === 'empty' && ms >= EMPTY_MS;
    return { line: empty ? 'No game here yet' : 'Connecting…', dot: 'warn pulse', action: 'change', later: !empty || ms < CHANGE_MS };
  }

  function manualStatus(s: AppState): Status {
    const { status: st, detail } = s.link;
    const p = s.pair;
    if (s.role === 'client' && !p.offerCode) {
      const host = nameOf(s, s.opponent);
      return { line: host === '?' ? "Code on the host's phone" : `New code on ${host}'s phone` };
    }
    if (st === 'failed' || st === 'closed') return { line: detail ?? 'Not connected', dot: 'bad', action: 'retry', spent: true, unmet: detail === 'Could not connect' };
    // A detail: no host has come for a while. It may just be slow, so the reply stays; or it shows a new code by now.
    if (s.role === 'client') return { line: 'Let the host scan this', action: 'retry', later: !detail };
    if (!p.offerCode && p.error) return { line: p.error, dot: 'bad', action: 'retry', spent: true };
    if (st === 'connecting') return { line: 'Connecting…', dot: 'ok', found: true };
    return { line: 'Let your friend scan this' };
  }

  function refresh(): void {
    if (!el.hidden && !el.classList.contains('out')) update(app.getState());
  }

  let dealt = '';
  let shownKey = '';
  let wasOffline = false;

  function update(s: AppState): void {
    const p = s.pair;
    const isHost = s.role === 'host';
    const manual = p.method === 'manual';
    const st = lasted(s);
    const now = manual ? manualStatus(s) : relayStatus(s, st);

    // Another role, method, room or offer: what was typed or went wrong before belongs to the last one.
    const key = `${s.role}:${p.method}:${p.room}:${(isHost && p.offerCode) || ''}`;
    if (key !== shownKey) {
      // The first code replaces none: who has opened the steps meanwhile goes on reading.
      if (!shownKey || !key.startsWith(shownKey)) how = false;
      shownKey = key;
      pasting = false;
      problem = '';
      replyInput.value = '';
      wasOffline = false;
    }

    // ---- the code to show ----
    const needOffer = !isHost && manual && !p.offerCode;
    setQr(isHost ? (manual ? p.offerCode : p.joinUrl) : manual ? p.answerCode : null);
    show(qr, !now.spent && (isHost || (manual && !needOffer)));
    attr(qr, 'aria-label', isHost ? (manual ? 'Pairing code: let the other phone scan it' : 'Invite QR code') : 'Reply code: let the host scan it');
    el.classList.toggle('lan', manual);
    el.classList.toggle('dimmed', !!now.offline);
    qr.classList.toggle('found', !!now.found);
    if (now.found && found.hidden) once(found, 'pop', 400, 'okpop');
    show(found, !!now.found);

    show(code, manual || !!p.room);
    show(phones, manual);
    phones.classList.toggle('mirror', needOffer);
    const holder = isHost ? codeBtn : codeShow;
    show(codeBtn, !manual && isHost);
    show(codeShow, !manual && !isHost);
    list(holder, p.room ?? '', () =>
      [...(p.room ?? '')].map((ch) => (ch === '-' ? h('span', { class: 'dash' }, icon('check')) : h('span', { class: 'lt' }, ch)))
    );
    // A new room code is dealt in once, tile by tile.
    if (p.room && p.room !== dealt) {
      [...holder.children].forEach((n, i) => {
        if (!(n instanceof HTMLElement)) return;
        n.style.setProperty('--i', String(i));
        once(n, 'deal', 400 + i * 40, 'codeDeal');
      });
    }
    dealt = p.room ?? '';
    attr(codeBtn, 'aria-label', p.room ? `Room code ${p.room}. Copy link` : null);
    attr(codeShow, 'aria-label', p.room ? `Room code ${p.room}` : null);

    // The invite is the host's to give; a guest on the same Wi-Fi may still copy its reply across.
    const gives = isHost || (manual && !needOffer);
    show(sendBtn, gives && !manual && canShare);
    show(copyBtn, gives && !now.spent && (manual || !canShare));
    copyBtn.classList.toggle('later', !invite());
    attr(copyBtn, 'aria-label', manual ? 'Copy code' : 'Copy invite link');
    if (copyWatch) {
      const after = copyWatch.after;
      const fresh = s.ui.toasts.find((t) => t.id > after && t.tone !== 'info');
      if (fresh) copied(fresh.tone === 'good');
      if (fresh || Date.now() > copyWatch.until) copyWatch = null;
    }

    // ---- what is happening, and the next step ----
    text(line, now.line);
    show(dot, !!now.dot);
    if (now.dot) attr(dot, 'class', `dot ${now.dot}`);
    action = now.action ?? null;
    show(acts, !!action);
    show(recodeBtn, !!now.recode);
    if (action) {
      const asking = action === 'host' && arming.is(act);
      attr(act, 'class', `${action === 'host' ? 'bigbtn' : 'ghostbtn'}${now.later ? ' later' : ''}${asking ? ' armed' : ''}`);
      setIcon(actIcon, ACTIONS[action].icon);
      text(actLabel, asking ? 'New game?' : ACTIONS[action].label);
      attr(act, 'aria-label', asking ? REPLACE : null);
    }

    // Taking a code: the host's reply step, a guest without an offer, and a guest without internet (its Scan is the action).
    const takes = manual && !now.action && !now.found && (isHost || needOffer);
    const may = takes || action === 'scan';
    show(take, takes);
    take.classList.toggle('later', isHost && !p.offerCode);
    text(scanLabel, isHost ? 'Scan reply' : 'Scan code');
    attr(pasteBtn, 'aria-expanded', String(pasting));
    show(reply, may && pasting);
    attr(replyInput, 'aria-label', isHost ? 'Reply code' : "Host's code");
    attr(replyInput, 'placeholder', isHost ? 'Paste reply' : 'Paste code');

    const mayAsk = manual && isHost && !now.action && !now.found && !pasting;
    nearby.update(now.unmet ? 'checks' : mayAsk && how ? 'ways' : null);
    el.classList.toggle('how', mayAsk && how);
    show(howBtn, mayAsk);
    text(howBtn, how ? 'Show code' : 'No Wi-Fi?');

    show(tabs, isHost);
    attr(tabCode, 'aria-pressed', String(!manual));
    attr(tabLan, 'aria-pressed', String(manual));
    tabCode.disabled = manual && !p.relayAvailable;
    // Without internet the other way still works: its tab asks for attention once, and never switches by itself.
    if (now.offline && !wasOffline && isHost) once(tabLan, 'ask', 1200, 'tabAsk');
    wasOffline = !!now.offline;

    // The status line already says what the store reports for a failed link.
    const err = (may && problem) || (p.error === now.line ? '' : (p.error ?? ''));
    text(error, err);
    show(error, !!err);
  }

  return { el, update, entry: () => (codeBtn.closest('[hidden]') ? backBtn : codeBtn) };
}
