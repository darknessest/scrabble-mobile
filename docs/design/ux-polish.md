# UX polish: setup, motion, sound, native niceties

Decided 2026-12-21 from a design panel (three Claude Opus proposals judged by two Opus judges, plus a GPT Sol proposal, with web
research on Wordfeud, Words With Friends 2, Scrabble GO, Letter League, chess.com/lichess and Apple/Material guidance). The
"quiet luxury" proposal won both judges; the best ideas of the others are grafted on below. The felt table stays the only theme:
every addition is something a real table has (a hand that is dealt, tiles with weight, a scorekeeper who counts up, house rules
the host can change until both players are ready).

Constraints kept from `mockup-rationale.md`: no cards, the game screen never scrolls and the board keeps its size, minimal text,
the fixed felt palette, 44 px targets, aria labels, `prefers-reduced-motion`.

## 1. Setup flow

**Rules line.** One component (`src/ui/rules.ts`) shows the rules everywhere as a row of 44 px chips. Each chip is a label with an
invisible native `<select>` on top (font-size ≥ 16 px so iOS does not zoom), so iOS, Android and desktop open their own pickers
with keyboard and VoiceOver support. Options: Timer `Off, 1:00 … 10:00` (one-minute steps; Off keeps the last seconds),
Min word `2+ … 7+`, Tile set `EN / RU / RU strict` (one merged chip, so the gate row fits 402 px). A chip whose select has focus is
never re-rendered (an incoming state must not close an open picker).

- **Home**: resume strip, `[avatar][name][EN|RU tiles]` (unchanged), the Solo / Host / Join tiles, then the rules line
  `[timer][min word]` plus `[RU words]` when RU is chosen. It replaces the collapsed `<details>` options row (steppers and switch
  removed). Choosing a value writes prefs at once. Solo is still one tap and the rules were in view the whole time.
- **Pair screen**: unchanged on purpose (the QR needs every pixel on Duo folded). Polish only: the QR fades in when loaded, the room
  code tiles deal in, the copy icon turns into a check for 1.2 s.
- **Ready gate (lobby)**: avatars · ring · avatars, then the rules line (tile set, timer, min word), then Ready, then the status
  line. The host edits every chip until the countdown starts (`setSessionSettings`); the guest sees them read-only (no chevrons). A
  change clears both Ready marks; on the guest the changed chip flashes gold (600 ms), a soft tick plays and an aria-live region
  announces it. No toast. Chips lock during the 3-2-1. Each player can tap their own name under their avatar to edit it inline (a
  guest who came from a link is no longer stuck as "Guest").
- **Host's Ready waits for the host's dictionary** (the host judges every word; without it every move fails `no_dictionary`).
  While it downloads, a gold bar runs under the tile-set chip and Ready is disabled. On a download error Ready reads "Retry" and
  retries the download. The guest's Ready never waits for a dictionary.
- **Stale consent**: the guest's ready and rematch intents carry the session `rev` and the rules it was shown; the host ignores one
  older than its last rules change or for rules other than its current ones (a host restart that lost its last save re-issues
  revs). Missing `rev` or rules are accepted (older builds behave as before; `PROTOCOL_VERSION` stays 2).
- **Before Go the rack shows seven empty wells**, so a provisional or re-dealt rack never flashes behind the scrim. At Go the hand is
  dealt with the deal animation.
- **Between games**: the game-over stage shows the rules line too. The host (or the solo player) can change it before Rematch /
  Play again; a change clears the other player's rematch flag, so the rematch handshake is the consent. Solo's button reads
  "Play again".

Store: `setSessionSettings(patch)` is allowed for the authority only, either before start (host, `!started`, no countdown) or after
the game ended (host or solo, before the rematch is agreed). Before start a tile-set change re-deals (`newGame`, same session id,
`moveNumber` 0); a min-word change patches `game.rules`; the timer is session settings only. Prefs are written too, so the next game
remembers. `markRematch` builds the next game from `session.settings`.

## 2. Motion

Timing tokens live in `src/ui/motion.ts` (`T`) and CSS custom properties: ease-out `cubic-bezier(.2,.8,.2,1)`, ease-in
`cubic-bezier(.4,0,1,1)`, fly `cubic-bezier(.45,0,.2,1)`. Everything is transform/opacity only, 120–320 ms (the score flight
440 ms), never blocks input, and animates individual `translate` / `scale` properties so the existing transforms on `.rt.sel`,
`.rt.x`, `.tile.pend` and `.fly` keep working. One-shot classes remove themselves on `animationend` or a timeout fallback. Under
reduced motion, movement becomes a 120 ms opacity fade (durations of 1 ms keep `animationend` firing); infinite pulses become
static; the spinner keeps spinning.

