import { createDeploymentState } from './deployment';
import { CLASSIC_TERRAIN, frontierTerrain, openFieldTerrain, randomTerrain, withTerrain, type TerrainMap } from './terrain';
import { createUnit } from './game-state';
import { BRAVE_ID_PREFIX, GUARD_ID_PREFIX } from './combat';
import { ARTILLERY_POWER, CANISTER_POWER, DEFAULT_AP, ELITE_FIGURE_HP, ELITE_POWER, ELITE_XP, MAX_EXTRA_ORDERS, OPENING_BARRAGE_ORDERS, OPENING_TURNS, SCENARIOS, VETERAN_XP, WEATHERS, WOODS_COVER, type GameState, type Unit, type UnitType, type Weather } from './types';
import { seeded } from './random';
import type { HordeStats } from './horde-stats';

export interface HordeRun {
  readonly wave: number;
  readonly army: Unit[];
  readonly buffs: { power: Partial<Record<UnitType, number>>; figures: number; orders?: number; guard?: boolean; barrage?: boolean; canister?: boolean };
  /** The battle chosen for the current wave. */
  readonly plan?: HordePlan;
  /** The general chosen at the start of the run; runs without one keep the classic army and spoils. */
  readonly commander?: HordeCommanderId;
  /** The enemy marshals leading the MARSHAL_WAVES battles, in order. */
  readonly marshals?: readonly HordeMarshalId[];
  /** Daily runs draw every offer from this seed, so all players face the same run that day. */
  readonly seed?: number;
  /** Regiments destroyed so far, the daily leaderboard's tiebreak. */
  readonly lost?: number;
  /** Tallies of the battles won so far, for the final screen. */
  readonly stats?: HordeStats;
  /** Glory level: harder modifiers unlocked by winning a run; see HORDE_GLORY. */
  readonly glory?: number;
  /** Fight every battle on the Open Field: 4×5 ground, charge shoves and long guns (ordinary runs only). */
  readonly openField?: boolean;
  /** Waves fought again: a retry after defeat, or a battle resumed after it had begun. */
  readonly retries?: number;
}

export type HordeCommanderId = 'drillmaster' | 'cavalry' | 'gunner' | 'levy' | 'guard';

export interface HordeCommander {
  readonly id: HordeCommanderId;
  readonly title: string;
  readonly description: string;
  /** Starting regiments; xp makes them Veterans or Elites, guard makes them Guard. */
  readonly army: ReadonlyArray<{ type: UnitType; level: number; xp?: number; guard?: boolean }>;
  readonly power?: Partial<Record<UnitType, number>>;
  readonly canister?: boolean;
  /** Replacement type when no regiment was lost, instead of musketeers. */
  readonly fallback?: UnitType;
  /** False: no replacements after victories; captured regiments still join. */
  readonly replacements?: false;
  /** One-figure musketeer regiments joining after every victory. */
  readonly conscripts?: number;
}

/** Damage per figure from each power card. */
export const CARD_POWER = 5;

const regiments = (type: UnitType, level: number, count: number) => Array.from({ length: count }, () => ({ type, level }));

export const HORDE_COMMANDERS: Record<HordeCommanderId, HordeCommander> = {
  drillmaster: { id: 'drillmaster', title: 'The Drillmaster',
    description: `Musketeers, cavalry and a field gun. Musketeers start drilled: +${CARD_POWER} damage per figure.`,
    army: SCENARIOS[0]!.army, power: { infantry: CARD_POWER } },
  cavalry: { id: 'cavalry', title: 'Cavalry General',
    description: `Two heavy cavalry regiments (+${CARD_POWER} damage per figure) and two musketeer regiments, no guns. With no losses, replacements are cavalry.`,
    army: [...regiments('infantry', 2, 2), ...regiments('cavalry', 2, 2)], power: { cavalry: CARD_POWER }, fallback: 'cavalry' },
  gunner: { id: 'gunner', title: 'Master Gunner',
    description: `Two field guns firing canister (${CANISTER_POWER} damage at range 1) and two musketeer regiments, no cavalry. With no losses, replacements are field guns. Guard the musketeers: guns alone can't hold the field.`,
    army: [...regiments('infantry', 2, 2), ...regiments('artillery', 2, 2)], canister: true, fallback: 'artillery' },
  levy: { id: 'levy', title: 'Levée en Masse',
    description: 'Eight one-figure musketeer regiments and a field gun. Every victory adds a one-figure conscript regiment.',
    army: [...regiments('infantry', 1, 8), { type: 'artillery', level: 2 }], conscripts: 1 },
  guard: { id: 'guard', title: 'Old Guard',
    description: 'Elite Guard cuirassiers, musketeers and a Veteran field gun. No replacements: only captures and reinforcement cards add regiments.',
    army: [{ type: 'cavalry', level: 3, xp: ELITE_XP, guard: true }, { type: 'infantry', level: 2 }, { type: 'artillery', level: 2, xp: VETERAN_XP }],
    replacements: false },
};

