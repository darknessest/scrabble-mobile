# Signaling relay

A Cloudflare Worker with one Durable Object per room. Two devices use it to find each other and swap WebRTC
offers, answers and ICE candidates. Game traffic never passes through it: once the data channel is open, the relay is only
needed again to recover a dropped link.

- `GET /health` returns `ok`.
- `GET /room/:code?role=host|client&token=…` upgrades to a WebSocket. `:code` is a room code (`K7Q-XM2` or `K7QXM2`).
  `token` is a per-device secret for that room and role: at least 128 random bits, base64url (22–64 characters of
  `A-Z a-z 0-9 - _`). The app keeps one per device in `localStorage` (`relay-token`), so a reload re-joins with the same token. A missing
  or malformed token gets `403` before the upgrade.
- The first socket of a role binds the role to its token; the binding is kept in the room's storage (it survives hibernation)
  and is deleted when the room expires. A socket with a different token is accepted and closed at once with `4003`, and the
  connected socket stays.
- One socket per role. A newer socket with the bound token replaces the older one, which is closed with code `4000`.
- The relay forwards `{"t":"signal","data":…}` from one role to the other. It sends each side `{"t":"peer","present":…}`
  when it joins and whenever the other side joins or leaves.
- With a TURN key configured (see below), the relay sends each socket `{"t":"turn","iceServers":[…]}` right after it joins,
  before any presence notice. The app uses those servers for its WebRTC connections. Both roles get the room's cached
  credentials; a room mints new ones when less than an hour is left of their 4-hour lifetime, on a join or on the half-hourly
  alarm while both players are connected, and sends them to both sockets. Cloudflare ends relayed sessions whose credential
  has expired, so the host restarts ICE onto the new credentials when its connection runs through TURN. If minting fails, the
  join goes on without them (STUN only).
- The text message `ping` is answered with `pong` without waking the object (keepalive).
- Limits: text messages only, 16 KB each, 60 messages per 10 s per socket. Over the limit, the socket is closed (`1009` or
  `1008`).
- A room expires 30 minutes after the last join or leave unless both roles are connected. Remaining sockets are then
  closed with `4001` and the room's storage is deleted.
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

STUN is enough for most networks. Two devices both behind strict NATs (symmetric NAT, carrier-grade NAT, some corporate
or hotel Wi-Fi) need a TURN server to reach each other. The relay can hand out short-lived credentials for
[Cloudflare Realtime TURN](https://developers.cloudflare.com/realtime/turn/):

1. Create a TURN key in the Cloudflare dashboard (Realtime → TURN Server → Create). It shows a key ID and an API token.
2. Store both as Worker secrets and deploy:

   ```sh
   cd relay
   npx wrangler secret put TURN_KEY_ID
   npx wrangler secret put TURN_KEY_API_TOKEN
   ```

Without the secrets the relay sends no TURN servers and nothing else changes. TURN costs $0.05 per GB relayed after the first
1,000 GB each month. Only connections that cannot go direct are relayed, and a game sends a few kilobytes per move. Anyone who can
open a room can get credentials, so the exposure to misuse is what the account's usage allows; check TURN usage in the
dashboard now and then.

For local development, pass them with `npx wrangler dev --var TURN_KEY_ID:… --var TURN_KEY_API_TOKEN:…`.
