// The voices of the table and the recipes that play them. Every voice is computed sample by sample into an AudioBuffer once, when
// audio first unlocks. A landing tile is a hard contact that shakes a few dozen dense resonances, each gone in milliseconds, then a
// softer contact as it settles flat: a click with a material and no pitch. Its spectrum and decays follow recordings of real tiles
// (docs/design/ux-polish.md, section 4). The signals (countdown, tick, clock) are small wood blocks, a short filtered-noise click
// plus decaying sine modes; the only musical voice (bingo, game end) is a marimba-like sine f plus 4f. Zero asset bytes, works
// offline.

import { T } from './motion';

/** Takes of each landing, played in turn, so a word of five tiles never repeats one sound. */
const TAKES = 5;

export type Voice =
  | 'pick'
  | `place${number}`
  | `rack${number}`
  | 'thock'
  | 'invalid'
  | 'rattle'
  | 'clave'
  | 'tick'
  | 'clock'
  | 'marimba';

export interface Hit {
  voice: Voice;
  /** Seconds after now. */
  at?: number;
  rate?: number;
  /** Level in dB relative to the voice's full scale (a peak of 1; the takes of a landing are equally loud instead). */
  db?: number;
  /** Random ±4 % rate and ±1.5 dB gain; off for musical notes. */
  jitter?: boolean;
}

const C5 = 523.25;

const dbToGain = (db: number) => Math.pow(10, db / 20);

/** 1 ± spread, at random. */
export const jitter = (spread: number) => 1 + (Math.random() * 2 - 1) * spread;

// ---- synthesis ----

/** A small deterministic noise source, so every unlock renders the same voices. */
function noise(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return ((s >>> 0) / 0xffffffff) * 2 - 1;
  };
}

/** One-pole low-pass coefficient for cutoff `fc`. */
const lp = (fc: number, sr: number) => 1 - Math.exp((-2 * Math.PI * fc) / sr);

interface Mode {
  f: number;
  amp: number;
  /** Time constant of the exponential decay, ms. */
  decay: number;
}

interface Click {
  amp: number;
  /** Band centre, Hz (one-pole high-pass below and low-pass above). */
  fc: number;
  /** Length, ms; 1 ms attack, then a fast decay. */
  ms: number;
  /** Low-pass only (a muffled thud or a cloth bag) instead of a band. */
  lowOnly?: boolean;
}

/** Renders one voice, normalized to a peak of 1, or to `energy` (its squares summed over a second) where takes must be equally loud. */
function render(c: BaseAudioContext, ms: number, fill: (out: Float32Array, sr: number) => void, energy = 0): AudioBuffer {
  const sr = c.sampleRate;
  const buf = c.createBuffer(1, Math.max(1, Math.round((sr * ms) / 1000)), sr);
  const out = buf.getChannelData(0);
  fill(out, sr);
  // A 4 ms fade at the tail, then normalize.
  const fade = Math.min(out.length, Math.round(sr * 0.004));
  for (let i = 0; i < fade; i++) out[out.length - 1 - i] *= i / fade;
  let peak = 0;
  let sum = 0;
  for (let i = 0; i < out.length; i++) {
    peak = Math.max(peak, Math.abs(out[i]));
    sum += out[i] * out[i];
  }
  const by = energy ? Math.sqrt(sum / (sr * energy)) : peak;
  if (by > 0) for (let i = 0; i < out.length; i++) out[i] /= by;
  return buf;
}

/** Adds one decaying sine, down to -70 dB, as a two-term recurrence: Math.sin per sample is too slow for a build inside a tap. */
function ring(out: Float32Array, sr: number, from: number, f: number, decay: number, amp: number, phase: number, rise: number): void {
  const n = Math.min(out.length - from, Math.round((decay * sr) / 125));
  const w = (2 * Math.PI * f) / sr;
  const r = Math.exp(-1000 / (decay * sr));
  const a = 2 * r * Math.cos(w);
  const b = r * r;
  let y = amp * Math.sin(phase);
  let y1 = (amp * Math.sin(phase - w)) / r;
  for (let i = 0; i < n; i++) {
    out[from + i] += i < rise ? y * Math.sin((Math.PI * (i + 1)) / (2 * rise + 2)) ** 2 : y;
    const next = a * y - b * y1;
    y1 = y;
    y = next;
  }
}

function addModes(out: Float32Array, sr: number, modes: Mode[]): void {
  for (const m of modes) ring(out, sr, 0, m.f, m.decay, m.amp, 0, 0);
}

