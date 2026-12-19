# Chess fair play: plan (2026-11-02)

Status: Phase 1 is live on prod since 2026-11-02, logging only. Phases 2 and 3 aren't started. Nothing here bans anyone yet.

## Goal
Find people who consistently play ranked chess with an engine. Their risk score builds across games. At full certainty they lose every ranked game, their alts go with them, and everyone who lost rating to them gets it back.

A wrong ban takes all of that from an innocent person, so nothing bans anyone until the numbers have been checked against real human games. The coin sweep on 2026-11-02 had to unban 128 accounts: that's the mistake to avoid here.

## What it can and can't do
- It catches sustained use: someone who follows an engine for most of their moves, across many games.
- It won't reliably catch someone who uses an engine for one or two moves a game, or who copies a deliberately weakened engine. No server-side method does.
- It can't stop anything from happening. A phone beside the Chromebook is invisible to us, so this is detection after the fact.
- "Full certainty" is a statistical claim, not proof. Here it means a score that no human history in the calibration ever reached. That's why every ban can be appealed and undone.
- Tab focus tracking is left out. The client reports it, so it can be faked. It could be added later as extra evidence, never as grounds on its own.
- Only chess produces evidence. See "Not covered".

## Prod today (read 2026-11-02 18:36 UTC, about 10 hours after chess's first game)
| | |
| --- | --- |
| Ranked chess games finished | 63 (about 150 a day), 8 of them aborted before a first move |
| Length of those games | average 28 plies (half-moves), 39 reached 20 plies, longest 87 |
| How they ended | out of time 25, resignation 19, checkmate 11, aborted 8 |
| Highest chess rating | 1046, across 96 rating rows |
| Other ranked games finished | connect4 87, seabattle 36, checkers 26, reversi 6 |
| The box | 40 cores, load about 10, 35 GB of memory available |
| Stockfish | not installed; apt offers `17-1build1`, which would put it in `/usr/games` |

What this means for the design:
- Volume is tiny. At an estimated 0.5 s per ply it's under an hour of one core a day. The per-ply time is a guess until it's measured on the box.
- Games are short, so a verdict needs several games, which suits a score that builds up.
- There's no baseline yet. Chess has been live for hours, so we can't know what normal looks like here until shadow mode has run.

## Why matching moves isn't enough
"Similar moves consistently" is the right idea, but a raw match rate flags innocent people:
- Everyone plays the same openings, and those moves match.
- Recaptures and forced moves match for anyone.
- Once a game is won, many moves are fine, and matching means nothing.
- A weak opponent who hangs a queen makes the best move obvious.

So each position is filtered first, and **what a move lost decides the score, not whether it matched** (see "What testing showed").

**Skip a position when:**
- it's in the first 4 moves per side (there's no opening book, so this stands in for one)
- there's only one legal move
- the game is decided: a forced mate, or a score at the 1000 cp cap (a cp, or centipawn, is 1/100 of a pawn)
- the best move is obvious: it's far ahead of the second best (300 cp or more) and a shallow search already finds it

**Per side, per game, record:**
| Number | Meaning |
| --- | --- |
| `counted` | positions that survived the filter |
| `near` | moves that lost 10 cp or less |
| `slips` | moves that lost 50 up to 200 cp |
| `blunders` | moves that lost 200 cp or more |
| `acpl` | average centipawn loss per move, capped at 500 on any one move |
| `t1`, `t3` | moves that matched the engine's first choice, or its top three. Evidence only. |
| `hardSeen`, `hardHit` | positions with at least a 20 cp gap where a shallow search picks a different move from the full search, and how often the player found the full search's move. Evidence only. |
| `spent` | server-measured ms per move. Evidence only. It's in from day one because it can't be backfilled. |