/** Commanders offered at the start of a run. */
export const COMMANDER_CHOICES = 3;

/** Waves led by a named enemy marshal: the middle of the run and the final battle. */
export const MARSHAL_WAVES = [5, 10] as const;

export type HordeMarshalId = 'gunner' | 'hammer' | 'anvil' | 'raider' | 'colonel';

export interface HordeMarshal {
  readonly id: HordeMarshalId;
  readonly name: string;
  readonly epithet: string;
  readonly description: string;
}

/** Extra damage per figure for the Gunner's guns and the Raider's riders. */
export const MARSHAL_POWER = 4;
/** Regiments the Grey Colonel brings as Elites. */
export const COLONEL_ELITES = 2;

export const HORDE_MARSHALS: Record<HordeMarshalId, HordeMarshal> = {
  gunner: { id: 'gunner', name: 'Marshal Valcourt', epithet: 'the Gunner',
    description: `His guns fire canister (${CANISTER_POWER} damage at range 1) and deal +${MARSHAL_POWER} damage per figure.` },
  hammer: { id: 'hammer', name: 'General Adler', epithet: 'the Hammer',
    description: `+${OPENING_BARRAGE_ORDERS} attack orders on each of his first ${OPENING_TURNS} turns.` },
  anvil: { id: 'anvil', name: 'Marshal Brandt', epithet: 'the Anvil', description: '+1 attack order every turn.' },
  raider: { id: 'raider', name: 'Count Orsini', epithet: 'the Raider',
    description: `His cavalry ride with +1 figure (max 5) and +${MARSHAL_POWER} damage per figure.` },
  colonel: { id: 'colonel', name: 'The Grey Colonel', epithet: 'of the Grey Legion',
    description: `${COLONEL_ELITES} of his regiments are Elites: +${ELITE_POWER} damage and +${ELITE_FIGURE_HP} health per figure, and they never fall back.` },
};

/** The marshal leading the run's current wave, if any. */
export function hordeMarshal(run: HordeRun): HordeMarshal | undefined {
  const index = MARSHAL_WAVES.indexOf(run.wave as typeof MARSHAL_WAVES[number]);
  const id = index < 0 ? undefined : run.marshals?.[index];
  return id && HORDE_MARSHALS[id];
}

/** Harder levels after a win, each adding its modifier to those below it. Winning at a level unlocks the next. */
export const HORDE_GLORY = [
  { title: 'Seasoned foe', description: 'Enemy regiments deal +2 damage per figure.' },
  { title: 'Lean camp', description: 'Two cards to choose from after a victory, not three.' },
  { title: 'Hard marches', description: 'From wave 3, every battle is a forced march.' },
  { title: 'Full ranks', description: 'Enemy regiments bring +1 figure (max 5).' },
  { title: 'Old soldiers', description: 'Every enemy regiment is a Veteran.' },
] as const;
export const MAX_GLORY = HORDE_GLORY.length;
export const GLORY_POWER = 2;
const glory = (run: Pick<HordeRun, 'glory'>, level: number) => (run.glory ?? 0) >= level;

/** Each wave and purpose draws its own stream, so one player's choices never shift another's offers. */
export function hordeRandom(run: Pick<HordeRun, 'seed' | 'wave'>, purpose: 'routes' | 'rewards' | 'cards' | 'start' | 'weather'): () => number {
  if (run.seed === undefined) return Math.random;
  let hash = 2166136261;
  for (const char of `${run.seed}:${run.wave}:${purpose}`) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  return seeded(hash);
}

/** A day's seed from its UTC date, YYYY-MM-DD. */
export function dailySeed(day: string): number {
  let hash = 2166136261;
  for (const char of `daily:${day}`) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  return hash >>> 0;
}

function shuffled<T>(items: readonly T[], random: () => number): T[] {
  const list = [...items];
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [list[i], list[j]] = [list[j]!, list[i]!];
  }
  return list;
}

/** Three of the commanders, the same three for everyone on a daily run. */
export function chooseHordeCommanders(seed?: number): HordeCommander[] {
  return shuffled(Object.values(HORDE_COMMANDERS), hordeRandom({ seed, wave: 0 }, 'start')).slice(0, COMMANDER_CHOICES);
}

export type HordeArmyId = 'line' | 'cavalry' | 'battery' | 'columns' | 'siege' | 'raiders' | 'woods' | 'natives';

