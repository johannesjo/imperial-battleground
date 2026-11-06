# Gameplay depth: what's done, what's next

The problem: every mode (Horde, Campaign, Daily, Puzzles, Ranked, Command Cards) wraps the same turn. On a
3×4 board you have 2 orders, fixed damage and an exact forecast, so a turn mostly means computing the
strongest attack. New armies and rewards change what you play *for*, not the decisions you make.
The goal of this plan is to change those decisions: where to stand, when to commit, what to give up.

## Done (rules 3)

**Return fire.** Defenders that hold their tile unshaken fire back after an assault: 12 per figure
(`RETURN_FIRE_POWER`, plus their rank and upgrade bonus, less the attacking tile's cover) at the adjacent
attacking tile with the most figures in the assault. Guns at range 2–3 are out of reach. An assault that
breaks or clears the tile takes no return fire. Since rules 4, defending guns never fire back. Since rules 7,
only the regiment at the front after the assault fires back, matching the damage, which also lands on the front regiment first:
playtesters (kids aged 7–9) found that firing into a full woods tile cost "ten times" what it dealt, and it did
(10 dealt, up to 108 back).

**Momentum** (removed in rules 6). The first assault each turn that cleared its tile earned +1 attack
order. Removed: extra orders from kills snowballed the stronger side.

Return fire rewards committing enough force to break a tile and punish chip attacks. Flanking (which
spreads your figures over several tiles) and guns at range 2 matter more.

AI vs AI, Veteran, 30 battles per scenario (`bun scripts/ai-sim.ts veteran 30`):

| Scenario | Before: Blue–Red, avg turns | After: Blue–Red, avg turns | Momentum / game | Return-fire figures / game |
|---|---|---|---|---|
| Border Clash | 16–14, 6.7 | 20–10, 6.9 | 3.2 | 0.6 |
| Battle Lines | 17–13, 7.3 | 15–15, 6.5 | 5.6 | 1.5 |
| Grand Assault | 24–6, 7.5 | 21–8 (1 draw), 8.0 | 8.1 | 1.8 |

Return fire stays rare for the AI because it learned to avoid weak attacks; for a human player it's the
cost of a careless one. Tuning knob: `RETURN_FIRE_POWER` (8 felt invisible, 12 is ¾ of a line shot). The table was
recorded with momentum, before rules 6 removed it.

## Done: Open Field variant (no rules bump)

Overwatch, displacement and more space, tried as a local variant first so classic, online and ranked battles stay
as they are. A toggle above the battle choices (Solo and Pass & Play, like Command Cards) sets `GameState.openField`.
Classic outcomes are unchanged (the rules-version grid still matches), and online starts reject the variant
(`isFairInitialState`), so RULES_VERSION stays at 7.

- **Board:** 5×5 (`OPEN_FIELD_COLS`/`OPEN_FIELD_ROWS`), flags in the middle of each home row, both armies deploy
  from reserve. Board size is read from the state (`boardCols`, `boardRows`, `flagSquare`, `getHomeRow(player, state)`),
  and the renderer from `rc.cols`/`rc.rows`. Guns first reached three tiles, so they couldn't hit the far home row;
  since the playtest below they reach four (`ARTILLERY_RANGE`). Ground: `openFieldTerrain`, mirrored.
- **Stand to:** as planned above, with these choices: musketeers only, one attack order for the selected
  regiments on a tile, `OVERWATCH_POWER` 16 per figure less the arrival tile's cover, every alert regiment beside
  the arrival fires once, together. A volley halts the rest of a multi-tile selection. Moves carry their volley in
  a side table (`overwatchVolley(state)`), so commands, the referee and the AI need no new state; the controller
  plays the move, then the volley. The recorder finds the order behind a move that met a volley by trying each one.
- **Displacement:** breaks drive regiments straight away from the attacking tile with the most figures (flank
  attacks push sideways, into edges and other troops); a charge with the charge bonus shoves the front regiment
  that holds back one tile, after it fires back, or shakes it with no room. Squares, garrisons, Elites, guns hold.

AI vs AI, Veteran, 12 battles per scenario (`bun scripts/ai-sim.ts veteran 12 open`):

| Scenario | Blue–Red | Avg turns | Flag wins | Stand to / game | Volleys / game | Shoves / game |
|---|---|---|---|---|---|---|
| Border Clash | 7–5 | 4.1 | 4 | 0.0 | 0.0 | 0.1 |
| Battle Lines | 6–6 | 5.9 | 5 | 1.4 | 1.2 | 0.6 |
| Grand Assault | 6–6 | 8.1 | 4 | 1.0 | 0.7 | 0.7 |

The AI's Stand to weight (`STAND_TO_WEIGHT` in ai.ts) is set low on purpose: valued higher, both sides stood to
every turn and most battles ran out the clock. Emperor against Emperor still turtles on the Open Field (Border
Clash draws, as it already does on the classic board). Watch for that against people before tuning further.

## Done: Command Cards removed

The Command Cards variant (a hand of three, one card a turn) is gone from Solo, Pass & Play and Horde. Its cards
mostly added to the same arithmetic (Volley, Extra Orders, Rally), cost nothing to play, swung battles on the
draw and were often unplayable (Rally, Forced March and Dig In need the right board), while the hand took room
below the board on phones. The Open Field now carries the positional depth the cards aimed at. Saved battles that
dealt cards can no longer be resumed; Horde runs saved with cards carry on without them. Ideas worth keeping:
bank an unused order (idea 9 below) in place of Extra Orders, and Dig In as a Horde upgrade.

## Done: playtest fixes (rules 8)

Feedback after playing the Open Field: Stand to was unclear, games could stall with only guns left, turtling paid
too well, games felt slow, and everything was too small on a phone.

- **Guns alone can't hold the field (all modes, rules 8):** an army with nothing but guns left, on the board and in
  reserve, has lost. Guns can't move off the home row or take the flag, so gun-only remnants used to stall forever.
  `checkWinCondition`; `victoryReason` says so. The rules grid now records the winner too.
  It surprised players, so it now warns before it bites (presentation only): an assault or move that ends the battle
  this way says WINS / LOSES THE BATTLE on its button and leads its forecast with why, an assault on the enemy's last
  regiment that isn't a gun says so, and selecting your own last one warns that losing it loses the battle (`lineRegiments`).
- **Long guns on the Open Field:** guns reach four tiles with their own damage per figure: 2 point-blank (guns are poor in melee), 20 at two, 12 at three
  and a flat 3 at four with no hill, square or rank bonus (the only turn-one shot, so the first army gains little), so the home row is no longer
  a safe haven to sit in.
- **Stand to spends the shot:** musketeers that fire a Stand to volley sit out their army's next turn
  (`Unit.volleyed`, set by the volley, applied in `resetPlayerUnits`, cleared as that turn ends). Stand to used to be
  a free first strike on top of the defender's own turn.
- **Clearer Stand to:** phones show a second line on the Form square and Stand to buttons ("vs cavalry",
  "ambush"), and selecting musketeers that could stand to explains the order until it has been given three times on
  the device. Rules text and the after-order note call it an ambush.
- **Teaching it:** the first time Open Field is switched on, a short briefing lists what changes (5×5 field, Stand to,
  shoves, long guns). The tutorial's first two drills now point out return fire (it hits the volley, not the guns two
  tiles off), and the closing recap lists it and the guns-alone rule.