Loss comes from the move's own line when it's among the top three, and otherwise from consecutive evals (the eval after a move is the negative of the next position's), so it needs no extra search. The shallow pick comes from the same search's depth 6 line.

## What testing showed
Before writing this section, the score was built on matching the top move and finding hard moves. **Run on real engine games, that score left a pure engine at 0 and flagged nobody.** An engine on other settings often picks a different move of the same value, and that scored as a miss. So the filter and weights were redone from measurements.

44 games on Stockfish 19, 88 sides, reviewed at 300,000 nodes. The players are stand-ins, not people: "engine" is 200,000 nodes, "weaker setting" 15,000, "half" follows the engine on half its moves, "club" is a 300-node search with 12% random moves, "beginner" is mostly random.

| Player | Moves within 10 cp | Lost 50 to 200 | Lost 200+ | Avg loss | Top move | Median games to reach 100 | Peak over 300 games |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Engine | 86% | 0% | 0% | 4 | 73% | 4 | always over |
| Weaker setting | 79% | 5% | 0% | 9 | 58% | 4 | always over |
| Half | 71% | 10% | 5% | 33 | 64% | 34 | always over, eventually |
| Club | 54% | 20% | 7% | 49 | 41% | almost never | median 38, 99th percentile 74, highest 107 |
| Beginner | 25% | 38% | 15% | 101 | 19% | never | 0 |

The last two columns come from resampling each kind's game scores into 300-game histories, 2,000 times each.

- **Loss separates players far better than matching does.** The weaker setting matches the top move only 58% of the time, close to a club player's 41%, but almost never loses anything.
- **A tight "decided" limit threw away the evidence.** At ±600 cp an engine had 4 to 7 counted moves a game. Beating weak players, it often had none. With only mates left out it has about 11.
- **Hard moves aren't the strongest signal, which this plan used to claim.** Engines found more of them (73% at a 20 cp gap, against a club player's 40%), but a game has only one or two, far too few to carry a score. So they're shown to staff and left out of the score.
- **The half-cheat is slow to catch, as expected.** About 34 games. Using an engine less often is still the way past this.
- **What this doesn't show:** how real people score. The club stand-in plays nothing like a person, and its top end (107 over 2,000 long histories) already touches the line. Real human games are what Phase 2 is for.

## The risk score
Each counted move falls in one bucket by what it lost: near the best, a little off, a slip, or a blunder. Each bucket has a weight, and the score runs game by game, oldest first:

```
gameScore = clamp(sum of event weights, -CAP, +CAP)
score     = max(0, score + gameScore)
```

- **A weight is how much more likely that kind of move is from an engine than from a human:** roughly `ln(P(move | engine) / P(move | human))`. A move near the best counts up a little. A slip or blunder counts down hard, because engines rarely make one. The current weights (+5, -3, -30, -50, in tenths) were fitted to the stand-ins above. Phase 2 refits them with "human" meaning the strongest band in the sample, so a good player's normal games drift down.
- **It compounds, but it can pay off.** Engine-like games stack, and clean games lower the score. A plain running total would be wrong: anyone who played long enough would eventually cross the line.
- **The floor at 0 stops banked credit.** 200 honest games can't hide someone who switches on an engine tomorrow.
- **The per-game cap keeps one game from deciding.** Moves in a game aren't independent, so a single great game or a collapsing opponent can't get anyone near a ban.
- **It's derived, not stored.** It's recomputed from `chess_reviews`, so retuning the weights needs no migration. The latest value goes in the `chess_flag` event's `detail` for staff. Not in `risk_events.score`, which `recordRiskEvent` clamps to 0 to 100 because it's a sign-up score.

| Tier | Needs | Action |
| --- | --- | --- |
| Suspect | score at least S | Staff queue, where staff can ban from chess or from all ranked games |
| Certain | score at least C, at least 10 games and 120 counted positions | Automatic ban from all ranked games, plus the steps below |

The real S, C, CAP and weights come from Phase 2. `server/lib/play/review.ts` holds values fitted to the stand-ins (S 100, CAP 60) so shadow mode has something to rank people by. Those only decide who appears on staff's list. C has no value at all yet.

## How it runs
1. A ranked, non-aborted chess game of at least 20 plies ends. `finishMatch` in `server/routes/play.ts` adds two `chess_reviews` rows in the same transaction. They hold their own copy of the moves, because `play_matches` is deleted after 7 days.
2. A 30 s timer in `startPlay()` hands the oldest queued game to a Worker when it's idle.
3. The Worker owns one Stockfish child process, analyses every position, scores the game and posts the numbers back. It has **no database connection**.
4. The main thread does one short write.
5. Once a day, at a time that differs by day, a verdict pass adds up everyone with a game in the last 8 days and writes a `risk_events` row for anyone over the line whose numbers have moved. Running daily means nobody can tell which game or setting tripped it. The time comes from a hash of the date, so a restart can't skip a day, and a rerun adds nothing.

