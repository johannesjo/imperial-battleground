import { attackSquare, checkWinCondition, deployUnit, formSquare, moveUnit, previewAttack, endTurn, confirmHandoff, squareFormers } from './actions';
import { remainingHealth } from './combat';
import { getHomeRow, getReserve, getSquare, ordersLeft } from './game-state';
import { canAttack, canDeploy, getValidMoves } from './rules';
import { cardTargets, hand, playCard } from './cards';
import type { CardId } from './cards';
import { FIGURE_HP, SQUARE_CAVALRY_COVER, SQUARE_GUN_POWER } from './types';
import type { AttackResult, GameState, GridRow, Position } from './types';

/** Searches revisit the same positions, so their costliest measures are kept per state. */
function cached(measure: (state: GameState) => number): (state: GameState) => number {
  const values = new WeakMap<GameState, number>();
  return state => {
    let value = values.get(state);
    if (value === undefined) values.set(state, value = measure(state));
    return value;
  };
}

const strongestAttack = cached(state => {
  if (!state.actionPoints) return 0;
  const squares = state.grid.flat();
  const sources = squares.filter(sq => sq.units.some(u => u.owner === state.currentPlayer)).map(sq => sq.position);
  return Math.max(0, ...squares.filter(sq => inReach(state, sources, sq.position)).map(sq =>
    Math.min(sq.units.reduce((n, u) => n + remainingHealth(u) / FIGURE_HP, 0), previewAttack(state, sources, sq.position).damage)));
});

/** Whether any of the side to move's regiments at `sources` (only `ids`, if given) can attack `target`. */
function inReach(state: GameState, sources: Position[], target: Position, ids?: string[]): boolean {
  return sources.some(from => getSquare(state, from)!.units.some(u =>
    u.owner === state.currentPlayer && (!ids || ids.includes(u.id)) && canAttack(state, u, from, target)));
}

/** Value a gun's next activation against visible targets, without spending its current one. */
function artilleryPotential(state: GameState, id: string, from: Position): number {
  const ready: GameState = { ...state, actionPoints: state.maxActionPoints,
    grid: state.grid.map(row => row.map(sq => ({ ...sq, units: sq.units.map(u => u.id === id
      ? { ...u, hasMoved: false, hasAttacked: false, movedSquares: 0 } : u) })) as unknown as GridRow) };
  return Math.max(0, ...ready.grid.flat().filter(sq => inReach(ready, [from], sq.position, [id])).map(sq =>
    Math.min(sq.units.reduce((sum, u) => sum + remainingHealth(u) / FIGURE_HP, 0), previewAttack(ready, [from], sq.position, [id]).damage)));
}

/** Examine the opponent's immediate attack and move-then-attack replies. */
const replyRisk = cached(state => {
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
});

export type AIDifficulty = 'recruit' | 'veteran' | 'marshal' | 'emperor';

/** How hard each level looks. Every level is deterministic: the same position always gets the same order,
 *  unless the caller passes its own `random` (ranked AI commanders, so their play can't be learned by heart). */
export interface AIProfile {
  /** Best-ranked candidates examined in full; the rest are dropped on their quick score alone. */
  readonly candidates: number;
  /** Examine the opponent's immediate reply to each candidate. */
  readonly replies: boolean;
  /** Value screened guns and attacks from several directions. */
  readonly coordination: boolean;
  /** Leading options (ending the turn included) played out to the end of the turn before choosing. */
  readonly rollouts: number;
  /** Leading options played out through the end of the turn, the enemy's whole reply and our next turn before choosing. */
  readonly foresight?: number;
}

export const AI_PROFILES: Record<AIDifficulty, AIProfile> = {
  recruit: { candidates: 3, replies: false, coordination: false, rollouts: 0 },
  veteran: { candidates: 12, replies: true, coordination: true, rollouts: 0 },
  marshal: { candidates: 12, replies: true, coordination: true, rollouts: 3 },
  emperor: { candidates: 12, replies: true, coordination: true, rollouts: 0, foresight: 8 },
};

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

