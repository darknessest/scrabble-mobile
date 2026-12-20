// The only holder of the Cloudflare Realtime TURN key: one global Durable Object that issues short-lived TURN credentials
// under fixed budgets and meters what they relay. Anyone who can open a room can ask for credentials, so issuance gates
// alone cannot bound cost: the bound comes from measuring egress (what Cloudflare bills) through the GraphQL Analytics API
// and cutting off, plus 15-minute credentials, after which Cloudflare stops billing even if revocation lags.
//
// Fails closed: without all four secrets, or without a usage reading from the last few minutes, it issues nothing, and
// rooms then carry the game over the relay socket instead (see Room in index.ts).

import { DurableObject } from 'cloudflare:workers';

export interface BrokerEnv {
  /** Realtime TURN key ID and its API token: minting and revoking. */
  TURN_KEY_ID?: string;
  TURN_KEY_API_TOKEN?: string;
  /** Account ID and an API token with only Account Analytics Read on that account: metering. */
  CF_ACCOUNT_ID?: string;
  CF_ANALYTICS_TOKEN?: string;
}

export interface IceServer {
  urls: string | string[];
  username?: string;
  credential?: string;
}

export type Grant =
  | { ok: true; iceServers: IceServer[]; expiresAt: number }
  | { ok: false; reason: 'unavailable' | 'off' | 'unmetered' | 'busy' | 'limit' };

const TURN_API = 'https://rtc.live.cloudflare.com/v1/turn/keys';
const GRAPHQL_API = 'https://api.cloudflare.com/client/v4/graphql';

export const TURN_TTL_S = 15 * 60;
const MAX_OUTSTANDING = 20; // unexpired, unrevoked credentials at any moment
const DAILY_ISSUE = 100; // credentials per UTC day, rotations included
const IP_DAILY_ISSUE = 6; // first-time grants per client key (IPv4 or IPv6 /64) per UTC day
const CLIENT_DAILY_RENEWALS = 24; // renewals per client key per UTC day: about 6 hours of relayed play
const METER_MS = 60_000; // usage check interval while any credential is live
const READING_MAX_AGE_MS = 3 * 60_000; // older than this, issuing waits for a fresh reading
const METER_BACKOFF_MS = 30_000; // after a failed reading, requests are refused without querying again
const DAY_EGRESS_CAP = 5e9; // bytes; over it, TURN is off until 00:00 UTC
const MONTH_EGRESS_CAP = 100e9; // bytes; over it, TURN is off until the 1st (Cloudflare's free tier is 1,000 GB)
const CREDENTIAL_EGRESS_CAP = 200e6; // bytes per credential per day; a relayed game uses a few MB an hour
const BLOCK_MS = 24 * 3600_000;
const REQUEST_TIMEOUT_MS = 5000;

interface Reading {
  at: number;
  dayBytes: number;
  monthBytes: number;
}

interface Breaker {
  until: number;
  reason: string;
}

interface DayCount {
  day: string;
  issued: number;
  perKey: Record<string, number>;
  renewals: Record<string, number>;
}

export function turnConfigured(env: BrokerEnv): boolean {
  return Boolean(env.TURN_KEY_ID && env.TURN_KEY_API_TOKEN && env.CF_ACCOUNT_ID && env.CF_ANALYTICS_TOKEN);
}

export class TurnBroker extends DurableObject<BrokerEnv> {
  /** Grants between their budget check and their row insert, so concurrent requests cannot overshoot MAX_OUTSTANDING. */
  private pending = 0;
  private metering: Promise<void> | null = null;
  private meterFailedAt = 0;

  constructor(ctx: DurableObjectState, env: BrokerEnv) {
    super(ctx, env);
    ctx.storage.sql.exec(
      'CREATE TABLE IF NOT EXISTS creds (username TEXT PRIMARY KEY, client TEXT NOT NULL, expires_at INTEGER NOT NULL, revoked INTEGER NOT NULL DEFAULT 0)',
    );
  }

