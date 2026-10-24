import { attackSquare, checkWinCondition, confirmHandoff, deployUnit, endTurn, formSquare, moveUnit, moveUnits, previewAttack, standTo, standToRegiments } from './actions';
import { boardCols, boardRows, getHomeRow, getReserve, getSquare } from './game-state';
import { getValidGroupMoves, getValidMoves } from './rules';
import type { AttackResult, GameState, Player, Position, Unit } from './types';
import { DEFAULT_AP, GRID_COLS, GRID_ROWS, MAX_EXTRA_ORDERS, OPENING_BARRAGE_ORDERS, OPENING_TURNS, MAX_RESERVE_ORDERS, OPEN_FIELD_COLS, OPEN_FIELD_ROWS, RULES_VERSION } from './types';
import { figureHp } from './combat';
import { HAND_SIZE, cardsFingerprint, playCard, playedCard, validCards } from './cards';

export type BattleCommand =
  | { type: 'move'; ids: string[]; from: Position; to: Position }
  | { type: 'deploy'; id: string; to: Position }
  | { type: 'attack'; ids: string[]; target: Position }
  | { type: 'square'; at: Position }
  /** Open Field only: the regiments `ids` at `at` stand to. */
  | { type: 'standTo'; at: Position; ids: string[] }
  /** Command Cards only: play the card in hand slot `slot`, on a regiment or a tile if it needs one. */
  | { type: 'card'; slot: number; id?: string; at?: Position }
  | { type: 'endTurn' | 'continue' | 'concede' };
export interface CommandEnvelope {
  sequence: number;
  player: Player;
  turn: number;
  before: string;
  command: BattleCommand;
}
/** Version 2 records the RULES_VERSION it was played under; version 1 files predate it (rules 1). */
export interface BattleReplay { version: 2; rules: number; initial: GameState; commands: CommandEnvelope[]; final: string }

/** Why a battle recorded under `rules` can't be continued or replayed here, or null if it can. */
export function rulesMismatch(rules: unknown, what = 'battle'): string | null {
  if (rules === RULES_VERSION) return null;
  return Number.isInteger(rules) && Number(rules) > RULES_VERSION
    ? `This ${what} was made with a newer version of the game. Reload the page or update the app to open it.`
    : `This ${what} was made with an older version of the game and can't be ${what === 'replay' ? 'played back' : 'continued'}.`;
}

const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const integer = (value: unknown, min: number, max: number): value is number => Number.isInteger(value) && Number(value) >= min && Number(value) <= max;
/** The board's size: classic, or the Open Field's. */
type Dimensions = { cols: number; rows: number };
const CLASSIC: Dimensions = { cols: GRID_COLS, rows: GRID_ROWS };
const dimensions = (state: GameState): Dimensions => ({ cols: boardCols(state), rows: boardRows(state) });
const position = (value: unknown, board: Dimensions = CLASSIC): value is Position => object(value)
  && integer(value.col, 0, board.cols - 1) && integer(value.row, 0, board.rows - 1);
const ids = (value: unknown): value is string[] => Array.isArray(value) && value.length > 0 && value.length <= 36
  && value.every(id => typeof id === 'string' && id.length > 0 && id.length <= 100) && new Set(value).size === value.length;
function validCommand(value: unknown, board: Dimensions): value is BattleCommand {
  if (!object(value)) return false;
  const at = (v: unknown) => position(v, board);
  switch (value.type) {
    case 'move': return ids(value.ids) && at(value.from) && at(value.to);
    case 'deploy': return typeof value.id === 'string' && value.id.length > 0 && value.id.length <= 100 && at(value.to);
    case 'attack': return ids(value.ids) && at(value.target);
    case 'square': return at(value.at);
    case 'standTo': return at(value.at) && ids(value.ids);
    case 'card': return integer(value.slot, 0, HAND_SIZE - 1) && (value.id === undefined || (typeof value.id === 'string' && value.id.length > 0 && value.id.length <= 100))
      && (value.at === undefined || at(value.at));
    case 'endTurn': case 'continue': case 'concede': return true;
    default: return false;
  }
}

