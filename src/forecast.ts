import { previewAttack, attackSquare } from './actions';
import type { GameState, Position } from './types';

/** Preview and execution use the same pure resolver, including retreat capacity. */
export function forecastAttack(state: GameState, sources: Position[], target: Position, ids?: string[]) {
  const plan = previewAttack(state, sources, target, ids);
  const outcome = attackSquare(state, sources, target, ids).attackResult;
  return { ...plan, unitDamage: outcome.unitDamage,
    healthDamage: outcome.damagePoints,
    casualties: outcome.unitDamage.reduce((n, d) => n + d.damage, 0),
    retreatCount: outcome.retreats?.length ?? 0, retreats: outcome.retreats ?? [], retreatMoves: outcome.retreatMoves ?? [] };
}
