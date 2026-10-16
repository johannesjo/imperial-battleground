import { describe, expect, test } from 'bun:test';
import { confirmHandoff, endTurn } from '../actions';
import { isElite, isGuard } from '../combat';
import { BattleRecording, replayBattle } from '../commands';
import { placeDeployment } from '../deployment';
import {
  applyHordeCard, CARD_POWER, chooseHordeCards, chooseHordeCommanders, chooseHordeRoutes, completeHordeWave, COLONEL_ELITES, COMMANDER_CHOICES,
  createHordeBattle, dailySeed, HORDE_COMMANDERS, hordeExperience, HORDE_FINAL_WAVE, HORDE_MARSHALS, hordeMarshal, hordeRandom, hordeSpoils,
  MARSHAL_POWER, MARSHAL_WAVES, startHorde, troopRank, type HordeCommanderId, type HordeMarshalId, type HordeRun,
} from '../horde';
import { DEFAULT_AP, OPENING_BARRAGE_ORDERS, OPENING_TURNS, type GameState } from '../types';

const victory = (state: GameState): GameState => ({ ...state, phase: 'game-over', winner: 1 });
const withMarshal = (run: HordeRun, marshal: HordeMarshalId): HordeRun => ({ ...run, wave: MARSHAL_WAVES[0], marshals: [marshal, marshal] });
const playing = (state: GameState): GameState => ({ ...state, phase: 'playing', currentPlayer: 1 });

describe('horde commanders', () => {
  test('each commander starts with their own army and upgrades', () => {
    const army = (id: HordeCommanderId) => startHorde(undefined, { commander: id }).army.map(unit => unit.type).sort();
    expect(army('drillmaster')).toEqual(['artillery', 'cavalry', 'infantry']);
    expect(army('cavalry')).toEqual(['cavalry', 'cavalry', 'infantry', 'infantry']);
    expect(army('gunner')).toEqual(['artillery', 'artillery', 'infantry', 'infantry']);
    expect(army('levy')).toEqual(['artillery', ...Array(8).fill('infantry')]);

    const drill = startHorde(undefined, { commander: 'drillmaster' });
    expect(drill.army.find(unit => unit.type === 'infantry')?.powerBonus).toBe(CARD_POWER);
    expect(applyHordeCard(drill, 'infantry-reinforcements').army.at(-1)?.powerBonus).toBe(CARD_POWER);
    const riders = startHorde(undefined, { commander: 'cavalry' }).army;
    expect(riders.map(unit => unit.powerBonus)).toEqual(riders.map(unit => unit.type === 'cavalry' ? CARD_POWER : 0));

    const gunner = startHorde(undefined, { commander: 'gunner' });
    expect(createHordeBattle(gunner).canister).toEqual([1]);
    expect(chooseHordeCards(gunner, () => 0).some(card => card.id === 'canister')).toBe(false);

    const levy = startHorde(undefined, { commander: 'levy' });
    expect(levy.army.filter(unit => unit.type === 'infantry').every(unit => unit.level === 1 && unit.maxLevel === 1)).toBe(true);
  });

  test('the Old Guard starts with Guard and a Veteran gun but never gets replacements', () => {
    const run = startHorde(undefined, { commander: 'guard' });
    expect(run.army.map(troopRank)).toEqual(['Guard', 'Recruit', 'Veteran']);
    expect(isGuard(run.army[0]!) && isElite(run.army[0]!)).toBe(true);
    expect(run.buffs.guard).toBe(true);
    expect(applyHordeCard({ ...run, wave: 6 }, 'guard-cavalry').army).toHaveLength(3);

    const battle = createHordeBattle(run);
    const dead = run.army[1]!.id;
    const won = completeHordeWave(run, victory({ ...battle, p1Reserve: battle.p1Reserve.filter(unit => unit.id !== dead) }));
    expect(won.army).toHaveLength(2);
    expect(won.lost).toBe(1);
    // Captured regiments still join.
    const gunLine = completeHordeWave({ ...run, plan: { ...run.plan!, army: 'battery' } }, victory(battle));
    expect(gunLine.army.at(-1)?.type).toBe('artillery');
    expect(hordeSpoils(run, run.plan!).join(' ')).not.toContain('replacement');
    // A full Guard army never refills, so its spoils promise only experience.
    const full = { ...run, army: Array.from({ length: 24 }, () => run.army[1]!) };
    expect(hordeSpoils(full, run.plan!)).toEqual([`+${hordeExperience(run.plan)} XP per deployed survivor`]);
  });

  test('without losses, replacements follow the commander, and the Levée gains a conscript', () => {
    const replacement = (id: HordeCommanderId) => {
      const run = startHorde(undefined, { commander: id });
      return completeHordeWave(run, victory(createHordeBattle(run))).army.slice(run.army.length);
    };
    expect(replacement('cavalry').map(unit => unit.type)).toEqual(['cavalry']);
    expect(replacement('gunner').map(unit => unit.type)).toEqual(['artillery']);
    expect(replacement('drillmaster').map(unit => unit.type)).toEqual(['infantry']);
    expect(replacement('levy').map(unit => [unit.type, unit.level])).toEqual([['infantry', 2], ['infantry', 1]]);
    const levy = startHorde(undefined, { commander: 'levy' });
    expect(hordeSpoils(levy, levy.plan!)).toContain('+1 one-figure conscript');
    const fallback = (id: HordeCommanderId) => hordeSpoils(startHorde(undefined, { commander: id }), levy.plan!)[0];
    expect(fallback('cavalry')).toContain('else cavalry)');
    expect(fallback('gunner')).toContain('else field guns)');
    expect(fallback('drillmaster')).toContain('else musketeers)');
  });

  test('a run without a commander keeps the classic start and no marshals', () => {
    const run = startHorde();
    expect(run.commander).toBeUndefined();
    expect(run.marshals).toBeUndefined();
    expect(hordeMarshal({ ...run, wave: MARSHAL_WAVES[0] })).toBeUndefined();
  });
});

