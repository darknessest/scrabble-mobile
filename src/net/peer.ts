// Link to the other device: one reliable, ordered WebRTC data channel (created by the host) carrying JSON WireMessages.
// Relay links signal through the relay with trickle ICE and recover on their own; manual links exchange two compact codes.
// When a relay link cannot connect directly, the host escalates: first TURN servers from the relay, if it has any, then
// the relay socket itself carries the game messages for the rest of the link's life (see createRelayLink).

import type { LinkStatus } from '../app/types';
import type { WireMessage } from './protocol';
import { decodeSdp, encodeSdp } from './sdpCodec';

const DEFAULT_ICE_SERVERS: RTCIceServer[] = [{ urls: 'stun:stun.cloudflare.com:3478' }];

// Hidden test setting: a page opened with `?ice=relay` makes its relay links use relayed (TURN) paths only, so the TURN
// escalation can be tried on devices that would otherwise connect directly. It applies to the first relay room the page
// opens (and that room's reconnects) and is never stored, so a crafted link cannot leave a device on TURN for other games.
// Read at load, before a join link rewrites the URL.
const RELAY_ONLY = (() => {
  try {
    return new URLSearchParams(location.search).get('ice') === 'relay';
  } catch {
    return false;
  }
})();
let relayOnlyRoom: string | undefined;

function relayOnlyFor(room: string): boolean {
  if (!RELAY_ONLY) return false;
  relayOnlyRoom ??= room;
  return relayOnlyRoom === room;
}

const CHANNEL_LABEL = 'game';
const GATHER_CAP_MS = 3000;
const ICE_GRACE_MS = 6000; // 'disconnected' often recovers by itself
/** Manual links: two codes that have not found each other by then will not. ICE says so after some 15 s, or never (watchManual). */
const MEET_MS = 20_000;
/** Found but not up yet: Firefox may wait half a minute for the other side to repeat a handshake it heard too early. */
const MEET_ROUNDS = 3;
const PING_MS = 25_000;
const SILENCE_MS = 60_000;
// While the relay carries the game nothing else tells a sleeping phone or a dead network: both sides say that they are there.
const BEAT_MS = 5_000;
const QUIET_MS = 12_000;
/** A table nobody has touched for this long goes without beats, so that its room at the relay can sleep. */
const IDLE_MS = 10 * 60_000;
const RETRY_MAX_MS = 15_000;
const RELAY_REPLACED = 4000; // close codes set by relay/src/index.ts
const RELAY_EXPIRED = 4001;
const RELAY_TAKEN = 4003;

export interface PeerLink {
  readonly status: LinkStatus;
  readonly detail: string | null;
  /** False when the channel is not open: the message is dropped (the host re-sends full state after a reconnect). */
  send(msg: WireMessage): boolean;
  /** Both return an unsubscribe function. */
  onMessage(handler: (msg: WireMessage) => void): () => void;
  onStatus(handler: (status: LinkStatus, detail: string | null) => void): () => void;
  /** Relay hosts only: whether another device may take the client seat while nobody is there. Kept across reconnects. */
  seatOpen?(open: boolean): void;
  close(): void;
}

export interface ManualHost extends PeerLink {
  readonly offerCode: string;
  /** Rejects with a short message when the code is not a usable answer. */
  acceptAnswer(code: string): Promise<void>;
}

export interface ManualClient extends PeerLink {
  readonly answerCode: string;
}

export interface LinkOptions {
  iceServers?: RTCIceServer[];
  /** Diagnostic lines: signaling steps and connection state changes. */
  log?: (line: string) => void;
}

export interface RelayLinkOptions extends LinkOptions {
  relayUrl: string;
  room: string;
  role: 'host' | 'client';
  /** This device's secret for room+role; the relay binds the role to the first token it sees. Must survive reloads. */
  token: string;
}

interface LinkCore {
  link: PeerLink;
  setStatus(status: LinkStatus, detail?: string | null): void;
  /** Uses this channel from now on; events of earlier channels are ignored. */
  attach(channel: RTCDataChannel, onChange: () => void): void;
  channelOpen(): boolean;
  /** Forgets the channel of a connection that is closed: WebKit still calls it open for a while. */
  detach(): void;
  /** Delivers a message that arrived some other way (relay game frames). */
  receive(data: unknown): void;
}

