// src/tutorial.ts
import type { AttackResult, GameState, GridRow, Player, UnitType } from './types';
import { createInitialState, createUnit } from './game-state';
import { confirmHandoff, endTurn } from './actions';

/** One drill of the guided tutorial: a small battlefield, what to do on it, and how to tell it is done. */
export interface TutorialLesson {
  readonly title: string;
  /** What the lesson teaches. */
  readonly text: string;
  /** The order to give, in a single line. */
  readonly task: string;
  /** Shown once the task is done. */
  readonly success: string;
  readonly setup: () => GameState;
  /** Whether the task is done, given the current state and every assault resolved since the lesson began.
   *  Lessons without one only explain and wait for Next. */
  readonly done?: (state: GameState, attacks: readonly AttackResult[]) => boolean;
}

type Placement = readonly [type: UnitType, owner: Player, level: number, square: string];

/** A plain battlefield with regiments on named tiles ('B2' is the middle column, Blue's second row). */
export function drillField(placements: readonly Placement[]): GameState {
  const state = createInitialState();
  const grid = state.grid.map(row => row.map(sq => ({ ...sq, units: placements
    .filter(([, , , at]) => at.charCodeAt(0) - 65 === sq.position.col && Number(at.slice(1)) - 1 === sq.position.row)
    .map(([type, owner, level]) => createUnit(type, owner, level)) })) as unknown as GridRow);
  return { ...state, grid, phase: 'playing' };
}

const blueOn = (state: GameState, type: UnitType, rows: number[]) =>
  state.grid.some(row => row.some(sq => rows.includes(sq.position.row) && sq.units.some(u => u.owner === 1 && u.type === type)));

