import { describe, expect, test } from 'bun:test';
import { placeDeployment } from '../deployment';
import { isGuard } from '../combat';
import { applyHordeCard, breakCamp, CAMP_EXPERIENCE, CARD_POWER, hordeRewardText, chooseHordeCards, chooseHordeRoute, chooseHordeRoutes, completeHordeWave, createHordeBattle, FINAL_WAVE_REGIMENTS, forcedMarchRegiments, HORDE_ARMIES, hordeEnemyRegiments, hordeSpoils, HORDE_FINAL_WAVE, hordeWaveName, isFinalWave, startHorde, troopPowerBonus, troopRank } from '../horde';
import type { GameState, GridRow, Unit } from '../types';
import { attackSquare, confirmHandoff, endTurn, previewAttack } from '../actions';
import { createInitialState, createUnit } from '../game-state';
import { BattleRecording, replayBattle } from '../commands';

function victory(state: GameState): GameState {
  return { ...state, phase: 'game-over', winner: 1 };
}

describe('horde campaign', () => {
  test('starts at wave one with fresh blue troops and uncommitted deployment', () => {
    const run = startHorde();
    const state = createHordeBattle(run);
    expect(run.wave).toBe(1);
    expect(run.army).toHaveLength(3);
    expect(run.army.map(unit => ({ type: unit.type, level: unit.level }))).toEqual([
      { type: 'infantry', level: 2 }, { type: 'cavalry', level: 2 }, { type: 'artillery', level: 2 },
    ]);
    expect(run.army.every(unit => unit.owner === 1 && unit.experience === 0 && unit.maxLevel === unit.level)).toBe(true);
    expect(state.phase).toBe('deployment');
    expect(state.currentPlayer).toBe(1);
    expect(state.deploymentReady).toEqual([]);
    expect(state.grid.flat().flatMap(square => square.units)).toHaveLength(0);
    expect(state.p1Reserve).toEqual(run.army.map(unit => ({ ...unit, wounds: 0 })));
    expect(state.p1Reserve[0]).not.toBe(run.army[0]);
    expect(state.p2Reserve).toHaveLength(3);
    expect(state.p2Reserve.map(unit => unit.type).sort()).toEqual(['artillery', 'cavalry', 'infantry']);
    expect(state.p2Reserve.every(unit => unit.level === 2)).toBe(true);
  });

  test('only a completed blue victory earns a reward', () => {
    const run = startHorde(), state = createHordeBattle(run);
    expect(completeHordeWave(run, state)).toBe(run);
    expect(completeHordeWave(run, { ...state, phase: 'playing', winner: 1 })).toBe(run);
    expect(completeHordeWave(run, { ...state, phase: 'game-over', winner: 2 })).toBe(run);
  });

  test('wounds carry over: battlefield survivors keep their losses and gain experience, reserves rest to full', () => {
    const run = startHorde();
    const deployedId = run.army[0]!.id, deadId = run.army[1]!.id, reserveId = run.army[2]!.id;
    let state = placeDeployment(createHordeBattle(run), deployedId, { col: 1, row: 0 });
    state = { ...state, p1Reserve: state.p1Reserve.filter(unit => unit.id !== deadId),
      grid: state.grid.map(row => row.map(square => ({ ...square, units: square.units.map(unit => ({
        ...unit, level: 1, wounds: 30, hasMoved: true, hasAttacked: true, movedSquares: 2,
      })) })) as unknown as GridRow) };
    const next = completeHordeWave(run, victory(state));
    expect(next.wave).toBe(1);
    expect(next.army.find(unit => unit.id === deployedId)).toMatchObject({
      level: 1, maxLevel: 2, experience: 1, wounds: 0, hasMoved: false, hasAttacked: false, movedSquares: 0,
    });
    expect(next.army.find(unit => unit.id === deadId)).toBeUndefined();
    expect(next.army.find(unit => unit.id === reserveId)?.experience).toBe(0);
    expect(next.army).toHaveLength(run.army.length);
    expect(next.army.at(-1)).toMatchObject({ type: 'cavalry', experience: 0, level: 2 });
    expect(run.army[0]!.experience).toBe(0);
    expect(state.grid[0]![1]!.units[0]!.level).toBe(1);
  });

  test('provides a replacement even when the entire blue army was lost', () => {
    const run = startHorde(), state = createHordeBattle(run);
    const next = completeHordeWave(run, victory({ ...state, p1Reserve: [] }));
    expect(next.army).toHaveLength(1);
    expect(next.army[0]).toMatchObject({ type: 'infantry', owner: 1, level: 2 });
  });

  test('enemy waves grow within display limits and continue gaining power after reaching them', () => {
    const run = startHorde();
    const first = createHordeBattle(run), second = createHordeBattle({ ...run, wave: 2 });
    const seventh = createHordeBattle({ ...run, wave: 7 });
    const late = createHordeBattle({ ...run, wave: 50 }), later = createHordeBattle({ ...run, wave: 51 });
    expect(second.p2Reserve.length).toBe(first.p2Reserve.length + 1);
    expect(second.p2Reserve.map(unit => unit.type).sort()).toEqual(['artillery', 'cavalry', 'infantry', 'infantry']);
    expect(seventh.p2Reserve[0]!.level).toBeGreaterThan(first.p2Reserve[0]!.level);
    expect(seventh.p2Reserve[0]!.powerBonus).toBeGreaterThan(first.p2Reserve[0]!.powerBonus!);
    expect(late.p2Reserve).toHaveLength(24);
    expect(late.p2Reserve.every(unit => unit.level === 5)).toBe(true);
    expect(later.p2Reserve[0]!.powerBonus).toBeGreaterThan(late.p2Reserve[0]!.powerBonus!);
  });

  test('offers exactly three distinct randomized cards and filters capped rewards', () => {
    const start = startHorde(), run = chooseHordeRoute(start, { army: 'battery', terrain: start.plan!.terrain });
    const first = chooseHordeCards(run, () => 0), other = chooseHordeCards(run, () => 0.99);
    expect(first).toHaveLength(3);
    expect(new Set(first.map(card => card.id)).size).toBe(3);
    expect(first).not.toEqual(other);
    expect(chooseHordeCards({ ...run, buffs: { ...run.buffs, figures: 2 } }, () => 0)
      .some(card => card.id === 'figures')).toBe(true);
    const full = { ...run, army: Array.from({ length: 24 }, () => run.army[0]!),
      buffs: { ...run.buffs, figures: 3, orders: 2, barrage: true, canister: true } };
    expect(chooseHordeCards(full).map(card => card.id).sort()).toEqual(['artillery-power', 'cavalry-power', 'infantry-power']);
    expect(applyHordeCard(full, 'figures')).toBe(full);
    expect(applyHordeCard(full, 'infantry-reinforcements')).toBe(full);
    expect(applyHordeCard(run, 'unknown')).toBe(run);
  });

  test('power and figure upgrades persist for recruits and automatic replacements', () => {
    const original = startHorde();
    let run = applyHordeCard(original, 'infantry-power');
    run = applyHordeCard(run, 'figures');
    run = applyHordeCard(run, 'infantry-reinforcements');
    expect(run.wave).toBe(4);
    expect(run.army).toHaveLength(5);
    expect(run.army.filter(unit => unit.type === 'infantry').every(unit => unit.powerBonus === CARD_POWER)).toBe(true);
    expect(run.army[0]!.maxLevel).toBe(3);
    expect(run.army.at(-1)).toMatchObject({ level: 3, maxLevel: 3, powerBonus: CARD_POWER });
    const recovered = completeHordeWave(run, victory(createHordeBattle(run)));
    expect(recovered.army.at(-1)).toMatchObject({ type: 'infantry', level: 3, maxLevel: 3, powerBonus: CARD_POWER });
    expect(original.buffs.power.infantry).toBe(0);
    expect(original.army[0]!.level).toBe(2);
    const twiceExpanded = applyHordeCard(run, 'figures');
    expect(twiceExpanded.buffs.figures).toBe(2);
    const expanded = applyHordeCard(twiceExpanded, 'figures');
    expect(expanded.buffs.figures).toBe(3);
    expect(expanded.army.every(unit => unit.maxLevel === 5)).toBe(true);
    expect(completeHordeWave(expanded, victory(createHordeBattle(expanded))).army.at(-1))
      .toMatchObject({ level: 5, maxLevel: 5 });
    expect(applyHordeCard(expanded, 'figures')).toBe(expanded);
  });

  test('specialist rewards use their own upgrades and army size never exceeds 24', () => {
    let run = applyHordeCard(startHorde(), 'cavalry-power');
    run = applyHordeCard(run, 'combined-reinforcements');
    expect(run.army.at(-2)).toMatchObject({ type: 'cavalry', powerBonus: CARD_POWER });
    expect(run.army.at(-1)).toMatchObject({ type: 'artillery', powerBonus: 0 });
    while (run.army.length < 24) run = applyHordeCard(run, 'infantry-reinforcements');
    expect(run.army).toHaveLength(24);
    expect(completeHordeWave(run, victory(createHordeBattle(run))).army).toHaveLength(24);
  });

  test('experience ranks add their power to permanent upgrades', () => {
    const unit = { ...startHorde().army[0]!, powerBonus: 6 };
    expect(troopRank({ ...unit, experience: 1 })).toBe('Recruit');
    expect(troopRank({ ...unit, experience: 2 })).toBe('Veteran');
    expect(troopRank({ ...unit, experience: 5 })).toBe('Veteran');
    expect(troopRank({ ...unit, experience: 6 })).toBe('Elite');
    expect(troopPowerBonus({ ...unit, experience: 1 })).toBe(6);
    expect(troopPowerBonus({ ...unit, experience: 3 })).toBe(9);
    expect(troopPowerBonus({ ...unit, experience: 5 })).toBe(9);
    expect(troopPowerBonus({ ...unit, experience: 6 })).toBe(16);
  });
});

