import { movementRoute } from './rules';
import { regimentLayout, IMPACT_TIME, volleyTime } from './art';
import type { FigureMotion, TroopFacing } from './art';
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
  facing: TroopFacing;
}
export { IMPACT_TIME } from './art';
export const BATTLE_DURATION = 2400;
export const MOVE_DURATION = 650;
const clamp = (n: number) => Math.max(0, Math.min(1, n));
const ease = (n: number) => { const t = clamp(n); return t * t * (3 - 2 * t); };

/** Choose an upright sprite view; never rotate a soldier flat against the ground. */
export function troopFacing(dx: number, dy: number, fallback: TroopFacing): TroopFacing {
  if (Math.hypot(dx, dy) < 0.01) return fallback;
  return Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'east' : 'west') : (dy > 0 ? 'south' : 'north');
}

/** Coordinates measured in squares from the visible board's top left. */
export function troopPoses(state: GameState, flipped: boolean): Map<string, TroopPose> {
  const poses = new Map<string, TroopPose>();
  for (const square of state.grid.flat()) {
    const layout = regimentLayout(square.units.length);
    square.units.forEach((unit, i) => {
      const slot = layout[i]!;
      const enemy = state.grid.flat().filter(sq => sq.units.some(u => u.owner !== unit.owner))
        .sort((a, b) => Math.abs(a.position.col - square.position.col) + Math.abs(a.position.row - square.position.row)
          - Math.abs(b.position.col - square.position.col) - Math.abs(b.position.row - square.position.row))[0];
      const forward: TroopFacing = (unit.owner === 1) !== flipped ? 'north' : 'south';
      const facing = enemy ? troopFacing((enemy.position.col - square.position.col) * (flipped ? -1 : 1),
        (enemy.position.row - square.position.row) * (flipped ? 1 : -1), forward) : forward;
      poses.set(unit.id, { unit, x: (flipped ? 2 - square.position.col : square.position.col) + slot.x,
        y: (flipped ? square.position.row : 3 - square.position.row) + slot.y, size: slot.size, opacity: 1, facing });
    });
  }
  return poses;
}

export function battlePhase(animation: BattleAnimation, progress: number): string {
  if (!animation.attack) return 'Maneuvering';
  const attackers = animation.before.grid.flat().flatMap(sq => sq.units).filter(u => animation.attack!.attackerIds.includes(u.id));
  const firstShot = Math.min(...attackers.map((u, i) => u.type === 'cavalry' ? 0.18 : volleyTime(i, 0, u.type)));
  if (progress < firstShot) return 'Taking aim';
  if (progress < IMPACT_TIME) return 'Volley & charge';
  if (progress < 0.67) return 'Impact';
  return 'Reload & fallback';
}

