// Searches random positions for one-turn puzzles: solvable, not obvious, and missed by the computer.
// Usage: bun scripts/find-puzzles.ts [count] [seed] [seconds]
import { computerStep } from '../src/ai';
import { checkWinCondition } from '../src/actions';
import { applyPuzzleStep, puzzleField, puzzleSteps, solvePuzzle, type Puzzle } from '../src/puzzles';
import type { GameState, UnitType } from '../src/types';
import { seeded } from '../src/random';

const want = Number(process.argv[2] ?? 5);
const random = seeded(Number(process.argv[3] ?? 1));
const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)]!;
const name = (col: number, row: number) => `${'ABC'[col]}${row + 1}`;

function randomPuzzle(): Puzzle {
  const units: Array<readonly [UnitType, 1 | 2, number, string]> = [];
  const owner = new Map<string, 1 | 2>(), count = new Map<string, number>();
  const place = (type: UnitType, side: 1 | 2) => {
    for (let tries = 0; tries < 20; tries++) {
      const row = type === 'artillery' ? (side === 1 ? 0 : 3) : side === 1 ? Math.floor(random() * 3) : 1 + Math.floor(random() * 3);
      const at = name(Math.floor(random() * 3), row);
      if ((owner.get(at) ?? side) !== side || (count.get(at) ?? 0) >= 2) continue;
      if (side === 1 && at === 'B4') continue;
      owner.set(at, side); count.set(at, (count.get(at) ?? 0) + 1);
      units.push([type, side, 1 + Math.floor(random() * 3), at]);
      return;
    }
  };
  const types: UnitType[] = ['infantry', 'infantry', 'cavalry', 'cavalry', 'artillery'];
  for (let i = 0, n = 2 + Math.floor(random() * 3); i < n; i++) place(pick(types), 1);
  for (let i = 0, n = 2 + Math.floor(random() * 3); i < n; i++) place(pick(types), 2);
  const terrain: Record<string, 'woods' | 'hill' | 'farmhouse'> = {};
  if (random() < 0.6) for (let i = 0; i < 1 + Math.floor(random() * 3); i++) {
    const row = Math.floor(random() * 4), col = Math.floor(random() * 3), at = name(col, row);
    const kind = row === 0 || row === 3 ? pick(['woods', 'hill'] as const) : pick(['woods', 'woods', 'farmhouse'] as const);
    if (kind === 'farmhouse' && units.some(u => u[3] === at && u[0] !== 'infantry')) continue;
    terrain[at] = kind;
  }
  return { id: 'x', title: '', tip: '', units, terrain };
}

/** Whether the computer, playing Blue at its strongest, finds the win on its own. */
function computerWins(state: GameState): boolean {
  let s = state;
  for (let i = 0; i < 30; i++) {
    if (checkWinCondition(s) === 1) return true;
    const step = computerStep(s, 'marshal');
    if (!step) return false;
    s = step.state;
  }
  return checkWinCondition(s) === 1;
}

let found = 0;
const shapes = new Set<string>();
const stats = { tried: 0, solvable: 0, long: 0, narrow: 0, ai: 0 };
const deadline = Date.now() + Number(process.argv[4] ?? 120) * 1000;
while (found < want && Date.now() < deadline) {
  stats.tried++;
  const puzzle = randomPuzzle();
  const shape = JSON.stringify([puzzle.units, puzzle.terrain]);
  if (shapes.has(shape)) continue;
  shapes.add(shape);
  const state = puzzleField(puzzle);
  if (checkWinCondition(state)) continue;
  const answer = solvePuzzle(state);
  if (!answer) continue;
  stats.solvable++;
  if (answer.length < 3) continue;
  stats.long++;
  const first = puzzleSteps(state);
  const winning = first.filter(step => solvePuzzle(applyPuzzleStep(state, step)) !== null).length;
  if (winning > 3) continue;
  stats.narrow++;
  if (computerWins(state)) continue;
  stats.ai++;
  found++;
  console.log(JSON.stringify({ units: puzzle.units, terrain: puzzle.terrain, length: answer.length, winning, options: first.length }));
  console.log('  ' + answer.map(s => JSON.stringify(s)).join('\n  '));
}
console.error(stats);
