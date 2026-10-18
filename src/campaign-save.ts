import { CAMPAIGN_BATTLES, type CampaignRun } from './campaign';
import { validArmy } from './horde-save';
import { reserveUnitIds } from './game-state';
import type { AIDifficulty } from './ai';
import { DIFFICULTIES } from './settings';

/** Saved between battles: the army about to march into battle `run.battle`, never a partly played battle. */
export interface CampaignSave {
  readonly version: 1;
  readonly run: CampaignRun;
  readonly difficulty: AIDifficulty;
  /** Short lines about the last victory, shown again on the campaign map. */
  readonly report: string[];
}

type StorageAccess = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
const KEY = 'ib-campaign-save';
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const integer = (v: unknown, min: number, max: number) => Number.isSafeInteger(v) && Number(v) >= min && Number(v) <= max;

function valid(value: unknown): value is CampaignSave {
  if (!object(value) || value.version !== 1 || !DIFFICULTIES.includes(value.difficulty as AIDifficulty)
      || !Array.isArray(value.report) || !value.report.every(line => typeof line === 'string')) return false;
  const run = value.run;
  return object(run) && integer(run.battle, 0, CAMPAIGN_BATTLES.length) && integer(run.lost, 0, 500) && validArmy(run.army);
}

export function loadCampaignSave(storage?: StorageAccess): CampaignSave | null {
  try {
    const value: unknown = JSON.parse((storage ?? localStorage).getItem(KEY) ?? 'null');
    if (!valid(value)) return null;
    reserveUnitIds(value.run.army);
    return value;
  } catch { return null; }
}

/** Failure leaves the in-memory campaign playable; callers show that it could not be saved. */
export function writeCampaignSave(save: CampaignSave | null, storage?: StorageAccess): boolean {
  try {
    const target = storage ?? localStorage;
    if (save) target.setItem(KEY, JSON.stringify(save));
    else target.removeItem(KEY);
    return true;
  } catch { return false; }
}
