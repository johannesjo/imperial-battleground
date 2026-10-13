// src/puzzles.ts
// Puzzles: fixed positions Blue must win in a single turn, by taking the red flag or destroying
// Red's whole army. Combat is exact, so every puzzle has a provable answer; the solver below finds it,
// checks each puzzle in the tests, and gives the player hints.
import type { GameState, Position, Square, Unit, UnitType } from './types';
import { attackSquare, checkWinCondition, moveUnit } from './actions';
import { stateFingerprint } from './commands';
import { getValidAttacks, getValidMoves } from './rules';
import { drillField, type Guidance, type TutorialLesson, type TutorialView } from './tutorial';

/** One order in a puzzle's answer: a regiment marching, or an assault by the given regiments. */
export type PuzzleStep =
  | { readonly type: 'move'; readonly id: string; readonly from: Position; readonly to: Position }
  | { readonly type: 'attack'; readonly ids: readonly string[]; readonly target: Position };

type Placement = readonly [type: UnitType, owner: 1 | 2, level: number, square: string];
type Terrain = NonNullable<Square['terrain']>;

export interface Puzzle {
  readonly id: string;
  readonly title: string;
  /** A gentle nudge, short enough to read beside the board. */
  readonly tip: string;
  readonly units: readonly Placement[];
  readonly terrain?: Readonly<Record<string, Terrain>>;
}

/** Red never moves in a puzzle: Blue has this one turn. */
export function puzzleField(puzzle: Puzzle): GameState {
  return drillField(puzzle.units, { terrain: puzzle.terrain });
}

/** Every order Blue could give now. Formations are left out: each regiment marching alone reaches the same squares. */
export function puzzleSteps(state: GameState): PuzzleStep[] {
  const steps: PuzzleStep[] = [];
  const own = state.grid.flat().filter(sq => sq.units.some(u => u.owner === state.currentPlayer));
  for (const sq of own) {
    for (const unit of sq.units) {
      for (const to of getValidMoves(state, unit, sq.position)) steps.push({ type: 'move', id: unit.id, from: sq.position, to });
    }
  }
  if (state.actionPoints <= 0) return steps;
  const targets = state.grid.flat().filter(sq => sq.units.some(u => u.owner !== state.currentPlayer));
  for (const target of targets) {
    const able = own.flatMap(sq => sq.units.filter(u => u.owner === state.currentPlayer
      && getValidAttacks(state, sq.position, u.id).some(p => p.col === target.position.col && p.row === target.position.row)));
    // Every group of regiments that could strike together, from the whole line down to one.
    for (let mask = 1; mask < 1 << able.length; mask++) {
      steps.push({ type: 'attack', ids: able.filter((_, i) => mask & 1 << i).map(u => u.id), target: target.position });
    }
  }
  return steps;
}

/** Carries out one order; the state is unchanged if it is not allowed. */
export function applyPuzzleStep(state: GameState, step: PuzzleStep): GameState {
  if (step.type === 'move') return moveUnit(state, step.id, step.from, step.to);
  const sources = state.grid.flat().filter(sq => sq.units.some(u => step.ids.includes(u.id))).map(sq => sq.position);
  return attackSquare(state, sources, step.target, [...step.ids]).state;
}

/** The shortest way to win from here before the turn ends, or null if there is none. */
export function solvePuzzle(state: GameState): PuzzleStep[] | null {
  const me = state.currentPlayer;
  if (checkWinCondition(state) === me) return [];
  // Breadth first: each position is examined once, and the first win found is the shortest, so hints never take a detour.
  // The turn always ends: every order spends a regiment's march or strike.
  const seen = new Set([stateFingerprint(state)]);
  let frontier: Array<{ state: GameState; path: PuzzleStep[] }> = [{ state, path: [] }];
  while (frontier.length) {
    const next: typeof frontier = [];
    for (const node of frontier) {
      for (const step of puzzleSteps(node.state)) {
        const after = applyPuzzleStep(node.state, step);
        if (after === node.state) continue;
        const path = [...node.path, step];
        if (checkWinCondition(after) === me) return path;
        const key = stateFingerprint(after);
        if (seen.has(key)) continue;
        seen.add(key);
        next.push({ state: after, path });
      }
    }
    frontier = next;
  }
  return null;
}

