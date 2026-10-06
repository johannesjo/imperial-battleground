import { expect, test } from 'bun:test';
import { battleSoundEvents } from '../sound';
import { IMPACT_TIME, volleyTime } from '../art';
import { attackSquare, deployUnit } from '../actions';
import { createInitialState, createUnit } from '../game-state';
import type { GameState, GridRow } from '../types';

test('each cannon fires with its visible volley and impact follows the shared timeline', () => {
  const gun = createUnit('artillery', 1, 3), enemy = createUnit('infantry', 2, 5);
  const initial = createInitialState();
  const before: GameState = { ...initial, phase: 'playing', grid: initial.grid.map((row, r) => row.map((sq, c) => ({ ...sq,
    units: c === 0 && r === 0 ? [gun] : c === 0 && r === 2 ? [enemy] : [],
  })) as unknown as GridRow) };
  const result = attackSquare(before, [{ col: 0, row: 0 }], { col: 0, row: 2 });
  const animation = { before, after: result.state, attack: result.attackResult, duration: 2400, startedAt: 0 };
  const events = battleSoundEvents(animation, false);
  const shots = events.filter(e => e.kind === 'cannon');
  expect(shots).toHaveLength(3);
  shots.forEach((shot, i) => expect(shot.at).toBeCloseTo(volleyTime(0, i, 'artillery') * 2.4));
  expect(events.find(e => e.kind === 'blast')!.at).toBeCloseTo(IMPACT_TIME * 2.4);
  expect(events.find(e => e.kind === 'reload')!.at).toBeGreaterThan(IMPACT_TIME * 2.4);
  expect(events.find(e => e.kind === 'infantry')!.at).toBeCloseTo(0.62 * 2.4);
  const flipped = battleSoundEvents(animation, true);
  expect(flipped.find(e => e.kind === 'blast')!.pan).toBeCloseTo(-events.find(e => e.kind === 'blast')!.pan);
  const fast = battleSoundEvents({ ...animation, duration: 1200 }, false);
  expect(fast.map(e => e.at)).toEqual(events.map(e => e.at / 2));
});

test('deployment uses troop-specific marching sounds without weapon sounds or state changes', () => {
  for (const type of ['infantry', 'cavalry', 'artillery'] as const) {
    const unit = createUnit(type, 1, 3);
    const before = { ...createInitialState(), phase: 'playing' as const, p1Reserve: [unit] };
    const after = deployUnit(before, unit.id, { col: 0, row: 0 });
    const snapshot = JSON.stringify({ before, after });
    const events = battleSoundEvents({ before, after, duration: 650, startedAt: 0 }, false);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ kind: type, at: 0, duration: 0.65 });
    expect(events[0]!.pan).toBeLessThan(0);
    expect(JSON.stringify({ before, after })).toBe(snapshot);
  }
});
