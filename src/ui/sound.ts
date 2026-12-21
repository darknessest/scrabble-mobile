// Synthesized table sounds. Every voice is computed sample by sample into an AudioBuffer once, when audio first unlocks: wood
// blocks are a short filtered-noise click plus two or three exponentially decaying sine modes at inharmonic ratios; the only
// musical voice (bingo, game end) is a marimba-like sine f plus 4f. Each hit gets a little rate and gain jitter, so repeats
// never sound mechanical. Zero asset bytes, works offline.
//
// iOS: navigator.audioSession.type = 'ambient' is set before the context exists (mixes with music, obeys the silent switch).
// The context is created or resumed only inside real activation events (a touch pointerdown is not one), resumed whenever it is
// not running (covers iOS 'interrupted'), suspended while the page is hidden. Hiding the page or turning Sound off also stops every
// scheduled source and drops cues still waiting for a resume, so nothing queued plays on return. Nothing here throws.

import { T } from './motion';

export type Voice =
  | 'pick'
  | 'place'
  | 'rack'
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
  /** Level in dB relative to the voice's full scale (the voices are normalized to a peak of 1). */
  db?: number;
  /** Random ±4 % rate and ±1.5 dB gain; off for musical notes. */
  jitter?: boolean;
}

const MASTER = 0.6;
const C5 = 523.25;

type Ctx = AudioContext;
let ctx: Ctx | null = null;
let master: GainNode | null = null;
let buffers: Map<Voice, AudioBuffer> | null = null;
let enabled = false;
let installed = false;
let resuming: Promise<void> | null = null;
/** Sources started by schedule() and not yet ended, with their gain stage. */
const live = new Map<AudioBufferSourceNode, GainNode>();
/** Bumped by silence(): a cue waiting on a resume plays only if no hide or mute came in between. */
let gen = 0;

const visible = () => typeof document === 'undefined' || document.visibilityState === 'visible';
const dbToGain = (db: number) => Math.pow(10, db / 20);
const jitter = (spread: number) => 1 + (Math.random() * 2 - 1) * spread;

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

function render(c: BaseAudioContext, ms: number, fill: (out: Float32Array, sr: number) => void): AudioBuffer {
  const sr = c.sampleRate;
  const buf = c.createBuffer(1, Math.max(1, Math.round((sr * ms) / 1000)), sr);
  const out = buf.getChannelData(0);
  fill(out, sr);
  // A 4 ms fade at the tail, then normalize to a peak of 1.
  const fade = Math.min(out.length, Math.round(sr * 0.004));
  for (let i = 0; i < fade; i++) out[out.length - 1 - i] *= i / fade;
  let peak = 0;
  for (let i = 0; i < out.length; i++) peak = Math.max(peak, Math.abs(out[i]));
  if (peak > 0) for (let i = 0; i < out.length; i++) out[i] /= peak;
  return buf;
}