Choices, and what they avoid:
- **On the server, not in the browser.** A browser could report anything, and it would push GPL engine code and CPU load onto Chromebooks.
- **Not on the chat thread.** It's 96% busy, and a game takes seconds.
- **A Worker, not a new pm2 app.** `dbMaintenanceWorker` already does this (see `server/index.ts`), so there's nothing new to deploy or restart.
- **No database connection in the Worker.** A second writer risks `BUSY_SNAPSHOT` on the main connection's read-then-write transactions. Writing from the main thread also means `recordRiskEvent` and `writeAuditEvent` work as they are.
- **Stockfish as a system package, not an npm dependency.** It's much faster than WASM, adds nothing to `package.json`, and never ships to a client. The GPL only applies if we distribute it. "Stockfish" stays out of `src/`: staff screens say "engine".

Engine settings: `Threads 1`, `Hash 64`, `MultiPV 3`, `go nodes 300000`, `ucinewgame` per game, run under `nice -n 19`. Fixed nodes rather than a time limit, so a busy box doesn't change the numbers and a rerun for an appeal gives the same ones. That's checked: a rerun of a game gave identical numbers, on Bun 1.4.3 and on the pinned 1.3.11. The first run on the box should confirm the node count.

Failure behaviour, all tried against real Stockfish locally:
- Binary missing: logs once, tries again every 10 minutes, the queue waits, nothing users see breaks.
- A restart mid-game: the row is still queued and runs again. Stockfish exits when its stdin closes: it did when the server was killed with `kill -9` mid-search.
- A record that doesn't replay: the game is marked failed and not tried again.
- Falling behind: games wait. One core is the ceiling by design.
- The Worker dying is the one case left: it stays dead until the next restart, and games wait. Marked `ponytail:` in `reviewRunner.ts`.

## Alt detection
Reuses `findStrongAltLinks` (`server/lib/userDevices.ts`) and the link rules in `server/lib/coinGuard.ts`, read through `linkedTo()` in `play.ts`, which already caches them for 10 minutes. Its cache has to keep each link's kinds, not just the ids. `isSameMachine` needs exporting. Schools are already excluded: `findStrongAltLinks` classes each address by `networkClass`.

| Link | Score | At a ranked ban | Later, when it tries to play |
| --- | --- | --- | --- |
| Same machine (`did`, `fp`, `hw_net`) | Games pool into one score, so splitting games across alts doesn't help | Gets its own ban row and its own appeal | Refused, and gets a ban row |
| Other strong link (`isCoinLink`) | Separate | Nothing | Can play, but the match goes unranked |
| Shared provider only (`hw_asn`) | Separate | Nothing | Nothing |

- **New accounts are covered.** A fresh account on a banned device links the moment it's seen, and the check at the seat catches it. Each hit writes a `ranked_ban_evasion` risk event.
- **Staff can see it.** Bans and evasion attempts are `risk_events` rows on every account involved, with `linkedUserIds` in the detail. Check that the dossier (`buildRawDossier`) shows the new event names.
- **Unranked hits the whole table.** It uses the existing `linked` argument to `begin`, the same as linked accounts today. That's what protects a duel opponent's rating, but it also unranks a group game.
- **It stays out of chat. No `watchAccount`, no `banAccount`.** `banAccount` bans devices and watches links. A watched account has its coin moves refused and is screened harder, which can end in a chat ban. Chess cheating isn't a chat offence, and `coinGuard.ts` already notes that a home network is a sibling as often as an alt.

## Getting rating back
`play_seats.rating_delta` can't do this: seats are deleted with the match after 7 days. So:

1. **`play_rating_log`** (`match_id`, `user_id`, `opp_id`, `game`, `delta`, `at`, `refunded_at`), one row per seat, written in `recordRanked` in the same transaction, for every rated game, not just chess. `delta` is what actually moved (`next - rating`), not `change`, because `RATING_FLOOR` can make those differ. Kept 180 days.
2. **`refundOpponents(tx, bannedId, games)`** runs in the same transaction as the ban. For each row where `opp_id` is the banned account, `delta` is negative and `refunded_at` is empty, it gives back the rating, takes one off `losses` and stamps `refunded_at`. The stamp is what stops a second ban paying twice. Clear `boardCache` afterwards.
3. **Who gets it:** only people who lost. Anyone who beat them keeps what they won. An opponent who is also banned gets nothing.
4. **Scope:** a chess ban refunds chess, a ranked ban refunds every rated game. A linked account's opponents are refunded only if that account's own score is above 0: a sibling with clean games took nothing from anyone.
5. **Undoing a ban:** `play_bans.ratings` holds a snapshot of the person's rating rows, restored when the ban is lifted. Opponents keep their refund, since they did nothing wrong. That inflates ratings slightly, which is the better side to be wrong on.
6. **No notification** to the people refunded. Add one if it's wanted.

