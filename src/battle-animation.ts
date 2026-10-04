import { isEngaged } from './rules';
import { regimentLayout } from './art';
import type { FigureMotion } from './art';
import type { AttackResult, GameState, Unit } from './types';

export interface BattleAnimation {
  before: GameState;
  after: GameState;
  attack?: AttackResult;
  startedAt: number;
  duration: number;
}
export interface TroopPose {
  unit: Unit;
  x: number;
  y: number;
  size: number;
  opacity: number;
  casualties?: { count: number; progress: number };
  motion?: FigureMotion;
  facingRight?: boolean;
}
export const IMPACT_TIME = 0.48;
export const BATTLE_DURATION = 2400;
export const MOVE_DURATION = 650;
const clamp = (n: number) => Math.max(0, Math.min(1, n));
const ease = (n: number) => { const t = clamp(n); return t * t * (3 - 2 * t); };

/** Coordinates measured in squares from the visible board's top left. */
export function troopPoses(state: GameState, flipped: boolean): Map<string, TroopPose> {
  const poses = new Map<string, TroopPose>();
  for (const square of state.grid.flat()) {
    const layout = regimentLayout(square.units.length);
    square.units.forEach((unit, i) => {
      const slot = layout[i]!;
      poses.set(unit.id, { unit, x: (flipped ? 2 - square.position.col : square.position.col) + slot.x,
        y: (flipped ? square.position.row : 3 - square.position.row) + slot.y, size: slot.size, opacity: 1 });
    });
  }
  return poses;
}

export function battlePhase(animation: BattleAnimation, progress: number): string {
  if (!animation.attack) return 'Maneuvering';
  if (progress < 0.18) return 'Taking aim';
  if (progress < IMPACT_TIME) return 'Volley & charge';
  if (progress < 0.67) return 'Impact';
  return 'Reload & fallback';
}

/** Pure timeline: casualties remain visible until impact; retreat follows the volley. */
export function animatedTroops(animation: BattleAnimation, progress: number, flipped: boolean): TroopPose[] {
  const before = troopPoses(animation.before, flipped);
  const after = troopPoses(animation.after, flipped);
  const t = clamp(progress);
  const attack = animation.attack;
  const targetX = attack ? (flipped ? 2 - attack.targetSquare.col : attack.targetSquare.col) + 0.5 : 0;
  const targetY = attack ? (flipped ? attack.targetSquare.row : 3 - attack.targetSquare.row) + 0.5 : 0;
  const travel = attack ? ease((t - 0.62) / 0.3) : ease(t);
  const result: TroopPose[] = [];
  for (const id of new Set([...before.keys(), ...after.keys()])) {
    const oldPose = before.get(id);
    const newPose = after.get(id);
    const fallback = newPose!;
    const start = oldPose ?? { ...fallback, y: (fallback.unit.owner === 1) !== flipped ? 4.3 : -0.3, opacity: 0 };
    const end = newPose ?? start;
    const killed = !newPose;
    const opacity = killed ? 1 - clamp((t - IMPACT_TIME) / 0.28) : oldPose ? 1 : clamp(t * 3);
    if (opacity <= 0) continue;
    let x = start.x + (end.x - start.x) * travel;
    let y = start.y + (end.y - start.y) * travel;
    if (!attack && oldPose && newPose) {
      const from = animation.before.grid.flat().find(sq => sq.units.some(u => u.id === id))!.position;
      const to = animation.after.grid.flat().find(sq => sq.units.some(u => u.id === id))!.position;
      if (Math.abs(from.col - to.col) === 1 && Math.abs(from.row - to.row) === 1) {
        // Cavalry turns a corner along a legal route instead of sliding diagonally.
        const via = [{ col: to.col, row: from.row }, { col: from.col, row: to.row }].find(p =>
          !animation.before.grid[p.row]![p.col]!.units.some(u => u.owner !== start.unit.owner) &&
          !isEngaged(animation.before, p, start.unit.owner));
        if (via) {
          const mx = (flipped ? 2 - via.col : via.col) + 0.5;
          const my = (flipped ? via.row : 3 - via.row) + 0.5;
          const leg = travel < 0.5 ? travel * 2 : (travel - 0.5) * 2;
          x = travel < 0.5 ? start.x + (mx - start.x) * leg : mx + (end.x - mx) * leg;
          y = travel < 0.5 ? start.y + (my - start.y) * leg : my + (end.y - my) * leg;
        }
      }
    }
    if (attack?.attackerIds.includes(id)) {
      const pulse = Math.sin(clamp((t - 0.18) / 0.44) * Math.PI);
      const dx = targetX - start.x, dy = targetY - start.y;
      const length = Math.hypot(dx, dy) || 1;
      const distance = start.unit.type === 'cavalry' ? 0.5 : start.unit.type === 'artillery' ? -0.07 : -0.025;
      x += dx / length * pulse * distance;
      y += dy / length * pulse * distance;
    }
    const unit = attack && t < IMPACT_TIME ? start.unit : killed ? { ...start.unit, level: 0 } : end.unit;
    const losses = start.unit.level - unit.level;
    const moving = !!newPose && (start.x !== end.x || start.y !== end.y);
    const marchProgress = attack ? (t - 0.62) / 0.3 : t;
    const marching = moving && marchProgress > 0 && marchProgress < 1;
    result.push({ ...start, unit, x, y, facingRight: marching && Math.abs(end.x - start.x) > 0.01 ? end.x > start.x : undefined, size: start.size + (end.size - start.size) * travel, opacity,
      casualties: losses > 0 ? { count: losses, progress: clamp((t - IMPACT_TIME) / 0.28) } : undefined,
      motion: attack?.attackerIds.includes(id) ? { kind: 'attack', progress: t, volleyIndex: attack.attackerIds.indexOf(id) }
        : marching ? { kind: 'march', progress: marchProgress, volleyIndex: 0 } : undefined });
  }
  return result;
}
