import { h, icon, show } from './dom';
import type { IconName } from './icons';
import './nearby.css';

/** A way to put two devices on one network where there is no Wi-Fi. */
interface Way {
  icon: IconName;
  name: string;
  /** Between which devices, where it is not any two. */
  between?: string;
  steps: string[];
  /** Asked when the steps are first opened; false: this device cannot do it after all. */
  possible?: () => Promise<boolean>;
}

const TETHERING = 'Hotspot settings › Bluetooth tethering';
const TURN_ON = 'turn it on (an iPhone needs mobile data)';

/** Whether this PC has Bluetooth. Only a browser with Web Bluetooth can say; it asks the player nothing. */
async function hasBluetooth(): Promise<boolean> {
  const { bluetooth } = navigator as { bluetooth?: { getAvailability?(): Promise<boolean> } };
  return (await bluetooth?.getAvailability?.()) ?? true;
}

/**
 * What this device can do. No browser lets a page be found over Bluetooth, so the game cannot use it by itself; but Android shares a
 * network over it, with or without internet, and the Same Wi-Fi codes work on any network. Bluetooth is named only where a way to
 * join is documented: not on Chromebooks, iPhones and Macs (docs/ARCHITECTURE.md, Networking).
 */
function ways(): Way[] {
  const ua = navigator.userAgent;
  if (/Windows NT/.test(ua)) {
    return [
      { icon: 'wifi', name: 'Hotspot', steps: [`Phone: ${TURN_ON}`, 'This PC: join it'] },
      {
        icon: 'bluetooth',
        name: 'Bluetooth',
        between: 'Android phone, Windows 11',
        steps: ['Pair the phone with this PC', `Phone: ${TETHERING}`, 'This PC: Bluetooth & devices › Devices › the phone › Join › Connect'],
        possible: hasBluetooth
      }
    ];
  }
  const android = /Android/.test(ua);
  const hotspot: Way = { icon: 'wifi', name: 'Hotspot', steps: [`One phone: ${android ? 'turn it on' : TURN_ON}`, 'The other: join it, mobile data off'] };
  if (!android) return [hotspot];
  // In this order: Android drops the Bluetooth network at once while it has a Wi-Fi with internet.
  const steps = ['Pair the phones', `One phone: ${TETHERING}`, 'The other: Wi-Fi and mobile data off', 'The other: Bluetooth › paired phone › Internet access'];
  return [hotspot, { icon: 'bluetooth', name: 'Bluetooth', between: 'two Android phones', steps }];
}

/** What keeps two codes from meeting, for either device: the other one may be of any kind. */
const CHECKS = [
  'Both on the same network?',
  'The phone that joined: mobile data off? Over Bluetooth, Wi-Fi off too?',
  'Android 17: Nearby devices allowed for the browser?'
];

export interface Nearby {
  el: HTMLElement;
  /** 'ways': how to do without Wi-Fi; 'checks': what may have kept the last two codes apart. */
  update(what: 'ways' | 'checks' | null): void;
}

/** Stands where the pairing code would be. */
export function createNearby(): Nearby {
  let ask: (() => void)[] = [];
  const list = ways().map((w) => {
    const way = h(
      'section',
      {},
      h('h2', {}, icon(w.icon), h('span', {}, w.name, w.between ? ' ' : null, w.between ? h('small', {}, w.between) : null)),
      h('ol', {}, ...w.steps.map((s) => h('li', {}, s)))
    );
    const { possible } = w;
    if (possible) {
      show(way, false);
      ask.push(() => void possible().then((yes) => show(way, yes), () => show(way, true)));
    }
    return way;
  });
  const how = h('div', { class: 'ways' }, ...list);
  const checks = h('ul', {}, ...CHECKS.map((c) => h('li', {}, c)));
  const el = h('div', { class: 'nearby', hidden: true }, how, checks);
  return {
    el,
    update(what) {
      if (what === 'ways') {
        ask.forEach((question) => question());
        ask = [];
      }
      show(el, what !== null);
      show(how, what === 'ways');
      show(checks, what === 'checks');
    }
  };
}