## Phase 1: shadow mode (no bans, nothing users can see)
**Live at 4b2e81a7, since 22:52 UTC on 2026-11-02.** Stockfish went on at 23:07 UTC, and the worker found it at 23:13 with no restart. Both tables backfilled themselves on that first boot (`runMigrations()`, insert-or-ignore): 78 ranked chess games queued, and 401 rated games in the rating log.

First real numbers, from 6 sides of 3 games: average loss 58 to 190, 27% to 57% of moves near perfect, 0 to 6 blunders. That's human-looking and far from an engine's 4, but it's far too few games to calibrate anything.

What's on `main`: f9b48c9e and 9a972242 (rating log), bb946baf (review engine), 01898972 (Risk console's Chess tab), then a follow-up moving the score onto per-move loss. Checked end to end locally: a game queued in the dev database was picked up by the running backend's worker and saved, and real engine games fed through the real verdict pass flagged the engine and the weaker setting and nobody else. Time was 590 ms per position on an M4 Pro at `nice` 19, and about 0.7 s on prod's Xeon with Stockfish 17.1 (the first three real games: 201 positions in 137 s). At 28 plies a game and 150 games a day that's about 50 minutes of one core a day.

1. `server/lib/play/chess.ts`: add `spent: number[]` to the state, written in `play()` (`s.spent ?? []` for games already running). Add `replayMoves(sans)`, which walks from the start using `legalMoves` and `sanOf` and returns UCI moves. It serves the Worker, backfill and calibration, so no second copy of the moves goes in the state. The `view` must not expose `spent`.
2. Schema, in one commit with its `runMigrations()` statements: `play_rating_log`, and `chess_reviews`, one row per side.
   - Key: `match_id`, `seat`. Also `user_id`, `status` (queued, done, failed), `at`.
   - Game: `moves`, `spent`, `rating`, `opp_rating`, `place`.
   - Results: the numbers above, `plies` (per-ply evidence, so weights can be retuned without re-running the engine), `engine` (version and node count, because numbers from different settings don't mix).
   - Indexes: partial on queued rows, and `(user_id, at)`.
   - Retention: 180 days in the existing play sweep, like `risk_events`, except for banned accounts.
3. `server/lib/play/review.ts`: the pure scorer and `riskScore(rows)`; pooling same-machine accounts is in `runChessVerdicts`. Tests use recorded engine output, so `bun test` needs no binary. They pin that clean games lower the score, the floor holds, and no single game can move it past CAP.
4. `server/lib/play/reviewWorker.ts`: Stockfish over UCI, feeding `position startpos moves ...` so it can see repetitions. Add `STOCKFISH_PATH` to `.env.example`, because `/usr/games` isn't on pm2's PATH.
5. The hook in `finishMatch`, the timer in `startPlay`, and the daily verdict pass, which writes `recordRiskEvent({ event: "chess_flag", enforced: false, ... })`. `enforced: false` already means "what would have happened".
6. The backfill of finished ranked games still in `play_matches`, which became a first-boot statement instead of a script someone has to remember.
7. A Risk console section modelled on `/api/mod/risk/coin-blocks` (`server/routes/risk.ts`, `src/components/risk/RiskConsole.tsx`): flagged people, their numbers, each game's move list, and any linked accounts. Checked in `cherri`, `light` and `mono`, and at phone width.

How it's installed on prod: `NEEDRESTART_MODE=l apt-get install --no-install-recommends stockfish`, then a symlink, `/usr/bin/stockfish -> /usr/games/stockfish`. v3's PATH has `/usr/bin` and not `/usr/games`. The symlink is instead of setting `STOCKFISH_PATH` in `.env`: that would have meant restarting chat, and the worker retries every 10 minutes, so this took effect with no socket dropped. `STOCKFISH_PATH` still overrides it if it's ever needed. A newer Stockfish would change the numbers (`engine` on each row says which it was), so don't upgrade it casually.

Done: real games on prod get rows with numbers, the rating log is filled, chat's loop stayed at 1.6 ms p50 and 43 ms p99 with the engine working, and Stockfish 17.1 reads the same way 19 did. Not checked: the Chess tab on prod with a staff login (locally it was), and the first daily verdict pass there, which hadn't run yet.

## Phase 2: calibrate (still no bans)
Two offline scripts in `test/perf-bench/` (gitignored), running the real scorer:
- **Humans:** about 5,000 rated blitz games from a small old month of the Lichess open database (CC0), across rating bands. **Use whole player histories, not just samples of games.** A compounding score's false-positive rate grows with games played, so what matters is whether anyone ever reaches C over a long history.
- **Engines:** self-play at full strength, at `Skill Level` 10 and 15, at fixed depths 8 and 12, and following the engine on only half its moves, against a weak opponent. This measures what we catch and how many games it takes and, just as useful, what we miss.

Set the weights from those two samples, then set C and S. Plus at least 2 weeks of prod's own shadow data, with staff reading the top 20.

Go or no-go for auto-ban: no human history reaches C (any hit gets read by hand, since the sample may hold real cheaters), and full-strength engine play nearly always does within about 10 to 20 games. Write the final numbers and the measured rates here. If C can't be made clean, auto-ban stays off and staff decide.

## Phase 3: enforcement
1. `play_bans` (`user_id`, `scope`, `reason`, `warning_id`, `ratings`, `by`, `at`), key `(user_id, scope)`, permanent until lifted. `scope` is `chess` or `ranked`. `by` is a username, `auto`, or `linked:<id>`.
2. `refuseBanned(tx, actor, game)` beside both `refuseSecondGame` calls, so it covers create and join. A `ranked` ban refuses every game except Word Spy and solo games, where nobody's rating is at stake. It's a key lookup inside the transaction. Watching stays allowed, because a watcher never gets there.
3. The alt checks from "Alt detection". `linkedTo` is async, so same-machine refusal goes in a shared check before the transaction: `joinDenied` on join and the same call on create. Unranked goes through `anyLinked` in `/start`, the only multi-seat caller of `begin`.
4. A ban takes every affected rating off (a ranked ban takes all of them), through the code `/api/mod/play/remove-score` already uses, pulled into one helper. It then runs `refundOpponents`.
5. `recordRanked` skips any match with a banned seat, so a game already running when the ban lands moves nobody's rating. That covers a banned person sitting in a lobby too.
6. Guests aren't checked. They're never ranked, so there's nothing to gain.
7. Staff: `POST /api/mod/play/ban` to ban or lift, with a scope, using `canModerateUser` and `writeAuditEvent`, gated on `BAN_MEMBERS`. Add buttons to the Risk section. Lifting restores the snapshot and, for a ban that spread to alts, lifts those too.
8. Appeals: write the ban as a `warnings` row of a new kind, `ranked_ban`, so the existing record and appeal flow in `moderation.ts` works, with `excuseInfraction` lifting the ban. Keep the kind **out of `INFRACTION_DAYS`**: `activeInfractionWhere` only counts kinds in that map, so it can't lower chat trust or trigger the chat barrier. But `infractionActive()` treats an unknown kind as active, which puts it in the count in `presence.ts`, and may affect the appeal route. Exclude it there and pin it with a test.
9. Auto-ban behind `CHESS_AUTOBAN=1` (in `.env.example`). Unset means log only, and it's the kill switch. It only acts on Certain and never on staff, who go to the queue. Their `risk_events` row is `enforced: true`.
10. The message says "You can't play ranked games on this account" (or "chess") and how to appeal. It never names what was measured.

## Decisions for the owner
Owner's call on 2026-11-02: the score compounds across games, opponents get their rating back, full certainty means every ranked game, and it hooks into alt detection.

Defaults, unless told otherwise:
- **Auto-ban:** only the Certain tier, only after Phase 2 passes. Everything else goes to staff.
- **Length:** permanent until an appeal is approved. They can still watch, and still play Word Spy and solo games.
- **Linked accounts:** same-machine accounts share the ban; other strong links just play unranked. No chat consequences for anyone.
- **Installing Stockfish on prod:** needs a yes. It's a new system package, though not a repo dependency.

## Not covered
- **Evidence from other ranked games.** A ranked ban covers them, but Stockfish only knows chess. Connect 4 is the most played ranked game (87 today against chess's 63) and it's a solved game, so a solver plays it perfectly. Someone who only cheats there never gets a score. It needs its own detector and solver, and is the natural next piece once this one has proved itself. Checkers and reversi are the same shape with lower volume. Sea battle is mostly hidden information, so a move check doesn't apply.
- **Minesweeper prizes.** A ranked-banned account can still win them.
- **Coins.** Chess has no stakes and stays that way (a test pins the staked list). A ranked ban also keeps them out of the staked games, but no coins are refunded.
