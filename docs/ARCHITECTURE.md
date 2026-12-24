# Architecture

Offline-first PWA for the crossword tile game: solo, or two players over WebRTC. Vanilla TypeScript, Vite, no UI framework.

```
src/
  core/        pure rules: types, tiles, board, rules, movegen          (no DOM, no IO)
  workers/     endgame.worker.ts: "can anybody still move?" scan
  dict/        dictionary download, storage, lookup
  storage/     IndexedDB access + game snapshot persistence
  platform/    service-worker client (update flow)
  net/         protocol types, WebRTC link (relay or manual), compact SDP codec, room codes, QR helpers
  app/         app state store, session authority (host/solo), client, timer, persistence glue
  ui/          view: screens, board, rack, sheets, toasts (renders AppState, calls AppActions)
  main.ts      wiring only
relay/         Cloudflare Worker + Durable Object signaling relay (separate package, deployed with wrangler)
```

The contracts are TypeScript files: `src/core/types.ts`, `src/net/protocol.ts`, `src/app/types.ts`. Modules talk only through
the exports listed below.

## Rules (src/core)

- `tiles.ts`: `TILE_SETS: Record<Language, {letter, count, value}[]>` (EN 100 tiles; RU 104 tiles with Ё separate and Ь = 3 points,
  per the standard Russian set), `alphabet(language): string[]`,
  `createBag(language, rng?): Tile[]` (shuffled, unique ids).
- `board.ts`: `BOARD_SIZE = 15`, `CENTER = 7`, `PREMIUMS: (Premium | null)[][]` indexed `[y][x]`, `emptyBoard(): Board`.
- `rules.ts` (pure, synchronous, immutable: inputs are never mutated):
  - `newGame({ sessionId, players, language, rules, rng? }): GameState`. Deals 7 tiles each, `players[0]` starts.
  - `resolvePlacements(rack, placements, language)`: `{ ok: true, tiles: {x, y, tile}[] } | { ok: false, error }`. Looks tiles up by id
    in the rack (letter and value always come from the rack, never the wire). It rejects non-integer or out-of-bounds cells, duplicate
    cells, duplicate tile ids, blanks without a letter in the alphabet, and a letter on a non-blank that differs from the tile's own
    (non-blanks should omit `letter`).
  - `evaluate(board, tiles, words | null, rules): Evaluation`. Geometry: aligned, contiguous (existing tiles may fill gaps), first
    move covers the centre when the board is empty, otherwise touches an existing tile. Words: the main word plus every cross word;
    every word must be at least 2 letters and the main word at least `rules.minWordLength`. Dictionary check of every word when
    `words` is given. Scoring: letter premiums only under new tiles, word premiums multiply per word, CENTER counts as DW, +50 bingo
    for 7 tiles.
  - `applyAction(state, actor, action, words): ApplyResult`. Rejects everything once `state.ended` is set. A move, pass, exchange
    (needs at least 7 tiles in the bag) or timeout (pass) advances the turn and `moveNumber`. The game ends with `out_of_tiles` when
    the mover empties their rack with an empty bag: everyone loses their rack value and the player who went out gains the sum. It
    ends with `scoreless_turns` once `scorelessTurns >= 2 * players.length` (passes, exchanges, timeouts and zero-point moves all
    count; going out still wins), and everyone loses their rack value. End adjustments are applied exactly once, inside this
    function.
  - `endNoMoves(state): GameState`: end with `no_moves` (the host calls it after the worker reports that nobody can move); same
    adjustment as scoreless.
  - `toView(state, viewer): GameView`: redacts the bag (count only) and every other rack (count only).
- `movegen.ts`: `buildTrie(words, alphabet): Trie` (compact typed arrays), `hasAnyMove(board, rack, trie, alphabet, rules): boolean`.
  Same rules as `evaluate` (min length on the main word only, cross words of at least 2), blanks as wildcards. One row search, run on
  the board and on its transpose.
- `src/workers/endgame.worker.ts` plus `src/app/endgame.ts`: `checkStuck(state, ruVariant): Promise<'stuck' | 'moves' | 'unavailable'>`.
  Runs only on the host or solo device, only when the bag is empty, once per `sessionId:moveNumber`. It uses a module Worker and
  falls back to an in-thread scan when Workers are unavailable.

## Dictionaries and storage (src/dict, src/storage, src/platform)

