# UX polish: setup, table, motion, sound, native niceties

Decided 2026-12-21 from a design panel (three Claude Opus proposals judged by two Opus judges, plus a GPT Sol proposal, with web
research on Wordfeud, Words With Friends 2, Scrabble GO, Letter League, chess.com/lichess and Apple/Material guidance), and
completed 2026-12-22 after an audit of the running app (45 items; what it turned down is in section 5). The "quiet luxury"
proposal won both judges; the best ideas of the others are grafted on below. The felt table stays the theme, by day and, since
2026-12-24, by night ("The table by night" in section 2): every addition is something a real table has (a hand that is dealt,
tiles with weight, a scorekeeper who counts up, house rules the host can change until both players are ready).

Constraints kept from `mockup-rationale.md`: no cards, the game screen never scrolls and the board keeps its size, minimal text,
the felt palette, 44 px targets, aria labels, `prefers-reduced-motion`.

## Check sizes

Every layout change is checked at these sizes (CSS px, no safe areas). The board may not get smaller at any of them, and nothing
may scroll. They are the screens players get: an iPhone 18 Pro (402x874 installed, 402x714 in Safari), an iPhone Duo (folded
382x678 installed and 382x580 in Safari, because the system keeps an 84 px strip beside the page; 466x678 is its whole outer
screen; 669x951 and 867x669 unfolded; 594x466 folded on its side), small and large landscape, and a desktop.

| Size | Board side | Arrangement |
| --- | --- | --- |
| 402x874 | 394 | tall |
| 402x714 | 394 | tall |
| 382x678 | 374 | tall |
| 382x580 | 374 | stacked, rack and five-button dock |
| 466x678 | 458 | folded |
| 669x951 | 661 | stacked |
| 867x669 | 497 | landscape, side panel |
| 594x466 | 336 | folded, sideways |
| 874x402 | 386 | landscape, side panel |
| 667x375 | 297 | landscape, side panel |
| 1440x900 | 884 | landscape, side panel |

Safe areas take their share in an installed app: folded on its side the Duo's home indicator leaves the board 302, unfolded
upright the status area leaves it 629.

## 1. Setup flow

**Rules line.** One component (`src/ui/rules.ts`) shows the rules everywhere as a row of 44 px chips. Each chip is a label with an
invisible native `<select>` on top (font-size ≥ 16 px so iOS does not zoom), so iOS, Android and desktop open their own pickers
with keyboard and VoiceOver support. Options: Timer `Off, 1:00 … 10:00` (one-minute steps; Off keeps the last seconds),
Min word `2+ … 7+`, Tile set `EN / RU / RU strict` (one merged chip, so the gate row fits 402 px). A chip whose select has focus is
never re-rendered (an incoming state must not close an open picker).

- **Home**: resume strips, `[avatar][name][EN|RU tiles]`, the Solo / Host / Join tiles on the rack's own wooden ledge, then the
  rules line `[timer][min word]` plus `[RU words]` when RU is chosen. Choosing a value writes prefs at once. Solo is one tap and the
  rules are in view the whole time. A cold start sets the three tiles down once, as the rack does.
  - **Two games can wait**: one solo, one with a friend, each with its strip (side by side in landscape): the score, mine first,
    then the friend's name, so that only a long name is ever cut off. Starting one kind never touches the other. A finished game
    with a friend stays for 30 minutes as "Results", so a rematch can still happen. A solo game without a single turn played is not
    offered: Solo simply deals a new one.
  - **Nothing is lost by accident**: Solo or Host over an unfinished game of that kind, and the x on its strip, ask once in place
    ("New game?", "Remove?"), with a line running down 3 s; the second tap counts after 350 ms; any other tap disarms. The same
    idea as Pass. Nothing is asked when no move was played or the game is over. Tiles laid down but not played yet, and the order
    of the rack, come back with the game. With the game open in two tabs or windows, the one that is further is kept, whichever
    closes last; a window that is behind catches up when it is looked at or played in ("Played on elsewhere"). A save that fails
    is said once ("Game not saved").
  - The best solo score for the chosen tile set and minimum length stands under "Solo", with a star.
  - A tile set whose dictionary failed, or is missing while offline, wears a red ring; a tap on the chosen one downloads it.