- **Bigger on phones:** portrait phones let a width-bound board stand up to square tiles (`MAX_PHONE_GROUND_SCALE`)
  and draw troops up to 1.45× on narrow tiles (`NARROW_TILE`), so the Open Field's regiments are about a quarter
  larger. Landscape is unchanged.

Open Field, Marshal against Marshal, 16 battles per scenario on the `scripts/ai-sim.ts` setup; a stalemate has no
winner by turn 30, and a quiet turn has no attack or volley:

| Scenario | Before: avg turns, quiet turns, stalemates | After |
|---|---|---|
| Border Clash | 8.2, 79%, 2 | 4.3, 48%, 0 |
| Battle Lines | 11.1, 46%, 2 | 7.1, 12%, 0 |
| Grand Assault | 8.9, 14%, 1 | 9.0, 6%, 1 |

Lowering `OVERWATCH_POWER` to 12 alone changed nothing measurable. Classic, Veteran, 40 battles: Border Clash 5.3 →
3.1 turns, Battle Lines 8.0 → 4.6, Grand Assault 7.0 → 5.7, no stalemates. First-mover balance (`scripts/balance.ts`,
100 a side, classic field) is unchanged: 58/47/45% before, 57/47/46% after, so reserve orders stay.

## Done: Stand to in every battle (rules 9)

