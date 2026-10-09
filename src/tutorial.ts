// src/tutorial.ts
import type { AttackResult, GameState, GridRow, Player, Position, Square, Unit, UnitType } from './types';
import { createInitialState, createUnit, getSquare } from './game-state';
import { confirmHandoff, endTurn } from './actions';
import { getValidAttacks, getValidMoves } from './rules';
import type { CardPicture } from './card-art';

/** What the player has done so far in a drill: the battle itself plus their current selection and plans. */
export interface TutorialView {
  readonly state: GameState;
  /** Every assault resolved since the drill began. */
  readonly attacks: readonly AttackResult[];
  readonly selected: readonly string[];
  /** The enemy tile an assault is being assembled against. */
  readonly target: Position | null;
  /** The tile a move is being previewed to. */
  readonly move: Position | null;
}

/** The coach's next instruction and what it points at. */
export interface Guidance {
  readonly text: string;
  readonly tiles?: readonly Position[];
  /** Regiments to tap, by id. */
  readonly units?: readonly string[];
  /** Point at the player's reserve strip. */
  readonly reserve?: boolean;
  /** A control to draw attention to. */
  readonly control?: 'launch' | 'move' | 'end' | 'undo' | 'restart';
  /** While set, committing early (Launch assault, Ready) is held back, and this says what is still missing. */
  readonly hold?: string;
}

/** One drill of the guided tutorial: a small battlefield, what to do on it, and how to tell it is done. */
export interface TutorialLesson {
  readonly title: string;
  /** The briefing: what the drill teaches. */
  readonly text: string;
  /** The order to give, in a single line. */
  readonly task: string;
  /** Shown once the task is done. */
  readonly success: string;
  readonly picture: CardPicture;
  readonly setup: () => GameState;
  readonly done: (view: TutorialView) => boolean;
  /** The next step towards the task, given what the player has done so far. */
  readonly guide: (view: TutorialView) => Guidance;
}

type Placement = readonly [type: UnitType, owner: Player, level: number, square: string];
type Terrain = NonNullable<Square['terrain']>;

/** Tile names as printed on the board: 'B2' is the middle column, Blue's second row. */
export const tile = (name: string): Position => ({ col: name.charCodeAt(0) - 65, row: Number(name.slice(1)) - 1 });
const name = (p: Position) => `${String.fromCharCode(65 + p.col)}${p.row + 1}`;
const same = (a: Position | null, b: Position) => !!a && a.col === b.col && a.row === b.row;
const distance = (a: Position, b: Position) => Math.abs(a.col - b.col) + Math.abs(a.row - b.row);

/** A practice battlefield with regiments on named tiles. With a reserve, Blue deploys first while Red stands ready. */
export function drillField(placements: readonly Placement[], options: { reserve?: ReadonlyArray<readonly [UnitType, number]>; terrain?: Readonly<Record<string, Terrain>> } = {}): GameState {
  const state = createInitialState();
  const grid = state.grid.map(row => row.map(sq => ({ ...sq,
    terrain: options.terrain?.[name(sq.position)],
    units: placements.filter(([, , , at]) => same(tile(at), sq.position)).map(([type, owner, level]) => createUnit(type, owner, level)),
  })) as unknown as GridRow);
  const deploying = !!options.reserve?.length;
  return { ...state, grid, p1Reserve: (options.reserve ?? []).map(([type, level]) => createUnit(type, 1, level)),
    phase: deploying ? 'deployment' : 'playing', ...(deploying ? { deploymentReady: [2 as Player] } : {}) };
}

/** In drills Red holds its ground: ending the turn passes straight back to Blue with fresh orders. */
export function passEnemyTurn(state: GameState): GameState {
  return confirmHandoff(endTurn(confirmHandoff(endTurn(state))));
}

interface Entry { readonly unit: Unit; readonly at: Position }
const NAMES: Record<UnitType, string> = { infantry: 'musketeers', cavalry: 'cavalry', artillery: 'guns' };

