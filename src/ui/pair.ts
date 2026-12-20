import type { AppState } from '../app/types';
import { qrDataUrl } from '../net/qr';
import { attr, h, icon, list, show, text } from './dom';
import type { ScreenView } from './home';
import type { UiApp } from './index';
import type { Scanner } from './scanner';

/**
 * Host: relay = QR of the join link + room code; manual (same Wi-Fi / offline) = offer QR, then scan or paste the reply.
 * Client: room code while connecting, or (manual) the reply QR for the host to scan.
 */
export function createPair(app: UiApp, scanner: Scanner): ScreenView {
  const a = app.actions;

  const img = h('img', { alt: '' });
  const spin = h('div', { class: 'spin' });
  const qr = h('div', { class: 'qr', role: 'img' }, img, spin);

  const step1 = h('span', { class: 'n' }, '1');
  const step2 = h('span', { class: 'n' }, '2');
  const steps = h('span', { class: 'steps' }, step1, h('span', { class: 'bar' }), step2);
  const codeTiles = h('span', { class: 'tiles' });
  const copyBtn = h('button', { class: 'ib flat', 'aria-label': 'Copy invite link', onclick: () => copy() }, icon('copy'));
  const shareBtn = h('button', { class: 'ib flat', 'aria-label': 'Share invite', onclick: () => void share() }, icon('share'));
  const code = h('div', { class: 'code' }, steps, codeTiles, copyBtn, shareBtn);

  const waitText = h('span');
  const waitDot = h('span', { class: 'dot warn pulse' });
  const waiting = h('div', { class: 'waiting' }, waitDot, waitText);

  // Manual codes: the host takes the client's reply; a client that lost its link takes the host's new offer.
  const useCode = (code: string) => (app.getState().role === 'host' ? a.acceptAnswer(code) : a.join(code));
  const scanLabel = h('span', {}, 'Scan reply');
  const scanReply = h('button', { class: 'bigbtn', onclick: () => scanner.open(useCode) }, icon('scan'), scanLabel);
  const replyInput = h('input', {
    'aria-label': 'Reply code',
    placeholder: 'Paste reply',
    autocomplete: 'off',
    spellcheck: 'false',
    enterkeyhint: 'go'
  });
  const reply = h('form', { class: 'codein small' }, replyInput, h('button', { class: 'ib', type: 'submit', 'aria-label': 'Connect' }, icon('arrow')));
  reply.addEventListener('submit', (e) => {
    e.preventDefault();
    const code = replyInput.value.trim();
    replyInput.value = '';
    if (code) useCode(code);
  });

  const tabCode = h('button', { role: 'tab', onclick: () => a.setPairMethod('relay') }, icon('globe'), 'Code');
  const tabLan = h(
    'button',
    { role: 'tab', 'aria-label': 'Same Wi-Fi, works offline', onclick: () => a.setPairMethod('manual') },
    icon('wifi'),
    'Same Wi-Fi'
  );
  const tabs = h('div', { class: 'seg', role: 'tablist', 'aria-label': 'Connection type' }, tabCode, tabLan);

  const error = h('p', { class: 'err', role: 'alert' });

  const el = h(
    'main',
    { class: 'screen flow pair', 'aria-label': 'Pair' },
    h('button', { class: 'ib flat back', 'aria-label': 'Back', onclick: () => a.leave() }, icon('back')),
    h('div', { class: 'col qrcol' }, qr, code, waiting, scanReply, reply, tabs, error)
  );

  let qrText = '';
  function setQr(value: string | null): void {
    if ((value ?? '') === qrText) return;
    qrText = value ?? '';
    img.removeAttribute('src');
    if (!value) return;
    qrDataUrl(value).then(
      (url) => {
        if (qrText === value) img.src = url;
      },
      () => undefined
    );
  }

  function invite(): string {
    const { pair: p, role } = app.getState();
    if (p.method === 'relay') return p.joinUrl ?? p.room ?? '';
    return (role === 'host' ? p.offerCode : p.answerCode) ?? '';
  }
  function copy(): void {
    const value = invite();
    if (value) a.copy(value);
  }
  async function share(): Promise<void> {
    const url = app.getState().pair.joinUrl;
    if (!url || !navigator.share) return copy();
    try {
      await navigator.share({ url });
    } catch {
      // The user closed the share sheet.
    }
  }

  return {
    el,
    update(s: AppState) {
      const p = s.pair;
      const host = s.role === 'host';
      const manual = p.method === 'manual';
      const needOffer = !host && manual && !p.offerCode;
      const takesCode = (host && manual) || needOffer;
      const qrValue = host ? (manual ? p.offerCode : p.joinUrl) : manual ? p.answerCode : null;
      setQr(qrValue);
      show(qr, host || (manual && !needOffer));
      show(img, !!qrValue);
      show(spin, !qrValue);
      attr(qr, 'aria-label', host ? (manual ? 'Pairing code: let the other phone scan it' : 'Invite QR code') : 'Reply code: let the host scan it');

      el.classList.toggle('lan', manual);
      show(steps, manual);
      step1.classList.toggle('on', host || needOffer);
      step2.classList.toggle('on', !host && !needOffer);

      show(code, manual || !!p.room);
      show(codeTiles, !manual);
      show(copyBtn, !!invite());
      attr(copyBtn, 'aria-label', manual ? 'Copy code' : 'Copy invite link');
      list(codeTiles, p.room ?? '', () =>
        [...(p.room ?? '')].map((ch) => (ch === '-' ? h('span', { class: 'dash' }) : h('span', { class: 'lt' }, ch)))
      );
      attr(codeTiles, 'aria-label', p.room ? `Room code ${p.room}` : null);
      show(shareBtn, host && !manual && !!p.joinUrl && 'share' in navigator);

      const status = s.link.status;
      const linking = status === 'connecting' || status === 'reconnecting';
      const failed = status === 'failed' || status === 'closed';
      show(waiting, !takesCode);
      text(waitText, failed ? 'Not connected' : linking ? 'Connecting…' : 'Waiting…');
      waitDot.className = `dot ${failed ? 'bad' : 'warn pulse'}`;

      show(scanReply, takesCode);
      show(reply, takesCode);
      text(scanLabel, host ? 'Scan reply' : 'Scan code');
      attr(replyInput, 'aria-label', host ? 'Reply code' : "Host's code");
      attr(replyInput, 'placeholder', host ? 'Paste reply' : 'Paste code');
      show(tabs, host);
      attr(tabCode, 'aria-selected', String(!manual));
      attr(tabLan, 'aria-selected', String(manual));
      tabCode.disabled = !p.relayAvailable;

      text(error, p.error ?? '');
      show(error, !!p.error);
    }
  };
}