  /** `client` is the requester's IPv4 address or IPv6 /64. Renewals for a running game have their own per-client budget. */
  async issue(client: string, rotation: boolean): Promise<Grant> {
    if (!turnConfigured(this.env)) return { ok: false, reason: 'unavailable' };
    if (this.tripped()) return { ok: false, reason: 'off' };
    // Cheap checks first, so a request that would be refused anyway costs no analytics call.
    const refused = this.refusal(client, rotation);
    if (refused) return refused;
    if (!(await this.freshReading())) return { ok: false, reason: 'unmetered' };
    if (this.tripped()) return { ok: false, reason: 'off' };
    const refusedNow = this.refusal(client, rotation); // again: other requests ran during the await
    if (refusedNow) return refusedNow;
    // Spend the budget before the request, so a failed or concurrent mint cannot be retried past it.
    const count = this.dayCount(Date.now());
    count.issued += 1;
    const perClient = rotation ? count.renewals : count.perKey;
    perClient[client] = (perClient[client] ?? 0) + 1;
    this.ctx.storage.kv.put('day', count);
    this.pending += 1;
    try {
      const iceServers = await this.mint();
      const username = iceServers.find((server) => server.username)?.username;
      if (!username) throw new Error('no TURN username in the response');
      const expiresAt = Date.now() + TURN_TTL_S * 1000;
      this.ctx.storage.sql.exec(
        'INSERT OR REPLACE INTO creds (username, client, expires_at, revoked) VALUES (?, ?, ?, 0)',
        username,
        client,
        expiresAt,
      );
      // The breaker may have tripped, or this client been blocked, while Cloudflare minted: their revocation could not see
      // this credential yet, so it goes now and is never handed out.
      if (this.tripped() || this.isBlocked(client, Date.now())) {
        await this.revoke(username);
        return { ok: false, reason: this.tripped() ? 'off' : 'limit' };
      }
      if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(Date.now() + METER_MS);
      return { ok: true, iceServers, expiresAt };
    } catch (err) {
      console.error(`TURN mint: ${String(err)}`);
      return { ok: false, reason: 'unavailable' };
    } finally {
      this.pending -= 1;
    }
  }

  /** Meters every METER_MS while any credential is live; nothing runs while TURN is unused. */
  async alarm() {
    try {
      await this.meterOnce();
    } catch (err) {
      console.error(`TURN meter: ${String(err)}`);
    }
    const now = Date.now();
    // Keep a day of history: per-credential usage is summed per UTC day.
    this.ctx.storage.sql.exec('DELETE FROM creds WHERE expires_at < ?', now - BLOCK_MS);
    if (this.outstanding() > 0) await this.ctx.storage.setAlarm(now + METER_MS);
  }

  /** The budget a new credential would break, if any. */
  private refusal(client: string, rotation: boolean): Grant | null {
    if (this.outstanding() + this.pending >= MAX_OUTSTANDING) return { ok: false, reason: 'busy' };
    const now = Date.now();
    const count = this.dayCount(now);
    if (count.issued >= DAILY_ISSUE || this.isBlocked(client, now)) return { ok: false, reason: 'limit' };
    const used = (rotation ? count.renewals : count.perKey)[client] ?? 0;
    if (used >= (rotation ? CLIENT_DAILY_RENEWALS : IP_DAILY_ISSUE)) return { ok: false, reason: 'limit' };
    return null;
  }

  private isBlocked(client: string, now: number): boolean {
    return (this.ctx.storage.kv.get<Record<string, number>>('blocked')?.[client] ?? 0) > now;
  }

  /** True with a reading younger than READING_MAX_AGE_MS, taking one if needed; false within METER_BACKOFF_MS of a failure. */
  private async freshReading(): Promise<boolean> {
    // A failed check counts even when an older reading is still fresh: usage may be rising unseen.
    if (Date.now() - this.meterFailedAt < METER_BACKOFF_MS) return false;
    const reading = this.ctx.storage.kv.get<Reading>('reading');
    if (reading && Date.now() - reading.at <= READING_MAX_AGE_MS) return true;
    try {
      await this.meterOnce();
      return true;
    } catch (err) {
      console.error(`TURN meter: ${String(err)}`);
      return false;
    }
  }

  /** One analytics query at a time, shared by every request and the alarm waiting for it. */
  private meterOnce(): Promise<void> {
    this.metering ??= this.meter()
      .catch((err: unknown) => {
        this.meterFailedAt = Date.now();
        throw err;
      })
      .finally(() => {
        this.metering = null;
      });
    return this.metering;
  }

  private tripped(): boolean {
    const breaker = this.ctx.storage.kv.get<Breaker>('breaker');
    return breaker !== undefined && Date.now() < breaker.until;
  }

  private outstanding(): number {
    const row = this.ctx.storage.sql
      .exec<{ n: number }>('SELECT COUNT(*) AS n FROM creds WHERE expires_at > ? AND revoked = 0', Date.now())
      .one();
    return row.n;
  }

  private dayCount(now: number): DayCount {
    const day = utcDay(now);
    const stored = this.ctx.storage.kv.get<DayCount>('day');
    return stored?.day === day ? { ...stored, renewals: stored.renewals ?? {} } : { day, issued: 0, perKey: {}, renewals: {} };
  }

  private async mint(): Promise<IceServer[]> {
    const response = await fetch(`${TURN_API}/${this.env.TURN_KEY_ID}/credentials/generate-ice-servers`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.env.TURN_KEY_API_TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ttl: TURN_TTL_S }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const { iceServers } = await response.json<{ iceServers?: IceServer[] }>();
    if (!Array.isArray(iceServers)) throw new Error('no iceServers in the response');
    const servers = iceServers.flatMap(withoutPort53);
    if (servers.length === 0) throw new Error('no usable iceServers in the response');
    return servers;
  }