- **Join**: a Scan tile and a code field: one real `<input>` over six wells in which the characters land as tiles. `O` reads as 0,
  `I` and `L` as 1, spaces and hyphens do not count, anything else is refused with a shake and named ("No U in codes"). The sixth
  character joins after 180 ms, also when one key too many follows it; a tap on a filled tile marks it for replacement (a corrected
  code waits 700 ms). The paste button and a pasted link or code join at once; text that is no code changes nothing and says "Check
  the code".
- **Camera**: foreign QR codes are ignored and it keeps looking; a hit closes the frame on the code, shows a gold check for 220 ms,
  then acts. Refused or missing, it closes by itself, says why, and puts the focus in the code field. It also closes with the screen
  it was opened on (the game coming back behind it) and when the page goes to the background.
- **Pair screen**: the QR as large as the screen allows, the code as tiles (a tap copies the link; the dash turns into a check),
  and a gold "Send" where the device can share. One status line and the next step under it: "Friend found…" with a check over the
  QR; "No game here yet", after 6 s with "Change code"; "No internet" with everything dimmed, the Same Wi-Fi tab ringed once for
  the host and "Scan" for the guest; "Game is full" with "Host" and "Change code" side by side, because the code was mistyped as
  likely as not (Host asks "New game?" first when a game with a friend is unfinished); a failed link with "Retry". The method never
  switches by itself, and a room is kept without internet: the friend waits in it. Same Wi-Fi shows two phones and an arrow the way
  the next code goes; a code whose link has failed is no longer shown. A guest who needs a new one may scan the host's room code as
  well. No rules chips here. In a running game Back leads to its board.
- **My own link** (the chat with the friend is a natural way back): the host's own invite, and the room of a game I already play in,
  open that invite or game again instead of knocking at the door as somebody new. So does a guest's reload while the host is away.
- **Ready gate (lobby)**: avatars · ring · avatars, then the rules line (tile set, timer, min word), then Ready, then the status
  line, which always keeps its line so nothing moves. My Ready draws the left half of the ring, theirs the right; the 3-2-1 drains
  it. The scoreboard behind stays hidden until Go. The host edits every chip until the countdown starts (`setSessionSettings`); the
  guest sees them read-only (no chevrons). A change clears both Ready marks; on the guest the changed chip flashes gold (600 ms), a
  soft tick plays and an aria-live region announces it. No toast. Chips lock during the 3-2-1. Each player can tap their own name
  to edit it inline; an empty one asks for a name but never blocks Ready.
  - A guest who has an unfinished game with another friend would lose it at Go: their Ready asks "New game?" first, as Host does on
    Home.
  - The friend dropped: their avatar fades, "Waiting for <name>…", and the host gets a button back to the invite (on the same Wi-Fi
    "New code", since the old one is used up).
  - Another guest in the seat has not agreed to anything: the Ready mark of the one before goes. A short reconnect keeps it.
  - The friend left: the guest reads "<name> left" with Home; the host is back at the invite with the same room and a toast,
    which goes as soon as a friend is connected again (in a running game too).
  - The link gave up (the seat was taken from another device): the reason, and "Retry".
  - A countdown that loses a player stops, and both confirm again. No game starts that nobody plays.
- **Who starts** is drawn at Go and alternates with every rematch.
- **Host's Ready waits for the host's dictionary** (the host judges every word; without it every move fails `no_dictionary`).
  While it downloads, a gold bar runs under the tile-set chip and Ready is disabled. On a download error Ready reads "Retry" and
  retries the download. The guest's Ready never waits for a dictionary.
- **Stale consent**: the guest's ready and rematch intents carry the session `rev` and the rules it was shown; the host ignores one
  older than its last rules change or for rules other than its current ones (a host restart that lost its last save re-issues
  revs). Missing `rev` or rules are accepted (older builds behave as before; `PROTOCOL_VERSION` stays 2).
- **Before Go the rack shows seven empty wells**, so a provisional or re-dealt rack never flashes behind the scrim. At Go the hand is
  dealt with the deal animation.
