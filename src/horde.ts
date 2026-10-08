import { createDeploymentState } from './deployment';
import { CLASSIC_TERRAIN, frontierTerrain, randomTerrain, withTerrain, type TerrainMap } from './terrain';
import { createUnit } from './game-state';
import { GUARD_ID_PREFIX, isGuard } from './combat';
import { CANISTER_POWER, DEFAULT_AP, ELITE_POWER, ELITE_XP, MAX_EXTRA_ORDERS, OPENING_BARRAGE_ORDERS, SCENARIOS, VETERAN_POWER, VETERAN_XP, type GameState, type Unit, type UnitType } from './types';

export interface HordeRun {
  readonly wave: number;
  readonly army: Unit[];
  readonly buffs: { power: Partial<Record<UnitType, number>>; figures: number; orders?: number; guard?: boolean; barrage?: boolean; canister?: boolean };
  /** The battle chosen for the current wave. */
  readonly plan?: HordePlan;
}

export type HordeArmyId = 'line' | 'cavalry' | 'battery' | 'columns' | 'natives';

export interface HordeArmy {
  readonly id: HordeArmyId;
  readonly title: string;
  readonly description: string;
  /** Regiment types repeat in this order as the enemy army grows. */
  readonly pattern: readonly UnitType[];
  /** Extra spoils of victory over this army, on top of the usual recruit and XP. */
  readonly captured?: UnitType;
  /** Fought on wooded frontier ground instead of an open field. */
  readonly frontier?: boolean;
  readonly experience?: number;
}

export const HORDE_ARMIES: Record<HordeArmyId, HordeArmy> = {
  line: { id: 'line', title: 'Line Regiments', description: 'A balanced mix of musketeers, cavalry and guns.',
    pattern: ['infantry', 'cavalry', 'artillery', 'infantry'] },
  cavalry: { id: 'cavalry', title: 'Cavalry Screen', description: 'Fast riders that hunt exposed guns and flanks.',
    pattern: ['cavalry', 'infantry', 'cavalry', 'cavalry', 'artillery'], captured: 'cavalry' },
  battery: { id: 'battery', title: 'Gun Line', description: 'Massed guns behind a thin musketeer screen.',
    pattern: ['artillery', 'infantry', 'artillery', 'infantry', 'cavalry'], captured: 'artillery' },
  columns: { id: 'columns', title: 'Massed Columns', description: 'Deep musketeer columns, little support.',
    pattern: ['infantry', 'infantry', 'cavalry', 'infantry', 'infantry', 'artillery'], experience: 1 },
  natives: { id: 'natives', title: 'Native War Party', description: 'Fast warbands that ambush from the woods and slip out of your line. No guns.',
    pattern: ['warriors'], captured: 'warriors', frontier: true },
};

/** A forced march brings the enemy reinforcements, and its victors greater spoils. */
export interface HordePlan {
  readonly army: HordeArmyId;
  readonly terrain: TerrainMap;
  readonly forced?: boolean;
}

/** The run ends in victory once this wave is cleared. */
export const HORDE_FINAL_WAVE = 10;
export const isFinalWave = (run: HordeRun) => run.wave >= HORDE_FINAL_WAVE;

/** The final wave brings extra regiments, all of them Veterans. */
export const FINAL_WAVE_REGIMENTS = 2;

const FORCED_MARCH_REGIMENTS = 2;
const enemyRegiments = (wave: number, forced?: boolean) => Math.min(24, wave + 2 + (forced ? FORCED_MARCH_REGIMENTS : 0)
  + (wave >= HORDE_FINAL_WAVE ? FINAL_WAVE_REGIMENTS : 0));

/** Enemy regiments in the plan's battle. */
export const hordeEnemyRegiments = (run: HordeRun, plan: HordePlan) => enemyRegiments(run.wave, plan.forced);

export const hordeWaveName = (wave: number) => wave >= HORDE_FINAL_WAVE ? 'Final wave' : `Wave ${wave}`;

/** Extra enemy regiments a forced march would bring this wave; none once the enemy is at full strength. */
export function forcedMarchRegiments(wave: number): number {
  return enemyRegiments(wave, true) - enemyRegiments(wave);
}

/** Experience for each deployed survivor of the plan's battle. */
export function hordeExperience(plan: HordePlan | undefined): number {
  return 1 + (plan?.forced ? 1 : 0) + (plan ? HORDE_ARMIES[plan.army].experience ?? 0 : 0);
}