function addClick(out: Float32Array, sr: number, click: Click, seed: number): void {
  const rnd = noise(seed);
  const n = Math.min(out.length, Math.round((sr * click.ms) / 1000));
  const attack = Math.max(1, Math.round(sr * 0.001));
  const aLo = lp(click.lowOnly ? click.fc : click.fc * 1.5, sr);
  const aHi = lp(click.fc / 1.5, sr);
  let low = 0;
  let floor = 0;
  for (let i = 0; i < n; i++) {
    const env = i < attack ? i / attack : Math.exp((-5 * (i - attack)) / Math.max(1, n - attack));
    low += aLo * (rnd() - low);
    floor += aHi * (low - floor);
    out[i] += click.amp * env * (click.lowOnly ? low : low - floor) * 3;
  }
}

/** One octave of a landing: its centre in Hz, its share of the energy in dB, and the time constant of its decay in ms. */
type Octave = [hz: number, db: number, decay: number];

interface Landing {
  octaves: Octave[];
  /** Rise of the contact, ms: the softer the surface, the slower. */
  rise: number;
  /** The second, softer contact as the tile settles flat: ms after the first (every take moves it), and its level in dB. */
  settle?: [ms: number, db: number];
  /** The short breath of the board after it, filtered noise: level in dB, time constant in ms, upper edge in Hz. */
  air: [db: number, ms: number, hz: number];
  /** One seed per take, picked by measurement: close to the recordings, sharp, without a tone, and unlike each other. */
  takes: number[];
}

/** A wooden tile on the wooden board: most of it between 1 and 4 kHz, gone in 15 ms, a dull trace of the board under it. */
const PLACE: Landing = {
  octaves: [
    [180, -21, 9],
    [360, -17, 7],
    [720, -10, 5],
    [1440, -4, 4.5],
    [2880, -4, 3.5],
    [5760, -15, 2.2],
    [11500, -28, 1.2],
  ],
  rise: 0.3,
  settle: [11, -9],
  air: [-15, 16, 3000],
  takes: [3729849, 4608858, 5115674, 4395045, 3531874],
};

/** The same tile set on the ledge: softer and duller. */
const RACK: Landing = {
  octaves: [
    [180, -14, 7],
    [360, -10, 6],
    [720, -5, 5],
    [1440, -5, 4],
    [2880, -9, 3],
    [5760, -19, 2],
  ],
  rise: 0.5,
  settle: [7, -12],
  air: [-16, 12, 2500],
  takes: [2787488, 894847, 1813451, 3238871, 1979750],
};

/** A tile leaving the ledge: a light, thin tick. */
const PICK: Landing = {
  octaves: [
    [1440, -11, 2.5],
    [2880, -5, 2],
    [5760, -5, 1.5],
    [11500, -12, 1],
  ],
  rise: 0.4,
  air: [-8, 4, 6000],
  takes: [7],
};

/** The board itself, under the first tile of a committed word. */
const BOARD: Landing = {
  octaves: [
    [90, -7, 20],
    [180, -4, 14],
    [360, -7, 9],
    [720, -16, 5],
  ],
  rise: 1,
  air: [-20, 14, 900],
  takes: [17],
};

/** One contact: five resonances to the octave at random places and phases, heard together as the material, none as a note. */
function addContact(out: Float32Array, sr: number, l: Landing, atMs: number, amp: number, rnd: () => number): void {
  const from = Math.round((atMs * sr) / 1000);
  const rise = Math.round((l.rise * sr) / 1000);
  for (const [hz, db, decay] of l.octaves) {
    const share = amp * Math.sqrt(2000 / (decay * sr)); // the same energy whatever the decay
    for (let k = -2; k <= 2; k++) {
      const f = hz * Math.pow(2, (k + 0.45 * rnd()) / 5);
      const phase = Math.PI / 2 + 0.9 * rnd(); // near the crest together, so the contact is sharp
      ring(out, sr, from, f, decay, share * dbToGain(db + 4 * rnd()), phase, rise);
    }
  }
}

