import { forecastAttack } from './forecast';
import { getSquare } from './game-state';
import { getValidAttacks, getValidMoves, getValidGroupMoves, isEngaged } from './rules';
import { BASE_THRESHOLD, BONUS_VALUES, D40 } from './types';
import type { AttackResult, CombatLogEntry, GameState, Position, Unit, UnitType } from './types';

export const UNIT_NAMES: Record<UnitType, string> = { infantry: 'Musketeers', cavalry: 'Cavalry', artillery: 'Field guns' };
export interface Feedback { title: string; summary: string; reasons: string[]; tags: string[] }
export const coordinate = (p: Position) => `${String.fromCharCode(65 + p.col)}${p.row + 1}`;
export function chanceLabel(percent: number): string {
  const rounded = Math.round(percent * 1e6) / 1e6;
  if (percent > 0 && rounded < 0.1) return '<0.1%';
  if (rounded > 99.9 && percent < 100) return '>99.9%';
  return `${Number(percent.toFixed(1))}%`;
}
export const armyName = (player: number) => player === 1 ? 'Blue army' : 'Red army';

export function attackRestriction(unit: Unit, from: Position, target?: Position): string | null {
  if (unit.hasAttacked) return 'Already acted: wait until next turn.';
  if (unit.hasMoved && unit.type !== 'cavalry') return `${UNIT_NAMES[unit.type]} moved: they cannot move and fire in the same turn.`;
  if (unit.hasMoved && unit.movedSquares > 1) return 'Cavalry moved two squares: no charge this turn.';
  if (target) {
    if (unit.type === 'artillery' && from.col !== target.col) return 'Field guns fire only along their own column.';
    if (unit.type !== 'artillery' && Math.abs(from.col - target.col) + Math.abs(from.row - target.row) !== 1) return 'Target must be one square away, horizontally or vertically.';
  }
  return null;
}

export function selectionFeedback(state: GameState, units: Unit[], positions: Position[], reserve = false): Feedback {
  const title = units.length === 1 ? `Selected: ${UNIT_NAMES[units[0]!.type]} · ${units[0]!.level} strength` : `${units.length} regiments selected`;
  const reasons = units.map((u, i) => {
    if (reserve) return `${UNIT_NAMES[u.type]}: deploy to a free home-row slot. Reinforcements act next turn.`;
    const restriction = attackRestriction(u, positions[i]!);
    const role = u.type === 'infantry' ? 'Move one square OR fire at an adjacent enemy.' : u.type === 'cavalry' ? 'Move one and charge (+15 percentage points), or move two without attacking.' : 'Fire down your column: range 1 = 15%, range 2 = 50%, range 3 = 15%. Move only along your home row.';
    return `${UNIT_NAMES[u.type]}: ${restriction ?? (u.hasMoved ? 'Moved one square: ready to charge. ' + role : role)} Strength ${u.level} = ${u.level} shots and ${u.level} remaining health.`;
  });
  if (!reserve && units.some((u, i) => isEngaged(state, positions[i]!, u.owner))) reasons.push('Engaged: withdraw to ground with no adjacent enemy musketeers or cavalry. You cannot slide along their line.');
  if (!reserve) for (const pos of positions) {
    const terrain = getSquare(state, pos)?.terrain;
    if (terrain === 'woods') reasons.push(`Woods at ${coordinate(pos)}: incoming accuracy −10 percentage points. Movement is unchanged.`);
    if (terrain === 'hill') reasons.push(`Hill at ${coordinate(pos)}: field-gun accuracy +10 percentage points. Other troops receive no bonus.`);
  }
  if (state.actionPoints === 0) reasons.push('No attack orders remain. You can still move unused regiments or deploy reserves.');
  const together = positions.every(p => p.col === positions[0]?.col && p.row === positions[0]?.row);
  const canMove = reserve || (units.length === 1
    ? getValidMoves(state, units[0]!, positions[0]!).length > 0
    : together && units.length > 1 && getValidGroupMoves(state, units, positions[0]!).length > 0);
  const canFire = !reserve && state.actionPoints > 0 && units.some((u, i) => getValidAttacks(state, positions[i]!, u.id).length > 0);
  const first = units[0];
  const summary = reserve ? 'Deploy on your home row. Reinforcements act next turn.' : units.length > 1
    ? `${units.length} regiments · ${units.reduce((sum, u) => sum + u.level, 0)} total strength. Move a formation or coordinate an assault.`
    : first ? attackRestriction(first, positions[0]!) ?? (first.type === 'infantry'
      ? `Move 1 OR fire adjacent. Strength ${first.level}: ${first.level} shots and ${first.level} health.`
      : first.type === 'cavalry' ? first.hasMoved ? 'Moved one square: charge is still available (+15 points).' : 'Move 1 + charge, or move 2 without attacking.'
      : 'Fire down column: 15% / 50% / 15% at range 1 / 2 / 3.') : '';
  return { title, summary, reasons, tags: [canMove ? 'Green: move' : 'No movement available', state.actionPoints === 0 ? 'No orders left' : canFire ? 'Orange: attack' : 'No target in reach'] };
}