/** Replacements joining after a victory, matching the first regiments lost; a forced march brings a second. */
const hordeRecruits = (plan: HordePlan | undefined) => plan?.forced ? 2 : 1;

const REGIMENT_NAMES: Record<UnitType, string> = { infantry: 'musketeer regiment', cavalry: 'cavalry regiment', artillery: 'field gun', warriors: 'native warband' };
export const regimentCount = (type: UnitType, count: number) => `${count} ${REGIMENT_NAMES[type]}${count === 1 ? '' : 's'}`;

/** Everything a victory in the plan's battle brings, as plain gains so two routes compare at a glance.
 *  A full army gains new regiments only to refill its losses. */
export function hordeSpoils(run: HordeRun, plan: HordePlan): string[] {
  const recruits = hordeRecruits(plan), captured = HORDE_ARMIES[plan.army].captured;
  const xp = `+${hordeExperience(plan)} XP per deployed survivor`;
  if (run.army.length >= 24) return ['New regiments only to refill losses (24-regiment limit)', xp];
  return [recruits === 1 ? '+1 replacement (your first loss, else musketeers)' : `+${recruits} replacements (your first losses, else musketeers)`, ...captured ? [`+1 ${captured === 'warriors' ? 'allied' : 'captured'} ${REGIMENT_NAMES[captured]}`] : [], xp];
}

export interface HordeCard {
  readonly id: string;
  readonly title: string;
  readonly description: string;
}

/** Damage per figure from each power card. */
const CARD_POWER = 3;

const CARDS: readonly HordeCard[] = [
// Lead with the effect; recruits always arrive with the army's upgrades, up to 24 regiments.
  { id: 'infantry-power', title: 'Drilled Musketeers', description: '+3 damage per figure for all musketeers, new recruits too.' },
  { id: 'cavalry-power', title: 'Heavy Cavalry', description: '+3 damage per figure for all cavalry, new recruits too.' },
  { id: 'artillery-power', title: 'Improved Guns', description: '+3 damage per figure for all guns, new recruits too.' },
  { id: 'figures', title: 'Expanded Regiments', description: '+1 figure for every regiment, new recruits too. Max 5 figures.' },
  { id: 'infantry-reinforcements', title: 'Fresh Musketeers', description: '2 musketeer regiments join.' },
  { id: 'combined-reinforcements', title: 'Specialist Reinforcements', description: '1 cavalry and 1 field gun join.' },
  { id: 'orders', title: 'Staff Officers', description: `+1 attack order every turn. Max ${DEFAULT_AP + MAX_EXTRA_ORDERS} per turn.` },
  { id: 'guard-cavalry', title: 'Guard Cuirassiers', description: 'An Elite heavy cavalry regiment joins. Once per run.' },
  { id: 'artillery-reinforcements', title: 'Grand Battery', description: '2 field guns join.' },
  { id: 'conscript-reinforcements', title: 'Conscription', description: '3 one-figure musketeer regiments join. Numbers, not quality.' },
  { id: 'barrage', title: 'Opening Barrage', description: `+${OPENING_BARRAGE_ORDERS} attack orders on your first turn of every battle.` },
  { id: 'canister', title: 'Canister Shot', description: `Guns deal ${CANISTER_POWER} damage per figure at range 1, up from 6.` },
];

/** Doctrine cards are taken once per run and recorded as a buff flag of the same name. */
type Doctrine = 'barrage' | 'canister';
const isDoctrine = (id: string): id is Doctrine => id === 'barrage' || id === 'canister';
const taken = (run: HordeRun, id: string) => isDoctrine(id) && !!run.buffs[id];

function recruit(run: HordeRun, type: UnitType, level = 2): Unit {
  const maxLevel = Math.min(5, level + run.buffs.figures);
  return { ...createUnit(type, 1, maxLevel), maxLevel, experience: 0, powerBonus: run.buffs.power[type] ?? 0 };
}

function rested({ shaken: _, advance: __, square: ___, ...unit }: Unit): Unit {
  return { ...unit, level: unit.maxLevel ?? unit.level, wounds: 0,
    hasMoved: false, hasAttacked: false, movedSquares: 0 };
}

export function startHorde(random: () => number = Math.random): HordeRun {
  const run: HordeRun = { wave: 1, army: [], buffs: { power: { infantry: 0, cavalry: 0, artillery: 0 }, figures: 0 },
    // The opening battle is not chosen, so its ground is at least fair.
    plan: { army: 'line', terrain: randomTerrain({ symmetric: true }, random) } };
  return { ...run, army: SCENARIOS[0]!.army.map(({ type, level }) => recruit(run, type, level)) };
}