describe('horde marshals', () => {
  test('a commanded run draws two different marshals, for the middle and final waves', () => {
    const run = startHorde(undefined, { commander: 'drillmaster' });
    expect(run.marshals).toHaveLength(2);
    expect(new Set(run.marshals).size).toBe(2);
    expect(MARSHAL_WAVES).toEqual([5, HORDE_FINAL_WAVE]);
    expect(hordeMarshal({ ...run, wave: 4 })).toBeUndefined();
    expect(hordeMarshal({ ...run, wave: 5 })?.id).toBe(run.marshals![0]!);
    expect(hordeMarshal({ ...run, wave: 10 })?.id).toBe(run.marshals![1]!);
  });

  test('each marshal changes the enemy army or its orders', () => {
    const run = startHorde(undefined, { commander: 'drillmaster' });
    const plain = createHordeBattle({ ...run, wave: MARSHAL_WAVES[0], marshals: [] });
    const battle = (id: HordeMarshalId) => createHordeBattle(withMarshal(run, id));
    expect(plain.extraOrders).toBeUndefined();
    expect(battle('anvil').extraOrders).toEqual({ 2: 1 });
    expect(battle('hammer').openingOrders).toEqual({ 2: OPENING_BARRAGE_ORDERS });
    expect(battle('gunner').canister).toEqual([2]);
    const guns = (state: GameState) => state.p2Reserve.filter(unit => unit.type === 'artillery').map(unit => unit.powerBonus);
    expect(guns(battle('gunner'))).toEqual(guns(plain).map(bonus => bonus! + MARSHAL_POWER));
    const riders = (state: GameState) => state.p2Reserve.filter(unit => unit.type === 'cavalry');
    expect(riders(battle('raider')).map(unit => unit.level)).toEqual(riders(plain).map(unit => Math.min(5, unit.level + 1)));
    expect(battle('colonel').p2Reserve.filter(isElite)).toHaveLength(COLONEL_ELITES);
    expect(Object.keys(HORDE_MARSHALS)).toHaveLength(5);
  });

  test('marshal orders sit beside blue upgrades and still replay', () => {
    const run = applyHordeCard(applyHordeCard(startHorde(undefined, { commander: 'gunner' }), 'orders'), 'barrage');
    const hammer = playing(createHordeBattle(withMarshal(run, 'hammer')));
    expect(hammer.openingOrders).toEqual({ 1: OPENING_BARRAGE_ORDERS, 2: OPENING_BARRAGE_ORDERS });
    expect(hammer.extraOrders).toEqual({ 1: 1 });
    // Both openings last OPENING_TURNS turns, then only Staff Officers remain.
    let red = confirmHandoff(endTurn(hammer));
    for (let turn = 1; turn <= OPENING_TURNS; turn++) {
      expect(red.actionPoints).toBe(DEFAULT_AP + OPENING_BARRAGE_ORDERS);
      const blue = confirmHandoff(endTurn(red));
      expect(blue.actionPoints).toBe(DEFAULT_AP + 1 + (turn < OPENING_TURNS ? OPENING_BARRAGE_ORDERS : 0));
      red = confirmHandoff(endTurn(blue));
    }
    expect(red.actionPoints).toBe(DEFAULT_AP);

    const anvil = playing(createHordeBattle(withMarshal(run, 'gunner')));
    expect(anvil.canister).toEqual([1, 2]);
    const recording = new BattleRecording();
    const handoff = endTurn(anvil);
    recording.capture(anvil, handoff);
    const redTurn = confirmHandoff(handoff);
    recording.capture(handoff, redTurn);
    recording.capture(redTurn, endTurn(redTurn));
    expect(replayBattle(JSON.parse(JSON.stringify(recording.export()))).at(-1)!.canister).toEqual([1, 2]);
  });
});

