import { describe, expect, test } from 'bun:test';
import { checkWinCondition } from '../actions';
import { applyPuzzleStep, PUZZLE_GOAL, PUZZLE_LESSONS, PUZZLES, puzzleField, puzzleGuidance, puzzleSteps, solvePuzzle } from '../puzzles';
import { tile } from '../tutorial';
import type { TutorialView } from '../tutorial';
import type { GameState } from '../types';

const view = (state: GameState, hint?: TutorialView['hint']): TutorialView =>
  ({ state, attacks: [], selected: [], target: null, move: null, ...(hint !== undefined ? { hint } : {}) });

describe('puzzles', () => {
  test('every puzzle has a unique id and starts in play, undecided, with Blue to move', () => {
    expect(new Set(PUZZLES.map(p => p.id)).size).toBe(PUZZLES.length);
    for (const puzzle of PUZZLES) {
      const state = puzzleField(puzzle);
      expect(state).toMatchObject({ phase: 'playing', currentPlayer: 1, actionPoints: 2, winner: null });
      expect(checkWinCondition(state)).toBeNull();
      expect(state.p1Reserve).toEqual([]);
      expect(state.p2Reserve).toEqual([]);
    }
  });

  test('every puzzle can be won this turn, and never in fewer than three orders', () => {
    for (const puzzle of PUZZLES) {
      let state = puzzleField(puzzle);
      const answer = solvePuzzle(state);
      expect(answer, puzzle.id).not.toBeNull();
      expect(answer!.length, puzzle.id).toBeGreaterThanOrEqual(3);
      for (const step of answer!) {
        const next = applyPuzzleStep(state, step);
        expect(next).not.toBe(state);
        state = next;
      }
      expect(checkWinCondition(state), puzzle.id).toBe(1);
    }
  });

  test('few opening orders lead to a win: the answer has to be found', () => {
    for (const puzzle of PUZZLES) {
      const state = puzzleField(puzzle);
      const winning = puzzleSteps(state).filter(step => solvePuzzle(applyPuzzleStep(state, step)) !== null);
      expect(winning.length, puzzle.id).toBeLessThanOrEqual(3);
    }
  });

  test('the solver reports when no win is left', () => {
    const state = puzzleField(PUZZLES[0]!);
    // Without attack orders the riders cannot get past Red's line.
    expect(solvePuzzle({ ...state, actionPoints: 0 })).toBeNull();
  });

  test('the coach gives the goal, then hints and dead ends on request', () => {
    const state = puzzleField(PUZZLES[1]!);
    expect(puzzleGuidance(view(state)).text).toBe(PUZZLE_GOAL);
    expect(puzzleGuidance(view(state, null))).toMatchObject({ control: 'restart' });
    const [first] = solvePuzzle(state)!;
    const hint = puzzleGuidance(view(state, [first!]));
    expect(hint.text).toBe('Hint: move your cavalry on B1 to B2.');
    expect(hint.tiles).toEqual([tile('B2')]);
    expect(hint.units).toEqual([first!.type === 'move' ? first!.id : '']);
  });

  test('hints tell apart regiments of one kind sharing a tile', () => {
    let state = puzzleField(PUZZLES.find(p => p.id === 'pincer')!);
    const [ride, assault] = solvePuzzle(state)!;
    state = applyPuzzleStep(state, ride!);
    // A3 holds a 3-figure and a 1-figure squadron; only the stronger one joins.
    expect(puzzleGuidance(view(state, [assault!])).text).toBe('Hint: attack A2 with your cavalry on B2 and 3-figure cavalry on A3.');
  });

  test('a puzzle is done once Blue has won', () => {
    const lesson = PUZZLE_LESSONS[0]!;
    let state = lesson.setup();
    expect(lesson.done(view(state))).toBe(false);
    for (const step of solvePuzzle(state)!) state = applyPuzzleStep(state, step);
    expect(lesson.done(view({ ...state, winner: checkWinCondition(state) }))).toBe(true);
  });
});