export function assaultFeedback(state: GameState, sources: Position[], target: Position, ids: string[]): Feedback {
  const plan = forecastAttack(state, sources, target, ids);
  const reasons: string[] = [`Defenders at ${coordinate(target)}: ${plan.defenders.map(u => `${UNIT_NAMES[u.type]} (${u.level} strength)`).join(', ')}.`];
  const tags: string[] = [];
  reasons.push(...plan.terrainNotes);
  if (plan.terrainNotes.some(n => n.startsWith('Woods'))) tags.push('Woods: −10 pts');
  if (plan.terrainNotes.some(n => n.startsWith('Hill'))) tags.push('Hill guns: +10 pts');
  if (plan.meleeDice) {
    reasons.push(`Musketeers and cavalry start at ${BASE_THRESHOLD / D40 * 100}% hit chance per shot.`);
    for (const bonus of plan.bonuses) {
      const name = bonus.startsWith('flanking') ? 'Flanking' : bonus.startsWith('combined') ? 'Combined arms' : 'Cavalry charge';
      const why = bonus.startsWith('flanking') ? `${plan.attackerSquares.length} different squares attack together` : bonus.startsWith('combined') ? 'different troop types attack together' : 'cavalry moved exactly one square';
      const value = BONUS_VALUES[bonus] / D40 * 100;
      tags.push(`${name} +${value} pts`);
      reasons.push(`${name}: +${value} percentage points because ${why}. These bonuses apply to musketeers and cavalry; guns use their range table.`);
    }
    if (plan.defenders.every(u => u.type === 'artillery')) reasons.push('Unescorted field guns: +10 percentage points to musketeer/cavalry accuracy. An escort removes this vulnerability.');
    reasons.push(`Final musketeer/cavalry accuracy: ${plan.threshold / D40 * 100}% (capped at 90%).`);
  }
  for (const pool of plan.pools) reasons.push(`${UNIT_NAMES[pool.type]}: ${pool.dice} shots at ${pool.threshold / D40 * 100}% each${pool.type === 'artillery' ? `, range ${pool.distance}${pool.distance === 2 ? ' (best range)' : ' (weak range; reposition for range 2)'}` : ''}.`);
  for (const from of sources) {
    for (const unit of getSquare(state, from)?.units.filter(u => ids.includes(u.id)) ?? []) {
      const blocked = attackRestriction(unit, from, target);
      if (blocked) reasons.push(`Excluded ${UNIT_NAMES[unit.type]} at ${coordinate(from)}: ${blocked}`);
    }
  }
  reasons.push('Expected hits are an average, not guaranteed damage. Each shot rolls independently; hits are allocated randomly among surviving defenders. Excess hits are wasted once the target is eliminated.');
  reasons.push('Losing two strength in one assault makes a surviving regiment fall back one square if there is room.');
  reasons.push(`Likely casualties: ${plan.casualtyRange[0]}–${plan.casualtyRange[1]} figures (10th–90th percentile; other outcomes remain possible). Average losses: ${plan.expectedCasualties.toFixed(1)} figures. Chance of eliminating all defenders: ${chanceLabel(plan.eliminationChancePct)}.`);
  reasons.push(`Chance of at least one surviving regiment falling back: ${chanceLabel(plan.fallbackChancePct)}.${plan.fallbackOpen ? '' : ' Retreat is blocked by the board edge, enemy troops, or a full rear square.'}`);
  if (!plan.totalDice) reasons.unshift('No selected regiment can attack this target. Choose a ready regiment in range.');
  if (!state.actionPoints) reasons.unshift('No attack orders left this turn.');
  return { title: `Assault on ${coordinate(target)} · 1 order`,
    summary: `${plan.totalDice} shots · likely ${plan.casualtyRange[0]}–${plan.casualtyRange[1]} losses · ${chanceLabel(plan.fallbackChancePct)} fallback · ${chanceLabel(plan.missChancePct)} miss`,
    reasons, tags: tags.length ? tags : [plan.artilleryDice ? 'Guns: accuracy depends on range' : 'No tactical bonuses'] };
}

