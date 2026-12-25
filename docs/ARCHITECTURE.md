# Architecture

Offline-first PWA for the crossword tile game: solo, or two players over WebRTC. Vanilla TypeScript, Vite, no UI framework.

```
src/
  core/        pure rules: types, tiles, board, rules, trie, movegen    (no DOM, no IO)
  workers/     endgame.worker.ts: "can anybody still move?" scan
  dict/        dictionary download, storage, lookup
  storage/     IndexedDB access + game snapshot persistence
  platform/    service-worker client (update flow)
  net/         protocol types, WebRTC link (relay or manual), compact SDP codec, room codes, QR helpers
  app/         app state store, session authority (host/solo), client, timer, persistence glue
  ui/          view: screens, board, rack, sheets, toasts (renders AppState, calls AppActions)
  main.ts      wiring only, plus the ?go= home-screen shortcuts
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
- `trie.ts`: `buildTrie(words, alphabet): Trie` (a word list as a graph in typed arrays; equal endings are stored once),
  `hasWord(trie, word, alphabet)`. `movegen.ts`: `hasAnyMove(board, rack, trie, alphabet, rules): boolean`.
- `src/workers/endgame.worker.ts` plus `src/app/endgame.ts`: `checkStuck(state, ruVariant): Promise<'stuck' | 'moves' | 'unavailable'>`.
  Runs only on the host or solo device, only when the bag is empty, once per `sessionId:moveNumber`. The page gives the worker its
  graph with the first request, so nothing depends on what the storage holds. It needs a module Worker: without one the answer is `unavailable` and the players end the game by passing. It never runs on the main thread.

## Dictionaries and storage (src/dict, src/storage, src/platform)

- `dict/stored.ts`: how a word list is kept in `dicts` (`{key}:3` = `{ words, trie }`, `{key}:3:meta` = `{ words, savedAt }`; 3 is
  the format), `dictKeyFor(language, ruVariant): DictKey`, `loadDict(key)` (IndexedDB only).
- `dict/dictionary.ts`: `dictStatus(): Promise<Record<DictKey, {ready, words?}>>` (reads the small records only),
  `ensureDict(key, onProgress): Promise<WordList & {size}>`: the stored graph is read in one piece and looked up as it is. When there
  is none, `dict/prepare.ts` makes it in `workers/dict.worker.ts`, off the main thread: from the text or the parked list an earlier
  version left, else from the gzipped entry list (streamed, with progress). A failed download is never stored; there are no
  fallback word lists.
- `storage/db.ts`: a small IndexedDB wrapper (`idbGet`, `idbHas`, `idbDelete`, and `idbAtomic` for several steps in one
  transaction). A blocked upgrade is not fatal. The upgrade from
  the previous app parks its `last-session` record in `kv` and its downloaded dictionaries as `legacy:{key}` in `dicts`; if
  carrying the dictionaries aborts the upgrade, it retries without them. `dict/prepare.ts` converts a parked dictionary when
  it is first needed.
- `storage/persist.ts`: `Snapshot { schema: 4, savedAt, role, me, session, game | null, view | null, room | null, turnMsLeft,
  placements?, rackOrder?, page?, since?, method? }` (the optional fields came later; older builds ignore them), kept under three
  keys that never replace each other: `snapshot:solo`, `snapshot:friend` (a started two-player game, host or client) and
  `snapshot:invite` (a host game nobody has played on; it is deleted when that very game starts). `slotOf` names the slot of a
  session (null for a client before the start: its room is in the URL). `saveSnapshot(snapshot, leaving)`, `loadSnapshots`,
  `clearSnapshot(slot, session?)`. A save never writes without looking: in one transaction it reads the slot and leaves a newer
  save by another `page` alone (`outranks`). In the same game that is the one with more turns taken (a turn that ran out is none:
  a window left open passes its turns by itself), or, when both have played this turn, the one saved first; for a guest's copy it
  is the host's whole game. Of two games of a kind it is the one played on or taken up last (`since`; a time still to come, from a
  clock that was put back, counts as long ago). An unfinished solo game stays until a new hand has its first turn. So one game of
  each kind is kept: of two played at once in two tabs, the one with the last turn. The database can answer a closing page too
  late, so a page that is left (`leaving`) also puts its solo or friend snapshot into `localStorage` (`scrabble.left.*`), which is
  written at once; the next load files it by the same rule, and a later save of that page drops it. `everSaved` says without a
  read whether this device has ever saved a game: only then Home waits for the saves (at most 250 ms) before it is drawn. A solo
  tab that is looked at again, or whose save gave way, takes over the last turn played in another one (`follow`), so nobody plays
  on from an old board. Loading moves the single `snapshot` of earlier versions, and the previous app's `last-session` record, to
  their slot in the same transaction; a save there that is further in the same game, or another game in which somebody took a turn
  later, wins. `clearSnapshot` can name the session it means.
- `platform/sw.ts` + `public/sw.js` (generated precache list via a Vite plugin): `registerServiceWorker(onUpdateReady)`,
  `applyUpdate()`. The whole build, including the worker chunk and the QR libraries, is precached on first load. The install
  starts after the first picture and revalidates each file (`cache: 'no-cache'`), so what the page has just loaded is not
  downloaded twice; it fails, to be tried again, when `index.html` names files of another build (a release that lands meanwhile).
  The shell is cache-first. A new version waits until the user applies it (there is no unregister-and-reload
  button); the tab that applies it reloads. The caches of the two newest previous builds are kept and serve same-origin misses, so
  other tabs still on one keep loading its lazy chunks. The iOS launch images (`public/splash/`) and the 512 px icons stay out
  of the precache: they are read only while the app is added to the Home Screen.

## Networking (src/net, relay/)

- `protocol.ts`: host to client `state | reject | draft | bye`; client to host `hello | intent | draft | bye`. The data channel is
  reliable and ordered, so there is no sequencing, acknowledgement or retry layer. Every host change is broadcast as a full
  redacted `state` with a monotonic `session.rev`. Clock values are relative durations. The host attributes every client message
  to the session's remote player; there are no player ids on the wire.
  The `ready` and `rematch` intents carry the `session.rev` and the rules the guest was shown; the host ignores one older than its
  last rules change or for rules other than its current ones (revs are re-issued after a host restart that lost its last save), so
  a tap made against rules the host has since changed never counts as agreement (a missing rev or rules, from an older build, is
  accepted). `bye` says that a player leaves on purpose; it goes out before the link closes (250 ms later) and is never sent on a
  reload. `session.wins` counts the series. Both are additions older builds ignore: `PROTOCOL_VERSION` is 2.
- `peer.ts`: `PeerLink { status, send, onMessage, onStatus, seatOpen?, close }`.
  - `createRelayLink({ relayUrl, room, role, token, iceServers })`: WebSocket signaling through the relay, trickle ICE, automatic
    ICE restart and re-join after drops or reloads. Close code 4003 (role taken by another device) is final, not retried; its text
    "Game is full" is what the pair screen keys on. A host link has `seatOpen(open)`: whether another device may take the client's
    seat (the store opens it until the countdown starts). A client link tells the relay when its page is in the background. If a
    host offer has not connected within 10 s, the host escalates: it asks the relay for TURN servers (`turn-request`; answered
    `turn` or `turn-denied`) and restarts ICE onto them; if that fails too, it switches the link to relay frames (`{t:'game'}`
    over the relay socket) and tells the client with a `fallback` signal. Frames stay for the life of the link, so messages never
    race across two paths; a host reload tries direct again. In frames mode the link reports `connected` while both sockets are in
    the room. A sleeping phone's socket stays in the room, so both sides also send a `beat` signal every 5 s, and in answer to one
    (a hidden tab's timers may run once a minute): 12 s after the last one the other side is `reconnecting` until the next (only
    once a first beat came: older builds send none), and a socket whose ping stays unanswered that long is opened again. After 10
    minutes without a game message the beats stop until the next one, so that the room can hibernate.
  - `createManualHost({ iceServers })` / `createManualClient(offerCode, { iceServers })`: the offline two-QR exchange, using compact
    codes. A host whose code and reply have not found each other within 20 s reports `failed` (ICE without one usable address stays `new` for
    good); a guest cannot tell a slow host from one out of reach, so it stays `connecting`, keeps its reply on screen and offers
    Retry beside it. A link that comes up later still counts.
- `sdpCodec.ts`: compact offer and answer codes (ufrag, pwd, fingerprint, setup role, candidates), about 100–150 characters, rebuilt
  into a valid data-channel SDP on the other side.
- `room.ts`: `newRoomCode()`, `normalizeRoomCode(input)` (null for malformed input), `joinUrl(room)`, `roomFromLocation()`,
  `relayToken()` (one per device: 128 random bits, base64url, kept in `localStorage` under `relay-token`, created at startup). Codes
  are 6 characters of Crockford base32, shown as `K7Q-XM2`.
- `qr.ts`: `qrDataUrl(text)` and `scanFrames(video, onCode)`, which uses BarcodeDetector when available and falls back to a
  throttled, downscaled jsQR scan. `qrcode` and `jsqr` are chunks of their own; `preloadQr()` loads what the device needs right after
  the first picture.
- `relay/`: a Worker plus a Durable Object per room (SQLite-backed, WebSocket hibernation). `GET /room/:code?role=host|client&token=…`
  upgrades to WebSocket; a missing or malformed token gets 403. The first socket of a role binds the role to its token until the
  room expires; a socket with another token is closed with 4003. One exception: while the host keeps the client's seat open
  (`{t:'seat', open}`, closed by default), another device may take it when no client socket is there or the one there says its page
  is in the background (`{t:'away', away}`; iOS keeps such a page's socket open). So a friend can move from the browser to the
  installed app, and nobody can take over a running game. There is one socket per role, and a new socket with the bound
  token replaces the old one (4000). The relay forwards `{t:'signal'}` and `{t:'game'}` envelopes to the other role and sends
  `{t:'peer', present}` presence notices. Origins are allow-listed, upgrades are rate-limited per IPv4 address or IPv6 /64 (429),
  idle rooms expire through an alarm, and message sizes are capped. `relay/src/turnBroker.ts` is one global Durable Object that
  alone holds the optional Cloudflare TURN key: it issues 15-minute credentials under fixed budgets, meters egress through the
  GraphQL Analytics API, and revokes everything and stops issuing past its daily or monthly cap; it issues nothing unless it can
  measure. See relay/README.md.
- ICE servers default to `stun:stun.cloudflare.com:3478`. TURN servers come only from the relay, on request; a room that has them
  re-sends them to a re-joining socket and renews them while both players stay, and the host restarts ICE onto renewed ones when
  its connection runs through TURN. Manual mode also works with no internet at all (host candidates on the LAN).
- Networks without a router: manual codes need one IP link between the devices, whatever carries it: Wi-Fi, a phone's hotspot, or
  Bluetooth tethering, with or without internet. The link has to be there when the codes are made, so "Show code" after the steps
  makes a new one (`renewOffer`). Without the camera permission a desktop browser or Safari hides its address behind a `.local`
  name, Chrome on Android gives only the address of its default network, and a phone that is the hotspot and has no other network
  may have none to offer. One code with a real address is enough (the other side becomes a peer-reflexive candidate), and the
  guest's has one, since scanning the offer needed the camera. After a failed try the host has used its camera as well, so Retry
  makes a better code.
- Bluetooth (checked December 2026, `ui/nearby.ts` has the steps shown to players): there is no Bluetooth transport, because no
  browser lets a page be the side that is found. [Web Bluetooth](https://github.com/whatwg/bluetooth/issues/78) and Web Serial only
  connect outwards, and Safari and Firefox for Android have neither. What works is the network Android shares over Bluetooth: to
  another Android phone, or to Windows. The joining Android phone has to leave Wi-Fi and mobile data, since the browser only uses the
  default network. Chromebooks cannot join one, and for iPhones and Macs no dependable way was found. From Android 17 on, a browser needs the
  ["Nearby devices" permission](https://developer.android.com/privacy-and-security/local-network-permission) for any local link, the
  same Wi-Fi included, and drops the packets silently without it. Two phones without Wi-Fi are better off with a Wi-Fi hotspot. The
  tethering routes come from documentation and source code and an emulated network; nobody has tried them on phones yet.
- Hidden test setting: a page opened with `?ice=relay` makes its relay links relay-only (`iceTransportPolicy: 'relay'`), so
  the TURN path can be tried between devices that would otherwise connect directly. It applies to the first relay room that page
  opens (and its reconnects), is never stored, and does not affect manual links.

## App and view (src/app, src/ui)

- `app/store.ts`: `createApp(deps): { getState, actions: AppActions, subscribe, drawable }`. One `AppState` object. Views render on
  `requestAnimationFrame` after changes.
- The session authority (host or solo) runs every action through `core/rules` with the session dictionary, then broadcasts
  each peer's `toView`, persists the snapshot, and arms the timer and the endgame check. An action that arrives after the
  turn's deadline times the turn out instead (see the buzzer below for the two exceptions). The client sends intents and keeps
  its draft until `state` (moveNumber changed) or `reject` arrives; word errors are left to the host's dictionary, so only
  geometry and rack errors stay local. A guest's word that comes while the host still reads its list waits for it (`early`, at
  most 15 s), and the turn does not run out meanwhile. Tiles placed while waiting stay through the other player's turn unless one of their
  squares was taken.
- Saved games: `state.saved` offers the solo game (once a turn was played) and the one with a friend on Home. A finished game
  with a friend stays for 30 minutes, for its results and the rematch. An invite younger than that (and than the last game with a
  friend) is reopened at boot on the pair screen with the same room; leaving it drops it. A guest whose Ready would replace an
  unfinished game with another friend is asked first. `?go=solo` and `?go=host` (the manifest's
  shortcuts) are read once in `main.ts` and never replace a game. Resume reads the slot afresh, since another tab may be further. A
  new game asked for before the saves have been read waits for them (`onceLoaded`, at most 3 s), and Home then asks as usual. Home
  reads the slots again each time the page comes back into view.
- A link or code of a room this device already has a place in is no new join: the host's own room only drops the hash; the saved
  invite or game of that room is restored. At boot nobody knocks at the relay before the saves are read (at most 3 s): it keeps the
  guest's seat for the first device that asks. A reload with a room in the address is always the guest's (`env.returning`; a host's
  address never keeps it), even where the host plays in another tab of the same browser. A host whose seat another tab has taken
  ('Opened elsewhere') gets it back with the game as that tab saved it.
- A host session keeps its room whatever happens to the internet: `openHostLink('relay')` falls back to the same-Wi-Fi codes only
  when there is no room yet. The save keeps the room and the method in use side by side, so a game that went over to Same Wi-Fi still
  has its room after a reload. Without internet, Retry opens the pair screen (host and guest), which offers the other way;
  `showTable` leads back. While nobody has come, the host's Retry shows the code again: the same room, or the same Same Wi-Fi offer.
- The turn clock runs or is held in one place (`clockHeld` in the store). `clock.heldMs` is the time left while it is held: two
  players, while the other one is away; solo, until the dictionary is in memory, while the page is hidden, and after a turn nobody
  touched ran out. A host whose own page slept through a part of a turn, the guest's or its own (the ticker comes over 1.2 s
  late), does not count that time (`skipSleep`): the guest's table waited too. When the next tick is late too, by a minute at
  most, it is a hidden tab with slow timers and the clock runs on. The host draws the starter at Go; a rematch starts with the
  other player. A `bye` sets `state.gone`, clears the Ready marks before the start and takes the host back to the invite; its
  toast is dropped at the next `connected`.
- The buzzer (`playAtBuzzer`, from the store's ticker, which sleeps until the last second of a turn, 5 s at a time at most, and
  then runs every 100 ms): with 400 ms left, placements that are `evaluation.ok` and not `unchecked` go through `actions.play()`,
  on the device whose turn it is. Solo and host act at once; a client sends its ordinary intent. The same placements are tried
  once, so a word the host refuses is not sent again; one finished after 0:00 is not played. The host ends a turn of the guest's 1
  s past the deadline (`LATE_MS`), since the guest's clock runs behind by the latency. Nothing is new on the wire.
- `actions.setSessionSettings(patch)`: only the authority changes the rules, and only before the countdown (the host in the lobby)
  or after the game ends (host or solo). Before the start a new tile set deals a new bag and every change clears both Ready flags;
  after the end the next game is built from the new rules and the other player agrees again through Rematch. The host's own Ready
  or Rematch waits until its dictionary is in memory.
- A relay client keeps its room in the address bar (`#room=K7Q-XM2`) while in the session, so a reload re-joins and the host resends
  the full state; ending the session clears it. A join link opened in a tab that already runs the app arrives as a `hashchange`.
