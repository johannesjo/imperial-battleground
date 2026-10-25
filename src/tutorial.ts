// src/tutorial.ts
import type { AttackResult, GameState, GridRow, Player, Position, Square, Unit, UnitType } from './types';
import { assaultVerb } from './types';
import { createInitialState, createUnit, getSquare } from './game-state';
import { confirmHandoff, endTurn } from './actions';
import { getValidAttacks, getValidMoves } from './rules';
import type { PuzzleStep } from './puzzles';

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
  /** Puzzles only: the rest of an answer from here once the player asked for a hint, or null if none is left. */
  readonly hint?: readonly PuzzleStep[] | null;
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
  readonly control?: 'launch' | 'move' | 'square' | 'end' | 'undo' | 'restart';
  /** While set, committing early (the attack button, Ready) is held back, and this says what is still missing. */
  readonly hold?: string;
}

/** One drill of the guided tutorial: a small battlefield, the rule it shows, and how to tell it is done. */
export interface TutorialLesson {
  readonly title: string;
  /** The rule the drill teaches, in a line short enough to read beside the board. */
  readonly tip: string;
  /** Shown once the task is done. */
  readonly success: string;
  readonly setup: () => GameState;
  readonly done: (view: TutorialView) => boolean;
  /** The next step towards the task, given what the player has done so far. */
  readonly guide: (view: TutorialView) => Guidance;
}

export type Placement = readonly [type: UnitType, owner: Player, level: number, square: string];
export type Terrain = NonNullable<Square['terrain']>;

/** Tile names as printed on the board: 'B2' is the middle column, Blue's second row. */
export const tile = (name: string): Position => ({ col: name.charCodeAt(0) - 65, row: Number(name.slice(1)) - 1 });
export const name = (p: Position) => `${String.fromCharCode(65 + p.col)}${p.row + 1}`;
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
export const NAMES: Record<UnitType, string> = { infantry: 'musketeers', cavalry: 'cavalry', artillery: 'guns', warriors: 'warriors' };

function blue(state: GameState, ...types: UnitType[]): Entry[] {
  return state.grid.flat().flatMap(sq => sq.units.filter(u => u.owner === 1 && (!types.length || types.includes(u.type))).map(unit => ({ unit, at: sq.position })));
}
const hasEnemy = (state: GameState, p: Position) => !!getSquare(state, p)?.units.some(u => u.owner === 2);
export const list = (items: string[]) => items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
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

const END_TURN = 'Press END TURN: Red stays put in drills, so your orders come straight back.';
const RESTART: Guidance = { text: 'Oops, that went off script! Press Restart to reset the drill.', control: 'restart' };

/** Walks the player through one coordinated assault: target, choose attackers, launch, and recover from mistakes. */
function assaultSteps(view: TutorialView, target: Position, crew: Entry[], launchNote = ''): Guidance {
  const { state, selected } = view;
  if (!hasEnemy(state, target)) return { ...RESTART, text: `The enemy slipped away from ${name(target)}. Press Restart to reset the drill.` };
  if (state.actionPoints === 0) return { text: `Out of attack orders for now. ${END_TURN}`, control: 'end' };
  const spent = crew.filter(e => e.unit.hasAttacked);
  if (spent.length) return { text: `${describe(spent).replace(/^your/, 'Your')} already attacked this turn. ${END_TURN}`, control: 'end' };
  const blocked = crew.filter(e => !canJoin(state, e, target));
  const stranded = blocked.filter(e => e.unit.hasMoved);
  if (stranded.length) return { text: `${describe(stranded).replace(/^your/, 'Your')} moved and can no longer reach ${name(target)} this turn. Press Undo to take that back.`, control: 'undo' };
  if (blocked.length) return { ...RESTART, text: `${describe(blocked).replace(/^your/, 'Your')} can't reach ${name(target)} from there. Press Restart to reset the drill.` };
  if (!same(view.target, target)) return { text: `Tap the red troops on ${name(target)} to take aim.`, tiles: [target] };
  const missing = crew.filter(e => !selected.includes(e.unit.id));
  if (missing.length) {
    const joined = crew.length > missing.length ? ' too' : '';
    return { text: `Now tap ${describe(missing)} to join the assault${joined}.`, units: missing.map(e => e.unit.id),
      hold: `Bring ${describe(missing)} along first: this drill strikes with everyone at once.` };
  }
  return { text: `${launchNote}Tap ${assaultVerb(crew.map(e => e.unit.type))} below, or tap ${name(target)} again.`, tiles: [target], control: 'launch' };
}

/** Walks the player through selecting one regiment and marching it to a tile; `verb` finishes "Tap B4 again … to …". */
function marchSteps(view: TutorialView, mover: Entry, to: Position, verb = 'march'): Guidance {
  if (!getValidMoves(view.state, mover.unit, mover.at).some(p => same(p, to))) return RESTART;
  if (!view.selected.includes(mover.unit.id)) return { text: `Tap your ${NAMES[mover.unit.type]} on ${name(mover.at)} to select them.`, units: [mover.unit.id] };
  if (!same(view.move, to)) return { text: `Now tap ${name(to)} to see where they'll go.`, tiles: [to] };
  return { text: `Tap MOVE HERE below, or tap ${name(to)} again, to ${verb}.`, tiles: [to], control: 'move' };
}

const A3 = tile('A3'), B3 = tile('B3'), B4 = tile('B4');