/** `fallbackSend` carries a message while the data channel is not open; it returns false when it cannot either. */
function createCore(teardown: () => void, log: (line: string) => void, fallbackSend?: (data: string) => boolean): LinkCore {
  const messageHandlers = new Set<(msg: WireMessage) => void>();
  const statusHandlers = new Set<(status: LinkStatus, detail: string | null) => void>();
  let status: LinkStatus = 'idle';
  let detail: string | null = null;
  let channel: RTCDataChannel | null = null;

  function setStatus(next: LinkStatus, nextDetail: string | null = null) {
    if (status === 'closed' || (next === status && nextDetail === detail)) return;
    status = next;
    detail = nextDetail;
    log(`status ${next}${nextDetail ? ` (${nextDetail})` : ''}`);
    statusHandlers.forEach((handler) => handler(next, nextDetail));
  }

  function receive(data: unknown) {
    const msg = parseWire(data);
    if (msg) messageHandlers.forEach((handler) => handler(msg));
    else log('dropped a malformed message');
  }

  return {
    link: {
      get status() {
        return status;
      },
      get detail() {
        return detail;
      },
      send(msg) {
        if (channel?.readyState === 'open') {
          channel.send(JSON.stringify(msg));
          return true;
        }
        return fallbackSend?.(JSON.stringify(msg)) ?? false;
      },
      onMessage(handler) {
        messageHandlers.add(handler);
        return () => messageHandlers.delete(handler);
      },
      onStatus(handler) {
        statusHandlers.add(handler);
        return () => statusHandlers.delete(handler);
      },
      close() {
        if (status === 'closed') return;
        teardown();
        channel = null;
        setStatus('closed');
      },
    },
    setStatus,
    attach(next, onChange) {
      channel = next;
      next.onopen = next.onclose = () => {
        if (channel === next) onChange();
      };
      next.onmessage = (event) => {
        if (channel === next) receive(event.data);
      };
      onChange(); // a channel announced by the other side may already be open
    },
    channelOpen: () => channel?.readyState === 'open',
    detach: () => void (channel = null),
    receive,
  };
}

function parseWire(data: unknown): WireMessage | null {
  if (typeof data !== 'string') return null;
  try {
    const msg: unknown = JSON.parse(data);
    return typeof msg === 'object' && msg !== null && typeof (msg as { t?: unknown }).t === 'string' ? (msg as WireMessage) : null;
  } catch {
    return null;
  }
}

const ICE_HOST = String.raw`(\[[0-9a-f:.]+\]|[a-z0-9-]+(\.[a-z0-9-]+)*)(:\d{1,5})?`;
const STUN_URL = new RegExp(`^stuns?:${ICE_HOST}$`, 'i');
const TURN_URL = new RegExp(`^turns?:${ICE_HOST}(\\?transport=(udp|tcp))?$`, 'i');

/** The relay's iceServers if they have the right shape, else null. */
function validIceServers(value: unknown): RTCIceServer[] | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const ok = value.every((entry: unknown) => {
    if (typeof entry !== 'object' || entry === null) return false;
    const { urls, username, credential } = entry as Record<string, unknown>;
    const urlList: unknown[] = Array.isArray(urls) ? urls : [urls];
    const hasLogin = typeof username === 'string' && typeof credential === 'string';
    // RTCPeerConnection throws on a URL without a host, and on TURN URLs without a username and credential.
    return (
      urlList.length > 0 &&
      urlList.every((url) => typeof url === 'string' && (STUN_URL.test(url) || (TURN_URL.test(url) && hasLogin))) &&
      (username === undefined || typeof username === 'string') &&
      (credential === undefined || typeof credential === 'string')
    );
  });
  return ok ? (value as RTCIceServer[]) : null;
}

/** Whether the connection's selected candidate pair goes through a TURN server on either side. */
async function relayed(pc: RTCPeerConnection): Promise<boolean> {
  const stats = await pc.getStats();
  let pairId: string | undefined;
  stats.forEach((report) => {
    if (report.type === 'transport' && report.selectedCandidatePairId) pairId = report.selectedCandidatePairId;
  });
  if (!pairId) {
    // Firefox has no transport stats; it marks the pair instead.
    stats.forEach((report) => {
      if (report.type === 'candidate-pair' && (report.selected || report.nominated) && report.state === 'succeeded') pairId ??= report.id;
    });
  }
  const pair = pairId ? stats.get(pairId) : undefined;
  if (!pair) return false;
  return [pair.localCandidateId, pair.remoteCandidateId].some((id) => stats.get(id)?.candidateType === 'relay');
}