- **Between games**: the results show the rules line too. The host (or the solo player) can change it before Rematch /
  Play again; a change clears the other player's rematch flag, so the rematch handshake is the consent.

`setSessionSettings(patch)` is allowed for the authority only, either before start (host, `!started`, no countdown) or after the
game ended (host or solo, before the rematch is agreed). Before start a tile-set change re-deals (`newGame`, same session id,
`moveNumber` 0); a min-word change patches `game.rules`; the timer is session settings only. Prefs are written too, so the next
game remembers. `markRematch` builds the next game from `session.settings`.

## 2. The table

- **Tiles go where the finger goes** (`ui/drag.ts`). A touch turns into a drag after 10 px, a mouse or pen after 6. The tile rises
  above the finger only as far as the finger has moved up (or away from the rack), so a level drag sorts the rack. Near the lower
  edge of the screen it comes down to the finger, so in landscape the board's last row can be reached. A drag of less than 14 px
  and 250 ms that ends where it began is the tap it was meant to be. A tap counts when the finger lifts, not with the browser's
  late click, so two thumbs work at once, on the dock too: Play waits up to 150 ms for the thumb still on the last letter. The
  floating tile's ring takes the colour of the square under it.
- **The rack parts** where a dragged tile would land, and every tile has a way home: whatever takes it off the board (Recall, a
  swap, exchange mode, a square the friend took), it glides back to its slot.
- **Swapping**: a tile dropped or tapped onto my own pending tile takes its place; one pending tile dragged onto another trades
  places. Committed tiles refuse.
- **Typing cursor** (`ui/cursor.ts`): a tap on an empty square sets it, another turns it down, a third clears it. Rack tiles tapped
  from then on go down one after another; it stays when the turn comes in the middle of a planned word. On a keyboard: letters
  place tiles (a blank stands in for a missing one), arrows move, Space turns, Backspace takes back, Enter plays, Escape clears the
  cursor, then an armed Pass, exchange mode, the selection, and at last the word.
- **A word in progress is not an error.** One line runs around all its tiles, never one per tile, and so it does around the last move
  (`outline.ts`). Gold line: being placed. Green line and `+N`: checked and fine. Gold `+N`: legal, but
  there is no dictionary to look it up in. Red line around the whole word with a cross: not in the dictionary, shown only after 700 ms
  without another tile. Play is muted while the word is unfinished but answers a tap: red tiles, a shake and the reason, until the
  next tile. The line around mine lies over the last move's. Badge and `+N` chip sit above an across word and right of a down word, clear of the tile's value; where a letter stands there they take the other
  side, so they never hide one, and the square the word grows into only when both are taken.
- **Planning**: tiles placed during the friend's turn stay when the turn changes, unless one of their squares was taken (then the
  whole word comes home). They are judged like any other word.
- **Whose turn**: while I wait my tiles are a little dimmer. When my turn comes, after the friend's score has landed, light
  returns, a gold lip grows along the ledge, the tiles hop once in order, and the idle Play wears a thin gold ring. A finger on the
  table skips the hop. The friend's pass or swap is said once in a toast. Solo never dims.
- **Clock**: from 15 s the digits turn light red and beat once a second, and on my own turn the ledge's lip drains with them. It
  holds, without its caret and with the time that is left, while the friend is away; a phone that sleeps counts as away once the
  other side has not heard it for some seconds (12 at most), and the time a host's phone slept counts for neither player. Solo
  holds it until the dictionary is in, while the page is hidden, and when a turn nobody touched runs out, so an idle game never
  ends itself.
- **At 0:00 a finished word is played**, not lost: with 0.4 s left on my own clock, a word on my board that is complete and in the
  dictionary goes down as if I had tapped Play, also one finished in that last moment. It needs no text: the stamp and the chip
  tell it. An armed Pass does not stop it; a confirmed one, or exchange mode, does. An unfinished, unknown or unchecked word loses
  the turn as before, and its tiles stay. A guest's word gets a second longer to reach the host, so a slow link does not cost it;
  the clock stays red at 0:00 meanwhile.