/** Two different battles to march into next; often one of them is a forced march.
 *  The final wave is the strongest battle of the run: both enemies come by forced march. */
export function chooseHordeRoutes(run: HordeRun, random: () => number = Math.random): HordePlan[] {
  const armies = Object.keys(HORDE_ARMIES) as HordeArmyId[];
  const first = armies.splice(Math.floor(random() * armies.length), 1)[0]!;
  const second = armies[Math.floor(random() * armies.length)]!;
  const march = (forced: boolean) => forced && forcedMarchRegiments(run.wave) ? { forced: true } : {};
  const ground = (army: HordeArmyId) => HORDE_ARMIES[army].frontier ? frontierTerrain(random) : randomTerrain({ symmetric: false }, random);
  return [
    { army: first, terrain: ground(first), ...march(isFinalWave(run)) },
    { army: second, terrain: ground(second), ...march(random() < 0.5 || isFinalWave(run)) },
  ];
}

export function chooseHordeRoute(run: HordeRun, plan: HordePlan): HordeRun {
  return { ...run, plan };
}

/** Both armies enter deployment in reserve; the caller commits the computer formation. */
export function createHordeBattle(run: HordeRun): GameState {
  const plan = run.plan ?? { army: 'line', terrain: CLASSIC_TERRAIN };
  const types = HORDE_ARMIES[plan.army].pattern;
  // A third of the enemy regiments gain a figure each wave, instead of the whole army every third wave.
  const level = (i: number) => Math.min(5, 2 + Math.floor((run.wave - 1 + i % 3) / 3));
  const size = enemyRegiments(run.wave, plan.forced);
  const state = withTerrain(createDeploymentState({ name: `Horde ${hordeWaveName(run.wave).toLowerCase()}`,
    description: isFinalWave(run) ? 'Break the enemy\'s last and strongest army.' : 'Capture the enemy flag or destroy its army.',
    army: Array.from({ length: size }, (_, i) => ({ type: types[i % types.length]!, level: level(i) })) }), plan.terrain);
  const orders = run.buffs.orders ?? 0, first = DEFAULT_AP + orders + (run.buffs.barrage ? OPENING_BARRAGE_ORDERS : 0);
  return { ...state, p1Reserve: run.army.map(rested),
    // Blue opens the battle, so its first turn already carries the extra orders.
    ...(orders ? { extraOrders: { 1: orders } } : {}),
    ...(run.buffs.barrage ? { openingOrders: { 1: OPENING_BARRAGE_ORDERS } } : {}),
    ...(run.buffs.canister ? { canister: [1] as const } : {}),
    ...(first !== DEFAULT_AP ? { actionPoints: first, maxActionPoints: first } : {}),
    p2Reserve: state.p2Reserve.map(unit => ({ ...unit, maxLevel: unit.level, powerBonus: Math.floor((run.wave - 1) / 2),
      ...(isFinalWave(run) ? { experience: VETERAN_XP } : {}) })) };
}

/** Only a finished blue victory earns recovery, experience, and a replacement.
 *  Replacements match the first regiments lost, so destroyed guns or cavalry can be rebuilt.
 *  A forced march adds experience and a second replacement; each army type adds its own spoils. */
export function completeHordeWave(run: HordeRun, finalState: GameState): HordeRun {
  if (finalState.phase !== 'game-over' || finalState.winner !== 1) return run;
  const deployed = finalState.grid.flat().flatMap(square => square.units).filter(unit => unit.owner === 1 && unit.level > 0);
  const surviving = new Map([...finalState.p1Reserve.filter(unit => unit.owner === 1 && unit.level > 0), ...deployed]
    .map(unit => [unit.id, unit]));
  const fought = new Set(deployed.map(unit => unit.id));
  const experience = hordeExperience(run.plan);
  const army = run.army.flatMap(original => {
    const survivor = surviving.get(original.id);
    if (!survivor) return [];
    return [rested({ ...survivor, maxLevel: original.maxLevel ?? original.level,
      experience: (original.experience ?? 0) + (fought.has(original.id) ? experience : 0) })];
  });
  const lost = run.army.filter(original => !surviving.has(original.id));
  const captured = run.plan && HORDE_ARMIES[run.plan.army].captured;
  const joining = [...Array.from({ length: hordeRecruits(run.plan) }, (_, i) => lost[i]?.type ?? 'infantry'), ...captured ? [captured] : []];
  return { ...run, army: [...army, ...joining.slice(0, Math.max(0, 24 - army.length)).map(type => recruit(run, type))] };
}