describe('horde reinforcements and pacing', () => {
  test('Grand Battery recruits field guns beyond three', () => {
    let run = startHorde();
    for (let i = 0; i < 2; i++) run = applyHordeCard(run, 'artillery-reinforcements');
    expect(run.army.filter(unit => unit.type === 'artillery')).toHaveLength(5);
  });

  test('the free replacement rebuilds the first lost regiment type', () => {
    const run = startHorde(), state = createHordeBattle(run);
    const gun = run.army.find(unit => unit.type === 'artillery')!;
    const next = completeHordeWave(run, victory({ ...state, p1Reserve: state.p1Reserve.filter(unit => unit.id !== gun.id) }));
    expect(next.army.at(-1)).toMatchObject({ type: 'artillery', experience: 0 });
  });

  test('enemy strength grows a third of the army per wave', () => {
    const figures = (wave: number) => createHordeBattle({ ...startHorde(), wave }).p2Reserve.reduce((sum, unit) => sum + unit.level, 0);
    const counts = [1, 2, 3, 4].map(wave => createHordeBattle({ ...startHorde(), wave }).p2Reserve.map(unit => unit.level));
    expect(counts[0]).toEqual([2, 2, 2]);
    expect(counts[1]!.filter(level => level === 3)).toHaveLength(1);
    expect(counts[2]!.filter(level => level === 3)).toHaveLength(3);
    for (let wave = 1; wave < 12; wave++) expect(figures(wave + 1)).toBeGreaterThan(figures(wave));
  });
});

