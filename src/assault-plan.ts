// src/assault-plan.ts
// What a selection of regiments can do: where it can move, what it can attack, and how one assault
// order would be carried out. Pure functions of the state and the selection.
import type { GameState, Position } from './types';
import { getSquare } from './game-state';
import { getValidMoves, getValidAttacks, isFast } from './rules';
import { chargeApproach, locateSelection, moveSelection, planRides, previewAttack } from './actions';
import type { Ride } from './actions';
import { coordinate, attackRestriction, unitName } from './feedback';

export function samePos(a: Position, b: Position): boolean {
  return a.col === b.col && a.row === b.row;
}

/** Where the selected regiments can move together. */
export function selectionMoves(state: GameState, selectedUnitIds: string[], selectedSquares: Position[]): Position[] {
  if (selectedUnitIds.length === 0 || selectedSquares.length === 0) return [];
  if (selectedUnitIds.length === 1) {
    const onlyId = selectedUnitIds[0]!;
    const onlySq = selectedSquares[0]!;
    const onlyUnit = getSquare(state, onlySq)?.units.find(u => u.id === onlyId);
    return onlyUnit ? getValidMoves(state, onlyUnit, onlySq) : [];
  }
  const units = locateSelection(state, selectedUnitIds, selectedSquares);
  if (!units) return [];
  // Any square one of them could reach, kept only if the whole selection really gets there.
  const candidates = units.flatMap(({ unit, from }) => getValidMoves(state, unit, from))
    .filter((p, i, all) => all.findIndex(q => samePos(p, q)) === i);
  return candidates.filter(to => moveSelection(state, selectedUnitIds, selectedSquares, to) !== state);
}

/** Targets the selection can attack where it stands, and the ones it can only reach by riding in first. */
export function selectionTargets(state: GameState, selectedUnitIds: string[], selectedSquares: Position[]): { attacks: Position[]; charges: Position[] } {
  if (selectedUnitIds.length === 0) return { attacks: [], charges: [] };

  if (state.actionPoints <= 0) return { attacks: [], charges: [] };
  // Union: only eligible units participate in the selected target’s attack.
  // Each unit is checked against the square it's actually on
  let result: Position[] | null = null;
  for (const uid of selectedUnitIds) {
    // Find which square this unit is on
    const unitSq = selectedSquares.find(sq => {
      const square = getSquare(state, sq);
      return square?.units.some(u => u.id === uid);
    });
    if (!unitSq) continue;

    const targets = getValidAttacks(state, unitSq, uid);
    if (result === null) {
      result = [...targets];
    } else {
      result.push(...targets.filter(t => !result!.some(r => samePos(r, t))));
    }
  }
  const attacks = result ?? [];
  const charges = state.grid.flat().map(sq => sq.position).filter(pos =>
    !attacks.some(a => samePos(a, pos)) && !!planAssault(state, selectedUnitIds, selectedSquares, pos)?.rides.length);
  return { attacks, charges };
}

export interface AssaultPlan { state: GameState; squares: Position[]; ids: string[]; rides: Ride[] }

let planCache: { state: GameState; selection: string; plans: Map<string, AssaultPlan | null> } | null = null;

/** How the selected regiments would attack `target` with one order. Regiments already in range
 *  attack from where they stand; selected cavalry or warriors from any square may first move one square to join. */
export function planAssault(state: GameState, selectedUnitIds: string[], selectedSquares: Position[], target: Position): AssaultPlan | null {
  // Previews, highlights, and the Launch button all ask for the same plans; reuse them until something changes.
  const selection = `${selectedUnitIds.join()}|${selectedSquares.map(coordinate).join()}`;
  if (planCache?.state !== state || planCache.selection !== selection) planCache = { state, selection, plans: new Map() };
  const key = coordinate(target);
  if (!planCache.plans.has(key)) planCache.plans.set(key, computeAssault(state, selectedUnitIds, selectedSquares, target));
  return planCache.plans.get(key)!;
}

function computeAssault(state: GameState, selectedUnitIds: string[], selectedSquares: Position[], target: Position): AssaultPlan | null {
  if (state.actionPoints <= 0 || !getSquare(state, target)?.units.some(u => u.owner !== state.currentPlayer)) return null;
  const located = selectedUnitIds.flatMap(id => {
    const pos = selectedSquares.find(p => getSquare(state, p)?.units.some(u => u.id === id));
    return pos ? [{ id, pos }] : [];
  });
  const inRange = located.filter(e => getValidAttacks(state, e.pos, e.id).some(t => samePos(t, target)));
  const squares = inRange.map(e => e.pos).filter((p, i, all) => all.findIndex(q => samePos(p, q)) === i);
  const ids = inRange.map(e => e.id);
  const direct: AssaultPlan | null = ids.length ? { state, squares, ids, rides: [] } : null;
  const riders = located.filter(e => { const unit = getSquare(state, e.pos)?.units.find(u => u.id === e.id); return !inRange.includes(e) && !!unit && isFast(unit); });
  const groups = riders.map(e => e.pos).filter((p, i, all) => all.findIndex(q => samePos(p, q)) === i)
    .map(from => ({ from, ids: riders.filter(e => samePos(e.pos, from)).map(e => e.id) }));
  const ridden = groups.length ? planRides(state, groups, target, { squares, ids }, true) : null;
  if (!ridden) return direct;
  // Riding only pays off when it adds damage; otherwise the cavalry stay free for other orders.
  if (direct && previewAttack(ridden.moved, ridden.squares, target, ridden.ids).damagePoints <= previewAttack(state, squares, target, ids).damagePoints) return direct;
  return { state: ridden.moved, squares: ridden.squares, ids: ridden.ids, rides: ridden.rides };
}

/** Why selected regiments take no part in the planned assault; they stay selected for other orders. */
export function excludedFromAssault(state: GameState, selectedUnitIds: string[], selectedSquares: Position[], target: Position, plan: AssaultPlan | null): string[] {
  return selectedUnitIds.filter(id => !plan?.ids.includes(id)).flatMap(id => {
    const pos = selectedSquares.find(p => getSquare(state, p)?.units.some(u => u.id === id));
    const unit = pos && getSquare(state, pos)!.units.find(u => u.id === id);
    if (!pos || !unit) return [];
    // A rider that could charge alone was left out either for a stronger ride or because the attack needs no ride.
    const reason = chargeApproach(state, [id], pos, target)
      ? plan?.rides.length ? 'its ride adds no damage, or its approach tile is taken' : 'riding in adds no damage to this attack'
      : (attackRestriction(unit, pos, target, state) ?? 'cannot reach this target').replace(/\.$/, '');
    return [`Sits out: ${unitName(unit)} at ${coordinate(pos)} — ${reason}.`];
  });
}

/** Ready regiments that could attack `target` this order, directly or by riding one square first. */
export function candidatesFor(state: GameState, target: Position): string[] {
  if (state.actionPoints <= 0) return [];
  return state.grid.flat().flatMap(sq => sq.units.filter(u => u.owner === state.currentPlayer && (
    getValidAttacks(state, sq.position, u.id).some(t => samePos(t, target)) ||
    !!chargeApproach(state, [u.id], sq.position, target))).map(u => u.id));
}
