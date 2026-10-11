import { afterEach, describe, expect, test } from 'bun:test';
import { attackSquare, moveUnit, deployUnit } from '../actions';
import { animatedTroops, BATTLE_DURATION, IMPACT_TIME, troopPoses, battlePhase } from '../battle-animation';
import type { BattleAnimation } from '../battle-animation';
import { assaultFeedback, attackRestriction, battleEvent, blockedMoveFeedback, selectionFeedback } from '../feedback';
import { createInitialState, createUnit } from '../game-state';
import { figureFrame, volleyTime, MUSKET_FLIGHT } from '../art';
import type { GameState, GridRow, Unit, UnitType } from '../types';

const originalRandom = Math.random;
afterEach(() => { Math.random = originalRandom; });
function field(placements: Array<[number, number, Unit]>): GameState {
  const state = createInitialState();
  return { ...state, phase: 'playing', grid: state.grid.map((row, r) => row.map((sq, c) => ({ ...sq,
    units: placements.filter(([col, rr]) => col === c && rr === r).map(([, , u]) => u),
  })) as unknown as GridRow) };
}
function resolve(before: GameState, ids?: string[]): BattleAnimation {
  Math.random = () => 0;
  const result = attackSquare(before, [{ col: 0, row: 1 }], { col: 0, row: 2 }, ids);
  return { before, after: result.state, attack: result.attackResult, startedAt: 0, duration: BATTLE_DURATION };
}