function prefixed(log: LinkOptions['log'], prefix: string) {
  return (line: string) => log?.(`[${prefix}] ${line}`);
}

// ---------------------------------------------------------------------------------------------------------------------
// Manual (two-QR) links: non-trickle, one negotiation, no recovery beyond what ICE does by itself. Any IP network the two devices
// share when the codes are made will do, with or without internet: Wi-Fi, a phone's hotspot, Bluetooth tethering. A browser that may
// not use the camera (yet) may hide its address behind a .local name, or have none to offer; one code with a real address is enough,
// and the guest's has one, for it was made after a scan. Failing that, the scan of the reply has given the host the camera, so a
// second try has one. A code made before its device was on that network is no use.

export async function createManualHost(options: LinkOptions = {}): Promise<ManualHost> {
  const pc = new RTCPeerConnection({ iceServers: options.iceServers ?? DEFAULT_ICE_SERVERS });
  const core = createCore(() => pc.close(), prefixed(options.log, 'manual host'));
  const watch = watchManual(pc, core, () => core.setStatus('failed', 'Could not connect'));
  core.attach(pc.createDataChannel(CHANNEL_LABEL), watch.update);
  try {
    await pc.setLocalDescription(await pc.createOffer());
    await iceGathered(pc);
    const offerCode = encodeSdp(pc.localDescription!);
    core.setStatus('waiting');
    return Object.assign(core.link, {
      offerCode,
      async acceptAnswer(code: string) {
        const answer = decodeSdp(code);
        if (answer.type !== 'answer') throw new Error('Not an answer code');
        if (pc.signalingState !== 'have-local-offer') throw new Error('Not waiting for an answer');
        await pc.setRemoteDescription(answer);
        core.setStatus('connecting');
        watch.expect();
      },
    });
  } catch (err) {
    pc.close();
    throw err;
  }
}

export async function createManualClient(offerCode: string, options: LinkOptions = {}): Promise<ManualClient> {
  const offer = decodeSdp(offerCode);
  if (offer.type !== 'offer') throw new Error('Not an offer code');
  const pc = new RTCPeerConnection({ iceServers: options.iceServers ?? DEFAULT_ICE_SERVERS });
  const core = createCore(() => pc.close(), prefixed(options.log, 'manual client'));
  // This side cannot tell a host that has not scanned the reply yet from one it cannot reach. The reply stays good: a host that
  // scans it late still gets through.
  const watch = watchManual(pc, core, () => core.setStatus('connecting', 'No answer yet'));
  pc.ondatachannel = (event) => core.attach(event.channel, watch.update);
  try {
    await pc.setRemoteDescription(offer);
    await pc.setLocalDescription(await pc.createAnswer());
    await iceGathered(pc);
    core.setStatus('connecting');
    watch.expect();
    return Object.assign(core.link, { answerCode: encodeSdp(pc.localDescription!) });
  } catch (err) {
    pc.close();
    throw err;
  }
}

/**
 * Keeps the status in step with the connection. `update` is for the data channel's events; `expect` starts the wait for the other
 * side, and `missed` says that it was in vain: ICE without one usable address on either side stays 'new' and never fails. A link
 * that comes up after all still counts; one that was up and has ended never becomes one that is awaited.
 */
function watchManual(pc: RTCPeerConnection, core: LinkCore, missed: () => void): { update(): void; expect(): void } {
  let met = false;
  const update = () => {
    const wasUp = core.link.status === 'connected' || core.link.status === 'reconnecting';
    met ||= core.channelOpen();
    if (pc.connectionState === 'failed') {
      if (wasUp) core.setStatus('failed', 'Connection lost');
      else if (!met) missed();
    } else if (core.channelOpen()) core.setStatus(pc.connectionState === 'disconnected' ? 'reconnecting' : 'connected');
    else if (wasUp) core.setStatus('failed', 'Connection closed');
  };
  pc.onconnectionstatechange = update;
  const expect = (rounds = MEET_ROUNDS) => {
    setTimeout(() => {
      if (core.link.status !== 'connecting') return;
      const found = pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed';
      if (found && rounds > 1) expect(rounds - 1);
      else missed();
    }, MEET_MS);
  };
  return { update, expect };
}