  /** Reads this key's egress for today and the month, and per username for today; trips or revokes over the caps. */
  private async meter() {
    const { CF_ACCOUNT_ID: account, TURN_KEY_ID: key } = this.env;
    if (!/^[0-9a-f]{32}$/i.test(account ?? '') || !/^[0-9a-z]+$/i.test(key ?? '')) throw new Error('malformed account or key ID');
    const now = Date.now();
    const today = utcDay(now);
    const range = (from: string) => `filter: {keyId: "${key}", date_geq: "${from}", date_leq: "${today}"}`;
    const query = `{ viewer { accounts(filter: {accountTag: "${account}"}) {
      month: callsTurnUsageAdaptiveGroups(limit: 1, ${range(today.slice(0, 8) + '01')}) { sum { egressBytes } }
      today: callsTurnUsageAdaptiveGroups(limit: 1, ${range(today)}) { sum { egressBytes } }
      users: callsTurnUsageAdaptiveGroups(limit: 50, orderBy: [sum_egressBytes_DESC], ${range(today)}) { dimensions { username } sum { egressBytes } }
    } } }`;
    const response = await fetch(GRAPHQL_API, {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.env.CF_ANALYTICS_TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ query }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`GraphQL HTTP ${response.status}`);
    const body = await response.json<UsageResponse>();
    const usage = body.data?.viewer?.accounts?.[0];
    if (body.errors?.length || !usage) throw new Error(`GraphQL: ${JSON.stringify(body.errors ?? 'no account data')}`);
    const egress = (groups: UsageGroup[] | undefined) => groups?.[0]?.sum?.egressBytes ?? 0;
    const reading = { at: now, dayBytes: egress(usage.today), monthBytes: egress(usage.month) };
    this.ctx.storage.kv.put('reading', reading);
    if (reading.monthBytes > MONTH_EGRESS_CAP) return this.trip(Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth() + 1), 'monthly egress cap');
    if (reading.dayBytes > DAY_EGRESS_CAP) return this.trip(Date.parse(today) + 24 * 3600_000, 'daily egress cap');
    for (const group of usage.users ?? []) {
      const username = group.dimensions?.username;
      if (!username || (group.sum?.egressBytes ?? 0) <= CREDENTIAL_EGRESS_CAP) continue;
      const row = this.ctx.storage.sql
        .exec<{ client: string; revoked: number; expires_at: number }>(
          'SELECT client, revoked, expires_at FROM creds WHERE username = ?',
          username,
        )
        .toArray()[0];
      if (!row) continue;
      const blocked = this.ctx.storage.kv.get<Record<string, number>>('blocked') ?? {};
      for (const [client, until] of Object.entries(blocked)) if (until <= now) delete blocked[client];
      if ((blocked[row.client] ?? 0) <= now) {
        blocked[row.client] = now + BLOCK_MS;
        this.ctx.storage.kv.put('blocked', blocked);
        console.error('TURN: a credential went over the per-credential cap; its client is blocked for a day');
      }
      if (!row.revoked && row.expires_at > now) await this.revoke(username);
    }
  }

  /** Stops issuing until `until` and revokes every live credential. Billing also stops at each one's expiry, at most TURN_TTL_S later. */
  private async trip(until: number, reason: string) {
    this.ctx.storage.kv.put('breaker', { until, reason });
    console.error(`TURN breaker tripped (${reason}) until ${new Date(until).toISOString()}`);
    const live = this.ctx.storage.sql
      .exec<{ username: string }>('SELECT username FROM creds WHERE expires_at > ? AND revoked = 0', Date.now())
      .toArray();
    for (const { username } of live) await this.revoke(username);
  }

  /** Marks the credential revoked once Cloudflare confirms (or no longer knows it); otherwise the next check retries. */
  private async revoke(username: string) {
    try {
      const response = await fetch(
        `${TURN_API}/${this.env.TURN_KEY_ID}/credentials/${encodeURIComponent(username)}/revoke`,
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${this.env.TURN_KEY_API_TOKEN}` },
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        },
      );
      if (!response.ok && response.status !== 404) throw new Error(`HTTP ${response.status}`);
      this.ctx.storage.sql.exec('UPDATE creds SET revoked = 1 WHERE username = ?', username);
    } catch (err) {
      console.error(`TURN revoke: ${String(err)}`);
    }
  }
}

interface UsageGroup {
  dimensions?: { username?: string };
  sum?: { egressBytes?: number };
}

interface UsageResponse {
  data?: { viewer?: { accounts?: { month?: UsageGroup[]; today?: UsageGroup[]; users?: UsageGroup[] }[] } };
  errors?: unknown[];
}

function utcDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/** Browsers refuse port 53, so such URLs only cost a timeout. */
function withoutPort53(server: IceServer): IceServer[] {
  const urls = (Array.isArray(server.urls) ? server.urls : [server.urls]).filter((url) => !/:53(\?|$)/.test(url));
  return urls.length ? [{ ...server, urls }] : [];
}
