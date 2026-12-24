// Plays the table sounds of voices.ts. Each hit gets a little rate and gain jitter, so repeats never sound mechanical.
//
// iOS: navigator.audioSession.type = 'ambient' is set before the context exists (mixes with music, obeys the silent switch).
// The context is created or resumed only inside real activation events (a touch pointerdown is not one), resumed whenever it is
// not running, suspended while the page is hidden. Hiding the page or turning Sound off also stops every scheduled source and drops
// cues still waiting for a resume, so nothing queued plays on return.
//
// After a visit to another app, a call or the lock screen, iOS may hand back a context whose resume never ends, or one that says it
// runs and plays nothing. Neither can be told from a sound one for certain, so the first activation event after a return replaces the
// context, and so does the next one after an interruption or when the context's clock is found standing still. The voices are kept.
// Nothing here throws.

import { build, jitter } from './voices';
import type { Hit, Voice } from './voices';

const MASTER = 0.6;

type Ctx = AudioContext;
let ctx: Ctx | null = null;
let master: GainNode | null = null;
let buffers: Map<Voice, AudioBuffer> | null = null;
/** The sample rate the voices were built for. */
let rate = 0;
let enabled = false;
let installed = false;
let resuming: Promise<void> | null = null;
/** The context may be dead: the next activation event replaces it. */
let suspect = false;
let checking = false;
/** A context that has not started, or whose clock has not moved, after this long (ms) is dead. Bluetooth headphones may take a while. */
const START_MS = 1500;
/** A replaced context is closed after this long (ms), or when what it still plays has ended (bingo and the end of a game ring on). */
const TAIL_MS = 1000;
const TAIL_MAX_MS = 5000;
/** When the last sound planned so far ends, on the clock of the context. */
let busy = 0;
/** Sources started by schedule() and not yet ended, with their gain stage. */
const live = new Map<AudioBufferSourceNode, GainNode>();
/** Bumped by silence(): a cue waiting on a resume plays only if no hide or mute came in between. */
let gen = 0;

const visible = () => typeof document === 'undefined' || document.visibilityState === 'visible';
const dbToGain = (db: number) => Math.pow(10, db / 20);

// ---- context ----

function ensure(): Ctx | null {
  if (ctx && (suspect || ctx.state === 'closed')) retire();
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
    // Another output device may run at another rate.
    if (!buffers || rate !== c.sampleRate) buffers = build(c);
    rate = c.sampleRate;
    c.addEventListener('statechange', () => {
      if (ctx === c && (c.state as string) === 'interrupted') suspect = true;
    });
    ctx = c;
    master = g;
    suspect = false;
  } catch {
    ctx = master = buffers = null;
  }
  return ctx;
}

/** Lets go of the context; the next activation event makes a new one. */
function retire(): void {
  const old = ctx;
  const tail = old ? (busy - old.currentTime) * 1000 + 100 : 0;
  ctx = master = null;
  suspect = false;
  busy = 0;
  if (!old || old.state === 'closed') return;
  window.setTimeout(() => void old.close().catch(() => undefined), Math.min(TAIL_MAX_MS, Math.max(TAIL_MS, tail)));
}

/** Looks a moment later whether the context really runs. */
function check(c: Ctx): void {
  if (checking) return;
  checking = true;
  const from = c.currentTime;
  window.setTimeout(() => {
    checking = false;
    if (ctx === c && enabled && visible() && (c.state !== 'running' || c.currentTime === from)) suspect = true;
  }, START_MS);
}

/** Inside an activation event: create the context on first use or in place of a dead one, resume it whenever it is not running. */
function unlock(): void {
  if (!enabled || !visible()) return;
  try {
    const c = ensure();
    if (!c) return;
    check(c);
    if (c.state === 'running') return;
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
  busy = 0;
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
    suspect = true;
    // Often it does come back by itself, and then a friend's move is heard before the first tap.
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

/** The Sound switch. Off lets go of the context; on takes effect at the next tap (or at once through prime()). */
export function setSound(on: boolean): void {
  install();
  if (on === enabled) return;
  enabled = on;
  try {
    if (on) return;
    silence();
    retire();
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
    const at = now + Math.max(0, hit.at ?? 0);
    src.start(at);
    busy = Math.max(busy, at + buf.duration / src.playbackRate.value);
    live.set(src, g);
  }
}
