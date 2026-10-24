import { checkWinCondition, confirmHandoff, endTurn } from './actions';
import { getReserve, getSquare, flagSquare } from './game-state';
import { getValidMoves } from './rules';
import { armyName } from './feedback';
import type { AttackResult, GameState, Player } from './types';
import { troopRank } from './ranks';

export function armyTotals(state: GameState, player: Player) {
  const field = state.grid.flat().flatMap(sq => sq.units).filter(u => u.owner === player);
  const reserve = getReserve(state, player);
  return { regiments: field.length + reserve.length, strength: [...field, ...reserve].reduce((n, u) => n + u.level, 0), reserves: reserve.length };
}

/** Warn only when the opponent has a legal direct capture on their next turn. */
export function flagExposed(state: GameState, player: Player): boolean {
  const reply = confirmHandoff(endTurn({ ...state, currentPlayer: player }));
  const flag = flagSquare(state, player);
  return reply.grid.flat().some(sq => sq.units.some(u => u.owner === reply.currentPlayer &&
    getValidMoves(reply, u, sq.position).some(p => p.col === flag.col && p.row === flag.row)));
}

export function victoryReason(state: GameState): string {
  if (!state.winner) return '';
  const enemy = state.winner === 1 ? 2 : 1;
  if (getSquare(state, flagSquare(state, enemy))?.units.some(u => u.owner === state.winner)) return `${armyName(state.winner)} captured the ${enemy === 1 ? 'Blue' : 'Red'} flag.`;
  if (state.winner === 1 && state.holdTurns !== undefined && state.turnNumber > state.holdTurns
      && armyTotals(state, enemy).regiments) return `Blue held the line through ${state.holdTurns} enemy turns.`;
  if (!armyTotals(state, enemy).regiments) return `${armyName(enemy)} was eliminated.`;
  return checkWinCondition(state) === state.winner ? `${armyName(enemy)} has only guns left, and guns alone can't hold the field.` : `${armyName(enemy)} conceded.`;
}

export function battleReport(initial: GameState, final: GameState): string[] {
  const amount = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`;
  return ([1, 2] as const).map(player => {
    const before = armyTotals(initial, player), after = armyTotals(final, player);
    return `${player === 1 ? 'Blue' : 'Red'} army: ${amount(before.strength - after.strength, 'figure')} lost, ${amount(before.regiments - after.regiments, 'regiment')} destroyed. ${amount(after.strength, 'figure')} survived, with ${amount(after.reserves, 'regiment')} still in reserve.`;
  });
}

/** The strongest assault uses health actually removed, excluding wasted overkill damage. */
export interface AssaultHighlight { player: Player; turn: number; target: string; damage: number; casualties: number }
export function assaultHighlight(before: GameState, attack: AttackResult): AssaultHighlight {
  return { player: before.currentPlayer, turn: before.turnNumber,
    target: `${String.fromCharCode(65 + attack.targetSquare.col)}${attack.targetSquare.row + 1}`,
    damage: attack.unitDamage.reduce((sum, unit) => sum + unit.healthDamage, 0),
    casualties: attack.unitDamage.reduce((sum, unit) => sum + unit.damage, 0) };
}

export function battleHighlights(final: GameState, best: AssaultHighlight | null): string[] {
  const survivors = [...final.grid.flat().flatMap(sq => sq.units), ...final.p1Reserve].filter(u => u.owner === 1);
  const ranks = ['Veteran', 'Elite', 'Guard'].map(rank => [rank, survivors.filter(u => troopRank(u) === rank).length] as const)
    .filter(([, count]) => count).map(([rank, count]) => `${count} ${rank}`);
  return [...best ? [`Strongest assault: ${armyName(best.player)}, turn ${best.turn}, ${best.target} — ${best.damage} damage, ${best.casualties} figure${best.casualties === 1 ? '' : 's'} lost.`] : [],
    ...ranks.length ? [`Blue veterans survived: ${ranks.join(' · ')}.`] : []];
}