function addModes(out: Float32Array, sr: number, modes: Mode[]): void {
  for (const m of modes) {
    const w = (2 * Math.PI * m.f) / sr;
    const k = Math.exp(-1000 / (m.decay * sr));
    let env = m.amp;
    for (let i = 0; i < out.length; i++) {
      out[i] += env * Math.sin(w * i);
      env *= k;
    }
  }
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

/** A wood block: inharmonic decaying modes plus a band-passed noise click. */
const wood = (c: BaseAudioContext, ms: number, modes: Mode[], click: Click | null, seed: number) =>
  render(c, ms, (out, sr) => {
    addModes(out, sr, modes);
    if (click) addClick(out, sr, click, seed);
  });

function build(c: BaseAudioContext): Map<Voice, AudioBuffer> {
  const placeModes: Mode[] = [
    { f: 620, amp: 1, decay: 28 },
    { f: 1440, amp: 0.45, decay: 17 },
    { f: 2600, amp: 0.2, decay: 10 },
  ];
  const m = new Map<Voice, AudioBuffer>();
  // A dry fingertip tick: 6 ms of noise around 4 kHz.
  m.set('pick', render(c, 8, (out, sr) => addClick(out, sr, { amp: 1, fc: 4000, ms: 6 }, 7)));
  // The signature clack: warm modes plus a 3 ms click at 3.5 kHz.
  m.set('place', wood(c, 180, placeModes, { amp: 0.6, fc: 3500, ms: 3 }, 11));
  // The same tile onto the felt-lined ledge: a softer click (played at rate 0.72).
  m.set('rack', wood(c, 180, placeModes, { amp: 0.3, fc: 3500, ms: 3 }, 13));
  // The body under a committed word: 160 Hz, 60 ms.
  m.set('thock', wood(c, 360, [{ f: 160, amp: 1, decay: 60 }], null, 17));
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

// ---- context ----

function ensure(): Ctx | null {
  if (ctx && ctx.state === 'closed') ctx = master = buffers = null;
  if (ctx) return ctx;
  const AC: typeof AudioContext | undefined =
    typeof AudioContext === 'function' ? AudioContext : (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AC) return null;
  try {
    const session = (navigator as Navigator & { audioSession?: { type: string } }).audioSession;
    if (session) session.type = 'ambient';
  } catch {
    // not supported
  }
  try {
    const c = new AC({ latencyHint: 'interactive' });
    const g = c.createGain();
    g.gain.value = MASTER;
    g.connect(c.destination);
    buffers = build(c);
    ctx = c;
    master = g;
  } catch {
    ctx = master = buffers = null;
  }
  return ctx;
}

/** Inside an activation event: create the context on first use, resume it whenever it is not running. */
function unlock(): void {
  if (!enabled || !visible()) return;
  try {
    const c = ensure();
    if (!c || c.state === 'running') return;
    // Older WebKit also wants a buffer started inside the gesture.
    const src = c.createBufferSource();
    src.buffer = c.createBuffer(1, 1, c.sampleRate);
    src.connect(c.destination);
    src.start();
    const p = c.resume().catch(() => undefined);
    resuming = p;
    void p.then(() => {
      if (resuming === p) resuming = null;
    });
  } catch {
    // never throws
  }
}

/** Stops and drops every scheduled source (ended may not fire while suspended, so they are disconnected here). */
function silence(): void {
  gen++;
  for (const [src, g] of live) {
    try {
      src.onended = null;
      src.stop();
    } catch {
      // already stopped
    }
    try {
      src.disconnect();
      g.disconnect();
    } catch {
      // never throws
    }
  }
  live.clear();
}

function onVisibility(): void {
  try {
    if (!visible()) silence();
    if (!ctx) return;
    if (!visible()) void ctx.suspend().catch(() => undefined);
    else if (enabled && ctx.state !== 'running') void ctx.resume().catch(() => undefined);
  } catch {
    // never throws
  }
}

function install(): void {
  if (installed || typeof document === 'undefined') return;
  installed = true;
  const opts = { capture: true, passive: true } as const;
  for (const type of ['pointerup', 'touchend', 'click', 'keydown']) document.addEventListener(type, unlock, opts);
  document.addEventListener('visibilitychange', onVisibility);
}

// ---- public ----

/** The Sound switch. Off suspends the context; on takes effect at the next tap (or at once through prime()). */
export function setSound(on: boolean): void {
  install();
  if (on === enabled) return;
  enabled = on;
  try {
    if (!on) silence();
    if (!on && ctx && ctx.state === 'running') void ctx.suspend().catch(() => undefined);
  } catch {
    // never throws
  }
}

/** Call synchronously inside a click: enables sound, unlocks on that gesture, then plays `hits` once running. */
export function prime(hits: Hit[]): void {
  install();
  enabled = true;
  unlock();
  play(hits);
}

/** Schedules hits on the audio clock. A no-op while sound is off, the page is hidden or audio is locked. */
export function play(hits: Hit[]): void {
  if (!enabled || !hits.length || !visible()) return;
  const c = ctx;
  if (!c) return;
  try {
    if (c.state === 'running') return schedule(c, hits);
    // The tap that unlocked the context may be the one that plays: wait for its resume, but never play a stale cue.
    const asked = performance.now();
    const g = gen;
    resuming?.then(() => {
      if (g === gen && performance.now() - asked < 300 && enabled && visible() && c.state === 'running') schedule(c, hits);
    })?.catch(() => undefined);
  } catch {
    // never throws
  }
}

function schedule(c: Ctx, hits: Hit[]): void {
  const m = master;
  const b = buffers;
  if (!m || !b) return;
  const now = c.currentTime + 0.005;
  for (const hit of hits) {
    const buf = b.get(hit.voice);
    if (!buf) continue;
    const j = hit.jitter !== false;
    const src = c.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = (hit.rate ?? 1) * (j ? jitter(0.04) : 1);
    const g = c.createGain();
    g.gain.value = dbToGain((hit.db ?? -20) + (j ? (Math.random() * 2 - 1) * 1.5 : 0));
    src.connect(g);
    g.connect(m);
    src.onended = () => {
      live.delete(src);
      try {
        src.disconnect();
        g.disconnect();
      } catch {
        // never throws
      }
    };
    src.start(now + Math.max(0, hit.at ?? 0));
    live.set(src, g);
  }
}

// ---- recipes (stagger grid from motion.ts, so clacks line up with the tiles) ----

const s = (ms: number) => ms / 1000;
const NOTE = (hz: number) => hz / C5;

export const recipes = {
  pick: (): Hit[] => [{ voice: 'pick', db: -30 }],
  place: (): Hit[] => [{ voice: 'place', db: -14, rate: jitter(0.01) }],
  rack: (): Hit[] => [{ voice: 'rack', db: -20, rate: 0.72 }],
  recall(n: number): Hit[] {
    const k = Math.min(4, Math.max(1, n));
    return Array.from({ length: k }, (_, i) => ({ voice: 'rack' as const, at: s(28 * i), rate: 0.72 * (1 - (0.1 * i) / Math.max(1, k - 1)), db: -22 }));
  },
  shuffle(): Hit[] {
    const hits: Hit[] = [];
    let at = 0;
    for (let i = 0; i < 5; i++) {
      const rate = 0.9 + Math.random() * 0.25;
      hits.push(i % 2 ? { voice: 'pick', at, rate, db: -26 } : { voice: 'rack', at, rate: rate * 0.72, db: -24 });
      at += s(18 + Math.random() * 16);
    }
    return hits;
  },
  /** n tiles pressed into the board on the stamp grid, the last a little firmer, with a body thock under the first. */
  commit(n: number): Hit[] {
    const k = Math.max(1, n);
    const hits: Hit[] = Array.from({ length: k }, (_, i) => ({ voice: 'place' as const, at: s(T.stagger.stamp * i), db: i === k - 1 ? -14 : -16 }));
    hits.push({ voice: 'thock', db: -20, jitter: false });
    return hits;
  },
  /** The opponent's tiles at their pace (the reveal grid), quieter. */
  reveal: (n: number): Hit[] =>
    Array.from({ length: Math.max(1, n) }, (_, i) => ({ voice: 'place' as const, at: s(T.stagger.reveal * i), rate: 0.95, db: -20 })),
  /** The one musical moment: C5 E5 G5 C6, 80 ms apart, after `after` seconds of clacks. */
  bingo: (mine: boolean, after: number): Hit[] =>
    [523.25, 659.25, 783.99, 1046.5].map((hz, i) => ({ voice: 'marimba' as const, at: after + s(80 * i), rate: NOTE(hz), db: mine ? -16 : -22, jitter: false })),
  invalid: (): Hit[] => [{ voice: 'invalid', db: -16, jitter: false }],
  exchange: (): Hit[] => [0, 1, 2].map((i) => ({ voice: 'rattle' as const, at: s(40 * i), db: -22 })),
  pass: (): Hit[] => [{ voice: 'rack', db: -24, rate: 0.6 }],
  /** The turn came back to me without a reveal: knock-knock on the table. */
  turn: (): Hit[] => [
    { voice: 'place', db: -22, rate: 0.9 },
    { voice: 'place', at: s(110), db: -20, rate: 1.12 },
  ],
  /** n tiles set on the ledge on the deal grid, rising a little in pitch. */
  deal(n: number, after = 0): Hit[] {
    const k = Math.max(1, n);
    return Array.from({ length: k }, (_, i) => ({ voice: 'rack' as const, at: after + s(T.stagger.deal * i), rate: 0.72 * (0.95 + (0.15 * i) / Math.max(1, k - 1)), db: -20 }));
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
