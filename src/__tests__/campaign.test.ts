import { describe, expect, test } from 'bun:test';
import { confirmHandoff, endTurn } from '../actions';
import { quickDeployment, readyDeployment } from '../deployment';
import { troopRank } from '../horde';
import { CAMPAIGN_BATTLES, CAMPAIGN_START_ARMY, campaignArmySummary, campaignComplete, completeCampaignBattle, createCampaignBattle, startCampaign, type CampaignRun } from '../campaign';
import { loadCampaignSave, writeCampaignSave, type CampaignSave } from '../campaign-save';
import { createUnit } from '../game-state';
import { victoryReason } from '../battle-summary';
import { GRID_ROWS, type GameState, type GridRow, type Unit } from '../types';

/** A finished battle: blue's listed regiments stand on its home row (deployed), the rest are destroyed. */
function finish(state: GameState, survivors: readonly Unit[], winner: 1 | 2 = 1, wounded = true): GameState {
  const grid = state.grid.map((row, r) => row.map((sq, c) => ({ ...sq,
    units: r === 0 ? survivors.filter((_, i) => i % 3 === c).map(u => ({ ...u, level: wounded ? 1 : u.level, wounds: 1, shaken: true })) : [] }))) as unknown as GridRow[];
  return { ...state, grid, p1Reserve: [], phase: 'game-over', winner };
}

/** Wins every battle with the whole army surviving, unless `losses` names regiments to lose. */
function winBattle(run: CampaignRun, losses = 0): CampaignRun {
  const battle = createCampaignBattle(run);
  return completeCampaignBattle(run, finish(battle, battle.p1Reserve.slice(losses)));
}

describe('campaign scenarios', () => {
  test('five hand-authored battles on legal ground, each with a short story', () => {
    expect(CAMPAIGN_BATTLES).toHaveLength(5);
    expect(new Set(CAMPAIGN_BATTLES.map(b => b.id)).size).toBe(5);
    for (const battle of CAMPAIGN_BATTLES) {
      expect(battle.story.length).toBeLessThanOrEqual(90);
      expect(battle.terrain).toHaveLength(GRID_ROWS);
      battle.terrain.forEach((row, r) => row.forEach((terrain, c) => {
        // Guns stay on their home rows, farmhouses in the midfield, and the standards on open ground.
        if (terrain === 'hill') expect([0, GRID_ROWS - 1]).toContain(r);
        if (terrain === 'farmhouse') expect([1, 2]).toContain(r);
        if (c === 1 && (r === 0 || r === GRID_ROWS - 1)) expect(terrain).not.toBe('farmhouse');
      }));
      expect(battle.objective === 'hold').toBe(battle.holdTurns !== undefined);
    }
    // The campaign escalates toward the finale.
    const sizes = CAMPAIGN_BATTLES.map(b => b.enemy.length);
    expect([...sizes].sort((a, b) => a - b)).toEqual(sizes);
  });

  test('a battle sets up its fixed enemy, terrain and objective with blue rested in reserve', () => {
    const run = startCampaign();
    expect(run.army.map(u => u.type)).toEqual(CAMPAIGN_START_ARMY.map(u => u.type));
    expect(troopRank(run.army[0]!)).toBe('Veteran');
    const state = createCampaignBattle(run);
    expect(state.phase).toBe('deployment');
    expect(state.grid.flat().every(sq => !sq.units.length)).toBe(true);
    expect(state.grid.map(row => row.map(sq => sq.terrain))).toEqual(CAMPAIGN_BATTLES[0]!.terrain.map(row => [...row]));
    expect(state.p1Reserve.map(u => u.id)).toEqual(run.army.map(u => u.id));
    expect(state.p2Reserve.map(u => [u.type, u.level])).toEqual(CAMPAIGN_BATTLES[0]!.enemy.map(u => [u.type, u.level]));
    expect(state.holdTurns).toBeUndefined();

    const mill = createCampaignBattle({ ...run, battle: 1 });
    expect(mill.holdTurns).toBe(4);
    const finale = createCampaignBattle({ ...run, battle: 4 });
    expect(finale.p2Reserve.filter(u => troopRank(u) === 'Elite')).toHaveLength(2);
  });

  test('the hold objective works with its own turn count', () => {
    let state = createCampaignBattle({ ...startCampaign(), battle: 1 });
    state = readyDeployment(quickDeployment(state));
    state = readyDeployment(quickDeployment({ ...state, phase: 'deployment' }));
    state = confirmHandoff(state);
    for (let turn = 0; turn < 8 && state.phase !== 'game-over'; turn++) state = confirmHandoff(endTurn(state));
    expect(state.winner).toBe(1);
    expect(victoryReason(state)).toContain('through 4 enemy turns');
  });
});

