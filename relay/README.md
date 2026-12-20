# Signaling relay

A Cloudflare Worker with one Durable Object per room. Two devices use it to find each other and swap WebRTC
offers, answers and ICE candidates. Game traffic never passes through it: once the data channel is open, the relay is only
needed again to recover a dropped link.

- `GET /health` returns `ok`.
- `GET /room/:code?role=host|client&token=…` upgrades to a WebSocket. `:code` is a room code (`K7Q-XM2` or `K7QXM2`).
  `token` is a per-device secret for that room and role: at least 128 random bits, base64url (22–64 characters of
  `A-Z a-z 0-9 - _`). The app keeps it in `localStorage` (`relay-tokens`), so a reload re-joins with the same token. A missing
  or malformed token gets `403` before the upgrade.
- The first socket of a role binds the role to its token; the binding is kept in the room's storage (it survives hibernation)
  and is deleted when the room expires. A socket with a different token is accepted and closed at once with `4003`, and the
  connected socket stays.
- One socket per role. A newer socket with the bound token replaces the older one, which is closed with code `4000`.
- The relay forwards `{"t":"signal","data":…}` from one role to the other. It sends each side `{"t":"peer","present":…}`
  when it joins and whenever the other side joins or leaves.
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