/** A small hard tile landing. */
const landing = (c: BaseAudioContext, ms: number, l: Landing, seed: number) =>
  render(
    c,
    ms,
    (out, sr) => {
      const rnd = noise(seed);
      addContact(out, sr, l, 0, 1, rnd);
      if (l.settle) addContact(out, sr, l, l.settle[0] * (1 + 0.4 * rnd()), dbToGain(l.settle[1] + 3 * rnd()), rnd);
      const [db, decay, hz] = l.air;
      const fall = Math.exp(-1000 / (decay * sr));
      const hi = lp(hz, sr);
      const lo = lp(hz / 5, sr);
      let env = (3 * dbToGain(db) * Math.sqrt(1 - fall * fall)) / Math.sqrt(hi);
      let low = 0;
      let low2 = 0;
      let floor = 0;
      for (let i = 0; i < out.length; i++) {
        low += hi * (rnd() - low);
        low2 += hi * (low - low2);
        floor += lo * (low2 - floor);
        out[i] += env * (low2 - floor);
        env *= fall;
      }
    },
    0.0004,
  );

/** A wood block: inharmonic decaying modes plus a band-passed noise click. */
const wood = (c: BaseAudioContext, ms: number, modes: Mode[], click: Click | null, seed: number) =>
  render(c, ms, (out, sr) => {
    addModes(out, sr, modes);
    if (click) addClick(out, sr, click, seed);
  });

/** Renders every voice. */
export function build(c: BaseAudioContext): Map<Voice, AudioBuffer> {
  const m = new Map<Voice, AudioBuffer>();
  m.set('pick', landing(c, 20, PICK, PICK.takes[0]));
  PLACE.takes.forEach((seed, i) => m.set(`place${i}`, landing(c, 70, PLACE, seed)));
  RACK.takes.forEach((seed, i) => m.set(`rack${i}`, landing(c, 70, RACK, seed)));
  m.set('thock', landing(c, 120, BOARD, BOARD.takes[0]));
  // A muted low thud, never a buzzer: a 150 to 95 Hz sweep over 80 ms plus 20 ms of noise under 400 Hz.
  m.set(
    'invalid',
    render(c, 420, (out, sr) => {
      const k = Math.exp(-1000 / (70 * sr));
      let env = 1;
      let phase = 0;
      for (let i = 0; i < out.length; i++) {
        const t = i / sr;
        const f = t < 0.08 ? 150 * Math.pow(95 / 150, t / 0.08) : 95;
        phase += (2 * Math.PI * f) / sr;
        out[i] += env * Math.sin(phase);
        env *= k;
      }
      addClick(out, sr, { amp: 0.5, fc: 400, ms: 20, lowOnly: true }, 19);
    }),
  );
  // One muffled burst inside a cloth bag: 25 ms of noise under 900 Hz.
  m.set('rattle', render(c, 30, (out, sr) => addClick(out, sr, { amp: 1, fc: 900, ms: 25, lowOnly: true }, 23)));
  // Countdown claves.
  m.set('clave', wood(c, 150, [{ f: 1150, amp: 1, decay: 20 }, { f: 2700, amp: 0.4, decay: 20 }], { amp: 0.2, fc: 4000, ms: 2 }, 29));
  // The small tick for ready, rules and the link.
  m.set('tick', wood(c, 120, [{ f: 1000, amp: 1, decay: 16 }, { f: 2300, amp: 0.4, decay: 16 }], { amp: 0.15, fc: 4000, ms: 2 }, 31));
  // The quiet clock of the last ten seconds (tock is the same voice at a lower rate).
  m.set('clock', wood(c, 80, [{ f: 1800, amp: 1, decay: 10 }], { amp: 0.2, fc: 5000, ms: 2 }, 37));
  // Marimba at C5: sine f plus sine 4f; other notes are played by rate, so higher bars ring shorter, as real ones do.
  m.set(
    'marimba',
    render(c, 2400, (out, sr) =>
      addModes(out, sr, [
        { f: C5, amp: 1, decay: 420 },
        { f: C5 * 4, amp: 0.3, decay: 90 },
      ]),
    ),
  );
  return m;
}

// ---- recipes (stagger grid from motion.ts, so clacks line up with the tiles) ----

const s = (ms: number) => ms / 1000;

const NOTE = (hz: number) => hz / C5;

/** Landings so far, board and ledge apart: with one count, four tiles recalled would bring the last board take round again. */
const landed = { place: 0, rack: 0 };
/** The next take of a landing, in turn. */
const next = (of: 'place' | 'rack'): Voice => `${of}${landed[of]++ % TAKES}`;

