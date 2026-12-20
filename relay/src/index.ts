// Signaling relay for the two-player game. Each room is one Durable Object holding at most one socket per role. The first
// socket of a role binds that role to its device token; later sockets of the role are let in only with the same token.
// It forwards {t:'signal'} envelopes to the other role and announces presence with {t:'peer', present}. Game traffic never
// passes through here: once the WebRTC data channel is open, the relay is only needed again to recover a dropped link.

import { DurableObject } from 'cloudflare:workers';

interface Env {
  ROOMS: DurableObjectNamespace<Room>;
  /** Comma list of exact origins; a trailing ':*' allows any port, e.g. 'http://localhost:*'. */
  ALLOWED_ORIGINS: string;
  /** Upgrades per client IP. Absent in local dev without the binding: no limit then. */
  UPGRADE_LIMITER?: RateLimit;
}

type Role = 'host' | 'client';

const ROOM_PATH = /^\/room\/([0-9A-HJKMNP-TV-Z]{3})-?([0-9A-HJKMNP-TV-Z]{3})$/;
const TOKEN = /^[A-Za-z0-9_-]{22,64}$/; // base64url, at least 128 bits
const MAX_MESSAGE_BYTES = 16 * 1024;
const RATE_WINDOW_MS = 10_000;
const RATE_MAX_MESSAGES = 60;
const IDLE_MS = 30 * 60_000;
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
    const ip = request.headers.get('CF-Connecting-IP') ?? 'unknown';
    if (env.UPGRADE_LIMITER && !(await env.UPGRADE_LIMITER.limit({ key: ip })).success) {
      return new Response('Too many connections', { status: 429 });
    }
    return env.ROOMS.get(env.ROOMS.idFromName(match[1] + match[2])).fetch(request);
  },
} satisfies ExportedHandler<Env>;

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

function otherRole(role: Role): Role {
  return role === 'host' ? 'client' : 'host';
}

export class Room extends DurableObject<Env> {
  // Per-socket message counts. Lost when the object hibernates, which only happens after a quiet spell anyway.
  private rates = new Map<WebSocket, { since: number; count: number }>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Keepalive pings are answered without waking the object.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  async fetch(request: Request): Promise<Response> {
    const params = new URL(request.url).searchParams;
    const role = params.get('role') as Role;
    const token = params.get('token')!;
    // Synchronous SQLite-backed storage: check-and-bind cannot interleave with another join. deleteAll() on expiry unbinds.
    const bound = this.ctx.storage.kv.get<string>(`token:${role}`);
    if (bound === undefined) this.ctx.storage.kv.put(`token:${role}`, token);
    else if (bound !== token) return reject(CLOSE_TAKEN, 'role taken by another device');
    for (const old of this.ctx.getWebSockets(role)) old.close(CLOSE_REPLACED, 'replaced by a newer connection');
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server, [role]);
    const others = this.sockets(otherRole(role));
    server.send(presence(others.length > 0));
    others.forEach((ws) => ws.send(presence(true)));
    await this.armExpiry();
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer) {
    if (typeof message !== 'string') return ws.close(1003, 'text only');
    if (new TextEncoder().encode(message).byteLength > MAX_MESSAGE_BYTES) return ws.close(1009, 'message too big');
    if (!this.withinRate(ws)) return ws.close(1008, 'too many messages');
    let envelope: { t?: unknown; data?: unknown } | null = null;
    try {
      envelope = JSON.parse(message);
    } catch {
      return;
    }
    if (envelope?.t !== 'signal') return;
    const forward = JSON.stringify({ t: 'signal', data: envelope.data });
    this.sockets(otherRole(this.roleOf(ws))).forEach((peer) => peer.send(forward));
  }

  async webSocketClose(ws: WebSocket) {
    // Complete the closing handshake; otherwise the browser reports the close only after its own ~10 s timeout.
    ws.close();
    await this.leave(ws);
  }

  async webSocketError(ws: WebSocket) {
    await this.leave(ws);
  }

  /** Fires IDLE_MS after the last join or leave. A room with both players stays; anything else is closed and wiped. */
  async alarm() {
    if (this.sockets('host').length > 0 && this.sockets('client').length > 0) return this.armExpiry();
    this.ctx.getWebSockets().forEach((ws) => ws.close(CLOSE_EXPIRED, 'room expired'));
    await this.ctx.storage.deleteAll();
  }

  private async leave(ws: WebSocket) {
    this.rates.delete(ws);
    const role = this.roleOf(ws);
    // A socket replaced by a newer one of the same role is not a departure.
    if (this.sockets(role, ws).length === 0) this.sockets(otherRole(role)).forEach((peer) => peer.send(presence(false)));
    await this.armExpiry();
  }

  private sockets(role: Role, except?: WebSocket): WebSocket[] {
    return this.ctx.getWebSockets(role).filter((ws) => ws !== except && ws.readyState === WebSocket.OPEN);
  }

  private roleOf(ws: WebSocket): Role {
    return this.ctx.getTags(ws)[0] as Role;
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

  private armExpiry() {
    return this.ctx.storage.setAlarm(Date.now() + IDLE_MS);
  }
}
