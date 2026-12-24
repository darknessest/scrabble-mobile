// Signaling relay for the two-player game. Each room is one Durable Object holding at most one socket per role. The first
// socket of a role binds that role to its device token; later sockets of the role are let in only with the same token.
// The host may open the client seat ({t:'seat', open}): another device can then take it while no client is there, or while the
// one there says its page is in the background ({t:'away', away}).
// It forwards {t:'signal'} envelopes (WebRTC negotiation) to the other role and announces presence with {t:'peer', present}.
//
// Normally game traffic never passes through here. When two devices cannot link directly, the host escalates:
// - {t:'turn-request'}: if TURN is configured (see turnBroker.ts), the room gets credentials from the broker and sends
//   {t:'turn', iceServers} to both sockets, re-sends them to a socket that re-joins, and rotates them while both stay;
//   otherwise it answers {t:'turn-denied'}.
// - {t:'game', data}: the game's own messages, forwarded to the other role like signals. The fallback when neither
//   a direct nor a TURN path works; it needs nothing but this socket.

import { DurableObject } from 'cloudflare:workers';
import { TurnBroker, turnConfigured, type BrokerEnv, type IceServer } from './turnBroker';

export { TurnBroker };

interface Env extends BrokerEnv {
  ROOMS: DurableObjectNamespace<Room>;
  TURN_BROKER: DurableObjectNamespace<TurnBroker>;
  /** Comma list of exact origins; a trailing ':*' allows any port, e.g. 'http://localhost:*'. */
  ALLOWED_ORIGINS: string;
  /** Upgrades per client IP. Absent in local dev without the binding: no limit then. */
  UPGRADE_LIMITER?: RateLimit;
}

/** The room's current TURN credentials; deleted with the room. */
interface TurnCredentials {
  iceServers: IceServer[];
  expiresAt: number;
}

interface SocketInfo {
  /** IPv4 address or IPv6 /64 of the device: the broker's per-client budget. */
  client: string;
  /** Client: its page is in the background. iOS keeps such a page's socket open, so a closed socket alone does not tell. */
  away?: boolean;
}

type Role = 'host' | 'client';

const ROOM_PATH = /^\/room\/([0-9A-HJKMNP-TV-Z]{3})-?([0-9A-HJKMNP-TV-Z]{3})$/;
const TOKEN = /^[A-Za-z0-9_-]{22,64}$/; // base64url, at least 128 bits
const MAX_SIGNAL_BYTES = 16 * 1024;
const MAX_GAME_BYTES = 256 * 1024; // a full game state late in a game, with room to spare
const RATE_WINDOW_MS = 10_000;
const RATE_MAX_MESSAGES = 100;
const IDLE_MS = 30 * 60_000;
const TURN_REQUEST_GAP_MS = 60_000; // per room
const TURN_CHECK_MS = 4 * 60_000; // rotation check while both players use TURN
const TURN_ROTATE_MS = 6 * 60_000; // re-issue with less than this left (credentials live TURN_TTL_S)
const CLOSE_REPLACED = 4000;
const CLOSE_EXPIRED = 4001;
const CLOSE_TAKEN = 4003;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/health') return new Response('ok');
    const match = ROOM_PATH.exec(url.pathname);
    const role = url.searchParams.get('role');
    if (!match || (role !== 'host' && role !== 'client')) return new Response('Not found', { status: 404 });
    if (request.headers.get('Upgrade') !== 'websocket') return new Response('Expected a WebSocket', { status: 426 });
    if (!originAllowed(request.headers.get('Origin'), env.ALLOWED_ORIGINS)) return new Response('Origin not allowed', { status: 403 });
    if (!TOKEN.test(url.searchParams.get('token') ?? '')) return new Response('Missing or malformed token', { status: 403 });
    if (env.UPGRADE_LIMITER && !(await env.UPGRADE_LIMITER.limit({ key: clientKey(request) })).success) {
      return new Response('Too many connections', { status: 429 });
    }
    return env.ROOMS.get(env.ROOMS.idFromName(match[1] + match[2])).fetch(request);
  },
} satisfies ExportedHandler<Env>;

/** The client's IPv4 address, or its IPv6 /64: one subscriber usually holds a whole /64, so single addresses are free to rotate. */
function clientKey(request: Request): string {
  const ip = request.headers.get('CF-Connecting-IP') ?? 'unknown';
  if (!ip.includes(':')) return ip;
  const [head, tail = ''] = ip.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const groups = ip.includes('::') ? [...left, ...Array(8 - left.length - right.length).fill('0'), ...right] : left;
  return `${groups.slice(0, 4).map((g) => g.toLowerCase().replace(/^0+(?=.)/, '')).join(':')}::/64`;
}