/** How far apart two options' scores can be and still swap places under `random`: near-equal orders vary,
 *  a clearly better one still wins. */
export const AI_VARIETY = 0.6;

/** Short beam search using exact combat outcomes and opponent replies. */
export function computerStep(state: GameState, difficulty: AIDifficulty = 'veteran', random?: () => number): { state: GameState; attackResult?: AttackResult } | null {
  return planStep(state, AI_PROFILES[difficulty], random);
}

/** Gains below this (in figures of damage or risk) don't justify spending a card. */
const CARD_THRESHOLD = 0.4;

/** Command Cards worth playing now, each with its gain in figures. Volley, Rally and Extra Orders pay off
 *  in this turn's attacks; Forced March only when it takes the flag or saves our own. */
function cardOptions(state: GameState, risk: (s: GameState) => number): Array<{ gain: number; play: GameState }> {
  if (!state.cards || state.cards.played) return [];
  const options: Array<{ gain: number; play: GameState }> = [];
  const attack = strongestAttack(state);
  let danger: number | null = null;
  for (const [slot, card] of hand(state).entries()) {
    for (const target of cardTargets(state, card)) {
      const play = playCard(state, slot, target);
      let gain = 0;
      // A Volley is played just before the attack it strengthens; see volleyFirst.
      if (card === 'rally') gain = strongestAttack(play) - attack;
      // Saved for when this turn's orders run out, before any reserve: the extra order then goes to the best attack left.
      else if (card === 'orders' && ordersLeft(state).regular === 0) gain = strongestAttack(play);
      else if (card === 'march') {
        const sq = play.grid.flat().find(s => s.units.some(u => u.id === target.id))!;
        const unit = sq.units.find(u => u.id === target.id)!;
        for (const to of getValidMoves(play, unit, sq.position)) {
          if (Math.abs(to.col - sq.position.col) + Math.abs(to.row - sq.position.row) < 2) continue;
          const moved = moveUnit(play, unit.id, sq.position, to);
          if (checkWinCondition(moved) === state.currentPlayer) gain = Math.max(gain, 100);
          else if ((danger ??= risk(state)) >= 500 && risk(moved) < 500) gain = Math.max(gain, 20);
        }
      }
      if (gain >= CARD_THRESHOLD) options.push({ gain, play });
    }
  }
  return options;
}

/** At the end of the turn: Dig In where it most blunts the enemy's best reply, or Feint a regiment that
 *  has attacked out of harm's way. Only played when it clearly lowers that reply. */
function closingCard(state: GameState): GameState | null {
  if (!state.cards) return null;
  const feint = state.cards.feint;
  if (state.cards.played ? !feint : !hand(state).some(card => card === 'dig-in' || card === 'feint')) return null;
  const before = replyRisk(state);
  // A Feint already played: make its move now, to where the enemy's best reply is weakest.
  if (feint) {
    const sq = state.grid.flat().find(s => s.units.some(u => u.id === feint && u.owner === state.currentPlayer));
    const unit = sq?.units.find(u => u.id === feint);
    if (!sq || !unit || unit.hasMoved) return null;
    let escape: { gain: number; moved: GameState } | null = null;
    for (const to of getValidMoves(state, unit, sq.position)) {
      const moved = moveUnit(state, unit.id, sq.position, to);
      const gain = checkWinCondition(moved) === state.currentPlayer ? 1000 : before - replyRisk(moved);
      if (gain >= CARD_THRESHOLD && (!escape || gain > escape.gain + 0.01)) escape = { gain, moved };
    }
    return escape?.moved ?? null;
  }
  if (before >= 500) return null; // A lost flag isn't saved by cover.
  let best: { gain: number; play: GameState } | null = null;
  const consider = (gain: number, play: GameState) => { if (gain >= CARD_THRESHOLD && (!best || gain > best.gain + 0.01)) best = { gain, play }; };
  for (const [slot, card] of hand(state).entries()) {
    const kind: CardId = card;
    if (kind === 'dig-in') for (const target of cardTargets(state, kind)) {
      const play = playCard(state, slot, target);
      consider(before - replyRisk(play), play);
    }
    if (kind === 'feint') for (const target of cardTargets(state, kind)) {
      const sq = state.grid.flat().find(s => s.units.some(u => u.id === target.id))!;
      if (!sq.units.find(u => u.id === target.id)!.hasAttacked) continue;
      const play = playCard(state, slot, target);
      const unit = getSquare(play, sq.position)!.units.find(u => u.id === target.id)!;
      for (const to of getValidMoves(play, unit, sq.position)) {
        const moved = moveUnit(play, unit.id, sq.position, to);
        if (checkWinCondition(moved) === state.currentPlayer) return play;
        consider(before - replyRisk(moved), play);
      }
    }
  }
  return (best as { play: GameState } | null)?.play ?? null;
}

