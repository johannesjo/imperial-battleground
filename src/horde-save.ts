import { HORDE_ARMIES, HORDE_COMMANDERS, HORDE_MARSHALS, HORDE_FINAL_WAVE, HORDE_REWARDS, MAX_GLORY, type HordeRun } from './horde';
import { validHighlight } from './battle-save';
import type { AssaultHighlight } from './battle-summary';
import type { BattleReplay } from './commands';
import { figureHp } from './combat';
import { reserveUnitIds } from './game-state';
import type { AIDifficulty } from './ai';
import { DIFFICULTIES } from './settings';
import { validStats } from './horde-stats';
import { GRID_COLS, GRID_ROWS, OPEN_FIELD_COLS, OPEN_FIELD_ROWS, RULES_VERSION, WEATHERS, type Unit } from './types';

/** A Horde battle in progress, resumed where it was left so leaving it is never a retry. It lives in the Horde
 *  save, never in the Solo battle save. */
export interface HordeBattleSave {
  readonly replay: BattleReplay;
  readonly strongest: AssaultHighlight | null;
  readonly bestBlue: AssaultHighlight | null;
}

/** A checkpoint holds the army as the wave opened; once its armies meet, the battle in progress too. */
export interface HordeSave {
  readonly version: 1;
  readonly run: HordeRun;
  readonly stage: 'battle' | 'reward' | 'route';
  readonly dailyDay: string | null;
  readonly boardRun: boolean;
  readonly difficulty: AIDifficulty;
  /** Saves from before Horde battles were resumed in place: the armies had met. Such a battle starts again once. */
  readonly begun?: boolean;
  /** The battle stage's battle in progress, once the armies have met. */
  readonly battle?: HordeBattleSave;
  readonly report: string[];
  readonly summary: string;
}

type StorageAccess = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
const key = (daily: boolean) => daily ? 'ib-daily-save' : 'ib-horde-save';
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const number = (v: unknown, min: number, max: number) => Number.isSafeInteger(v) && Number(v) >= min && Number(v) <= max;
const member = (v: unknown, values: object) => typeof v === 'string' && Object.hasOwn(values, v);

/** Reject damaged/incompatible storage before it can reach army or route rendering. */
function valid(value: unknown, daily: boolean): value is HordeSave {
  if (!object(value) || value.version !== 1 || !['battle', 'reward', 'route'].includes(String(value.stage))
      || !DIFFICULTIES.includes(value.difficulty as AIDifficulty) || typeof value.boardRun !== 'boolean'
      || (daily ? typeof value.dailyDay !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value.dailyDay) : value.dailyDay !== null || value.boardRun)
      || (value.begun !== undefined && value.begun !== true)
      || (value.battle !== undefined && value.stage !== 'battle')
      || !Array.isArray(value.report) || !value.report.every(line => typeof line === 'string') || typeof value.summary !== 'string') return false;
  const run = value.run;
  if (!object(run) || !number(run.wave, 1, HORDE_FINAL_WAVE) || !member(run.commander, HORDE_COMMANDERS)
      || !number(run.seed, 0, 0xffffffff) || (run.lost !== undefined && !number(run.lost, 0, 500))
      || !Array.isArray(run.marshals) || run.marshals.length !== 2 || !run.marshals.every(id => member(id, HORDE_MARSHALS))
      || (run.glory !== undefined && !number(run.glory, 0, MAX_GLORY))
      || (run.openField !== undefined && typeof run.openField !== 'boolean')
      || (run.retries !== undefined && !number(run.retries, 0, 1000))
      // Daily runs are the same for everyone: no glory modifiers and the classic field.
      || (daily && (!!run.glory || !!run.openField))) return false;
  const [rows, cols] = run.openField ? [OPEN_FIELD_ROWS, OPEN_FIELD_COLS] : [GRID_ROWS, GRID_COLS];
  const buffs = run.buffs, plan = run.plan;
  if (!object(buffs) || !object(buffs.power) || !['infantry', 'cavalry', 'artillery'].every(t => number((buffs.power as Record<string, unknown>)[t], 0, 100))
      || !number(buffs.figures, 0, 3) || (buffs.orders !== undefined && !number(buffs.orders, 0, 2))
      || !['guard', 'barrage', 'canister'].every(k => buffs[k] === undefined || typeof buffs[k] === 'boolean')
      || !object(plan) || !member(plan.army, HORDE_ARMIES) || (plan.forced !== undefined && typeof plan.forced !== 'boolean')
      || (plan.objective !== undefined && plan.objective !== 'hold')
      || (plan.reward !== undefined && !(HORDE_REWARDS as readonly unknown[]).includes(plan.reward))
      || (plan.weather !== undefined && !(WEATHERS as readonly unknown[]).includes(plan.weather))
      || !Array.isArray(plan.terrain) || plan.terrain.length !== rows || !plan.terrain.every(row => Array.isArray(row) && row.length === cols
        && row.every(t => ['plain', 'woods', 'hill', 'farmhouse'].includes(t)))) return false;
  return validArmy(run.army);
}

/** The replay itself is checked by replaying it when the battle resumes. */
function validBattle(battle: unknown): battle is HordeBattleSave {
  return object(battle) && object(battle.replay) && battle.replay.version === 2 && battle.replay.rules === RULES_VERSION
    && validHighlight(battle.strongest) && validHighlight(battle.bestBlue);
}

/** A saved blue army: 1–24 distinct, well-formed regiments. Shared with campaign saves. */
export function validArmy(army: unknown): army is HordeRun['army'] {
  const ids = new Set<string>();
  return Array.isArray(army) && army.length > 0 && army.length <= 24 && army.every(u => {
    if (!object(u) || typeof u.id !== 'string' || !u.id.length || u.id.length > 100 || ids.has(u.id) || u.owner !== 1
        || !['infantry', 'cavalry', 'artillery', 'warriors'].includes(String(u.type)) || !number(u.level, 1, 5)
        || !number(u.maxLevel, Number(u.level), 5) || !number(u.experience, 0, 100) || !number(u.powerBonus, 0, 100)
        || typeof u.hasMoved !== 'boolean' || typeof u.hasAttacked !== 'boolean' || !number(u.movedSquares, 0, 2)
        || (u.wounds !== undefined && !number(u.wounds, 0, figureHp(u as unknown as Unit) - 1))) return false;
    ids.add(u.id); return true;
  });
}

export function loadHordeSave(daily: boolean, storage?: StorageAccess): HordeSave | null {
  try {
    const value: unknown = JSON.parse((storage ?? localStorage).getItem(key(daily)) ?? 'null');
    // Damaged tallies are dropped rather than costing the run.
    if (object(value) && object(value.run) && value.run.stats !== undefined && !validStats(value.run.stats)) delete value.run.stats;
    // Command Cards were removed: runs saved with them carry on without.
    if (object(value) && object(value.run)) delete value.run.cards;
    // A battle that can't be resumed (saved under other rules, or damaged) is fought from the wave's start; the run stays.
    if (object(value) && value.battle !== undefined && (value.stage !== 'battle' || !validBattle(value.battle))) delete value.battle;
    if (!valid(value, daily)) return null;
    reserveUnitIds(value.run.army);
    return value;
  } catch { return null; }
}

/** Failure leaves the in-memory run playable; callers show that it could not be saved. */
export function writeHordeSave(daily: boolean, save: HordeSave | null, storage?: StorageAccess): boolean {
  try {
    const target = storage ?? localStorage;
    if (save) target.setItem(key(daily), JSON.stringify(save));
    else target.removeItem(key(daily));
    return true;
  } catch { return false; }
}