- `dict/dictionary.ts`: `dictKeyFor(language, ruVariant): DictKey`, `dictStatus(): Promise<Record<DictKey, {ready, words?}>>`
  (metadata only, never parses the word data), `ensureDict(key, onProgress?): Promise<WordList & { size }>` (IndexedDB first, then
  download; concurrent calls share one in-flight promise; at most one key in memory per language), `loadWordArray(key):
  Promise<string[] | null>` (IndexedDB only, used by the worker). Downloaded `*.json.gz` sources are flattened
  to an uppercase, newline-joined word list (2–15 letters, alphabet letters only) and stored as one string with a format version, so
  a format change forces a fresh download. A failed download is never stored; there are no tiny fallback word lists.
- `storage/db.ts`: a small IndexedDB wrapper (`idbGet`, `idbPut`, `idbDelete`). A blocked upgrade is not fatal. The upgrade from
  the previous app parks its `last-session` record in `kv` and its downloaded dictionaries as `legacy:{key}` in `dicts`; if
  carrying the dictionaries aborts the upgrade, it retries without them. `dict/dictionary.ts` converts a parked dictionary on
  first read.
- `storage/persist.ts`: `Snapshot { schema: 4, savedAt, role, me, session, game | null, view | null, room | null, turnMsLeft }`,
  `saveSnapshot`, `loadSnapshot` (also migrates the previous app's `last-session` snapshot for solo and host games), `clearSnapshot`
  (removes every saved copy).
- `platform/sw.ts` + `public/sw.js` (generated precache list via a Vite plugin): `registerServiceWorker(onUpdateReady)`, `applyUpdate()`.
  The whole build, including the worker chunk, is precached on first load. The shell is cache-first. A new version waits until the
  user applies it (there is no unregister-and-reload button); the tab that applies it reloads. The newest previous build's cache
  is kept and serves same-origin misses, so other tabs still on that build keep loading its lazy chunks offline.

## Networking (src/net, relay/)

- `protocol.ts`: host to client `state | reject | draft`; client to host `hello | intent | draft`. The data channel is reliable and
  ordered, so there is no sequencing, acknowledgement or retry layer. Every host change is broadcast as a full redacted `state` with a
  monotonic `session.rev`. Clock values are relative durations. The host attributes every client message to the session's remote
  player; there are no player ids on the wire.
  The `ready` and `rematch` intents carry the `session.rev` and the rules the guest was shown; the host ignores one older than its
  last rules change or for rules other than its current ones (revs are re-issued after a host restart that lost its last save), so
  a tap made against rules the host has since changed never counts as agreement (a missing rev or rules, from an older build, is
  accepted).
- `peer.ts`: `PeerLink { status, send, onMessage, onStatus, close }`.
  - `createRelayLink({ relayUrl, room, role, token, iceServers })`: WebSocket signaling through the relay, trickle ICE, automatic ICE
    restart and re-join after drops or reloads. Close code 4003 (role taken by another device) is final, not retried. If a host offer
    has not connected within 10 s, the host escalates: it asks the relay for TURN servers (`turn-request`; answered `turn` or
    `turn-denied`) and restarts ICE onto them; if that fails too, it switches the link to relay frames (`{t:'game'}` over the relay
    socket) and tells the client with a `fallback` signal. Frames stay for the life of the link, so messages never race across two
    paths; a host reload tries direct again. In frames mode the link reports `connected` while both sockets are in the room.
  - `createManualHost({ iceServers })` / `createManualClient(offerCode, { iceServers })`: the offline two-QR exchange, using compact
    codes.
- `sdpCodec.ts`: compact offer and answer codes (ufrag, pwd, fingerprint, setup role, candidates), about 100–150 characters, rebuilt
  into a valid data-channel SDP on the other side.
- `room.ts`: `newRoomCode()`, `normalizeRoomCode(input)` (null for malformed input), `joinUrl(room)`, `roomFromLocation()`,
  `relayToken()` (one per device: 128 random bits, base64url, kept in `localStorage` under `relay-token`, created at startup). Codes
  are 6 characters of Crockford base32, shown as `K7Q-XM2`.
- `qr.ts`: `qrDataUrl(text)` and `scanFrames(video, onCode)`, which uses BarcodeDetector when available and falls back to a
  throttled, downscaled jsQR scan.
- `relay/`: a Worker plus a Durable Object per room (SQLite-backed, WebSocket hibernation). `GET /room/:code?role=host|client&token=…`
  upgrades to WebSocket; a missing or malformed token gets 403. The first socket of a role binds the role to its token until the
  room expires; a socket with another token is closed with 4003. There is one socket per role, and a new socket with the bound
  token replaces the old one (4000). The relay forwards `{t:'signal'}` and `{t:'game'}` envelopes to the other role and sends
  `{t:'peer', present}` presence notices. Origins are allow-listed, upgrades are rate-limited per IPv4 address or IPv6 /64 (429),
  idle rooms expire through an alarm, and message sizes are capped. `relay/src/turnBroker.ts` is one global Durable Object that
  alone holds the optional Cloudflare TURN key: it issues 15-minute credentials under fixed budgets, meters egress through the
  GraphQL Analytics API, and revokes everything and stops issuing past its daily or monthly cap; it issues nothing unless it can
  measure. See relay/README.md.
- ICE servers default to `stun:stun.cloudflare.com:3478`. TURN servers come only from the relay, on request; a room that has them
  re-sends them to a re-joining socket and renews them while both players stay, and the host restarts ICE onto renewed ones when
  its connection runs through TURN. Manual mode also works with no internet at all (host candidates on the LAN).
- Hidden test setting: a page opened with `?ice=relay` makes its relay links relay-only (`iceTransportPolicy: 'relay'`), so
  the TURN path can be tried between devices that would otherwise connect directly. It applies to the first relay room that page
  opens (and its reconnects), is never stored, and does not affect manual links.

## App and view (src/app, src/ui)

- `app/store.ts`: `createApp(deps): { getState, actions: AppActions, subscribe }`. One `AppState` object. Views render on
  `requestAnimationFrame` after changes.
- The session authority (host or solo) runs every action through `core/rules` with the session dictionary, then broadcasts each
  peer's `toView`, persists the snapshot, and arms the timer and the endgame check. An action that arrives after the turn's deadline
  times the turn out instead. The client sends intents and keeps its draft until `state` (moveNumber changed) or `reject` arrives;
  word errors are left to the host's dictionary, so only geometry and rack errors stay local. A resumed host game that has not
  started goes back to the pair screen to share the invite again.
- `actions.setSessionSettings(patch)`: only the authority changes the rules, and only before the countdown (the host in the lobby)
  or after the game ends (host or solo). Before the start a new tile set deals a new bag and every change clears both Ready flags;
  after the end the next game is built from the new rules and the other player agrees again through Rematch. The host's own Ready
  or Rematch waits until its dictionary is in memory.
- A relay client keeps its room in the address bar (`#room=K7Q-XM2`) while in the session, so a reload re-joins and the host resends
  the full state; ending the session clears it. A join link opened in a tab that already runs the app arrives as a `hashchange`.
- While online, the dictionary for the chosen tile set is fetched as soon as it is known to be missing (boot, a tile-set change,
  coming back online), so the first offline game already has it. The session dictionary is requested once per session; a failed
  download is retried by the next session, by coming back online, or from the Menu.
- The view (`ui/`) builds the 225-cell board once and patches cells. It supports tap-to-select / tap-to-place, drag and drop with
  pointer events, keyboard navigation, and aria labels. Layout: one `100dvh` grid that never scrolls; the board side length is
  `min(free width, free height)`. Design reference: `docs/design/mockup.html`.
- Feedback layer (`docs/design/ux-polish.md`):
  - `ui/events.ts`: `diffEvents(prev, next)` turns two consecutive `AppState`s into `UiEvent`s (deal, draw, move, pass, exchange,
    turn, reject, ready, rules, start, link, over). `ui/index.ts` computes them once per frame and hands them to the views and to
    `fx`, so nothing animates or sounds on a first render or a resume, and a remote change sounds the same as a local one.
  - `ui/fx.ts`: sound and vibration behind one facade (`fx(name)` for gestures at their call site, `handle(events)` for state
    changes), with the Sound and Vibration switches from `prefs`. `ui/sound.ts` synthesizes every cue with Web Audio (no audio
    files), unlocks on the first tap, and asks iOS for the `ambient` audio session so the silent switch and the user's music win.
    Vibration uses `navigator.vibrate`, so it exists only on Android.
  - `ui/motion.ts`: shared durations and easings (`T`), `reduced()` and `watchReduced()`, one-shot CSS classes (`once`), FLIP, and
    count-up numbers. Tile keyframes live in `ui/tiles.css`. Reduced motion turns movement into short fades.
  - `ui/flight.ts`: the score flight. A played word's `+N` chip pops on its last tile; with the Score flight switch on (`prefs`,
    a device preference, off under reduced motion) a copy flies in a fixed layer to the scorer's plaque and dissolves into it.
    `board.update` returns the flights it started and reports each landing, and `game.ts` holds that plaque's count-up until then;
    a hidden page, a resize, a sheet, leaving the game or a new game lands them at once. Otherwise the chip rises in place.
  - `ui/rules.ts`: the rules line (tile set, timer, minimum word length as native `<select>` chips), used on Home, in the lobby, on
    the game-over screen and read-only in the Menu.
  - `ui/wake.ts`: a Screen Wake Lock while a game is on screen. Sheets push a history entry, so the back gesture closes them; a
    hidden tab shows "your turn" in its title and app badge.