describe('staff officers', () => {
  test('give blue extra attack orders every turn, capped at two extra', () => {
    let run = startHorde();
    for (let i = 0; i < 3; i++) run = applyHordeCard(run, 'orders');
    expect(run.buffs.orders).toBe(2);
    expect(chooseHordeCards(run, () => 0).some(card => card.id === 'orders')).toBe(false);
    const battle = { ...createHordeBattle(run), phase: 'playing' as const, currentPlayer: 1 as const };
    expect(battle.actionPoints).toBe(4);
    const red = confirmHandoff(endTurn(battle));
    expect([red.actionPoints, red.maxActionPoints]).toEqual([2, 2]);
    const blue = confirmHandoff(endTurn(red));
    expect([blue.actionPoints, blue.maxActionPoints]).toEqual([4, 4]);
  });

  test('battles with extra orders still replay and verify', () => {
    const run = applyHordeCard(startHorde(), 'orders');
    const start = { ...createHordeBattle(run), phase: 'playing' as const, currentPlayer: 1 as const };
    const recording = new BattleRecording();
    const handoff = endTurn(start);
    recording.capture(start, handoff);
    const red = confirmHandoff(handoff);
    recording.capture(handoff, red);
    const blue = endTurn(red);
    recording.capture(red, blue);
    expect(replayBattle(JSON.parse(JSON.stringify(recording.export()))).at(-1)!.maxActionPoints).toBe(3);
  });

  test('Guard Cuirassiers are a rare, once-per-run Elite cavalry reward', () => {
    const early = { ...startHorde(), wave: 4 };
    // The first roll admits the Guard to the pool (when eligible); the rest shuffle it.
    const roll = (r: number) => { let first = true; return () => first ? (first = false, 0) : r; };
    const ids = (run: typeof early) => [0, 0.2, 0.4, 0.6, 0.8, 0.99].flatMap(r => chooseHordeCards(run, roll(r)).map(card => card.id));
    expect(ids(early)).not.toContain('guard-cavalry');
    expect(applyHordeCard(early, 'guard-cavalry')).toBe(early);
    const late = { ...early, wave: 5, buffs: { ...early.buffs, power: { ...early.buffs.power, cavalry: 3 } } };
    expect(ids(late)).toContain('guard-cavalry');
    expect(chooseHordeCards(late, () => 0.99).map(card => card.id)).not.toContain('guard-cavalry'); // Only a 25% chance per camp.
    const run = applyHordeCard(late, 'guard-cavalry');
    const guard = run.army.at(-1)!;
    expect(isGuard(guard)).toBe(true);
    expect(guard).toMatchObject({ type: 'cavalry', level: 3, maxLevel: 3, experience: 6, powerBonus: 3 });
    expect(troopRank(guard)).toBe('Guard');
    expect(troopPowerBonus(guard)).toBe(13);
    expect(ids(run)).not.toContain('guard-cavalry');
    expect(applyHordeCard(run, 'guard-cavalry')).toBe(run);
    // A fallen Guard is replaced by ordinary recruit cavalry.
    const battle = createHordeBattle(run);
    const lost = victory({ ...battle, p1Reserve: battle.p1Reserve.filter(unit => !isGuard(unit)) });
    const next = completeHordeWave(run, lost);
    expect(next.army.some(isGuard)).toBe(false);
    expect(next.army.at(-1)).toMatchObject({ type: 'cavalry', experience: 0 });
  });
});

