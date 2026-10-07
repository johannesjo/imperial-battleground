import { describe, expect, test } from 'bun:test';
import { createDeploymentState, placeDeployment, returnToReserve, resetDeployment, quickDeployment, readyDeployment, deploymentView } from '../deployment';
import { confirmHandoff, deployUnit } from '../actions';
import { SCENARIOS, type GameState } from '../types';
import { withTerrain } from '../terrain';

const start = () => createDeploymentState(SCENARIOS[2]!);
const troops = (state: ReturnType<typeof start>) => state.grid.flat().flatMap(s => s.units);

describe('private initial deployment', () => {
  test('begins with both full armies in reserve and no combat resolution', () => {
    const state = start();
    expect(state.phase).toBe('deployment');
    expect(troops(state)).toHaveLength(0);
    expect(state.p1Reserve).toHaveLength(12);
    expect(state.p2Reserve).toHaveLength(12);
    expect(readyDeployment(state)).toBe(state);
    expect(state.winner).toBeNull();
  });
  test('placement is free, reversible, limited to home tiles and three regiments', () => {
    let state = start();
    const original = state;
    const unit = state.p1Reserve[0]!;
    expect(placeDeployment(state, unit.id, { col: 0, row: 1 })).toBe(state);
    expect(placeDeployment(state, state.p2Reserve[0]!.id, { col: 0, row: 0 })).toBe(state);
    state = placeDeployment(state, unit.id, { col: 0, row: 0 });
    state = placeDeployment(state, unit.id, { col: 2, row: 0 });
    expect(state.grid[0]![0]!.units).toHaveLength(0);
    expect(state.grid[0]![2]!.units[0]).toMatchObject({ id: unit.id, hasMoved: false, hasAttacked: false });
    state = returnToReserve(state, unit.id);
    expect(troops(state)).toHaveLength(0);
    for (const unit of state.p1Reserve.slice(0, 3)) state = placeDeployment(state, unit.id, { col: 0, row: 0 });
    expect(placeDeployment(state, state.p1Reserve[0]!.id, { col: 0, row: 0 })).toBe(state);
    expect(state.actionPoints).toBe(original.actionPoints);
    expect(state.turnNumber).toBe(1);
    expect(resetDeployment(state).p1Reserve).toHaveLength(12);
  });
  test('quick formation preserves armies and capacity for every scenario', () => {
    for (const scenario of SCENARIOS) {
      const initial = createDeploymentState(scenario), state = quickDeployment(initial);
      expect(troops(state).length + state.p1Reserve.length).toBe(initial.p1Reserve.length);
      expect(troops(state).length).toBe(Math.min(9, initial.p1Reserve.length));
      expect(state.grid.flat().every(s => s.units.length <= 3)).toBe(true);
      expect(quickDeployment(state)).toEqual(state);
      expect(state.p2Reserve).toEqual(initial.p2Reserve);
    }
  });
  test('both players commit privately before battle and start with ready troops', () => {
    const p1 = quickDeployment(start());
    let state = readyDeployment(p1);
    expect(state.phase).toBe('deployment-handoff');
    expect(resetDeployment(state)).toBe(state);
    state = { ...state, phase: 'deployment' };
    expect(troops(deploymentView(state))).toHaveLength(0);
    expect(deploymentView(state).p1Reserve).toHaveLength(0);
    state = quickDeployment(state);
    expect(troops(deploymentView(state)).every(u => u.owner === 2)).toBe(true);
    state = readyDeployment(state);
    expect(state.phase).toBe('handoff');
    expect(state.currentPlayer).toBe(1);
    state = confirmHandoff(state);
    expect(state.phase).toBe('playing');
    expect(state.actionPoints).toBe(2);
    expect(troops(state).every(u => !u.hasMoved && !u.hasAttacked)).toBe(true);
  });
  test('computer formation does not depend on the human setup', () => {
    const initial = start();
    const withHuman = quickDeployment(initial);
    const emptyEnemy = quickDeployment({ ...initial, currentPlayer: 2 });
    const placedEnemy = quickDeployment({ ...withHuman, currentPlayer: 2 });
    expect(placedEnemy.grid[3]).toEqual(emptyEnemy.grid[3]);
    expect(placedEnemy.p2Reserve).toEqual(emptyEnemy.p2Reserve);
  });
  test('optional reserves survive setup and later arrivals remain spent', () => {
    let state = start();
    state = placeDeployment(state, state.p1Reserve[0]!.id, { col: 1, row: 0 });
    state = readyDeployment(state);
    state = quickDeployment({ ...state, phase: 'deployment' });
    state = confirmHandoff(readyDeployment(state));
    expect(state.p1Reserve).toHaveLength(11);
    const id = state.p1Reserve[0]!.id;
    state = deployUnit(state, id, { col: 0, row: 0 });
    expect(troops(state).find(u => u.id === id)).toMatchObject({ hasMoved: true, hasAttacked: true });
  });
});

test('quick formation sends guns to home-row hills', () => {
  const terrain = (hills: Array<[number, number]>) => [0, 1, 2, 3].map(row => [0, 1, 2].map(col =>
    hills.some(([r, c]) => r === row && c === col) ? 'hill' as const : 'plain' as const));
  const state = withTerrain(start(), terrain([[0, 0], [3, 2]]));
  const guns = (s: GameState, row: number) => s.grid[row]!.filter(sq => sq.units.some(u => u.type === 'artillery')).map(sq => sq.position.col);
  expect(guns(quickDeployment(state), 0)).toContain(0);
  expect(guns(quickDeployment({ ...state, currentPlayer: 2 }), 3)).toContain(2);
});