function originAllowed(origin: string | null, allowList: string): boolean {
  if (!origin) return false;
  return allowList.split(',').some((entry) => {
    const allowed = entry.trim();
    if (!allowed.endsWith(':*')) return origin === allowed;
    const prefix = allowed.slice(0, -1);
    return origin.startsWith(prefix) && /^\d+$/.test(origin.slice(prefix.length));
  });
}

function presence(present: boolean): string {
  return JSON.stringify({ t: 'peer', present });
}

/** Accepts and closes at once, so the browser sees the close code (a refused upgrade only shows up as 1006). */
function reject(code: number, reason: string): Response {
  const [client, server] = Object.values(new WebSocketPair());
  server.accept();
  server.close(code, reason);
  return new Response(null, { status: 101, webSocket: client });
}

function turnMessage(turn: TurnCredentials): string {
  return JSON.stringify({ t: 'turn', iceServers: turn.iceServers });
}

function otherRole(role: Role): Role {
  return role === 'host' ? 'client' : 'host';
}

export class Room extends DurableObject<Env> {
  // Per-socket message counts. Lost when the object hibernates, which only happens after a quiet spell anyway.
  private rates = new Map<WebSocket, { since: number; count: number }>();
  /** When the last game frame passed. In memory: it only has to outlive a broker call, which keeps the object awake. */
  private framesAt = 0;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Keepalive pings are answered without waking the object.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  async fetch(request: Request): Promise<Response> {
    const params = new URL(request.url).searchParams;
    const role = params.get('role') as Role;
    // Synchronous SQLite-backed storage: check-and-bind cannot interleave with another join. deleteAll() on expiry unbinds.
    const token = params.get('token')!;
    const bound = this.ctx.storage.kv.get<string>(`token:${role}`);
    if (bound === undefined) this.ctx.storage.kv.put(`token:${role}`, token);
    else if (bound !== token) {
      if (role === 'host' || !this.seatFree()) return reject(CLOSE_TAKEN, 'role taken by another device');
      this.ctx.storage.kv.put('token:client', token);
    }
    const replacing = this.sockets(role).length > 0;
    for (const old of this.ctx.getWebSockets(role)) old.close(CLOSE_REPLACED, 'replaced by a newer connection');
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server, [role]);
    server.serializeAttachment({ client: clientKey(request) } satisfies SocketInfo);
    // Before presence: a re-joining device needs the room's TURN servers before it negotiates again.
    const turn = this.turn();
    if (turn) server.send(turnMessage(turn));
    const others = this.sockets(otherRole(role));
    server.send(presence(others.length > 0));
    // A replaced socket is a new device page: the other side starts over with it (e.g. its relay-frames handshake).
    if (replacing) others.forEach((ws) => ws.send(presence(false)));
    others.forEach((ws) => ws.send(presence(true)));
    await this.touch();
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer) {
    if (typeof message !== 'string') return ws.close(1003, 'text only');
    const bytes = new TextEncoder().encode(message).byteLength;
    if (bytes > MAX_GAME_BYTES) return ws.close(1009, 'message too big');
    if (!this.withinRate(ws)) return ws.close(1008, 'too many messages');
    let envelope: { t?: unknown; data?: unknown; open?: unknown; away?: unknown } | null = null;
    try {
      envelope = JSON.parse(message);
    } catch {
      return;
    }
    const role = this.roleOf(ws);
    if (envelope?.t === 'signal') {
      if (bytes > MAX_SIGNAL_BYTES) return ws.close(1009, 'message too big');
      this.forward(role, JSON.stringify({ t: 'signal', data: envelope.data }));
    } else if (envelope?.t === 'game' && typeof envelope.data === 'string') {
      // Game frames mean the link gave up on WebRTC for good: stop renewing TURN credentials nobody uses.
      this.framesAt = Date.now();
      if (this.ctx.storage.kv.get('turn') !== undefined) {
        this.ctx.storage.kv.delete('turn');
        await this.schedule();
      }
      this.forward(role, JSON.stringify({ t: 'game', data: envelope.data }));
    } else if (envelope?.t === 'turn-request' && role === 'host') {
      await this.grantTurn(ws);
    } else if (envelope?.t === 'seat' && typeof envelope.open === 'boolean' && role === 'host') {
      this.ctx.storage.kv.put('seatOpen', envelope.open);
    } else if (envelope?.t === 'away' && typeof envelope.away === 'boolean' && role === 'client') {
      ws.serializeAttachment({ ...this.infoOf(ws), away: envelope.away } satisfies SocketInfo);
    }
  }

  async webSocketClose(ws: WebSocket) {
    // Complete the closing handshake; otherwise the browser reports the close only after its own ~10 s timeout.
    ws.close();
    await this.leave(ws);
  }

  async webSocketError(ws: WebSocket) {
    await this.leave(ws);
  }

  /**
   * With both players here: rotates TURN credentials when they run low (only rooms that use TURN have an alarm then).
   * Otherwise it fires IDLE_MS after the last join or leave, and closes and wipes the room.
   */
  async alarm() {
    if (!this.bothHere()) {
      const activeAt = this.ctx.storage.kv.get<number>('activeAt') ?? 0;
      if (Date.now() < activeAt + IDLE_MS) return this.schedule();
      this.ctx.getWebSockets().forEach((ws) => ws.close(CLOSE_EXPIRED, 'room expired'));
      return this.ctx.storage.deleteAll();
    }
    const turn = this.turn();
    if (turn && turn.expiresAt - Date.now() < TURN_ROTATE_MS) {
      const host = this.sockets('host')[0];
      const askedAt = Date.now();
      const grant = await this.broker().issue(this.infoOf(host).client, true);
      if (this.framesAt >= askedAt) return this.schedule(); // the game moved to frames meanwhile
      if (grant.ok) this.useTurn({ iceServers: grant.iceServers, expiresAt: grant.expiresAt });
      // Refused (budget, breaker): the link drops when the credentials expire, and the host falls back to game frames.
      else this.ctx.storage.kv.delete('turn');
    }
    await this.schedule();
  }

  private async leave(ws: WebSocket) {
    this.rates.delete(ws);
    const role = this.roleOf(ws);
    // A socket replaced by a newer one of the same role is not a departure.
    if (this.sockets(role, ws).length === 0) this.forward(role, presence(false));
    await this.touch();
  }

  /** Host asked for TURN: once per TURN_REQUEST_GAP_MS per room, with both players here. */
  private async grantTurn(ws: WebSocket) {
    const now = Date.now();
    const askedAt = this.ctx.storage.kv.get<number>('turnAskedAt') ?? 0;
    if (!turnConfigured(this.env) || !this.bothHere() || now - askedAt < TURN_REQUEST_GAP_MS) {
      return ws.send(JSON.stringify({ t: 'turn-denied' }));
    }
    this.ctx.storage.kv.put('turnAskedAt', now);
    const grant = await this.broker().issue(this.infoOf(ws).client, false);
    if (this.framesAt >= now) return; // the game moved to frames meanwhile; the credential expires unused
    if (!grant.ok) return ws.send(JSON.stringify({ t: 'turn-denied', reason: grant.reason }));
    this.useTurn({ iceServers: grant.iceServers, expiresAt: grant.expiresAt });
    await this.schedule();
  }

  private useTurn(turn: TurnCredentials) {
    this.ctx.storage.kv.put('turn', turn);
    const message = turnMessage(turn);
    [...this.sockets('host'), ...this.sockets('client')].forEach((ws) => ws.send(message));
  }

  /** The room's TURN credentials while they are valid. */
  private turn(): TurnCredentials | null {
    const turn = this.ctx.storage.kv.get<TurnCredentials>('turn');
    return turn && turn.expiresAt > Date.now() ? turn : null;
  }

  private broker() {
    return this.env.TURN_BROKER.get(this.env.TURN_BROKER.idFromName('global'));
  }

  /** A join or leave: restarts the idle countdown. */
  private touch() {
    this.ctx.storage.kv.put('activeAt', Date.now());
    return this.schedule();
  }

  /** Both here: an alarm only for TURN rotation. Otherwise the idle expiry. */
  private async schedule() {
    if (!this.bothHere()) {
      const activeAt = this.ctx.storage.kv.get<number>('activeAt') ?? Date.now();
      return this.ctx.storage.setAlarm(activeAt + IDLE_MS);
    }
    if (this.turn()) return this.ctx.storage.setAlarm(Date.now() + TURN_CHECK_MS);
    return this.ctx.storage.deleteAlarm();
  }

  /** Another device may take the client seat: the host left it open (never by default) and nobody is sitting there now. */
  private seatFree(): boolean {
    return this.ctx.storage.kv.get<boolean>('seatOpen') === true && this.sockets('client').every((ws) => this.infoOf(ws).away);
  }

  private bothHere(): boolean {
    return this.sockets('host').length > 0 && this.sockets('client').length > 0;
  }

  private forward(from: Role, message: string) {
    this.sockets(otherRole(from)).forEach((peer) => peer.send(message));
  }

  private sockets(role: Role, except?: WebSocket): WebSocket[] {
    return this.ctx.getWebSockets(role).filter((ws) => ws !== except && ws.readyState === WebSocket.OPEN);
  }

  private roleOf(ws: WebSocket): Role {
    return this.ctx.getTags(ws)[0] as Role;
  }

  private infoOf(ws: WebSocket): SocketInfo {
    return (ws.deserializeAttachment() as SocketInfo | null) ?? { client: 'unknown' };
  }

  private withinRate(ws: WebSocket): boolean {
    const now = Date.now();
    const rate = this.rates.get(ws);
    if (!rate || now - rate.since > RATE_WINDOW_MS) {
      this.rates.set(ws, { since: now, count: 1 });
      return true;
    }
    rate.count += 1;
    return rate.count <= RATE_MAX_MESSAGES;
  }
}
