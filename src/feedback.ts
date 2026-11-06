import { forecastAttack, losingTrade } from './forecast';
import { defenceOrder, getArtilleryPower, isBrave, isNative, remainingHealth } from './combat';
import { getReserve, getSquare, lineRegiments, ordersLeft } from './game-state';
import { enemyControl, getValidAttacks, getValidMoves, getValidGroupMoves, gunRange, isEngaged, isFast } from './rules';
import { standToPower } from './actions';
import { AMBUSH_POWER, BASE_POWER, BONUS_VALUES, CANISTER_POWER, RETURN_FIRE_POWER, OPEN_GROUND_PENALTY, FARMHOUSE_COVER, HILL_GUN_POWER, SQUARE_CAVALRY_COVER, SQUARE_GUN_POWER, WOODS_COVER, FOG_GUN_RANGE, RAIN_MUSKET_PENALTY } from './types';
import type { AttackResult, CombatLogEntry, GameState, Player, Position, Unit, UnitType, Weather } from './types';

/** The troops each weather hampers. */
export const WEATHER_HAMPERS: Record<Weather, readonly UnitType[]> = { fog: ['artillery'], rain: ['infantry'], mud: ['cavalry', 'warriors'] };
/** A short name and the rule in a few words, for route cards, the status bar and battle notes. */
export const WEATHER_TEXT: Record<Weather, { name: string; rule: string }> = {
  fog: { name: 'Fog', rule: `guns fire only ${FOG_GUN_RANGE} tile` },
  rain: { name: 'Rain', rule: `musketeers −${RAIN_MUSKET_PENALTY} damage` },
  mud: { name: 'Mud', rule: 'cavalry & warriors move 1 tile' },
};


export const UNIT_NAMES: Record<UnitType, string> = { infantry: 'Musketeers', cavalry: 'Cavalry', artillery: 'Field guns', warriors: 'Native warriors' };
const WARRIOR_ROLE = `Ambush: move up to two tiles (a move stops at the enemy line) and strike after moving one. +${AMBUSH_POWER} damage per figure attacking from woods, −${OPEN_GROUND_PENALTY} from open ground. Never pinned: they slip out of and along an enemy line. Cannot form square or enter a farmhouse.`;
/** Display name of one regiment; mounted braves are cavalry by type. */
export const unitName = (unit: Unit): string => isBrave(unit) ? 'Mounted braves' : UNIT_NAMES[unit.type];
/** Display name of an attacking regiment's pool. */
export const poolName = (pool: { type: UnitType; brave?: true }): string => pool.brave ? 'Mounted braves' : UNIT_NAMES[pool.type];
export interface Feedback { title: string; summary: string; reasons: string[]; tags: string[] }
export const coordinate = (p: Position) => `${String.fromCharCode(65 + p.col)}${p.row + 1}`;
export const armyName = (player: number) => player === 1 ? 'Blue army' : 'Red army';

/** The battle's weather in one line ("Fog: guns fire only 1 tile."), or null when there is none or, given `units`, it
 *  hampers none of them. */
export function weatherNote(state: GameState, units?: readonly Unit[]): string | null {
  const weather = state.weather;
  if (!weather || (units && !units.some(u => WEATHER_HAMPERS[weather].includes(u.type)))) return null;
  return `${WEATHER_TEXT[weather].name}: ${WEATHER_TEXT[weather].rule}.`;
}