/** A Volley in hand, played first if it adds enough to the chosen attack. */
function volleyFirst(state: GameState, attack: { sources: Position[]; target: Position; ids?: string[] }): GameState | null {
  if (!state.cards || state.cards.played) return null;
  const slot = hand(state).indexOf('volley');
  if (slot < 0) return null;
  const play = playCard(state, slot);
  const hp = getSquare(state, attack.target)!.units.reduce((sum, u) => sum + remainingHealth(u) / FIGURE_HP, 0);
  const damage = (s: GameState) => Math.min(hp, previewAttack(s, attack.sources, attack.target, attack.ids).damage);
  return damage(play) - damage(state) >= CARD_THRESHOLD ? play : null;
}

function planStep(state: GameState, profile: AIProfile, random?: () => number, cards = true): { state: GameState; attackResult?: AttackResult } | null {
  const own = state.grid.flat().filter(sq => sq.units.some(u => u.owner === state.currentPlayer));
  const enemy = state.grid.flat().filter(sq => sq.units.some(u => u.owner !== state.currentPlayer));
  const sources = own.map(sq => sq.position);
  const enemyHome = getHomeRow(state.currentPlayer === 1 ? 2 : 1);
  type Action = () => { state: GameState; attackResult?: AttackResult };
  const candidates: Array<{ score: number; action: Action }> = [];
  const offer = (score: number, action: Action) => {
    candidates.push({ score: score + (random ? (random() - 0.5) * AI_VARIETY : 0), action });
  };
  const attacks = new Map<Action, { sources: Position[]; target: Position; ids?: string[] }>();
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
        const resolved = attackSquare(state, group.sources, target.position, group.ids);
        const action: Action = () => resolved;
        // Weigh the figures lost to return fire.
        const losses = (resolved.attackResult.returnFire ?? []).reduce((sum, d) => sum + d.healthDamage, 0) / FIGURE_HP;
        offer(Math.min(hp, plan.damage) * 3 + (flagThreat ? 1 : 0) - plan.totalShots * 0.08 - losses * 2.5, action);
        attacks.set(action, { sources: group.sources, target: target.position, ids: group.ids });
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
        offer((artillery ? progress * 2 : 0.3 + progress * 1.4) + attackGain * 3 + futureGain * 2.5 + (profile.coordination ? coordinationValue(moved) - previousCoordination : 0) + terrainValue(to) - terrainValue(square.position)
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
  const risk = (next: GameState) => profile.replies ? replyRisk(next) * 1.2 : 0;
  if (cards) for (const option of cardOptions(state, replyRisk)) offer(option.gain * 3, () => ({ state: option.play }));
  let bestScore = -risk(state) + strongestAttack(state) * 0.7;
  let chosen: Action | null = null;
  const ranked: Array<{ score: number; action: Action | null; projected: GameState | null }> = [{ score: bestScore, action: null, projected: null }];
  for (const candidate of candidates.sort((a, b) => b.score - a.score).slice(0, profile.candidates)) {
    let score = candidate.score;
    const projected = candidate.action().state;
    score += checkWinCondition(projected) === state.currentPlayer ? 1000
      : strongestAttack(projected) * 0.7 - risk(projected);
    ranked.push({ score, action: candidate.action, projected });
    if (score > bestScore + 0.01) { bestScore = score; chosen = candidate.action; }
  }
  // A winning order needs no second thought; otherwise compare where each leading option leaves the turn.
  if (profile.rollouts && ranked.length > 1 && bestScore < 500) {
    let best = -Infinity;
    for (const option of ranked.sort((a, b) => b.score - a.score).slice(0, profile.rollouts)) {
      const value = turnOutcome(option.projected, state);
      if (value > best + 0.01) { best = value; chosen = option.action; }
    }
  }
  // Emperor: the same, looking on through the enemy's whole reply, with a share of each option's own score.
  if (profile.foresight && ranked.length > 1 && bestScore < 500) {
    let best = -Infinity;
    for (const option of ranked.sort((a, b) => b.score - a.score).slice(0, profile.foresight)) {
      const value = foresightOutcome(option.projected, state) + option.score * 0.5;
      if (value > best + 0.01) { best = value; chosen = option.action; }
    }
  }
  if (chosen) {
    const attack = cards && attacks.get(chosen);
    const volley = attack ? volleyFirst(state, attack) : null;
    return volley ? { state: volley } : chosen();
  }
  // Nothing more to order: a card that guards the army through the enemy's turn may still help.
  const closing = cards ? closingCard(state) : null;
  return closing ? { state: closing } : null;
}

/** Figures left on both sides, reserves included, as seen by player. */
function standing(state: GameState, player: number): number {
  const units = [...state.grid.flat().flatMap(sq => sq.units), ...getReserve(state, 1), ...getReserve(state, 2)];
  return units.reduce((sum, u) => sum + (u.owner === player ? 1 : -1) * remainingHealth(u) / FIGURE_HP, 0);
}

/** Give quick orders until the side to move has none left worth giving. At most one per regiment and per
 *  attack order, as `counted` (by default where the playout starts) has them; never rollouts or foresight within these. */
function playOut(state: GameState, profile: AIProfile, counted = state): GameState {
  const orders = counted.maxActionPoints + counted.grid.flat().reduce((n, sq) => n + sq.units.filter(u => u.owner === counted.currentPlayer).length, 0)
    + getReserve(counted, counted.currentPlayer).length;
  for (let i = 0; i < orders && !state.winner && !checkWinCondition(state); i++) {
    const step = planStep(state, profile, undefined, false);
    if (!step) break;
    state = step.state;
  }
  return state;
}

/** Finish the turn from here with quick Recruit orders (null: end it now) and value where that leaves us:
 *  figures on the field, less the opponent's strongest immediate reply. Recruit keeps this cheap enough for phones. */
function turnOutcome(next: GameState | null, start: GameState): number {
  const me = start.currentPlayer;
  const state = next ? playOut(next, { ...AI_PROFILES.recruit, rollouts: 0 }, start) : start;
  const winner = checkWinCondition(state);
  if (winner) return winner === me ? 1000 : -1000;
  return standing(state, me) * 3 - replyRisk(state) * 3.6;
}

/** Emperor's playouts: Veteran's sense of flanks and screens, without its costly check of every reply. */
const PLAYOUT: AIProfile = { candidates: 12, replies: false, coordination: true, rollouts: 0 };

/** Finish this turn from here (null: end it now), then play out the enemy's whole reply and our next turn,
 *  and value where that leaves us: figures on both sides, less the enemy's strongest immediate reply. */
function foresightOutcome(next: GameState | null, start: GameState): number {
  const me = start.currentPlayer;
  const result = (state: GameState) => {
    const winner = state.winner ?? checkWinCondition(state);
    return winner ? winner === me ? 1000 : -1000 : 0;
  };
  let state = next ? playOut(next, PLAYOUT) : start;
  let outcome = result(state);
  if (outcome) return outcome;
  // The quick playout may overlook a breakthrough that the full reply check sees.
  if (replyRisk(state) >= 1000) return -1000;
  // The enemy's reply, then our next turn.
  for (let turn = 0; turn < 2; turn++) {
    state = playOut(confirmHandoff(endTurn(state)), PLAYOUT);
    if ((outcome = result(state))) return outcome;
  }
  return standing(state, me) * 3 - replyRisk(state) * 1.2;
}