export const recipes = {
  pick: (): Hit[] => [{ voice: 'pick', db: -34 }],
  place: (): Hit[] => [{ voice: next('place'), db: -8 }],
  rack: (): Hit[] => [{ voice: next('rack'), db: -12 }],
  recall(n: number): Hit[] {
    const k = Math.min(4, Math.max(1, n));
    return Array.from({ length: k }, (_, i) => ({ voice: next('rack'), at: s(28 * i), rate: 1 - (0.1 * i) / Math.max(1, k - 1), db: -14 }));
  },
  shuffle(): Hit[] {
    const hits: Hit[] = [];
    let at = 0;
    for (let i = 0; i < 5; i++) {
      const rate = 0.9 + Math.random() * 0.25;
      hits.push(i % 2 ? { voice: 'pick', at, rate, db: -26 } : { voice: next('rack'), at, rate, db: -16 });
      at += s(18 + Math.random() * 16);
    }
    return hits;
  },
  /** n tiles pressed into the board on the stamp grid, the last a little firmer, with a body thock under the first. */
  commit(n: number): Hit[] {
    const k = Math.max(1, n);
    const hits: Hit[] = Array.from({ length: k }, (_, i) => ({ voice: next('place'), at: s(T.stagger.stamp * i), db: i === k - 1 ? -8 : -10 }));
    hits.push({ voice: 'thock', db: -10, jitter: false });
    return hits;
  },
  /** The opponent's tiles at their pace (the reveal grid), quieter. */
  reveal: (n: number): Hit[] =>
    Array.from({ length: Math.max(1, n) }, (_, i) => ({ voice: next('place'), at: s(T.stagger.reveal * i), rate: 0.95, db: -14 })),
  /** The one musical moment: C5 E5 G5 C6, 80 ms apart, after `after` seconds of clacks. */
  bingo: (mine: boolean, after: number): Hit[] =>
    [523.25, 659.25, 783.99, 1046.5].map((hz, i) => ({ voice: 'marimba' as const, at: after + s(80 * i), rate: NOTE(hz), db: mine ? -16 : -22, jitter: false })),
  invalid: (): Hit[] => [{ voice: 'invalid', db: -16, jitter: false }],
  exchange: (): Hit[] => [0, 1, 2].map((i) => ({ voice: 'rattle' as const, at: s(40 * i), db: -22 })),
  pass: (): Hit[] => [{ voice: next('rack'), db: -16, rate: 0.85 }],
  /** The turn came back to me without a reveal: knock-knock on the table. */
  turn: (): Hit[] => [
    { voice: next('place'), db: -16, rate: 0.9 },
    { voice: next('place'), at: s(110), db: -14, rate: 1.05 },
  ],
  /** n tiles set on the ledge on the deal grid, rising a little in pitch. */
  deal(n: number, after = 0): Hit[] {
    const k = Math.max(1, n);
    return Array.from({ length: k }, (_, i) => ({ voice: next('rack'), at: after + s(T.stagger.deal * i), rate: 0.95 + (0.15 * i) / Math.max(1, k - 1), db: -12 }));
  },
  count: (n: number): Hit[] => [{ voice: 'clave', db: -18, rate: n === 1 ? 1.2 : 1 }],
  go: (): Hit[] => [{ voice: 'clave', db: -16, rate: 1.5 }],
  low: (tock: boolean): Hit[] => [{ voice: 'clock', db: -28, rate: tock ? 1500 / 1800 : 1 }],
  tick: (): Hit[] => [{ voice: 'tick', db: -24 }],
  /** The other device arrived (or came back): two ticks, a third up. */
  joined: (): Hit[] => [
    { voice: 'tick', db: -24 },
    { voice: 'tick', at: s(70), db: -24, rate: 1.26 },
  ],
  lost: (): Hit[] => [
    { voice: 'tick', db: -24 },
    { voice: 'tick', at: s(90), db: -26, rate: 0.79 },
  ],
  /** Short rising phrase: G4 C5 E5, 110 ms apart. */
  win: (after = 0): Hit[] =>
    [392, 523.25, 659.25].map((hz, i) => ({ voice: 'marimba' as const, at: after + s(110 * i), rate: NOTE(hz), db: -16, jitter: false })),
  /** One soft resolved note: E4. */
  lose: (after = 0): Hit[] => [{ voice: 'marimba', at: after, rate: NOTE(329.63), db: -20, jitter: false }],
};

/** How long a commit's clacks take, so the refill or the bingo follows them. */
export const commitSeconds = (n: number) => s(T.stagger.stamp * (Math.max(1, n) - 1) + T.dur.stamp);