/** Resolves when gathering completes or after GATHER_CAP_MS with whatever was gathered (an unreachable STUN server only delays it). */
function iceGathered(pc: RTCPeerConnection): Promise<void> {
  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      pc.removeEventListener('icegatheringstatechange', check);
      resolve();
    };
    const check = () => {
      if (pc.iceGatheringState === 'complete') finish();
    };
    const timer = setTimeout(finish, GATHER_CAP_MS);
    pc.addEventListener('icegatheringstatechange', check);
    check();
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// Relay links. Only the host makes offers. Each host RTCPeerConnection has an id so both sides can tell a renegotiation of
// the current connection from a brand-new one (after a reload). Whenever the client (re)joins it says which connection it
// still has and whether it works; the host then does nothing, restarts ICE, or starts a fresh connection.
//
// Every host offer starts an attempt with a deadline. An attempt that fails or runs out escalates, one step each time:
// first ask the relay for TURN servers ({t:'turn-request'}; it may answer {t:'turn-denied'}), then carry the game over the
// relay socket ({t:'game'} frames) and tell the client with a 'fallback' signal. The client drops its peer connection and
// answers 'fallback-ack'; only then does the host count the link as up and send game frames, so nothing the host sends
// can reach a client still using the old channel. Frames stay for the life of the link, so messages never race across two
// paths. A host reload (a fresh link) tries direct again; its offer takes the client off frames as well.

type Signal =
  | { kind: 'hello'; pc: string | null; healthy: boolean }
  | { kind: 'offer'; pc: string; n: number; restart: boolean; sdp: string }
  | { kind: 'answer'; pc: string; n: number; sdp: string }
  | { kind: 'ice'; pc: string; candidate: RTCIceCandidateInit }
  | { kind: 'fallback' }
  | { kind: 'fallback-ack' }
  /** Every BEAT_MS while the relay carries the game, and in answer to one. Older builds neither send it nor mind it. */
  | { kind: 'beat' };

interface RelayMessage {
  t?: string;
  present?: boolean;
  data?: unknown;
  iceServers?: unknown;
}

const ATTEMPT_MS = 10_000; // an offer not connected by then escalates
const TURN_WAIT_MS = 8_000; // for the relay's answer to a TURN request

