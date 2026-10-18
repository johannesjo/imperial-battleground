# Imperial Battleground — Game Design Document

A mobile-first tactical combat game inspired by Conquest of the New World (Interplay, 1996).

## Current playable rules — October 2026

The implementation has evolved beyond the original proposal below. These rules take precedence:

- Horde and Daily March autosave separately on this device, restarting the current wave on resume and preserving pending upgrade/route choices. Defeat keeps the opening checkpoint for retry; concession, deliberate abandonment or completion ends the save. Waves 3, 6 and 9 offer an optional Hold the Line route: defend Blue’s flag through five enemy turns, with capture and elimination still available. Battle reports include actual damage from the strongest assault, casualties, surviving veterans and camp promotions.
- Horde routes offer two of seven enemy armies, each with a one-line twist on its route card. Line Regiments, Cavalry Screen, Gun Line and Massed Columns vary only their mix and spoils. The Siege Train is gun-heavy and its guns fire canister (20 damage at range 1). The Raiding Party is mostly cavalry and gets +2 attack orders on each of its first two turns. The Woods Screen fights from woods across its whole home row (−6 per incoming shot, no charge bonus against it). These reuse the Canister Shot, opening-order and terrain rules and combine with a marshal's edge, except that opening bonus orders (each army's first two turns, also used by Opening Barrage) never exceed +2 per side. Daily March routes stay seeded per day; older autosaves load unchanged.
- Solo play against a tactical computer opponent is the default; pass-and-play remains available from the start screen.
- Horde runs can meet a Native War Party: Native warriors (move two, strike after moving one, never pinned, +8 ambush from woods, −4 from open ground) and mounted braves (cavalry marked by a `brave-` id, never pinned) on wooded frontier ground. Victory brings an allied warband. Both appear only in Horde; online guests reject starting states with brave ids. Warriors appear only in Horde, never in scenarios, online or ranked battles, so RULES_VERSION is unchanged.
- Battles start with mirrored formations. Border Clash has three regiments per side; Battle Lines has six deployed plus one reserve; Grand Assault has nine deployed, including forward infantry and gun batteries, plus three reserves.
- The command panel includes a named regiment picker, army strength totals, and a warning when an enemy has a legal direct flag capture next turn. Desktop uses a side panel to give the battlefield more height.
- Playback cycles through 1×, 2×, and 3× between actions, including synchronized sound and computer-turn pauses. Undo restores maneuver/deployment snapshots until the next attack or turn handoff; resolved combat cannot be undone. N cycles ready regiments, Enter launches a planned assault, E ends the turn, and Escape clears selection. Battle reports compare the opening armies with all surviving field and reserve troops.
- Each turn grants **two attack orders**. Movement and deployment do not spend orders. Each regiment still has its own movement/attack restrictions. Reinforcements arrive exhausted.
- Blue moves first, so in scenario battles (Solo, Pass & Play, online, ranked) Red holds **reserve attack orders** for the whole battle: two in Border Clash and Battle Lines, one in Grand Assault (`Scenario.reserveOrders`, `GameState.reserveOrders`). The numbers were tuned with `scripts/balance.ts` without momentum, which rules 6 removes. A turn counts them after its regular orders, so they are spent only once those run out; whatever a turn leaves unused carries over. Horde and the Campaign leave them out. Rules 5.
- **Return fire** (rules 3): defenders that hold their tile unshaken fire back after an assault, 12 damage per figure (plus their rank and upgrade bonus, less the attacking tile's cover, minimum 2), at the attacking tile beside them with the most figures in the assault (first listed on a tie). It hits only regiments that took part, never makes them fall back, and can destroy them. Guns at range 2 or 3 are out of reach; an assault that breaks or clears the tile takes none. Since rules 4, defending guns never fire back. Since rules 7, only the regiment at the front after the assault fires back (the one that took the hits, or the next one if it fell or fell back): a full tile used to fire with every regiment, up to 9 figures, so a small attack into woods could take ten times the damage it dealt. Target labels and the main button say YOU LOSE MORE when return fire would cost more health than the assault deals.
- **Momentum** (rules 3, removed in rules 6): clearing a tile no longer earns an extra attack order. Target labels show RETURN FIRE, and the forecast includes it.
- Each square holds up to **three regiments**, regardless of type.
- Capture the enemy standard by occupying their **central home square**. Elimination and surrender also end the battle.
- Adjacent enemy infantry/cavalry pin units: an engaged unit may withdraw to uncontrolled ground but cannot slide along a hostile line. Cavalry stops on entering enemy control.
- Combat is deterministic. Each visible figure has **40 health** and contributes one shot; musketeers and cavalry deal **16 damage per figure**. Combined arms adds +6/+10, two/three attacking squares add +10/+20, and cavalry charges add +6 damage per charging rider, capped at 36 before cover. Partial wounds persist between attacks and turns; a figure disappears only when its health is depleted.
- Artillery deals 12 / 20 / 6 damage per gun at distances 1 / 2 / 3 (6 / 20 / 6 before rules 7: point-blank guns did almost nothing, yet took return fire). Range 3 stays weak: at 8 or more the army moving first wins clearly more often (`scripts/balance.ts`), because its guns fire first from the home row. Unescorted guns take +4 damage per incoming line shot, within the damage cap; escorts remove this vulnerability.
- Unit roles: musketeers that have not acted may form square for one attack order. Against a square, cavalry deal 12 less per rider from any direction and guns deal 10 more per gun. The square holds across turns and can still fire; marching off, advancing or breaking ends it. Cavalry’s +6 charge applies only to riders that moved one square, and requires both source and target to be outside woods. A volley contributing at least 40 gun damage triggers bombardment, reducing the fallback threshold to one lost figure.
- Damage goes to musketeers first, then cavalry, then guns; arrival order breaks ties within a type. Damage spills into the next regiment only when the front regiment is destroyed. Excess damage is discarded after eliminating the square. A surviving regiment losing at least two figures (one under bombardment) in a single assault falls back one square toward home if a friendly, non-full square exists. Blocked fallback adds no extra damage.
- Tap an enemy to assemble an eligible assault; adjust participating regiments and tap the target again to commit. Forecasts and resolution use the same rules. Movement targets and attack arrows indicate available actions.
- Troops depict Imperial Age gunpowder warfare: flintlock musketeers, sabre cavalry, and bronze field guns. The command panel shows unit abilities and action restrictions, an explicit assault button, range and bonus explanations, and the last 40 action reports.
- Exact forecasts use the attack resolver and show damage, casualties, each regiment’s remaining health, and actual fallbacks, including blocked rear squares. On-field red crosses mark the exact figures that will fall, amber marks the wounded survivor, a ① badge identifies the first defender, and pale arrows mark actual fallback destinations. Target labels show damage arithmetic; the command panel includes modifiers and overkill. The regiment picker identifies the front defender; wounded regiments show their remaining health.
- Attacks animate through aim, staggered individual volleys/charges, impact, reload, and casualty/fallback phases. Dedicated two-pose walking cycles animate musketeers, riders, and moving guns/crews during maneuvers, deployment, and fallback; shadows use the same animation frame. Alternate combat poses show reloading and galloping; sound uses the same per-figure shot timing as the visual effects. Defenders retain their pre-attack strength until impact; only participating regiments fire. Movement and reinforcement deployment also animate. Inputs are locked while an action resolves, and victory follows the final animation.
- Woods subtract 6 damage per incoming shot, with a floor of 2; hills add 8 damage per field-gun shot. Terrain is rotationally symmetric and does not alter movement. The painted landscape and `troops-painted-v1` / `troops-painted-motion-v1` atlases ship from `public/art/` as WebP (lossless for sprite atlases, so alpha and atlas coordinates are unchanged); their built-in imagegen prompts are recorded in `art-source/PAINTED-ARTWORK.md`. A straight board has a slightly narrower far edge, with shared drawing/input projection. Troops remain upright and the same size at all depths. Soft per-figure shadows are projected from sprite silhouettes in a consistent light direction, replacing oval ground patches. Earlier pixel-art assets and the lossless PNG originals are retained in `art-source/` (not shipped); the app loads WebP copies. Each strength point is one visible musketeer, rider, or cannon and crew; casualties fall and fade at impact. Figure scale stays constant regardless of strength or the number of regiments sharing a square. Formations share drawing and hit-test geometry. Cyan brackets and pointers identify selected regiments; dimmed spent troops, flags, optional sound, and the rules dialog explain the battle state.

The two-order budget, 16 base damage, and fallback threshold are initial tuning values, not a claim of competitive balance. The AI ranks legal moves, deployments and full or smaller volleys, examines eight candidates using exact combat outcomes, and evaluates the opponent’s immediate or move-then-attack reply. It rewards useful terrain and preserves firepower for a second order; it is a bounded heuristic, not a full game-tree search. Campaign progression is kept small: a short Campaign of five hand-authored, linked battles (`src/campaign.ts`) carries the surviving army, its veterans and its losses from battle to battle, autosaved between battles. It reuses Horde army persistence, terrain and the hold objective, and adds no combat rules.

## Original prototype proposal (historical)

The remainder records the initial design and is not the current rules reference.

## Core Concept

Turn-based tactical combat on a small grid. Two players share one device, taking turns deploying units, maneuvering, and attacking. Pure skill — identical armies, no hidden information.

---

## Battlefield

### Grid Layout

3 columns × 4 rows playable grid, plus a 3×1 reserve/flag zone at each end.

```
     Col 0    Col 1    Col 2
    ┌────────┬────────┬────────┐
    │   P2 RESERVES / FLAG     │  Reserve zone (deploy from here)
    ├────────┼────────┼────────┤
R3  │        │        │        │  P2 home row
R2  │        │        │        │
R1  │        │        │        │
R0  │        │        │        │  P1 home row
    ├────────┼────────┼────────┤
    │   P1 RESERVES / FLAG     │  Reserve zone (deploy from here)
    └────────┴────────┴────────┘
```

- **Reserve zones** are not part of the playable grid but are visible and interactive.
- Each reserve zone holds a player's undeployed units and their flag.
- Entering the opponent's reserve zone captures their flag (win condition).

---

## Units

### Unit Types

| Unit | Symbol | Move Range | Move Constraint | Attack Range | Stack Cost | Special |
|------|--------|-----------|-----------------|-------------|------------|---------|
| Infantry | ■ | 1 orthogonal | Any row | Adjacent orthogonal | 1 slot | Move OR attack (not both) |
| Cavalry | ▲ | Up to 2 orthogonal | Any row | Adjacent orthogonal | 2 slots | Move 1 + attack (charge), OR move 2 (no attack) |
| Artillery | ● | 1 orthogonal | Home row only | Any square in same column | 2 slots | Move OR fire (not both) |

### Unit Levels

Each unit has a level (1–5):
- Level = HP (hit points remaining)
- Level = number of attack dice rolled
- When level reaches 0, the unit is destroyed

### Stacking

- Each square holds a maximum of **6 slots**.
- Infantry = 1 slot, Cavalry = 2 slots, Artillery = 2 slots.
- Multiple unit types can share a square within the slot limit.

### Starting Army (Mirror)

Both players start with identical armies in their reserve zone:
- 3 Infantry (level 2)
- 2 Cavalry (level 2)
- 1 Artillery (level 2)
- Total: 11 slots

---

## Turn Structure

### Action Points

Each player has **6 AP per turn**. Each action costs 1 AP:
- **Deploy** a unit from reserves onto the home row
- **Move** a unit on the grid
- **Attack** with all units in one square targeting one enemy square

Unspent AP is lost at end of turn.

### Turn Flow

```
1. Active player's turn begins (6 AP)
2. Player performs actions in any order:
   - Deploy units from reserves (1 AP each)
   - Move units (1 AP each)
   - Attack with squares (1 AP per attacking square)
3. Player taps "End Turn" or runs out of AP
4. Handoff screen ("Pass to Player X")
5. Board rotates 180° for next player
6. Next player's turn begins
```

### Hot-Seat Handoff

Between turns, a full-screen interstitial shows "Pass device to [Player Name]" with a "Ready" button. This prevents the other player from seeing the board during handoff.

---

## Combat Resolution

### D40 Dice System

When units in a square attack an enemy square:

1. For each attacking unit, roll **1 d40 per remaining level** (HP).
2. Each roll **≤ threshold** = **1 hit**.
3. Base threshold: **6**.

### Bonuses (Additive to Threshold)

| Bonus | Condition | Modifier |
|-------|-----------|----------|
| Combined Arms 1 | 2 different unit types attacking together | +4 |
| Combined Arms 2 | All 3 unit types attacking together | +6 |
| Flanking 1 | Attacking from 2 different squares | +4 |
| Flanking 2 | Attacking from 3 different squares | +6 |
| Flanking 3 | Attacking from 4+ different squares | +8 |
| Cavalry Charge | Cavalry moved then attacked this turn | +6 |

- Bonuses are **additive**. A combined arms cavalry charge from 3 squares = +6 (CA) + +6 (flank) + +6 (charge) = threshold of **24**.
- Threshold is clamped: **minimum 2, maximum 38**.

### Coordinated Attacks

Multiple squares can attack the same enemy square in the same turn (each costs 1 AP). Flanking and combined arms bonuses are calculated across ALL participating squares.

### Damage Distribution (Like-Hits-Like)

When a square takes hits:
1. Infantry hits are assigned to enemy infantry first.
2. Cavalry hits are assigned to enemy cavalry first.
3. Artillery hits are assigned to enemy artillery first.
4. Remaining hits spill over to other unit types.
5. Each hit reduces the target unit's level by 1.
6. Units at level 0 are destroyed and removed.

---

## Victory Conditions

A player wins by any of:

1. **Elimination** — Destroy all enemy units (including reserves).
2. **Flag Capture** — Move any unit into the enemy's reserve zone.
3. **Forced Retreat** — Opponent retreats (voluntary).

### Retreat

- A player can tap "Retreat" during their turn.
- The opponent gets **one free attack** on all retreating units before they leave.
- Surviving units return to reserves with current HP.
- The retreating player loses the battle.

---

## Scope Exclusions (v1)

The following original-game mechanics are excluded from v1 for simplicity:

- Leader stats (charisma, reputation, attacks stat)
- Panic/morale (involuntary retreat)
- War Academy research (attack/defense modifiers)
- Garrison defense bonuses
- Variable army composition (draft/loadout)
- Online multiplayer

These can be added in future versions.

---

## Tech Stack

- **Rendering:** HTML5 Canvas
- **Language:** Vanilla TypeScript
- **Build:** None initially (dev server only)
- **Platform:** Mobile-first web app (portrait orientation)
- **Entry point:** Single `index.html`

---

## UI Design

### Screen Layout (Portrait Mobile)

```
┌──────────────────────────┐
│  P2: [AP: ●●●●●●] [6u]  │  Player 2 status bar
├──────────────────────────┤
│                          │
│   ┌─────┬─────┬─────┐   │
│   │ P2 RESERVES/FLAG│   │
│   ├─────┼─────┼─────┤   │
│   │     │     │     │R3 │
│   ├─────┼─────┼─────┤   │
│   │     │     │     │R2 │
│   ├─────┼─────┼─────┤   │
│   │     │     │     │R1 │
│   ├─────┼─────┼─────┤   │
│   │     │     │     │R0 │
│   ├─────┼─────┼─────┤   │
│   │ P1 RESERVES/FLAG│   │
│   └─────┴─────┴─────┘   │
│                          │
├──────────────────────────┤
│  P1: [AP: ●●●●○○] [4u]  │  Player 1 status bar
├──────────────────────────┤
│  [ END TURN ] [ RETREAT ]│  Action buttons
└──────────────────────────┘
```

### Interaction Flow

1. **Tap a square** → Select it. Shows units in the square. Highlights valid moves (green) and valid attacks (orange).
2. **Tap valid green square** → Move selected unit there (costs 1 AP).
3. **Tap valid orange square** → Attack that square with all units in selected square (costs 1 AP).
4. **Tap reserve zone** → Pick a unit to deploy to home row (costs 1 AP).
5. **Tap "End Turn"** → Ends turn, shows handoff screen.
6. **Tap "Retreat"** → Confirm dialog, then opponent gets free shot.

### Visual Language

- **Infantry:** Small filled square (■), colored blue (P1) or red (P2)
- **Cavalry:** Triangle (▲)
- **Artillery:** Circle (●)
- **Unit level:** Small number beside icon
- **Highlights:** Green = valid move, Orange = valid attack, Yellow = selected
- **Board rotation:** 180° flip between turns so active player is always at bottom

---

## Code Architecture

```
src/
  main.ts          — Entry point, game loop, ties modules together
  game-state.ts    — Pure data types: grid, units, players, turn state
  rules.ts         — Pure functions: valid moves, attacks, damage calc, bonuses
  combat.ts        — D40 dice rolling, hit resolution, damage distribution
  renderer.ts      — Canvas drawing (stateless, renders from game state)
  input.ts         — Touch/click handling, maps screen coords to game actions
  types.ts         — TypeScript type definitions
index.html         — Single entry point, loads canvas
```

**Principles:**
- All game logic as pure functions (easy to test)
- Renderer is stateless — just draws current game state
- Input module translates touches to game actions
- No classes, no inheritance — composition and plain objects
- Strict TypeScript throughout
