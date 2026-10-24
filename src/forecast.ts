import { previewAttack, attackSquare, locateSelection, moveSelection, deployUnits, checkWinCondition, overwatchVolley } from './actions';
import { getSquare, getReserve } from './game-state';
import { movementRoute, getValidAttacks, isFast } from './rules';
import { flagExposed } from './battle-summary';
import type { GameState, Position } from './types';
import { AMBUSH_POWER, FARMHOUSE_COVER, OPEN_GROUND_PENALTY, WOODS_COVER } from './types';

/** Preview and execution use the same pure resolver, including retreat capacity. */
export function forecastAttack(state: GameState, sources: Position[], target: Position, ids?: string[]) {
  const plan = previewAttack(state, sources, target, ids);
  const resolved = attackSquare(state, sources, target, ids);
  const outcome = resolved.attackResult;
  const retreatGhosts = (outcome.retreatMoves ?? []).map(move => {
    const units = getSquare(resolved.state, move.to)!.units;
    return { unit: units.find(u => u.id === move.unitId)!, to: move.to,
      slotIndex: units.findIndex(u => u.id === move.unitId), formationSize: units.length };
  });
  return { ...plan, retreatGhosts, unitDamage: outcome.unitDamage, decides: checkWinCondition(resolved.state),
    healthDamage: outcome.damagePoints,
    casualties: outcome.unitDamage.reduce((n, d) => n + d.damage, 0),
    retreatCount: outcome.retreats?.length ?? 0, retreats: outcome.retreats ?? [], retreatMoves: outcome.retreatMoves ?? [],
    corneredCount: outcome.cornered?.length ?? 0, advanceIds: outcome.advanceIds ?? [],
    returnFire: outcome.returnFire ?? [], returnFireSquare: outcome.returnFireSquare, shove: outcome.shove,
    returnLosses: (outcome.returnFire ?? []).reduce((n, d) => n + d.damage, 0),
    returnDamage: (outcome.returnFire ?? []).reduce((n, d) => n + d.healthDamage, 0) };
}

/** An assault that costs the attackers more health in return fire than it takes from the defenders. */
export const losingTrade = (plan: { healthDamage?: number; returnDamage?: number }) => (plan.returnDamage ?? 0) > (plan.healthDamage ?? 0);
export const LOSING_TRADE = 'YOU LOSE MORE';

/** Simulate the actual order without mutating the battle, including group capacity. */
export function forecastMove(state: GameState, ids: string[], from: Position | Position[] | null, to: Position) {
  if (!ids.length) return null;
  // Regiments may set out from several tiles; each note and route uses the tile its regiment left.
  const placed = from ? locateSelection(state, ids, Array.isArray(from) ? from : [from])
    : getReserve(state, state.currentPlayer).filter(u => ids.includes(u.id)).map(unit => ({ unit, from: null }));
  if (!placed || placed.length !== ids.length) return null;
  const units = placed.map(p => p.unit);
  const after = !from ? deployUnits(state, ids, to) : moveSelection(state, ids, Array.isArray(from) ? from : [from], to);
  if (after === state) return null;
  const notes = placed.map(({ unit, from }) => {
    if (!from) return 'Reinforcements can act next turn.';
    const distance = Math.abs(to.col - from.col) + Math.abs(to.row - from.row);
    if (unit.advance) return 'Advance into the cleared tile. It cannot attack again this turn.';
    if (!isFast(unit)) return `${unit.type === 'infantry' ? 'Musketeers' : 'Field guns'} cannot fire after moving.`;
    const warriors = unit.type === 'warriors';
    if (distance === 2) return `Two-tile march: ${warriors ? 'warriors' : 'cavalry'} cannot attack this turn.`;
    if (state.actionPoints === 0) return `${warriors ? 'Warriors move' : 'Cavalry moves'} one tile, but no attack orders remain.`;
    const targets = getValidAttacks(after, to, unit.id);
    if (warriors) return `Warriors can still strike${targets.length ? ` (${targets.length} target${targets.length === 1 ? '' : 's'} in reach)` : ', but no enemy is in reach'}. ${getSquare(after, to)?.terrain === 'woods' ? `Ambush from woods: +${AMBUSH_POWER} per figure.` : `Open ground: −${OPEN_GROUND_PENALTY} per figure.`}`;
    const bonus = getSquare(after, to)?.terrain === 'woods' ? 'Woods prevent the charge bonus.' : '+6 per rider against targets outside woods and farmhouses.';
    return `Cavalry can still charge${targets.length ? ` (${targets.length} target${targets.length === 1 ? '' : 's'} in reach)` : ', but no enemy is in reach'}. ${bonus}`;
  });
  if (from && units.some(u => u.square)) notes.push('Marching off breaks the square formation.');
  const left = from ? 0 : getReserve(after, state.currentPlayer).filter(u => ids.includes(u.id)).length;
  if (left) notes.push(`Only ${ids.length - left} of ${ids.length} fit here; the rest stay in reserve.`);
  if (getSquare(after, to)?.terrain === 'woods') notes.push(`Woods reduce incoming damage by ${WOODS_COVER} per shot.`);
  if (getSquare(after, to)?.terrain === 'farmhouse') notes.push(`Farmhouse garrison: incoming damage −${FARMHOUSE_COVER} per shot, and it never breaks.`);
  // Open Field: enemy musketeers standing to beside the destination fire as the regiments arrive.
  const volley = overwatchVolley(after)?.attack;
  if (volley) {
    const lost = volley.unitDamage.reduce((n, d) => n + d.damage, 0);
    const broken = volley.retreatMoves?.length ? ` and ${volley.retreatMoves.length === 1 ? 'it breaks' : 'they break'} back to ${volley.retreatMoves.map(m => `${String.fromCharCode(65 + m.to.col)}${m.to.row + 1}`).join(', ')}` : '';
    notes.unshift(`Stand to! Enemy musketeers fire as you arrive: ${volley.damagePoints} damage, ${lost} figure${lost === 1 ? '' : 's'} lost${broken}.`);
  }
  const decides = checkWinCondition(after), wins = decides === state.currentPlayer, loses = !!decides && !wins;
  const exposed = !wins && flagExposed(after, state.currentPlayer);
  const exposesFlag = exposed && !flagExposed(state, state.currentPlayer);
  if (exposed) notes.unshift(exposesFlag ? 'This move exposes your flag to capture next turn!' : 'Your flag remains exposed to capture next turn.');
  if (wins) notes.unshift('This order wins the battle.');
  if (loses) notes.unshift('This move loses the battle: the ambush leaves you only guns, and guns can\'t hold the field.');
  return { route: placed[0]!.from ? movementRoute(state, units[0]!, placed[0]!.from, to) : [to], notes: [...new Set(notes)], exposed, exposesFlag, wins, loses, volley: !!volley };
}
export type MoveForecast = NonNullable<ReturnType<typeof forecastMove>>;