describe('doctrine and conscript cards', () => {
  test('Conscription recruits three one-figure infantry regardless of Expanded Regiments', () => {
    const run = { ...startHorde(), buffs: { ...startHorde().buffs, figures: 2, power: { infantry: 3, cavalry: 0, artillery: 0 } } };
    const next = applyHordeCard(run, 'conscript-reinforcements');
    expect(next.army.slice(run.army.length)).toHaveLength(3);
    for (const unit of next.army.slice(run.army.length)) expect(unit).toMatchObject({ type: 'infantry', level: 1, maxLevel: 1, powerBonus: 3 });
    // A later figure card still reaches them.
    expect(applyHordeCard(next, 'figures').army.at(-1)).toMatchObject({ level: 2, maxLevel: 2 });
    const crowded = { ...run, army: Array.from({ length: 22 }, () => run.army[0]!) };
    expect(applyHordeCard(crowded, 'conscript-reinforcements').army).toHaveLength(24);
  });

  test('Opening Barrage adds two orders to the first two turns of every battle only', () => {
    let run = applyHordeCard(startHorde(), 'barrage');
    expect(run.buffs.barrage).toBe(true);
    expect(chooseHordeCards(run, () => 0).some(card => card.id === 'barrage')).toBe(false);
    expect(applyHordeCard(run, 'barrage')).toBe(run);
    run = applyHordeCard(run, 'orders');
    const battle = { ...createHordeBattle(run), phase: 'playing' as const, currentPlayer: 1 as const };
    expect([battle.actionPoints, battle.maxActionPoints]).toEqual([5, 5]);
    const red = confirmHandoff(endTurn(battle));
    expect(red.maxActionPoints).toBe(2);
    const second = confirmHandoff(endTurn(red));
    expect(second.maxActionPoints).toBe(5);
    expect(confirmHandoff(endTurn(confirmHandoff(endTurn(second)))).maxActionPoints).toBe(3);
    // The opening orders survive replay verification.
    const recording = new BattleRecording();
    const handoff = endTurn(battle);
    recording.capture(battle, handoff);
    recording.capture(handoff, red);
    const blue = endTurn(red);
    recording.capture(red, blue);
    expect(replayBattle(JSON.parse(JSON.stringify(recording.export()))).at(-1)!.maxActionPoints).toBe(5);
  });

  test('Canister Shot makes point-blank guns deadly, for blue only', () => {
    const run = applyHordeCard(startHorde(), 'canister');
    expect(createHordeBattle(run).canister).toEqual([1]);
    expect(createHordeBattle(startHorde()).canister).toBeUndefined();
    const placements: Array<[number, number, Unit]> = [[0, 1, createUnit('artillery', 1, 2)], [0, 2, createUnit('cavalry', 2, 5)], [1, 2, createUnit('artillery', 2, 2)], [1, 1, createUnit('infantry', 1, 3)]];
    const base = createInitialState();
    const state = { ...base, phase: 'playing' as const, canister: [1] as const, grid: base.grid.map((row, r) => row.map((sq, c) => ({ ...sq,
      units: placements.filter(([col, rr]) => col === c && rr === r).map(([, , u]) => u) }))) as unknown as GridRow[] };
    const plan = previewAttack(state, [{ col: 0, row: 1 }], { col: 0, row: 2 });
    expect(plan.pools[0]).toMatchObject({ power: 20, modifiers: ['canister 20'] });
    expect(attackSquare(state, [{ col: 0, row: 1 }], { col: 0, row: 2 }).attackResult.damagePoints).toBe(40);
    expect(previewAttack({ ...state, canister: undefined }, [{ col: 0, row: 1 }], { col: 0, row: 2 }).pools[0]!.power).toBe(12);
    // Red guns gain nothing from blue's doctrine.
    const red = { ...state, currentPlayer: 2 as const };
    expect(previewAttack(red, [{ col: 1, row: 2 }], { col: 1, row: 1 }).pools[0]!.power).toBe(12);
  });
});

