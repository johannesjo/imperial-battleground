// src/types.ts

export type Player = 1 | 2;

/** Warriors are Native American warbands. They appear only in Horde mode (the Native War Party and
 *  the allies it brings), never in scenarios, online or ranked battles. */
export type UnitType = 'infantry' | 'cavalry' | 'artillery' | 'warriors';

/** The order an assault is given with: cavalry alone charge, muskets and guns fire, mixed with cavalry they attack. */
export function assaultVerb(types: readonly UnitType[]): 'FIRE' | 'CHARGE' | 'ATTACK' {
  if (!types.length) return 'ATTACK';
  if (types.every(t => t === 'cavalry')) return 'CHARGE';
  // Warriors strike with musket, bow and tomahawk: neither a volley nor a charge.
  return types.includes('cavalry') || types.includes('warriors') ? 'ATTACK' : 'FIRE';
}

export interface Unit {
  readonly id: string;
  readonly type: UnitType;
  readonly owner: Player;
  level: number; // Surviving figures; each contributes one shot.
  experience?: number; // Horde victories survived while deployed.
  maxLevel?: number; // Full strength restored between horde waves.
  powerBonus?: number; // Permanent horde upgrades, damage per figure.
  wounds?: number; // Persistent damage to the next figure, from 0 to figureHp(unit) - 1.
  hasMoved: boolean; // reset each turn
  hasAttacked: boolean; // reset each turn
  movedSquares: number; // how many squares moved this turn (for cavalry charge)
  shaken?: boolean; // Broke formation: cannot attack during its army's next turn.
  advance?: Position; // Emptied enemy square this attacker may still advance into this turn.
  square?: boolean; // Musketeers formed square: cavalry barely hurt them, guns hurt them badly. Moving or breaking ends it.
  shakenNext?: boolean; // broken by a Stand to volley during its own turn, so it stays shaken through its army's next turn too.
  alert?: boolean; // musketeers standing to fire at the first enemy that moves next to them. Lapses at their army's next turn.
  volleyed?: boolean; // fired its Stand to volley in the enemy turn, so it sits out its army's next turn (cleared as that turn ends).
}

export interface Position {
  readonly col: number; // 0-2
  readonly row: number; // 0-3 for playable grid, -1 for P1 reserve, 4 for P2 reserve
}

export interface Square {
  readonly position: Position;
  readonly units: Unit[];
  readonly terrain?: 'plain' | 'woods' | 'hill' | 'farmhouse';
}

/** A row of the board: GRID_COLS squares, or OPEN_FIELD_COLS on the Open Field. */
export type GridRow = readonly Square[];

export interface GameState {
  readonly grid: readonly GridRow[]; // 4 rows of 3 columns (Open Field: 5 by 5)
  readonly p1Reserve: Unit[];
  readonly p2Reserve: Unit[];
  readonly currentPlayer: Player;
  readonly actionPoints: number;
  readonly maxActionPoints: number;
  /** Attack orders an army gains on top of DEFAULT_AP each turn (Horde Staff Officers card). */
  readonly extraOrders?: Partial<Record<Player, number>>;
  /** Attack orders an army gains on each of its first OPENING_TURNS turns (Horde Opening Barrage card, Red's opening edges). */
  readonly openingOrders?: Partial<Record<Player, number>>;
  /** Reserve attack orders an army has left for the whole battle (Scenario.reserveOrders for Red, which
   *  moves second). Its turns count them in actionPoints after the regular orders, so they are spent last. */
  readonly reserveOrders?: Partial<Record<Player, number>>;
  /** Armies whose guns fire canister at point-blank range (Horde Canister Shot card). */
  readonly canister?: readonly Player[];
  /** Horde defence objective: Blue wins after this many complete enemy turns. */
  readonly holdTurns?: number;
  readonly selectedSquare: Position | null;
  readonly phase: GamePhase;
  readonly turnNumber: number;
  readonly winner: Player | null;
  readonly combatLog: CombatLogEntry[];
  readonly deploymentReady?: readonly Player[];
  /** RULES_VERSION a battle was set up under. Online matches keep it in their immutable initial state;
   *  matches without it predate versioning and count as version 1. */
  readonly rules?: number;
  /** Open Field variant (Solo and Pass & Play only): a wider board (see OPEN_FIELD_COLS), shoves and long guns.
   *  Absent in ordinary, online and ranked battles. */
  readonly openField?: true;
  /** The battle's weather (Horde only, drawn per route): see Weather. Absent in ordinary, online and ranked battles. */
  readonly weather?: Weather;
}

