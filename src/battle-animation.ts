import { movementRoute } from './rules';
import { boardCols, boardRows } from './game-state';
import { returnFireShooter } from './combat';
import { regimentLayout, IMPACT_TIME, RETURN_IMPACT, RETURN_VOLLEY, volleyTime } from './art';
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
export { IMPACT_TIME, RETURN_IMPACT } from './art';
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
  const cols = boardCols(state), rows = boardRows(state);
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
      poses.set(unit.id, { unit, x: (flipped ? cols - 1 - square.position.col : square.position.col) + slot.x,
        y: (flipped ? square.position.row : rows - 1 - square.position.row) + slot.y, size: slot.size, opacity: 1, facing });
    });
  }
  return poses;
}

/** The defenders that fire back after an assault: the front regiment, if it holds unshaken and is not a gun. */
export function returnFireShooters(animation: BattleAnimation): Unit[] {
  const attack = animation.attack;
  if (!attack?.returnFire?.length) return [];
  const shooter = returnFireShooter(animation.after.grid[attack.targetSquare.row]![attack.targetSquare.col]!.units
    .filter(u => u.owner !== animation.before.currentPlayer));
  return shooter ? [shooter] : [];
}

export function battlePhase(animation: BattleAnimation, progress: number): string {
  if (!animation.attack) return 'Maneuvering';
  const attackers = animation.before.grid.flat().flatMap(sq => sq.units).filter(u => animation.attack!.attackerIds.includes(u.id));
  const firstShot = Math.min(...attackers.map((u, i) => u.type === 'cavalry' ? 0.18 : volleyTime(i, 0, u.type)));
  if (progress < firstShot) return 'Taking aim';
  // Name what actually happens: who strikes, and whether anyone falls back afterwards.
  const melee = attackers.some(u => u.type === 'cavalry' || u.type === 'warriors'), fire = attackers.some(u => u.type === 'infantry' || u.type === 'artillery');
  if (progress < IMPACT_TIME) return melee && fire ? 'Volley & charge' : melee ? 'Charge' : 'Volley';
  if (animation.attack.returnFire?.length && progress >= RETURN_VOLLEY - 0.03 && progress < 0.8) return 'Return fire';
  if (progress < 0.67) return 'Impact';
  return animation.attack.retreatMoves?.length || animation.attack.retreats?.length ? 'Fallback' : 'Reload';
}

// A battle keeps immutable before/after snapshots. Prepare formation and route data once
// per orientation; weak keys release it when the animation is no longer referenced.
function prepareAnimation(animation: BattleAnimation, flipped: boolean) {
  const cols = boardCols(animation.before), rows = boardRows(animation.before);
  const before = troopPoses(animation.before, flipped), after = troopPoses(animation.after, flipped);
  const fromSquares = new Map(animation.before.grid.flat().flatMap(sq => sq.units.map(u => [u.id, sq] as const)));
  const toSquares = new Map(animation.after.grid.flat().flatMap(sq => sq.units.map(u => [u.id, sq] as const)));
  const corners = new Map<string, { x: number; y: number }>();
  if (!animation.attack) for (const [id, pose] of before) {
    const from = fromSquares.get(id)!.position, to = toSquares.get(id)?.position;
    if (!to || Math.abs(from.col - to.col) !== 1 || Math.abs(from.row - to.row) !== 1) continue;
    const via = movementRoute(animation.before, pose.unit, from, to)[1];
    if (via) corners.set(id, { x: (flipped ? cols - 1 - via.col : via.col) + 0.5, y: (flipped ? via.row : rows - 1 - via.row) + 0.5 });
  }
  const shooters = animation.attack ? returnFireShooters(animation).map(u => u.id) : [];
  const fireSquare = animation.attack?.returnFireSquare;
  const fireAt = fireSquare && { x: (flipped ? cols - 1 - fireSquare.col : fireSquare.col) + 0.5, y: (flipped ? fireSquare.row : rows - 1 - fireSquare.row) + 0.5 };
  const returnHits = new Set(animation.attack?.returnFire?.map(d => d.unitId));
  return { before, after, fromSquares, toSquares, corners, shooters, fireAt, returnHits, cols, rows, ids: [...new Set([...before.keys(), ...after.keys()])] };
}
const preparedAnimations = new WeakMap<BattleAnimation, Map<boolean, ReturnType<typeof prepareAnimation>>>();