export function attackRestriction(unit: Unit, from: Position, target?: Position, state?: GameState): string | null {
  if (unit.advance) return `Victorious: may advance into ${coordinate(unit.advance)} this turn.`;
  if (unit.volleyed) return 'Fired its Stand to volley in the enemy turn: it sits out this turn.';
  if (unit.shaken) return 'Shaken after breaking: cannot attack this turn, but may still move.';
  if (unit.hasAttacked) return 'Already acted: wait until next turn.';
  if (unit.square && unit.hasMoved && !unit.movedSquares) return 'Formed square this turn: it can fire from the formation next turn.';
  if (unit.alert) return 'Standing to: fires at the first enemy to move next to it during the enemy turn.';
  if (unit.hasMoved && !isFast(unit)) return `${unitName(unit)} moved: they cannot move and fire in the same turn.`;
  if (unit.hasMoved && unit.movedSquares > 1) return `${unitName(unit)} moved two tiles: cannot attack this turn.`;
  if (target) {
    if (unit.type === 'artillery' && from.col !== target.col) return 'Field guns fire only along their own column.';
    if (unit.type === 'artillery' && state && Math.abs(from.row - target.row) > gunRange(state)) return weatherNote(state) ?? 'Out of range.';
    if (unit.type !== 'artillery' && Math.abs(from.col - target.col) + Math.abs(from.row - target.row) !== 1) return 'Target must be on an adjacent tile, horizontally or vertically.';
  }
  return null;
}

