// Score flight (docs/design/ux-polish.md section 3): once the '+N' chip has popped on the word's last tile and held there to be
// read, a copy of it flies in a fixed layer to the scoring player's plaque: it swells on the way, so the number can be read in the
// air, and draws in again as it dissolves into the score.
// The chip itself stays on the board: the zone is a size container (the containing block even of fixed descendants, and its own
// stacking context), so the copy flies in a layer outside it. Every flight lands exactly once, on arrival or at once when it is
// settled (a hidden page, a resize mid-flight, reduced motion switched on, a sheet, leaving the game, a new game), so a plaque is
// never left short of its score.

import { h } from './dom';
import { animate, EASE_FLY, EASE_IN, reduced, T, watchReduced } from './motion';

/** In the air the chip's text grows to this size (px), at most to SWELL times what it was on the board. */
const READ_PX = 20;
const SWELL = 2;
/** It lands at this share of the score's height, but never smaller than MIN_SCALE of its own size, nor larger than in the air. */
const LAND = 0.7;
const MIN_SCALE = 0.35;
/** Extra time the in-air fallback timer waits for the flight's finish event. */
const SLACK = 300;

export interface Flights {
  /** The fixed layer the chips fly in: above the board and the plaques, no pointer events, under no transformed ancestor. */
  layer: HTMLElement;
  /**
   * Flies `chip` (on the board, popping in place) to `target()` after `wait` ms; `target` is read, and both are measured, at
   * flight start. It never leaves before a chip sent earlier: at least T.stagger.flight after that one's departure. `land` runs
   * exactly once: as the chip reaches the score, or at once when the flight is settled or cannot start.
   */
  send(chip: HTMLElement, wait: number, target: () => Element | null, land: () => void): void;
  /** Lands every flight now: the chips go, and each `land` runs. */
  settle(): void;
}

/** WAAPI and the individual transform properties; without them the chip rises in place as before. */
export const canFly =
  typeof Element !== 'undefined' &&
  typeof Element.prototype.animate === 'function' &&
  typeof CSS !== 'undefined' &&
  typeof CSS.supports === 'function' &&
  CSS.supports('translate', '1px 1px') &&
  CSS.supports('scale', '1');

interface Flight {
  /** The chip has left the board for the layer (a resize lands only these: the rest measure afresh when they start). */
  aloft: boolean;
  end(): void;
}

export function createFlights(): Flights {
  const layer = h('div', { class: 'flights', 'aria-hidden': 'true' });
  const live = new Set<Flight>();
  /** When the last chip sent is due to leave the board, and when the last one that left did (performance.now()). */
  let due = 0;
  let left = -Infinity;
  /** That last one's flight: a stall right after it left holds it at the start, so its own clock counts, not only the time. */
  let ahead: Animation | null = null;

  function send(chip: HTMLElement, wait: number, target: () => Element | null, land: () => void): void {
    let timer = 0;
    let copy: HTMLElement | null = null;
    let anims: Animation[] = [];
    const flight: Flight = { aloft: false, end };
    function end(): void {
      if (!live.delete(flight)) return;
      clearTimeout(timer);
      for (const a of anims) a.cancel();
      chip.remove();
      copy?.remove();
      land();
    }
    function start(): void {
      // After a stall several timers fire at once: each chip still leaves after the one sent before it, and a beat later.
      const now = performance.now();
      const flown = ahead?.playState === 'running' ? Number(ahead.currentTime) : Infinity;
      const gap = T.stagger.flight - Math.min(now - left, flown);
      const queued = [...live];
      if (gap > 0 || queued.slice(0, queued.indexOf(flight)).some((f) => !f.aloft)) {
        timer = window.setTimeout(start, Math.max(gap, 16));
        return;
      }
      left = now;
      const to = target();
      const a = chip.isConnected ? chip.getBoundingClientRect() : null;
      const b = to?.isConnected ? to.getBoundingClientRect() : null;
      if (!a?.width || !a.height || !b?.width || !b.height || reduced()) return end();
      // The copy takes the chip's place exactly (its cqw sizes would not resolve outside the board), then the chip goes.
      copy = chip.cloneNode(true) as HTMLElement;
      copy.classList.remove('flight');
      copy.removeAttribute('style');
      // It is laid out at its size in the air and starts scaled down, so it is sharp when it is there to be read.
      const px = Number.parseFloat(getComputedStyle(chip).fontSize);
      const k = Math.min(SWELL, Math.max(1, READ_PX / px));
      Object.assign(copy.style, {
        left: `${a.left - ((k - 1) * a.width) / 2}px`,
        top: `${a.top - ((k - 1) * a.height) / 2}px`,
        width: `${k * a.width}px`,
        height: `${k * a.height}px`,
        fontSize: `${k * px}px`
      });
      layer.append(copy);
      chip.remove();
      flight.aloft = true;
      const dx = b.left + b.width / 2 - (a.left + a.width / 2);
      const dy = b.top + b.height / 2 - (a.top + a.height / 2);
      // Height only: a short score ('0') is narrower than its chip, and squeezing the chip into it would make it vanish early.
      const last = Math.min(k, Math.max(MIN_SCALE, (LAND * b.height) / a.height));
      const travel = animate(copy, [{ translate: '0 0' }, { translate: `${dx}px ${dy}px` }], {
        duration: T.dur.flight,
        easing: EASE_FLY,
        fill: 'forwards'
      });
      const swell = animate(
        copy,
        [
          { scale: String(1 / k), easing: 'ease-in-out' },
          { scale: '1', offset: 0.3 },
          { scale: '1', offset: 0.7, easing: 'ease-in-out' },
          { scale: String(last / k) }
        ],
        { duration: T.dur.flight, fill: 'forwards' }
      );
      if (!travel) return end();
      ahead = travel;
      const fade = animate(copy, [{ opacity: '1' }, { opacity: '0' }], {
        duration: T.dur.fade,
        delay: T.dur.flight - T.dur.fade,
        easing: EASE_IN,
        fill: 'both'
      });
      anims = [travel, swell, fade].filter((an) => an !== null);
      travel.addEventListener('finish', end);
      timer = window.setTimeout(end, T.dur.flight + SLACK);
    }
    const now = performance.now();
    due = Math.max(now + wait, live.size ? due + T.stagger.flight : 0);
    live.add(flight);
    timer = window.setTimeout(start, due - now);
  }

  function settle(onlyAloft = false): void {
    for (const f of [...live]) if (!onlyAloft || f.aloft) f.end();
  }

  // The plaque a chip is heading for moves on a resize or rotation; a hidden page stops the clock that would land it.
  addEventListener('resize', () => settle(true));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') settle();
  });
  watchReduced(() => {
    if (reduced()) settle();
  });

  return { layer, send, settle: () => settle() };
}