- While online, the dictionary for the chosen tile set is fetched as soon as it is known to be missing (boot, a tile-set change,
  coming back online), so the first offline game already has it. The session dictionary is requested once per session; a failed
  download is retried by the next session, by coming back online, from the Menu, from Home's tile-set button, or from the big
  button in a game.
- The view (`ui/`) builds the 225-cell board once and patches cells. It supports tap-to-select / tap-to-place, drag and drop with
  pointer events, keyboard navigation, and aria labels. Layout: one `100dvh` grid that never scrolls; the board side length is
  `min(free width, free height)`. What is built and why: `docs/design/ux-polish.md` (first design: `docs/design/mockup.html`).
- Screens (`ui/index.ts`): Home, Join, Pair and the game, one at a time; the ready gate and the results (`ui/overlays.ts`) are
  stages over the game, the Menu, the blank picker and the unseen tiles (`ui/sheets.ts`) are sheets, the camera is `ui/scanner.ts`,
  the code field `ui/codefield.ts`. What lies under something else is `inert`. Leaving elements play their exit first
  (`leaving()` in `ui/dom.ts`), which also makes iOS read the bar colours again (`retint()`).
- The table (`ui/game.ts`): `board.ts`, `rack.ts`, `drag.ts` (drags, and taps on release for touch, the dock's buttons included
  when two fingers overlap), `cursor.ts` (the typing cursor: view-only state; tiles go down through the same store actions as a
  tap). A lost link has no overlay: the big button and the friend's plaque say it after 1.5 s (`relink` and `linkOver` in
  `ui/format.ts` hold what the way back is called).
