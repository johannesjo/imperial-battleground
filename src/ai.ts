import { attackSquare, checkWinCondition, deployUnit, formSquare, moveUnit, previewAttack, endTurn, confirmHandoff, squareFormers } from './actions';
import { remainingHealth } from './combat';
import { getHomeRow, getReserve, getSquare } from './game-state';
import { canDeploy, getValidMoves } from './rules';
import { FIGURE_HP, SQUARE_CAVALRY_COVER, SQUARE_GUN_POWER } from './types';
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

export type AIDifficulty = 'recruit' | 'veteran';

/** Reward useful screens and distinct assault directions, rather than bunching on the flag. */
function coordinationValue(state: GameState): number {
  const own = state.grid.flat().filter(sq => sq.units.some(u => u.owner === state.currentPlayer));
  const enemy = state.grid.flat().filter(sq => sq.units.some(u => u.owner !== state.currentPlayer));
  const distance = (a: Position, b: Position) => Math.abs(a.col - b.col) + Math.abs(a.row - b.row);
  let value = 0;
  for (const sq of own) {
    if (sq.units.some(u => u.type === 'artillery')) {
      const screened = own.some(guard => guard.units.some(u => u.type === 'infantry') && guard.position.col === sq.position.col
        && (guard.position.row === sq.position.row || guard.position.row === sq.position.row + (state.currentPlayer === 1 ? 1 : -1)));
      const threatened = enemy.some(target => target.units.some(u => u.type !== 'artillery') && distance(target.position, sq.position) <= 2);
      value += screened ? (threatened ? 2 : 0.6) : threatened ? -1 : 0;
    }
    if (sq.units.some(u => u.type === 'cavalry' || u.type === 'warriors')) for (const target of enemy) {
      if (distance(sq.position, target.position) !== 1) continue;
      const otherDirection = own.some(ally => ally !== sq && distance(ally.position, target.position) === 1
        && ally.units.some(u => u.type !== 'artillery'));
      if (otherDirection) value += 1.4;
      if (target.units.every(u => u.type === 'artillery')) value += 0.8;
    }
  }
  return value;
}

/** Short beam search using exact combat outcomes and opponent replies. */
export function computerStep(state: GameState, difficulty: AIDifficulty = 'veteran'): { state: GameState; attackResult?: AttackResult } | null {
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
  // What a square at pos is worth: riders in reach it blunts, less the guns in its column it draws.
  const squareValue = (pos: Position) => {
    const riders = enemy.filter(sq => Math.abs(sq.position.col - pos.col) + Math.abs(sq.position.row - pos.row) <= 2)
      .flatMap(sq => sq.units).filter(u => u.type === 'cavalry').reduce((n, u) => n + u.level, 0);
    const guns = enemy.filter(sq => sq.position.col === pos.col).flatMap(sq => sq.units).filter(u => u.type === 'artillery').reduce((n, u) => n + u.level, 0);
    return riders ? (riders * SQUARE_CAVALRY_COVER - guns * SQUARE_GUN_POWER) / FIGURE_HP * 1.5 : 0;
  };
  const previousAttack = bestAttack(state);
  const previousCoordination = coordinationValue(state);

  for (const target of enemy) {
    // Consider smaller volleys too, preserving regiments for the second order.
    const groups = [{ sources, ids: undefined as string[] | undefined }, ...sources.map(source => ({ sources: [source], ids: undefined as string[] | undefined })),
      ...own.flatMap(sq => sq.units.map(unit => ({ sources: [sq.position], ids: [unit.id] })))];
    const considered = new Set<string>();
    for (const group of groups) {
      const plan = previewAttack(state, group.sources, target.position, group.ids);
      const key = plan.pools.map(p => p.unitId).sort().join(',');
      if (considered.has(key)) continue;
      considered.add(key);
      if (state.actionPoints > 0 && plan.totalShots > 0) {
        const hp = target.units.reduce((sum, u) => sum + remainingHealth(u) / FIGURE_HP, 0);
        const flagThreat = target.position.row === getHomeRow(state.currentPlayer) + (state.currentPlayer === 1 ? 1 : -1);
        offer(Math.min(hp, plan.damage) * 3 + (flagThreat ? 1 : 0) - plan.totalShots * 0.08,
          () => attackSquare(state, group.sources, target.position, group.ids));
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
          : getSquare(state, pos)?.terrain === 'woods' ? (unit.type === 'warriors' ? 1.5 : 0.4) : getSquare(state, pos)?.terrain === 'farmhouse' ? 0.7 : 0;
        const abandonsFlag = square.position.col === 1 && square.position.row === getHomeRow(state.currentPlayer) &&
          square.units.length === 1 && enemy.some(sq => Math.abs(sq.position.row - square.position.row) + Math.abs(sq.position.col - 1) <= 2);
        const futureGain = artillery ? artilleryPotential(moved, unit.id, to) - previousPotential : 0;
        offer((artillery ? progress * 2 : 0.3 + progress * 1.4) + attackGain * 3 + futureGain * 2.5 + (difficulty === 'veteran' ? coordinationValue(moved) - previousCoordination : 0) + terrainValue(to) - terrainValue(square.position)
          - Math.max(0, danger - support) * 0.15 - (abandonsFlag ? 5 : 0) - (unit.square ? Math.max(0, squareValue(square.position)) : 0), () => ({ state: moved }));
      }
    }
  }
  // Form square where enemy riders can reach the musketeers next turn and few guns bear on them.
  for (const square of own) {
    const value = squareValue(square.position);
    if (!value || !squareFormers(state, square.position).length) continue;
    offer(value - 0.6, () => ({ state: formSquare(state, square.position) }));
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
  const risk = (next: GameState) => difficulty === 'veteran' ? replyRisk(next) * 1.2 : 0;
  let bestScore = -risk(state) + strongestAttack(state) * 0.7;
  let chosen: Action | null = null;
  for (const candidate of candidates.sort((a, b) => b.score - a.score).slice(0, difficulty === 'veteran' ? 12 : 3)) {
    let score = candidate.score;
    const projected = candidate.action().state;
    score += checkWinCondition(projected) === state.currentPlayer ? 1000
      : strongestAttack(projected) * 0.7 - risk(projected);
    if (score > bestScore + 0.01) { bestScore = score; chosen = candidate.action; }
  }
  return chosen?.() ?? null;
}