/** Pure timeline: casualties remain visible until impact; retreat follows the volley. */
export function animatedTroops(animation: BattleAnimation, progress: number, flipped: boolean, reserveStarts: ReadonlyMap<string, TroopPose> = new Map()): TroopPose[] {
  let orientations = preparedAnimations.get(animation);
  if (!orientations) preparedAnimations.set(animation, orientations = new Map());
  let prepared = orientations.get(flipped);
  if (!prepared) orientations.set(flipped, prepared = prepareAnimation(animation, flipped));
  const { before, after, fromSquares, toSquares, corners, shooters, fireAt, returnHits, cols, rows, ids } = prepared;
  const t = clamp(progress);
  const attack = animation.attack;
  const targetX = attack ? (flipped ? cols - 1 - attack.targetSquare.col : attack.targetSquare.col) + 0.5 : 0;
  const targetY = attack ? (flipped ? attack.targetSquare.row : rows - 1 - attack.targetSquare.row) + 0.5 : 0;
  const travel = attack ? ease((t - 0.62) / 0.3) : ease(t);
  const result: TroopPose[] = [];
  for (const id of ids) {
    const oldPose = before.get(id);
    const newPose = after.get(id);
    const fallback = newPose!;
    const reserveStart = reserveStarts.get(id);
    const start = oldPose ?? reserveStart ?? { ...fallback, y: (fallback.unit.owner === 1) !== flipped ? rows + 0.3 : -0.3, opacity: 0 };
    const end = newPose ?? start;
    const killed = !newPose;
    // Attackers caught by return fire keep their figures until the defenders' shot lands.
    const struck = returnHits.has(id);
    const hitAt = struck ? RETURN_IMPACT : IMPACT_TIME;
    const opacity = killed ? 1 - clamp((t - hitAt) / 0.28) : oldPose || reserveStart ? 1 : clamp(t * 3);
    if (opacity <= 0) continue;
    let dx = end.x - start.x, dy = end.y - start.y;
    let x = start.x + (end.x - start.x) * travel;
    let y = start.y + (end.y - start.y) * travel;
    const corner = corners.get(id);
    if (corner) {
      // Ease each leg through the turn, staying on the legal route.
      const firstLeg = t < 0.5;
      const leg = ease(firstLeg ? t * 2 : (t - 0.5) * 2);
      dx = firstLeg ? corner.x - start.x : end.x - corner.x;
      dy = firstLeg ? corner.y - start.y : end.y - corner.y;
      x = firstLeg ? start.x + dx * leg : corner.x + dx * leg;
      y = firstLeg ? start.y + dy * leg : corner.y + dy * leg;
    }
    if (attack?.attackerIds.includes(id)) {
      const pulse = t < IMPACT_TIME ? ease((t - 0.18) / (IMPACT_TIME - 0.18))
        : (1 - ease((t - IMPACT_TIME) / (0.62 - IMPACT_TIME)));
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
    if (struck && t >= RETURN_IMPACT && t < RETURN_IMPACT + 0.1) {
      // Flinch away from the defenders' volley.
      const dx = start.x - targetX, dy = start.y - targetY, length = Math.hypot(dx, dy) || 1;
      const reaction = Math.sin((t - RETURN_IMPACT) / 0.1 * Math.PI) * 0.018;
      x += dx / length * reaction; y += dy / length * reaction;
    }
    const unit = attack && t < hitAt ? start.unit : killed ? { ...start.unit, level: 0 } : end.unit;
    const losses = start.unit.level - unit.level;
    const fromSquare = fromSquares.get(id);
    const toSquare = toSquares.get(id);
    const moving = !!toSquare && (!fromSquare || Math.hypot(end.x - start.x, end.y - start.y) > 0.01);
    const marchProgress = attack ? (t - 0.62) / 0.3 : t;
    const marching = moving && marchProgress > 0 && marchProgress < 1;
    const returning = start.unit.type === 'cavalry' && t > IMPACT_TIME && t < 0.62 ? -1 : 1;
    // The front defender, if it holds, turns on the attacking tile once the assault has landed, then fires back.
    const shooter = shooters.indexOf(id);
    const answering = shooter >= 0 && fireAt && t >= IMPACT_TIME + 0.04 && t < 1;
    result.push({ ...start, unit, x, y, facing: attack?.attackerIds.includes(id) ? troopFacing((targetX - start.x) * returning, (targetY - start.y) * returning, start.facing)
      : answering ? troopFacing(fireAt.x - x, fireAt.y - y, start.facing)
      : marching ? troopFacing(dx, dy, start.facing) : t >= 1 ? end.facing : start.facing, size: start.size + (end.size - start.size) * travel, opacity,
      casualties: losses > 0 ? { count: losses, progress: clamp((t - hitAt) / 0.28) } : undefined,
      motion: attack?.attackerIds.includes(id) ? { kind: 'attack', progress: t, volleyIndex: attack.attackerIds.indexOf(id) }
        : shooter >= 0 && !marching ? { kind: 'return', progress: t, volleyIndex: shooter }
        : marching ? { kind: 'march', progress: marchProgress, volleyIndex: 0 } : undefined });
  }
  return result;
}
