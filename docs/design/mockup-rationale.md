# Opus — "Felt table" rationale (mockup: opus.html, views via #game #home #menu #pair #over #blank, extras #bad #swap #wait #ready #lost #join #blank-ru)

This is the rationale of the first design, kept as it was written. The game has moved on since; [ux-polish.md](ux-polish.md)
describes what is built, including the sizes every layout is checked at. Where the two differ:

- **Device classes.** The real iPhone Duo is not 626×890 open: it is 669×951 (or 867×669 on its side, beside the system's status
  strip). Folded, the installed app gets 382×678 of its 466×678 screen, so it plays in the tall phone arrangement (board 374). The
  squat arrangement serves 466×678 and, new, the near-square 594×466 of the folded phone on its side (board 336, was 224 with the
  side panel).
- **Squat dock.** Two buttons that follow the state (Play, or ⋯ with Exchange and Pass while nothing is placed; Cancel, Recall or
  Shuffle), instead of Play plus a ⋯ that hid all four tools.
- **Scoreboard.** In portrait it grows with the height that is left (scores up to 48 px, each player's last word). Names turn gold
  only in two-player games.
- **Pending tiles** have a gold ring until they form a checked word; red appears only on a word that is wrong, 700 ms later. The
  "+24" chip sits above or beside the word's end, not on its last tile.
- **Toasts** float in the free felt above the names and cover the board's top edge only where there is none.
- **Reconnecting** is no overlay any more: the big button and the friend's plaque say it, and the board stays usable.
- **Home** has up to two resume strips, the three tiles stand on a wooden ledge, and the options are a line of chips. The
  offline pairing steps are two phones and an arrow instead of numbered circles.
- **Palette.** There is a second one for the night (`src/ui/dark.css`); the one below is the day's.

**Idea.** The screen is the table: green felt, a board, a wooden rack, a scoreboard, and nothing else. No cards, no headings, no visible tech. One flat grid (`#s-game`) with every piece as a direct child is rearranged by media queries only. The board size is one CSS variable: `--bs = min(free width, 100dvh − safe-area insets − fixed chrome heights)`, and the board row is exactly `--bs` tall, so the screen cannot scroll. JS only fills in mock data and switches the hash views.

**Layout per device class** (board px at no insets → with typical PWA insets)
- **Tall portrait** (aspect ≤ 3:5 — iPhone 17/18 at 402×874, SE at 375×667): scoreboard (spare height goes here, bottom-aligned) / board 394 (26 px cells), or 367 on SE / rack (51 px tiles) / dock. The board sits right above the rack so drags are short; leftover felt goes under the status bar, which is the hardest area to reach.
- **Squat portrait** (aspect 13:20–21:20, height ≤ 760, width ≥ 460 — Duo folded 466×678, or a phone with browser toolbars): rack and Play share one row (Play turns into a stacked "Play/+24"), and Recall/Shuffle/Exchange/Pass fold into a "⋯" popover. That frees about 50 px, so the board is about 458 px (98% of the width) instead of about 410.
- **Roomy portrait** (Duo unfolded 626×890): same stack, board 618 px (41 px cells), tiles capped at 58 px.
- **Landscape** (aspect ≥ 21:20 — Duo unfolded 890×626, desktop): board on the left at full height minus padding. A 332–420 px panel on the right holds scoreboard / two-column score sheet (latest move at the bottom, top edge fades) / rack / dock. Board about 520 px.

**Game screen pieces.** Scoreboard `[bag 43] [Alex 142 ▸] [◂ 1:37] [118 Sam] [≡]`: the active player gets a gold name and underline, and a caret on the clock points at them. In tall and landscape layouts each player also shows their last word ("HOUSE +16"). Pending tiles have a green ring and a "+24" chip on the last tile. Invalid tiles get a red tint and ring, the Play button shows "ⓘ Play", and tapping it gives the reason as a toast. The opponent's last move has an amber face and ring. Opponent drafts are dashed, translucent, slowly pulsing tiles. Dock order is `[Exchange][Pass] [PLAY +24] [Recall][Shuffle]`: actions that give up the turn sit on the left, rack tools on the right under the right thumb. Exchange mode lifts the picked tiles with a check mark and Play becomes "Exchange 2". The toast is absolutely positioned over the top of the board, so nothing moves.

**Sheets/overlays.** The menu is an ivory "score pad" sheet (a side sheet in landscape) holding: connection status in plain words, a two-column score sheet with a red margin rule, read-only setting chips (EN · 5:00 · 2+), Leave, and **Advanced** collapsed underneath (dictionaries + download, connection details + resync, logs, version + update). The blank picker is a paper sheet of tile buttons in 7 columns (26 EN letters / 33 RU letters, Ё placed after Е). Game over, Ready (3-2-1 ring) and Reconnecting are drawn straight onto a dark scrim, not inside a card.

**Home.** Resume strip (▶ plus scores, × to discard) → name field next to EN/RU tile toggles → three big ivory "tiles": Solo / Host / Join → one collapsed options row whose summary shows the current values ("5:00 · 2+ letters"). Host: a QR as large as it can be, the room code as tiles with copy/share, and "Waiting…". A Code / Same Wi-Fi switch moves to the offline two-step flow (1 → 2, "Scan reply"). Join: one big Scan tile, then a code field.

**Tokens.** Felt `#1E4D3B` (hi `#245A45`, lo `#163C2E`, deep `#10291F`) · text `#F3ECDA` (8.1:1) · muted `#B9CFC2` (5.9:1) · gold primary `#E8B83D` with ink `#2A1A0A` (9.3:1) · square `#EEE3C6`, grid line `#CDBB92` · TW `#C9302C`/`#FFF3EE` · DW `#F3A9B5`/`#7A1E2E` · TL `#2C64B0`/`#FFFFFF` · DL `#A9D5EE`/`#173A5E` · tile `#F8EBC9→#EBD3A0`, edge `#B98E52`, ink `#2A1D10`, blank-letter `#9B3B2A` · last move `#FBE29A`, ring `#C98A1C` · valid `#177A42` · invalid `#B3261E` · rack wood `#7A4C2A→#4F2F18` · paper `#F6EFDE`, ink `#2A1D10`, muted `#6B5B45` (5.7:1), rule `#E2D6BC`. Every text/background pair passes AA. The palette is fixed and has no light/dark variants, because the table is the theme.

**Type.** System stack only (`-apple-system, "SF Pro Text", "Segoe UI", Roboto, …`), and `ui-monospace` only for the room code and version. Tiles use 800 weight. All numbers use `tabular-nums`, so scores and the clock don't jitter. Board type is sized in `cqw`, so it scales with the board. Premium labels (TW/DW/TL/DL; would be localised for RU) hide below a 330 px board, leaving colour alone.

**A11y/motion.** Rack tiles, dock buttons, sheet rows and letter tiles are ≥ 44 px. Every icon-only control has an aria-label (Play reads "Play WHIP for 24 points"). Board cells are buttons labelled like "K14 E (last move)". The focus ring is gold. `prefers-reduced-motion` turns off every animation (toast, sheet, ghost pulse, spinners).

**Removed on purpose.** All headings ("Board", "Rack & Actions", "Scores & Status", "Session"). The status pills (Online, EN ✅ RU ❌, P2P). The Setup/Update/Sync/Hide-logs buttons. Raw SDP text boxes (replaced by QR + short code, with copy kept in Advanced). The log panel, the version line and the stats card during play (stats appear only at game over). The "Rack owner" label. The word "Confirm" (now "Play +24"). The separate "Clear" button (now an icon, Recall). The old Minutes field (now a stepper inside the options).