/** Canonical rules state: selections and presentation logs cannot desynchronize a match. */
export function stateFingerprint(state: GameState): string {
  const unit = (u: Unit) => [u.id, u.type, u.owner, u.level, u.wounds ?? 0, u.hasMoved, u.hasAttacked, u.movedSquares,
    ...(u.experience !== undefined || u.maxLevel !== undefined || u.powerBonus !== undefined
      ? [u.experience ?? 0, u.maxLevel ?? u.level, u.powerBonus ?? 0] : []),
    // Appended only when set, so fingerprints of earlier battles are unchanged.
    ...(u.shaken ? ['shaken'] : []), ...(u.advance ? [['advance', u.advance.col, u.advance.row]] : []), ...(u.square ? ['square'] : []),
    ...(u.alert ? ['alert'] : []), ...(u.shakenNext ? ['shaken-next'] : []), ...(u.volleyed ? ['volleyed'] : [])];
  // Extra orders are appended only when present, so fingerprints of ordinary battles are unchanged.
  const extra = state.extraOrders ? [[state.extraOrders[1] ?? 0, state.extraOrders[2] ?? 0]] : [];
  const opening = state.openingOrders ? [['opening', state.openingOrders[1] ?? 0, state.openingOrders[2] ?? 0]] : [];
  const canister = state.canister?.length ? [['canister', ...[...state.canister].sort()]] : [];
  const reserve = state.reserveOrders ? [['reserve', state.reserveOrders[1] ?? 0, state.reserveOrders[2] ?? 0]] : [];
  const data = JSON.stringify([state.currentPlayer, state.turnNumber, state.phase, state.actionPoints, state.maxActionPoints, state.winner, ...extra,
    ...opening, ...canister, ...reserve, ...(state.holdTurns !== undefined ? [['hold', state.holdTurns]] : []),
    // Command Cards are appended only when present, so fingerprints of ordinary battles are unchanged.
    ...(state.cards ? [cardsFingerprint(state.cards)] : []), ...(state.openField ? ['open-field'] : []),
    state.grid.map(row => row.map(sq => [sq.position.col, sq.position.row, sq.terrain ?? 'plain', sq.units.map(unit)])),
    state.p1Reserve.map(unit), state.p2Reserve.map(unit)]);
  let hash = 2166136261;
  for (let i = 0; i < data.length; i++) hash = Math.imul(hash ^ data.charCodeAt(i), 16777619);
  return (hash >>> 0).toString(16).padStart(8, '0');
}

export function commandEnvelope(state: GameState, sequence: number, command: BattleCommand): CommandEnvelope {
  return { sequence, player: state.currentPlayer, turn: state.turnNumber, before: stateFingerprint(state), command };
}