- **Scoreboard**: in portrait it takes all the height the board leaves and grows with it in three steps (up to 48 px scores and the
  last word of each player); clock, bag and Menu stand on the score's line. The amber face marks the last move only until the next
  turn. After the end a crown stands before the winner's name and the landscape list ends with the leftover tiles.
- **Dock**: `[Exchange][Pass] [PLAY +24] [Recall][Shuffle]`. Exchange mode clears it to `[x][Exchange 2]`. Folded there are two
  buttons that follow the state: Play (or ⋯ with Exchange and Pass while nothing is placed), and Cancel, Recall or Shuffle. After a
  button changes what it does, it ignores taps for a moment (Play 350 ms, the folded right one 250 ms), except when my turn arrives
  with a planned word on the board: Play answers at once. Off turn the buttons are only greyed, so a keyboard's focus stays put.
- **The big button always offers the next step**: Play, the friend's name while waiting, "Pass?", "Exchange N", "Results", the
  friend's "Rematch" (when I have seen the rules it is for), "Retry" or a progress bar for the dictionary, and for the link: nothing
  for the first 1.5 s (no sound or announcement either), then a spinner with the friend's name, after 15 s "Retry", on the same
  Wi-Fi "New code" / "Scan code", and "Leave" at once when the friend left. The board stays in view and usable for planning.
- **The last word is seen before the results**: they wait until its score has landed (1.8 s after my word, 2.1 s after the friend's,
  1.1 s without a flight, 0.8 s after a pass). Any tap or key opens them at once and does nothing else.
- **Results**: who won, each player's score with the leftover tiles and their best word, the series ("2 : 1"), the game time, the
  rules, Rematch and Board, and an arrow home. Only the board shows behind them: scoreboard, list, rack and dock step back. The
  loser sees the crown over the winner's column. The friend's wish for a rematch shows as a check by their name and a ring around
  the button; their absence as the unlink icon. Solo celebrates a new best score (per tile set and minimum length) as "New best"
  and otherwise says which one stands.
- **First game**: after 4 s without input the middle tile leans toward the star and back, once per game, in at most three games,
  never again after the first tile placed, and never with reduced motion.

### The table by night

The same table with the lamp turned down, not an inverted page. The felt is nearly black at its edges, the wood darker, and the
board's empty squares are walnut instead of cream, with lines a shade below them. The tiles stay ivory, a little calmer, and are
the brightest things on the board. Triple word is still red, double word rose, triple letter blue and double letter a lighter
blue, all deep, with light labels. The paper of the sheets is dark, with light ink, and so are the lists of the rule chips where
the browser draws them (Chromium on a computer). The QR code stays black on white, the one bright thing at night: scanners need it.

