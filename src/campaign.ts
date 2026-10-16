// Campaign: five fixed, linked battles. The surviving blue army, its veterans and its losses carry
// from one battle to the next. Built from existing rules only: Horde armies, terrain and the hold objective.
import { createDeploymentState } from './deployment';
import { withTerrain, type TerrainMap } from './terrain';
import { createUnit } from './game-state';
import { carryOverSurvivors, rested, troopRank } from './horde';
import { ELITE_XP, VETERAN_XP, type GameState, type Unit, type UnitType } from './types';

export type CampaignObjective = 'capture' | 'hold';

export interface CampaignRegiment { readonly type: UnitType; readonly level: number; readonly xp?: number }

export interface CampaignBattle {
  readonly id: string;
  readonly title: string;
  /** One or two short lines of story, shown on the campaign map. */
  readonly story: string;
  /** 'capture': take the enemy flag or rout its army. 'hold': also wins by defending B1 for holdTurns enemy turns. */
  readonly objective: CampaignObjective;
  readonly holdTurns?: number;
  readonly terrain: TerrainMap;
  readonly enemy: readonly CampaignRegiment[];
  /** Experience for each deployed survivor of a victory. */
  readonly experience: number;
  /** Regiments joining blue after a victory. */
  readonly reinforcements: readonly UnitType[];
}

export const CAMPAIGN_TITLE = 'The Valmont Road';

const r = (type: UnitType, level: number, xp?: number): CampaignRegiment => ({ type, level, ...xp ? { xp } : {} });

/** Terrain rows run from blue's home row (0) to red's (3). Hills sit only on home rows, farmhouses only in the midfield. */
export const CAMPAIGN_BATTLES: readonly CampaignBattle[] = [
  { id: 'bridge', title: 'The Bridge at Varenne', objective: 'capture',
    story: 'A red outpost bars the river crossing. Clear it and the road is open.',
    terrain: [['plain', 'plain', 'plain'], ['plain', 'plain', 'woods'], ['woods', 'plain', 'plain'], ['plain', 'plain', 'hill']],
    enemy: [r('infantry', 2), r('infantry', 2), r('cavalry', 2)],
    experience: 1, reinforcements: ['infantry'] },
  { id: 'mill', title: 'Mill Farm', objective: 'hold', holdTurns: 4,
    story: 'Red\'s main column is on us. Hold our flag until the guns come up.',
    terrain: [['hill', 'plain', 'plain'], ['woods', 'farmhouse', 'plain'], ['plain', 'plain', 'woods'], ['plain', 'plain', 'plain']],
    enemy: [r('infantry', 3), r('infantry', 2), r('cavalry', 2), r('cavalry', 2), r('artillery', 2)],
    experience: 1, reinforcements: ['artillery'] },
  { id: 'forest', title: 'The Forest Road', objective: 'capture',
    story: 'Count Orsini\'s riders lurk in the trees. Break them before they reach our guns.',
    terrain: [['plain', 'plain', 'hill'], ['woods', 'plain', 'woods'], ['woods', 'plain', 'woods'], ['plain', 'plain', 'plain']],
    enemy: [r('cavalry', 3), r('cavalry', 2), r('cavalry', 2), r('infantry', 2), r('artillery', 2)],
    experience: 1, reinforcements: ['cavalry'] },
  { id: 'heights', title: 'The Heights of Saint-Aubin', objective: 'capture',
    story: 'Red\'s guns crown the ridge. Storm it and seize their standard.',
    terrain: [['plain', 'plain', 'plain'], ['plain', 'woods', 'plain'], ['farmhouse', 'plain', 'plain'], ['hill', 'plain', 'hill']],
    enemy: [r('artillery', 3), r('artillery', 2), r('artillery', 2), r('infantry', 3), r('infantry', 2), r('infantry', 2), r('cavalry', 2)],
    experience: 2, reinforcements: ['infantry', 'cavalry'] },
  { id: 'valmont', title: 'Valmont', objective: 'capture',
    story: 'The Grey Colonel makes his last stand before the city. Win here and the war is won.',
    terrain: [['plain', 'hill', 'plain'], ['plain', 'woods', 'plain'], ['woods', 'farmhouse', 'plain'], ['hill', 'plain', 'plain']],
    enemy: [r('infantry', 3, ELITE_XP), r('cavalry', 3, ELITE_XP), r('infantry', 3, VETERAN_XP), r('infantry', 3), r('infantry', 2),
      r('cavalry', 2), r('artillery', 3, VETERAN_XP), r('artillery', 2)],
    experience: 1, reinforcements: [] },
];