describe('horde battle plans', () => {
  const sequence = (...values: number[]) => () => values.length > 1 ? values.shift()! : values[0]!;

  test('a plan sets the enemy army type and the terrain', () => {
    const terrain = [['hill', 'plain', 'plain'], ['plain', 'woods', 'plain'], ['plain', 'plain', 'plain'], ['plain', 'plain', 'hill']] as const;
    const run = chooseHordeRoute({ ...startHorde(), wave: 3 }, { army: 'battery', terrain: terrain.map(row => [...row]) });
    const state = createHordeBattle(run);
    expect(state.grid.map(row => row.map(square => square.terrain))).toEqual(terrain.map(row => [...row]));
    expect(state.p2Reserve.map(unit => unit.type).sort()).toEqual([...HORDE_ARMIES.battery.pattern].sort());
  });

  test('offers two different enemy armies, one of them sometimes a forced march', () => {
    const run = { ...startHorde(), wave: 4 };
    const forced = chooseHordeRoutes(run, sequence(0, 0, 0.1));
    expect(forced).toHaveLength(2);
    expect(forced[0]!.army).not.toBe(forced[1]!.army);
    expect(forced.map(plan => !!plan.forced)).toEqual([false, true]);
    expect(chooseHordeRoutes(run, sequence(0.99)).some(plan => plan.forced)).toBe(false);
  });

  test('the final wave is a forced march with extra Veteran regiments', () => {
    const run = chooseHordeRoute({ ...startHorde(), wave: HORDE_FINAL_WAVE }, { army: 'line', terrain: startHorde().plan!.terrain, forced: true });
    const battle = createHordeBattle(run);
    expect(hordeWaveName(HORDE_FINAL_WAVE)).toBe('Final wave');
    expect(hordeWaveName(9)).toBe('Wave 9');
    expect(battle.p2Reserve).toHaveLength(HORDE_FINAL_WAVE + 2 + forcedMarchRegiments(HORDE_FINAL_WAVE) + FINAL_WAVE_REGIMENTS);
    expect(battle.p2Reserve.every(unit => troopRank(unit) === 'Veteran' && unit.level === 5)).toBe(true);
    const ninth = createHordeBattle({ ...run, wave: 9 });
    expect(ninth.p2Reserve.some(unit => troopRank(unit) === 'Veteran')).toBe(false);
  });

  test('the run ends at wave ten, its strongest battle, fought only by forced march', () => {
    expect(HORDE_FINAL_WAVE).toBe(10);
    expect(isFinalWave({ ...startHorde(), wave: 9 })).toBe(false);
    const run = { ...startHorde(), wave: HORDE_FINAL_WAVE };
    expect(isFinalWave(run)).toBe(true);
    const routes = chooseHordeRoutes(run, sequence(0, 0, 0.99));
    expect(routes.every(plan => plan.forced)).toBe(true);
    const strength = (wave: number) => createHordeBattle(chooseHordeRoute({ ...run, wave }, routes[0]!)).p2Reserve
      .reduce((sum, unit) => sum + unit.level * (1 + (unit.powerBonus ?? 0)), 0);
    for (let wave = 1; wave < HORDE_FINAL_WAVE; wave++) expect(strength(wave)).toBeLessThan(strength(HORDE_FINAL_WAVE));
  });

  test('a forced march brings more enemies, and double experience with an extra recruit', () => {
    const run = startHorde(), plan = { army: 'line' as const, terrain: run.plan!.terrain };
    const normal = createHordeBattle(chooseHordeRoute(run, plan));
    const forcedRun = chooseHordeRoute(run, { ...plan, forced: true });
    const forced = createHordeBattle(forcedRun);
    expect(forced.p2Reserve).toHaveLength(normal.p2Reserve.length + forcedMarchRegiments(1));

    const deployedId = forcedRun.army[0]!.id;
    const won = completeHordeWave(forcedRun, victory(placeDeployment(forced, deployedId, { col: 1, row: 0 })));
    expect(won.army.find(unit => unit.id === deployedId)?.experience).toBe(2);
    expect(won.army).toHaveLength(forcedRun.army.length + 2);
    expect(completeHordeWave(chooseHordeRoute(run, plan), victory(normal)).army).toHaveLength(run.army.length + 1);
  });

  test('each enemy army brings its own spoils', () => {
    const start = startHorde();
    const won = (army: 'line' | 'cavalry' | 'battery' | 'columns') => {
      const run = chooseHordeRoute(start, { army, terrain: start.plan!.terrain });
      const deployedId = run.army[0]!.id;
      return { run, deployedId, next: completeHordeWave(run, victory(placeDeployment(createHordeBattle(run), deployedId, { col: 1, row: 0 }))) };
    };
    const joined = ({ run, next }: ReturnType<typeof won>) => next.army.slice(run.army.length).map(unit => unit.type);
    expect(joined(won('cavalry'))).toEqual(['infantry', 'cavalry']);
    expect(joined(won('battery'))).toEqual(['infantry', 'artillery']);
    expect(joined(won('line'))).toEqual(['infantry']);
    // The hardest armies are worth more experience; the Massed Columns no longer are.
    const cavalry = won('cavalry');
    expect(cavalry.next.army.find(unit => unit.id === cavalry.deployedId)?.experience).toBe(2);
    const columns = won('columns');
    expect(columns.next.army.find(unit => unit.id === columns.deployedId)?.experience).toBe(1);
    const line = won('line');
    expect(line.next.army.find(unit => unit.id === line.deployedId)?.experience).toBe(1);
    for (const army of ['line', 'cavalry', 'battery', 'columns'] as const) expect(chooseHordeCards(won(army).next, () => 0)).toHaveLength(3);
  });

  test('route cards list every gain and the enemy size as plain numbers', () => {
    const run = startHorde(), terrain = run.plan!.terrain;
    expect(hordeSpoils(run, { army: 'line', terrain })).toEqual(['+1 replacement (your first loss, else musketeers)', '+1 XP per deployed survivor']);
    expect(hordeSpoils(run, { army: 'battery', terrain, forced: true }))
      .toEqual(['+2 replacements (your first losses, else musketeers)', '+1 captured field gun', '+2 XP per deployed survivor']);
    expect(hordeSpoils(run, { army: 'raiders', terrain })).toEqual(['+1 replacement (your first loss, else musketeers)', '+1 captured cavalry regiment', '+2 XP per deployed survivor']);
    const full = { ...run, army: Array.from({ length: 24 }, () => run.army[0]!) };
    expect(hordeSpoils(full, { army: 'line', terrain })).toEqual(['New regiments only to refill losses (24-regiment limit)', '+1 XP per deployed survivor']);
    const forced = { army: 'line', terrain, forced: true } as const;
    expect(createHordeBattle(chooseHordeRoute(run, forced)).p2Reserve).toHaveLength(hordeEnemyRegiments(run, forced));
  });
});