/** Transport-independent authority boundary. A server must bind player to its authenticated session. */
export function applyBattleCommand(state: GameState, value: unknown, expectedSequence: number): { state: GameState; attackResult?: AttackResult } {
  if (!object(value) || !integer(value.sequence, 0, Number.MAX_SAFE_INTEGER) || value.sequence !== expectedSequence
      || value.player !== state.currentPlayer || value.turn !== state.turnNumber || value.before !== stateFingerprint(state)
      || !validCommand(value.command, dimensions(state))) throw new Error('Invalid, stale, or out-of-turn command');
  const command = value.command;
  if (command.type === 'continue') {
    if (state.phase !== 'handoff') throw new Error('No turn handoff pending');
    return { state: confirmHandoff(state) };
  }
  if (state.phase !== 'playing' || state.winner) throw new Error('Battle is not accepting orders');
  let next = state, attackResult: AttackResult | undefined;
  switch (command.type) {
    case 'move': {
      const units = getSquare(state, command.from)!.units;
      if (!command.ids.every(id => units.some(u => u.id === id && u.owner === state.currentPlayer))) throw new Error('Not your formation');
      next = command.ids.length === 1 ? moveUnit(state, command.ids[0]!, command.from, command.to)
        : moveUnits(state, command.ids, command.from, command.to);
      break;
    }
    case 'deploy': next = deployUnit(state, command.id, command.to); break;
    case 'attack': {
      const sources = state.grid.flat().filter(sq => sq.units.some(u => command.ids.includes(u.id))).map(sq => sq.position);
      const plan = previewAttack(state, sources, command.target, command.ids);
      if (state.actionPoints <= 0 || plan.pools.length !== command.ids.length) throw new Error('Attack includes unavailable regiments');
      const result = attackSquare(state, sources, command.target, command.ids);
      next = result.state; attackResult = result.attackResult;
      break;
    }
    case 'square': next = formSquare(state, command.at); break;
    case 'standTo':
      if (standToRegiments(state, command.at, command.ids).length !== command.ids.length) throw new Error('Those regiments cannot stand to');
      next = standTo(state, command.at, command.ids); break;
    case 'card': next = playCard(state, command.slot, { ...command.id !== undefined ? { id: command.id } : {}, ...command.at ? { at: command.at } : {} }); break;
    case 'endTurn': next = endTurn(state); break;
    case 'concede': next = { ...state, phase: 'game-over', winner: state.currentPlayer === 1 ? 2 : 1 }; break;
  }
  if (next === state) throw new Error('Illegal order');
  const winner = next.winner ?? checkWinCondition(next);
  if (winner) next = { ...next, phase: 'game-over', winner };
  return { state: next, attackResult };
}

const validPerPlayer = (value: unknown, max: number) => value === undefined || (object(value)
  && Object.keys(value).every(key => key === '1' || key === '2') && [value[1], value[2]].every(n => n === undefined || integer(n, 0, max)));

/** Each army has DEFAULT_AP orders plus up to MAX_EXTRA_ORDERS from Horde upgrades,
 *  up to OPENING_BARRAGE_ORDERS more on each of its first OPENING_TURNS turns, and any reserve it has left. */
function validOrders(value: Record<string, unknown>): boolean {
  const extra = value.extraOrders as Record<string, number> | undefined, opening = value.openingOrders as Record<string, number> | undefined;
  const reserve = value.reserveOrders as Record<string, number> | undefined;
  if (!validPerPlayer(extra, MAX_EXTRA_ORDERS) || !validPerPlayer(opening, OPENING_BARRAGE_ORDERS) || !validPerPlayer(reserve, MAX_RESERVE_ORDERS)) return false;
  if (value.canister !== undefined && (!Array.isArray(value.canister) || value.canister.length > 2
      || value.canister.some(player => player !== 1 && player !== 2))) return false;
  const player = value.currentPlayer as Player;
  const max = DEFAULT_AP + Number(extra?.[player] ?? 0) + (Number(value.turnNumber) <= OPENING_TURNS ? Number(opening?.[player] ?? 0) : 0)
    + Number(reserve?.[player] ?? 0);
  // An Extra Orders card played this turn adds one order above the usual number.
  const card = value.cards !== undefined && playedCard(value as unknown as GameState) === 'orders' ? 1 : 0;
  return value.maxActionPoints === max && integer(value.actionPoints, 0, max + card);
}