export function selectionFeedback(state: GameState, units: Unit[], positions: Position[], reserve = false): Feedback {
  const title = units.length === 1 ? `Selected: ${unitName(units[0]!)} · ${units[0]!.level} figure${units[0]!.level === 1 ? '' : 's'}` : `${units.length} regiments selected`;
  const canister = (u: Unit) => !!state.canister?.includes(u.owner);
  const gun = (distance: number) => getArtilleryPower(distance, !!state.openField);
  const reasons = units.map((u, i) => {
    if (reserve) return `${unitName(u)}: deploy to a free home-row slot. Reinforcements act next turn.`;
    const restriction = attackRestriction(u, positions[i]!);
    const role = u.type === 'infantry' ? (u.square ? `In square: cavalry deal ${SQUARE_CAVALRY_COVER} less per rider, guns ${SQUARE_GUN_POWER} more per gun. Fire adjacent, or march off and break it.`
      : `Hold: musketeers screen guns. Move one tile OR fire at an adjacent tile, or Form square (1 attack order) against cavalry; musketeers on this tile not already in square must not have moved or attacked this turn. Or Stand to (1 attack order): an ambush: during the enemy turn they fire at the first enemy to move or deploy next to them, ${standToPower(state)} per figure; two figures lost breaks the arrivals. Having fired, they sit out your next turn.`) : u.type === 'warriors' ? WARRIOR_ROLE : u.type === 'cavalry' ? `Exploit: move one and charge (+6 per rider on open ground)${state.weather === 'mud' ? '; mud stops them after one tile' : ', or move two without attacking'}. A ride stops at the enemy line: tiles beside enemy troops other than guns. Square formations cut cavalry damage by ${SQUARE_CAVALRY_COVER}: leave them to the guns.${isBrave(u) ? ' Mounted braves are never pinned by an enemy line.' : ''}` : state.weather === 'fog' ? `Fire down your column, in fog only at the next tile: ${canister(u) ? CANISTER_POWER : gun(1)} damage per gun (+${HILL_GUN_POWER} from a hill).` : `Fire down your column. Damage per gun by distance: 1 tile = ${canister(u) ? CANISTER_POWER : gun(1)}, 2 tiles = ${gun(2)}, 3 tiles = ${gun(3)} (+${HILL_GUN_POWER} from a hill)${state.openField ? `, 4 tiles = ${gun(4)} flat, no bonuses` : ''}. If guns deal 40+ damage together in one assault, survivors fall back after losing one figure. Move only along your home row.`;
    return `${unitName(u)}: ${restriction ?? (u.hasMoved ? `Moved one tile: ready to ${u.type === 'warriors' ? 'strike' : 'charge'}. ` + role : role)} ${u.level} figure${u.level === 1 ? '' : 's'} = ${u.level} shot${u.level === 1 ? '' : 's'}; ${remainingHealth(u)} health left.`;
  });
  const warbands = state.grid.some(row => row.some(sq => sq.units.some(u => u.type === 'warriors')));
  if (!reserve) reasons.push(`Each figure has 40 health (Veterans 45, Elites 60). Wounds persist; a wounded figure still fires until it falls. Damage goes to musketeers first, then ${warbands ? 'warriors, then ' : ''}cavalry, then guns; within each type, arrival order breaks ties.`);
  const mayMove = (u: Unit) => !u.hasMoved && !u.hasAttacked;
  const riding = units.some(u => mayMove(u) && isFast(u));
  // The chevrons are drawn only on held tiles the selection could move to.
  const reachesEnemyLine = () => { const moves = units.flatMap((u, i) => getValidMoves(state, u, positions[i]!));
    return enemyControl(state, units[0]!.owner).some(p => moves.some(q => q.col === p.col && q.row === p.row)); };
  if (!reserve && units.some((u, i) => mayMove(u) && !isNative(u) && isEngaged(state, positions[i]!, u.owner))) reasons.push('Pinned by the enemy line: you can only move away, along the green arrows, to ground the enemy does not hold. You cannot slide along the line.');
  else if (!reserve && units.some(mayMove) && reachesEnemyLine()) reasons.push(`Enemy line: tiles beside enemy troops other than guns (white chevrons point in from them).${riding ? ' A barred green arrow means the move stops there.' : ''}${units.every(isNative) ? '' : ' Troops starting there are pinned (native troops never are).'}`);
  if (!reserve) for (const pos of positions) {
    const terrain = getSquare(state, pos)?.terrain;
    if (terrain === 'woods') reasons.push(`Woods at ${coordinate(pos)}: incoming damage −${WOODS_COVER} per shot. Movement is unchanged.`);
    if (terrain === 'hill') reasons.push(`Hill at ${coordinate(pos)}: field-gun damage +${HILL_GUN_POWER} per shot${state.openField ? ', not at 4 tiles' : ''}. Other troops receive no bonus.`);
    if (terrain === 'farmhouse') reasons.push(`Farmhouse at ${coordinate(pos)}: incoming damage −${FARMHOUSE_COVER} per shot. The garrison never breaks.`);
  }
  if (state.actionPoints === 0) reasons.push('No attack orders remain. You can still move unused regiments or deploy reserves.');
  const together = positions.every(p => p.col === positions[0]?.col && p.row === positions[0]?.row);
  const canMove = reserve || (units.length === 1
    ? getValidMoves(state, units[0]!, positions[0]!).length > 0
    : together && units.length > 1 && getValidGroupMoves(state, units, positions[0]!).length > 0);
  const canFire = !reserve && state.actionPoints > 0 && units.some((u, i) => getValidAttacks(state, positions[i]!, u.id).length > 0);
  const first = units[0];
  const summary = reserve ? 'Deploy on your home row. Reinforcements act next turn.' : units.length > 1
    ? `${units.length} regiments · ${units.reduce((sum, u) => sum + u.level, 0)} figures in total. Move a formation or coordinate an assault.`
    : first ? attackRestriction(first, positions[0]!) ?? (first.type === 'infantry'
      ? `${first.square ? `In square: cavalry −${SQUARE_CAVALRY_COVER} per rider, guns +${SQUARE_GUN_POWER} per gun.` : first.hasMoved ? 'Moved this turn.' : 'Move 1 OR fire, or form square against cavalry.'} ${remainingHealth(first)} health.`
      : first.type === 'warriors' ? first.hasMoved ? 'Moved one tile: may still strike. +' + AMBUSH_POWER + ' per figure from woods, −' + OPEN_GROUND_PENALTY + ' from open ground.' : `Strike from the woods: move ${state.weather === 'mud' ? '1' : 'up to 2'}, attack after moving 1. Never pinned by an enemy line.`
      : first.type === 'cavalry' ? first.hasMoved ? 'Moved one tile: charge +6 per rider if both tiles are outside woods and the target is not in a farmhouse.' : state.weather === 'mud' ? 'Move 1 and charge. Avoid square formations.' : 'Exploit openings: move 1 and charge, or move 2 without attacking. Avoid square formations.'
      : state.weather === 'fog' ? `${canister(first) ? CANISTER_POWER : gun(1)} damage per gun at the next tile. 40+ gun damage: survivors fall back after losing one figure.`
      : `Pressure the line: ${canister(first) ? CANISTER_POWER : gun(1)} / ${gun(2)} / ${gun(3)}${state.openField ? ` / ${gun(4)}` : ''} damage per gun at 1 / 2 / 3${state.openField ? ' / 4' : ''} tiles. 40+ gun damage: survivors fall back after losing one figure.`) : '';
  // Matches the Pinned tag on the board for one regiment: it can only move away from the enemy line.
  const pinned = !reserve && first && units.length === 1 && !isNative(first) && mayMove(first) && isEngaged(state, positions[0]!, first.owner) ? 'Pinned: can only move away. ' : '';
  // Guns alone lose, so the last regiment that isn't a gun says so before it is risked, not after.
  const line = first && lineRegiments(state, first.owner);
  const last = line?.length && line.length <= 2 && line.every(u => units.some(v => v.id === u.id)) ? line.length === 1 ? 'Last regiment that isn\'t a gun: if it falls, you lose. ' : 'Your last regiments that aren\'t guns: if they fall, you lose. ' : '';
  if (last) reasons.unshift(`${last}Guns alone can't hold the field: an army left with only guns has lost.`);
  // The weather leads for the troops it hampers, so a gun in fog or a rider in mud says so at once.
  const weather = !reserve && weatherNote(state, units);
  if (weather) reasons.unshift(weather);
  return { title, summary: pinned + last + (weather ? `${weather} ` : '') + summary, reasons, tags: [canMove ? 'Green: move' : 'No movement available', state.actionPoints === 0 ? 'No attack orders left' : canFire ? 'Orange: attack' : 'No target in reach'] };
}