/** Battle conditions. Each hampers one arm, so whether a route's weather helps depends on the armies:
 *  fog blinds guns, rain soaks musket powder, mud slows cavalry and warriors. */
export type Weather = 'fog' | 'rain' | 'mud';
export const WEATHERS: readonly Weather[] = ['fog', 'rain', 'mud'];
/** Fog: field guns fire only at the next tile in their column. */
export const FOG_GUN_RANGE = 1;
/** Rain: musketeers' damage per figure is lowered by this, whether they attack, fire back or stand to. */
export const RAIN_MUSKET_PENALTY = 6;
/** The troops each weather hampers. */
export const WEATHER_HAMPERS: Record<Weather, readonly UnitType[]> = { fog: ['artillery'], rain: ['infantry'], mud: ['cavalry', 'warriors'] };
/** A short name and the rule in a few words, for route cards, the status bar and battle notes. */
export const WEATHER_TEXT: Record<Weather, { name: string; rule: string }> = {
  fog: { name: 'Fog', rule: `guns fire only ${FOG_GUN_RANGE} tile` },
  rain: { name: 'Rain', rule: `musketeers −${RAIN_MUSKET_PENALTY} damage` },
  mud: { name: 'Mud', rule: 'cavalry & warriors move 1 tile' },
};

export type GamePhase = 'deployment' | 'deployment-handoff' | 'scenario-select' | 'playing' | 'handoff' | 'game-over' | 'retreat-confirm';

export interface Scenario {
  readonly name: string;
  readonly description: string;
  readonly army: ReadonlyArray<{ type: UnitType; level: number }>;
  /** Reserve attack orders for Red, which moves second (at most MAX_RESERVE_ORDERS); see GameState.reserveOrders. */
  readonly reserveOrders?: number;
}

export const SCENARIOS: readonly Scenario[] = [
  {
    name: 'Border Clash',
    description: '3 regiments a side · quick',
    reserveOrders: 2,
    army: [
      { type: 'infantry', level: 2 },
      { type: 'cavalry', level: 2 },
      { type: 'artillery', level: 2 },
    ],
  },
  {
    name: 'Battle Lines',
    description: '7 regiments a side · reserves',
    reserveOrders: 2,
    army: [
      { type: 'infantry', level: 3 },
      { type: 'infantry', level: 2 },
      { type: 'infantry', level: 2 },
      { type: 'cavalry', level: 3 },
      { type: 'cavalry', level: 2 },
      { type: 'artillery', level: 3 },
      { type: 'artillery', level: 2 },
    ],
  },
  {
    name: 'Grand Assault',
    description: '12 regiments a side · batteries',
    reserveOrders: 1,
    army: [
      { type: 'infantry', level: 3 },
      { type: 'infantry', level: 3 },
      { type: 'infantry', level: 2 },
      { type: 'infantry', level: 2 },
      { type: 'infantry', level: 2 },
      { type: 'cavalry', level: 3 },
      { type: 'cavalry', level: 3 },
      { type: 'cavalry', level: 2 },
      { type: 'cavalry', level: 2 },
      { type: 'artillery', level: 3 },
      { type: 'artillery', level: 2 },
      { type: 'artillery', level: 2 },
    ],
  },
];

