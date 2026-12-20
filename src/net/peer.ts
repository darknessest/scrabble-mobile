// WebRTC link to the other device: one reliable, ordered data channel (created by the host) carrying JSON WireMessages.
// Relay links signal through the relay with trickle ICE and recover on their own; manual links exchange two compact codes.
// A relay may also hand out TURN servers ({t:'turn'}); relay links use them for every connection after that.

import type { LinkStatus } from '../app/types';
import type { WireMessage } from './protocol';
import { decodeSdp, encodeSdp } from './sdpCodec';

const DEFAULT_ICE_SERVERS: RTCIceServer[] = [{ urls: 'stun:stun.cloudflare.com:3478' }];

const CHANNEL_LABEL = 'game';
const GATHER_CAP_MS = 3000;
const ICE_GRACE_MS = 6000; // 'disconnected' often recovers by itself
const PING_MS = 25_000;
const SILENCE_MS = 60_000;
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
}

function createCore(teardown: () => void, log: (line: string) => void): LinkCore {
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

  return {
    link: {
      get status() {
        return status;
      },
      get detail() {
        return detail;
      },
      send(msg) {
        if (channel?.readyState !== 'open') return false;
        channel.send(JSON.stringify(msg));
        return true;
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
        if (channel !== next) return;
        const msg = parseWire(event.data);
        if (msg) messageHandlers.forEach((handler) => handler(msg));
        else log('dropped a malformed message');
      };
      onChange(); // a channel announced by the other side may already be open
    },
    channelOpen: () => channel?.readyState === 'open',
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

/** The relay's iceServers if they have the right shape, else null. */
function validIceServers(value: unknown): RTCIceServer[] | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const ok = value.every((entry: unknown) => {
    if (typeof entry !== 'object' || entry === null) return false;
    const { urls, username, credential } = entry as Record<string, unknown>;
    const urlList: unknown[] = Array.isArray(urls) ? urls : [urls];
    const hasLogin = typeof username === 'string' && typeof credential === 'string';
    // TURN URLs need a username and credential; RTCPeerConnection throws on them otherwise.
    return (
      urlList.length > 0 &&
      urlList.every((url) => typeof url === 'string' && (/^stuns?:/.test(url) || (/^turns?:/.test(url) && hasLogin))) &&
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
// Manual (two-QR) links: non-trickle, one negotiation, no recovery beyond what ICE does by itself.

export async function createManualHost(options: LinkOptions = {}): Promise<ManualHost> {
  const pc = new RTCPeerConnection({ iceServers: options.iceServers ?? DEFAULT_ICE_SERVERS });
  const core = createCore(() => pc.close(), prefixed(options.log, 'manual host'));
  core.attach(pc.createDataChannel(CHANNEL_LABEL), watchManual(pc, core));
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
  const update = watchManual(pc, core);
  pc.ondatachannel = (event) => core.attach(event.channel, update);
  try {
    await pc.setRemoteDescription(offer);
    await pc.setLocalDescription(await pc.createAnswer());
    await iceGathered(pc);
    core.setStatus('connecting');
    return Object.assign(core.link, { answerCode: encodeSdp(pc.localDescription!) });
  } catch (err) {
    pc.close();
    throw err;
  }
}

/** Keeps the status in step with the connection; returns the update function for the data channel events. */
function watchManual(pc: RTCPeerConnection, core: LinkCore): () => void {
  const update = () => {
    const wasUp = core.link.status === 'connected' || core.link.status === 'reconnecting';
    if (pc.connectionState === 'failed') core.setStatus('failed', wasUp ? 'Connection lost' : 'Could not connect');
    else if (core.channelOpen()) core.setStatus(pc.connectionState === 'disconnected' ? 'reconnecting' : 'connected');
    else if (wasUp) core.setStatus('failed', 'Connection closed');
  };
  pc.onconnectionstatechange = update;
  return update;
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

type Signal =
  | { kind: 'hello'; pc: string | null; healthy: boolean }
  | { kind: 'offer'; pc: string; n: number; restart: boolean; sdp: string }
  | { kind: 'answer'; pc: string; n: number; sdp: string }
  | { kind: 'ice'; pc: string; candidate: RTCIceCandidateInit };

interface RelayMessage {
  t?: string;
  present?: boolean;
  data?: Signal;
  iceServers?: unknown;
}

export function createRelayLink(options: RelayLinkOptions): PeerLink {
  const { role } = options;
  let iceServers = options.iceServers ?? DEFAULT_ICE_SERVERS;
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
  /** Host: new ICE servers arrived while a connection existed; see restartForTurn. */
  let turnRestartDue = false;
  let queue = Promise.resolve();

  const core = createCore(teardown, log);
  connect(); // throws on a malformed relay URL, before anything needs cleaning up
  const pingTimer = setInterval(keepAlive, PING_MS);
  window.addEventListener('online', reconnectNow);
  refresh();
  return core.link;

  function refresh() {
    const state = pc?.connectionState;
    if (core.channelOpen() && state !== 'disconnected' && state !== 'failed') {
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
      log('joined the room');
      refresh();
    };
    ws.onmessage = (event) => {
      lastHeard = Date.now();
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
    log(`relay socket closed (${code})`);
    if (code === RELAY_REPLACED) {
      fatal = 'Opened elsewhere';
    } else if (code === RELAY_TAKEN) {
      fatal = role === 'host' ? 'Room taken by another device' : 'Seat taken by another device';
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
    if (msg?.t === 'peer') {
      peerPresent = msg.present === true;
      log(`opponent ${peerPresent ? 'present' : 'absent'}`);
      if (peerPresent && role === 'client') sendHello();
      refresh();
    } else if (msg?.t === 'turn') {
      const servers = validIceServers(msg.iceServers);
      if (servers) useIceServers(servers);
    } else if (msg?.t === 'signal' && msg.data) {
      const signal = msg.data;
      run(() => (role === 'host' ? hostSignal(signal) : clientSignal(signal)));
    }
  }

  function sendSignal(data: Signal) {
    if (socketOpen) socket!.send(JSON.stringify({ t: 'signal', data }));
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
    const next = new RTCPeerConnection({ iceServers });
    pc = next;
    pcId = id;
    next.onicecandidate = (event) => {
      if (event.candidate && pc === next) sendSignal({ kind: 'ice', pc: id, candidate: event.candidate.toJSON() });
    };
    next.onconnectionstatechange = () => {
      if (pc !== next) return;
      log(`connection ${next.connectionState}`);
      clearTimeout(iceTimer);
      if (next.connectionState === 'disconnected') iceTimer = setTimeout(recover, ICE_GRACE_MS);
      else if (next.connectionState === 'failed') recover();
      refresh();
    };
    return next;
  }

  /** New servers apply to the next connection and the next ICE restart. The relay rotates them before they expire, and an
   * expired credential ends a relayed path, so the host moves a relayed connection onto them right away. */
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
    if (role === 'host' && pc) {
      turnRestartDue = true;
      run(restartForTurn);
    }
  }

  /** Host: once signaling is idle and the opponent reachable, restarts ICE if the connection still runs on older TURN credentials. */
  async function restartForTurn() {
    const target = pc;
    if (!turnRestartDue || !target || target.signalingState !== 'stable' || !core.channelOpen() || !socketOpen || !peerPresent) return;
    turnRestartDue = false;
    if ((await relayed(target)) && pc === target) await sendOffer(true);
  }

  function closePc() {
    clearTimeout(iceTimer);
    pc?.close();
    pc = null;
    pcId = null;
  }

  function recover() {
    // Without the relay or the opponent there is nobody to negotiate with; the client's hello after its re-join triggers it.
    if (!socketOpen || !peerPresent) return;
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

  // --- host side

  async function hostSignal(signal: Signal) {
    if (signal.kind === 'hello') return renegotiate(signal.pc, signal.healthy);
    if (!pc || signal.pc !== pcId) return;
    if (signal.kind === 'answer' && signal.n === offerSeq && pc.signalingState === 'have-local-offer') {
      await pc.setRemoteDescription({ type: 'answer', sdp: signal.sdp });
      await restartForTurn();
    } else if (signal.kind === 'ice') {
      await addCandidate(pc, signal.candidate);
    }
  }

  async function renegotiate(peerPc: string | null, peerHealthy: boolean) {
    if (pc && peerPc === pcId && pc.connectionState !== 'closed' && core.channelOpen()) {
      if (peerHealthy && pc.connectionState === 'connected') return restartForTurn();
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
  }

  // --- client side

  function sendHello() {
    sendSignal({ kind: 'hello', pc: pcId, healthy: core.channelOpen() && pc?.connectionState === 'connected' });
  }

  async function clientSignal(signal: Signal) {
    if (signal.kind === 'offer') {
      if (signal.pc !== pcId) {
        // An ICE restart of a connection this page never had (it was reloaded): ask for a fresh one instead.
        if (signal.restart) return sendHello();
        const next = newPc(signal.pc);
        next.ondatachannel = (event) => {
          if (pc === next) core.attach(event.channel, refresh);
        };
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
    clearTimeout(retryTimer);
    window.removeEventListener('online', reconnectNow);
    if (socket) {
      socket.onopen = socket.onmessage = socket.onclose = null;
      socket.close(1000);
      socket = null;
    }
    closePc();
  }
}