export interface HordeArmy {
  readonly id: HordeArmyId;
  readonly title: string;
  readonly description: string;
  /** Regiment types repeat in this order as the enemy army grows. */
  readonly pattern: readonly UnitType[];
  /** Extra spoils of victory over this army, on top of the usual recruit and XP. */
  readonly captured?: UnitType;
  readonly experience?: number;
  /** Twists built from existing rules: canister guns, extra orders on the enemy's opening turns, woods along its home row. */
  readonly canister?: boolean;
  readonly openingOrders?: number;
  readonly dugIn?: boolean;
  /** Fought on wooded frontier ground instead of an open field. */
  readonly frontier?: boolean;
  /** Its cavalry are mounted braves: never pinned by an enemy line. */
  readonly braves?: boolean;
}

/** Every pattern puts at least two regiments that aren't guns in its first three: the smallest waves have three regiments,
 *  and an army left with only guns has lost, so one fallen musketeer regiment must not end a battle. */
export const HORDE_ARMIES: Record<HordeArmyId, HordeArmy> = {
  line: { id: 'line', title: 'Line Regiments', description: 'A balanced mix of musketeers, cavalry and guns.',
    pattern: ['infantry', 'cavalry', 'artillery', 'infantry'] },
  cavalry: { id: 'cavalry', title: 'Cavalry Screen', description: 'Fast riders that hunt exposed guns and flanks.',
    pattern: ['cavalry', 'infantry', 'cavalry', 'cavalry', 'artillery'], captured: 'cavalry', experience: 1 },
  battery: { id: 'battery', title: 'Gun Line', description: 'Massed guns behind a thin musketeer screen.',
    pattern: ['infantry', 'artillery', 'infantry', 'artillery', 'cavalry'], captured: 'artillery' },
  columns: { id: 'columns', title: 'Massed Columns', description: 'Deep musketeer columns, little support.',
    pattern: ['infantry', 'infantry', 'cavalry', 'infantry', 'infantry', 'artillery'] },
  // Short one-liners: route cards must fit a 360px-wide phone.
  siege: { id: 'siege', title: 'Siege Train', description: `Guns fire canister: ${CANISTER_POWER} damage at range 1.`,
    pattern: ['artillery', 'infantry', 'cavalry', 'artillery', 'artillery', 'infantry'], captured: 'artillery', experience: 1, canister: true },
  raiders: { id: 'raiders', title: 'Raiding Party', description: `Fast riders: +${OPENING_BARRAGE_ORDERS} attack orders on first ${OPENING_TURNS} turns.`,
    pattern: ['cavalry', 'cavalry', 'infantry', 'cavalry'], captured: 'cavalry', experience: 1, openingOrders: OPENING_BARRAGE_ORDERS },
  woods: { id: 'woods', title: 'Woods Screen', description: `Dug into woods: −${WOODS_COVER} per shot, no charge bonus.`,
    pattern: ['infantry', 'infantry', 'artillery', 'infantry', 'cavalry'], experience: 1, dugIn: true },
  natives: { id: 'natives', title: 'Native War Party', description: 'Warbands ambush from woods, never pinned.',
    pattern: ['warriors', 'warriors', 'cavalry', 'warriors'], captured: 'warriors', experience: 1, frontier: true, braves: true },
};

/** A dug-in army fights from woods across its whole home row; the rest of the field is unchanged. */
export const dugInTerrain = (terrain: TerrainMap): TerrainMap =>
  terrain.map((row, r) => r === terrain.length - 1 ? row.map(() => 'woods' as const) : row);

/** What winning a route's battle earns on top of the usual spoils: a choice of upgrade or reinforcement cards,
 *  or a camp that heals the whole army. */
export type HordeReward = 'upgrade' | 'reinforcements' | 'camp';
export const HORDE_REWARDS: readonly HordeReward[] = ['upgrade', 'reinforcements', 'camp'];

/** A forced march brings the enemy reinforcements, and its victors greater spoils. */
export interface HordePlan {
  readonly army: HordeArmyId;
  readonly terrain: TerrainMap;
  readonly forced?: boolean;
  readonly objective?: 'hold';
  /** Missing on the opening battle and in saves from before route rewards: an upgrade. */
  readonly reward?: HordeReward;
  /** The battle's weather; missing means clear skies (always on the opening battle). */
  readonly weather?: Weather;
}

/** Chance that a route's battle is fought in fog, rain or mud rather than clear skies. */
export const WEATHER_CHANCE = 0.5;

export const hordeReward = (plan: HordePlan | undefined): HordeReward => plan?.reward ?? 'upgrade';
/** Experience for every regiment after a camp. */
export const CAMP_EXPERIENCE = 1;