export interface CombatLogEntry {
  readonly turn: number;
  readonly player: Player;
  readonly action: string;
  readonly details: string;
}

export interface AttackResult {
  readonly attackerIds: string[];
  readonly attackerSquares: Position[];
  readonly targetSquare: Position;
  readonly totalShots: number;
  readonly power: number;
  readonly damagePoints: number;
  readonly bonuses: BonusType[];
  readonly unitDamage: Array<{ unitId: string; damage: number; healthDamage: number; remainingHealth: number; wounds: number; figureHp: number; destroyed: boolean }>;
  readonly hasMelee: boolean;
  readonly hasArtillery: boolean;
  readonly retreats?: Position[];
  readonly retreatMoves?: Array<{ unitId: string; to: Position }>;
  /** Broken regiments with no room to fall back, each losing one more figure. */
  readonly cornered?: string[];
  /** Attackers that may advance into the emptied target square this turn. */
  readonly advanceIds?: string[];
  /** Losses among the attackers from the front defender that held the tile and fired back. */
  readonly returnFire?: AttackResult['unitDamage'];
  /** The attacking tile that took the return fire. */
  readonly returnFireSquare?: Position;
  /** Musketeers standing to fired at regiments that moved next to them (the target square). */
  readonly overwatch?: true;
  /** Open Field: the front regiment that held against a cavalry charge, driven one tile on (`to`), or shaken where it had no room. */
  readonly shove?: { unitId: string; to?: Position };
}

export type BonusType =
  | 'combined-arms-2'
  | 'combined-arms-3'
  | 'flanking-2'
  | 'flanking-3'
  | 'cavalry-charge';

/** Version of the battle rules. Bump it in the same change as any rule that alters outcomes or
 *  fingerprints (combat, movement, terrain, retreats, scenarios, starting armies, state shape): online
 *  and ranked matches record the version they began under (GameState.rules) and are only continued by
 *  clients and a referee on that version, and replays carry it. rules-version.test.ts flags such changes.
 *  Presentation-only changes (art, text, sound, AI) need no bump. See docs/online-play.md. */
export const RULES_VERSION = 9;

// Constants
export const GRID_COLS = 3;
export const GRID_ROWS = 4;
export const MAX_STACK_SLOTS = 6;
export const MAX_UNITS_PER_SQUARE = 3;
export const DEFAULT_AP = 2;
export const MAX_EXTRA_ORDERS = 2;
export const OPENING_BARRAGE_ORDERS = 2;
/** Most reserve attack orders a scenario gives Red (Scenario.reserveOrders). Red moves second, so it holds
 *  them for the whole battle, to spend on any turn once its regular orders are used: moving first otherwise
 *  wins more often. Each scenario's number is tuned with scripts/balance.ts. */
export const MAX_RESERVE_ORDERS = 2;
/** Opening orders last this many turns per army: the armies rarely meet before their second turn. */
export const OPENING_TURNS = 2;
export const BASE_POWER = 16;
export const MIN_POWER = 2;
export const MAX_POWER = 36;
export const FIGURE_HP = 40;
/** Horde ranks: XP needed, extra damage and extra health per figure. Elites are rare and hold their ground. */
export const VETERAN_XP = 2;
export const ELITE_XP = 6;
export const VETERAN_POWER = 3;
export const ELITE_POWER = 10;
export const VETERAN_FIGURE_HP = 5;
export const ELITE_FIGURE_HP = 20;

export const UNIT_STACK_COST: Record<UnitType, number> = {
  infantry: 1,
  cavalry: 2,
  artillery: 2,
  warriors: 1,
};

// Fixed artillery damage per figure at ranges one to three. Two tiles out is the sweet spot;
// point-blank guns still hurt, while long-range fire stays weak, or opening barrages favour the army moving first.
export const ARTILLERY_POWER: Record<number, number> = {
  1: 12,
  2: 20,
  3: 6,
};
/** The Open Field's guns, ranges one to four: poor at point-blank, best at two tiles, still good at three. Four tiles
 *  is home row to home row, the only shot on turn one, so it stays a flat few points or the first army gains too much. */