/** Pure timeline: casualties remain visible until impact; retreat follows the volley. */
export function animatedTroops(animation: BattleAnimation, progress: number, flipped: boolean, reserveStarts: ReadonlyMap<string, TroopPose> = new Map()): TroopPose[] {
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
    const reserveStart = reserveStarts.get(id);
    const start = oldPose ?? reserveStart ?? { ...fallback, y: (fallback.unit.owner === 1) !== flipped ? 4.3 : -0.3, opacity: 0 };
    const end = newPose ?? start;
    const killed = !newPose;
    const opacity = killed ? 1 - clamp((t - IMPACT_TIME) / 0.28) : oldPose || reserveStart ? 1 : clamp(t * 3);
    if (opacity <= 0) continue;
    let dx = end.x - start.x, dy = end.y - start.y;
    let x = start.x + (end.x - start.x) * travel;
    let y = start.y + (end.y - start.y) * travel;
    if (!attack && oldPose && newPose) {
      const from = animation.before.grid.flat().find(sq => sq.units.some(u => u.id === id))!.position;
      const to = animation.after.grid.flat().find(sq => sq.units.some(u => u.id === id))!.position;
      if (Math.abs(from.col - to.col) === 1 && Math.abs(from.row - to.row) === 1) {
        // Cavalry turns a corner along a legal route instead of sliding diagonally.
        const via = movementRoute(animation.before, start.unit, from, to)[1];
        if (via) {
          const mx = (flipped ? 2 - via.col : via.col) + 0.5;
          const my = (flipped ? via.row : 3 - via.row) + 0.5;
          const leg = travel < 0.5 ? travel * 2 : (travel - 0.5) * 2;
          dx = travel < 0.5 ? mx - start.x : end.x - mx;
          dy = travel < 0.5 ? my - start.y : end.y - my;
          x = travel < 0.5 ? start.x + (mx - start.x) * leg : mx + (end.x - mx) * leg;
          y = travel < 0.5 ? start.y + (my - start.y) * leg : my + (end.y - my) * leg;
        }
      }
    }
    if (attack?.attackerIds.includes(id)) {
      const pulse = t < IMPACT_TIME ? Math.sin(clamp((t - 0.18) / (IMPACT_TIME - 0.18)) * Math.PI / 2)
        : Math.cos(clamp((t - IMPACT_TIME) / (0.62 - IMPACT_TIME)) * Math.PI / 2);
      const dx = targetX - start.x, dy = targetY - start.y;
      const length = Math.hypot(dx, dy) || 1;
      const distance = start.unit.type === 'cavalry' ? 0.5 : start.unit.type === 'artillery' ? -0.07 : -0.025;
      x += dx / length * pulse * distance;
      y += dy / length * pulse * distance;
    }
    if (attack?.unitDamage.some(d => d.unitId === id && d.healthDamage > 0) && t >= IMPACT_TIME && t < IMPACT_TIME + 0.1) {
      const attackers = [...before.values()].filter(p => attack.attackerIds.includes(p.unit.id));
      const sourceX = attackers.reduce((sum, p) => sum + p.x, 0) / attackers.length;
      const sourceY = attackers.reduce((sum, p) => sum + p.y, 0) / attackers.length;
      const dx = start.x - sourceX, dy = start.y - sourceY, length = Math.hypot(dx, dy) || 1;
      const reaction = Math.sin((t - IMPACT_TIME) / 0.1 * Math.PI) * (attack.hasArtillery ? 0.035 : 0.018);
      x += dx / length * reaction; y += dy / length * reaction;
    }
    const unit = attack && t < IMPACT_TIME ? start.unit : killed ? { ...start.unit, level: 0 } : end.unit;
    const losses = start.unit.level - unit.level;
    const fromSquare = animation.before.grid.flat().find(sq => sq.units.some(u => u.id === id));
    const toSquare = animation.after.grid.flat().find(sq => sq.units.some(u => u.id === id));
    const moving = !!toSquare && (!fromSquare || Math.hypot(end.x - start.x, end.y - start.y) > 0.01);
    const marchProgress = attack ? (t - 0.62) / 0.3 : t;
    const marching = moving && marchProgress > 0 && marchProgress < 1;
    const returning = start.unit.type === 'cavalry' && t > IMPACT_TIME && t < 0.62 ? -1 : 1;
    result.push({ ...start, unit, x, y, facing: attack?.attackerIds.includes(id) ? troopFacing((targetX - start.x) * returning, (targetY - start.y) * returning, start.facing)
      : marching ? troopFacing(dx, dy, start.facing) : t >= 1 ? end.facing : start.facing, size: start.size + (end.size - start.size) * travel, opacity,
      casualties: losses > 0 ? { count: losses, progress: clamp((t - IMPACT_TIME) / 0.28) } : undefined,
      motion: attack?.attackerIds.includes(id) ? { kind: 'attack', progress: t, volleyIndex: attack.attackerIds.indexOf(id) }
        : marching ? { kind: 'march', progress: marchProgress, volleyIndex: 0 } : undefined });
  }
  return result;
}