/** The run ends in victory once this wave is cleared. */
export const HORDE_FINAL_WAVE = 10;
export const HORDE_HOLD_TURNS = 5;
export const isFinalWave = (run: HordeRun) => run.wave >= HORDE_FINAL_WAVE;

/** The final wave brings extra regiments, all of them Veterans. */
export const FINAL_WAVE_REGIMENTS = 2;

const FORCED_MARCH_REGIMENTS = 2;
const enemyRegiments = (wave: number, forced?: boolean) => Math.min(24, wave + 2 + (forced ? FORCED_MARCH_REGIMENTS : 0)
  + (wave >= HORDE_FINAL_WAVE ? FINAL_WAVE_REGIMENTS : 0));

/** A held line draws one more enemy regiment: the enemy must come on, so it comes stronger. */
export const HOLD_REGIMENTS = 1;
/** Enemy regiments in the plan's battle. */
export const hordeEnemyRegiments = (run: HordeRun, plan: HordePlan) =>
  Math.min(24, enemyRegiments(run.wave, plan.forced) + (plan.objective === 'hold' ? HOLD_REGIMENTS : 0));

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

/** Replacements after a victory: none for the Old Guard. */
const replacementCount = (run: HordeRun) => run.commander && HORDE_COMMANDERS[run.commander].replacements === false ? 0 : hordeRecruits(run.plan);
const fallbackType = (run: HordeRun): UnitType => (run.commander && HORDE_COMMANDERS[run.commander].fallback) ?? 'infantry';
const conscriptCount = (run: HordeRun) => (run.commander && HORDE_COMMANDERS[run.commander].conscripts) ?? 0;

const REGIMENT_NAMES: Record<UnitType, string> = { infantry: 'musketeer regiment', cavalry: 'cavalry regiment', artillery: 'field gun', warriors: 'native warband' };
/** Each type as a body of troops, for the replacements fallback. */
const TROOP_NAMES: Record<UnitType, string> = { infantry: 'musketeers', cavalry: 'cavalry', artillery: 'field guns', warriors: 'native warriors' };
export const regimentCount = (type: UnitType, count: number) => `${count} ${REGIMENT_NAMES[type]}${count === 1 ? '' : 's'}`;

/** Everything a victory in the plan's battle brings, as plain gains so two routes compare at a glance.
 *  A full army gains new regiments only to refill its losses. */
export function hordeSpoils(run: HordeRun, plan: HordePlan): string[] {
  const recruits = replacementCount({ ...run, plan }), captured = HORDE_ARMIES[plan.army].captured, conscripts = conscriptCount(run);
  const xp = `+${hordeExperience(plan)} XP per deployed survivor`;
  if (run.army.length >= 24) return [...recruits || captured || conscripts ? ['New regiments only to refill losses (24-regiment limit)'] : [], xp];
  const fallback = TROOP_NAMES[fallbackType(run)];
  const replacements = !recruits ? [] : recruits === 1 ? [`+1 replacement (your first loss, else ${fallback})`] : [`+${recruits} replacements (your first losses, else ${fallback})`];
  return [...replacements, ...conscripts ? [`+${conscripts} one-figure conscript${conscripts === 1 ? '' : 's'}`] : [],
    ...captured ? [`+1 ${captured === 'warriors' ? 'allied' : 'captured'} ${REGIMENT_NAMES[captured]}`] : [], xp];
}

export interface HordeCard {
  readonly id: string;
  readonly title: string;
  readonly description: string;
}

const CARDS: readonly HordeCard[] = [
// Lead with the effect; recruits always arrive with the army's upgrades, up to 24 regiments.
  { id: 'infantry-power', title: 'Drilled Musketeers', description: `+${CARD_POWER} damage per figure for all musketeers, new recruits too.` },
  { id: 'cavalry-power', title: 'Heavy Cavalry', description: `+${CARD_POWER} damage per figure for all cavalry, new recruits too.` },
  { id: 'artillery-power', title: 'Improved Guns', description: `+${CARD_POWER} damage per figure for all guns, new recruits too.` },
  { id: 'figures', title: 'Expanded Regiments', description: '+1 figure for every regiment, new recruits too. Max 5 figures.' },
  { id: 'infantry-reinforcements', title: 'Fresh Musketeers', description: '2 musketeer regiments join.' },
  { id: 'combined-reinforcements', title: 'Specialist Reinforcements', description: '1 cavalry and 1 field gun join.' },
  { id: 'orders', title: 'Staff Officers', description: `+1 attack order every turn, up to +${MAX_EXTRA_ORDERS}.` },
  { id: 'guard-cavalry', title: 'Guard Cuirassiers', description: 'An Elite heavy cavalry regiment joins. Once per run.' },
  { id: 'artillery-reinforcements', title: 'Grand Battery', description: '2 field guns join.' },
  { id: 'conscript-reinforcements', title: 'Conscription', description: '3 one-figure musketeer regiments join. Numbers, not quality.' },
  { id: 'barrage', title: 'Opening Barrage', description: `+${OPENING_BARRAGE_ORDERS} attack orders on each of your first ${OPENING_TURNS} turns of every battle.` },
  { id: 'canister', title: 'Canister Shot', description: `Guns deal ${CANISTER_POWER} damage per figure at range 1, up from ${ARTILLERY_POWER[1]}.` },
];