/** Hand-picked from positions scripts/find-puzzles.ts generated: each has an answer, and the Marshal misses it.
 *  Easiest first. Tiles are named as on the board: B4 is Red's flag. */
export const PUZZLES: readonly Puzzle[] = [
  { id: 'quiet-road', title: 'The Quiet Road', tip: 'Riders halt when they come next to the enemy. Find the road around.',
    units: [['infantry', 1, 3, 'C1'], ['cavalry', 1, 3, 'C3'], ['cavalry', 2, 1, 'B2'], ['artillery', 2, 1, 'A4'], ['infantry', 2, 2, 'C2'], ['artillery', 2, 1, 'B4']] },
  { id: 'open-gate', title: 'Open the Gate', tip: 'A regiment next to the enemy can\'t slip to another tile next to them.',
    units: [['cavalry', 1, 3, 'B1'], ['cavalry', 1, 2, 'A3'], ['cavalry', 2, 1, 'B3'], ['cavalry', 2, 3, 'C2']] },
  { id: 'no-survivors', title: 'No Survivors', tip: 'No road to the flag? Then leave no red regiment standing.',
    units: [['artillery', 1, 3, 'B1'], ['infantry', 1, 2, 'A2'], ['cavalry', 1, 3, 'C2'], ['infantry', 2, 1, 'B2'], ['cavalry', 2, 1, 'C4']],
    terrain: { B3: 'woods', B1: 'woods' } },
  { id: 'pincer', title: 'Pincer', tip: 'Strike one tile from two sides for the flanking bonus.',
    units: [['cavalry', 1, 3, 'A3'], ['cavalry', 1, 3, 'C2'], ['cavalry', 1, 1, 'A3'], ['cavalry', 2, 3, 'C4'], ['artillery', 2, 1, 'A4'], ['cavalry', 2, 3, 'A2'], ['cavalry', 2, 1, 'A2']] },
  { id: 'two-targets', title: 'Two Targets', tip: 'Two attack orders, two red regiments. Make each order count.',
    units: [['cavalry', 1, 2, 'C3'], ['cavalry', 1, 2, 'B3'], ['infantry', 1, 3, 'C1'], ['infantry', 1, 1, 'B2'], ['infantry', 2, 3, 'B4'], ['infantry', 2, 3, 'C2']] },
  { id: 'breach', title: 'Into the Breach', tip: 'Victors may advance into the tile they cleared, even after attacking.',
    units: [['cavalry', 1, 3, 'A3'], ['infantry', 1, 2, 'C2'], ['cavalry', 1, 3, 'B2'], ['cavalry', 1, 1, 'B2'], ['cavalry', 2, 2, 'B3'], ['infantry', 2, 3, 'C3']],
    terrain: { C3: 'woods', C2: 'farmhouse' } },
  { id: 'surrounded', title: 'Surrounded', tip: 'Three sides beat two. Bring every rider you can.',
    units: [['cavalry', 1, 1, 'A2'], ['cavalry', 1, 1, 'C3'], ['cavalry', 1, 3, 'C1'], ['cavalry', 1, 2, 'B2'], ['infantry', 2, 2, 'C2'], ['cavalry', 2, 2, 'C2'], ['infantry', 2, 3, 'C4']] },
  { id: 'fall-back', title: 'Fall Back!', tip: 'Beaten regiments fall back a tile. Be ready to chase them.',
    units: [['artillery', 1, 2, 'B1'], ['cavalry', 1, 3, 'B2'], ['cavalry', 2, 3, 'C4'], ['cavalry', 2, 2, 'C3'], ['infantry', 2, 2, 'B3'], ['artillery', 2, 3, 'C4']] },
  { id: 'crossfire', title: 'Crossfire', tip: 'Guns and muskets from one tile fire together. Then mind where Red runs.',
    units: [['cavalry', 1, 3, 'A3'], ['cavalry', 1, 3, 'B2'], ['artillery', 1, 3, 'C1'], ['infantry', 1, 3, 'C1'], ['cavalry', 2, 3, 'C2'], ['infantry', 2, 3, 'A4']] },
  { id: 'clean-sweep', title: 'Clean Sweep', tip: 'Woods blunt every shot. Bring enough to finish the job.',
    units: [['cavalry', 1, 3, 'B2'], ['artillery', 1, 2, 'A1'], ['cavalry', 1, 3, 'C2'], ['infantry', 2, 1, 'B4'], ['infantry', 2, 2, 'A2']],
    terrain: { A2: 'woods' } },
  { id: 'long-way', title: 'The Long Way Round', tip: 'Every gun counts. Plan both orders before the first shot.',
    units: [['cavalry', 1, 1, 'C2'], ['artillery', 1, 1, 'B1'], ['cavalry', 1, 3, 'B2'], ['artillery', 1, 1, 'A1'], ['infantry', 2, 2, 'B4'], ['infantry', 2, 1, 'A2'], ['artillery', 2, 1, 'C4'], ['cavalry', 2, 3, 'C4']] },
  { id: 'twice', title: 'Twice at the Gate', tip: 'One charge may not be enough. You have two.',
    units: [['cavalry', 1, 2, 'B2'], ['cavalry', 1, 3, 'A3'], ['infantry', 2, 3, 'A4'], ['artillery', 2, 1, 'B4'], ['cavalry', 2, 1, 'B4']] },
];