describe('daily runs', () => {
  test('a day seeds the same commanders, marshals, ground, routes and cards for everyone', () => {
    const seed = dailySeed('2026-10-08');
    expect(dailySeed('2026-10-08')).toBe(seed);
    expect(dailySeed('2026-10-09')).not.toBe(seed);
    const commanders = chooseHordeCommanders(seed);
    expect(commanders).toHaveLength(COMMANDER_CHOICES);
    expect(new Set(commanders.map(c => c.id)).size).toBe(COMMANDER_CHOICES);
    expect(chooseHordeCommanders(seed)).toEqual(commanders);

    const a = startHorde(undefined, { commander: commanders[0]!.id, seed });
    const b = startHorde(undefined, { commander: commanders[0]!.id, seed });
    expect(a.plan).toEqual(b.plan);
    expect(a.marshals).toEqual(b.marshals);
    expect(chooseHordeRoutes(a, hordeRandom(a, 'routes'))).toEqual(chooseHordeRoutes(b, hordeRandom(b, 'routes')));
    expect(chooseHordeCards(a, hordeRandom(a, 'cards'))).toEqual(chooseHordeCards(b, hordeRandom(b, 'cards')));
  });

  test('offers depend only on the day and wave, not on earlier choices', () => {
    const seed = dailySeed('2026-10-08');
    const run = startHorde(undefined, { commander: 'drillmaster', seed });
    const other = startHorde(undefined, { commander: 'levy', seed });
    // Different armies may filter different cards, but the routes match wave for wave.
    for (const wave of [2, 5, 9]) {
      expect(chooseHordeRoutes({ ...run, wave }, hordeRandom({ ...run, wave }, 'routes')))
        .toEqual(chooseHordeRoutes({ ...other, wave }, hordeRandom({ ...other, wave }, 'routes')));
    }
    expect(hordeRandom({ seed, wave: 2 }, 'routes')()).not.toBe(hordeRandom({ seed, wave: 3 }, 'routes')());
    expect(hordeRandom({ wave: 2 }, 'routes')).toBe(Math.random);
  });

  test('every commander is sometimes offered', () => {
    const seen = new Set<string>();
    for (let day = 1; day <= 28; day++) for (const c of chooseHordeCommanders(dailySeed(`2026-02-${String(day).padStart(2, '0')}`))) seen.add(c.id);
    expect([...seen].sort()).toEqual(Object.keys(HORDE_COMMANDERS).sort());
  });

  test('lost regiments are counted across the run', () => {
    const run = startHorde(undefined, { commander: 'drillmaster' });
    let state = createHordeBattle(run);
    state = placeDeployment(state, run.army[0]!.id, { col: 1, row: 0 });
    const won = completeHordeWave(run, victory({ ...state, p1Reserve: [] }));
    expect(won.lost).toBe(2);
    expect(completeHordeWave(startHorde(), victory(createHordeBattle(startHorde()))).lost).toBeUndefined();
  });

  test('card offers line up across commanders that are eligible for the same cards', () => {
    for (let day = 1; day <= 28; day++) {
      const seed = dailySeed(`2026-02-${String(day).padStart(2, '0')}`);
      const drill = startHorde(undefined, { commander: 'drillmaster', seed }), gunner = startHorde(undefined, { commander: 'gunner', seed });
      const ids = (run: HordeRun) => chooseHordeCards(run, hordeRandom(run, 'cards')).map(card => card.id);
      // The Gunner already fires canister, so that card drops out and the rest keep their order.
      const shared = ids(drill).filter(id => id !== 'canister');
      expect(ids(gunner).slice(0, shared.length)).toEqual(shared);
    }
  });
});