export function assaultFeedback(state: GameState, sources: Position[], target: Position, ids: string[]): Feedback {
  const plan = forecastAttack(state, sources, target, ids);
  const reasons: string[] = ['Combat is deterministic. Every shot deals fixed damage; there are no accuracy or casualty rolls.'];
  const tags: string[] = ['× = figure falls · amber = wounded · ① = hit first'];
  reasons.push(...plan.terrainNotes, ...plan.roleNotes);
  if (plan.bombardment) tags.push('Bombardment');
  if (plan.lineShots) {
    reasons.push(`Musketeers and cavalry start at ${BASE_POWER} damage per figure.`);
    for (const bonus of plan.bonuses) {
      const name = bonus.startsWith('flanking') ? 'Flanking' : bonus.startsWith('combined') ? 'Combined arms' : 'Cavalry charge';
      tags.push(`${name} +${BONUS_VALUES[bonus]}`);
      reasons.push(`${name}: +${BONUS_VALUES[bonus]} damage per ${bonus === 'cavalry-charge' ? 'charging rider on open ground' : 'musketeer or cavalry figure'}${bonus.startsWith('flanking') ? ` from ${plan.attackerSquares.length} attacking tiles` : ''}.`);
    }
    if (plan.defenders.every(u => u.type === 'artillery')) reasons.push('Unescorted guns take +4 damage per attacking musketeer or cavalry figure.');
    if (plan.bonuses.length && plan.pools.some(p => p.type === 'artillery')) reasons.push('Guns ignore these bonuses and use their own range-based damage.');
    reasons.push(`Base musketeer and cavalry damage per figure: ${plan.power} (capped at 36, never below 2), before charge, square, rank and upgrade bonuses. Each regiment's total follows.`);
  }
  for (const pool of plan.pools) reasons.push(`${poolName(pool)}: ${pool.shots} × ${pool.power} = ${pool.shots * pool.power} damage${pool.type === 'artillery' ? ` at range ${pool.distance}` : ''}${pool.modifiers.length ? ` (${pool.modifiers.join(', ')})` : ''}.`);
  reasons.push(`Defence order: musketeers → ${plan.defenders.some(u => u.type === 'warriors') ? 'warriors → ' : ''}cavalry → guns. Within a type, arrival order breaks ties. Damage spills to the next regiment only after the front regiment is destroyed.`);
  for (const [index, unit] of defenceOrder(plan.defenders).entries()) {
    const outcome = plan.unitDamage.find(d => d.unitId === unit.id);
    reasons.push(`${index + 1}. ${unitName(unit)}: ${remainingHealth(unit)} → ${outcome?.remainingHealth ?? remainingHealth(unit)} health; ${outcome?.damage ?? 0} figure${outcome?.damage === 1 ? '' : 's'} lost${outcome?.destroyed ? ' — destroyed' : ''}.`);
  }
  for (const from of sources) for (const unit of getSquare(state, from)?.units.filter(u => ids.includes(u.id)) ?? []) {
    const blocked = attackRestriction(unit, from, target, state);
    if (blocked) reasons.push(`Excluded ${unitName(unit)} at ${coordinate(from)}: ${blocked}`);
  }
  if (state.openField) reasons.push('Open Field: broken regiments are driven straight away from the attacking tile with the most figures, so flank attacks push them sideways. A board edge, the enemy or a full tile behind them corners them.');
  if (plan.shove) reasons.push(plan.shove.to ? `Charge shove: the front regiment holds but is driven back to ${coordinate(plan.shove.to)}.` : 'Charge shove: the front regiment holds, with no room to give ground: it is shaken.');
  if (plan.retreatCount || !plan.corneredCount) reasons.push(plan.retreatCount ? `Fallback: ${plan.retreatCount} regiment${plan.retreatCount === 1 ? '' : 's'} to ${plan.retreats.map(coordinate).join(', ')}, shaken next turn.`
    : 'No fallback: a regiment falls back only after losing two figures (one under bombardment) with room behind it. Elites and farmhouse garrisons always hold.');
  if (plan.corneredCount) reasons.push(`Cornered: ${plan.corneredCount} regiment${plan.corneredCount === 1 ? ' has' : 's have'} no room to fall back, so ${plan.corneredCount === 1 ? 'it loses' : 'each loses'} one more figure.`);
  if (plan.advanceIds.length) reasons.push('The tile is cleared: the adjacent attacking musketeers and cavalry may advance into it this turn.');
  if (plan.returnFireSquare) {
    const hit = plan.returnFire.map(d => { const unit = getSquare(state, plan.returnFireSquare!)?.units.find(u => u.id === d.unitId);
      return unit ? `${unitName(unit)} ${remainingHealth(unit)} → ${d.remainingHealth} health${d.destroyed ? ' (destroyed)' : d.damage ? `, ${d.damage} figure${d.damage === 1 ? '' : 's'} lost` : ''}` : ''; }).filter(Boolean);
    reasons.push(`Return fire: the regiment at the front holds and fires back at ${coordinate(plan.returnFireSquare)}, ${RETURN_FIRE_POWER} damage per figure less cover${state.weather === 'rain' ? ` (musketeers −${RAIN_MUSKET_PENALTY} in rain)` : ''}: ${hit.join('; ')}.`);
  } else if (plan.totalShots) reasons.push(`No return fire: only the front regiment fires back, if it holds its tile unshaken (${RETURN_FIRE_POWER} per figure${state.weather === 'rain' ? `, musketeers −${RAIN_MUSKET_PENALTY} in rain` : ''}), never guns, and only at attackers beside it.`);
  reasons.push('Each figure has 40 health (Veterans 45, Elites 60). Partial wounds carry into later attacks. Excess damage is discarded after every defender on the tile is eliminated.');
  if (losingTrade(plan)) reasons.unshift(`You lose more than you deal: return fire ${plan.returnDamage} damage, yours ${plan.healthDamage}. Attack from more tiles, bring more figures, or use guns two tiles away.`);
  if (!plan.totalShots) reasons.unshift('No selected regiment can attack this target.');
  const enemy = state.currentPlayer === 1 ? 2 : 1, enemyLine = lineRegiments(state, enemy);
  const decided = plan.decides && endingNote(state, plan.decides, [...plan.unitDamage, ...plan.returnFire].filter(d => d.destroyed).map(d => d.unitId));
  if (decided) reasons.unshift(decided);
  else if (enemyLine.length === 1 && getSquare(state, target)?.units.some(u => u.id === enemyLine[0]!.id)) reasons.push(`This is the ${armyName(enemy)}'s last regiment that isn't a gun: destroy it and they have lost.`);
  const orders = ordersLeft(state);
  if (!state.actionPoints) reasons.unshift('No attack orders left this turn.');
  else if (!orders.regular) reasons.unshift(`Uses a reserve order: ${orders.reserve - 1} left for the battle. End the turn instead to save it.`);
  return { title: `Assault on ${coordinate(target)} · 1 attack order`,
    summary: `${plan.decides ? plan.decides === state.currentPlayer ? 'Wins the battle · ' : 'Loses the battle · ' : ''}${plan.healthDamage} damage · ${plan.casualties} figure${plan.casualties === 1 ? '' : 's'} lost · ${[plan.retreatCount && `${plan.retreatCount} fall back`, plan.corneredCount && `${plan.corneredCount} cornered`, plan.shove && (plan.shove.to ? 'shoved' : 'shaken')].filter(Boolean).join(' · ') || 'no fallback'}${
      plan.returnDamage ? ` · return fire ${plan.returnDamage} damage${plan.returnLosses ? `, ${plan.returnLosses} of ours lost` : ''}` : ''}`,
    reasons, tags };
}