describe('campaign progression', () => {
  test('a defeat or unfinished battle leaves the run unchanged, to retry', () => {
    const run = startCampaign(), state = createCampaignBattle(run);
    expect(completeCampaignBattle(run, state)).toBe(run);
    expect(completeCampaignBattle(run, finish(state, state.p1Reserve, 2))).toBe(run);
  });

  test('survivors carry over healed with experience; the fallen stay lost; reinforcements join', () => {
    const run = startCampaign(), state = createCampaignBattle(run);
    // The veteran falls; the other three survive wounded.
    const next = completeCampaignBattle(run, finish(state, state.p1Reserve.slice(1)));
    expect(next.battle).toBe(1);
    expect(next.lost).toBe(1);
    expect(next.army.map(u => u.id)).not.toContain(run.army[0]!.id);
    const carried = next.army.filter(u => run.army.some(o => o.id === u.id));
    expect(carried).toHaveLength(3);
    for (const unit of carried) {
      expect(unit.level).toBe(unit.maxLevel!);
      expect(unit.experience).toBe(1);
      expect(unit.wounds).toBe(0);
      expect(unit.shaken).toBeUndefined();
    }
    const joined = next.army.filter(u => !run.army.some(o => o.id === u.id));
    expect(joined.map(u => u.type)).toEqual([...CAMPAIGN_BATTLES[0]!.reinforcements]);
    expect(joined[0]!.experience).toBe(0);
  });

  test('regiments kept in reserve survive but earn no experience', () => {
    const run = startCampaign(), state = createCampaignBattle(run);
    const won = { ...finish(state, state.p1Reserve.slice(1)), p1Reserve: [state.p1Reserve[0]!] };
    const next = completeCampaignBattle(run, won);
    expect(next.lost).toBe(0);
    expect(next.army.find(u => u.id === run.army[0]!.id)!.experience).toBe(run.army[0]!.experience);
  });

  test('a full campaign promotes its veterans and ends after the fifth battle', () => {
    let run = startCampaign();
    const original = run.army[1]!;
    run = winBattle(run);
    expect(troopRank(run.army.find(u => u.id === original.id)!)).toBe('Recruit');
    run = winBattle(run);
    expect(troopRank(run.army.find(u => u.id === original.id)!)).toBe('Veteran');
    run = winBattle(run, 1);
    run = winBattle(run);
    expect(campaignComplete(run)).toBe(false);
    run = winBattle(run);
    expect(campaignComplete(run)).toBe(true);
    expect(run.battle).toBe(CAMPAIGN_BATTLES.length);
    expect(run.lost).toBe(1);
    const reinforcements = CAMPAIGN_BATTLES.reduce((n, b) => n + b.reinforcements.length, 0);
    expect(run.army).toHaveLength(CAMPAIGN_START_ARMY.length + reinforcements - 1);
    expect(new Set(run.army.map(u => u.id)).size).toBe(run.army.length);
    expect(troopRank(run.army.find(u => u.id === original.id)!)).toBe('Elite');
    expect(campaignArmySummary(run)).toContain('lost');
    expect(() => createCampaignBattle(run)).toThrow();
    expect(winBattle({ ...run, battle: 4 }).battle).toBe(5);
  });
});

describe('campaign save', () => {
  function memory() {
    const values = new Map<string, string>();
    return { values, getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => { values.set(key, value); }, removeItem: (key: string) => { values.delete(key); } };
  }
  const save = (run: CampaignRun = startCampaign()): CampaignSave => ({ version: 1, run, difficulty: 'recruit', report: ['Won: The Bridge at Varenne'] });

  test('the army between battles round-trips, through to a completed campaign', () => {
    const storage = memory();
    let run = startCampaign();
    for (let i = 0; i <= CAMPAIGN_BATTLES.length; i++) {
      const checkpoint = save(run);
      expect(writeCampaignSave(checkpoint, storage)).toBe(true);
      const loaded = loadCampaignSave(storage)!;
      expect(loaded).toEqual(checkpoint);
      if (i < CAMPAIGN_BATTLES.length) run = winBattle(loaded.run, i === 2 ? 1 : 0);
    }
    expect(campaignComplete(loadCampaignSave(storage)!.run)).toBe(true);
    writeCampaignSave(null, storage);
    expect(loadCampaignSave(storage)).toBeNull();
  });

  test('a campaign keeps the Marshal opponent it was started against', () => {
    const storage = memory();
    writeCampaignSave({ ...save(), difficulty: 'marshal' }, storage);
    expect(loadCampaignSave(storage)?.difficulty).toBe('marshal');
  });

  test('restored regiments keep their ids and new recruits never reuse them', () => {
    const storage = memory(), checkpoint = save();
    checkpoint.run.army[0] = { ...checkpoint.run.army[0]!, id: '1-infantry-950000' };
    writeCampaignSave(checkpoint, storage);
    loadCampaignSave(storage);
    expect(Number(createUnit('infantry', 1, 2).id.split('-').at(-1))).toBeGreaterThan(950000);
  });

  test('damaged or unavailable storage is ignored without crashing', () => {
    const storage = memory();
    for (const bad of ['{', 'null', '[]', JSON.stringify({ ...save(), version: 2 }),
      JSON.stringify({ ...save(), run: { ...startCampaign(), battle: 6 } }),
      JSON.stringify({ ...save(), run: { ...startCampaign(), army: [] } }),
      JSON.stringify({ ...save(), difficulty: 'legend' })]) {
      storage.values.set('ib-campaign-save', bad);
      expect(loadCampaignSave(storage)).toBeNull();
    }
    const broken = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('full'); }, removeItem: () => { throw new Error('denied'); } };
    expect(loadCampaignSave(broken)).toBeNull();
    expect(writeCampaignSave(save(), broken)).toBe(false);
  });
});