/** The Guard is a rare late reward: offered after wave 5, at most once per run, never as a replacement.
 *  Even then it joins the card pool only GUARD_CHANCE of the time. */
const GUARD_WAVE = 5;
const GUARD_CHANCE = 0.25;
const guardAvailable = (run: HordeRun) => run.wave >= GUARD_WAVE && !run.buffs.guard && run.army.length < 24;

export function chooseHordeCards(run: HordeRun, random: () => number = Math.random): HordeCard[] {
  const choices = CARDS.filter(card => (card.id !== 'figures' || run.buffs.figures < 3)
    && (card.id !== 'orders' || (run.buffs.orders ?? 0) < MAX_EXTRA_ORDERS)
    && (!card.id.endsWith('reinforcements') || run.army.length < 24)
    && !taken(run, card.id)
    && (card.id !== 'guard-cavalry' || (guardAvailable(run) && random() < GUARD_CHANCE)));
  for (let i = choices.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [choices[i], choices[j]] = [choices[j]!, choices[i]!];
  }
  return choices.slice(0, 3);
}

/** The reward screen applies one chosen card before starting the next wave. */
export function applyHordeCard(run: HordeRun, id: string): HordeRun {
  if (!CARDS.some(card => card.id === id) || (id === 'figures' && run.buffs.figures >= 3)
    || (id === 'orders' && (run.buffs.orders ?? 0) >= MAX_EXTRA_ORDERS)
    || (id.endsWith('reinforcements') && run.army.length >= 24)
    || (id === 'guard-cavalry' && !guardAvailable(run)) || taken(run, id)) return run;
  let army = run.army.map(unit => ({ ...unit }));
  const buffs = { ...run.buffs, power: { ...run.buffs.power }, orders: run.buffs.orders ?? 0, guard: run.buffs.guard ?? false };
  const type = (['infantry', 'cavalry', 'artillery'] as const).find(type => id === `${type}-power`);
  if (type) {
    buffs.power[type] = (buffs.power[type] ?? 0) + CARD_POWER;
    army = army.map(unit => unit.type === type ? { ...unit, powerBonus: (unit.powerBonus ?? 0) + CARD_POWER } : unit);
  } else if (isDoctrine(id)) {
    buffs[id] = true;
  } else if (id === 'orders') {
    buffs.orders++;
  } else if (id === 'guard-cavalry') {
    buffs.guard = true;
    const guard = recruit(run, 'cavalry', 3);
    army.push({ ...guard, id: `${GUARD_ID_PREFIX}${guard.id}`, experience: ELITE_XP });
  } else if (id === 'figures') {
    buffs.figures++;
    army = army.map(unit => {
      const maxLevel = Math.min(5, (unit.maxLevel ?? unit.level) + 1);
      return { ...unit, level: Math.min(maxLevel, unit.level + 1), maxLevel };
    });
  } else if (id === 'conscript-reinforcements') {
    // Conscripts skip Expanded Regiments: one figure each, though later figure cards still reach them.
    army.push(...Array.from({ length: Math.min(3, 24 - army.length) }, () => ({ ...recruit(run, 'infantry'), level: 1, maxLevel: 1 })));
  } else {
    const types: UnitType[] = id === 'infantry-reinforcements' ? ['infantry', 'infantry']
      : id === 'artillery-reinforcements' ? ['artillery', 'artillery'] : ['cavalry', 'artillery'];
    army.push(...types.slice(0, 24 - army.length).map(type => recruit(run, type)));
  }
  return { ...run, wave: run.wave + 1, army, buffs };
}

export function troopRank(unit: Unit): string {
  if (isGuard(unit)) return 'Guard';
  return (unit.experience ?? 0) >= ELITE_XP ? 'Elite' : (unit.experience ?? 0) >= VETERAN_XP ? 'Veteran' : 'Recruit';
}

export function troopPowerBonus(unit: Unit): number {
  const experience = unit.experience ?? 0;
  return (unit.powerBonus ?? 0) + (experience >= ELITE_XP ? ELITE_POWER : experience >= VETERAN_XP ? VETERAN_POWER : 0);
}