/** Doctrine cards are taken once per run and recorded as a buff flag of the same name. */
type Doctrine = 'barrage' | 'canister';
const isDoctrine = (id: string): id is Doctrine => id === 'barrage' || id === 'canister';
const taken = (run: HordeRun, id: string) => isDoctrine(id) && !!run.buffs[id];

function recruit(run: HordeRun, type: UnitType, level = 2): Unit {
  const maxLevel = Math.min(5, level + run.buffs.figures);
  return { ...createUnit(type, 1, maxLevel), maxLevel, experience: 0, powerBonus: run.buffs.power[type] ?? 0 };
}

/** Ready for the next battle with the figures it has: orders and battle flags reset, partial wounds cleared. */
export function readied({ shaken: _, advance: __, square: ___, alert: _a, volleyed: _v, shakenNext: _n, ...unit }: Unit): Unit {
  return { ...unit, wounds: 0, hasMoved: false, hasAttacked: false, movedSquares: 0 };
}

/** Healed back to full strength and ready for the next battle. */
export function rested(unit: Unit): Unit {
  return { ...readied(unit), level: unit.maxLevel ?? unit.level };
}

/** A run's ground: the Open Field's 4×5, always symmetric, or the classic 3×4. */
const hordeGround = (run: Pick<HordeRun, 'openField'>, symmetric: boolean, random: () => number): TerrainMap =>
  run.openField ? openFieldTerrain(random) : randomTerrain({ symmetric }, random);

export function startHorde(random?: () => number, options: { commander?: HordeCommanderId; seed?: number; glory?: number; openField?: boolean } = {}): HordeRun {
  const { commander, seed } = options;
  const level = Math.max(0, Math.min(MAX_GLORY, Math.floor(options.glory ?? 0)));
  const draw = random ?? hordeRandom({ seed, wave: 1 }, 'start');
  const general = commander && HORDE_COMMANDERS[commander];
  const run: HordeRun = { wave: 1, army: [], ...commander ? { commander } : {}, ...seed !== undefined ? { seed } : {},
    ...level ? { glory: level } : {}, ...options.openField ? { openField: true } : {},
    buffs: { power: { infantry: 0, cavalry: 0, artillery: 0, ...general?.power }, figures: 0,
      ...general?.canister ? { canister: true } : {}, ...general?.army.some(unit => unit.guard) ? { guard: true } : {} },
    // The opening battle is not chosen, so its ground is at least fair.
    plan: { army: 'line', terrain: hordeGround(options, true, draw) } };
  const marshals = commander ? { marshals: shuffled(Object.keys(HORDE_MARSHALS) as HordeMarshalId[], draw).slice(0, MARSHAL_WAVES.length) } : {};
  const army = (general?.army ?? SCENARIOS[0]!.army).map(({ type, level, ...rank }: HordeCommander['army'][number]) => {
    const unit = recruit(run, type, level);
    return { ...unit, ...rank.guard ? { id: `${GUARD_ID_PREFIX}${unit.id}` } : {}, ...rank.xp ? { experience: rank.xp } : {} };
  });
  return { ...run, ...marshals, army };
}

/** Two different battles to march into next; often one of them is a forced march. Each earns a different reward
 *  and often brings weather, each drawn from its own stream so the routes' own draws never shift.
 *  The final wave is the strongest battle of the run: both enemies come by forced march, for no reward but victory. */