export function blockedMoveFeedback(state: GameState, unit: Unit, from: Position, target: Position): Feedback {
  let reason = 'No legal route. Cavalry cannot pass through enemies or continue after entering enemy control.';
  if (unit.hasMoved || unit.hasAttacked) reason = 'This regiment has already acted. It cannot move again this turn.';
  else if ((getSquare(state, target)?.units.length ?? 0) >= 3) reason = 'That square is full: at most three regiments fit in a square.';
  else if (unit.type === 'artillery' && target.row !== from.row) reason = 'Field guns can move only along their home row.';
  else if (Math.abs(from.col - target.col) + Math.abs(from.row - target.row) > (unit.type === 'cavalry' ? 2 : 1)) reason = `${UNIT_NAMES[unit.type]} cannot move that far in one turn.`;
  else if (isEngaged(state, from, unit.owner) && isEngaged(state, target, unit.owner)) reason = 'Pinned by the enemy line: withdraw to a square with no adjacent enemy musketeers or cavalry.';
  return { title: 'Movement blocked', summary: reason, reasons: [reason, 'Green highlights show legal destinations. Tap the selected regiment again to deselect it.'], tags: [] };
}

export function battleEvent(before: GameState, after: GameState, result?: AttackResult): CombatLogEntry {
  const name = armyName(before.currentPlayer);
  if (result) {
    const oldUnits = before.grid.flat().flatMap(sq => sq.units);
    const details = result.unitDamage.map(d => {
      const unit = oldUnits.find(u => u.id === d.unitId)!;
      const destination = after.grid.flat().find(sq => sq.units.some(u => u.id === d.unitId));
      const retreated = destination && coordinate(destination.position) !== coordinate(result.targetSquare);
      return `${UNIT_NAMES[unit.type]}: ${unit.level} → ${Math.max(0, unit.level - d.damage)}${d.destroyed ? ' (destroyed)' : retreated ? `; fell back to ${coordinate(destination.position)}` : ''}`;
    });
    return { turn: before.turnNumber, player: before.currentPlayer, action: `${name} attacked ${coordinate(result.targetSquare)}: ${result.hits} hits`, details: details.join(' · ') || 'All shots missed. No strength lost.' };
  }
  const moved = after.grid.flat().flatMap(sq => sq.units.map(u => ({ unit: u, position: sq.position }))).filter(({ unit, position }) => {
    const source = before.grid.flat().find(sq => sq.units.some(u => u.id === unit.id));
    return !source || coordinate(source.position) !== coordinate(position);
  });
  return { turn: before.turnNumber, player: before.currentPlayer, action: `${name} maneuvered`,
    details: moved.map(({ unit, position }) => `${UNIT_NAMES[unit.type]} to ${coordinate(position)}${unit.type === 'cavalry' && unit.movedSquares === 1 && !unit.hasAttacked ? ' (charge ready)' : ' (cannot attack this turn)'}`).join(' · ') + '. No attack orders spent.' };
}