Stand to was rarely used on the Open Field, so it now also runs on the classic board, online and ranked included
(rules 9). The Open Field keeps its 5×5 board, shoves and long guns. The rules grid now records classic Stand to
volleys too. Classic, Veteran, 100 battles per scenario (`bun scripts/ai-sim.ts veteran 100`), before → after: avg
turns 3.2 / 4.6 / 5.7 → 3.1 / 4.6 / 5.7, no stalemates, 0.2 Stand to orders a game (the AI stands to only where
no enemy is already next to the musketeers, which is rare on the small board). Blue wins Battle Lines 55 → 68.

The tutorial gained a Form square drill before Seize the flag. Drill 1 points out return fire on the target label,
drill 3 says why the defenders broke, and the closing recap explains breaking and lists Form square and Stand to.

## Done: Open Field Horde (no rules bump)

The first mode to try the Open Field beyond single battles, before deciding whether more modes move to 5×5. Free
Horde runs get an Open Field switch beside Command Cards on the commander screen (`HordeRun.openField`, the same
`settings.openField` as the battle menu); the Daily March stays classic, so the board compares like with like.

- Every battle of the run, the opening one included, is fought on `openFieldTerrain` (always symmetric). The Woods
  Screen digs in across the whole home row (`dugInTerrain` reads the board's size), and frontier ground adds three
  flank woods instead of two. Route cards draw a sketch of the field; a held line names C1, the Open Field flag.
- Saves record the switch and check the ground's size against it; daily saves with it are rejected.
- Records and glory are shared with classic runs for now.

`bun scripts/horde-sim.ts veteran 8 [open]` (computer against computer, Blue takes the first upgrade and route,
no retries) clears about as many waves on both fields: 1.9 on average on the Open Field, 2.4 on the classic one,
within the noise of 8 runs per commander. Battles run about one turn longer (4.7 against 3.7). Watch: the Emperor
thinks much longer with Horde-sized armies on the 5×5 field (a wave 10 battle: worst move about 2 s against 0.4 s
on the classic board, on a desktop), so it may need a time budget on phones.

Since the Open Field moved to 4×5 (#87), Horde runs use the same board: the same sim clears 1.5 waves on average
on the Open Field against 2.6 on the classic one (8 runs per commander), with battles about a turn longer.

## Overwatch (the original plan; now in every battle, see above)

*Spend an attack order to put musketeers on alert; they fire at the first enemy that moves next to them during the enemy's turn.*

- **Order:** "Stand to" on musketeers that haven't acted, like Form square: 1 attack order, uses
  their activation. Mark `Unit.alert = true` and show it on the board (a small musket icon plus a
  dashed ring on the tiles it covers).
- **Trigger:** the first enemy move or deploy that ends on a tile orthogonally next to the alert
  regiment, including cavalry riding in to charge. It fires once, then `alert` clears. It also lapses
  at the start of its own army's next turn.
- **Damage:** a normal line volley (`BASE_POWER` per figure, cover applies, no flanking or combined
  arms bonus). Breaking applies as usual, so a charge can be stopped before it lands. The move still
  happens; a broken mover falls back from where it arrived.
- **Why it works here:** it makes the opponent's next turn something you plan around. It turns
  approach routes into a real decision without dice or hidden information, and it counters
  rushes.
- **Code:** `moveUnit`/`moveUnits`/`deployUnit` need to return an `AttackResult` when overwatch fires,
  so `applyBattleCommand`, the controller and the animation handle a move that causes combat. That is
  the biggest change. Forecast: `forecastMove` adds "Overwatch at B3 fires: −1 figure". AI: count
  overwatch damage in move scoring (move candidates already go through `moveUnit`).
- **Rules version:** bump to 4. New `Unit.alert` field: add it to `stateFingerprint`, `validSnapshot`
  and the golden rules grid.
- **Open questions:** let guns stand to as well (canister at range 1 only)? Allow only one alert
  regiment per army, to keep it readable on a phone?

## Next: Horde as a roguelike (no rules bump)

Feedback: Horde has become too easy and its choices are obvious. Why, from the code:

- **Nothing carries over.** `rested()` heals every survivor to full after each wave, and replacements match the first
  regiments lost, so a costly win costs nothing next wave.
- **A defeat isn't final.** A lost wave is fought again from its checkpoint (`horde-camp.ts`, `begun` saves); retries
  are only counted. Leaving a battle mid-way and resuming also restarts it, so even a ban on retries would leak.
- **Every option is "more".** All twelve upgrade cards are strictly good, one is taken every wave, and the two routes
  differ mostly in which army you face. A forced march is nearly always worth it when you heal to full anyway.

Test for any choice: if the same option is right whatever your army looks like, the choice is broken.
`horde-sim.ts` can't measure "too easy" (computer against computer clears about 2 waves); people beat the computer,
so difficulty has to come from the run's structure. Judge this package by playing it.

### Package 1

1. **No retries.** A defeat ends the run, like a roguelike. The difficulty setting stays, so Recruit remains gentle.
   - The defeat screen's "Retry wave" and the `begun` checkpoint go; a lost battle goes straight to the final screen.
   - So leaving can't be a retry, a Horde battle in progress is kept in the Horde save (`HordeSave.battle`: its
     `BattleReplay` and assault highlights) and resumed where it was. It never uses the Solo battle save
     (`ib-battle-save`, `savedMode`): that would overwrite the player's own Solo battle and resume outside the run.
   - A saved replay that ends decided is settled, never fought again: a defeat ends the run, a victory opens the camp.
     On red's turn the computer carries on; its planning is deterministic, so resuming can't re-roll its orders.
   - A replay that no longer replays (a rules bump, damage) or doesn't match the run's army falls back to the wave's
     start. That is a free retry after an update, accepted. So is a failed write of the bigger save.
   - Old saves with `begun: true` resume from the wave's start once, without counting a retry. `retries` stays in saves
     and on the Daily board (old entries keep theirs; new runs report 0), so the leaderboard schema doesn't change.
   - Pause and menu texts no longer promise a restart from the wave's start.
2. **Wounds carry over; resting heals.** After a won wave, survivors keep their figures: `level` stays, partial
   `wounds` clear. A regiment still in reserve when the battle ends (never deployed) heals to full; that includes
   regiments that couldn't come on for lack of room. Regiments that fought heal nothing.
   - `createHordeBattle` stops healing the army (`readied()` resets orders and flags, keeps figures); the campaign
     keeps `rested()` and full healing.
   - Expanded Regiments still adds one figure and one to the maximum, as now.
   - Camp summary: "3 rested to full · 4 wounded" instead of "Army healed". The army line counts figures as
     present/full ("31/38 figures"), and wounded regiments in the reserve tray show "3/4", since resting is chosen there.
   - Commanders: the Levée's one-figure regiments are full or gone, so it is barely touched; the Old Guard and the
     Drillmaster start with three regiments and can't rest anyone early. Watch both in play.
   - Risk: a big army (more than the home row holds, 9 on the classic field) rests its surplus for free, and Quick
     deploy already leaves the weakest back. If that makes healing free in practice, rest only +1 figure, or bring the
     army cap forward.
3. **Each route carries its reward.** The upgrade after every win goes; each route card leads with what winning
   that battle earns, and the two routes always offer different kinds:
   - **Upgrade:** choose one of the upgrade cards (power, figures, orders, doctrines, Guard), as today.
   - **Reinforcements:** choose one of the reinforcement cards (Fresh Musketeers, Specialist Reinforcements, Grand
     Battery, Conscription). An army already at 24 regiments is offered upgrades instead, decided when the reward is
     taken, so the routes stay the same for every army on a Daily March.
   - **Camp:** after the battle every regiment heals to full and gains +1 XP; no card screen.
   The usual spoils (replacements, captures, XP) stay on every route. The final wave has no reward. Rewards come from
   their own stream (`hordeRandom(run, 'rewards')`), so the routes' existing draws don't shift; the upgrade and
   reinforcement pools are each shuffled in full before filtering, as the card deck is today. The wave advances when
   the reward is taken (`applyHordeCard`, or `breakCamp` after a camp). Glory 2 now reads "two cards to choose from".
   Glory 3 (every battle a forced march) gets harsher with wounds; watch it.

Save: `HordePlan.reward` (`'upgrade' | 'reinforcements' | 'camp'`, missing in old saves: an upgrade), `HordeSave.battle`,
and `Unit.wounds` checked in `validArmy`. Horde is local and never online or ranked, so RULES_VERSION and the referee
are unchanged.

### Later, once Package 1 has been played

- **Merge regiments** in camp: two wounded regiments of one type become one, at their combined figures (up to the
  maximum) and the higher XP. Fewer regiments, but healthy ones.
- **An army cap** (around 12–14) so recruits beyond it mean dismissing someone, and big armies can't rest half
  their troops every battle. Needs care with the Levée en Masse and its conscripts.
- **Promotion** as a fourth route reward: one chosen regiment rises a rank. Needs a regiment picker on the phone.
- **Events** every two or three waves, each a cost now for a gain later (plunder: a free card, but the next enemy
  deals +2 damage; ford the river: skip a wave, −1 order on the first turn).
- **Cards with a cost and rule-breaking cards** ("cavalry that break a tile may charge again"), so late runs grow
  powerful through combinations rather than stacked numbers.
- **A doctrine at wave 5:** one permanent choice between two rule changes for the rest of the run.

## Next: Branching Horde route map

Horde already offers two battles each wave (`chooseHordeRoutes`: two armies, sometimes a forced
march or Hold the Line). Grow that into a small map, the way Slay the Spire does, so planning the route
is a decision too:

- **Shape:** one map per run, 10 columns (waves) by 2–3 lanes, each node linked to 1–2 nodes in the
  next column. Generated from `run.seed` with `hordeRandom(run, 'map')`, so Daily March maps stay the
  same for everyone. The marshal waves and the final wave stay fixed.
- **Node types:**
  - **Battle:** today's route cards (army, ground, forced march, hold).
  - **Elite battle:** a marshal-style army ahead of schedule; better spoils, such as a free upgrade
    card or an Elite recruit.
  - **Camp:** no battle. Choose to heal all wounded figures to full, or promote one regiment one rank.
  - **Supply wagon:** trade: drop a regiment to take an upgrade card, or take a 1-figure recruit.
  - **Event:** a short choice with a trade-off, e.g. "A deserter offers maps: see every node's army
    for the rest of the run, but −1 figure from your strongest regiment." "Ford the river: skip a
    column, but fight the next battle on its first turn with −1 order."
- **UI (phone first):** a vertical scrolling map in the Horde camp in place of the two route
  cards. Tap a node to see the same card it shows today, plus "March here". Keep tap targets at
  least 48px; at 360px width, 3 lanes fit comfortably.
- **Save:** add `map` and `position` to `HordeRun`; `horde-save.ts` migrates old saves by generating
  the map at their current wave.
- **No rules bump:** Horde is local and never online or ranked (the Daily March leaderboard keeps
  only the wave reached, which stays comparable).
- **Open question:** should camps and events count as waves for Glory and the Daily leaderboard? My
  suggestion: no. Only battles count; the map just gives you more columns than battles.

## Done: Weather in Horde (no rules bump)

Backlog idea 2 (battle conditions), tried in Horde first, so classic, online and ranked battles stay as they are. Feedback
on Horde was that its route choice is obvious; weather makes it depend on your army, because each kind hampers one arm,
for both sides:

- **Fog:** field guns fire only at the next tile (`FOG_GUN_RANGE`, via `gunRange` in rules.ts).
- **Rain:** musketeers deal `RAIN_MUSKET_PENALTY` (6) less per figure when they attack, fire back or stand to (`wetPowder`, `standToPower`).
- **Mud:** cavalry and warriors move one tile (`getValidMoves`); they can still charge after it.

Dawn (Red's first turn has 1 order) was left out: armies rarely meet on turn one, and a one-sided edge fails the
"right whatever your army looks like" test.

- `GameState.weather` is set from `HordePlan.weather`. From wave 2 each route draws its own weather from a new
  `hordeRandom(run, 'weather')` stream (`WEATHER_CHANCE` 0.5, the three kinds equally likely), so Daily March players share it
  and the routes' other draws don't shift. The opening battle is always clear.
- Shown on the route card (a Weather row with an icon after the reward, and the weather painted over the field
  sketch), on the army's status bar while it is on turn ("2 ATTACK ORDERS LEFT · FOG"), on the battlefield, and first
  in the selection text for the troops it hampers. Forecasts list `rain −6` and say why fogbound guns sit out.
- On the battlefield (`render/weather.ts`), in two layers. The ground layer is painted once per board into the
  board's cached ground image (`projectedGround`), under the highlights: haze thickening into the distance, puddles for rain, mud patches, puddles and wagon
  ruts for mud. The air layer is its own transparent canvas (`#weather-air`) over the board: falling rain with
  splashes (24 fps) and fog banks drifting over the far ranks (12 fps). It repaints only itself, never the board; at
  6× CPU throttling idle rain costs about 4% of the main thread and fog 1.5%. With reduced motion it is painted once
  and stands still. It shows only over a battlefield, not the handoff, result or menu screens, and pauses under modal dialogs. Fog is kept
  light: the layer sits over the attack highlights and forecast labels.
- The fingerprint, replay snapshots and Horde saves carry it; online starts reject it (`isFairInitialState`).
  Absent, every outcome is unchanged, so RULES_VERSION stays at 9. The referee bundle was rebuilt only because the shared code changed.

AI vs AI, Veteran, 40 battles per scenario on the classic board (`bun scripts/ai-sim.ts veteran 40 [fog|rain|mud]`), Blue–Red
(draws), average turns:

| Scenario | Clear | Fog | Rain | Mud |
|---|---|---|---|---|
| Border Clash | 34–6, 3.1 | 12–28, 3.4 | 33–7, 3.2 | 20–20, 6.3 |
| Battle Lines | 32–8, 4.6 | 20–19 (1), 6.9 | 25–15, 4.9 | 23–17, 4.6 |
| Grand Assault | 7–33, 5.3 | 14–24 (2), 10.0 | 8–32, 5.5 | 7–33, 5.1 |

Fog moves the most: without long gun fire, Stand to rises from 0.2 to 2–3 orders a game in the bigger scenarios, and
battles run longer. Horde, Veteran, 8 runs per commander (`bun scripts/horde-sim.ts veteran 8`, which always takes
the first route): 1.8 waves cleared on average before, 1.6 with weather, the Master Gunner losing most (2.3 → 1.6).

Known gap: Daily March records carry no app version, so during a rollout players still on an older app march the
same day under clear skies while updated players get weather, on one board. Accepted for the pilot; a version in the
board's key would separate them.

Next, if it plays well: weather in Solo battles (a toggle like the Open Field), weather shown in the Daily March
board's header, and maybe a fourth kind that hampers no arm but changes tempo (e.g. a short day with a turn limit).

## Maybe: Dynamic terrain

Unsure how well this works on 12 tiles, where one changed tile changes a lot. Prototype it as a
Horde twist or local variant first, which doesn't touch ranked, before making it a core rule.

- **Burning woods:** a bombardment (40+ gun damage) on a woods tile sets it alight: no cover and no
  ambush for the next two turns (`Square.burning?: number`). Easy to read, ties into existing guns.
- **Ruined farmhouse:** after a cumulative amount of damage it becomes plain ground. Each hit is
  still exact, but it ends the "farmhouse fortress" stalemate.
- **River with a ford:** a layout, not a rule: the middle row boundary is impassable except one ford
  tile. Best as a Campaign or Horde map rather than random ground.
- **Risks:** forecasts must show terrain changes ("sets woods alight"), the renderer needs a burning
  or ruined state for the painted terrain art, and AI terrain values need to know about it.

## Backlog (from the brainstorm, not yet planned)

Roughly in order of expected payoff:

1. **Scoring objectives:** hills and farmhouses score 1 per turn held, with a turn limit; the flag
   still wins outright. Gives every turn a hold-or-extend choice.
2. **Battle conditions:** done in Horde as weather (see above); Solo battles next.
3. **Army draft:** pick regiments in turns from a shared pool, or make sealed point bids (the
   commit–reveal code in `online-core.ts` already exists).
4. **The General:** +1 order while alive, adjacent regiments never fall back; killing him wins.
5. **Army traits:** one rule-breaking trait per army in all modes, like "Natives are never pinned"
   (e.g. Guards attack after moving; Hussars ride 3 but can't take the flag).
6. **Hidden information:** face-down regiments in reserve and woods; the opponent's card hand stays
   face-down.
7. **Flank reinforcements:** a column arrives on a side tile on turn 3; Blue knows which side, Red
   doesn't.
8. **Attacker/defender scenarios:** take 2 objectives in 6 turns vs. hold them.
9. **Bank an unused order:** carry up to one unspent order into next turn.
10. **Fatigue:** a regiment that attacks two turns in a row hits weaker; rotate through stacks.
11. **Horde extras:** story events between waves, rising difficulty levels after a win, and
    build-around challenges ("win without guns").
12. **Named regiments:** survivors of three battles get a name and a battle honour (Campaign, Horde).
13. **Puzzle editor:** build win-in-one positions and share them by link.
14. **Wider board:** 4×5 or 5×5 opens up flanking, but costs the most (layout, AI, referee).
15. **Measure:** log battle length, flag vs. elimination wins and the most common first turn from
    real players, to pick which rule to change next.