- History: one entry of ours lies over the plain one while anything but Home is open, so Back closes the top layer, leaves pairing
  (or returns from it to a running game) or the lobby, or opens the Menu over a game. Our entries carry marks (`scrabbleOverlay`,
  and `scrabbleRest` on the plain one), so an arrival without a mark is a link. The rules are in the comment block at the top of
  `mountUi`.
- Clocks: `frame()` in `ui/index.ts` draws them, once a second, or with every frame during the ready countdown; the store's own
  ticker only ends turns and countdowns.
- Styles, in load order: `style.css` (theme, shared controls, the game screen's layouts), `flow.css` (overlays, sheets, Home, Join,
  Pair), `tiles.css` (tile motion), `lobby.css` (rules chips, gate, results), `chrome.css` (press feel, scoreboard, dock),
  `sheets.css` (sheet and screen motion, switches, toasts), `dark.css` (the night's values for the colours named in `style.css`;
  the script in `index.html` sets `data-theme`), `contrast.css` (more contrast, forced colours). `--fs` on the root is the system
  text size; only sheets, toasts and Home use it.
- Feedback layer:
  - `ui/events.ts`: `diffEvents(prev, next)` turns two consecutive `AppState`s into `UiEvent`s (deal, draw, move, pass, exchange,
    turn, reject, ready, rules, start, link, over). `ui/index.ts` computes them once per frame and hands them to the views and to
    `fx`, so nothing animates or sounds on a first render or a resume, and a remote change sounds the same as a local one.
  - `ui/fx.ts`: sound and vibration behind one facade (`fx(name)` for gestures at their call site, `handle(events)` for state
    changes), with the Sound and Vibration switches from `prefs`. `ui/sound.ts` plays the voices of `ui/voices.ts` with Web Audio
    (tile landings are recordings kept in `ui/takes.ts`, the rest is synthesized; no audio files), unlocks on the first tap, and
    asks iOS for the `ambient` audio session so the silent switch and the user's music win. Vibration uses `navigator.vibrate`, so
    it exists only on Android.
  - `ui/motion.ts`: shared durations and easings (`T`), `reduced()` and `watchReduced()`, one-shot CSS classes (`once`), FLIP, and
    count-up numbers. Tile keyframes live in `ui/tiles.css`. Reduced motion turns movement into short fades.
  - `ui/announce.ts`: one polite live region that says what a sighted player sees happen (moves, turns, drawn tiles, the word in
    progress, the connection, the last seconds), from the same events; a toast's own text is not repeated.
  - `ui/flight.ts`: the score flight. A played word's `+N` chip pops at its end; with the Score flight switch on (`prefs`,
    a device preference, off under reduced motion) a copy flies in a fixed layer to the scorer's plaque and dissolves into it.
    `board.update` returns the flights it started and reports each landing, and `game.ts` holds that plaque's count-up until then;
    a hidden page, a resize, a sheet, leaving the game or a new game lands them at once. Otherwise the chip rises in place.
  - `ui/rules.ts`: the rules line (tile set, timer, minimum word length as native `<select>` chips), used on Home, in the lobby, on
    the game-over screen and read-only in the Menu.
  - `ui/wake.ts`: a Screen Wake Lock while a game is on screen. A hidden tab shows "your turn" in its title and app badge.
