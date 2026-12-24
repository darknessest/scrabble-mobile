// Plays the table sounds of voices.ts. Each hit gets a little rate and gain jitter, so repeats never sound mechanical.
//
// iOS: navigator.audioSession.type = 'ambient' is set before the context exists (mixes with music, obeys the silent switch).
// The context is created or resumed only inside real activation events (a touch pointerdown is not one), resumed whenever it is
// not running (covers iOS 'interrupted'), suspended while the page is hidden. Hiding the page or turning Sound off also stops every
// scheduled source and drops cues still waiting for a resume, so nothing queued plays on return. Nothing here throws.

import { build, jitter } from './voices';
import type { Hit, Voice } from './voices';

const MASTER = 0.6;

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