describe('horde as a roguelike', () => {
  const wounded = (run: ReturnType<typeof startHorde>) => ({ ...run, army: run.army.map(unit => ({ ...unit, level: 1 })) });

  test('the next battle opens with the wounds the army carries', () => {
    const run = wounded(startHorde());
    expect(createHordeBattle(run).p1Reserve.every(unit => unit.level === 1 && unit.maxLevel === 2)).toBe(true);
  });

  test('regiments left in reserve all battle rest to full, those that fought stay wounded', () => {
    const run = wounded(startHorde());
    const [fighter, resting] = [run.army[0]!.id, run.army[1]!.id];
    const state = placeDeployment(createHordeBattle(run), fighter, { col: 1, row: 0 });
    const next = completeHordeWave(run, victory(state));
    expect(next.army.find(unit => unit.id === fighter)).toMatchObject({ level: 1, experience: 1 });
    expect(next.army.find(unit => unit.id === resting)).toMatchObject({ level: 2, experience: 0 });
  });

  test('a camp heals everyone and adds experience; breaking camp advances the wave', () => {
    const base = wounded(startHorde());
    const run = { ...base, plan: { ...base.plan!, reward: 'camp' as const } };
    const fighter = run.army[0]!.id;
    const next = completeHordeWave(run, victory(placeDeployment(createHordeBattle(run), fighter, { col: 1, row: 0 })));
    expect(next.army.every(unit => unit.level === unit.maxLevel)).toBe(true);
    expect(next.army.find(unit => unit.id === fighter)?.experience).toBe(1 + CAMP_EXPERIENCE);
    expect(breakCamp(next).wave).toBe(run.wave + 1);
  });

  test('the two routes offer different rewards, the final wave none, the same for a seed', () => {
    for (let seed = 0; seed < 40; seed++) {
      const run = { ...startHorde(undefined, { commander: 'drillmaster', seed }), wave: 1 + seed % 9 };
      const routes = chooseHordeRoutes(run, () => 0.3);
      expect(routes.every(plan => plan.reward)).toBe(true);
      expect(routes[0]!.reward).not.toBe(routes[1]!.reward);
      expect(chooseHordeRoutes(run, () => 0.3)).toEqual(routes);
    }
    const final = { ...startHorde(undefined, { commander: 'drillmaster', seed: 1 }), wave: HORDE_FINAL_WAVE };
    expect(chooseHordeRoutes(final, () => 0.3).every(plan => !plan.reward)).toBe(true);
  });

  test('rewards come from their own stream: the routes themselves match the draws they had before', () => {
    const run = startHorde(undefined, { commander: 'gunner', seed: 7 });
    const strip = (plans: ReturnType<typeof chooseHordeRoutes>) => plans.map(({ reward: _, ...plan }) => plan);
    expect(strip(chooseHordeRoutes(run, () => 0.6, () => 0.1))).toEqual(strip(chooseHordeRoutes(run, () => 0.6, () => 0.9)));
  });

  test('reinforcement routes offer regiments, upgrade routes everything else, a full army upgrades', () => {
    const run = startHorde(undefined, { commander: 'drillmaster', seed: 3 });
    const regiments = ['infantry-reinforcements', 'combined-reinforcements', 'artillery-reinforcements', 'conscript-reinforcements'];
    const reinforcements = chooseHordeCards(run, () => 0.4, 'reinforcements');
    expect(reinforcements).toHaveLength(3);
    expect(reinforcements.every(card => regiments.includes(card.id))).toBe(true);
    expect(chooseHordeCards(run, () => 0.4, 'upgrade').some(card => regiments.includes(card.id))).toBe(false);
    const full = { ...run, army: Array.from({ length: 24 }, (_, i) => ({ ...run.army[0]!, id: `full-${i}` })) };
    expect(chooseHordeCards(full, () => 0.4, 'reinforcements').some(card => regiments.includes(card.id))).toBe(false);
    expect(hordeRewardText(full, { ...run.plan!, reward: 'reinforcements' })).toMatch(/^Upgrade/);
  });
});