| Moment | Motion |
| --- | --- |
| Hand dealt (start, Go, rematch) / refill after a move or exchange | New tiles rise from behind the ledge, 200 ms with a small overshoot, 45 ms stagger. Refill animates only new ids and waits for my word to stamp (and its bingo), so it rises with its own deal cue. Resume deals silently. |
| Tile lands (tap, drop, move) | Scale 1.12 → 1 into the pending lift, 130 ms. A dropped ghost glides into the target cell (~140 ms) instead of vanishing; an invalid drop glides back to its source (180 ms). |
| Drag over the board | The floating tile eases toward cell size so the neighbourhood stays visible; the hovered cell keeps its premium colour and gets a gold inset ring. |
| Shuffle / reorder | FLIP glide to new slots, 220 ms; shuffle adds a 0–30 ms random delay per tile. Cancelled on pointerdown; skipped while a tile is lifted. |
| Recall | Tiles glide from their board cells back into their rack slots, 200 ms, 25 ms stagger. |
| Your move accepted | Tiles stamp (1 → 1.05 → 1, 150 ms, 35 ms stagger in reading order) and take the last-move face. |
| Opponent's move | Tiles drop in (scale 1.2 → 1, opacity from 0 or from the ghost's), 180 ms, 60 ms stagger. |
| Score | A `+N` chip pops on the word's last tile (120 ms). With **Score flight** on (the default) it holds there to be read (200 ms), then flies to the scorer's plaque score (my word to mine, the opponent's to theirs): 440 ms, ease-in-out, drawing in to 80 % (never taller than the score) and dissolving into it over the last 160 ms. The plaque counts up (380 ms) and bumps, and its last-turn line changes, as the chip lands, not before: 1.2–1.45 s from stamp to bump for my words, up to 1.6 s for a seven-tile word of the opponent's. Words in quick succession fly in the order played, at least 160 ms apart, and each landing counts to the score with that word in it. Catching up on several moves at once (a phone that was asleep), only the newest word flies; earlier ones appear together, within a seven-tile word's time, and their points count at once, or with the chip where it flies to the same plaque. The chip flies as a copy in a fixed layer above the board and plaques (no pointer events, measured at flight start); a hidden tab, a resize or rotation mid-flight, reduced motion switched on, a sheet, leaving the game or a new game lands every flight at once. With the switch off or under reduced motion, as before: the chip rises in place and fades (≈800 ms; reduced motion: still, then fades) and the plaque counts up at once. Screen readers get the final value at once. Bingo: gold chip (in flight too) plus a light sheen across the seven tiles. No overlay text, no confetti, no sound of its own. |
| Live score badge | Re-pops when its value changes while building a word. |
| Invalid Play | Pending tiles shake (±3 px, 280 ms). |
| Turn change | The plaque underline draws from the outer edge (220 ms). Pass / exchange / timeout show a small icon rising from that player's plaque. |
| Sheets | Exit animations (slide down / out right, 180 ms); swipe down on the grabber or header to dismiss (30 % of height or a flick). Reopening mid-exit cancels the exit. |
| Toasts | Exit fade (160 ms). |
| Ready gate | Check marks pop; each countdown digit settles from 1.3×. |
| Game over | Crown drops in; final scores tick from the pre-adjustment totals. |
| Press feel | Mode tiles, Play, dock icons and letter tiles scale to 0.97 while pressed; rack tiles lift 3 px with a deeper shadow. |
| Screens | Flow screens fade and rise 8 px on entry; the game screen fades only (the fixed drag layer must not get a transformed ancestor). |

## 3. Sound and haptics

- **Synthesized in code** (Web Audio): wood-block voices (filtered noise transient plus decaying inharmonic sine modes) rendered
  into AudioBuffers once, played with ±4 % rate and ±1.5 dB jitter so repeats never sound mechanical. Zero asset bytes, works
  offline, no precache change. Musical notes only for bingo and game end.
- **Default off** (sounds are optional: a fresh install is silent), one **Sound** switch in the Menu (reachable from Home and the
  game), remembered per device. Levels are soft.
- `navigator.audioSession.type = 'ambient'` (when present) before creating the context, so iOS mixes with music and obeys the
  silent switch. The context is created/resumed only on real activation events (`pointerup`, `touchend`, `click`, `keydown`; a touch
  `pointerdown` does not count), resumed whenever it is not running, suspended while the page is hidden. Turning Sound on plays a
  preview on that same tap. Nothing plays while hidden; `fx` never throws.
- Events: pick, place, rack, recall, shuffle, commit, reveal (doubles as the your-turn cue), bingo, invalid, exchange, pass/timeout,
  your-turn ding (only when the turn came back without a reveal), deal, countdown ticks, last-10-seconds clock on your own turn,
  ready / rules tick, guest joined / link lost / restored, win, lose/draw. Several moves arriving in one frame play one cue.
- **Vibration** switch (default on) only where `navigator.vibrate` exists (Android): short pulses for place, commit, reveal-to-your-
  turn, invalid, bingo, Go, low time, win. iOS has no vibrate API; the Menu's switches are real `<input type=checkbox switch>`
  elements, so iOS 18+ gives the system haptic on them. The hidden-switch trick is not used.
- **Score flight** switch (default on), after Sound and Vibration in the Menu, remembered per device and never sent to the other
  player: the score chip flies to the plaque (section 2). Under `prefers-reduced-motion` it shows off and disabled, with a muted
  "Off with reduced motion" under its label (also the switch's description for screen readers); the stored choice is kept, so
  turning reduced motion off brings it back. The Menu follows the setting live, even while open.

## 4. Native niceties

- **Unseen tiles**: the bag counter is a button that opens a paper sheet with the alphabet as tiles, each with its remaining count
  (tile set − board − your rack; dimmed at 0), "43 in bag · 7 with Sam". No protocol change.
- **Pass confirms on the big button**: first tap on Pass turns Play into a gold "Pass?" ("End game?" when this pass would end the
  game) for 3 s; a second tap confirms; taps within 350 ms of arming are ignored; any board/rack interaction or a turn change
  disarms.
- **Exchange explains itself**: with fewer than 7 tiles in the bag it is dimmed but tappable and says why.
- **Keep the screen awake** (Screen Wake Lock) while a game is in progress and visible, and while the host shows the invite QR.
  Two-player games hold it while connected; solo releases it after 5 idle minutes and takes it again on the next touch.
- **Back gesture closes sheets**: opening a sheet (menu, blank picker, unseen tiles, game over) or the Join screen pushes a history
  entry, so Android back / browser back closes it instead of leaving the app.
- **Your-turn cue in a hidden tab**: title gets a leading "● " and `setAppBadge(1)` in installed apps; cleared on return.

## 5. Left out on purpose

BINGO overlay text and confetti, a chime on every move, sound themes, sampled audio (fallback if synthesis sounds cheap on hardware;
same API), the iOS hidden-switch haptic trick, rules chips on the Pair screen, a guest "suggest rules" intent, View Transitions, a
live parting gap in the rack while dragging, a drag loupe, emoji reactions, local notifications, a score breakdown popover and
best-move hindsight, a first-run gesture hint.

The score chip flying to the scoreboard was left out of the first design (the panel split on it: the in-place chip plus count-up
says the same where the eye already is). It is now in, as the player's choice: the **Score flight** switch, on by default and off
under reduced motion (sections 2 and 3).

## 6. Architecture

- `src/ui/events.ts`: `diffEvents(prev, next): UiEvent[]`, a pure diff of consecutive AppStates (nothing on the first render or a
  role change except a silent deal). `src/ui/index.ts` computes it once per render and passes it to `fx.handle` (sound, haptics) and
  to the views that animate (`game`, `ready`, `over`).
- `src/ui/flight.ts` flies the score chip in a fixed layer of the game screen. `board.update` returns the flights it started, so
  `game.ts` holds each plaque's count-up until the board reports that chip's landing (a lost one is released after 3 s).
- Gestures play their cue at the call site (`fx('pick')` from the drag lift hook, `fx('place')` after an accepted placement, etc.).
- Time cues come from the existing frame ticks (countdown digits, last 10 s).
- The store changes only for the lobby (`setSessionSettings`, the `rev` and rules the ready and rematch intents carry).