- **What rings a word is lighter by night** (green, red, the last move's amber), because it has to show on dark squares instead of
  cream, and what is written on green and red is dark. Gold is a little calmer. The friend's draft is a pane of ivory light with a
  light letter.
- **Contrast**: every text at least 4.5:1, and gold, green and amber rings 3:1 on every square. The red ring has 4.6:1 on a plain
  square, 3.1 on triple letter, and 2.6 to 2.9 on the other three: a lighter one would be pink. Its cross and the red Play say it too.
- **How it is built**: `ui/dark.css` holds the night's values for the names `ui/style.css` gives in `:root`, and the few rules whose
  own colours only work by day. A colour that has to change by night gets a name there, never a second rule elsewhere. It hangs
  on one attribute, `data-theme` on `<html>`, so the palette is written once.
- **Safari must be told.** With Adaptive Dark Mode on, iOS 27.3 recolours every light page that does not say which colour
  schemes it has, and the board came out in odd colours. `<meta name="color-scheme" content="light dark">` keeps its hands off;
  it has to be in the HTML, as a script adds it too late, and `light` alone does not help. `color-scheme` on `:root` says the
  same: `light dark` for Auto, `only light` for Light, `only dark` for Dark.
- **Before the first paint** a few lines in `index.html` put the choice on the page (`scrabble.prefs`), with the browser's bar
  colours (`theme-color`); the app only calls the same function again.

## 3. Motion

Timing tokens live in `src/ui/motion.ts` (`T`) and CSS custom properties: ease-out `cubic-bezier(.2,.8,.2,1)`, ease-in
`cubic-bezier(.4,0,1,1)`, fly `cubic-bezier(.45,0,.2,1)`. Everything is transform/opacity only, 120–320 ms (the score flight
560 ms), never blocks input, and animates individual `translate` / `scale` properties so the existing transforms on `.rt.sel`,
`.rt.x`, `.tile.pend` and `.fly` keep working. One-shot classes remove themselves on `animationend` or a timeout fallback. Under
reduced motion, movement becomes a 120 ms opacity fade (durations of 1 ms keep `animationend` firing), and the shake of a refusal a
blink; infinite pulses become static; the spinner keeps spinning. While nothing moves nothing runs: the clocks wake the page once
a second.

| Moment | Motion |
| --- | --- |
| Hand dealt (start, Go, rematch) / refill after a move or exchange | New tiles are set down on the ledge from 16 px above it, 200 ms with a small overshoot, 45 ms stagger. Refill animates only new ids and waits for my word to stamp (and its bingo), so it lands with its own deal cue. At Go, on a rematch and when the game screen has just been opened the deal starts 120 ms later, once the table can be seen. Resume deals silently. |
| Tile lands (tap, drop, move) | Scale 1.12 → 1 into the pending lift, 130 ms. A dropped tile glides into the target cell (~140 ms) instead of vanishing; an invalid drop glides back to its source (180 ms). |
| Drag over the board | The floating tile eases toward cell size so the neighbourhood stays visible; the target square keeps its premium colour and gets a gold ring outside it. |
| Drag over the rack | The tiles between source and target slide by one slot, 120 ms; the slot it would take is ringed. The drop itself moves nothing. |
| Shuffle / reorder | FLIP glide to new slots, 220 ms; shuffle adds a 0–30 ms random delay per tile. Cancelled on pointerdown; skipped while a tile is lifted. |
| Tiles going home (Recall, a swap, a taken square) | Glide from their board cells into their rack slots, 200 ms, 25 ms stagger. |
| My exchange | The picked tiles sink behind the ledge, 180 ms, 25 ms stagger; the rest close up 130 ms after the last of them has started, so no two lie on each other, and the new ones are set down (290 ms). |
| Your move accepted | Tiles stamp (1 → 1.05 → 1, 150 ms, 35 ms stagger in reading order) and take the last-move face. |
| Opponent's move | Tiles drop in (scale 1.2 → 1, opacity from 0 or from the ghost's), 180 ms, 60 ms stagger; the line fades in around the word (200 ms) as the last one lands. |
| Score | A `+N` chip pops at the end of the word (120 ms). With **Score flight** on (the default) it holds there to be read (200 ms), then flies to the scorer's plaque score (my word to mine, the opponent's to theirs) in 560 ms: on the way it swells so its digits are 20 px (at most twice their size) between 30 % and 70 % of the flight, draws in to 70 % of the score's height and dissolves into it over the last 120 ms. The plaque counts up (380 ms) and bumps, its last-turn line changes, and the word appears in the landscape list, as the chip lands, not before: about 1.3–1.55 s from stamp to bump for my words, about 1.7 s for a seven-tile word of the opponent's. Words in quick succession fly in the order played, at least 160 ms apart, and each landing counts to the score with that word in it. Catching up on several moves at once (a phone that was asleep), only the newest word flies; earlier ones appear together, within a seven-tile word's time, and their points count at once, or with the chip where it flies to the same plaque. The chip flies as a copy in a fixed layer above the board and plaques (no pointer events, measured at flight start); a hidden tab, a resize or rotation mid-flight, reduced motion switched on, a sheet, leaving the game or a new game lands every flight at once. With the switch off or under reduced motion: the chip rises in place and fades (≈800 ms; reduced motion: still, then fades) and the plaque counts up at once. Screen readers get the final value at once. Bingo: gold chip (in flight too) plus a light sheen across the seven tiles. No overlay text, no confetti, no sound of its own. |
| Live score badge | Re-pops when its value changes while building a word. |
| Invalid Play | The word shakes with its line (±3 px, 280 ms), tiles that lay there before included. |
| My turn arrives | 120 ms after the friend's chip has landed (200 ms after a pass or without a flight): light returns to the rack (220 ms), the ledge's lip grows from its middle (320 ms), the tiles hop 6 px in order (260 ms, 30 ms stagger). Reduced motion: light and lip switch. |
| Turn change | The plaque underline draws from the outer edge (220 ms). Pass / exchange / timeout show a small icon rising from that player's plaque. |
| Last 15 s | The digits beat (1 → 1.08, 300 ms) with every new second; the lip drains, by the second under reduced motion. |
| Sheets | Slide the whole way in (320 ms) and out (220 ms, down or to the right); swipe down on the header to dismiss (30 % of height or a flick) at any scroll position. A sheet turned round on the way goes on from where it is. |
| Toasts | In 300 ms, out 160 ms. |
| Ready gate | Check marks pop; the ring's halves draw (300 ms) and empty (160 ms); each countdown digit settles from 1.3×; at Go the last one swells and fades (220 ms). |
| Results | The crown drops in; final scores tick from the totals before the leftover tiles. |
| Press feel | Mode tiles, Play, dock icons and letter tiles scale to 0.97 while pressed; rack tiles lift 3 px with a deeper shadow. |
| Screens | The old screen leaves in 140 ms, 6 px up, while the new one rises 8 px; going back mirrors it. The game screen only fades (its fixed layers must not get a transformed ancestor). Stages: the words go first (140 ms), then the dark (260 ms). |