describe('readable battle timeline', () => {
  test('prepared timelines remain deterministic across frames, orientations and caller edits', () => {
    const attacker = createUnit('cavalry', 1, 3);
    const animation = resolve(field([[0, 1, attacker], [0, 2, createUnit('infantry', 2, 5)]]));
    const expected = animatedTroops(animation, 0.3, false);
    const edited = animatedTroops(animation, 0.3, false);
    edited[0]!.x = 100;
    edited[0]!.facing = 'east';
    animatedTroops(animation, 0.8, true);
    animatedTroops(animation, 1, false);
    expect(animatedTroops(animation, 0.3, false)).toEqual(expected);
    const fresh = { ...animation };
    expect(animatedTroops(fresh, 0.3, true)).toEqual(animatedTroops(animation, 0.3, true));
  });
  test('charges accelerate and settle without a positional snap at either end', () => {
    const attacker = createUnit('cavalry', 1, 3);
    const animation = resolve(field([[0, 1, attacker], [0, 2, createUnit('infantry', 2, 5)]]));
    const pose = (t: number) => animatedTroops(animation, t, false).find(p => p.unit.id === attacker.id)!;
    const distance = (a: number, b: number) => Math.hypot(pose(a).x - pose(b).x, pose(a).y - pose(b).y);
    expect(distance(0.18, 0.181)).toBeLessThan(distance(0.25, 0.251) / 10);
    expect(distance(0.619, 0.62)).toBeLessThan(distance(0.55, 0.551) / 10);
    expect(distance(0, 1)).toBeCloseTo(0);
  });
  test('musket arrivals, reactions, casualties and reload share the impact clock', () => {
    const victim = createUnit('infantry', 2, 1);
    const animation = resolve(field([[0, 1, createUnit('infantry', 1, 3)], [0, 2, victim]]));
    for (let regiment = 0; regiment < 9; regiment++) for (let figure = 0; figure < 5; figure++) {
      expect(volleyTime(regiment, figure, 'infantry') + MUSKET_FLIGHT).toBeCloseTo(IMPACT_TIME);
      expect(volleyTime(regiment, figure, 'artillery')).toBeLessThan(IMPACT_TIME);
    }
    expect(battlePhase(animation, 0.3)).toBe('Taking aim');
    expect(battlePhase(animation, IMPACT_TIME)).toBe('Impact');
    expect(animatedTroops(animation, IMPACT_TIME - 0.001, false).find(p => p.unit.id === victim.id)!.unit.level).toBe(1);
    expect(animatedTroops(animation, IMPACT_TIME, false).find(p => p.unit.id === victim.id)!.unit.level).toBe(0);
    expect(figureFrame('infantry', { kind: 'attack', progress: 0.3, volleyIndex: 0 }, 0)).toBe(0);
    expect(figureFrame('infantry', { kind: 'attack', progress: 0.55, volleyIndex: 0 }, 0)).toBe(1);
  });
  test('every troop type walks during movement and deployment and settles into its idle pose', () => {
    for (const type of ['infantry', 'cavalry', 'artillery'] as UnitType[]) {
      const unit = createUnit(type, 1, 3);
      const before = field([[0, 0, unit]]);
      const after = moveUnit(before, unit.id, { col: 0, row: 0 }, { col: 1, row: 0 });
      expect(after).not.toBe(before);
      const animation = { before, after, startedAt: 0, duration: 650 };
      for (const flipped of [false, true]) {
        const moving = animatedTroops(animation, 0.4, flipped).find(p => p.unit.id === unit.id)!;
        expect(moving.motion?.kind).toBe('march');
        expect(moving.facing).toBe(flipped ? 'west' : 'east');
        expect(animatedTroops(animation, 1, flipped).find(p => p.unit.id === unit.id)!.motion).toBeUndefined();
      }
      const reserve = { ...field([]), p1Reserve: [unit] };
      const deployed = deployUnit(reserve, unit.id, { col: 0, row: 0 });
      expect(animatedTroops({ before: reserve, after: deployed, startedAt: 0, duration: 650 }, 0.4, false)[0]!.motion?.kind).toBe('march');
      expect(figureFrame(type, { kind: 'march', progress: 0.1, volleyIndex: 0 }, 0)).toBe(2);
      expect(figureFrame(type, { kind: 'march', progress: 0.35, volleyIndex: 0 }, 0)).toBe(3);
      expect(figureFrame(type, { kind: 'march', progress: 1, volleyIndex: 0 }, 0)).toBe(0);
    }
  });
  test('idle troops face the nearest enemy and attack poses face the actual target in either orientation', () => {
    for (const type of ['infantry', 'cavalry', 'artillery'] as UnitType[]) {
      for (const owner of [1, 2] as const) {
        const attacker = createUnit(type, owner, 3);
        const before = { ...field([[0, 1, attacker], [0, 2, createUnit('infantry', owner === 1 ? 2 : 1, 5)]]), currentPlayer: owner };
        const animation = resolve(before);
        expect(animation.attack).toBeDefined();
        for (const flipped of [false, true]) {
          expect(troopPoses(before, flipped).get(attacker.id)!.facing).toBe(flipped ? 'south' : 'north');
          expect(animatedTroops(animation, 0.3, flipped).find(p => p.unit.id === attacker.id)!.facing).toBe(flipped ? 'south' : 'north');
          if (type === 'cavalry') {
            expect(animatedTroops(animation, 0.5, flipped).find(p => p.unit.id === attacker.id)!.facing).toBe(flipped ? 'north' : 'south');
            expect(figureFrame(type, { kind: 'attack', progress: 0.3, volleyIndex: 0 }, 0, flipped ? 'south' : 'north')).toBeGreaterThanOrEqual(2);
          }
        }
      }
    }
    const attacker = createUnit('infantry', 1, 3);
    const before = field([[1, 1, attacker], [0, 1, createUnit('infantry', 2, 5)]]);
    const attack = attackSquare(before, [{ col: 1, row: 1 }], { col: 0, row: 1 });
    for (const flipped of [false, true]) {
      const pose = animatedTroops({ before, after: attack.state, attack: attack.attackResult, startedAt: 0, duration: 2400 }, 0.3, flipped).find(p => p.unit.id === attacker.id)!;
      expect(pose.facing).toBe(flipped ? 'east' : 'west');
    }
  });
  test('cavalry faces each leg of its route while remaining troops march to close the gap', () => {
    const horse = createUnit('cavalry', 1, 3), infantry = createUnit('infantry', 1, 3);
    // The infantry on the left closes up to the center once the cavalry leaves the middle slot.
    const before = field([[0, 0, infantry], [0, 0, horse]]);
    const after = moveUnit(before, horse.id, { col: 0, row: 0 }, { col: 1, row: 1 });
    const animation = { before, after, startedAt: 0, duration: 650 };
    for (const flipped of [false, true]) {
      expect(animatedTroops(animation, 0.2, flipped).find(p => p.unit.id === horse.id)!.facing).toBe(flipped ? 'west' : 'east');
      expect(animatedTroops(animation, 0.8, flipped).find(p => p.unit.id === horse.id)!.facing).toBe(flipped ? 'south' : 'north');
      expect(animatedTroops(animation, 0.4, flipped).find(p => p.unit.id === infantry.id)!.motion?.kind).toBe('march');
    }
  });
  test('fallback survivors march only during their retreat, not while awaiting impact', () => {
    const victim = createUnit('infantry', 2, 3);
    const animation = resolve(field([[0, 1, createUnit('infantry', 1, 5)], [0, 2, victim]]));
    const pose = (t: number) => animatedTroops(animation, t, false).find(p => p.unit.id === victim.id)!;
    expect(pose(0.5).motion).toBeUndefined();
    expect(pose(0.75).motion?.kind).toBe('march');
    expect(pose(0.75).facing).toBe('north');
    expect(pose(0.95).motion).toBeUndefined();
  });
  test('destroyed defenders survive visually until the volley lands', () => {
    const victim = createUnit('infantry', 2, 1);
    const animation = resolve(field([[0, 1, createUnit('infantry', 1, 3)], [0, 2, victim]]));
    expect(animation.after.grid[2]![0]!.units).toHaveLength(0);
    expect(animatedTroops(animation, IMPACT_TIME - 0.01, false).find(p => p.unit.id === victim.id)?.opacity).toBe(1);
    expect(animatedTroops(animation, 0.55, false).find(p => p.unit.id === victim.id)?.unit.level).toBe(0);
    expect(animatedTroops(animation, 0.9, false).some(p => p.unit.id === victim.id)).toBe(false);
  });
  test('figures fall at impact and surviving troops fall back afterward', () => {
    const victim = createUnit('infantry', 2, 3);
    const animation = resolve(field([[0, 1, createUnit('infantry', 1, 5)], [0, 2, victim]]));
    const preImpact = animatedTroops(animation, 0.4, false).find(p => p.unit.id === victim.id)!;
    const impact = animatedTroops(animation, 0.5, false).find(p => p.unit.id === victim.id)!;
    const end = animatedTroops(animation, 1, false).find(p => p.unit.id === victim.id)!;
    expect(preImpact.unit.level).toBe(3);
    expect(preImpact.casualties).toBeUndefined();
    expect(impact.unit.level).toBe(1);
    expect(impact.casualties?.count).toBe(2);
    expect(impact.casualties!.progress).toBeGreaterThan(0);
    expect(impact.casualties!.progress).toBeLessThan(1);
    expect(impact.y).toBeLessThan(preImpact.y); // Brief hit reaction before the fallback.
    expect(Math.abs(impact.y - preImpact.y)).toBeLessThan(0.04);
    expect(end.y).toBe(preImpact.y - 1);
    expect(end.casualties?.progress).toBe(1);
    expect(end.size).toBe(preImpact.size);
  });
  test('unselected cavalry do not charge with participating musketeers', () => {
    const musketeers = createUnit('infantry', 1, 2), cavalry = createUnit('cavalry', 1, 2);
    const animation = resolve(field([[0, 1, musketeers], [0, 1, cavalry], [0, 2, createUnit('infantry', 2, 5)]]), [musketeers.id]);
    expect(animation.attack!.attackerIds).toEqual([musketeers.id]);
    const start = troopPoses(animation.before, false).get(cavalry.id)!;
    const firing = animatedTroops(animation, 0.3, false).find(p => p.unit.id === cavalry.id)!;
    expect(firing.x).toBe(start.x);
    expect(firing.y).toBe(start.y);
    expect(firing.motion).toBeUndefined();
    expect(animatedTroops(animation, 0.3, false).find(p => p.unit.id === musketeers.id)!.motion).toEqual({ kind: 'attack', progress: 0.3, volleyIndex: 0 });
  });
  test('cavalry animates around enemy control rather than through it diagonally', () => {
    const unit = createUnit('cavalry', 1, 3);
    const before = field([[0, 0, unit], [2, 0, createUnit('infantry', 2, 3)]]);
    const after = moveUnit(before, unit.id, { col: 0, row: 0 }, { col: 1, row: 1 });
    expect(after).not.toBe(before);
    const midpoint = animatedTroops({ before, after, startedAt: 0, duration: 650 }, 0.5, false).find(p => p.unit.id === unit.id)!;
    expect(midpoint.x).toBeCloseTo(0.5);
    expect(midpoint.y).toBeCloseTo(2.5);
  });
  test('troops already on a tile march aside when a regiment joins them', () => {
    const waiting = createUnit('infantry', 1, 3), arrival = createUnit('cavalry', 1, 3);
    const before = { ...field([[0, 0, waiting]]), p1Reserve: [arrival] };
    const after = deployUnit(before, arrival.id, { col: 0, row: 0 });
    const animation = { before, after, startedAt: 0, duration: 650 };
    for (const flipped of [false, true]) {
      const pose = animatedTroops(animation, 0.5, flipped).find(p => p.unit.id === waiting.id)!;
      expect(pose.motion?.kind).toBe('march');
      expect(pose.facing).toBe('west');
      expect(pose.x).not.toBe(troopPoses(before, flipped).get(waiting.id)!.x);
      expect(animatedTroops(animation, 1, flipped).find(p => p.unit.id === waiting.id)!.motion).toBeUndefined();
    }
  });
  test('reserve marches begin at the visible regiment and end in its formation', () => {
    const unit = createUnit('infantry', 1, 3);
    const before = { ...field([]), p1Reserve: [unit] };
    const after = deployUnit(before, unit.id, { col: 2, row: 0 });
    const animation = { before, after, startedAt: 0, duration: 650 };
    for (const flipped of [false, true]) {
      const origin = { unit, x: flipped ? 2.5 : 0.5, y: flipped ? -0.4 : 4.4,
        size: 0.46, opacity: 1, facing: flipped ? 'south' as const : 'north' as const };
      const starts = new Map([[unit.id, origin]]);
      const first = animatedTroops(animation, 0, flipped, starts)[0]!;
      expect(first.x).toBe(origin.x); expect(first.y).toBe(origin.y); expect(first.opacity).toBe(1);
      const middle = animatedTroops(animation, 0.5, flipped, starts)[0]!;
      expect(middle.motion?.kind).toBe('march'); expect(middle.opacity).toBe(1);
      expect(middle.facing).toBe(flipped ? 'west' : 'east');
      const last = animatedTroops(animation, 1, flipped, starts)[0]!;
      const destination = troopPoses(after, flipped).get(unit.id)!;
      expect(last.x).toBeCloseTo(destination.x); expect(last.y).toBeCloseTo(destination.y);
      expect(last.motion).toBeUndefined();
    }
  });
  test('movement reaches exact start and end locations on either orientation', () => {
    const unit = createUnit('cavalry', 1, 3);
    const before = field([[0, 0, unit]]);
    const after = moveUnit(before, unit.id, { col: 0, row: 0 }, { col: 0, row: 1 });
    const animation = { before, after, startedAt: 0, duration: 650 };
    for (const flipped of [false, true]) {
      const start = animatedTroops(animation, 0, flipped)[0]!;
      const end = animatedTroops(animation, 1, flipped)[0]!;
      expect(start.y).toBeCloseTo(troopPoses(before, flipped).get(unit.id)!.y);
      expect(end.y).toBeCloseTo(troopPoses(after, flipped).get(unit.id)!.y);
    }
  });
});