function validSnapshot(value: unknown): value is GameState {
  const board: Dimensions = object(value) && value.openField === true ? { cols: OPEN_FIELD_COLS, rows: OPEN_FIELD_ROWS } : CLASSIC;
  if (!object(value) || (value.currentPlayer !== 1 && value.currentPlayer !== 2) || !integer(value.turnNumber, 1, 100000)
      || (value.holdTurns !== undefined && !integer(value.holdTurns, 1, 100))
      || (value.openField !== undefined && value.openField !== true)
      || (value.cards !== undefined && !validCards(value.cards, board))
      || !validOrders(value) || value.phase !== 'playing' || value.winner !== null
      || !Array.isArray(value.grid) || value.grid.length !== board.rows || !Array.isArray(value.p1Reserve) || !Array.isArray(value.p2Reserve)) return false;
  const seen = new Set<string>();
  const units = (list: unknown, owner?: number): boolean => Array.isArray(list) && list.length <= 36 && list.every(u => {
    if (!object(u) || typeof u.id !== 'string' || !u.id.length || u.id.length > 100 || seen.has(u.id)
        || (typeof u.type !== 'string' || !['infantry', 'cavalry', 'artillery', 'warriors'].includes(u.type)) || (u.owner !== 1 && u.owner !== 2)
        || (owner && u.owner !== owner) || !integer(u.level, 1, 5) || !integer(u.wounds ?? 0, 0, figureHp(u as unknown as Unit) - 1)
        || (u.experience !== undefined && !integer(u.experience, 0, Number.MAX_SAFE_INTEGER))
        || (u.maxLevel !== undefined && !integer(u.maxLevel, Number(u.level), 5))
        || (u.powerBonus !== undefined && !integer(u.powerBonus, 0, Number.MAX_SAFE_INTEGER))
        || typeof u.hasMoved !== 'boolean' || typeof u.hasAttacked !== 'boolean' || !integer(u.movedSquares, 0, 2)
        || (u.shaken !== undefined && typeof u.shaken !== 'boolean') || (u.advance !== undefined && !position(u.advance, board))
        || (u.square !== undefined && (typeof u.square !== 'boolean' || u.type !== 'infantry'))
        || (u.alert !== undefined && (u.alert !== true || u.type !== 'infantry' || board === CLASSIC))
        || (u.shakenNext !== undefined && (u.shakenNext !== true || u.shaken !== true || board === CLASSIC))
        || (u.volleyed !== undefined && (u.volleyed !== true || u.type !== 'infantry' || board === CLASSIC))) return false;
    seen.add(u.id); return true;
  });
  return value.grid.every((row, r) => Array.isArray(row) && row.length === board.cols && row.every((sq, c) => object(sq)
    && position(sq.position, board) && sq.position.row === r && sq.position.col === c
    && (sq.terrain === undefined || (typeof sq.terrain === 'string' && ['plain', 'woods', 'hill', 'farmhouse'].includes(sq.terrain)))
    && Array.isArray(sq.units) && sq.units.length <= 3 && units(sq.units)
    && new Set(sq.units.map(u => u.owner)).size <= 1
    // An advance is only ever offered to the mover's line troops, into an adjacent square.
    && sq.units.every(u => !u.advance || (u.owner === value.currentPlayer && u.type !== 'artillery'
      && Math.abs(u.advance.col - c) + Math.abs(u.advance.row - r) === 1)))) && units(value.p1Reserve, 1) && units(value.p2Reserve, 2);
}

/** Replays are validated from the initial snapshot; no client-supplied outcome is trusted. */
export function replayBattle(value: unknown): GameState[] {
  // Version 1 files predate the rules field and were made under rules 1.
  const mismatch = object(value) && (value.version === 1 || (value.version === 2 && Number.isInteger(value.rules)))
    && rulesMismatch(value.version === 1 ? 1 : value.rules, 'replay');
  if (mismatch) throw new Error(mismatch);
  if (!object(value) || (value.version !== 1 && !(value.version === 2 && Number.isInteger(value.rules))) || !validSnapshot(value.initial) || !Array.isArray(value.commands)
      || value.commands.length > 10000 || typeof value.final !== 'string') throw new Error('Invalid replay');
  const initial = structuredClone({ ...value.initial, selectedSquare: null, combatLog: [] });
  if (checkWinCondition(initial)) throw new Error('Replay starts after the battle ended');
  const frames: GameState[] = [initial];
  for (const [sequence, command] of value.commands.entries()) frames.push(applyBattleCommand(frames.at(-1)!, command, sequence).state);
  if (stateFingerprint(frames.at(-1)!) !== value.final) throw new Error('Replay outcome does not match');
  return frames;
}