/** Why an assault ends the battle: the losing army is wiped out or left with only guns. */
function endingNote(state: GameState, winner: Player, destroyed: string[]): string {
  const loser = winner === 1 ? 2 : 1;
  const left = [...state.grid.flat().flatMap(sq => sq.units), ...getReserve(state, loser)].some(u => u.owner === loser && !destroyed.includes(u.id));
  if (winner !== state.currentPlayer) return 'Loses the battle: return fire would leave you only guns, and guns can\'t hold the field.';
  return `Wins the battle: the ${armyName(loser)} would be ${left ? 'left with only guns, and guns can\'t hold the field' : 'wiped out'}.`;
}

export function blockedMoveFeedback(state: GameState, unit: Unit, from: Position, target: Position): Feedback {
  let reason = 'No legal route there. No regiment can pass through enemies, and riders stop at the enemy line: tiles beside enemy troops other than guns.';
  if (unit.volleyed) reason = 'Fired its Stand to volley in the enemy turn: it sits out this turn.';
  else if (unit.hasMoved || unit.hasAttacked) reason = 'This regiment has already acted. It cannot move again this turn.';
  else if ((getSquare(state, target)?.units.length ?? 0) >= 3) reason = 'That tile is full: at most three regiments fit on a tile.';
  else if (unit.type === 'artillery' && target.row !== from.row) reason = 'Field guns can move only along their home row.';
  else if (isFast(unit) && state.weather === 'mud' && Math.abs(from.col - target.col) + Math.abs(from.row - target.row) > 1) reason = `Mud: ${unitName(unit).toLowerCase()} move only one tile.`;
  else if (Math.abs(from.col - target.col) + Math.abs(from.row - target.row) > (isFast(unit) ? 2 : 1)) reason = `${unitName(unit)} cannot move that far in one turn.`;
  else if (getSquare(state, target)?.terrain === 'farmhouse' && unit.type !== 'infantry') reason = 'Only musketeers can enter a farmhouse.';
  else if (!isNative(unit) && isEngaged(state, from, unit.owner) && isEngaged(state, target, unit.owner)) reason = 'Pinned by the enemy line: you can only withdraw to ground the enemy does not hold, not slide along it.';
  return { title: 'Movement blocked', summary: reason, reasons: [reason, 'Green highlights show legal destinations. Tap the selected regiment again to deselect it.'], tags: [] };
}