/** Blue's army at the start: a Veteran musketeer regiment among recruits. */
export const CAMPAIGN_START_ARMY: readonly CampaignRegiment[] = [
  r('infantry', 3, VETERAN_XP), r('infantry', 2), r('cavalry', 2), r('artillery', 2),
];

export interface CampaignRun {
  /** Index of the next battle; CAMPAIGN_BATTLES.length once the campaign is won. */
  readonly battle: number;
  readonly army: Unit[];
  /** Blue regiments destroyed so far. */
  readonly lost: number;
}

function regiment({ type, level, xp }: CampaignRegiment): Unit {
  return { ...createUnit(type, 1, level), maxLevel: level, experience: xp ?? 0, powerBonus: 0 };
}

export function startCampaign(): CampaignRun {
  return { battle: 0, army: CAMPAIGN_START_ARMY.map(regiment), lost: 0 };
}

export const campaignComplete = (run: CampaignRun) => run.battle >= CAMPAIGN_BATTLES.length;
export const currentCampaignBattle = (run: CampaignRun): CampaignBattle | undefined => CAMPAIGN_BATTLES[run.battle];

/** The battle's fixed armies and ground, both in reserve for deployment; the caller commits the computer formation. */
export function createCampaignBattle(run: CampaignRun): GameState {
  const battle = currentCampaignBattle(run);
  if (!battle) throw new Error('The campaign is already complete');
  const state = withTerrain(createDeploymentState({ name: battle.title, description: battle.story,
    army: battle.enemy.map(({ type, level }) => ({ type, level })) }, { reserve: false }), battle.terrain);
  return { ...state, p1Reserve: run.army.map(rested),
    ...battle.objective === 'hold' ? { holdTurns: battle.holdTurns } : {},
    p2Reserve: battle.enemy.map(({ type, level, xp }) => ({ ...createUnit(type, 2, level), maxLevel: level, ...xp ? { experience: xp } : {} })) };
}

/** Only a blue victory advances the campaign: survivors heal and gain experience, the lost stay lost,
 *  and the battle's reinforcements join. A defeat leaves the run as it was, to retry. */
export function completeCampaignBattle(run: CampaignRun, finalState: GameState): CampaignRun {
  const battle = currentCampaignBattle(run);
  if (!battle || finalState.phase !== 'game-over' || finalState.winner !== 1) return run;
  const { army, lost } = carryOverSurvivors(run.army, finalState, battle.experience);
  const joining = battle.reinforcements.map(type => regiment({ type, level: 2 }));
  return { battle: run.battle + 1, army: [...army, ...joining].slice(0, 24), lost: run.lost + lost.length };
}

export function campaignObjective(battle: CampaignBattle): string {
  return battle.objective === 'hold' ? `Hold B1 for ${battle.holdTurns} enemy turns, or take their flag` : 'Take the enemy flag or destroy their army';
}

/** Ranked regiments in an army, e.g. "2 Veteran · 1 Elite". */
export function campaignRanks(army: readonly Unit[]): string {
  return (['Veteran', 'Elite', 'Guard'] as const).map(rank => [rank, army.filter(u => troopRank(u) === rank).length] as const)
    .filter(([, count]) => count).map(([rank, count]) => `${count} ${rank}`).join(' · ');
}

export function campaignArmySummary(run: CampaignRun): string {
  const ranks = campaignRanks(run.army);
  return `${run.army.length} regiment${run.army.length === 1 ? '' : 's'}${ranks ? ` · ${ranks}` : ''}${run.lost ? ` · ${run.lost} lost` : ''}`;
}