export const TUTORIAL: readonly TutorialLesson[] = [
  {
    title: 'Your command',
    text: 'You lead the Blue army at the bottom of the field; Red holds the top. Each tile has a coordinate: columns A to C, rows 1 to 4. Win by moving any regiment onto the enemy flag on their middle home tile (B4), or by destroying their whole army. Each turn every regiment may act once, and you have 2 attack orders. Moving costs no orders. In these drills Red holds still, so take your time.',
    task: 'Look over the field, then press Next.',
    success: '',
    setup: () => drillField([
      ['infantry', 1, 3, 'B1'], ['cavalry', 1, 2, 'A1'], ['artillery', 1, 2, 'C1'],
      ['infantry', 2, 3, 'B4'], ['cavalry', 2, 2, 'C4'], ['artillery', 2, 2, 'A4'],
    ]),
  },
  {
    title: 'March',
    text: 'Musketeers march one tile up, down or sideways. Tap a regiment to select it: green tiles show where it can go. Tap a green tile to preview the route, then tap it again (or press Move here) to confirm. Undo takes a move back until you attack or end your turn. Musketeers and field guns cannot move and fire in the same turn, so choose: advance or shoot.',
    task: 'Move your musketeers from B1 forward to B2.',
    success: 'Well marched. Musketeers and guns cannot move and fire in the same turn.',
    setup: () => drillField([['infantry', 1, 3, 'B1'], ['infantry', 2, 2, 'B4']]),
    done: state => blueOn(state, 'infantry', [1, 2, 3]),
  },
  {
    title: 'Musketeers fire',
    text: 'Every figure you see is one shot. Musketeers fire at an adjacent tile for 16 damage per figure, and every figure has 40 health. There are no dice: the label on the target shows exactly what will happen. To attack, tap the enemy, tap the marked regiments that should join, then press Launch assault (or tap the target again). Each assault uses one attack order. A regiment that loses two figures at once breaks and falls back.',
    task: 'Fire your musketeers on B2 at the enemy on B3.',
    success: '3 × 16 = 48 damage: one figure fell and the next is wounded.',
    setup: () => drillField([['infantry', 1, 3, 'B2'], ['infantry', 2, 2, 'B3'], ['cavalry', 2, 2, 'C4']]),
    done: (_, attacks) => attacks.some(a => a.hasMelee),
  },
  {
    title: 'Cavalry charge',
    text: 'Cavalry are fast: they ride up to two tiles, and may turn on the way. Ride exactly one tile and attack in the same turn to charge for +6 damage per rider. Ride two tiles and they cannot attack that turn. With cavalry selected, tapping an enemy one ride away moves and charges in a single order. Woods and farmhouses stop a charge. Guns without musketeers or cavalry beside them take +4 damage per attacking figure: hunt exposed guns with your horse.',
    task: 'Charge the Red guns on A3 with your cavalry from A1.',
    success: 'Charge! 16 + 6 per rider, and unscreened guns take +4 more per figure.',
    setup: () => drillField([['cavalry', 1, 2, 'A1'], ['artillery', 2, 2, 'A3'], ['infantry', 2, 2, 'C4']]),
    done: (_, attacks) => attacks.some(a => a.bonuses.includes('cavalry-charge')),
  },
  {
    title: 'Field guns',
    text: 'Field guns fire straight up their own column, over anything in between. Range matters: 20 damage per gun at 2 tiles, only 6 at 1 or 3 tiles. Hills add +8. Guns move only sideways along your home row. When guns deal 40 or more damage in one assault, survivors fall back after losing just one figure, shaken and unable to attack next turn. Keep guns behind your own line.',
    task: 'Bombard the musketeers on B3 with your guns on B1.',
    success: '2 × 20 = 40 damage: the target fell back, shaken for a turn.',
    setup: () => drillField([['artillery', 1, 2, 'B1'], ['infantry', 2, 3, 'B3'], ['cavalry', 2, 2, 'C4']]),
    done: (_, attacks) => attacks.some(a => a.hasArtillery && a.targetSquare.row === 2),
  },
  {
    title: 'Flanking',
    text: 'Attack one target from several tiles at once to overwhelm it. From two tiles every shot deals +10; from three tiles +20. One coordinated assault still costs a single order. Tap the target, then tap the regiments on each tile you want to join before you launch. When an assault empties a tile, attackers next to it may advance into it.',
    task: 'Assault B3 from A3, B2 and C3 together.',
    success: 'Surrounded! Three tiles gave +20 per shot, all for one order.',
    setup: () => drillField([
      ['infantry', 1, 2, 'A3'], ['infantry', 1, 2, 'B2'], ['infantry', 1, 2, 'C3'],
      ['infantry', 2, 3, 'B3'], ['artillery', 2, 1, 'C4'],
    ]),
    done: (_, attacks) => attacks.some(a => a.bonuses.some(b => b.startsWith('flanking'))),
  },
  {
    title: 'Combined arms',
    text: 'Different troops strengthen each other. An assault with two troop types adds +6 to every shot; with musketeers, cavalry and guns together it adds +10. Mixing also protects: on a shared tile musketeers take hits first, screening cavalry, and both screen the guns. Guns firing from another tile add flanking as well: the best assaults stack both.',
    task: 'Assault B3 with at least two troop types in one attack.',
    success: 'Combined arms! Add guns from another tile to stack flanking too.',
    setup: () => drillField([
      ['infantry', 1, 2, 'B2'], ['cavalry', 1, 2, 'B2'], ['artillery', 1, 2, 'B1'],
      ['infantry', 2, 3, 'B3'], ['infantry', 2, 2, 'B4'],
    ]),
    done: (_, attacks) => attacks.some(a => a.bonuses.some(b => b.startsWith('combined-arms'))),
  },
  {
    title: 'Take the flag',
    text: 'Put it all together. Red guards its flag with musketeers on B3. Your guns on B1 are in range, your musketeers on A3 are in contact, and your cavalry on C2 can ride to C3 and charge. Break the line in one combined assault, advance into the gap, then end your turn and march onto the flag at B4.',
    task: 'Capture the Red flag on B4.',
    success: 'Victory! You know the ropes. Try a Solo battle next.',
    setup: () => drillField([
      ['artillery', 1, 2, 'B1'], ['infantry', 1, 3, 'A3'], ['cavalry', 1, 2, 'C2'],
      ['infantry', 2, 3, 'B3'], ['artillery', 2, 1, 'C4'],
    ]),
    done: state => state.winner === 1,
  },
];

/** In drills Red holds its ground: ending the turn passes straight back to Blue with fresh orders. */
export function passEnemyTurn(state: GameState): GameState {
  return confirmHandoff(endTurn(confirmHandoff(endTurn(state))));
}