export function chooseHordeRoutes(run: HordeRun, random: () => number = Math.random, rewards: () => number = hordeRandom(run, 'rewards'),
  skies: () => number = hordeRandom(run, 'weather')): HordePlan[] {
  const armies = Object.keys(HORDE_ARMIES) as HordeArmyId[];
  const first = armies.splice(Math.floor(random() * armies.length), 1)[0]!;
  const second = armies[Math.floor(random() * armies.length)]!;
  // Wave 2 is never a forced march: the young army could not survive twice its numbers.
  const hard = glory(run, 3) && run.wave >= 3;
  const march = (forced: boolean) => (forced || hard) && run.wave > 2 && forcedMarchRegiments(run.wave) ? { forced: true } : {};
  // The ground is drawn the same way for every army, so a dug-in army never shifts later draws.
  const ground = (army: HordeArmyId) => {
    const terrain = hordeGround(run, false, random);
    return HORDE_ARMIES[army].dugIn ? dugInTerrain(terrain) : HORDE_ARMIES[army].frontier ? frontierTerrain(terrain) : terrain;
  };
  // One draw per route: below WEATHER_CHANCE it picks the weather, so every kind is equally likely.
  const weather = () => {
    const roll = skies();
    return roll < WEATHER_CHANCE ? { weather: WEATHERS[Math.floor(roll / WEATHER_CHANCE * WEATHERS.length)]! } : {};
  };
  const plans: HordePlan[] = [
    { army: first, terrain: ground(first), ...march(isFinalWave(run)),
      ...([3, 6, 9].includes(run.wave) ? { objective: 'hold' as const } : {}), ...weather() },
    { army: second, terrain: ground(second), ...march(random() < 0.5 || isFinalWave(run)), ...weather() },
  ];
  if (isFinalWave(run)) return plans;
  const kinds = [...HORDE_REWARDS];
  const firstReward = kinds.splice(Math.floor(rewards() * kinds.length), 1)[0]!;
  const secondReward = kinds[Math.floor(rewards() * kinds.length)]!;
  return [{ ...plans[0]!, reward: firstReward }, { ...plans[1]!, reward: secondReward }];
}

/** The route card's lead line: what winning its battle earns beyond the usual spoils. */
export function hordeRewardText(run: HordeRun, plan: HordePlan): string {
  const cards = glory(run, 2) ? 2 : 3, reward = hordeReward(plan);
  if (reward === 'camp') return `Camp: every regiment heals to full, +${CAMP_EXPERIENCE} XP`;
  // Spoils join before the reward, so an army that may fill up warns that it would get upgrades instead.
  const joining = replacementCount({ ...run, plan }) + (HORDE_ARMIES[plan.army].captured ? 1 : 0) + conscriptCount(run);
  if (reward === 'reinforcements' && run.army.length < 24)
    return `Reinforcements: choose 1 of ${cards} sets of new regiments${run.army.length + joining >= 24 ? ' (upgrades if your army fills up)' : ''}`;
  return `Upgrade: choose 1 of ${cards} upgrades`;
}

export function chooseHordeRoute(run: HordeRun, plan: HordePlan): HordeRun {
  return { ...run, plan };
}

/** Both armies enter deployment in reserve; the caller commits the computer formation. */
export function createHordeBattle(run: HordeRun): GameState {
  const plan = run.plan ?? { army: 'line', terrain: run.openField ? openFieldTerrain() : CLASSIC_TERRAIN };
  const enemy = HORDE_ARMIES[plan.army], types = enemy.pattern;
  // A third of the enemy regiments gain a figure each wave, instead of the whole army every third wave.
  const level = (i: number) => Math.min(5, 2 + Math.floor((run.wave - 1 + i % 3) / 3) + (glory(run, 4) ? 1 : 0));
  const size = hordeEnemyRegiments(run, plan);
  const state = withTerrain(createDeploymentState({ name: `Horde ${hordeWaveName(run.wave).toLowerCase()}`,
    description: isFinalWave(run) ? 'Break the enemy\'s last and strongest army.' : 'Capture the enemy flag or destroy its army.',
    army: Array.from({ length: size }, (_, i) => ({ type: types[i % types.length]!, level: level(i) })) }, run.openField),
  enemy.dugIn ? dugInTerrain(plan.terrain) : plan.terrain);
  const orders = run.buffs.orders ?? 0, first = DEFAULT_AP + orders + (run.buffs.barrage ? OPENING_BARRAGE_ORDERS : 0);
  const marshal = hordeMarshal(run)?.id;
  // Each army's orders and canister are recorded per player, so a marshal's edge sits beside blue's upgrades.
  const extraOrders = { ...orders ? { 1: orders } : {}, ...marshal === 'anvil' ? { 2: 1 } : {} };
  // Opening edges don't stack: replays accept at most OPENING_BARRAGE_ORDERS per side.
  const redOpening = Math.min(OPENING_BARRAGE_ORDERS, Math.max(marshal === 'hammer' ? OPENING_BARRAGE_ORDERS : 0, enemy.openingOrders ?? 0));
  const openingOrders = { ...run.buffs.barrage ? { 1: OPENING_BARRAGE_ORDERS } : {}, ...redOpening ? { 2: redOpening } : {} };
  const canister = [...run.buffs.canister ? [1 as const] : [], ...marshal === 'gunner' || enemy.canister ? [2 as const] : []];
  // Wounds carry over between waves: only resting in reserve or a camp heals (completeHordeWave).
  return { ...state, p1Reserve: run.army.map(readied),
    ...(plan.objective === 'hold' ? { holdTurns: HORDE_HOLD_TURNS } : {}),
    ...(plan.weather ? { weather: plan.weather } : {}),
    // Blue opens the battle, so its first turn already carries the extra orders.
    ...(Object.keys(extraOrders).length ? { extraOrders } : {}),
    ...(Object.keys(openingOrders).length ? { openingOrders } : {}),
    ...(canister.length ? { canister } : {}),
    ...(first !== DEFAULT_AP ? { actionPoints: first, maxActionPoints: first } : {}),
    p2Reserve: state.p2Reserve.map((unit, i) => {
      const raider = marshal === 'raider' && unit.type === 'cavalry', level = raider ? Math.min(5, unit.level + 1) : unit.level;
      const experience = marshal === 'colonel' && i < COLONEL_ELITES ? ELITE_XP : isFinalWave(run) || glory(run, 5) ? VETERAN_XP : undefined;
      return { ...unit, ...enemy.braves && unit.type === 'cavalry' ? { id: `${BRAVE_ID_PREFIX}${unit.id}` } : {}, level, maxLevel: level,
        powerBonus: Math.floor((run.wave - 1) / 2) + (raider || (marshal === 'gunner' && unit.type === 'artillery') ? MARSHAL_POWER : 0)
          + (glory(run, 1) ? GLORY_POWER : 0),
        ...(experience ? { experience } : {}) };
    }) };
}

