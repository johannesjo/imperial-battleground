// src/combat.ts
import type { Unit, BonusType } from './types';
import { BASE_POWER, MIN_POWER, MAX_POWER, FIGURE_HP, BONUS_VALUES, ARTILLERY_POWER, OPEN_FIELD_ARTILLERY_POWER, VETERAN_FIGURE_HP, ELITE_FIGURE_HP, VETERAN_XP, ELITE_XP } from './types';

/** Determine which combat bonuses apply based on attacking units grouped by source square. */
export function calculateBonuses(attackersBySquare: Map<string, Unit[]>): BonusType[] {
  const bonuses: BonusType[] = [];
  const allAttackers = [...attackersBySquare.values()].flat();

  // Combined arms: count distinct unit types across all attacking squares
  const types = new Set(allAttackers.map(u => u.type));
  if (types.size >= 3) {
    bonuses.push('combined-arms-3');
  } else if (types.size === 2) {
    bonuses.push('combined-arms-2');
  }

  // Flanking: count distinct source squares attacking from
  const cols = new Set(attackersBySquare.keys());
  if (cols.size >= 3) {
    bonuses.push('flanking-3');
  } else if (cols.size >= 2) {
    bonuses.push('flanking-2');
  }

  // Cavalry charge: any cavalry that moved exactly 1 square this turn
  const hasChargingCav = allAttackers.some(
    u => u.type === 'cavalry' && u.hasMoved && u.movedSquares === 1
  );
  if (hasChargingCav) {
    bonuses.push('cavalry-charge');
  }

  return bonuses;
}

/** Calculate the damage per figure from base + bonuses, clamped to [MIN_POWER, MAX_POWER]. */
export function calculatePower(bonuses: BonusType[]): number {
  const bonusTotal = bonuses.reduce((sum, b) => sum + BONUS_VALUES[b], 0);
  const raw = BASE_POWER + bonusTotal;
  return Math.max(MIN_POWER, Math.min(MAX_POWER, raw));
}

/** Get artillery damage per figure based on distance to target; the Open Field has its own table. */
export function getArtilleryPower(distance: number, openField = false): number {
  return (openField ? OPEN_FIELD_ARTILLERY_POWER : ARTILLERY_POWER)[distance] ?? 0;
}

/** Stable formation order: musketeers, then warriors, then cavalry screen guns.
 * Within a type, the order in the square (arrival order) breaks ties. */
export function defenceOrder(units: readonly Unit[]): Unit[] {
  const rank = { infantry: 0, warriors: 1, cavalry: 2, artillery: 3 };
  return [...units].sort((a, b) => rank[a.type] - rank[b.type]);
}

/** Horde Veterans and Elites are hardier: each of their figures takes more damage to fall. */
export const figureHp = (unit: Unit) => {
  const experience = unit.experience ?? 0;
  return FIGURE_HP + (experience >= ELITE_XP ? ELITE_FIGURE_HP : experience >= VETERAN_XP ? VETERAN_FIGURE_HP : 0);
};

/** Elite regiments never fall back from heavy losses. */
export const isElite = (unit: Unit) => (unit.experience ?? 0) >= ELITE_XP;

/** Guard regiments are marked by their id, so saves and replays need no new field. */
export const GUARD_ID_PREFIX = 'guard-';
export const isGuard = (unit: Unit) => unit.id.startsWith(GUARD_ID_PREFIX);

/** Mounted braves are Native cavalry, marked by their id like the Guard. Only the Horde War Party
 *  fields them; online guests reject starting states that use the prefix. */
export const BRAVE_ID_PREFIX = 'brave-';
export const isBrave = (unit: Unit) => unit.type === 'cavalry' && unit.id.startsWith(BRAVE_ID_PREFIX);
/** Native troops, warriors and mounted braves, are never pinned by an enemy line. */
export const isNative = (unit: Unit) => unit.type === 'warriors' || isBrave(unit);

/** After an assault only the regiment at the front of the tile fires back (damage lands on the front first; if
 *  that regiment fell or fell back, the next one has taken its place): not when it stands shaken, and never a gun. */
export function returnFireShooter(defenders: readonly Unit[]): Unit | undefined {
  const front = defenceOrder(defenders)[0];
  return front && !front.shaken && front.type !== 'artillery' ? front : undefined;
}

export const remainingHealth = (unit: Unit) => unit.level * figureHp(unit) - (unit.wounds ?? 0);

/** Apply integer health damage to the front regiment, spilling over only on destruction. */
export function distributeDamage(points: number, defenders: Unit[]) {
  let remaining = points;
  const result = [];
  for (const unit of defenceOrder(defenders)) {
    const healthDamage = Math.min(remaining, remainingHealth(unit));
    if (healthDamage <= 0) break;
    const health = remainingHealth(unit) - healthDamage;
    const hp = figureHp(unit);
    const level = Math.ceil(health / hp);
    result.push({ unitId: unit.id, healthDamage, damage: unit.level - level,
      remainingHealth: health, wounds: level * hp - health, figureHp: hp, destroyed: health === 0 });
    remaining -= healthDamage;
  }
  return result;
}