/** Open Field, while enemy musketeers stand to: the one move or deploy that leads from `before` to `after`, if any. */
function arrivalCommand(before: GameState, after: GameState): BattleCommand | null {
  if (!before.openField || !before.grid.flat().some(sq => sq.units.some(u => u.alert && u.owner !== before.currentPlayer))) return null;
  const goal = stateFingerprint(after);
  const player = before.currentPlayer;
  // As applyBattleCommand does: a volley may end the battle, and the live board then shows it decided.
  const reaches = (next: GameState) => {
    const winner = next.winner ?? checkWinCondition(next);
    return stateFingerprint(winner ? { ...next, phase: 'game-over', winner } : next) === goal;
  };
  for (const sq of before.grid.flat()) {
    const own = sq.units.filter(u => u.owner === player);
    for (const unit of own) for (const to of getValidMoves(before, unit, sq.position)) {
      if (reaches(moveUnit(before, unit.id, sq.position, to))) return { type: 'move', ids: [unit.id], from: sq.position, to };
    }
    // Formations: every group of two or more of the tile's regiments, in the tile's order.
    for (let mask = 1; mask < 1 << own.length; mask++) {
      const group = own.filter((_, i) => mask & (1 << i));
      if (group.length < 2) continue;
      for (const to of getValidGroupMoves(before, group, sq.position)) {
        const ids = group.map(u => u.id);
        if (reaches(moveUnits(before, ids, sq.position, to))) return { type: 'move', ids, from: sq.position, to };
      }
    }
  }
  for (const unit of getReserve(before, player)) for (let col = 0; col < boardCols(before); col++) {
    const to = { col, row: getHomeRow(player, before) };
    if (reaches(deployUnit(before, unit.id, to))) return { type: 'deploy', id: unit.id, to };
  }
  return null;
}

