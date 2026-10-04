import { previewAttack } from './actions';
import { getSquare } from './game-state';
import { D40, MAX_UNITS_PER_SQUARE } from './types';
import type { GameState, Position } from './types';

/** Exact hit and damage-allocation probabilities; forecasting never consumes random rolls. */
export function forecastAttack(state: GameState, sources: Position[], target: Position, ids?: string[]) {
  const plan = previewAttack(state, sources, target, ids);
  const levels = plan.defenders.map(u => u.level);
  const health = levels.reduce((sum, n) => sum + n, 0);
  let hits = [1];
  for (const pool of plan.pools) {
    const p = pool.threshold / D40;
    for (let die = 0; die < pool.dice; die++) {
      const next = Array(Math.min(health, hits.length) + 1).fill(0) as number[];
      hits.forEach((mass, k) => {
        next[k] = next[k]! + mass * (1 - p);
        const hit = Math.min(health, k + 1);
        next[hit] = next[hit]! + mass * p;
      });
      hits = next;
    }
  }
  const quantile = (q: number) => {
    let mass = 0;
    for (let k = 0; k < hits.length; k++) { mass += hits[k]!; if (mass >= q - 1e-12) return k; }
    return hits.length - 1;
  };
  const defender = plan.defenders[0];
  const rear = defender ? getSquare(state, { col: target.col, row: target.row + (defender.owner === 1 ? -1 : 1) }) : undefined;
  const fallbackOpen = !!rear && rear.units.length < MAX_UNITS_PER_SQUARE && rear.units.every(u => u.owner === defender!.owner);
  let fallbackChancePct = 0;
  if (fallbackOpen && levels.some(n => n >= 3)) {
    // At most three regiments of five figures: the state space is small and bounded.
    let allocations = new Map([[levels.join(','), 1]]);
    for (let k = 0; k < hits.length; k++) {
      const next = new Map<string, number>();
      for (const [key, mass] of allocations) {
        const remaining = key.split(',').map(Number);
        if (remaining.some((hp, i) => hp > 0 && levels[i]! - hp >= 2)) fallbackChancePct += 100 * hits[k]! * mass;
        const alive = remaining.filter(hp => hp > 0).length;
        remaining.forEach((hp, i) => {
          if (!hp) return;
          const changed = [...remaining]; changed[i]!--;
          const nextKey = changed.join(',');
          next.set(nextKey, (next.get(nextKey) ?? 0) + mass / alive);
        });
      }
      allocations = next;
    }
  }
  return { ...plan, casualtyRange: [quantile(0.1), quantile(0.9)] as const,
    expectedCasualties: hits.reduce((sum, mass, k) => sum + mass * k, 0),
    fallbackChancePct, fallbackOpen, eliminationChancePct: health ? 100 * (hits[health] ?? 0) : 0 };
}
