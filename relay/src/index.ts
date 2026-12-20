// Signaling relay for the two-player game. Each room is one Durable Object holding at most one socket per role. The first
// socket of a role binds that role to its device token; later sockets of the role are let in only with the same token.
// It forwards {t:'signal'} envelopes to the other role and announces presence with {t:'peer', present}. Game traffic never
// passes through here: once the WebRTC data channel is open, the relay is only needed again to recover a dropped link.
// With a Cloudflare Realtime TURN key configured, each room also hands its sockets short-lived TURN credentials
// ({t:'turn', iceServers}) before any presence notice, and rotates them while both players stay connected.

import { DurableObject } from 'cloudflare:workers';

interface Env {
  ROOMS: DurableObjectNamespace<Room>;
  /** Comma list of exact origins; a trailing ':*' allows any port, e.g. 'http://localhost:*'. */
  ALLOWED_ORIGINS: string;
  /** Upgrades per client IP. Absent in local dev without the binding: no limit then. */
  UPGRADE_LIMITER?: RateLimit;
  /** Cloudflare Realtime TURN key (both secrets). Without them, rooms send no TURN credentials and clients use STUN only. */
  TURN_KEY_ID?: string;
  TURN_KEY_API_TOKEN?: string;
}

interface IceServer {
  urls: string | string[];
  username?: string;
  credential?: string;
}

/** Cached per room in storage; deleted with the room. */
interface TurnCredentials {
  iceServers: IceServer[];
  expiresAt: number;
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
// TURN credentials. Cloudflare drops relayed sessions once their credential expires, so rooms rotate them ahead of time:
// the alarm runs every IDLE_MS while both players are connected and re-mints when less than TURN_ROTATE_MS is left.
const TURN_TTL_S = 4 * 3600;
const TURN_ROTATE_MS = 60 * 60_000;
const TURN_MINT_TIMEOUT_MS = 3000;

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

function turnMessage(turn: TurnCredentials): string {
  return JSON.stringify({ t: 'turn', iceServers: turn.iceServers });
}

/** Browsers refuse port 53, so such URLs only cost a timeout. Cloudflare has listed turn:…:53 in the past. */
function withoutPort53(server: IceServer): IceServer[] {
  const urls = (Array.isArray(server.urls) ? server.urls : [server.urls]).filter((url) => !/:53(\?|$)/.test(url));
  return urls.length ? [{ ...server, urls }] : [];
}

function otherRole(role: Role): Role {
  return role === 'host' ? 'client' : 'host';
}

export class Room extends DurableObject<Env> {
  // Per-socket message counts. Lost when the object hibernates, which only happens after a quiet spell anyway.
  private rates = new Map<WebSocket, { since: number; count: number }>();
  // One mint at a time per room, so joins that arrive together get the same credentials.
  private minting: Promise<TurnCredentials | null> | null = null;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Keepalive pings are answered without waking the object.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  async fetch(request: Request): Promise<Response> {
    const params = new URL(request.url).searchParams;
    const role = params.get('role') as Role;
    const token = params.get('token')!;
    if (!this.claim(role, token)) return reject(CLOSE_TAKEN, 'role taken by another device');
    // Hands changed credentials to the sockets already here, too: each side's allocation needs the current ones.
    const turn = await this.refreshTurn();
    // Again after the await: another join or the expiry alarm (which deletes the binding) may have run meanwhile.
    if (!this.claim(role, token)) return reject(CLOSE_TAKEN, 'role taken by another device');
    for (const old of this.ctx.getWebSockets(role)) old.close(CLOSE_REPLACED, 'replaced by a newer connection');
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server, [role]);
    // Before presence: a client says hello on presence and the host negotiates on hello, so both have the servers by then.
    if (turn) server.send(turnMessage(turn));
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
    if (this.sockets('host').length > 0 && this.sockets('client').length > 0) {
      await this.refreshTurn();
      return this.armExpiry();
    }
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

  /** Binds the role to this token if it is unbound. Synchronous SQLite-backed storage, so no other join interleaves. */
  private claim(role: Role, token: string): boolean {
    const bound = this.ctx.storage.kv.get<string>(`token:${role}`);
    if (bound === undefined) this.ctx.storage.kv.put(`token:${role}`, token);
    return bound === undefined || bound === token;
  }

  /** The room's current credentials (see turnCredentials); when they changed, also sends them to every connected socket. */
  private async refreshTurn(): Promise<TurnCredentials | null> {
    const before = this.ctx.storage.kv.get<TurnCredentials>('turn')?.expiresAt;
    const turn = await this.turnCredentials();
    if (turn && turn.expiresAt !== before) {
      [...this.sockets('host'), ...this.sockets('client')].forEach((ws) => ws.send(turnMessage(turn)));
    }
    return turn;
  }

  /** The room's cached credentials while they have TURN_ROTATE_MS left, else freshly minted ones; null without a TURN key or on failure. */
  private turnCredentials(): Promise<TurnCredentials | null> {
    if (!this.env.TURN_KEY_ID || !this.env.TURN_KEY_API_TOKEN) return Promise.resolve(null);
    const cached = this.ctx.storage.kv.get<TurnCredentials>('turn');
    if (cached && cached.expiresAt - Date.now() >= TURN_ROTATE_MS) return Promise.resolve(cached);
    this.minting ??= this.mint(cached).finally(() => {
      this.minting = null;
    });
    return this.minting;
  }

  private async mint(cached: TurnCredentials | undefined): Promise<TurnCredentials | null> {
    const { TURN_KEY_ID, TURN_KEY_API_TOKEN } = this.env;
    try {
      const response = await fetch(
        `https://rtc.live.cloudflare.com/v1/turn/keys/${TURN_KEY_ID}/credentials/generate-ice-servers`,
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${TURN_KEY_API_TOKEN}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ ttl: TURN_TTL_S }),
          signal: AbortSignal.timeout(TURN_MINT_TIMEOUT_MS),
        },
      );
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const { iceServers } = await response.json<{ iceServers?: IceServer[] }>();
      if (!Array.isArray(iceServers) || iceServers.length === 0) throw new Error('no iceServers in the response');
      const fresh = { iceServers: iceServers.flatMap(withoutPort53), expiresAt: Date.now() + TURN_TTL_S * 1000 };
      this.ctx.storage.kv.put('turn', fresh);
      return fresh;
    } catch (err) {
      console.error(`TURN credentials: ${String(err)}`);
      // Joining goes on without them; an older credential still valid for a while beats none.
      return cached && cached.expiresAt > Date.now() ? cached : null;
    }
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
