import { attackSquare, checkWinCondition, deployUnit, moveUnit, previewAttack, endTurn, confirmHandoff } from './actions';
import { remainingHealth } from './combat';
import { getHomeRow, getReserve, getSquare } from './game-state';
import { canDeploy, getValidMoves } from './rules';
import { FIGURE_HP } from './types';
import type { AttackResult, GameState, GridRow, Position } from './types';

function strongestAttack(state: GameState): number {
  if (!state.actionPoints) return 0;
  const squares = state.grid.flat();
  const sources = squares.filter(sq => sq.units.some(u => u.owner === state.currentPlayer)).map(sq => sq.position);
  return Math.max(0, ...squares.filter(sq => sq.units.some(u => u.owner !== state.currentPlayer)).map(sq =>
    Math.min(sq.units.reduce((n, u) => n + remainingHealth(u) / FIGURE_HP, 0), previewAttack(state, sources, sq.position).damage)));
}

/** Value a gun's next activation against visible targets, without spending its current one. */
function artilleryPotential(state: GameState, id: string, from: Position): number {
  const ready: GameState = { ...state, actionPoints: state.maxActionPoints,
    grid: state.grid.map(row => row.map(sq => ({ ...sq, units: sq.units.map(u => u.id === id
      ? { ...u, hasMoved: false, hasAttacked: false, movedSquares: 0 } : u) })) as unknown as GridRow) };
  return Math.max(0, ...ready.grid.flat().filter(sq => sq.units.some(u => u.owner !== state.currentPlayer)).map(sq =>
    Math.min(sq.units.reduce((sum, u) => sum + remainingHealth(u) / FIGURE_HP, 0), previewAttack(ready, [from], sq.position, [id]).damage)));
}

/** Examine the opponent's immediate attack and move-then-attack replies. */
function replyRisk(state: GameState): number {
  const reply = confirmHandoff(endTurn(state));
  let risk = strongestAttack(reply);
  for (const sq of reply.grid.flat()) {
    for (const unit of sq.units.filter(u => u.owner === reply.currentPlayer)) {
      for (const to of getValidMoves(reply, unit, sq.position)) {
        const moved = moveUnit(reply, unit.id, sq.position, to);
        if (checkWinCondition(moved) === reply.currentPlayer) return 1000;
        risk = Math.max(risk, strongestAttack(moved));
      }
    }
  }
  return risk;
}

/** Short beam search using exact combat outcomes and opponent replies. */
export function computerStep(state: GameState): { state: GameState; attackResult?: AttackResult } | null {
  const own = state.grid.flat().filter(sq => sq.units.some(u => u.owner === state.currentPlayer));
  const enemy = state.grid.flat().filter(sq => sq.units.some(u => u.owner !== state.currentPlayer));
  const sources = own.map(sq => sq.position);
  const enemyHome = getHomeRow(state.currentPlayer === 1 ? 2 : 1);
  type Action = () => { state: GameState; attackResult?: AttackResult };
  const candidates: Array<{ score: number; action: Action }> = [];
  const offer = (score: number, action: Action) => {
    candidates.push({ score, action });
  };
  const bestAttack = strongestAttack;
  const previousAttack = bestAttack(state);

  for (const target of enemy) {
    // Consider smaller volleys too, preserving regiments for the second order.
    const groups = [sources, ...sources.map(source => [source])];
    for (const group of groups) {
      const plan = previewAttack(state, group, target.position);
      if (state.actionPoints > 0 && plan.totalShots > 0) {
        const hp = target.units.reduce((sum, u) => sum + remainingHealth(u) / FIGURE_HP, 0);
        const flagThreat = target.position.row === getHomeRow(state.currentPlayer) + (state.currentPlayer === 1 ? 1 : -1);
        offer(Math.min(hp, plan.damage) * 3 + (flagThreat ? 1 : 0) - plan.totalShots * 0.08,
          () => attackSquare(state, group, target.position));
      }
    }
  }
  for (const square of own) {
    for (const unit of square.units) {
      const artillery = unit.type === 'artillery';
      const previousPotential = artillery ? artilleryPotential(state, unit.id, square.position) : 0;
      for (const to of getValidMoves(state, unit, square.position)) {
        const moved = moveUnit(state, unit.id, square.position, to);
        if (checkWinCondition(moved) === state.currentPlayer) return { state: moved };
        const distance = (pos: Position) => artillery
          ? Math.min(3, ...enemy.map(sq => Math.abs(sq.position.col - pos.col)))
          : Math.abs(pos.row - enemyHome) + Math.abs(pos.col - 1);
        const progress = distance(square.position) - distance(to);
        const enemiesNearby = enemy.filter(sq => Math.abs(sq.position.row - to.row) + Math.abs(sq.position.col - to.col) === 1);
        const support = getSquare(moved, to)!.units.reduce((sum, u) => sum + u.level, 0);
        const danger = enemiesNearby.reduce((sum, sq) => sum + sq.units.reduce((n, u) => n + remainingHealth(u) / FIGURE_HP, 0), 0);
        const attackGain = state.actionPoints ? bestAttack(moved) - previousAttack : 0;
        const terrainValue = (pos: Position) => getSquare(state, pos)?.terrain === 'hill' && unit.type === 'artillery' ? 1.8
          : getSquare(state, pos)?.terrain === 'woods' ? 0.4 : 0;
        const abandonsFlag = square.position.col === 1 && square.position.row === getHomeRow(state.currentPlayer) &&
          square.units.length === 1 && enemy.some(sq => Math.abs(sq.position.row - square.position.row) + Math.abs(sq.position.col - 1) <= 2);
        const futureGain = artillery ? artilleryPotential(moved, unit.id, to) - previousPotential : 0;
        offer((artillery ? progress * 2 : 0.3 + progress * 1.4) + attackGain * 3 + futureGain * 2.5 + terrainValue(to) - terrainValue(square.position)
          - Math.max(0, danger - support) * 0.15 - (abandonsFlag ? 5 : 0), () => ({ state: moved }));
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
  let bestScore = -replyRisk(state) * 1.2 + strongestAttack(state) * 0.7;
  let chosen: Action | null = null;
  for (const candidate of candidates.sort((a, b) => b.score - a.score).slice(0, 8)) {
    let score = candidate.score;
    const projected = candidate.action().state;
    score += checkWinCondition(projected) === state.currentPlayer ? 1000
      : strongestAttack(projected) * 0.7 - replyRisk(projected) * 1.2;
    if (score > bestScore + 0.01) { bestScore = score; chosen = candidate.action; }
  }
  return chosen?.() ?? null;
}
