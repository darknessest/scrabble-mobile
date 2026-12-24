# Signaling relay

A Cloudflare Worker with one Durable Object per room. Two devices use it to find each other and swap WebRTC
offers, answers and ICE candidates. Normally game traffic never passes through it: once the data channel is open, the
relay is only needed again to recover a dropped link. When two devices cannot link directly, the relay helps in two steps:
TURN servers if configured (optional, see below), and failing that it carries the game messages itself.

- `GET /health` returns `ok`.
- `GET /room/:code?role=host|client&token=…` upgrades to a WebSocket. `:code` is a room code (`K7Q-XM2` or `K7QXM2`).
  `token` is a per-device secret for that room and role: at least 128 random bits, base64url (22–64 characters of
  `A-Z a-z 0-9 - _`). The app keeps one per device in `localStorage` (`relay-token`), so a reload re-joins with the same token. A missing
  or malformed token gets `403` before the upgrade.
- The first socket of a role binds the role to its token; the binding is kept in the room's storage (it survives hibernation)
  and is deleted when the room expires. A socket with a different token is accepted and closed at once with `4003`, and the
  connected socket stays.
- The host can open the client seat with `{"t":"seat","open":true}` and close it with `false`; the app keeps it open until the
  game starts. While it is open, a client with a different token takes the seat over if no client socket is connected, or if
  the connected one last sent `{"t":"away","away":true}` (its page went to the background; that socket is closed with `4000`).
  That is how a friend moves from the browser to the installed app, which keeps its own storage and so has another token:
  iOS keeps the browser page's socket open in the background. The previous token then gets `4003`. The default is closed,
  the relay ignores `seat` from a client and `away` from a host, and the host role never changes hands.
- One socket per role. A newer socket with the bound token replaces the older one, which is closed with code `4000`.
- The relay forwards `{"t":"signal","data":…}` from one role to the other. It sends each side `{"t":"peer","present":…}`
  when it joins and whenever the other side joins or leaves.
- Fallback, driven by the host's app: if an offer has not connected within 10 s, the host sends `{"t":"turn-request"}`.
  Only the host may ask, only with both players present, once a minute per room. The relay answers
  `{"t":"turn","iceServers":[…]}` to both sockets, or `{"t":"turn-denied"}` (no TURN configured, or the broker refused).
  If the TURN attempt fails too, or was denied, the host switches the link to game frames:
  `{"t":"game","data":"<JSON>"}`, forwarded to the other role like signals, for the rest of that link's life.
- A room that got TURN credentials sends them to a socket that re-joins (before presence) and renews them while both
  players stay (alarm every 4 minutes; new ones with under 6 of their 15 minutes left). The host restarts ICE onto renewed
  credentials when its connection runs through TURN: Cloudflare ends relayed sessions whose credential expired. The first
  game frame ends this: the room drops its credentials and stops renewing.
- While the relay carries a game, both apps send a small signal every 5 seconds, so that each notices a friend who fell silent.
  It keeps the room awake, so it stops once nobody has played for 10 minutes.
- The text message `ping` is answered with `pong` without waking the object (keepalive).
- Limits: text messages only; signals up to 16 KB, game frames up to 256 KB; 100 messages per 10 s per socket. Over a limit,
  the socket is closed (`1009` or `1008`) and the app reconnects.
- A room expires 30 minutes after the last join or leave unless both roles are connected. Remaining sockets are then
  closed with `4001` and the room's storage is deleted. A room with both players and no TURN has no alarm at all, so idle
  rooms cost nothing while they hibernate.
- Upgrades are limited per client IP (`CF-Connecting-IP`): 30 per 60 s, through the `UPGRADE_LIMITER` rate-limiting binding
  in `wrangler.toml` (counted per Cloudflare location). Over the limit: `429`. Without the binding there is no limit.
- Origins come from `ALLOWED_ORIGINS` in `wrangler.toml`: a comma-separated list of exact origins, where a trailing `:*`
  allows any port (`http://localhost:*`). Requests without an allowed `Origin` get `403`.

The Durable Object class is SQLite-backed (`new_sqlite_classes`) and uses the WebSocket hibernation API, so it runs on the
Workers free plan.

## Local development

```sh
cd relay
npm install
npm run dev            # wrangler dev on http://127.0.0.1:8787
npm run typecheck
```

Start the app with `VITE_RELAY_URL=http://127.0.0.1:8787 npm run dev` in the repository root.

Local secrets (only for trying TURN) go in `relay/.dev.vars`, which is git-ignored, one `NAME=value` per line. Never pass
secrets on the command line, where they end up in shell history.

## Deploy

```sh
cd relay
npm install
npx wrangler login     # once per machine
npm run deploy         # wrangler deploy
```

Wrangler prints the Worker URL, for example `https://scrabble-relay.<your-subdomain>.workers.dev`. Check it with
`curl https://scrabble-relay.<your-subdomain>.workers.dev/health`.