function blue(state: GameState, ...types: UnitType[]): Entry[] {
  return state.grid.flat().flatMap(sq => sq.units.filter(u => u.owner === 1 && (!types.length || types.includes(u.type))).map(unit => ({ unit, at: sq.position })));
}
const hasEnemy = (state: GameState, p: Position) => !!getSquare(state, p)?.units.some(u => u.owner === 2);
const list = (items: string[]) => items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
/** "your musketeers on A3 and C3" or "your musketeers and cavalry on B2": tiles holding the same troops share a phrase. */
function describe(entries: Entry[]): string {
  const tiles = [...new Set(entries.map(e => name(e.at)))];
  const troopsOn = (t: string) => list([...new Set(entries.filter(e => name(e.at) === t).map(e => NAMES[e.unit.type]))]);
  const groups = new Map<string, string[]>();
  for (const t of tiles) groups.set(troopsOn(t), [...groups.get(troopsOn(t)) ?? [], t]);
  return `your ${list([...groups].map(([troops, at]) => `${troops} on ${list(at)}`))}`;
}

/** Whether a regiment can still take part in an assault on the target this turn, riding in if it is cavalry. */
function canJoin(state: GameState, entry: Entry, target: Position): boolean {
  if (getValidAttacks(state, entry.at, entry.unit.id).some(p => same(p, target))) return true;
  return entry.unit.type === 'cavalry' && !entry.unit.hasMoved && !entry.unit.hasAttacked && distance(entry.at, target) === 2;
}

const END_TURN = 'Press END TURN: Red holds still, and your regiments get fresh orders.';
const RESTART: Guidance = { text: 'This drill has gone off script. Press Restart to set it up again.', control: 'restart' };

/** Walks the player through one coordinated assault: target, choose attackers, launch, and recover from mistakes. */
function assaultSteps(view: TutorialView, target: Position, crew: Entry[], launchNote = ''): Guidance {
  const { state, selected } = view;
  if (!hasEnemy(state, target)) return { ...RESTART, text: `The enemy has left ${name(target)}. Press Restart to set the drill up again.` };
  if (state.actionPoints === 0) return { text: `Out of attack orders. ${END_TURN}`, control: 'end' };
  const spent = crew.filter(e => e.unit.hasAttacked);
  if (spent.length) return { text: `${describe(spent).replace(/^your/, 'Your')} already attacked this turn. ${END_TURN}`, control: 'end' };
  const blocked = crew.filter(e => !canJoin(state, e, target));
  const stranded = blocked.filter(e => e.unit.hasMoved);
  if (stranded.length) return { text: `${describe(stranded).replace(/^your/, 'Your')} moved and can no longer attack ${name(target)} this turn. Press Undo to take the move back.`, control: 'undo' };
  if (blocked.length) return { ...RESTART, text: `${describe(blocked).replace(/^your/, 'Your')} cannot reach ${name(target)} from there. Press Restart to set the drill up again.` };
  if (!same(view.target, target)) return { text: `Tap the enemy on ${name(target)} to target ${selected.length ? 'them' : 'them for an assault'}.`, tiles: [target] };
  const missing = crew.filter(e => !selected.includes(e.unit.id));
  if (missing.length) {
    const joined = crew.length > missing.length ? ' too' : '';
    return { text: `Now tap ${describe(missing)} to add them to the assault${joined}.`, units: missing.map(e => e.unit.id),
      hold: `Add ${describe(missing)} first: this drill strikes with all of them in one assault.` };
  }
  return { text: `${launchNote}The label on ${name(target)} shows the exact result. Press LAUNCH ASSAULT, or tap ${name(target)} again.`, tiles: [target], control: 'launch' };
}

/** Walks the player through selecting one regiment and marching it to a tile. */
function marchSteps(view: TutorialView, mover: Entry, to: Position, verb = 'march'): Guidance {
  if (!getValidMoves(view.state, mover.unit, mover.at).some(p => same(p, to))) return RESTART;
  if (!view.selected.includes(mover.unit.id)) return { text: `Tap your ${NAMES[mover.unit.type]} on ${name(mover.at)} to select them.`, units: [mover.unit.id] };
  if (!same(view.move, to)) return { text: `Tap ${name(to)} to preview the ${verb}.`, tiles: [to] };
  return { text: `Tap ${name(to)} again, or press MOVE HERE, to ${verb}.`, tiles: [to], control: 'move' };
}