export function battleEvent(before: GameState, after: GameState, result?: AttackResult): CombatLogEntry {
  const name = armyName(before.currentPlayer);
  if (result?.overwatch) {
    const oldUnits = before.grid.flat().flatMap(sq => sq.units);
    const details = result.unitDamage.map(d => {
      const unit = oldUnits.find(u => u.id === d.unitId)!;
      const destination = after.grid.flat().find(sq => sq.units.some(u => u.id === d.unitId));
      const driven = destination && coordinate(destination.position) !== coordinate(result.targetSquare);
      return `${unitName(unit)}: ${d.damage} figure${d.damage === 1 ? '' : 's'} lost${d.destroyed ? ' (destroyed)' : driven ? `; broke back to ${coordinate(destination.position)}` : ''}${result.cornered?.includes(d.unitId) ? '; cornered' : ''}`;
    });
    return { turn: before.turnNumber, player: before.currentPlayer, action: `Stand to! ${armyName(before.currentPlayer === 1 ? 2 : 1)} fired at ${coordinate(result.targetSquare)}: ${result.damagePoints} damage`,
      details: details.join(' · ') || 'No damage dealt.' };
  }
  if (result) {
    const oldUnits = before.grid.flat().flatMap(sq => sq.units);
    const details = result.unitDamage.map(d => {
      const unit = oldUnits.find(u => u.id === d.unitId)!;
      const destination = after.grid.flat().find(sq => sq.units.some(u => u.id === d.unitId));
      const retreated = destination && coordinate(destination.position) !== coordinate(result.targetSquare);
      return `${unitName(unit)}: ${remainingHealth(unit)} → ${d.remainingHealth} health; ${d.damage} figure${d.damage === 1 ? '' : 's'} lost${d.destroyed ? ' (destroyed)' : retreated ? `; fell back to ${coordinate(destination.position)}` : ''}${result.cornered?.includes(d.unitId) ? '; cornered with no room to fall back' : ''}`;
    });
    const returned = result.returnFire?.map(d => {
      const unit = oldUnits.find(u => u.id === d.unitId)!;
      return `${unitName(unit)} hit by return fire: ${remainingHealth(unit)} → ${d.remainingHealth} health${d.destroyed ? ' (destroyed)' : d.damage ? `; ${d.damage} figure${d.damage === 1 ? '' : 's'} lost` : ''}`;
    }) ?? [];
    const shoved = result.shove && oldUnits.find(u => u.id === result.shove!.unitId);
    const shove = shoved ? [`${unitName(shoved)} ${result.shove!.to ? `shoved back to ${coordinate(result.shove!.to)}` : 'shaken, with no room to give ground'}`] : [];
    return { turn: before.turnNumber, player: before.currentPlayer, action: `${name} attacked ${coordinate(result.targetSquare)}: ${result.damagePoints} damage`, details: [...details, ...shove, ...returned].join(' · ') || 'No damage dealt.' };
  }
  const formed = after.grid.flat().find(sq => sq.units.some(u => u.square && !before.grid.flat().some(old => old.units.some(v => v.id === u.id && v.square))));
  if (formed && after.actionPoints < before.actionPoints) return { turn: before.turnNumber, player: before.currentPlayer,
    action: `${name} formed square at ${coordinate(formed.position)}`,
    details: `Cavalry deal ${SQUARE_CAVALRY_COVER} less damage per rider against it; guns deal ${SQUARE_GUN_POWER} more per gun. Marching off breaks it. 1 attack order spent.` };
  const alert = after.grid.flat().find(sq => sq.units.some(u => u.alert && !before.grid.flat().some(old => old.units.some(v => v.id === u.id && v.alert))));
  if (alert && after.actionPoints < before.actionPoints) return { turn: before.turnNumber, player: before.currentPlayer,
    action: `${name} stood to at ${coordinate(alert.position)}`,
    details: `Ambush set: in the enemy turn they fire first at any enemy that steps onto a dashed tile next to them, ${standToPower(before)} per figure, less cover. 1 attack order spent.` };
  const moved = after.grid.flat().flatMap(sq => sq.units.map(u => ({ unit: u, position: sq.position }))).filter(({ unit, position }) => {
    const source = before.grid.flat().find(sq => sq.units.some(u => u.id === unit.id));
    return !source || coordinate(source.position) !== coordinate(position);
  });
  return { turn: before.turnNumber, player: before.currentPlayer, action: `${name} maneuvered`,
    details: moved.map(({ unit, position }) => `${unitName(unit)} to ${coordinate(position)}${isFast(unit) && unit.movedSquares === 1 && !unit.hasAttacked ? unit.type === 'cavalry' ? ' (charge ready)' : ' (can still strike)' : ' (cannot attack this turn)'}`).join(' · ') + '. No attack orders spent.' };
}