describe('explanations use actual battle rules', () => {
  test('mixed formations do not advertise movement they cannot perform', () => {
    const inf = createUnit('infantry', 1, 3), gun = createUnit('artillery', 1, 3);
    const state = field([[0, 0, inf], [0, 0, gun]]);
    // Escorted guns march together along the home row, but not once one of them has moved.
    expect(selectionFeedback(state, [inf, gun], [{ col: 0, row: 0 }, { col: 0, row: 0 }]).tags).toContain('Green: move');
    const moved = { ...gun, hasMoved: true };
    const after = field([[0, 0, inf], [0, 0, moved]]);
    expect(selectionFeedback(after, [inf, moved], [{ col: 0, row: 0 }, { col: 0, row: 0 }]).tags).toContain('No movement available');
  });
  test('guns show range-dependent damage instead of melee bonuses', () => {
    const gun = createUnit('artillery', 1, 3);
    const state = field([[1, 0, gun], [1, 2, createUnit('infantry', 2, 3)]]);
    const feedback = assaultFeedback(state, [{ col: 1, row: 0 }], { col: 1, row: 2 }, [gun.id]);
    expect(feedback.reasons.join(' ')).toContain('3 × 20 = 60 damage at range 2');
    expect(feedback.reasons.join(' ')).not.toContain('Final line damage');
  });
  test('mixed assaults explain bonuses and exclude troops that cannot act', () => {
    const inf = createUnit('infantry', 1, 3), cavalry = createUnit('cavalry', 1, 2);
    const gun = { ...createUnit('artillery', 1, 2), hasAttacked: true };
    const state = field([[0, 1, inf], [1, 2, cavalry], [0, 0, gun], [0, 2, createUnit('infantry', 2, 5)]]);
    const feedback = assaultFeedback(state, [{ col: 0, row: 1 }, { col: 1, row: 2 }, { col: 0, row: 0 }], { col: 0, row: 2 }, [inf.id, cavalry.id, gun.id]);
    expect(feedback.reasons.join(' ')).toContain('2 attacking tiles');
    expect(feedback.reasons.join(' ')).toContain('Excluded Field guns at A1: Already acted');
    expect(feedback.reasons.join(' ')).toContain('Base musketeer and cavalry damage per figure: 32');
  });
  test('movement and attack restrictions explain spent units and enemy control', () => {
    const moved = { ...createUnit('infantry', 1, 3), hasMoved: true };
    expect(attackRestriction(moved, { col: 0, row: 1 })).toContain('cannot move and fire');
    const ready = createUnit('infantry', 1, 3);
    const state = field([[0, 1, ready], [0, 2, createUnit('infantry', 2, 3)], [1, 2, createUnit('infantry', 2, 3)]]);
    expect(blockedMoveFeedback(state, ready, { col: 0, row: 1 }, { col: 1, row: 1 }).summary).toContain('Pinned');
    expect(selectionFeedback({ ...state, actionPoints: 0 }, [ready], [{ col: 0, row: 1 }]).reasons.join(' ')).toContain('No attack orders');
  });
  test('reports identify damaged regiments and their fallback destination', () => {
    const animation = resolve(field([[0, 1, createUnit('infantry', 1, 5)], [0, 2, createUnit('infantry', 2, 3)]]));
    expect(battleEvent(animation.before, animation.after, animation.attack).details).toContain('Musketeers: 120 → 40 health; 2 figures lost; fell back to A4');
  });
});