/** Only a finished blue victory earns recovery, experience, and a replacement.
 *  Replacements match the first regiments lost, so destroyed guns or cavalry can be rebuilt.
 *  A forced march adds experience and a second replacement; each army type adds its own spoils. */
/** Blue regiments still standing at the end of a battle, deployed or in reserve, by id. */
function survivors(finalState: GameState): Map<string, Unit> {
  const deployed = finalState.grid.flat().flatMap(square => square.units).filter(unit => unit.owner === 1 && unit.level > 0);
  return new Map([...finalState.p1Reserve.filter(unit => unit.owner === 1 && unit.level > 0), ...deployed].map(unit => [unit.id, unit]));
}

/** Regiments lost over the whole run, including the battle that ended it, win or lose. */
export function hordeRunLosses(run: HordeRun, finalState: GameState): number {
  const surviving = survivors(finalState);
  return (run.lost ?? 0) + run.army.filter(original => !surviving.has(original.id)).length;
}

/** Blue's survivors of a won battle, with experience for those that fought; and the regiments lost. Shared by Horde
 *  waves and campaign battles. The campaign heals every survivor; Horde (`heal: false`) heals only regiments that
 *  stayed in reserve all battle, and the rest keep the figures they lost. */
export function carryOverSurvivors(army: readonly Unit[], finalState: GameState, experience: number, heal = true): { army: Unit[]; lost: Unit[] } {
  const deployed = finalState.grid.flat().flatMap(square => square.units).filter(unit => unit.owner === 1 && unit.level > 0);
  const surviving = survivors(finalState);
  const fought = new Set(deployed.map(unit => unit.id));
  return {
    army: army.flatMap(original => {
      const survivor = surviving.get(original.id);
      if (!survivor) return [];
      const carried = { ...survivor, maxLevel: original.maxLevel ?? original.level,
        experience: (original.experience ?? 0) + (fought.has(original.id) ? experience : 0) };
      return [heal || !fought.has(original.id) ? rested(carried) : readied(carried)];
    }),
    lost: army.filter(original => !surviving.has(original.id)),
  };
}

export function completeHordeWave(run: HordeRun, finalState: GameState): HordeRun {
  if (finalState.phase !== 'game-over' || finalState.winner !== 1) return run;
  const carried = carryOverSurvivors(run.army, finalState, hordeExperience(run.plan), false), lost = carried.lost;
  // A camp heals every survivor and adds experience; the wave advances once the camp is broken (breakCamp).
  const army = hordeReward(run.plan) !== 'camp' ? carried.army
    : carried.army.map(unit => rested({ ...unit, experience: (unit.experience ?? 0) + CAMP_EXPERIENCE }));
  const captured = run.plan && HORDE_ARMIES[run.plan.army].captured;
  const joining = [...Array.from({ length: replacementCount(run) }, (_, i) => lost[i]?.type ?? fallbackType(run)), ...captured ? [captured] : []]
    .map(type => recruit(run, type));
  // Conscripts skip Expanded Regiments, as with the Conscription card.
  const conscripts = Array.from({ length: conscriptCount(run) }, () => ({ ...recruit(run, 'infantry'), level: 1, maxLevel: 1 }));
  return { ...run, ...run.commander || run.lost ? { lost: (run.lost ?? 0) + lost.length } : {},
    army: [...army, ...[...joining, ...conscripts].slice(0, Math.max(0, 24 - army.length))] };
}