/** Record actual play and verify every transition through the same command authority. */
export class BattleRecording {
  private initial: GameState | null = null;
  private commands: CommandEnvelope[] = [];
  private fingerprints: string[] = [];
  get hasCommands(): boolean { return this.commands.length > 0; }
  get commandCount(): number { return this.commands.length; }
  /** Orders recorded since `start`, e.g. the current turn's for online submission. */
  commandsFrom(start: number): BattleCommand[] { return structuredClone(this.commands.slice(start).map(e => e.command)); }
  reset(): void { this.initial = null; this.commands = []; this.fingerprints = []; }
  rewind(state: GameState): void {
    const index = this.fingerprints.lastIndexOf(stateFingerprint(state));
    if (index < 0) { this.reset(); return; }
    this.commands.length = index; this.fingerprints.length = index + 1;
  }
  capture(before: GameState, after: GameState, attack?: AttackResult): void {
    if (!['playing', 'handoff'].includes(before.phase) || stateFingerprint(before) === stateFingerprint(after)) return;
    if (!this.initial) {
      if (before.phase !== 'playing') return;
      this.initial = structuredClone({ ...before, selectedSquare: null, combatLog: [] });
      this.fingerprints = [stateFingerprint(before)];
    }
    let command: BattleCommand;
    // Open Field: a move or deploy may set off a Stand to volley, which can kill or drive back the regiments that
    // moved, so their order is found by trying each one rather than read from where they ended up.
    const volley = !attack && before.phase === 'playing' && before.currentPlayer === after.currentPlayer && arrivalCommand(before, after);
    if (volley) command = volley;
    else if (attack) command = { type: 'attack', ids: attack.attackerIds, target: attack.targetSquare };
    else if (before.phase === 'handoff') command = { type: 'continue' };
    else if (before.currentPlayer !== after.currentPlayer) command = { type: 'endTurn' };
    else if (after.cards?.played && !before.cards?.played) {
      const { slot, id, at } = after.cards.played;
      command = { type: 'card', slot, ...id !== undefined ? { id } : {}, ...at ? { at } : {} };
    } else {
      const moved = after.grid.flat().flatMap(sq => sq.units.map(unit => ({ unit, to: sq.position,
        from: before.grid.flat().find(old => old.units.some(u => u.id === unit.id))?.position })))
        .filter(p => !p.from || p.from.col !== p.to.col || p.from.row !== p.to.row);
      const first = moved[0];
      const formation = moved.length > 1 && first?.from && moved.every(p => p.from && p.from.col === first.from!.col && p.from.row === first.from!.row)
        && stateFingerprint(moveUnits(before, moved.map(p => p.unit.id), first.from, first.to)) === stateFingerprint(after);
      if (moved.length > 1 && (moved.every(p => !p.from) || moved.some(p => p.unit.type === 'artillery') || !formation)) {
        // Several reinforcements deployed at once replay as one deploy command each. Formations with
        // guns replay as one move each too, so referees from before gun formations still accept them.
        // So do regiments that moved together from several tiles, or that could not march as one formation.
        const last = moved.reduce((step, p) => {
          const next = p.from ? moveUnit(step, p.unit.id, p.from, p.to) : deployUnit(step, p.unit.id, p.to);
          this.capture(step, next);
          return next;
        }, before);
        if (stateFingerprint(last) !== stateFingerprint(after)) throw new Error('Command outcome differs from live battle');
        return;
      }
      if (first) command = first.from ? { type: 'move', ids: moved.map(p => p.unit.id), from: first.from, to: first.to }
        : { type: 'deploy', id: first.unit.id, to: first.to };
      else if (after.phase === 'game-over') command = { type: 'concede' };
      else if (after.actionPoints < before.actionPoints) {
        const formed = after.grid.flat().find(sq => sq.units.some(u => u.square && !before.grid.flat().some(old => old.units.some(v => v.id === u.id && v.square))));
        const alert = after.grid.flat().find(sq => sq.units.some(u => u.alert && !before.grid.flat().some(old => old.units.some(v => v.id === u.id && v.alert))));
        if (formed) command = { type: 'square', at: formed.position };
        else if (alert) command = { type: 'standTo', at: alert.position, ids: alert.units.filter(u => u.alert && !before.grid.flat().some(old => old.units.some(v => v.id === u.id && v.alert))).map(u => u.id) };
        else throw new Error('Unrecognized battle transition');
      }
      else throw new Error('Unrecognized battle transition');
    }
    const envelope = commandEnvelope(before, this.commands.length, command);
    if (this.fingerprints.at(-1) !== envelope.before) throw new Error('Unrecorded battle transition');
    const resolved = applyBattleCommand(before, envelope, this.commands.length).state;
    if (stateFingerprint(resolved) !== stateFingerprint(after)) throw new Error('Command outcome differs from live battle');
    this.commands.push(envelope); this.fingerprints.push(stateFingerprint(after));
  }
  /** Carries on recording a battle resumed from `replay`; `frames` are its states from replayBattle. */
  restore(replay: BattleReplay, frames: readonly GameState[]): void {
    this.initial = replay.commands.length ? structuredClone(frames[0]!) : null;
    this.commands = structuredClone(replay.commands);
    this.fingerprints = this.initial ? frames.map(stateFingerprint) : [];
  }
  export(): BattleReplay | null {
    if (!this.initial) return null;
    return structuredClone({ version: 2, rules: RULES_VERSION, initial: this.initial, commands: this.commands, final: this.fingerprints.at(-1)! });
  }
}
