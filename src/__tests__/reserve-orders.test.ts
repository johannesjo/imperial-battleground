import { describe, expect, test } from 'bun:test';
import { attackSquare, confirmHandoff, endTurn } from '../actions';
import { BattleRecording, replayBattle, stateFingerprint } from '../commands';
import { createDeploymentState, quickDeployment, readyDeployment } from '../deployment';
import { createCampaignBattle, startCampaign } from '../campaign';
import { createHordeBattle, startHorde } from '../horde';
import { createInitialState, createUnit, ordersLeft, ordersText, reserveLeft } from '../game-state';
import { isFairInitialState } from '../online-core';
import { DEFAULT_AP, MAX_RESERVE_ORDERS, SCENARIOS, type GameState, type GridRow, type Unit } from '../types';

const RESERVE = SCENARIOS[1]!.reserveOrders!;

/** Both armies deployed, Blue to move. */
function battle(scenario = 1): GameState {
  const state = readyDeployment(quickDeployment(createDeploymentState(SCENARIOS[scenario]!)));
  return confirmHandoff(readyDeployment(quickDeployment({ ...state, phase: 'deployment' })));
}

/** Red to move with musketeers next to three Blue regiments. Strong ones (the default) survive every
 *  volley, so none earns momentum; single figures are cleared, and the first clear does. */
function redVolleys(reserve: number, blueFigures = 5): GameState {
  const red = (col: number) => [col, 2, createUnit('infantry', 2, 3)] as const;
  const blue = (col: number) => [col, 1, createUnit('infantry', 1, blueFigures)] as const;
  const placed: ReadonlyArray<readonly [number, number, Unit]> = [red(0), red(1), red(2), blue(0), blue(1), blue(2)];
  const state = createInitialState();
  return { ...state, phase: 'playing', currentPlayer: 2, reserveOrders: { 2: reserve }, actionPoints: DEFAULT_AP + reserve, maxActionPoints: DEFAULT_AP + reserve,
    grid: state.grid.map((row, r) => row.map((sq, c) => ({ ...sq, units: placed.filter(([col, rr]) => col === c && rr === r).map(([, , u]) => u) })) as unknown as GridRow) };
}

describe('reserve orders', () => {
  test('scenario battles give Red, which moves second, the reserve on top of its two orders', () => {
    const blue = battle();
    expect(blue.reserveOrders).toEqual({ 2: RESERVE });
    expect([blue.currentPlayer, blue.actionPoints]).toEqual([1, DEFAULT_AP]);
    const red = confirmHandoff(endTurn(blue));
    expect([red.actionPoints, reserveLeft(red)]).toEqual([DEFAULT_AP + RESERVE, RESERVE]);
    expect(ordersText(red)).toBe(`${DEFAULT_AP} attack orders + ${RESERVE} reserve orders`);
    expect(ordersLeft(red)).toEqual({ regular: DEFAULT_AP, reserve: RESERVE });
    expect(ordersText(blue)).toBe(`${DEFAULT_AP} attack orders`);
  });

  test('a turn that keeps to its regular orders saves the whole reserve', () => {
    let red = confirmHandoff(endTurn(battle()));
    red = { ...red, actionPoints: red.actionPoints - DEFAULT_AP };
    const next = confirmHandoff(endTurn(confirmHandoff(endTurn(red))));
    expect(next.reserveOrders).toEqual({ 2: RESERVE });
    expect(next.actionPoints).toBe(DEFAULT_AP + RESERVE);
  });

  test('a third attack spends a reserve order, which is gone for later turns', () => {
    let red = redVolleys(RESERVE);
    for (const col of [0, 1, 2]) red = attackSquare(red, [{ col, row: 2 }], { col, row: 1 }).state;
    expect(red.momentum).toBeUndefined();
    expect(reserveLeft(red)).toBe(RESERVE - 1);
    const after = endTurn(red);
    expect(after.reserveOrders).toEqual({ 2: RESERVE - 1 });
    expect(confirmHandoff(endTurn(confirmHandoff(after))).maxActionPoints).toBe(DEFAULT_AP + RESERVE - 1);
  });

  test('momentum and the Extra Orders card are spent before the reserve', () => {
    // The first cleared tile earns a momentum order, so three volleys stay within the regular orders.
    let red = redVolleys(RESERVE, 1);
    for (const col of [0, 1, 2]) red = attackSquare(red, [{ col, row: 2 }], { col, row: 1 }).state;
    expect(red.momentum).toBe(true);
    expect(ordersLeft(red)).toEqual({ regular: 0, reserve: RESERVE });
    expect(endTurn(red).reserveOrders).toEqual({ 2: RESERVE });
    // An Extra Orders card adds one order to this turn, which goes before the reserve too.
    let carded = { ...redVolleys(RESERVE), actionPoints: DEFAULT_AP + RESERVE + 1 };
    for (const col of [0, 1, 2]) carded = attackSquare(carded, [{ col, row: 2 }], { col, row: 1 }).state;
    expect(endTurn(carded).reserveOrders).toEqual({ 2: RESERVE });
  });

  test('an empty reserve leaves the usual two orders', () => {
    const red = confirmHandoff(endTurn(confirmHandoff(endTurn(redVolleys(0)))));
    expect(red.actionPoints).toBe(DEFAULT_AP);
    expect(ordersText(red)).toBe(`${DEFAULT_AP} attack orders`);
  });

  test('the reserve is part of the fingerprint, the replay check and the online starting state', () => {
    const start = battle();
    expect(stateFingerprint(start)).not.toBe(stateFingerprint({ ...start, reserveOrders: { 2: RESERVE - 1 } }));
    const initial = createDeploymentState(SCENARIOS[0]!);
    expect(isFairInitialState(initial, 0)).toBe(true);
    const { reserveOrders: _, ...noReserve } = initial;
    expect(isFairInitialState(noReserve, 0)).toBe(false);
    // A turn that spends a reserve order replays and verifies, and so does the turn after it.
    const recording = new BattleRecording();
    let red = redVolleys(RESERVE);
    for (const col of [0, 1, 2]) {
      const { state, attackResult } = attackSquare(red, [{ col, row: 2 }], { col, row: 1 });
      recording.capture(red, state, attackResult);
      red = state;
    }
    const handoff = endTurn(red);
    recording.capture(red, handoff);
    const blue = confirmHandoff(handoff);
    recording.capture(handoff, blue);
    const back = endTurn(blue);
    recording.capture(blue, back);
    const replayed = replayBattle(JSON.parse(JSON.stringify(recording.export()))).at(-1)!;
    expect([replayed.reserveOrders, replayed.maxActionPoints]).toEqual([{ 2: RESERVE - 1 }, DEFAULT_AP + RESERVE - 1]);
  });

  test('each scenario sets its own reserve, at most MAX_RESERVE_ORDERS', () => {
    expect(SCENARIOS.map(s => createDeploymentState(s).reserveOrders)).toEqual([{ 2: 2 }, { 2: 2 }, { 2: 1 }]);
    for (const scenario of SCENARIOS) expect(scenario.reserveOrders ?? 0).toBeLessThanOrEqual(MAX_RESERVE_ORDERS);
  });

  test('Horde and the Campaign set their own odds, without a reserve', () => {
    expect(createHordeBattle(startHorde()).reserveOrders).toBeUndefined();
    expect(createCampaignBattle(startCampaign()).reserveOrders).toBeUndefined();
  });
});