/** The Guard is a rare late reward: offered after wave 5, at most once per run, never as a replacement.
 *  Even then it joins the card pool only GUARD_CHANCE of the time. */
const GUARD_WAVE = 5;
const GUARD_CHANCE = 0.25;
const guardAvailable = (run: HordeRun) => run.wave >= GUARD_WAVE && !run.buffs.guard && run.army.length < 24;

/** Cards that add regiments, offered by a Reinforcements route; every other card is an upgrade. */
const REINFORCEMENT_CARDS = ['infantry-reinforcements', 'combined-reinforcements', 'artillery-reinforcements', 'conscript-reinforcements'];

/** After a camp, the march goes on without a card. */
export const breakCamp = (run: HordeRun): HordeRun => ({ ...run, wave: run.wave + 1 });

/** The whole deck is shuffled with a fixed number of draws before ineligible cards are dropped, so on a daily
 *  run two armies eligible for the same cards are offered them in the same order. A full army offered
 *  reinforcements gets upgrades instead. */
export function chooseHordeCards(run: HordeRun, random: () => number = Math.random, reward: HordeReward = hordeReward(run.plan)): HordeCard[] {
  const guardRoll = random() < GUARD_CHANCE;
  const reinforcements = reward === 'reinforcements' && run.army.length < 24;
  return shuffled(CARDS, random).filter(card => REINFORCEMENT_CARDS.includes(card.id) === reinforcements)
    .filter(card => (card.id !== 'figures' || run.buffs.figures < 3)
    && (card.id !== 'orders' || (run.buffs.orders ?? 0) < MAX_EXTRA_ORDERS)
    && (!card.id.endsWith('reinforcements') || run.army.length < 24)
    && !taken(run, card.id)
    && (card.id !== 'guard-cavalry' || (guardAvailable(run) && guardRoll))).slice(0, glory(run, 2) ? 2 : 3);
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

const ROSTER_NAMES: Record<UnitType, readonly [string, string]> = { infantry: ['musketeer', 'musketeers'], cavalry: ['cavalry', 'cavalry'],
  artillery: ['gun', 'guns'], warriors: ['warband', 'warbands'] };

/** The army and its upgrades in two short lines for the camp, so an upgrade is chosen knowing what it reaches. */
export function hordeArmySummary(run: HordeRun): { army: string; upgrades: string } {
  const types = (['infantry', 'cavalry', 'artillery', 'warriors'] as const).map(type => [type, run.army.filter(unit => unit.type === type).length] as const)
    .filter(([, count]) => count).map(([type, count]) => `${count} ${ROSTER_NAMES[type][count === 1 ? 0 : 1]}`);
  const ranks = (['Guard', 'Elite', 'Veteran'] as const).map(rank => [rank, run.army.filter(unit => troopRank(unit) === rank).length] as const)
    .filter(([, count]) => count).map(([rank, count]) => `${count} ${rank}${count === 1 || rank === 'Guard' ? '' : 's'}`);
  const figures = run.army.reduce((sum, unit) => sum + unit.level, 0), full = run.army.reduce((sum, unit) => sum + (unit.maxLevel ?? unit.level), 0);
  const { buffs } = run;
  const upgrades = [
    ...(['infantry', 'cavalry', 'artillery'] as const).filter(type => buffs.power[type]).map(type => `${ROSTER_NAMES[type][1][0]!.toUpperCase()}${ROSTER_NAMES[type][1].slice(1)} +${buffs.power[type]}`),
    ...buffs.figures ? [`+${buffs.figures} figure${buffs.figures === 1 ? '' : 's'}`] : [],
    ...buffs.orders ? [`+${buffs.orders} order${buffs.orders === 1 ? '' : 's'}`] : [],
    ...buffs.barrage ? ['Barrage'] : [], ...buffs.canister ? ['Canister'] : [],
    ...run.glory ? [`Glory ${run.glory}`] : [], ...run.openField ? ['Open Field'] : [],
  ];
  return { army: `${run.army.length} regiments, ${figures === full ? figures : `${figures}/${full}`} figures: ${[...types, ...ranks].join(' · ')}`, upgrades: upgrades.join(' · ') };
}

// Ranks live in their own module so the ranked referee bundle needs no Horde data.
import { troopRank } from './ranks';
export { troopPowerBonus, troopRank } from './ranks';
