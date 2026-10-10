import { isGuard } from './combat';
import { ELITE_POWER, ELITE_XP, VETERAN_POWER, VETERAN_XP, type Unit } from './types';

export function troopRank(unit: Unit): string {
  if (isGuard(unit)) return 'Guard';
  return (unit.experience ?? 0) >= ELITE_XP ? 'Elite' : (unit.experience ?? 0) >= VETERAN_XP ? 'Veteran' : 'Recruit';
}

export function troopPowerBonus(unit: Unit): number {
  const experience = unit.experience ?? 0;
  return (unit.powerBonus ?? 0) + (experience >= ELITE_XP ? ELITE_POWER : experience >= VETERAN_XP ? VETERAN_POWER : 0);
}