export function createRelayLink(options: RelayLinkOptions): PeerLink {
  const { role } = options;
  let iceServers = options.iceServers ?? DEFAULT_ICE_SERVERS;
  const relayOnly = relayOnlyFor(options.room);
  const log = prefixed(options.log, `relay ${role}`);
  const base = options.relayUrl.replace(/^http/, 'ws').replace(/\/+$/, '');
  const url = `${base}/room/${encodeURIComponent(options.room)}?role=${role}&token=${encodeURIComponent(options.token)}`;

  let socket: WebSocket | null = null;
  let socketOpen = false;
  let peerPresent = false;
  let everConnected = false;
  let fatal: string | null = null;
  let closed = false;
  let attempts = 0;
  let lastHeard = 0;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let iceTimer: ReturnType<typeof setTimeout> | undefined;
  let pc: RTCPeerConnection | null = null;
  let pcId: string | null = null;
  let offerSeq = 0;
  let queue = Promise.resolve();
  /** The game travels as relay frames: no peer connection from here on. */
  let frames = false;
  /** Host: the client confirmed frames since it last (re)joined. */
  let framesAcked = false;
  let beatTimer: ReturnType<typeof setInterval> | undefined;
  /** The other side sends beats too, so its silence says something (an older build sends none). */
  let beats = false;
  let beatSentAt = 0;
  let quietTimer: ReturnType<typeof setTimeout> | undefined;
  /** When the last game message went through the relay, in either direction. */
  let playedAt = 0;
  /** It has not been heard for QUIET_MS, although the relay says that it is there. */
  let quiet = false;
  /** When the first ping went out that the relay has not answered yet. */
  let pingAt: number | null = null;
  // Host only.
  /** What the app last said about the client seat; null leaves the relay's default (closed). */
  let seat: boolean | null = null;
  let attemptTimer: ReturnType<typeof setTimeout> | undefined;
  let turnAsked = false;
  /** Between the TURN request and the relay's answer. */
  let awaitingTurn = false;
  /** The connection should move onto newly arrived ICE servers; see restartForTurn. */
  let turnRestartDue = false;

  const core = createCore(teardown, log, sendFrame);
  connect(); // throws on a malformed relay URL, before anything needs cleaning up
  const pingTimer = setInterval(keepAlive, PING_MS);
  window.addEventListener('online', reconnectNow);
  if (role === 'client') document.addEventListener('visibilitychange', sendAway);
  refresh();
  if (role === 'client') return core.link;
  return Object.assign(core.link, {
    seatOpen(open: boolean) {
      if (open === seat) return;
      seat = open;
      sendSeat();
    },
  });

  function refresh() {
    const state = pc?.connectionState;
    const direct = core.channelOpen() && state !== 'disconnected' && state !== 'failed';
    if (direct) endAttempt(); // only a usable data channel ends an attempt, not a connected transport alone
    if (direct || (frames && socketOpen && peerPresent && !quiet && (role === 'client' || framesAcked))) {
      everConnected = true;
      core.setStatus('connected');
    } else if (fatal) {
      core.setStatus('failed', fatal);
    } else if (everConnected) {
      core.setStatus('reconnecting', !socketOpen ? 'Relay unreachable' : peerPresent ? 'Restoring link' : 'Opponent away');
    } else if (!socketOpen) {
      core.setStatus('connecting', attempts ? 'Relay unreachable, retrying' : 'Contacting relay');
    } else if (!peerPresent) {
      core.setStatus('waiting');
    } else {
      core.setStatus('connecting', 'Linking');
    }
  }

  // --- relay socket

  function connect() {
    const ws = new WebSocket(url);
    socket = ws;
    ws.onopen = () => {
      socketOpen = true;
      attempts = 0;
      lastHeard = Date.now();
      pingAt = null;
      log('joined the room');
      if (role === 'host') sendSeat();
      else if (document.hidden) sendAway();
      refresh();
    };
    ws.onmessage = (event) => {
      lastHeard = Date.now();
      pingAt = null;
      onRelayMessage(event.data);
    };
    ws.onclose = (event) => dropSocket(event.code);
  }

  function dropSocket(code: number) {
    if (!socket) return;
    socket.onopen = socket.onmessage = socket.onclose = null;
    socket.close();
    socket = null;
    socketOpen = false;
    peerPresent = false;
    framesAcked = false;
    log(`relay socket closed (${code})`);
    if (code === RELAY_REPLACED) {
      fatal = 'Opened elsewhere';
    } else if (code === RELAY_TAKEN) {
      fatal = role === 'host' ? 'Room taken by another device' : 'Game is full';
    } else if (code === RELAY_EXPIRED && !everConnected) {
      fatal = 'Room expired';
    } else {
      retryTimer = setTimeout(connect, Math.min(RETRY_MAX_MS, 500 * 2 ** attempts) * (0.75 + Math.random() / 2));
      attempts += 1;
    }
    refresh();
  }

  function keepAlive() {
    if (!socketOpen) return;
    // A socket can die without a close event (sleeping phone, NAT timeout); the relay answers 'ping' with 'pong'.
    if (Date.now() - lastHeard > SILENCE_MS) dropSocket(1006);
    else socket!.send('ping');
  }

  /** The relay carries the game from here on, or no longer. */
  function carry(on: boolean) {
    frames = on;
    clearInterval(beatTimer);
    if (on) beatTimer = setInterval(beat, BEAT_MS);
    playedAt = Date.now();
    pingAt = null;
    heard(false);
  }

  /** The other side was heard just now, or (false) nothing has to come from it yet. QUIET_MS after the last time it counts as away. */
  function heard(now: boolean) {
    beats = now;
    quiet = false;
    clearTimeout(quietTimer);
    if (!now) return;
    quietTimer = setTimeout(() => {
      quiet = true;
      refresh();
    }, QUIET_MS);
  }

  function beat() {
    if (!socketOpen) return;
    const now = Date.now();
    if (pingAt !== null && now - pingAt > QUIET_MS) return dropSocket(1006);
    pingAt ??= now;
    socket!.send('ping');
    if (!peerPresent) return;
    if (quiet || now - playedAt <= IDLE_MS) sendBeat();
    else if (beats) heard(true); // the other side falls silent just the same; once the game goes on, silence counts again
  }

  function sendBeat() {
    beatSentAt = Date.now();
    sendSignal({ kind: 'beat' });
  }

  function reconnectNow() {
    if (socket || fatal) return;
    clearTimeout(retryTimer);
    attempts = 0;
    connect();
  }

  function onRelayMessage(data: unknown) {
    if (typeof data !== 'string' || data === 'pong') return;
    let msg: RelayMessage | null;
    try {
      msg = JSON.parse(data);
    } catch {
      return;
    }
    const beating = msg?.t === 'signal' && (msg.data as Signal | null)?.kind === 'beat';
    if (frames && (beating || (beats && (msg?.t === 'game' || msg?.t === 'signal')))) {
      const back = quiet;
      heard(true);
      if (back) refresh();
    }
    if (beating) {
      // A hidden tab's timers may run only once a minute, but messages still arrive: it answers those. (Every one of them, though
      // they come a little sooner or later than BEAT_MS apart.)
      if (frames && Date.now() - beatSentAt >= BEAT_MS - 1000) sendBeat();
      return;
    }
    if (msg?.t === 'game') {
      playedAt = Date.now();
      core.receive(msg.data);
    } else if (msg?.t === 'peer') {
      peerPresent = msg.present === true;
      heard(role === 'client' && beats && peerPresent); // I am back: a host that fell asleep meanwhile still has to be heard
      if (!peerPresent) framesAcked = false; // a returning client confirms frames again
      log(`opponent ${peerPresent ? 'present' : 'absent'}`);
      if (peerPresent && role === 'client') sendHello();
      refresh();
    } else if (msg?.t === 'turn') {
      const servers = validIceServers(msg.iceServers);
      if (servers) useIceServers(servers);
      else log('ignored malformed ICE servers from the relay');
    } else if (msg?.t === 'turn-denied' && role === 'host') {
      log('the relay has no TURN for this link');
      awaitingTurn = false;
      endAttempt();
      run(escalate);
    } else if (msg?.t === 'signal' && msg.data && typeof msg.data === 'object') {
      const signal = msg.data as Signal;
      run(() => (role === 'host' ? hostSignal(signal) : clientSignal(signal)));
    }
  }

  function sendRelay(msg: object) {
    if (socketOpen) socket!.send(JSON.stringify(msg));
  }

  /** Older relays ignore this message: the seat then stays with the first device. */
  function sendSeat() {
    if (seat !== null) sendRelay({ t: 'seat', open: seat });
  }

  /**
   * Client: in the background this page offers its seat (the relay hands it on only while the host keeps the seat open), so a
   * player who leaves the browser for the installed app can sit down there; iOS keeps the browser page's socket connected.
   */
  function sendAway() {
    sendRelay({ t: 'away', away: document.hidden });
  }

  function sendSignal(data: Signal) {
    sendRelay({ t: 'signal', data });
  }

  /** The link's send path while the data channel is not open. */
  function sendFrame(data: string): boolean {
    if (!frames || !socketOpen || !peerPresent || (role === 'host' && !framesAcked)) return false;
    socket!.send(JSON.stringify({ t: 'game', data }));
    playedAt = Date.now();
    return true;
  }

  /** Signaling steps run one at a time, so a candidate is never applied before its description. */
  function run(task: () => Promise<void>) {
    queue = queue
      .then(() => (closed ? undefined : task()))
      .catch((err: unknown) => log(`signaling error: ${String(err)}`));
  }

  // --- peer connection

  function newPc(id: string): RTCPeerConnection {
    closePc();
    turnRestartDue = false; // gathers with the newest servers
    const iceTransportPolicy: RTCIceTransportPolicy = relayOnly ? 'relay' : 'all';
    if (relayOnly) log('relay-only ICE (test setting)');
    let next: RTCPeerConnection;
    try {
      next = new RTCPeerConnection({ iceServers, iceTransportPolicy });
    } catch (err) {
      log(`unusable ICE servers, back to the defaults: ${String(err)}`);
      iceServers = DEFAULT_ICE_SERVERS;
      next = new RTCPeerConnection({ iceServers, iceTransportPolicy });
    }
    pc = next;
    pcId = id;
    next.onicecandidate = (event) => {
      if (event.candidate && pc === next) sendSignal({ kind: 'ice', pc: id, candidate: event.candidate.toJSON() });
    };
    next.onconnectionstatechange = () => {
      if (pc !== next) return;
      log(`connection ${next.connectionState}`);
      clearTimeout(iceTimer);
      if (next.connectionState === 'disconnected') {
        iceTimer = setTimeout(recover, ICE_GRACE_MS);
      } else if (next.connectionState === 'failed') {
        // A host attempt that fails escalates; a connection that worked and then failed first tries an ICE restart.
        if (role === 'host' && attemptTimer !== undefined) {
          endAttempt();
          run(escalate);
        } else {
          recover();
        }
      }
      refresh();
    };
    return next;
  }

  function closePc() {
    clearTimeout(iceTimer);
    core.detach();
    pc?.close();
    pc = null;
    pcId = null;
  }

  function recover() {
    // Without the relay or the opponent there is nobody to negotiate with; the client's hello after its re-join triggers it.
    if (frames || !socketOpen || !peerPresent) return;
    if (role === 'host') run(() => renegotiate(pcId, false));
    else sendHello();
  }

  async function addCandidate(target: RTCPeerConnection, candidate: RTCIceCandidateInit) {
    try {
      await target.addIceCandidate(candidate);
    } catch {
      log('ignored a stale candidate');
    }
  }

  /** New servers apply to the next connection and the next ICE restart. */
  function useIceServers(servers: RTCIceServer[]) {
    if (JSON.stringify(servers) === JSON.stringify(iceServers)) return; // the same credentials again after a re-join
    try {
      pc?.setConfiguration({ ...pc.getConfiguration(), iceServers: servers });
    } catch (err) {
      log(`could not apply ICE servers: ${String(err)}`); // keep the last working ones
      return;
    }
    iceServers = servers;
    log(`got ${servers.length} ICE server entries from the relay`);
    if (role !== 'host' || !pc || frames) return;
    // The answer to our request: retry the link through TURN now. Renewed credentials: move a connection that is up and
    // relayed onto them. Otherwise an attempt is still running, and its restart or escalation will use them anyway.
    const up = core.channelOpen() && pc.connectionState === 'connected';
    if (awaitingTurn || up) {
      awaitingTurn = false;
      turnRestartDue = true;
      run(restartForTurn);
    }
  }

  // --- host side

  function startAttempt(ms: number) {
    clearTimeout(attemptTimer);
    attemptTimer = setTimeout(() => {
      attemptTimer = undefined;
      run(escalate);
    }, ms);
  }

  function endAttempt() {
    clearTimeout(attemptTimer);
    attemptTimer = undefined;
  }

  /** The current attempt failed or ran out: ask for TURN once, after that switch to relay frames. */
  async function escalate() {
    if (frames || !socketOpen || !peerPresent) return;
    if (core.channelOpen() && pc?.connectionState === 'connected') return;
    if (!turnAsked) {
      turnAsked = true;
      awaitingTurn = true;
      log('no direct link; asking the relay for TURN');
      sendRelay({ t: 'turn-request' });
      startAttempt(TURN_WAIT_MS);
      return;
    }
    endAttempt();
    awaitingTurn = false;
    carry(true);
    closePc();
    log('carrying the game over the relay');
    sendSignal({ kind: 'fallback' });
    refresh();
  }

  /**
   * Restarts ICE onto newly arrived servers once signaling is idle and the opponent reachable: always when the connection
   * is not up (the TURN step of an escalation), and when it is up only if it runs through TURN, whose credential the relay
   * is replacing before it expires (Cloudflare ends relayed sessions on expired credentials).
   */
  async function restartForTurn() {
    const target = pc;
    if (!turnRestartDue || !target || target.signalingState !== 'stable' || !socketOpen || !peerPresent) return;
    const up = core.channelOpen() && target.connectionState === 'connected';
    if (up && !(await relayed(target))) {
      turnRestartDue = false;
      return;
    }
    if (pc === target && turnRestartDue) await sendOffer(true);
  }

  async function hostSignal(signal: Signal) {
    if (signal.kind === 'hello') return renegotiate(signal.pc, signal.healthy);
    if (signal.kind === 'fallback-ack') {
      if (frames && !framesAcked) {
        framesAcked = true;
        sendBeat(); // from here on the other side notices when I fall silent
        refresh();
      }
      return;
    }
    if (!pc || !('pc' in signal) || signal.pc !== pcId) return;
    if (signal.kind === 'answer' && signal.n === offerSeq && pc.signalingState === 'have-local-offer') {
      await pc.setRemoteDescription({ type: 'answer', sdp: signal.sdp });
      await restartForTurn();
    } else if (signal.kind === 'ice') {
      await addCandidate(pc, signal.candidate);
    }
  }

  async function renegotiate(peerPc: string | null, peerHealthy: boolean) {
    if (frames) return sendSignal({ kind: 'fallback' });
    if (pc && peerPc === pcId && pc.connectionState !== 'closed' && core.channelOpen()) {
      // An offer still waiting for its answer may have been lost with the client's socket: offer again.
      if (peerHealthy && pc.connectionState === 'connected' && pc.signalingState === 'stable') return restartForTurn();
      return sendOffer(true);
    }
    const next = newPc(Math.random().toString(36).slice(2, 10));
    offerSeq = 0;
    core.attach(next.createDataChannel(CHANNEL_LABEL), refresh);
    return sendOffer(false);
  }

  async function sendOffer(restart: boolean) {
    const target = pc!;
    const id = pcId!;
    const n = ++offerSeq;
    if (restart) turnRestartDue = false; // a restart gathers with the newest servers anyway
    const offer = await target.createOffer({ iceRestart: restart });
    await target.setLocalDescription(offer);
    log(restart ? 'restarting ICE' : 'offering a new connection');
    sendSignal({ kind: 'offer', pc: id, n, restart, sdp: offer.sdp! });
    startAttempt(ATTEMPT_MS);
  }

  // --- client side

  function sendHello() {
    sendSignal({ kind: 'hello', pc: pcId, healthy: core.channelOpen() && pc?.connectionState === 'connected' });
  }

  async function clientSignal(signal: Signal) {
    if (signal.kind === 'fallback') {
      // The ack goes first, so the host is ready for frames before the app's hello arrives as one.
      sendSignal({ kind: 'fallback-ack' });
      sendBeat();
      if (frames) return;
      // Through 'reconnecting', even if the old channel still looked open: the app then forgets an intent that may have
      // gone out on it, and says hello again once the link is up on frames.
      closePc();
      core.setStatus('reconnecting', 'Switching to the relay');
      carry(true);
      log('carrying the game over the relay');
      refresh();
    } else if (signal.kind === 'offer') {
      if (signal.pc !== pcId) {
        // An ICE restart of a connection this page never had (it was reloaded): ask for a fresh one instead.
        if (signal.restart) return sendHello();
        // A fresh offer: the host (reloaded) tries a direct link again.
        carry(false);
        const next = newPc(signal.pc);
        next.ondatachannel = (event) => {
          if (pc === next) core.attach(event.channel, refresh);
        };
        refresh();
      }
      const target = pc!;
      await target.setRemoteDescription({ type: 'offer', sdp: signal.sdp });
      const answer = await target.createAnswer();
      await target.setLocalDescription(answer);
      sendSignal({ kind: 'answer', pc: signal.pc, n: signal.n, sdp: answer.sdp! });
    } else if (signal.kind === 'ice' && pc && signal.pc === pcId) {
      await addCandidate(pc, signal.candidate);
    }
  }

  function teardown() {
    closed = true;
    clearInterval(pingTimer);
    clearInterval(beatTimer);
    clearTimeout(quietTimer);
    clearTimeout(retryTimer);
    endAttempt();
    window.removeEventListener('online', reconnectNow);
    document.removeEventListener('visibilitychange', sendAway);
    if (socket) {
      socket.onopen = socket.onmessage = socket.onclose = null;
      socket.close(1000);
      socket = null;
    }
    closePc();
  }
}