export const TUTORIAL: readonly TutorialLesson[] = [
  {
    title: 'First volley',
    tip: 'Welcome! You lead Blue. Musketeers fire next door. No dice: what you see is what you get.',
    success: 'Great shot! 48 damage. Red held its tile, so it fired back.',
    setup: () => drillField([['infantry', 1, 3, 'B2'], ['infantry', 2, 2, 'B3'], ['cavalry', 2, 2, 'C4']]),
    done: view => view.attacks.some(a => a.hasMelee),
    guide: view => assaultSteps(view, B3, blue(view.state, 'infantry'), 'The label on B3 shows exactly what will happen, Red\'s return fire too. '),
  },
  {
    title: 'Charge!',
    tip: 'Cavalry ride up to two tiles. Ride one and strike in the same order for a thundering charge bonus.',
    success: 'What a charge! +6 per rider, and exposed guns take +4 more.',
    setup: () => drillField([['cavalry', 1, 2, 'A1'], ['artillery', 2, 2, 'A3'], ['infantry', 2, 2, 'C4']]),
    done: view => view.attacks.some(a => a.bonuses.includes('cavalry-charge')),
    guide: view => {
      const riders = blue(view.state, 'cavalry');
      if (riders.some(e => e.unit.hasMoved && e.unit.movedSquares > 1)) return { text: 'Whoa there! Cavalry that ride two tiles can\'t attack that turn. Press Undo to take the ride back.', control: 'undo' };
      return assaultSteps(view, A3, riders, riders.some(e => distance(e.at, A3) === 2) ? 'Your cavalry will gallop to A2 and charge in one go. ' : '');
    },
  },
  {
    title: 'Big guns',
    tip: 'Guns fire up their column, right over anything in the way, and hit hardest two tiles out.',
    success: 'Boom! They break and fall back, shaken. Two tiles off, no return fire.',
    setup: () => drillField([['artillery', 1, 2, 'B1'], ['infantry', 1, 2, 'A1'], ['infantry', 2, 3, 'B3'], ['cavalry', 2, 2, 'C4']]),
    done: view => view.attacks.some(a => a.hasArtillery && a.targetSquare.row === 2),
    guide: view => assaultSteps(view, B3, blue(view.state, 'artillery'), 'Two tiles out is the sweet spot: 20 damage per gun. '),
  },
  {
    title: 'Form square',
    tip: 'Riders on B4 can charge you. In square they deal 12 less each, guns +10 more.',
    success: 'Square formed! Let them charge. Marching off ends the square.',
    setup: () => drillField([['infantry', 1, 3, 'B2'], ['cavalry', 2, 3, 'B4'], ['infantry', 2, 2, 'C4']]),
    done: view => blue(view.state, 'infantry').some(e => e.unit.square),
    guide: view => {
      const [foot] = blue(view.state, 'infantry');
      if (!foot) return RESTART;
      // Musketeers that marched this turn can't form square; once the turn passes they can, wherever they stand.
      if (foot.unit.hasMoved) return { text: 'Musketeers that march can\'t form square this turn. Press Undo to take that back.', control: 'undo' };
      if (foot.unit.hasAttacked || view.state.actionPoints === 0) return { text: `They fired this turn. ${END_TURN}`, control: 'end' };
      if (view.target) return { text: `No attack this time: tap Cancel, then your musketeers on ${name(foot.at)}.` };
      if (!view.selected.includes(foot.unit.id)) return { text: `Tap your musketeers on ${name(foot.at)}.`, units: [foot.unit.id] };
      return { text: 'Now tap the FORM SQUARE button.', tiles: [foot.at], control: 'square',
        hold: 'Form square first: this drill braces for the charge.' };
    },
  },
  {
    title: 'Seize the flag',
    tip: 'Gang up! Mixed troops from several tiles stack bonuses. Then march onto the red flag.',
    success: 'Victory! The flag is yours, Commander.',
    setup: () => drillField([
      ['artillery', 1, 2, 'B1'], ['infantry', 1, 3, 'A3'], ['cavalry', 1, 2, 'C2'],
      // A musketeer regiment guards the gun on C4: an army left with only guns has lost, which would end the drill early.
      ['infantry', 2, 3, 'B3'], ['artillery', 2, 1, 'C4'], ['infantry', 2, 1, 'C4'],
    ]),
    done: view => view.state.winner === 1,
    guide: view => {
      const { state } = view;
      if (hasEnemy(state, B3)) return assaultSteps(view, B3, blue(state), 'Three tiles and all three troop types: every bonus at once! ');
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
      if (onB3.length) return { text: `The gap is yours! ${END_TURN}`, control: 'end' };
      const advancers = blue(state).filter(e => same(e.unit.advance ?? null, B3));
      const chosen = advancers.find(e => view.selected.includes(e.unit.id));
      if (chosen) return marchSteps(view, chosen, B3, 'advance');
      if (advancers.length) return { text: `B3 is clear! Tap ${describe(advancers)} to advance into the gap.`, units: advancers.map(e => e.unit.id) };
      // Whoever the player already picked may march into the gap; otherwise suggest the first that can.
      const marchers = blue(state, 'infantry', 'cavalry').filter(e => getValidMoves(state, e.unit, e.at).some(p => same(p, B3)));
      const marcher = marchers.find(e => view.selected.includes(e.unit.id)) ?? marchers[0];
      if (marcher) return marchSteps(view, marcher, B3, 'march into the gap');
      return { text: `Next stop: the flag at B4. ${END_TURN}`, tiles: [B4], control: 'end' };
    },
  },
];

/** What the coach shows for a drill right now: the success note once done (and it stays done), otherwise the next step. */
export function coachGuidance(lesson: TutorialLesson, view: TutorialView, alreadyDone = false): Guidance & { done: boolean } {
  return alreadyDone || lesson.done(view) ? { done: true, text: lesson.success } : { done: false, ...lesson.guide(view) };
}