const TROOPS: Record<UnitType, string> = { infantry: 'musketeers', cavalry: 'cavalry', artillery: 'guns', warriors: 'warriors' };
const tileName = (p: Position) => `${String.fromCharCode(65 + p.col)}${p.row + 1}`;
const list = (items: string[]) => items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;

function located(state: GameState, ids: readonly string[]): Array<{ unit: Unit; at: Position }> {
  return state.grid.flat().flatMap(sq => sq.units.filter(u => ids.includes(u.id)).map(unit => ({ unit, at: sq.position })));
}

/** "your guns on B1 and cavalry on B2": who the hint means, by troop and tile. */
function describe(state: GameState, ids: readonly string[]): string {
  const tiles = new Map<string, Set<string>>();
  for (const { unit, at } of located(state, ids)) tiles.set(tileName(at), (tiles.get(tileName(at)) ?? new Set()).add(TROOPS[unit.type]));
  return `your ${list([...tiles].map(([at, troops]) => `${list([...troops])} on ${at}`))}`;
}

export const PUZZLE_GOAL = 'Win this turn: take the flag on B4, or destroy every red regiment.';

/** The coach's line for a puzzle: the goal, or the next step of the answer once the player asks for a hint. */
export function puzzleGuidance(view: TutorialView): Guidance {
  const { hint, state } = view;
  if (hint === null) return { text: 'No win from here. Tap Retry to start over.', control: 'restart' };
  const step = hint?.[0];
  if (!step) return { text: PUZZLE_GOAL };
  if (step.type === 'move') return { text: `Hint: move ${describe(state, [step.id])} to ${tileName(step.to)}.`, units: [step.id], tiles: [step.to] };
  return { text: `Hint: attack ${tileName(step.target)} with ${describe(state, step.ids)}.`, units: [...step.ids], tiles: [step.target] };
}

/** The puzzles as coach lessons: no step-by-step guidance, only the goal and hints on request. */
export const PUZZLE_LESSONS: readonly TutorialLesson[] = PUZZLES.map(puzzle => ({
  title: puzzle.title,
  tip: puzzle.tip,
  success: 'Solved! The field is yours.',
  setup: () => puzzleField(puzzle),
  done: view => view.state.winner === 1,
  guide: puzzleGuidance,
}));
