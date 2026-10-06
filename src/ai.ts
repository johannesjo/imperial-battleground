import { attackSquare, checkWinCondition, deployUnit, moveUnit, previewAttack } from './actions';
import { getHomeRow, getReserve, getSquare } from './game-state';
import { canDeploy, getValidMoves } from './rules';
import type { AttackResult, GameState, Position } from './types';

/** A bounded, deterministic tactical opponent. Chooses one legal action per animation beat. */
export function computerStep(state: GameState): { state: GameState; attackResult?: AttackResult } | null {
  const own = state.grid.flat().filter(sq => sq.units.some(u => u.owner === state.currentPlayer));
  const enemy = state.grid.flat().filter(sq => sq.units.some(u => u.owner !== state.currentPlayer));
  const sources = own.map(sq => sq.position);
  const enemyHome = getHomeRow(state.currentPlayer === 1 ? 2 : 1);
  const choice: { score: number; action: (() => { state: GameState; attackResult?: AttackResult }) | null } = { score: 0, action: null };
  const offer = (score: number, action: NonNullable<typeof choice.action>) => {
    if (score > choice.score) {
      choice.score = score;
      choice.action = action;
    }
  };
  const bestAttack = (s: GameState) => Math.max(0, ...enemy.map(sq => previewAttack(s, s.grid.flat().filter(tile => tile.units.some(u => u.owner === s.currentPlayer)).map(tile => tile.position), sq.position).expectedDamage));
  const previousAttack = bestAttack(state);

  for (const target of enemy) {
    const plan = previewAttack(state, sources, target.position);
    if (state.actionPoints > 0 && plan.totalDice > 0) {
      const hp = target.units.reduce((sum, u) => sum + u.level, 0);
      const flagThreat = target.position.row === getHomeRow(state.currentPlayer) + (state.currentPlayer === 1 ? 1 : -1);
      offer(Math.min(hp, plan.expectedDamage) * 3 + (flagThreat ? 1 : 0),
        () => attackSquare(state, sources, target.position));
    }
  }
  for (const square of own) {
    for (const unit of square.units) {
      for (const to of getValidMoves(state, unit, square.position)) {
        const moved = moveUnit(state, unit.id, square.position, to);
        if (checkWinCondition(moved) === state.currentPlayer) return { state: moved };
        const distance = (pos: Position) => Math.abs(pos.row - enemyHome) + Math.abs(pos.col - 1);
        const progress = distance(square.position) - distance(to);
        const enemiesNearby = enemy.filter(sq => Math.abs(sq.position.row - to.row) + Math.abs(sq.position.col - to.col) === 1);
        const support = getSquare(moved, to)!.units.reduce((sum, u) => sum + u.level, 0);
        const danger = enemiesNearby.reduce((sum, sq) => sum + sq.units.reduce((n, u) => n + u.level, 0), 0);
        const attackGain = state.actionPoints ? bestAttack(moved) - previousAttack : 0;
        const abandonsFlag = square.position.col === 1 && square.position.row === getHomeRow(state.currentPlayer) &&
          square.units.length === 1 && enemy.some(sq => Math.abs(sq.position.row - square.position.row) + Math.abs(sq.position.col - 1) <= 2);
        offer(0.3 + progress * 0.7 + attackGain * 3 - Math.max(0, danger - support) * 0.4 - (abandonsFlag ? 5 : 0), () => ({ state: moved }));
      }
    }
  }
  const reserve = getReserve(state, state.currentPlayer);
  for (const unit of reserve) {
    for (let col = 0; col < 3; col++) {
      const to = { col, row: getHomeRow(state.currentPlayer) };
      if (canDeploy(state, state.currentPlayer, to)) {
        const guardingFlag = col === 1 && !getSquare(state, to)!.units.length;
        offer(guardingFlag ? 5 : 0.5, () => ({ state: deployUnit(state, unit.id, to) }));
      }
    }
  }
  return choice.action?.() ?? null;
}