/** Walks the player through placing each reserve regiment on the home row, then Ready. */
function deploySteps({ state, selected }: TutorialView): Guidance {
  const open = [0, 1, 2].map(col => ({ col, row: 0 })).filter(p => (getSquare(state, p)?.units.length ?? 3) < 3);
  if (selected.length) {
    const guns = state.p1Reserve.concat(blue(state).map(e => e.unit)).some(u => u.type === 'artillery' && selected.includes(u.id));
    return { text: guns ? 'Tap a highlighted home tile to place your guns. The hill on C1 adds +8 per gun.' : 'Tap a highlighted home tile to place this regiment.', tiles: open };
  }
  if (!state.p1Reserve.length) return { text: 'Formation set. Press READY to begin the battle.', control: 'end' };
  const placed = blue(state).length;
  return { text: placed ? 'Now place the rest of your reserve.' : 'Tap a regiment in your reserve, below the field.', reserve: true };
}

const A3 = tile('A3'), B3 = tile('B3'), B4 = tile('B4');

export const TUTORIAL: readonly TutorialLesson[] = [
  {
    title: 'Your command',
    text: 'You lead the Blue army at the bottom of the field; Red holds the top. Tiles are named by column and row, A1 to C4. You win by moving any regiment onto the enemy flag on Red\'s middle home tile, B4, or by destroying the whole enemy army. Guard your own flag on B1 just as closely. In these drills Red holds still, so take your time.',
    task: 'Select your musketeers on B1.',
    success: 'Selected. Cyan brackets mark your choice, and the command panel says what it can do.',
    picture: { regiments: [{ type: 'infantry' }, { type: 'cavalry' }, { type: 'artillery' }] },
    setup: () => drillField([
      ['infantry', 1, 3, 'B1'], ['cavalry', 1, 2, 'A1'], ['artillery', 1, 2, 'C1'],
      ['infantry', 2, 3, 'B4'], ['cavalry', 2, 2, 'C4'], ['artillery', 2, 2, 'A4'],
    ]),
    done: view => blue(view.state, 'infantry').some(e => view.selected.includes(e.unit.id)),
    guide: view => ({ text: 'Tap your musketeers on B1 to select them.', units: blue(view.state, 'infantry').map(e => e.unit.id) }),
  },
  {
    title: 'March',
    text: 'Each turn, every regiment may act once. Musketeers march one tile up, down or sideways. Green tiles show where a selected regiment can go: tap one to preview the route, then tap it again to march. Moving never costs attack orders, and Undo takes a move back until you attack or end your turn.',
    task: 'March your musketeers from B1 to B2.',
    success: 'Well marched. Musketeers and guns cannot move and fire in the same turn: choose one.',
    picture: { regiments: [{ type: 'infantry' }], badge: '1 tile' },
    setup: () => drillField([['infantry', 1, 3, 'B1'], ['infantry', 2, 2, 'B4']]),
    done: view => blue(view.state, 'infantry').some(e => e.at.row > 0),
    guide: view => {
      const mover = blue(view.state, 'infantry')[0]!;
      if (mover.unit.hasMoved) return { text: 'Those musketeers have marched this turn. Press Undo, then march forward.', control: 'undo' };
      return marchSteps(view, mover, { col: mover.at.col, row: mover.at.row + 1 });
    },
  },
  {
    title: 'Musketeers fire',
    text: 'Every figure you see fires one shot. Musketeers fire at an adjacent tile for 16 damage per figure, and every figure has 40 health. There are no dice: the label on the target shows exactly what will happen. You have 2 attack orders each turn, and each assault uses one. A regiment that loses two figures at once breaks and falls back.',
    task: 'Fire your musketeers on B2 at the enemy on B3.',
    success: '3 × 16 = 48 damage: one figure fell and the next is wounded.',
    picture: { regiments: [{ type: 'infantry' }], badge: '16 ⚔' },
    setup: () => drillField([['infantry', 1, 3, 'B2'], ['infantry', 2, 2, 'B3'], ['cavalry', 2, 2, 'C4']]),
    done: view => view.attacks.some(a => a.hasMelee),
    guide: view => assaultSteps(view, B3, blue(view.state, 'infantry')),
  },
  {
    title: 'Cavalry charge',
    text: 'Cavalry are fast: they ride up to two tiles and may turn on the way. Ride exactly one tile and attack in the same turn to charge for +6 damage per rider; ride two and they cannot attack. Target an enemy one ride away and your cavalry ride and charge in a single order. Guns with no musketeers or cavalry on their tile take +4 damage per attacking musketeer or rider: hunt them with your horse.',
    task: 'Charge the Red guns on A3 with your cavalry.',
    success: 'Charge! 16 + 6 per rider, and unscreened guns take +4 more per figure.',
    picture: { regiments: [{ type: 'cavalry' }], badge: '+6 ⚔' },
    setup: () => drillField([['cavalry', 1, 2, 'A1'], ['artillery', 2, 2, 'A3'], ['infantry', 2, 2, 'C4']]),
    done: view => view.attacks.some(a => a.bonuses.includes('cavalry-charge')),
    guide: view => {
      const riders = blue(view.state, 'cavalry');
      if (riders.some(e => e.unit.hasMoved && e.unit.movedSquares > 1)) return { text: 'Cavalry that ride two tiles cannot attack that turn. Press Undo to take the ride back.', control: 'undo' };
      return assaultSteps(view, A3, riders, riders.some(e => distance(e.at, A3) === 2) ? 'Your cavalry will ride to A2 and charge. ' : '');
    },
  },
  {
    title: 'Field guns',
    text: 'Field guns fire straight up their own column, over anything in between. Range matters: 20 damage per gun at 2 tiles, but only 6 at 1 or 3 tiles. Guns only move sideways along your home row, so keep your line in front of them. When guns deal 40 or more damage in one assault, survivors fall back after losing just one figure, shaken and unable to attack next turn.',
    task: 'Bombard the musketeers on B3 with your guns.',
    success: '2 × 20 = 40 damage: the target fell back, shaken for a turn.',
    picture: { regiments: [{ type: 'artillery' }], badge: '20 ⚔' },
    setup: () => drillField([['artillery', 1, 2, 'B1'], ['infantry', 2, 3, 'B3'], ['cavalry', 2, 2, 'C4']]),
    done: view => view.attacks.some(a => a.hasArtillery && a.targetSquare.row === 2),
    guide: view => assaultSteps(view, B3, blue(view.state, 'artillery'), 'Range 2: 20 damage per gun. '),
  },
  {
    title: 'Flanking',
    text: 'Attack one target from several tiles at once to overwhelm it. From two tiles every shot deals +10 damage; from three tiles, +20. A coordinated assault still costs just one order, so gather your regiments before you strike. When an assault empties a tile, attackers next to it may advance into it.',
    task: 'Assault B3 from A3, B2 and C3 at once.',
    success: 'Surrounded! Three tiles gave +20 per shot, all for a single order.',
    picture: { regiments: [{ type: 'infantry' }, { type: 'infantry' }, { type: 'infantry' }], badge: '+20' },
    setup: () => drillField([
      ['infantry', 1, 2, 'A3'], ['infantry', 1, 2, 'B2'], ['infantry', 1, 2, 'C3'],
      ['infantry', 2, 3, 'B3'], ['artillery', 2, 1, 'C4'],
    ]),
    done: view => view.attacks.some(a => a.bonuses.includes('flanking-3')),
    guide: view => assaultSteps(view, B3, blue(view.state, 'infantry')),
  },
  {
    title: 'Combined arms',
    text: 'Different troops strengthen each other. An assault with two troop types adds +6 to every shot; with musketeers, cavalry and guns together, +10. Mixing also protects: on a shared tile musketeers take hits first, screening the cavalry, and both screen the guns. Guns firing from another tile add flanking too, so the best assaults stack both bonuses.',
    task: 'Assault B3 with your musketeers and cavalry together.',
    success: 'Combined arms! Add guns from another tile to stack flanking too.',
    picture: { regiments: [{ type: 'infantry' }, { type: 'cavalry' }, { type: 'artillery' }], badge: '+10' },
    setup: () => drillField([
      ['infantry', 1, 2, 'B2'], ['cavalry', 1, 2, 'B2'], ['artillery', 1, 2, 'B1'],
      ['infantry', 2, 3, 'B3'], ['infantry', 2, 2, 'B4'],
    ]),
    done: view => view.attacks.some(a => a.bonuses.some(b => b.startsWith('combined-arms'))),
    guide: view => assaultSteps(view, B3, blue(view.state, 'infantry', 'cavalry')),
  },
  {
    title: 'Deploy',
    text: 'Every battle begins with deployment. Place your regiments on your home row, up to three per tile; neither side sees the other\'s formation until both are ready. Ground matters: guns on a hill deal +8 damage per gun, and troops in woods take 6 less damage from every shot. Quick formation sets everyone up for you, and Reset starts over.',
    task: 'Deploy your three regiments, then press READY.',
    success: 'Battle stations! Both formations are now revealed.',
    picture: { regiments: [{ type: 'infantry' }, { type: 'cavalry' }, { type: 'artillery' }], badge: 'Ready' },
    setup: () => drillField([['infantry', 2, 3, 'B4'], ['cavalry', 2, 2, 'A4'], ['artillery', 2, 2, 'C4']], {
      reserve: [['infantry', 3], ['cavalry', 2], ['artillery', 2]],
      terrain: { C1: 'hill', A2: 'woods', A4: 'hill', C3: 'woods' },
    }),
    done: view => view.state.phase !== 'deployment' && !view.state.p1Reserve.length,
    guide: view => {
      const step = deploySteps(view);
      return view.state.p1Reserve.length ? { ...step, hold: 'Deploy all three regiments before pressing READY.' } : step;
    },
  },
  {
    title: 'Take the flag',
    text: 'Put it all together. Red guards its flag with musketeers on B3. Your guns on B1 are in range, your musketeers on A3 are in contact, and your cavalry on C2 can ride to C3 and charge. Break the line in one combined assault from three tiles, advance into the gap, then end your turn and march onto the flag at B4.',
    task: 'Capture the Red flag on B4.',
    success: 'Victory! You know the ropes. Time for a real battle.',
    picture: { regiments: [{ type: 'artillery' }, { type: 'infantry' }, { type: 'cavalry' }], badge: '⚑' },
    setup: () => drillField([
      ['artillery', 1, 2, 'B1'], ['infantry', 1, 3, 'A3'], ['cavalry', 1, 2, 'C2'],
      ['infantry', 2, 3, 'B3'], ['artillery', 2, 1, 'C4'],
    ]),
    done: view => view.state.winner === 1,
    guide: view => {
      const { state } = view;
      if (hasEnemy(state, B3)) return assaultSteps(view, B3, blue(state), 'Three tiles and three troop types: both bonuses. ');
      if (hasEnemy(state, B4) && blue(state, 'infantry', 'cavalry').some(e => distance(e.at, B4) === 1)) {
        // The defenders fell back onto their flag: drive them off it before marching in.
        const crew = blue(state).filter(e => canJoin(state, e, B4));
        if (!crew.length || state.actionPoints === 0) return { text: `Red fell back onto its flag. ${END_TURN}`, control: 'end' };
        const step = assaultSteps(view, B4, crew);
        return step.control === 'restart' ? step : { ...step, text: `Red fell back onto its flag: drive them off it. ${step.text}` };
      }
      const onB3 = blue(state).filter(e => same(e.at, B3));
      const ready = onB3.find(e => getValidMoves(state, e.unit, e.at).some(p => same(p, B4)));
      if (ready) return marchSteps(view, ready, B4, 'take the flag');
      if (onB3.length) return { text: `The gap is yours. ${END_TURN}`, control: 'end' };
      const advancers = blue(state).filter(e => same(e.unit.advance ?? null, B3));
      const chosen = advancers.find(e => view.selected.includes(e.unit.id));
      if (chosen) return marchSteps(view, chosen, B3, 'advance');
      if (advancers.length) return { text: `B3 is clear! Tap ${describe(advancers)} to advance into the gap.`, units: advancers.map(e => e.unit.id) };
      // Whoever the player already picked may march into the gap; otherwise suggest the first that can.
      const marchers = blue(state, 'infantry', 'cavalry').filter(e => getValidMoves(state, e.unit, e.at).some(p => same(p, B3)));
      const marcher = marchers.find(e => view.selected.includes(e.unit.id)) ?? marchers[0];
      if (marcher) return marchSteps(view, marcher, B3, 'march into the gap');
      return { text: `March onto the flag at B4. ${END_TURN}`, tiles: [B4], control: 'end' };
    },
  },
];

/** What the coach shows for a drill right now: the success note once done (and it stays done), otherwise the next step. */
export function coachGuidance(lesson: TutorialLesson, view: TutorialView, alreadyDone = false): Guidance & { done: boolean } {
  return alreadyDone || lesson.done(view) ? { done: true, text: lesson.success } : { done: false, ...lesson.guide(view) };
}
