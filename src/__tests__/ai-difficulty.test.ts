import { afterEach, describe, expect, test } from 'bun:test';
import { checkWinCondition, confirmHandoff, endTurn } from '../actions';
import { AI_PROFILES, computerStep } from '../ai';
import type { AIDifficulty } from '../ai';
import { createBattleState, createInitialState, createUnit } from '../game-state';
import { randomTerrain, withTerrain } from '../terrain';
import { SCENARIOS } from '../types';
import type { GameState, GridRow, Unit } from '../types';

const LEVELS: AIDifficulty[] = ['recruit', 'veteran', 'marshal', 'emperor'];
const random = Math.random;
afterEach(() => { Math.random = random; });

function battlefield(placements: Array<[number, number, Unit]>): GameState {
  const state = { ...createInitialState(), phase: 'playing' as const };
  return { ...state, grid: state.grid.map((row, r) => row.map((sq, c) => ({ ...sq,
    units: placements.filter(([col, rr]) => col === c && rr === r).map(([, , unit]) => unit),
  })) as unknown as GridRow) };
}

/** Seeded ground, so a battle between two levels always plays out the same way. */
function seeded(seed: number) { return () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32); }

/** Plays one battle with blue and red at the given levels; returns the winner, or 0 after 40 turns. */
function battle(state: GameState, blue: AIDifficulty, red: AIDifficulty): number {
  for (let turn = 0; turn < 40; turn++) {
    for (let i = 0; i < 40 && !checkWinCondition(state); i++) {
      const step = computerStep(state, state.currentPlayer === 1 ? blue : red);
      if (!step) break;
      state = step.state;
    }
    const winner = checkWinCondition(state);
    if (winner) return winner;
    state = confirmHandoff(endTurn(state));
  }
  return 0;
}

/** Wins for `level` against `rival` on seeded mirrored ground, each side played once per map. */
function record(level: AIDifficulty, rival: AIDifficulty, scenario: number, maps: number) {
  let wins = 0, losses = 0;
  for (let map = 0; map < maps; map++) for (const side of [1, 2]) {
    const start = withTerrain(createBattleState(SCENARIOS[scenario]!), randomTerrain({ symmetric: true }, seeded(map * 7919 + 17)));
    const winner = battle(start, side === 1 ? level : rival, side === 1 ? rival : level);
    if (winner === side) wins++; else if (winner) losses++;
  }
  return { wins, losses };
}

describe('computer difficulty levels', () => {
  test('each level looks further than the one below it', () => {
    const { recruit, veteran, marshal, emperor } = AI_PROFILES;
    expect(recruit).toMatchObject({ replies: false, coordination: false, rollouts: 0 });
    expect(veteran).toMatchObject({ replies: true, coordination: true, rollouts: 0 });
    expect(marshal).toMatchObject({ replies: true, coordination: true });
    expect(recruit.candidates).toBeLessThan(veteran.candidates);
    expect(marshal.candidates).toBeGreaterThanOrEqual(veteran.candidates);
    expect(marshal.rollouts).toBeGreaterThan(0);
    expect(emperor).toMatchObject({ replies: true, coordination: true });
    expect(emperor.candidates).toBeGreaterThanOrEqual(marshal.candidates);
    expect(emperor.foresight).toBeGreaterThan(marshal.rollouts);
  });

  test('Veteran stays the default, as the Daily March relies on', () => {
    const state = createBattleState(SCENARIOS[1]!);
    expect(computerStep(state)).toEqual(computerStep(state, 'veteran'));
  });

  test.each(LEVELS)('%s plays a whole battle deterministically and without RNG', level => {
    Math.random = () => { throw Error('Unexpected RNG'); };
    let state = createBattleState(SCENARIOS[1]!);
    for (let turn = 0; turn < 12 && !checkWinCondition(state); turn++) {
      for (let i = 0; i < 40 && !checkWinCondition(state); i++) {
        const step = computerStep(state, level);
        if (!step) break;
        expect(computerStep(state, level)).toEqual(step);
        state = step.state;
      }
      if (!checkWinCondition(state)) state = confirmHandoff(endTurn(state));
    }
  }, 30000);

  test.each(LEVELS)('%s takes the enemy flag when it can', level => {
    const rider = createUnit('cavalry', 1, 2);
    const state = battlefield([[1, 2, rider], [0, 0, createUnit('infantry', 2, 2)], [2, 1, createUnit('artillery', 2, 1)]]);
    expect(checkWinCondition(computerStep(state, level)!.state)).toBe(1);
  });

  test('Marshal never plans inside its own rollouts, whatever Recruit is tuned to', () => {
    const recruit = AI_PROFILES.recruit;
    AI_PROFILES.recruit = { ...recruit, rollouts: 3 };
    try {
      const state = createBattleState(SCENARIOS[2]!), started = performance.now();
      expect(computerStep(state, 'marshal')).not.toBeNull();
      expect(performance.now() - started).toBeLessThan(5000);
    } finally { AI_PROFILES.recruit = recruit; }
  });

  test('stronger levels win more battles against weaker ones', () => {
    // Pinned seeds (rules 4): Marshal won 11 of 15 decided battles against Veteran, and Recruit 3 of 12.
    const marshal = record('marshal', 'veteran', 0, 8), recruit = record('recruit', 'veteran', 1, 6);
    expect(marshal.wins).toBeGreaterThan(marshal.losses);
    expect(recruit.wins).toBeLessThan(recruit.losses);
  }, 30000);

  test('Emperor clearly outplays Marshal', () => {
    // Pinned seeds: Emperor won 12 of 16 battles and lost 4; over 48 seeded battles on every scenario it won 32 and lost 14.
    const emperor = record('emperor', 'marshal', 1, 8);
    expect(emperor.wins).toBeGreaterThan(emperor.losses * 2);
  }, 60000);
});