export const OPEN_FIELD_ARTILLERY_POWER: Record<number, number> = {
  1: 2,
  2: 20,
  3: 12,
  4: 3,
};
/** From this distance guns deal a flat OPEN_FIELD_ARTILLERY_POWER: no hill, square or rank bonus. */
export const LONG_GUN_RANGE = 4;

export const BONUS_VALUES: Record<BonusType, number> = {
  'combined-arms-2': 6,
  'combined-arms-3': 10,
  'flanking-2': 10,
  'flanking-3': 20,
  'cavalry-charge': 6,
};

/** Terrain: woods cover per incoming shot, and extra damage per shot for field guns on a hill. */
export const WOODS_COVER = 6;
export const HILL_GUN_POWER = 8;
/** Farmhouse garrisons get stronger cover than woods. */
export const FARMHOUSE_COVER = 8;
/** Incoming damage per shot is reduced by the target square's cover. */
export const TERRAIN_COVER: Partial<Record<NonNullable<Square['terrain']>, number>> = { woods: WOODS_COVER, farmhouse: FARMHOUSE_COVER };

/** Return fire: damage per figure that the front defender (not a gun) holding its tile deals back to the attackers beside it. */
export const RETURN_FIRE_POWER = 12;

/** Open Field: a 4×5 board, so flanks, approach routes and the ground between the armies matter. Four columns, not five,
 *  keep regiments large enough to tap on a portrait phone. */
export const OPEN_FIELD_COLS = 4;
export const OPEN_FIELD_ROWS = 5;
/** Stand to: damage per figure when musketeers on alert fire at an enemy moving next to them. */
export const OVERWATCH_POWER = 16;

/** Horde Canister Shot: point-blank gun damage per figure, instead of ARTILLERY_POWER[1]. */
export const CANISTER_POWER = 20;

/** Infantry square: each rider deals less damage, each gun more. Forming one costs an attack order. */
export const SQUARE_CAVALRY_COVER = 12;
export const SQUARE_GUN_POWER = 10;

/** Native warriors: damage per figure from an ambush out of woods, and the penalty for fighting
 *  from open ground against massed musket fire. */
export const AMBUSH_POWER = 8;
export const OPEN_GROUND_PENALTY = 4;

// Exposed artillery takes extra damage from line troops.
export const ARTILLERY_VULNERABILITY_POWER = 4; // +4 damage per attacking line figure

export interface SquarePreview {
  readonly type: 'move' | 'attack' | 'selected';
  readonly apCost?: number;
  readonly hasMelee?: boolean;
  readonly hasArtillery?: boolean;
  readonly totalShots?: number;
  readonly lineShots?: number;
  readonly gunShots?: number;
  readonly bonuses?: BonusType[];
  readonly damage?: number;
  readonly attackerSquares?: Position[];
  readonly casualties?: number;
  readonly retreatCount?: number;
  readonly corneredCount?: number;
  /** Figures and health the attackers lose to return fire. */
  readonly returnLosses?: number;
  readonly returnDamage?: number;
  readonly healthDamage?: number;
  readonly terrainNotes?: string[];
  readonly roleNotes?: string[];
  readonly unitDamage?: AttackResult['unitDamage'];
  readonly retreatMoves?: Array<{ unitId: string; to: Position }>;
  readonly shove?: AttackResult['shove'];
  readonly retreatGhosts?: Array<{ unit: Unit; to: Position; slotIndex: number; formationSize: number }>;
  readonly pools?: Array<{ unitId: string; type: UnitType; brave?: true; shots: number; power: number; distance?: number; modifiers: string[] }>;
  readonly damagePoints?: number;
  /** The army the assault would win the battle for, if it ends the battle. */
  readonly decides?: Player | null;
}