## 4. Sound, haptics and native niceties

- **Synthesized in code** (Web Audio), rendered into AudioBuffers once, on the tap that unlocks audio (about 15 ms on a desktop).
  Zero asset bytes, works offline, no precache change. Musical notes only for bingo and game end.
- **A tile sounds like a wooden tile put down**: one hard contact (it rises in a quarter of a millisecond), five strongly damped
  resonances to the octave at random places and phases (time constants 1 to 9 ms), a faint dull trace of the board under them, and
  a softer second contact about 11 ms later as the tile settles flat. No single partial stands out, so there is no pitch. Most of
  it lies between 1 and 4 kHz, where a phone's speaker plays; under 500 Hz it plays next to nothing. Five takes of the board
  landing and five of the duller ledge landing are played in turn, each surface keeping its own turn, and every hit varies by
  ±4 % in rate and ±1.5 dB. The same take never plays twice in a row, and a word of up to five tiles has a different one for
  each; the sixth and seventh tile come back to the first two. Board: place, commit (with a low knock of the board under the
  first tile), reveal, turn. Ledge: rack, recall, shuffle, deal, pass. Lifting a tile is a thin tick, far quieter.
- The octave table in `voices.ts` follows measurements of recordings in the public domain (CC0), which are not in the app: a
  Scrabble tile dropped on a wooden clipboard (<https://freesound.org/s/817568/>), wooden pieces set down on a game board
  (<https://freesound.org/s/555190/>, <https://freesound.org/s/556387/>). A brighter plastic tile, measured from plastic tiles,
  dominoes and chips (<https://freesound.org/s/505962/>, <https://freesound.org/s/329099/>, Kenney's Casino Audio), and real
  recorded takes were compared with it; the wooden synthesis came closest to the Scrabble tile.
- **Default off** (sounds are optional: a fresh install is silent), one **Sound** switch in the Menu (reachable from Home and the
  game), remembered per device. Levels are soft.
- `navigator.audioSession.type = 'ambient'` (when present) before creating the context, so iOS mixes with music and obeys the
  silent switch. The context is created/resumed only on real activation events (`pointerup`, `touchend`, `click`, `keydown`; a touch
  `pointerdown` does not count), resumed whenever it is not running, suspended while the page is hidden. Turning Sound on plays a
  preview on that same tap. Nothing plays while hidden; `fx` never throws. After a visit to another app or a call iOS may hand back a
  context that never resumes, or one that says it runs and is silent, so the first tap after a return replaces the context (the
  voices are kept, and the old one closes once what it still plays has ended), as does the first one after its clock was found
  standing still.
- Events: pick, place, rack, recall, shuffle, commit, reveal (doubles as the your-turn cue), bingo, invalid, exchange, pass/timeout,
  your-turn ding (only when the turn came back without a reveal), deal, countdown ticks, last-10-seconds clock on your own turn,
  ready / rules tick, guest joined / link lost / restored (not for a drop under 1.5 s), win (in solo only a new best), lose/draw.
  Several moves arriving in one frame play one cue.
- **Vibration** switch (default on) only on touch devices with `navigator.vibrate` (Android): short pulses for place, commit,
  reveal-to-your-turn, invalid, bingo, Go, low time, win, and a scanned code. iOS has no vibrate API; the Menu's switches are real
  `<input type=checkbox switch>` elements, so iOS 18+ gives the system haptic on them. The hidden-switch trick is not used.
- **Score flight** switch (default on), after Sound and Vibration in the Menu, remembered per device and never sent to the other
  player (section 3). Under `prefers-reduced-motion` it shows off and disabled, with a muted "Off with reduced motion" under its
  label (also the switch's description for screen readers); the stored choice is kept, so turning reduced motion off brings it
  back. The Menu follows the setting live, even while open.
- **Theme** (Auto, Light, Dark), the row after the switches: radio buttons drawn as one groove with the chosen one as a tile. Auto is
  the default and follows the system, also while the app is open. It applies at once, is remembered per device and never sent to the
  other player.
- **Menu**: "Your turn" with the running clock in its head when it is mine, trouble with the link first; the score sheet with the
  series and the leftover tiles; a waiting update as the first row (and a gold dot on every Menu button).
- **Unseen tiles**: the bag counter is a button that opens a paper sheet with the alphabet as tiles, each with its remaining count
  (tile set − board − your rack; dimmed at 0), "43 in bag · 7 with Sam". No protocol change.
- **Blank picker**: its header shows the word being formed with the blank in gold, over a lighter scrim, so the board stays readable.
- **Pass confirms on the big button**: first tap on Pass turns Play into a gold "Pass?" ("End game?" when this pass would end the
  game) for 3 s; a second tap confirms; taps within 350 ms of arming are ignored; any board/rack interaction or a turn change
  disarms, and a tap that crosses the clock's zero never passes twice.
- **Exchange explains itself**: with fewer than 7 tiles in the bag it is dimmed but tappable and says why.
- **Toasts never sit on the squares in play**: they float in the free felt above the names where there are 48 px of it, else just
  inside the board's top edge (the bottom one while my own tiles lie at the top; they move there when I lay one under them),
  letting taps through. A move error goes away with the next tile or turn, and everything said about a game with that game.
- **Keep the screen awake** (Screen Wake Lock) while a game is in progress and visible, and while the host shows the invite QR.
  Two-player games hold it while connected; solo releases it after 5 idle minutes and takes it again on the next touch.
- **A tile is never a swipe**: iOS goes back a page with a finger that starts at the screen's edge, and took the leftmost tiles along.
  A touch on a tile, and one on the board, the rack or bare felt within 32 px of the left or right edge, belongs to the page (its
  `touchstart` is prevented). Android's edge swipe is the system's own: there the tile goes home, and the Back that follows is not
  acted on. Buttons at the edge work as before.
- **Back does what the arrow does**: it closes the camera, a sheet or Join, leaves pairing (to the board of a running game, else
  home) and the lobby, and opens the Menu over a game. Chrome on Android may skip an entry pushed without a tap, so two quick Backs
  can leave the app; the game is saved.
- **Your-turn cue in a hidden tab**: title gets a leading "● " and `setAppBadge(1)` in installed apps; cleared on return.
- **Screen readers** hear moves, turns, drawn tiles, the word in progress, the connection and the last 30 and 10 seconds from one
  polite live region. The big button's name begins with the words on it, for voice control. They also hear what the second press
  of an armed button does ("Remove? Press again to delete the saved game"). What lies under a stage or a sheet is `inert`. After a
  key press focus goes to the first control (on Home to the button used last, on the pair screen to the room code) and comes back
  to where it was; after a touch no ring appears (typing on a phone's own keyboard is not such a key press).
- **Text size**: sheets, toasts and Home follow the system's (iOS, up to 1.35×). Board, dock and scoreboard fill the screen as they
  are. **More contrast** and Windows' forced colours have their own rules (`ui/contrast.css`).
- **App icon and launch**: an ivory A on felt, drawn from `scripts/icon.svg` (see `scripts/README.md`), and launch images in the
  day's green, so opening the app never flashes white (iOS keeps the image from when the app was added, whatever the theme). The
  iPhone Duo's is plain felt: iOS stretches one image over both of its screens. The first launch after adding the app still
  shows white for a moment. Shortcuts on the icon open Solo and Host (Android, desktop); Solo resumes a saved game, and Host
  stops at Home when a game with a friend is unfinished.

## 5. Left out on purpose

BINGO overlay text and confetti, a chime on every move, sound themes, sampled audio (fallback if synthesis sounds cheap on hardware;
same API, five takes are about 7 kB), the iOS hidden-switch haptic trick, rules chips on the Pair screen, a guest "suggest rules"
intent, View Transitions, emoji reactions, local notifications, best-move hindsight.

Turned down in the 2026-12-22 pass:

| Idea | Why not |
| --- | --- |
| Solo untimed by default, with its own timer setting | The one timer chip on Home would no longer describe Solo. An idle solo turn now waits instead, with no new setting. |
| Undo toasts for a replaced or removed game | A second pattern beside the armed button Pass already uses. Two slots plus asking prevent the loss instead of repairing it. |
| Applying a waiting update at launch | An automatic reload can hit a join, a pairing or another tab. The gold dot and the Menu's first row are enough. |
| Screenshots in the manifest | Large images only Android's install dialog shows, stale with every visual change. |
| A score breakdown (popover, or holding Play) | A hidden gesture with new text. The live `+N` and the red line around a word answer the common questions. |
| Tapping a placed blank to change its letter | Breaks the one rule that a tap on my own tile takes it back, to save a tap in a rare case. |
| A drag loupe | The finger does not cover the tile, and the ring in the square's colour shows the target. |
| The landscape score sheet in the tall phone's free band | A block of text in the calmest part of the screen; the larger scoreboard uses the space better. |
| "Almost there…" while linking takes long | More text without information. |
| A countdown line on Play in the last seconds | It would look like the armed Pass's line on the same button. The ledge's lip drains instead. |
| Nudging an open sheet when the turn arrives | A moving target under the finger. Its head line changes and is announced. |
| Lowering the rack while waiting | It would fight the moves of shuffle, recall and the deal. |
| Right-click or double-click recall | A click on a placed tile already recalls it. |
| Scaling scoreboard and dock with the system text size | Their heights are part of the no-scroll formula. |
| A larger floating tile on the folded phone only | A 5 px special case for one layout. |
| A share target in the manifest | A join link already opens the app. |

The score chip flying to the scoreboard was left out of the first design (the panel split on it: the in-place chip plus count-up
says the same where the eye already is). It is now in, as the player's choice: the **Score flight** switch, on by default and off
under reduced motion.

## 6. Architecture

- `src/ui/events.ts`: `diffEvents(prev, next): UiEvent[]`, a pure diff of consecutive AppStates (nothing on the first render or a
  role change except a silent deal). `src/ui/index.ts` computes it once per render and passes it to `fx.handle` (sound, haptics),
  the announcer and the views that animate. It holds two things back: a lost link until it has lasted 1.5 s, and the end of a game
  until its last word has been seen (the views then get a derived state without the results and the leftover tiles).
- `src/ui/flight.ts` flies the score chip in a fixed layer of the game screen. `board.update` returns the flights it started, so
  `game.ts` holds each plaque's count-up until the board reports that chip's landing (a lost one is released after 3 s).
- Gestures play their cue at the call site (`fx('pick')` from the drag lift hook, `fx('place')` after an accepted placement, etc.).
- Time cues come from `frame()` in `index.ts`: with every frame during the 3-2-1, else once a second while a clock runs.
- Styles: see ARCHITECTURE.md for which file holds what.
- On this device only (`localStorage`): `scrabble.prefs`, `scrabble.best` (solo records), `scrabble.hinted` and `scrabble.hints`
  (the first game's hint).