Put that URL into `VITE_RELAY_URL` for the app build. `http(s)://` and `ws(s)://` both work; the client switches to the
WebSocket scheme itself. The value is baked in at build time, so the GitHub Pages workflow needs it in its environment
(for example as a repository variable passed to `npm run build`).

If the app is served from another origin, add it to `ALLOWED_ORIGINS` and deploy again.

## TURN (optional)

STUN plus the relay's own fallback already connect every pair of devices that can reach the relay. TURN only makes the
strict-NAT case (symmetric NAT, carrier-grade NAT, some corporate or hotel Wi-Fi) use an encrypted WebRTC path instead of
relay frames. It is off until all four secrets below are set.

### Abuse and cost bounds

Anyone who can open the page can open rooms, so nothing stops a script from requesting TURN credentials. Cloudflare's
spending limits do not cover Realtime TURN ($0.05/GB after 1,000 GB a month, shared with the SFU). The relay bounds it
itself, in `src/turnBroker.ts`, one global Durable Object that alone holds the TURN key:

- **It refuses to issue unless it can measure.** Without all four secrets, or without a usage reading from the last three
  minutes (GraphQL Analytics, dataset `callsTurnUsageAdaptiveGroups`, egress for this key), it issues nothing, and players
  fall back to relay frames.
- **Reactive cutoffs.** While any credential is live it reads usage every minute. Over 5 GB in a UTC day, TURN is off until
  midnight UTC; over 100 GB in a month, until the 1st. Either way it revokes every live credential, including one being minted
  at that moment. A single credential over 200 MB in a day is revoked and its client blocked for a day; a real game uses a
  few MB an hour. Analytics lag the traffic (Cloudflare documents about 30 seconds), so these thresholds stop usage after the
  fact, not before it.
- **Short credentials.** 15 minutes. Cloudflare stops billing at expiry even if a revocation lags, so traffic after a cutoff
  is bounded by what live credentials can carry until they expire.
- **Budgets.** At most 20 live credentials, 100 a day, 6 first grants and 24 renewals per client (IPv4 address or IPv6 /64)
  a day. Requests over a budget are refused before any analytics call, analytics calls are shared, and after a failed
  reading requests are refused for 30 seconds without querying again.

None of this is a hard spending cap: Cloudflare offers none for TURN, its throughput limits apply per allocation, and the
free 1,000 GB is shared with anything else on the account that uses Realtime. The monthly cutoff sits at a tenth of the free
tier to leave room for the reaction time. The likely cost of an attack is that TURN is unavailable to everyone until the
reset; games still connect over relay frames.

Emergency stop: `npx wrangler secret delete TURN_KEY_API_TOKEN` (the broker then issues nothing; live credentials expire
within 15 minutes). Deleting the TURN key in the dashboard is not an immediate cutoff.

### Setup

1. Cloudflare dashboard → Realtime → TURN Server → Create. Use the key only for this relay. Note its key ID and API token.
   On an account that has never used Realtime, this page first asks you to subscribe to the usage-based Realtime plan
   ($0 up front, a payment method on file, overage billed past the free 1,000 GB). The key can be created only after that.
2. Cloudflare dashboard → My Profile → API Tokens → Create a custom token with one permission, Account → Account
   Analytics → Read, for this account only. No IP filter: Workers send from varying addresses.
3. Store the four secrets and deploy:

   ```sh
   cd relay
   npx wrangler secret put TURN_KEY_ID
   npx wrangler secret put TURN_KEY_API_TOKEN
   npx wrangler secret put CF_ACCOUNT_ID        # the 32-character account ID
   npx wrangler secret put CF_ANALYTICS_TOKEN
   npm run deploy
   ```

4. Optional: Billing → Billable Usage → a budget alert, as a human-level signal.

### Secrets and public values

| Value | Lives in | Public? |
| --- | --- | --- |
| `TURN_KEY_ID`, `TURN_KEY_API_TOKEN`, `CF_ACCOUNT_ID`, `CF_ANALYTICS_TOKEN` | Worker secrets | No |
| `ALLOWED_ORIGINS`, rate limits, budgets | `wrangler.toml` and the source | Yes |
| `RELAY_URL` | GitHub repository variable, baked into the app | Yes, by design |

No Cloudflare credential lives in GitHub: deploys are manual, with `wrangler login`.

## Quotas

The relay runs on the Workers Free plan, where hitting a limit causes errors, never charges: past 100,000 Worker requests
a day (account-wide) new connections fail until 00:00 UTC, and Durable Object operations fail past their daily free limits.
A flood can therefore take online pairing down for the rest of the UTC day; games already linked directly, manual pairing
and offline play are unaffected. Rejected requests still count as requests, so no check inside the Worker prevents this.
If the account ever moves to Workers Paid, set the Workers and Durable Objects spending limits (Billing → Spend
Management) first.
