// src/types.ts
var SCENARIOS = [
  {
    name: "Border Clash",
    description: "3 regiments a side · quick",
    reserveOrders: 2,
    army: [
      { type: "infantry", level: 2 },
      { type: "cavalry", level: 2 },
      { type: "artillery", level: 2 }
    ]
  },
  {
    name: "Battle Lines",
    description: "7 regiments a side · reserves",
    reserveOrders: 2,
    army: [
      { type: "infantry", level: 3 },
      { type: "infantry", level: 2 },
      { type: "infantry", level: 2 },
      { type: "cavalry", level: 3 },
      { type: "cavalry", level: 2 },
      { type: "artillery", level: 3 },
      { type: "artillery", level: 2 }
    ]
  },
  {
    name: "Grand Assault",
    description: "12 regiments a side · batteries",
    reserveOrders: 1,
    army: [
      { type: "infantry", level: 3 },
      { type: "infantry", level: 3 },
      { type: "infantry", level: 2 },
      { type: "infantry", level: 2 },
      { type: "infantry", level: 2 },
      { type: "cavalry", level: 3 },
      { type: "cavalry", level: 3 },
      { type: "cavalry", level: 2 },
      { type: "cavalry", level: 2 },
      { type: "artillery", level: 3 },
      { type: "artillery", level: 2 },
      { type: "artillery", level: 2 }
    ]
  }
];
var RULES_VERSION = 7;
var GRID_COLS = 3;
var GRID_ROWS = 4;
var MAX_UNITS_PER_SQUARE = 3;
var DEFAULT_AP = 2;
var OPENING_TURNS = 2;
var BASE_POWER = 16;
var MIN_POWER = 2;
var MAX_POWER = 36;
var FIGURE_HP = 40;
var VETERAN_XP = 2;
var ELITE_XP = 6;
var VETERAN_POWER = 3;
var ELITE_POWER = 10;
var VETERAN_FIGURE_HP = 5;
var ELITE_FIGURE_HP = 20;
var ARTILLERY_POWER = {
  1: 12,
  2: 20,
  3: 6
};
var BONUS_VALUES = {
  "combined-arms-2": 6,
  "combined-arms-3": 10,
  "flanking-2": 10,
  "flanking-3": 20,
  "cavalry-charge": 6
};
var WOODS_COVER = 6;
var HILL_GUN_POWER = 8;
var FARMHOUSE_COVER = 8;
var TERRAIN_COVER = { woods: WOODS_COVER, farmhouse: FARMHOUSE_COVER };
var RETURN_FIRE_POWER = 12;
var OPEN_FIELD_COLS = 5;
var OPEN_FIELD_ROWS = 5;
var OVERWATCH_POWER = 16;
var CANISTER_POWER = 20;
var SQUARE_CAVALRY_COVER = 12;
var SQUARE_GUN_POWER = 10;
var AMBUSH_POWER = 8;
var OPEN_GROUND_PENALTY = 4;
var ARTILLERY_VULNERABILITY_POWER = 4;

// src/combat.ts
function calculateBonuses(attackersBySquare) {
  const bonuses = [];
  const allAttackers = [...attackersBySquare.values()].flat();
  const types = new Set(allAttackers.map((u) => u.type));
  if (types.size >= 3) {
    bonuses.push("combined-arms-3");
  } else if (types.size === 2) {
    bonuses.push("combined-arms-2");
  }
  const cols = new Set(attackersBySquare.keys());
  if (cols.size >= 3) {
    bonuses.push("flanking-3");
  } else if (cols.size >= 2) {
    bonuses.push("flanking-2");
  }
  const hasChargingCav = allAttackers.some((u) => u.type === "cavalry" && u.hasMoved && u.movedSquares === 1);
  if (hasChargingCav) {
    bonuses.push("cavalry-charge");
  }
  return bonuses;
}
function calculatePower(bonuses) {
  const bonusTotal = bonuses.reduce((sum, b) => sum + BONUS_VALUES[b], 0);
  const raw = BASE_POWER + bonusTotal;
  return Math.max(MIN_POWER, Math.min(MAX_POWER, raw));
}
function getArtilleryPower(distance) {
  return ARTILLERY_POWER[distance] ?? 0;
}
function defenceOrder(units) {
  const rank = { infantry: 0, warriors: 1, cavalry: 2, artillery: 3 };
  return [...units].sort((a, b) => rank[a.type] - rank[b.type]);
}
var figureHp = (unit) => {
  const experience = unit.experience ?? 0;
  return FIGURE_HP + (experience >= ELITE_XP ? ELITE_FIGURE_HP : experience >= VETERAN_XP ? VETERAN_FIGURE_HP : 0);
};
var isElite = (unit) => (unit.experience ?? 0) >= ELITE_XP;
var BRAVE_ID_PREFIX = "brave-";
var isBrave = (unit) => unit.type === "cavalry" && unit.id.startsWith(BRAVE_ID_PREFIX);
var isNative = (unit) => unit.type === "warriors" || isBrave(unit);
function returnFireShooter(defenders) {
  const front = defenceOrder(defenders)[0];
  return front && !front.shaken && front.type !== "artillery" ? front : undefined;
}
var remainingHealth = (unit) => unit.level * figureHp(unit) - (unit.wounds ?? 0);
function distributeDamage(points, defenders) {
  let remaining = points;
  const result = [];
  for (const unit of defenceOrder(defenders)) {
    const healthDamage = Math.min(remaining, remainingHealth(unit));
    if (healthDamage <= 0)
      break;
    const health = remainingHealth(unit) - healthDamage;
    const hp = figureHp(unit);
    const level = Math.ceil(health / hp);
    result.push({
      unitId: unit.id,
      healthDamage,
      damage: unit.level - level,
      remainingHealth: health,
      wounds: level * hp - health,
      figureHp: hp,
      destroyed: health === 0
    });
    remaining -= healthDamage;
  }
  return result;
}

// src/game-state.ts
var nextId = 0;
function createUnit(type, owner, level) {
  return {
    id: `${owner}-${type}-${++nextId}`,
    type,
    owner,
    level,
    hasMoved: false,
    hasAttacked: false,
    movedSquares: 0
  };
}
function createSquare(col, row) {
  return { position: { col, row }, units: [] };
}
function createGrid(cols = GRID_COLS, rows = GRID_ROWS) {
  return Array.from({ length: rows }, (_, r) => Array.from({ length: cols }, (_2, c) => createSquare(c, r)));
}
var boardCols = (state) => state.grid[0]?.length ?? GRID_COLS;
var boardRows = (state) => state.grid.length || GRID_ROWS;
var flagCol = (state) => Math.floor(boardCols(state) / 2);
var flagSquare = (state, player) => ({ col: flagCol(state), row: getHomeRow(player, state) });
var inBounds = (state, pos) => pos.col >= 0 && pos.row >= 0 && pos.col < boardCols(state) && pos.row < boardRows(state);
function createArmy(owner, config) {
  if (config) {
    return config.map(({ type, level }) => createUnit(type, owner, level));
  }
  return [
    createUnit("infantry", owner, 3),
    createUnit("infantry", owner, 2),
    createUnit("infantry", owner, 2),
    createUnit("cavalry", owner, 3),
    createUnit("cavalry", owner, 2),
    createUnit("artillery", owner, 3),
    createUnit("artillery", owner, 2)
  ];
}
function createInitialState(scenario, openField = false) {
  return {
    grid: openField ? createGrid(OPEN_FIELD_COLS, OPEN_FIELD_ROWS) : createGrid(),
    ...openField ? { openField: true } : {},
    p1Reserve: scenario ? createArmy(1, scenario.army) : [],
    p2Reserve: scenario ? createArmy(2, scenario.army) : [],
    currentPlayer: 1,
    actionPoints: DEFAULT_AP,
    maxActionPoints: DEFAULT_AP,
    selectedSquare: null,
    phase: scenario ? "playing" : "scenario-select",
    turnNumber: 1,
    winner: null,
    combatLog: []
  };
}
function reserveLeft(state) {
  return Math.min(state.reserveOrders?.[state.currentPlayer] ?? 0, state.actionPoints);
}
function ordersLeft(state) {
  const reserve = reserveLeft(state);
  return { regular: state.actionPoints - reserve, reserve };
}
function getSquare(state, pos) {
  const row = state.grid[pos.row];
  if (!row)
    return;
  return row[pos.col];
}
function getReserve(state, player) {
  return player === 1 ? state.p1Reserve : state.p2Reserve;
}
function getHomeRow(player, state) {
  return player === 1 ? 0 : (state ? boardRows(state) : GRID_ROWS) - 1;
}
function createBattleState(scenario) {
  let state = createInitialState(scenario);
  state = { ...state, grid: state.grid.map((row, r) => row.map((sq, c) => ({
    ...sq,
    terrain: r === 1 && c === 0 || r === 2 && c === 2 ? "woods" : r === 0 && c === 2 || r === 3 && c === 0 ? "hill" : "plain"
  }))) };
  for (const player of [1, 2]) {
    const army = getReserve(state, player);
    const grandBattle = scenario.army.length > 7;
    const deployed = grandBattle ? army.filter((_, i) => [0, 1, 2, 5, 6, 7, 9, 10, 11].includes(i)) : army.slice(0, 6);
    const columns = scenario.army.length === 3 ? [0, 2, 1] : [1, 0, 2, 0, 2, 1, 1, 0, 2];
    const positions = deployed.map((_, i) => ({
      col: player === 1 ? columns[i] : 2 - columns[i],
      row: grandBattle && i < 2 ? player === 1 ? 1 : 2 : getHomeRow(player)
    }));
    const grid = state.grid.map((row, r) => row.map((sq, c) => ({
      ...sq,
      units: [...sq.units, ...deployed.filter((_, i) => positions[i].col === c && positions[i].row === r)]
    })));
    state = { ...state, grid, [player === 1 ? "p1Reserve" : "p2Reserve"]: army.filter((u) => !deployed.includes(u)) };
  }
  return state;
}

// src/rules.ts
function canEnterTerrain(state, pos, unit) {
  return getSquare(state, pos)?.terrain !== "farmhouse" || unit.type === "infantry";
}
function canFitInSquare(state, pos, unit) {
  const sq = getSquare(state, pos);
  if (!sq || !canEnterTerrain(state, pos, unit))
    return false;
  return sq.units.length < MAX_UNITS_PER_SQUARE && sq.units.every((u) => u.owner === unit.owner);
}
var ORTHOGONAL = [
  { col: 0, row: -1 },
  { col: 0, row: 1 },
  { col: -1, row: 0 },
  { col: 1, row: 0 }
];
var forcedMarch = (state, unit) => state.cards?.march === unit.id && unit.type === "infantry";
var feinting = (state, unit) => state.cards?.feint === unit.id && !unit.hasMoved;
function getValidMoves(state, unit, from) {
  if (unit.owner !== state.currentPlayer)
    return [];
  const advance = unit.advance && canFitInSquare(state, unit.advance, unit) ? [unit.advance] : [];
  if (feinting(state, unit)) {
    const moves = stepMoves(state, unit, from);
    return [...moves, ...advance.filter((a) => !moves.some((m) => m.col === a.col && m.row === a.row))];
  }
  if (unit.advance)
    return advance;
  if (unit.hasMoved || unit.hasAttacked)
    return [];
  return stepMoves(state, unit, from);
}
function stepMoves(state, unit, from) {
  const moves = [];
  const homeRow = getHomeRow(unit.owner, state);
  const engaged = isEngaged(state, from, unit.owner);
  const allowed = (pos) => isNative(unit) || !engaged || !isEngaged(state, pos, unit.owner);
  if (unit.type === "artillery") {
    for (const dir of ORTHOGONAL) {
      const to = { col: from.col + dir.col, row: from.row + dir.row };
      if (inBounds(state, to) && to.row === homeRow && canFitInSquare(state, to, unit) && allowed(to)) {
        moves.push(to);
      }
    }
    return moves;
  }
  if (unit.type === "infantry" && !forcedMarch(state, unit)) {
    for (const dir of ORTHOGONAL) {
      const to = { col: from.col + dir.col, row: from.row + dir.row };
      if (inBounds(state, to) && canFitInSquare(state, to, unit) && allowed(to)) {
        moves.push(to);
      }
    }
    return moves;
  }
  if (isFast(unit) || forcedMarch(state, unit)) {
    for (const dir of ORTHOGONAL) {
      const step1 = { col: from.col + dir.col, row: from.row + dir.row };
      if (!inBounds(state, step1) || !allowed(step1))
        continue;
      if (canFitInSquare(state, step1, unit))
        moves.push(step1);
      if (hasEnemyUnits(state, step1, unit.owner) || !canEnterTerrain(state, step1, unit) || isEngaged(state, step1, unit.owner))
        continue;
      for (const dir2 of ORTHOGONAL) {
        if (dir2.col === -dir.col && dir2.row === -dir.row)
          continue;
        const step2 = { col: step1.col + dir2.col, row: step1.row + dir2.row };
        if (inBounds(state, step2) && canFitInSquare(state, step2, unit) && allowed(step2) && !moves.some((m) => m.col === step2.col && m.row === step2.row)) {
          moves.push(step2);
        }
      }
    }
    return moves;
  }
  return moves;
}
var isFast = (unit) => unit.type === "cavalry" || unit.type === "warriors";
function getValidGroupMoves(state, units, from) {
  if (units.length < 2)
    return [];
  const advance = units[0].advance;
  if (advance && units.every((u) => u.advance?.col === advance.col && u.advance.row === advance.row)) {
    const sq = getSquare(state, advance);
    return sq && units.every((u) => canFitInSquare(state, advance, u)) && sq.units.length + units.length <= MAX_UNITS_PER_SQUARE ? [advance] : [];
  }
  if (units.some((u) => u.hasMoved || u.hasAttacked))
    return [];
  const allFast = units.every(isFast);
  const candidates = getValidMoves(state, units[0], from);
  return candidates.filter((to) => (allFast || Math.abs(to.col - from.col) + Math.abs(to.row - from.row) === 1) && units.every((unit) => getValidMoves(state, unit, from).some((p) => p.col === to.col && p.row === to.row)) && (getSquare(state, to)?.units.length ?? 3) + units.length <= MAX_UNITS_PER_SQUARE);
}
function canDeploy(state, player, target) {
  const homeRow = getHomeRow(player, state);
  if (target.row !== homeRow)
    return false;
  if (!inBounds(state, target))
    return false;
  const sq = getSquare(state, target);
  if (!sq || sq.terrain === "farmhouse")
    return false;
  return sq.units.length < MAX_UNITS_PER_SQUARE && sq.units.every((u) => u.owner === player);
}
function canUnitAttack(unit) {
  if (unit.hasAttacked || unit.shaken)
    return false;
  if (unit.type === "infantry" && unit.hasMoved)
    return false;
  if (unit.type === "artillery" && unit.hasMoved)
    return false;
  if (isFast(unit) && unit.hasMoved && unit.movedSquares > 1)
    return false;
  return true;
}
function hasEnemyUnits(state, pos, attackerOwner) {
  const sq = getSquare(state, pos);
  if (!sq)
    return false;
  return sq.units.some((u) => u.owner !== attackerOwner);
}
var ARTILLERY_RANGE = 3;
function canAttack(state, unit, from, target) {
  if (!canUnitAttack(unit) || !inBounds(state, target) || !hasEnemyUnits(state, target, unit.owner))
    return false;
  return unit.type === "artillery" ? target.col === from.col && target.row !== from.row && Math.abs(target.row - from.row) <= ARTILLERY_RANGE : Math.abs(target.col - from.col) + Math.abs(target.row - from.row) === 1;
}
function isEngaged(state, pos, owner) {
  return ORTHOGONAL.some((d) => getSquare(state, { col: pos.col + d.col, row: pos.row + d.row })?.units.some((u) => u.owner !== owner && u.type !== "artillery"));
}

// src/ranks.ts
function troopPowerBonus(unit) {
  const experience = unit.experience ?? 0;
  return (unit.powerBonus ?? 0) + (experience >= ELITE_XP ? ELITE_POWER : experience >= VETERAN_XP ? VETERAN_POWER : 0);
}

// src/random.ts
function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = a + 1831565813 >>> 0;
    let t = a;
    t = Math.imul(t ^ t >>> 15, t | 1);
    t ^= t + Math.imul(t ^ t >>> 7, t | 61);
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

// src/cards.ts
var VOLLEY_POWER = 8;
var HAND_SIZE = 3;
var DECK_COPIES = 3;
var CARDS = {
  march: { name: "Forced March", short: "Musketeers move 2", text: "One musketeer regiment may move two tiles this turn.", target: "regiment" },
  rally: { name: "Rally", short: "Clear shaken", text: "Your shaken regiments recover and may attack this turn.", target: "none" },
  volley: { name: "Volley", short: `+${VOLLEY_POWER} per figure`, text: `Your next attack this turn deals +${VOLLEY_POWER} damage per figure.`, target: "none" },
  "dig-in": { name: "Dig In", short: "Cover on a tile", text: "One tile you hold gets woods cover (−6 per shot) until your next turn.", target: "tile" },
  feint: { name: "Feint", short: "Move after attack", text: "One regiment may still move after attacking this turn.", target: "regiment" },
  orders: { name: "Extra Orders", short: "+1 attack order", text: "+1 attack order this turn.", target: "none" }
};
var CARD_IDS = Object.keys(CARDS);
var DECK_SIZE = CARD_IDS.length * DECK_COPIES;
function deckCard(seed, index) {
  const pass = Math.floor(index / DECK_SIZE);
  const random = seeded(seed + Math.imul(pass + 1, 2654435769) >>> 0);
  const deck = CARD_IDS.flatMap((id) => Array(DECK_COPIES).fill(id));
  for (let i = deck.length - 1;i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck[index % DECK_SIZE];
}
function hand(state, player = state.currentPlayer) {
  return state.cards?.hands[player] ?? [];
}
function nextTurnCards(cards, next) {
  if (!cards)
    return;
  const ended = next === 1 ? 2 : 1;
  const kept = cards.hands[ended].filter((_, slot) => slot !== cards.played?.slot);
  const drawn = [...cards.hands[next], deckCard(cards.seed, cards.drawn)].slice(-HAND_SIZE);
  return {
    seed: cards.seed,
    drawn: cards.drawn + 1,
    hands: { ...cards.hands, [ended]: kept, [next]: drawn },
    ...cards.dugIn && cards.dugIn.player !== next ? { dugIn: cards.dugIn } : {}
  };
}
function afterAttackCards(cards) {
  if (cards?.volley === undefined)
    return cards;
  const { volley: _, ...rest } = cards;
  return rest;
}
var volleyBonus = (state) => state.cards?.volley ?? 0;
function dugIn(state, pos) {
  const dug = state.cards?.dugIn;
  return !!dug && dug.player !== state.currentPlayer && dug.at.col === pos.col && dug.at.row === pos.row && !!getSquare(state, pos)?.units.some((u) => u.owner === dug.player);
}
function ownUnits(state) {
  return state.grid.flat().flatMap((sq) => sq.units.filter((u) => u.owner === state.currentPlayer).map((unit) => ({ unit, position: sq.position })));
}
function cardTargets(state, card) {
  const cards = state.cards;
  if (!cards || cards.played || state.phase !== "playing" || state.winner)
    return [];
  const own = ownUnits(state);
  switch (card) {
    case "march":
      return own.filter(({ unit, position }) => unit.type === "infantry" && !unit.hasMoved && !unit.hasAttacked && getValidMoves({ ...state, cards: { ...cards, march: unit.id } }, unit, position).some((to) => Math.abs(to.col - position.col) + Math.abs(to.row - position.row) === 2)).map(({ unit }) => ({ id: unit.id }));
    case "feint":
      return own.filter(({ unit }) => !unit.hasMoved).map(({ unit }) => ({ id: unit.id }));
    case "dig-in":
      return [...new Map(own.filter(({ position }) => (TERRAIN_COVER[getSquare(state, position)?.terrain ?? "plain"] ?? 0) < WOODS_COVER).map(({ position }) => [`${position.col},${position.row}`, position])).values()].map((at) => ({ at }));
    case "rally":
      return own.some(({ unit }) => unit.shaken) ? [{}] : [];
    case "volley":
      return state.actionPoints > 0 ? [{}] : [];
    case "orders":
      return [{}];
  }
}
function playCard(state, slot, target = {}) {
  const card = Number.isInteger(slot) ? hand(state)[slot] : undefined;
  const cards = state.cards;
  if (!card || !cards)
    return state;
  const legal = cardTargets(state, card).some((t) => t.id === target.id && (t.at === undefined ? target.at === undefined : target.at?.col === t.at.col && target.at.row === t.at.row));
  if (!legal)
    return state;
  const played = { slot, ...target.id !== undefined ? { id: target.id } : {}, ...target.at ? { at: { col: target.at.col, row: target.at.row } } : {} };
  const next = { ...state, cards: { ...cards, played } };
  switch (card) {
    case "march":
      return { ...next, cards: { ...next.cards, march: target.id } };
    case "feint":
      return { ...next, cards: { ...next.cards, feint: target.id } };
    case "volley":
      return { ...next, cards: { ...next.cards, volley: VOLLEY_POWER } };
    case "dig-in":
      return { ...next, cards: { ...next.cards, dugIn: { player: state.currentPlayer, at: played.at } } };
    case "orders":
      return { ...next, actionPoints: state.actionPoints + 1 };
    case "rally":
      return { ...next, grid: state.grid.map((row) => row.map((sq) => ({ ...sq, units: sq.units.map((u) => {
        if (u.owner !== state.currentPlayer || !u.shaken)
          return u;
        const { shaken: _, shakenNext: __, ...rest } = u;
        return rest;
      }) }))) };
  }
}
function cardsFingerprint(cards) {
  const p = cards.played;
  return [
    "cards",
    cards.seed,
    cards.drawn,
    cards.hands[1].join(","),
    cards.hands[2].join(","),
    p ? [p.slot, p.id ?? "", p.at ? [p.at.col, p.at.row] : []] : [],
    cards.march ?? "",
    cards.feint ?? "",
    cards.volley ?? 0,
    cards.dugIn ? [cards.dugIn.player, cards.dugIn.at.col, cards.dugIn.at.row] : []
  ];
}

// src/actions.ts
function mapGrid(state, fn) {
  return state.grid.map((gridRow, r) => gridRow.map((sq, c) => fn(sq, c, r)));
}
function withoutAdvance({ advance: _, ...unit }) {
  return unit;
}
function marching({ square: _, alert: __, ...unit }) {
  return withoutAdvance(unit);
}
function addUnitToSquare(state, pos, unit) {
  const grid = mapGrid(state, (sq, c, r) => {
    if (r === pos.row && c === pos.col) {
      return { ...sq, units: [...sq.units, unit] };
    }
    return sq;
  });
  return { ...state, grid };
}
function removeUnitFromSquare(state, pos, unitId) {
  const grid = mapGrid(state, (sq, c, r) => {
    if (r === pos.row && c === pos.col) {
      return { ...sq, units: sq.units.filter((u) => u.id !== unitId) };
    }
    return sq;
  });
  return { ...state, grid };
}
function deployUnit(state, unitId, target) {
  const reserve = getReserve(state, state.currentPlayer);
  const unit = reserve.find((u) => u.id === unitId);
  if (!unit)
    return state;
  const homeRow = getHomeRow(state.currentPlayer, state);
  if (target.row !== homeRow || !canDeploy(state, state.currentPlayer, target))
    return state;
  const deployed = { ...unit, hasMoved: true, hasAttacked: true, movedSquares: 0 };
  let newState = addUnitToSquare(state, target, deployed);
  const newReserve = reserve.filter((u) => u.id !== unitId);
  if (state.currentPlayer === 1) {
    newState = { ...newState, p1Reserve: newReserve };
  } else {
    newState = { ...newState, p2Reserve: newReserve };
  }
  return overwatch(newState, [unitId], target);
}
function moveUnit(state, unitId, from, to) {
  const sq = getSquare(state, from);
  if (!sq)
    return state;
  const unit = sq.units.find((u) => u.id === unitId);
  if (!unit)
    return state;
  if (!getValidMoves(state, unit, from).some((p) => p.col === to.col && p.row === to.row))
    return state;
  const distance = Math.abs(to.col - from.col) + Math.abs(to.row - from.row);
  const movedUnit = { ...marching(unit), hasMoved: true, movedSquares: distance };
  let newState = removeUnitFromSquare(state, from, unitId);
  newState = addUnitToSquare(newState, to, movedUnit);
  return overwatch(newState, [unitId], to);
}
function squareFormers(state, pos) {
  if (state.actionPoints <= 0)
    return [];
  const infantry = getSquare(state, pos)?.units.filter((u) => u.owner === state.currentPlayer && u.type === "infantry") ?? [];
  const formers = infantry.filter((u) => !u.hasMoved && !u.hasAttacked && !u.square);
  return infantry.every((u) => u.square || formers.includes(u)) ? formers : [];
}
function formSquare(state, pos) {
  const ids = squareFormers(state, pos).map((u) => u.id);
  if (!ids.length)
    return state;
  const grid = mapGrid(state, (sq, c, r) => r === pos.row && c === pos.col ? { ...sq, units: sq.units.map((u) => ids.includes(u.id) ? { ...u, square: true, hasMoved: true, movedSquares: 0 } : u) } : sq);
  return { ...state, grid, actionPoints: state.actionPoints - 1 };
}
function standToRegiments(state, pos, ids) {
  if (!state.openField || state.actionPoints <= 0)
    return [];
  return getSquare(state, pos)?.units.filter((u) => u.owner === state.currentPlayer && u.type === "infantry" && !u.hasMoved && !u.hasAttacked && !u.alert && !u.shaken && (!ids || ids.includes(u.id))) ?? [];
}
function standTo(state, pos, ids) {
  const alert = standToRegiments(state, pos, ids).map((u) => u.id);
  if (!alert.length)
    return state;
  const grid = mapGrid(state, (sq, c, r) => r === pos.row && c === pos.col ? { ...sq, units: sq.units.map((u) => alert.includes(u.id) ? { ...u, alert: true, hasMoved: true, movedSquares: 0 } : u) } : sq);
  return { ...state, grid, actionPoints: state.actionPoints - 1 };
}
var volleys = new WeakMap;
var overwatchVolley = (state) => volleys.get(state);
var ORTHOGONAL2 = [{ col: 0, row: -1 }, { col: 0, row: 1 }, { col: -1, row: 0 }, { col: 1, row: 0 }];
function overwatch(state, ids, at) {
  if (!state.openField)
    return state;
  const shooters = ORTHOGONAL2.flatMap((d) => {
    const from = { col: at.col + d.col, row: at.row + d.row };
    return (getSquare(state, from)?.units ?? []).filter((u) => u.alert && !u.shaken && u.owner !== state.currentPlayer).map((unit) => ({ unit, from }));
  });
  const arrivals = getSquare(state, at)?.units.filter((u) => ids.includes(u.id)) ?? [];
  if (!shooters.length || !arrivals.length)
    return state;
  const cover = TERRAIN_COVER[getSquare(state, at)?.terrain ?? "plain"] ?? 0;
  const points = shooters.reduce((sum, { unit }) => sum + unit.level * Math.max(MIN_POWER, OVERWATCH_POWER + troopPowerBonus(unit) - cover), 0);
  const unitDamage = distributeDamage(points, arrivals);
  const shooterIds = shooters.map((s) => s.unit.id);
  const squares = shooters.map((s) => s.from).filter((p, i, all) => all.findIndex((q) => same(p, q)) === i);
  let next = { ...state, grid: mapGrid(state, (sq, c, r) => {
    if (squares.some((p) => p.col === c && p.row === r))
      return { ...sq, units: sq.units.map((u) => shooterIds.includes(u.id) ? (({ alert: _, ...rest }) => rest)(u) : u) };
    if (r !== at.row || c !== at.col)
      return sq;
    return { ...sq, units: sq.units.flatMap((u) => {
      const hit = unitDamage.find((d) => d.unitId === u.id);
      return !hit ? [u] : hit.destroyed ? [] : [{ ...u, level: u.level - hit.damage, wounds: hit.wounds }];
    }) };
  }) };
  const figuresAt = (p) => shooters.filter((s) => same(s.from, p)).reduce((n, s) => n + s.unit.level, 0);
  const heaviest = squares.reduce((best, p) => figuresAt(p) > figuresAt(best) || figuresAt(p) === figuresAt(best) && (p.row - best.row || p.col - best.col) < 0 ? p : best);
  const broken = breakRegiments(next, at, unitDamage, 2, () => away(heaviest, at), getSquare(state, at)?.terrain === "farmhouse");
  const shaken = [...broken.retreatMoves.map((m) => m.unitId), ...broken.cornered];
  next = shaken.length ? { ...broken.state, grid: mapGrid(broken.state, (sq) => sq.units.some((u) => shaken.includes(u.id)) ? { ...sq, units: sq.units.map((u) => shaken.includes(u.id) ? { ...u, shakenNext: true } : u) } : sq) } : broken.state;
  const attack = {
    attackerIds: shooterIds,
    attackerSquares: squares,
    targetSquare: at,
    totalShots: shooters.reduce((n, s) => n + s.unit.level, 0),
    power: Math.max(MIN_POWER, OVERWATCH_POWER - cover),
    damagePoints: broken.unitDamage.reduce((sum, d) => sum + d.healthDamage, 0),
    bonuses: [],
    unitDamage: broken.unitDamage,
    retreats: broken.retreats,
    retreatMoves: broken.retreatMoves,
    cornered: broken.cornered,
    advanceIds: [],
    hasMelee: true,
    hasArtillery: false,
    overwatch: true
  };
  volleys.set(next, { moved: state, attack });
  return next;
}
function roomToGiveGround(state, to, unit) {
  return canFitInSquare(state, to, unit) && !same(to, flagSquare(state, unit.owner === 1 ? 2 : 1));
}
function away(from, to) {
  return { col: Math.sign(to.col - from.col), row: Math.sign(to.row - from.row) };
}
function breakRegiments(state, target, damage, minLoss, direction, garrison) {
  const unitDamage = [...damage];
  const retreats = [];
  const retreatMoves = [];
  const cornered = [];
  let newState = state;
  for (const [index, hit] of unitDamage.entries()) {
    if (hit.destroyed || hit.damage < minLoss)
      continue;
    const unit = getSquare(newState, target)?.units.find((u) => u.id === hit.unitId);
    if (!unit || isElite(unit) || garrison && unit.type === "infantry")
      continue;
    const step = direction(unit);
    const to = { col: target.col + step.col, row: target.row + step.row };
    if (roomToGiveGround(newState, to, unit)) {
      newState = removeUnitFromSquare(newState, target, unit.id);
      newState = addUnitToSquare(newState, to, { ...marching(unit), hasMoved: true, movedSquares: 1, shaken: true });
      retreats.push(to);
      retreatMoves.push({ unitId: unit.id, to });
      continue;
    }
    const hp = figureHp(unit), level = unit.level - 1;
    const remaining = level * hp;
    unitDamage[index] = {
      ...hit,
      damage: hit.damage + 1,
      healthDamage: hit.healthDamage + hit.remainingHealth - remaining,
      remainingHealth: remaining,
      wounds: 0,
      destroyed: level === 0
    };
    newState = level > 0 ? { ...newState, grid: mapGrid(newState, (sq, c, r) => r === target.row && c === target.col ? { ...sq, units: sq.units.map((u) => u.id === unit.id ? { ...marching(u), level, wounds: 0, shaken: true } : u) } : sq) } : removeUnitFromSquare(newState, target, unit.id);
    cornered.push(unit.id);
  }
  return { state: newState, unitDamage, retreats, retreatMoves, cornered };
}
function moveUnits(state, unitIds, from, to) {
  if (unitIds.length === 0)
    return state;
  const sq = getSquare(state, from);
  if (!sq)
    return state;
  const units = unitIds.map((id) => sq.units.find((u) => u.id === id)).filter((u) => !!u);
  if (units.length !== unitIds.length || new Set(unitIds).size !== unitIds.length)
    return state;
  if (!getValidGroupMoves(state, units, from).some((p) => p.col === to.col && p.row === to.row))
    return state;
  const distance = Math.abs(to.col - from.col) + Math.abs(to.row - from.row);
  let newState = state;
  for (const unit of units) {
    const movedUnit = { ...marching(unit), hasMoved: true, movedSquares: distance };
    newState = removeUnitFromSquare(newState, from, unit.id);
    newState = addUnitToSquare(newState, to, movedUnit);
  }
  return overwatch(newState, unitIds, to);
}
var same = (a, b) => a.col === b.col && a.row === b.row;
function resetPlayerUnits(state, player) {
  const grid = mapGrid(state, (sq) => ({
    ...sq,
    units: sq.units.map((u) => u.owner === player ? { ...(({ alert: _, ...rest }) => rest)(withoutAdvance(u)), hasMoved: false, hasAttacked: false, movedSquares: 0 } : u)
  }));
  return { ...state, grid };
}
function ordersPerTurn(state, player, turn = state.turnNumber) {
  return DEFAULT_AP + (state.extraOrders?.[player] ?? 0) + (turn <= OPENING_TURNS ? state.openingOrders?.[player] ?? 0 : 0) + (state.reserveOrders?.[player] ?? 0);
}
function recoverPlayerUnits(state, player) {
  if (!state.grid.some((row) => row.some((sq) => sq.units.some((u) => u.owner === player && (u.shaken || u.advance)))))
    return state;
  const grid = mapGrid(state, (sq) => ({
    ...sq,
    units: sq.units.map((u) => {
      if (u.owner !== player || !u.shaken && !u.advance)
        return u;
      const { shaken: _, shakenNext, ...rest } = withoutAdvance(u);
      return shakenNext ? { ...rest, shaken: true } : rest;
    })
  }));
  return { ...state, grid };
}
function endTurn(state) {
  const nextPlayer = state.currentPlayer === 1 ? 2 : 1;
  const nextTurn = nextPlayer === 1 ? state.turnNumber + 1 : state.turnNumber;
  const newState = resetPlayerUnits(recoverPlayerUnits(state, state.currentPlayer), nextPlayer);
  const orders = ordersPerTurn(state, nextPlayer, nextTurn);
  const reserveOrders = state.reserveOrders?.[state.currentPlayer] !== undefined ? { reserveOrders: { ...state.reserveOrders, [state.currentPlayer]: reserveLeft(state) } } : {};
  const held = state.holdTurns !== undefined && nextPlayer === 1 && nextTurn > state.holdTurns;
  const winner = held ? state.winner ?? checkWinCondition(state) ?? 1 : state.winner;
  return {
    ...newState,
    ...reserveOrders,
    winner,
    currentPlayer: nextPlayer,
    actionPoints: orders,
    maxActionPoints: orders,
    selectedSquare: null,
    phase: winner ? "game-over" : "handoff",
    turnNumber: nextTurn,
    ...state.cards ? { cards: nextTurnCards(state.cards, nextPlayer) } : {}
  };
}
function confirmHandoff(state) {
  return state.phase === "game-over" ? state : { ...state, phase: "playing" };
}
function emptyResult(fromSquares, target) {
  return {
    attackerIds: [],
    attackerSquares: fromSquares,
    targetSquare: target,
    totalShots: 0,
    power: 0,
    damagePoints: 0,
    bonuses: [],
    unitDamage: [],
    hasMelee: false,
    hasArtillery: false
  };
}
function previewAttack(state, fromSquares, target, unitIds) {
  const attackersBySquare = new Map;
  for (const from of fromSquares) {
    const key = `${from.col},${from.row}`;
    const eligible = getSquare(state, from)?.units.filter((u) => u.owner === state.currentPlayer && (!unitIds || unitIds.includes(u.id)) && canAttack(state, u, from, target)) ?? [];
    if (eligible.length)
      attackersBySquare.set(key, eligible);
  }
  const allAttackers = [...attackersBySquare.values()].flat();
  const defenders = getSquare(state, target)?.units.filter((u) => u.owner !== state.currentPlayer) ?? [];
  const bonuses = calculateBonuses(attackersBySquare).filter((b) => b !== "cavalry-charge");
  const targetTerrain = getSquare(state, target)?.terrain ?? "plain";
  const front = defenceOrder(defenders)[0];
  const square = !!front?.square;
  const roleNotes = [];
  const exposedGuns = defenders.length > 0 && defenders.every((u) => u.type === "artillery");
  const dug = dugIn(state, target) && WOODS_COVER > (TERRAIN_COVER[targetTerrain] ?? 0);
  const cover = dug ? WOODS_COVER : TERRAIN_COVER[targetTerrain] ?? 0;
  const coverName = dug ? "dug in" : targetTerrain;
  const power = Math.max(MIN_POWER, Math.min(MAX_POWER, calculatePower(bonuses) + (exposedGuns ? ARTILLERY_VULNERABILITY_POWER : 0)) - cover);
  const terrainNotes = dug ? [`Dug in: −${cover} damage per incoming shot.`] : cover ? [`${targetTerrain === "farmhouse" ? "Farmhouse" : "Woods"} cover: −${cover} damage per incoming shot.`] : [];
  const volley = volleyBonus(state);
  if (targetTerrain === "farmhouse")
    terrainNotes.push("Garrisoned musketeers never fall back from a farmhouse.");
  const pools = [];
  for (const [key, units] of attackersBySquare) {
    const [col, row] = key.split(",").map(Number);
    const hill = getSquare(state, { col, row })?.terrain === "hill";
    if (hill && units.some((u) => u.type === "artillery"))
      terrainNotes.push(`Hill at ${String.fromCharCode(65 + col)}${row + 1}: field guns gain +${HILL_GUN_POWER} damage per shot.`);
    for (const unit of units) {
      const distance = Math.abs(target.row - row);
      const modifiers = [];
      let unitPower = power;
      if (unit.type === "artillery") {
        const canister = distance === 1 && !!state.canister?.includes(state.currentPlayer);
        unitPower = Math.max(MIN_POWER, Math.min(MAX_POWER, (canister ? CANISTER_POWER : getArtilleryPower(distance)) + (hill ? HILL_GUN_POWER : 0) - cover));
        if (square)
          unitPower = Math.min(MAX_POWER, unitPower + SQUARE_GUN_POWER);
        if (canister)
          modifiers.push(`canister ${CANISTER_POWER}`);
        if (hill)
          modifiers.push(`hill +${HILL_GUN_POWER}`);
        if (square)
          modifiers.push(`square +${SQUARE_GUN_POWER}`);
      } else if (unit.type === "cavalry") {
        const charging = unit.hasMoved && unit.movedSquares === 1;
        const openCharge = charging && !cover && getSquare(state, { col, row })?.terrain !== "woods";
        if (openCharge) {
          unitPower = Math.max(MIN_POWER, Math.min(MAX_POWER, calculatePower(bonuses.filter((b) => b !== "cavalry-charge")) + 6 + (exposedGuns ? ARTILLERY_VULNERABILITY_POWER : 0)) - cover);
          modifiers.push("charge +6");
          if (!bonuses.includes("cavalry-charge"))
            bonuses.push("cavalry-charge");
        } else if (charging)
          modifiers.push(dug ? "dug in prevents charge bonus" : targetTerrain === "farmhouse" ? "farmhouse prevents charge bonus" : "woods prevent charge bonus");
        if (square) {
          unitPower = Math.max(MIN_POWER, unitPower - SQUARE_CAVALRY_COVER);
          modifiers.push(`square −${SQUARE_CAVALRY_COVER}`);
        }
      } else if (unit.type === "warriors") {
        const ambush = getSquare(state, { col, row })?.terrain === "woods";
        unitPower = Math.max(MIN_POWER, Math.min(MAX_POWER, unitPower + (ambush ? AMBUSH_POWER : -OPEN_GROUND_PENALTY)));
        modifiers.push(ambush ? `ambush +${AMBUSH_POWER}` : `open ground −${OPEN_GROUND_PENALTY}`);
      }
      if (cover)
        modifiers.push(`${coverName} −${cover}`);
      if (exposedGuns && unit.type !== "artillery")
        modifiers.push("exposed guns +4");
      const training = troopPowerBonus(unit);
      if (training) {
        unitPower += training;
        modifiers.push(`rank & upgrades +${training}`);
      }
      if (volley) {
        unitPower += volley;
        modifiers.push(`volley +${volley}`);
      }
      pools.push({ unitId: unit.id, type: unit.type, ...isBrave(unit) ? { brave: true } : {}, distance, shots: unit.level, power: unitPower, modifiers });
    }
  }
  if (square && allAttackers.some((u) => u.type === "cavalry"))
    roleNotes.push(`Square formation: cavalry deal ${SQUARE_CAVALRY_COVER} less damage per rider.`);
  if (square && allAttackers.some((u) => u.type === "artillery"))
    roleNotes.push(`Square formation: packed ranks take +${SQUARE_GUN_POWER} damage per gun.`);
  if (pools.some((p) => p.modifiers.includes(`canister ${CANISTER_POWER}`)))
    roleNotes.push(`Canister shot: field guns deal ${CANISTER_POWER} damage per figure at range 1.`);
  if (pools.some((p) => p.modifiers.includes("woods prevent charge bonus")))
    roleNotes.push("Woods at either end prevent the cavalry charge bonus.");
  if (pools.some((p) => p.modifiers.includes("farmhouse prevents charge bonus")))
    roleNotes.push("Cavalry cannot charge into a farmhouse.");
  if (pools.some((p) => p.modifiers.includes("dug in prevents charge bonus")))
    roleNotes.push("Cavalry cannot charge troops that are dug in.");
  if (volley && pools.length)
    roleNotes.push(`Volley card: +${volley} damage per figure on this attack.`);
  if (pools.some((p) => p.modifiers.includes(`ambush +${AMBUSH_POWER}`)))
    roleNotes.push(`Ambush: warriors attacking from woods deal +${AMBUSH_POWER} damage per figure.`);
  if (pools.some((p) => p.modifiers.includes(`open ground −${OPEN_GROUND_PENALTY}`)))
    roleNotes.push(`Open ground: warriors attacking from outside woods deal ${OPEN_GROUND_PENALTY} less damage per figure.`);
  const bombardment = pools.filter((p) => p.type === "artillery").reduce((sum, p) => sum + p.shots * p.power, 0) >= FIGURE_HP;
  const holds = (u) => isElite(u) || targetTerrain === "farmhouse" && u.type === "infantry";
  const steady = defenders.filter(holds).length;
  if (bombardment && steady === defenders.length)
    roleNotes.push(targetTerrain === "farmhouse" ? "Bombardment: the farmhouse garrison holds its ground." : "Bombardment: Elite regiments hold their ground.");
  else if (bombardment)
    roleNotes.push(`Bombardment: 40+ gun damage forces ${steady ? targetTerrain === "farmhouse" ? "the other " : "non-Elite " : ""}survivors back after one figure lost; with no room behind, they are cornered and lose another.`);
  const totalShots = allAttackers.reduce((sum, u) => sum + u.level, 0);
  const lineShots = allAttackers.filter((u) => u.type !== "artillery").reduce((sum, u) => sum + u.level, 0);
  const damage = pools.reduce((sum, pool) => sum + pool.shots * pool.power / FIGURE_HP, 0);
  const damagePoints = pools.reduce((sum, pool) => sum + pool.shots * pool.power, 0);
  const attackerSquares = [...attackersBySquare.keys()].map((key) => {
    const [col, row] = key.split(",").map(Number);
    return { col, row };
  });
  return {
    allAttackers,
    attackerSquares,
    defenders,
    bonuses,
    power,
    pools,
    totalShots,
    lineShots,
    terrainNotes,
    gunShots: totalShots - lineShots,
    damage,
    damagePoints,
    roleNotes,
    bombardment
  };
}
function attackSquare(state, fromSquares, target, unitIds) {
  const plan = previewAttack(state, fromSquares, target, unitIds);
  const { allAttackers, defenders, bonuses, power, totalShots } = plan;
  if (state.actionPoints <= 0 || !allAttackers.length || !defenders.length) {
    return { state, attackResult: emptyResult(fromSquares, target) };
  }
  const unitDamage = distributeDamage(plan.damagePoints, defenders);
  const attackerIds = new Set(allAttackers.map((u) => u.id));
  let newState = {
    ...state,
    grid: mapGrid(state, (sq, c, r) => {
      const isAttackerSquare = fromSquares.some((f) => f.row === r && f.col === c);
      if (!isAttackerSquare)
        return sq;
      return {
        ...sq,
        units: sq.units.map((u) => attackerIds.has(u.id) ? { ...u, hasAttacked: true } : u)
      };
    })
  };
  newState = {
    ...newState,
    grid: mapGrid(newState, (sq, c, r) => {
      if (r !== target.row || c !== target.col)
        return sq;
      const updatedUnits = sq.units.map((u) => {
        const dmgEntry = unitDamage.find((d) => d.unitId === u.id);
        if (!dmgEntry)
          return u;
        return { ...u, level: u.level - dmgEntry.damage, wounds: dmgEntry.wounds };
      }).filter((u) => u.level > 0);
      return { ...sq, units: updatedUnits };
    })
  };
  const heaviest = state.openField ? heaviestTile(state, plan) : null;
  const broken = breakRegiments(newState, target, unitDamage, plan.bombardment ? 1 : 2, (unit) => heaviest ? away(heaviest, target) : { col: 0, row: unit.owner === 1 ? -1 : 1 }, getSquare(state, target)?.terrain === "farmhouse");
  newState = broken.state;
  const { retreats, retreatMoves, cornered } = broken;
  unitDamage.splice(0, unitDamage.length, ...broken.unitDamage);
  const fire = returnFire(newState, target, allAttackers.map((u) => u.id), plan.attackerSquares);
  if (fire) {
    const ids = new Set(fire.damage.map((d) => d.unitId));
    newState = { ...newState, grid: mapGrid(newState, (sq, c, r) => r !== fire.from.row || c !== fire.from.col ? sq : {
      ...sq,
      units: sq.units.flatMap((u) => {
        const hit = ids.has(u.id) && fire.damage.find((d) => d.unitId === u.id);
        return !hit ? [u] : hit.destroyed ? [] : [{ ...u, level: u.level - hit.damage, wounds: hit.wounds }];
      })
    }) };
  }
  const shove = state.openField ? chargeShove(newState, target, plan) : null;
  if (shove)
    newState = shove.state;
  const advanceIds = getSquare(newState, target)?.units.length ? [] : allAttackers.filter((u) => u.type !== "artillery" && canEnterTerrain(newState, target, u) && plan.attackerSquares.some((p) => Math.abs(p.col - target.col) + Math.abs(p.row - target.row) === 1 && getSquare(newState, p)?.units.some((v) => v.id === u.id))).map((u) => u.id);
  if (advanceIds.length)
    newState = { ...newState, grid: mapGrid(newState, (sq) => sq.units.some((u) => advanceIds.includes(u.id)) ? { ...sq, units: sq.units.map((u) => advanceIds.includes(u.id) ? { ...u, advance: target } : u) } : sq) };
  return {
    state: {
      ...newState,
      actionPoints: state.actionPoints - 1,
      ...state.cards ? { cards: afterAttackCards(state.cards) } : {}
    },
    attackResult: {
      attackerIds: allAttackers.map((u) => u.id),
      attackerSquares: plan.attackerSquares,
      targetSquare: target,
      totalShots,
      power,
      damagePoints: unitDamage.reduce((sum, d) => sum + d.healthDamage, 0),
      bonuses,
      unitDamage,
      retreats,
      retreatMoves,
      cornered,
      advanceIds,
      ...fire ? { returnFire: fire.damage, returnFireSquare: fire.from } : {},
      ...shove ? { shove: shove.shove } : {},
      hasMelee: plan.lineShots > 0,
      hasArtillery: allAttackers.some((u) => u.type === "artillery")
    }
  };
}
function returnFire(state, target, attackerIds, attackerSquares) {
  const shooter = returnFireShooter(getSquare(state, target)?.units.filter((u) => u.owner !== state.currentPlayer) ?? []);
  if (!shooter)
    return null;
  const exposed = (from2) => getSquare(state, from2)?.units.filter((u) => attackerIds.includes(u.id)) ?? [];
  const from = attackerSquares.filter((p) => distance(p, target) === 1 && exposed(p).length).reduce((best, p) => !best || figures(exposed(p)) > figures(exposed(best)) || figures(exposed(p)) === figures(exposed(best)) && (p.row - best.row || p.col - best.col) < 0 ? p : best, null);
  if (!from)
    return null;
  const cover = TERRAIN_COVER[getSquare(state, from)?.terrain ?? "plain"] ?? 0;
  const points = shooter.level * Math.max(MIN_POWER, RETURN_FIRE_POWER + troopPowerBonus(shooter) - cover);
  return { from, damage: distributeDamage(points, exposed(from)) };
}
var figures = (units) => units.reduce((n, u) => n + u.level, 0);
function heaviestTile(state, plan, ids = plan.allAttackers.map((u) => u.id)) {
  const weight = (p) => figures(getSquare(state, p)?.units.filter((u) => ids.includes(u.id)) ?? []);
  return plan.attackerSquares.filter((p) => weight(p) > 0).reduce((best, p) => !best || weight(p) > weight(best) || weight(p) === weight(best) && (p.row - best.row || p.col - best.col) < 0 ? p : best, null);
}
function chargeShove(state, target, plan) {
  const riders = plan.pools.filter((p) => p.modifiers.includes("charge +6")).map((p) => p.unitId);
  const from = riders.length ? heaviestTile(state, plan, riders) : null;
  const front = defenceOrder(getSquare(state, target)?.units.filter((u) => u.owner !== state.currentPlayer) ?? [])[0];
  if (!from || !front || front.shaken || front.square || front.type === "artillery" || isElite(front) || getSquare(state, target)?.terrain === "farmhouse" && front.type === "infantry")
    return null;
  const step = away(from, target), to = { col: target.col + step.col, row: target.row + step.row };
  if (roomToGiveGround(state, to, front)) {
    const moved = addUnitToSquare(removeUnitFromSquare(state, target, front.id), to, marching(front));
    return { state: moved, shove: { unitId: front.id, to } };
  }
  return { state: { ...state, grid: mapGrid(state, (sq, c, r) => r === target.row && c === target.col ? { ...sq, units: sq.units.map((u) => u.id === front.id ? { ...u, shaken: true } : u) } : sq) }, shove: { unitId: front.id } };
}
var distance = (a, b) => Math.abs(a.col - b.col) + Math.abs(a.row - b.row);
function checkWinCondition(state) {
  for (const player of [1, 2]) {
    if (getSquare(state, flagSquare(state, player === 1 ? 2 : 1))?.units.some((u) => u.owner === player))
      return player;
  }
  const fights = (u) => !state.openField || u.type !== "artillery";
  const p1OnGrid = state.grid.some((row) => row.some((sq) => sq.units.some((u) => u.owner === 1 && fights(u))));
  const p1InReserve = state.p1Reserve.some(fights);
  const p2OnGrid = state.grid.some((row) => row.some((sq) => sq.units.some((u) => u.owner === 2 && fights(u))));
  const p2InReserve = state.p2Reserve.some(fights);
  if (!p2OnGrid && !p2InReserve)
    return 1;
  if (!p1OnGrid && !p1InReserve)
    return 2;
  return null;
}

// src/ai.ts
function cached(measure) {
  const values = new WeakMap;
  return (state) => {
    let value = values.get(state);
    if (value === undefined)
      values.set(state, value = measure(state));
    return value;
  };
}
var tileAttacks = new WeakMap;
function attacksByTile(state, step) {
  let values = tileAttacks.get(state);
  if (values)
    return values;
  const squares = state.grid.flat();
  const sources = squares.filter((sq) => sq.units.some((u) => u.owner === state.currentPlayer)).map((sq) => sq.position);
  const before = step && attacksByTile(step.before);
  const near = (a, b) => Math.abs(a.col - b.col) + Math.abs(a.row - b.row) <= 1;
  values = squares.map((sq, i) => {
    if (!state.actionPoints)
      return 0;
    if (step && before && sq.position.col !== step.from.col && !near(sq.position, step.from) && !near(sq.position, step.to))
      return before[i];
    return inReach(state, sources, sq.position) ? Math.min(sq.units.reduce((n, u) => n + remainingHealth(u) / FIGURE_HP, 0), previewAttack(state, sources, sq.position).damage) : 0;
  });
  tileAttacks.set(state, values);
  return values;
}
var strongestAttack = (state) => Math.max(0, ...attacksByTile(state));
function moveTracked(state, id, from, to) {
  const moved = moveUnit(state, id, from, to);
  attacksByTile(moved, overwatchVolley(moved) ? undefined : { before: state, from, to });
  return moved;
}
function inReach(state, sources, target, ids) {
  return sources.some((from) => getSquare(state, from).units.some((u) => u.owner === state.currentPlayer && (!ids || ids.includes(u.id)) && canAttack(state, u, from, target)));
}
function artilleryPotential(state, id, from) {
  const ready = {
    ...state,
    actionPoints: state.maxActionPoints,
    grid: state.grid.map((row) => row.map((sq) => ({ ...sq, units: sq.units.map((u) => u.id === id ? { ...u, hasMoved: false, hasAttacked: false, movedSquares: 0 } : u) })))
  };
  return Math.max(0, ...ready.grid.flat().filter((sq) => inReach(ready, [from], sq.position, [id])).map((sq) => Math.min(sq.units.reduce((sum, u) => sum + remainingHealth(u) / FIGURE_HP, 0), previewAttack(ready, [from], sq.position, [id]).damage)));
}
var replyRisk = cached((state) => {
  const reply = confirmHandoff(endTurn(state));
  let risk = strongestAttack(reply);
  for (const sq of reply.grid.flat()) {
    for (const unit of sq.units.filter((u) => u.owner === reply.currentPlayer)) {
      for (const to of getValidMoves(reply, unit, sq.position)) {
        const moved = moveUnit(reply, unit.id, sq.position, to);
        if (checkWinCondition(moved) === reply.currentPlayer)
          return 1000;
        if (isFast(unit) && Math.abs(to.col - sq.position.col) + Math.abs(to.row - sq.position.row) === 1) {
          risk = Math.max(risk, ...attacksByTile(moved, { before: reply, from: sq.position, to }));
        }
      }
    }
  }
  return risk;
});
var AI_PROFILES = {
  recruit: { candidates: 3, replies: false, coordination: false, rollouts: 0 },
  veteran: { candidates: 12, replies: true, coordination: true, rollouts: 0 },
  marshal: { candidates: 12, replies: true, coordination: true, rollouts: 3 },
  emperor: { candidates: 12, replies: true, coordination: true, rollouts: 0, foresight: 8 }
};
function coordinationValue(state) {
  const own = state.grid.flat().filter((sq) => sq.units.some((u) => u.owner === state.currentPlayer));
  const enemy = state.grid.flat().filter((sq) => sq.units.some((u) => u.owner !== state.currentPlayer));
  const distance2 = (a, b) => Math.abs(a.col - b.col) + Math.abs(a.row - b.row);
  let value = 0;
  for (const sq of own) {
    if (sq.units.some((u) => u.type === "artillery")) {
      const screened = own.some((guard) => guard.units.some((u) => u.type === "infantry") && guard.position.col === sq.position.col && (guard.position.row === sq.position.row || guard.position.row === sq.position.row + (state.currentPlayer === 1 ? 1 : -1)));
      const threatened = enemy.some((target) => target.units.some((u) => u.type !== "artillery") && distance2(target.position, sq.position) <= 2);
      value += screened ? threatened ? 2 : 0.6 : threatened ? -1 : 0;
    }
    if (sq.units.some((u) => u.type === "cavalry" || u.type === "warriors"))
      for (const target of enemy) {
        if (distance2(sq.position, target.position) !== 1)
          continue;
        const otherDirection = own.some((ally) => ally !== sq && distance2(ally.position, target.position) === 1 && ally.units.some((u) => u.type !== "artillery"));
        if (otherDirection)
          value += 1.4;
        if (target.units.every((u) => u.type === "artillery"))
          value += 0.8;
      }
  }
  return value;
}
var AI_VARIETY = 0.6;
function computerStep(state, difficulty = "veteran", random) {
  return planStep(state, AI_PROFILES[difficulty], random);
}
var STAND_TO_WEIGHT = 1.2;
var CARD_THRESHOLD = 0.4;
function cardOptions(state, risk) {
  if (!state.cards || state.cards.played)
    return [];
  const options = [];
  const attack = strongestAttack(state);
  let danger = null;
  for (const [slot, card] of hand(state).entries()) {
    for (const target of cardTargets(state, card)) {
      const play = playCard(state, slot, target);
      let gain = 0;
      if (card === "rally")
        gain = strongestAttack(play) - attack;
      else if (card === "orders" && ordersLeft(state).regular === 0)
        gain = strongestAttack(play);
      else if (card === "march") {
        const sq = play.grid.flat().find((s) => s.units.some((u) => u.id === target.id));
        const unit = sq.units.find((u) => u.id === target.id);
        for (const to of getValidMoves(play, unit, sq.position)) {
          if (Math.abs(to.col - sq.position.col) + Math.abs(to.row - sq.position.row) < 2)
            continue;
          const moved = moveUnit(play, unit.id, sq.position, to);
          if (checkWinCondition(moved) === state.currentPlayer)
            gain = Math.max(gain, 100);
          else if ((danger ??= risk(state)) >= 500 && risk(moved) < 500)
            gain = Math.max(gain, 20);
        }
      }
      if (gain >= CARD_THRESHOLD)
        options.push({ gain, play });
    }
  }
  return options;
}
function closingCard(state) {
  if (!state.cards)
    return null;
  const feint = state.cards.feint;
  if (state.cards.played ? !feint : !hand(state).some((card) => card === "dig-in" || card === "feint"))
    return null;
  const before = replyRisk(state);
  if (feint) {
    const sq = state.grid.flat().find((s) => s.units.some((u) => u.id === feint && u.owner === state.currentPlayer));
    const unit = sq?.units.find((u) => u.id === feint);
    if (!sq || !unit || unit.hasMoved)
      return null;
    let escape = null;
    for (const to of getValidMoves(state, unit, sq.position)) {
      const moved = moveUnit(state, unit.id, sq.position, to);
      const gain = checkWinCondition(moved) === state.currentPlayer ? 1000 : before - replyRisk(moved);
      if (gain >= CARD_THRESHOLD && (!escape || gain > escape.gain + 0.01))
        escape = { gain, moved };
    }
    return escape?.moved ?? null;
  }
  if (before >= 500)
    return null;
  let best = null;
  const consider = (gain, play) => {
    if (gain >= CARD_THRESHOLD && (!best || gain > best.gain + 0.01))
      best = { gain, play };
  };
  for (const [slot, card] of hand(state).entries()) {
    const kind = card;
    if (kind === "dig-in")
      for (const target of cardTargets(state, kind)) {
        const play = playCard(state, slot, target);
        consider(before - replyRisk(play), play);
      }
    if (kind === "feint")
      for (const target of cardTargets(state, kind)) {
        const sq = state.grid.flat().find((s) => s.units.some((u) => u.id === target.id));
        if (!sq.units.find((u) => u.id === target.id).hasAttacked)
          continue;
        const play = playCard(state, slot, target);
        const unit = getSquare(play, sq.position).units.find((u) => u.id === target.id);
        for (const to of getValidMoves(play, unit, sq.position)) {
          const moved = moveUnit(play, unit.id, sq.position, to);
          if (checkWinCondition(moved) === state.currentPlayer)
            return play;
          consider(before - replyRisk(moved), play);
        }
      }
  }
  return best?.play ?? null;
}
function volleyFirst(state, attack) {
  if (!state.cards || state.cards.played)
    return null;
  const slot = hand(state).indexOf("volley");
  if (slot < 0)
    return null;
  const play = playCard(state, slot);
  const hp = getSquare(state, attack.target).units.reduce((sum, u) => sum + remainingHealth(u) / FIGURE_HP, 0);
  const damage = (s) => Math.min(hp, previewAttack(s, attack.sources, attack.target, attack.ids).damage);
  return damage(play) - damage(state) >= CARD_THRESHOLD ? play : null;
}
function planStep(state, profile, random, cards = true, leading) {
  const own = state.grid.flat().filter((sq) => sq.units.some((u) => u.owner === state.currentPlayer));
  const enemy = state.grid.flat().filter((sq) => sq.units.some((u) => u.owner !== state.currentPlayer));
  const sources = own.map((sq) => sq.position);
  const enemyHome = getHomeRow(state.currentPlayer === 1 ? 2 : 1, state);
  const candidates = [];
  const offer = (score, action) => {
    candidates.push({ score: score + (random ? (random() - 0.5) * AI_VARIETY : 0), action });
  };
  const attacks = new Map;
  const bestAttack = strongestAttack;
  const squareValue = (pos) => {
    const riders = enemy.filter((sq) => Math.abs(sq.position.col - pos.col) + Math.abs(sq.position.row - pos.row) <= 2).flatMap((sq) => sq.units).filter((u) => u.type === "cavalry").reduce((n, u) => n + u.level, 0);
    const guns = enemy.filter((sq) => sq.position.col === pos.col).flatMap((sq) => sq.units).filter((u) => u.type === "artillery").reduce((n, u) => n + u.level, 0);
    return riders ? (riders * SQUARE_CAVALRY_COVER - guns * SQUARE_GUN_POWER) / FIGURE_HP * 1.5 : 0;
  };
  const previousAttack = bestAttack(state);
  const previousCoordination = coordinationValue(state);
  for (const target of enemy) {
    const groups = [
      { sources, ids: undefined },
      ...sources.map((source) => ({ sources: [source], ids: undefined })),
      ...own.flatMap((sq) => sq.units.map((unit) => ({ sources: [sq.position], ids: [unit.id] })))
    ];
    const considered = new Set;
    for (const group of groups) {
      if (!inReach(state, group.sources, target.position, group.ids))
        continue;
      const plan = previewAttack(state, group.sources, target.position, group.ids);
      const key = plan.pools.map((p) => p.unitId).sort().join(",");
      if (considered.has(key))
        continue;
      considered.add(key);
      if (state.actionPoints > 0 && plan.totalShots > 0) {
        const hp = target.units.reduce((sum, u) => sum + remainingHealth(u) / FIGURE_HP, 0);
        const flagThreat = target.position.row === getHomeRow(state.currentPlayer, state) + (state.currentPlayer === 1 ? 1 : -1);
        const resolved = attackSquare(state, group.sources, target.position, group.ids);
        const action = () => resolved;
        const losses = (resolved.attackResult.returnFire ?? []).reduce((sum, d) => sum + d.healthDamage, 0) / FIGURE_HP;
        offer(Math.min(hp, plan.damage) * 3 + (flagThreat ? 1 : 0) - plan.totalShots * 0.08 - losses * 2.5, action);
        attacks.set(action, { sources: group.sources, target: target.position, ids: group.ids });
      }
    }
  }
  for (const square of own) {
    for (const unit of square.units) {
      const artillery = unit.type === "artillery";
      const previousPotential = artillery ? artilleryPotential(state, unit.id, square.position) : 0;
      for (const to of getValidMoves(state, unit, square.position)) {
        const moved = moveTracked(state, unit.id, square.position, to);
        if (checkWinCondition(moved) === state.currentPlayer)
          return { state: moved };
        const distance2 = (pos) => artillery ? Math.min(3, ...enemy.map((sq) => Math.abs(sq.position.col - pos.col))) : Math.abs(pos.row - enemyHome) + Math.abs(pos.col - flagCol(state));
        const progress = distance2(square.position) - distance2(to);
        const enemiesNearby = enemy.filter((sq) => Math.abs(sq.position.row - to.row) + Math.abs(sq.position.col - to.col) === 1);
        const support = getSquare(moved, to).units.reduce((sum, u) => sum + u.level, 0);
        const danger = enemiesNearby.reduce((sum, sq) => sum + sq.units.reduce((n, u) => n + remainingHealth(u) / FIGURE_HP, 0), 0);
        const attackGain = state.actionPoints ? bestAttack(moved) - previousAttack : 0;
        const terrainValue = (pos) => getSquare(state, pos)?.terrain === "hill" && unit.type === "artillery" ? 1.8 : getSquare(state, pos)?.terrain === "woods" ? unit.type === "warriors" ? 1.5 : 0.4 : getSquare(state, pos)?.terrain === "farmhouse" ? 0.7 : 0;
        const abandonsFlag = square.position.col === flagCol(state) && square.position.row === getHomeRow(state.currentPlayer, state) && square.units.length === 1 && enemy.some((sq) => Math.abs(sq.position.row - square.position.row) + Math.abs(sq.position.col - flagCol(state)) <= 2);
        const futureGain = artillery ? artilleryPotential(moved, unit.id, to) - previousPotential : 0;
        offer((artillery ? progress * 2 : 0.3 + progress * 1.4) + attackGain * 3 + futureGain * 2.5 + (profile.coordination ? coordinationValue(moved) - previousCoordination : 0) + terrainValue(to) - terrainValue(square.position) - Math.max(0, danger - support) * 0.15 - (abandonsFlag ? 5 : 0) - (unit.square ? Math.max(0, squareValue(square.position)) : 0), () => ({ state: moved }));
      }
    }
  }
  for (const square of own) {
    const value = squareValue(square.position);
    if (!value || !squareFormers(state, square.position).length)
      continue;
    offer(value - 0.6, () => ({ state: formSquare(state, square.position) }));
  }
  if (state.openField)
    for (const square of own) {
      const ready = standToRegiments(state, square.position);
      if (!ready.length)
        continue;
      const gap = (sq) => Math.abs(sq.position.col - square.position.col) + Math.abs(sq.position.row - square.position.row);
      const approach = enemy.filter((sq) => gap(sq) > 1 && sq.units.some((u) => u.type !== "artillery" && gap(sq) <= (isFast(u) ? 3 : 2))).flatMap((sq) => sq.units).filter((u) => u.type !== "artillery").length;
      if (!approach || enemy.some((sq) => gap(sq) === 1))
        continue;
      const volley = ready.reduce((n, u) => n + u.level, 0) * OVERWATCH_POWER / FIGURE_HP;
      offer(volley * Math.min(1, approach / 3) * STAND_TO_WEIGHT - 1, () => ({ state: standTo(state, square.position) }));
    }
  const reserve = getReserve(state, state.currentPlayer);
  for (const unit of reserve) {
    for (let col = 0;col < boardCols(state); col++) {
      const to = { col, row: getHomeRow(state.currentPlayer, state) };
      if (canDeploy(state, state.currentPlayer, to)) {
        const guardingFlag = col === flagCol(state) && !getSquare(state, to).units.length;
        offer(guardingFlag ? 5 : 0.5, () => ({ state: deployUnit(state, unit.id, to) }));
      }
    }
  }
  const risk = (next) => profile.replies ? replyRisk(next) * 1.2 : 0;
  if (cards)
    for (const option of cardOptions(state, replyRisk))
      offer(option.gain * 3, () => ({ state: option.play }));
  let bestScore = -risk(state) + strongestAttack(state) * 0.7;
  let chosen = null;
  const ranked = [{ score: bestScore, action: null, projected: null }];
  for (const candidate of candidates.sort((a, b) => b.score - a.score).slice(0, profile.candidates)) {
    let score = candidate.score;
    const projected = candidate.action().state;
    score += checkWinCondition(projected) === state.currentPlayer ? 1000 : strongestAttack(projected) * 0.7 - risk(projected);
    ranked.push({ score, action: candidate.action, projected });
    if (score > bestScore + 0.01) {
      bestScore = score;
      chosen = candidate.action;
    }
  }
  if (leading) {
    for (const option of [...ranked].sort((a, b) => b.score - a.score))
      if (option.projected)
        leading.push(option.projected);
  }
  if (profile.rollouts && ranked.length > 1 && bestScore < 500) {
    let best = -Infinity;
    for (const option of ranked.sort((a, b) => b.score - a.score).slice(0, profile.rollouts)) {
      const value = turnOutcome(option.projected, state);
      if (value > best + 0.01) {
        best = value;
        chosen = option.action;
      }
    }
  }
  if (profile.foresight && ranked.length > 1 && bestScore < 500) {
    let best = -Infinity;
    for (const option of ranked.sort((a, b) => b.score - a.score).slice(0, profile.foresight)) {
      const value = foresightOutcome(option.projected, state) + option.score * 0.5;
      if (value > best + 0.01) {
        best = value;
        chosen = option.action;
      }
    }
  }
  if (chosen) {
    const attack = cards && attacks.get(chosen);
    const volley = attack ? volleyFirst(state, attack) : null;
    return volley ? { state: volley } : chosen();
  }
  const closing = cards ? closingCard(state) : null;
  return closing ? { state: closing } : null;
}
function standing(state, player) {
  const units = [...state.grid.flat().flatMap((sq) => sq.units), ...getReserve(state, 1), ...getReserve(state, 2)];
  return units.reduce((sum, u) => sum + (u.owner === player ? 1 : -1) * remainingHealth(u) / FIGURE_HP, 0);
}
function playOut(state, profile, counted = state, given = 0) {
  const orders = counted.maxActionPoints + counted.grid.flat().reduce((n, sq) => n + sq.units.filter((u) => u.owner === counted.currentPlayer).length, 0) + getReserve(counted, counted.currentPlayer).length;
  for (let i = given;i < orders && !state.winner && !checkWinCondition(state); i++) {
    const step = planStep(state, profile, undefined, false);
    if (!step)
      break;
    state = step.state;
  }
  return state;
}
function turnOutcome(next, start) {
  const me = start.currentPlayer;
  const state = next ? playOut(next, { ...AI_PROFILES.recruit, rollouts: 0 }, start) : start;
  const winner = checkWinCondition(state);
  if (winner)
    return winner === me ? 1000 : -1000;
  return standing(state, me) * 3 - replyRisk(state) * 3.6;
}
var PLAYOUT = { candidates: 12, replies: false, coordination: true, rollouts: 0 };
var ENEMY_OPENINGS = 3;
function foresightOutcome(next, start) {
  const me = start.currentPlayer;
  const result = (state2) => {
    const winner = state2.winner ?? checkWinCondition(state2);
    return winner ? winner === me ? 1000 : -1000 : 0;
  };
  let state = next ? playOut(next, PLAYOUT) : start;
  let outcome = result(state);
  if (outcome)
    return outcome;
  if (replyRisk(state) >= 1000)
    return -1000;
  const reply = confirmHandoff(endTurn(state));
  const openings = [];
  const first = planStep(reply, PLAYOUT, undefined, false, openings)?.state;
  let worst = Infinity;
  for (const opening of [first ?? null, ...openings.filter((o) => o !== first).slice(0, ENEMY_OPENINGS - 1)]) {
    let line = opening ? playOut(opening, PLAYOUT, reply, 1) : reply;
    if (!(outcome = result(line))) {
      line = playOut(confirmHandoff(endTurn(line)), PLAYOUT);
      outcome = result(line) || standing(line, me) * 3 - replyRisk(line) * 1.2;
    }
    worst = Math.min(worst, outcome);
  }
  return worst;
}

// src/commands.ts
var object = (value) => !!value && typeof value === "object" && !Array.isArray(value);
var integer = (value, min, max) => Number.isInteger(value) && Number(value) >= min && Number(value) <= max;
var CLASSIC = { cols: GRID_COLS, rows: GRID_ROWS };
var dimensions = (state) => ({ cols: boardCols(state), rows: boardRows(state) });
var position = (value, board = CLASSIC) => object(value) && integer(value.col, 0, board.cols - 1) && integer(value.row, 0, board.rows - 1);
var ids = (value) => Array.isArray(value) && value.length > 0 && value.length <= 36 && value.every((id) => typeof id === "string" && id.length > 0 && id.length <= 100) && new Set(value).size === value.length;
function validCommand(value, board) {
  if (!object(value))
    return false;
  const at = (v) => position(v, board);
  switch (value.type) {
    case "move":
      return ids(value.ids) && at(value.from) && at(value.to);
    case "deploy":
      return typeof value.id === "string" && value.id.length > 0 && value.id.length <= 100 && at(value.to);
    case "attack":
      return ids(value.ids) && at(value.target);
    case "square":
      return at(value.at);
    case "standTo":
      return at(value.at) && ids(value.ids);
    case "card":
      return integer(value.slot, 0, HAND_SIZE - 1) && (value.id === undefined || typeof value.id === "string" && value.id.length > 0 && value.id.length <= 100) && (value.at === undefined || at(value.at));
    case "endTurn":
    case "continue":
    case "concede":
      return true;
    default:
      return false;
  }
}
function stateFingerprint(state) {
  const unit = (u) => [
    u.id,
    u.type,
    u.owner,
    u.level,
    u.wounds ?? 0,
    u.hasMoved,
    u.hasAttacked,
    u.movedSquares,
    ...u.experience !== undefined || u.maxLevel !== undefined || u.powerBonus !== undefined ? [u.experience ?? 0, u.maxLevel ?? u.level, u.powerBonus ?? 0] : [],
    ...u.shaken ? ["shaken"] : [],
    ...u.advance ? [["advance", u.advance.col, u.advance.row]] : [],
    ...u.square ? ["square"] : [],
    ...u.alert ? ["alert"] : [],
    ...u.shakenNext ? ["shaken-next"] : []
  ];
  const extra = state.extraOrders ? [[state.extraOrders[1] ?? 0, state.extraOrders[2] ?? 0]] : [];
  const opening = state.openingOrders ? [["opening", state.openingOrders[1] ?? 0, state.openingOrders[2] ?? 0]] : [];
  const canister = state.canister?.length ? [["canister", ...[...state.canister].sort()]] : [];
  const reserve = state.reserveOrders ? [["reserve", state.reserveOrders[1] ?? 0, state.reserveOrders[2] ?? 0]] : [];
  const data = JSON.stringify([
    state.currentPlayer,
    state.turnNumber,
    state.phase,
    state.actionPoints,
    state.maxActionPoints,
    state.winner,
    ...extra,
    ...opening,
    ...canister,
    ...reserve,
    ...state.holdTurns !== undefined ? [["hold", state.holdTurns]] : [],
    ...state.cards ? [cardsFingerprint(state.cards)] : [],
    ...state.openField ? ["open-field"] : [],
    state.grid.map((row) => row.map((sq) => [sq.position.col, sq.position.row, sq.terrain ?? "plain", sq.units.map(unit)])),
    state.p1Reserve.map(unit),
    state.p2Reserve.map(unit)
  ]);
  let hash = 2166136261;
  for (let i = 0;i < data.length; i++)
    hash = Math.imul(hash ^ data.charCodeAt(i), 16777619);
  return (hash >>> 0).toString(16).padStart(8, "0");
}
function commandEnvelope(state, sequence, command) {
  return { sequence, player: state.currentPlayer, turn: state.turnNumber, before: stateFingerprint(state), command };
}
function applyBattleCommand(state, value, expectedSequence) {
  if (!object(value) || !integer(value.sequence, 0, Number.MAX_SAFE_INTEGER) || value.sequence !== expectedSequence || value.player !== state.currentPlayer || value.turn !== state.turnNumber || value.before !== stateFingerprint(state) || !validCommand(value.command, dimensions(state)))
    throw new Error("Invalid, stale, or out-of-turn command");
  const command = value.command;
  if (command.type === "continue") {
    if (state.phase !== "handoff")
      throw new Error("No turn handoff pending");
    return { state: confirmHandoff(state) };
  }
  if (state.phase !== "playing" || state.winner)
    throw new Error("Battle is not accepting orders");
  let next = state, attackResult;
  switch (command.type) {
    case "move": {
      const units = getSquare(state, command.from).units;
      if (!command.ids.every((id) => units.some((u) => u.id === id && u.owner === state.currentPlayer)))
        throw new Error("Not your formation");
      next = command.ids.length === 1 ? moveUnit(state, command.ids[0], command.from, command.to) : moveUnits(state, command.ids, command.from, command.to);
      break;
    }
    case "deploy":
      next = deployUnit(state, command.id, command.to);
      break;
    case "attack": {
      const sources = state.grid.flat().filter((sq) => sq.units.some((u) => command.ids.includes(u.id))).map((sq) => sq.position);
      const plan = previewAttack(state, sources, command.target, command.ids);
      if (state.actionPoints <= 0 || plan.pools.length !== command.ids.length)
        throw new Error("Attack includes unavailable regiments");
      const result = attackSquare(state, sources, command.target, command.ids);
      next = result.state;
      attackResult = result.attackResult;
      break;
    }
    case "square":
      next = formSquare(state, command.at);
      break;
    case "standTo":
      if (standToRegiments(state, command.at, command.ids).length !== command.ids.length)
        throw new Error("Those regiments cannot stand to");
      next = standTo(state, command.at, command.ids);
      break;
    case "card":
      next = playCard(state, command.slot, { ...command.id !== undefined ? { id: command.id } : {}, ...command.at ? { at: command.at } : {} });
      break;
    case "endTurn":
      next = endTurn(state);
      break;
    case "concede":
      next = { ...state, phase: "game-over", winner: state.currentPlayer === 1 ? 2 : 1 };
      break;
  }
  if (next === state)
    throw new Error("Illegal order");
  const winner = next.winner ?? checkWinCondition(next);
  if (winner)
    next = { ...next, phase: "game-over", winner };
  return { state: next, attackResult };
}
function arrivalCommand(before, after) {
  if (!before.openField || !before.grid.flat().some((sq) => sq.units.some((u) => u.alert && u.owner !== before.currentPlayer)))
    return null;
  const goal = stateFingerprint(after);
  const player = before.currentPlayer;
  const reaches = (next) => {
    const winner = next.winner ?? checkWinCondition(next);
    return stateFingerprint(winner ? { ...next, phase: "game-over", winner } : next) === goal;
  };
  for (const sq of before.grid.flat()) {
    const own = sq.units.filter((u) => u.owner === player);
    for (const unit of own)
      for (const to of getValidMoves(before, unit, sq.position)) {
        if (reaches(moveUnit(before, unit.id, sq.position, to)))
          return { type: "move", ids: [unit.id], from: sq.position, to };
      }
    for (let mask = 1;mask < 1 << own.length; mask++) {
      const group = own.filter((_, i) => mask & 1 << i);
      if (group.length < 2)
        continue;
      for (const to of getValidGroupMoves(before, group, sq.position)) {
        const ids2 = group.map((u) => u.id);
        if (reaches(moveUnits(before, ids2, sq.position, to)))
          return { type: "move", ids: ids2, from: sq.position, to };
      }
    }
  }
  for (const unit of getReserve(before, player))
    for (let col = 0;col < boardCols(before); col++) {
      const to = { col, row: getHomeRow(player, before) };
      if (reaches(deployUnit(before, unit.id, to)))
        return { type: "deploy", id: unit.id, to };
    }
  return null;
}

class BattleRecording {
  initial = null;
  commands = [];
  fingerprints = [];
  get hasCommands() {
    return this.commands.length > 0;
  }
  get commandCount() {
    return this.commands.length;
  }
  commandsFrom(start) {
    return structuredClone(this.commands.slice(start).map((e) => e.command));
  }
  reset() {
    this.initial = null;
    this.commands = [];
    this.fingerprints = [];
  }
  rewind(state) {
    const index = this.fingerprints.lastIndexOf(stateFingerprint(state));
    if (index < 0) {
      this.reset();
      return;
    }
    this.commands.length = index;
    this.fingerprints.length = index + 1;
  }
  capture(before, after, attack) {
    if (!["playing", "handoff"].includes(before.phase) || stateFingerprint(before) === stateFingerprint(after))
      return;
    if (!this.initial) {
      if (before.phase !== "playing")
        return;
      this.initial = structuredClone({ ...before, selectedSquare: null, combatLog: [] });
      this.fingerprints = [stateFingerprint(before)];
    }
    let command;
    const volley = !attack && before.phase === "playing" && before.currentPlayer === after.currentPlayer && arrivalCommand(before, after);
    if (volley)
      command = volley;
    else if (attack)
      command = { type: "attack", ids: attack.attackerIds, target: attack.targetSquare };
    else if (before.phase === "handoff")
      command = { type: "continue" };
    else if (before.currentPlayer !== after.currentPlayer)
      command = { type: "endTurn" };
    else if (after.cards?.played && !before.cards?.played) {
      const { slot, id, at } = after.cards.played;
      command = { type: "card", slot, ...id !== undefined ? { id } : {}, ...at ? { at } : {} };
    } else {
      const moved = after.grid.flat().flatMap((sq) => sq.units.map((unit) => ({
        unit,
        to: sq.position,
        from: before.grid.flat().find((old) => old.units.some((u) => u.id === unit.id))?.position
      }))).filter((p) => !p.from || p.from.col !== p.to.col || p.from.row !== p.to.row);
      const first = moved[0];
      const formation = moved.length > 1 && first?.from && moved.every((p) => p.from && p.from.col === first.from.col && p.from.row === first.from.row) && stateFingerprint(moveUnits(before, moved.map((p) => p.unit.id), first.from, first.to)) === stateFingerprint(after);
      if (moved.length > 1 && (moved.every((p) => !p.from) || moved.some((p) => p.unit.type === "artillery") || !formation)) {
        const last = moved.reduce((step, p) => {
          const next = p.from ? moveUnit(step, p.unit.id, p.from, p.to) : deployUnit(step, p.unit.id, p.to);
          this.capture(step, next);
          return next;
        }, before);
        if (stateFingerprint(last) !== stateFingerprint(after))
          throw new Error("Command outcome differs from live battle");
        return;
      }
      if (first)
        command = first.from ? { type: "move", ids: moved.map((p) => p.unit.id), from: first.from, to: first.to } : { type: "deploy", id: first.unit.id, to: first.to };
      else if (after.phase === "game-over")
        command = { type: "concede" };
      else if (after.actionPoints < before.actionPoints) {
        const formed = after.grid.flat().find((sq) => sq.units.some((u) => u.square && !before.grid.flat().some((old) => old.units.some((v) => v.id === u.id && v.square))));
        const alert = after.grid.flat().find((sq) => sq.units.some((u) => u.alert && !before.grid.flat().some((old) => old.units.some((v) => v.id === u.id && v.alert))));
        if (formed)
          command = { type: "square", at: formed.position };
        else if (alert)
          command = { type: "standTo", at: alert.position, ids: alert.units.filter((u) => u.alert && !before.grid.flat().some((old) => old.units.some((v) => v.id === u.id && v.alert))).map((u) => u.id) };
        else
          throw new Error("Unrecognized battle transition");
      } else
        throw new Error("Unrecognized battle transition");
    }
    const envelope = commandEnvelope(before, this.commands.length, command);
    if (this.fingerprints.at(-1) !== envelope.before)
      throw new Error("Unrecorded battle transition");
    const resolved = applyBattleCommand(before, envelope, this.commands.length).state;
    if (stateFingerprint(resolved) !== stateFingerprint(after))
      throw new Error("Command outcome differs from live battle");
    this.commands.push(envelope);
    this.fingerprints.push(stateFingerprint(after));
  }
  restore(replay, frames) {
    this.initial = replay.commands.length ? structuredClone(frames[0]) : null;
    this.commands = structuredClone(replay.commands);
    this.fingerprints = this.initial ? frames.map(stateFingerprint) : [];
  }
  export() {
    if (!this.initial)
      return null;
    return structuredClone({ version: 2, rules: RULES_VERSION, initial: this.initial, commands: this.commands, final: this.fingerprints.at(-1) });
  }
}

// src/deployment.ts
function editable(state) {
  return state.phase === "deployment" && !state.deploymentReady?.includes(state.currentPlayer);
}
function army(state) {
  return [...getReserve(state, state.currentPlayer), ...state.grid.flat().flatMap((sq) => sq.units).filter((u) => u.owner === state.currentPlayer)].sort((a, b) => b.level - a.level || a.id.localeCompare(b.id));
}
function updateFormation(state, reserves, place) {
  return {
    ...state,
    [state.currentPlayer === 1 ? "p1Reserve" : "p2Reserve"]: reserves,
    grid: state.grid.map((row) => row.map((sq) => ({ ...sq, units: place(sq.units, sq.position) })))
  };
}
function resetDeployment(state) {
  if (!editable(state))
    return state;
  return updateFormation(state, army(state), (units) => units.filter((u) => u.owner !== state.currentPlayer));
}
function createDeploymentState(scenario, openField = false) {
  let state = {
    ...openField ? createInitialState(scenario, true) : createBattleState(scenario),
    phase: "deployment",
    deploymentReady: [],
    rules: RULES_VERSION,
    ...scenario.reserveOrders ? { reserveOrders: { 2: scenario.reserveOrders } } : {}
  };
  state = resetDeployment(state);
  state = resetDeployment({ ...state, currentPlayer: 2 });
  return { ...state, currentPlayer: 1 };
}
function placeDeployment(state, id, to) {
  if (!editable(state) || to.row !== getHomeRow(state.currentPlayer, state))
    return state;
  const target = getSquare(state, to), unit = army(state).find((u) => u.id === id);
  if (!unit || !target || target.units.length >= 3 || target.units.some((u) => u.owner !== unit.owner || u.id === id))
    return state;
  return updateFormation(state, getReserve(state, state.currentPlayer).filter((u) => u.id !== id), (units, pos) => {
    const remaining = units.filter((u) => u.id !== id);
    return pos.col === to.col && pos.row === to.row ? [...remaining, { ...unit, hasMoved: false, hasAttacked: false, movedSquares: 0 }] : remaining;
  });
}
function quickDeployment(state) {
  if (!editable(state))
    return state;
  let next = resetDeployment(state);
  const troops = army(next), queues = ["infantry", "cavalry", "artillery", "warriors"].map((type) => troops.filter((u) => u.type === type));
  const row = getHomeRow(state.currentPlayer, state);
  const hill = (col) => getSquare(state, { col, row })?.terrain === "hill";
  const woods = (col) => getSquare(state, { col, row })?.terrain === "woods";
  const cols = boardCols(state);
  const columns = cols === 3 ? [[1, 0, 2], [0, 2, 1], [2, 1, 0]] : [[2, 1, 3, 0, 4], [0, 4, 1, 3, 2], [1, 3, 2, 0, 4]];
  for (let rank = 0;rank < 3; rank++)
    for (const [type, queue] of queues.entries()) {
      const unit = queue[rank];
      if (!unit)
        continue;
      const preferred = columns[type === 3 ? 0 : type].map((col) => state.currentPlayer === 1 ? col : cols - 1 - col);
      if (type === 2)
        preferred.sort((a, b) => Number(hill(b)) - Number(hill(a)));
      if (type === 3)
        preferred.sort((a, b) => Number(woods(b)) - Number(woods(a)));
      for (let offset = 0;offset < cols; offset++) {
        const col = preferred[(rank + offset) % cols];
        const placed = placeDeployment(next, unit.id, { col, row });
        if (placed !== next) {
          next = placed;
          break;
        }
      }
    }
  for (const unit of getReserve(next, next.currentPlayer))
    for (const col of columns[0]) {
      const placed = placeDeployment(next, unit.id, { col, row: getHomeRow(next.currentPlayer, next) });
      if (placed !== next) {
        next = placed;
        break;
      }
    }
  return next;
}
function canReadyDeployment(state) {
  return editable(state) && state.grid.flat().some((sq) => sq.units.some((u) => u.owner === state.currentPlayer));
}
function readyDeployment(state) {
  if (!canReadyDeployment(state))
    return state;
  const ready = [...state.deploymentReady ?? [], state.currentPlayer];
  return {
    ...state,
    deploymentReady: ready,
    selectedSquare: null,
    currentPlayer: ready.length === 2 ? 1 : state.currentPlayer === 1 ? 2 : 1,
    phase: ready.length === 2 ? "handoff" : "deployment-handoff"
  };
}

// src/online-core.ts
function seatForTurn(index) {
  return index % 2 === 0 ? 1 : 2;
}
function extractFormation(state, player) {
  const row = getHomeRow(player, state);
  return state.grid[row].flatMap((sq) => sq.units.filter((u) => u.owner === player).map((u) => ({ id: u.id, col: sq.position.col })));
}
function validFormation(value) {
  return Array.isArray(value) && value.length > 0 && value.length <= 9 && value.every((p) => !!p && typeof p === "object" && typeof p.id === "string" && p.id.length > 0 && p.id.length <= 100 && Number.isInteger(p.col) && p.col >= 0 && p.col <= 2);
}
function applyFormation(state, player, formation) {
  return readyDeployment(placeFormation(state, player, formation));
}
function placeFormation(state, player, formation) {
  if (state.phase !== "deployment" || !validFormation(formation))
    throw new Error("Invalid formation");
  let next = resetDeployment({ ...state, currentPlayer: player });
  for (const { id, col } of formation) {
    const placed = placeDeployment(next, id, { col, row: getHomeRow(player, state) });
    if (placed === next)
      throw new Error("Illegal formation placement");
    next = placed;
  }
  return next;
}
function battleStart(initial, blue, red) {
  if (initial.phase !== "deployment" || initial.deploymentReady?.length)
    throw new Error("Match must start in deployment");
  const afterBlue = applyFormation(initial, 1, blue);
  const afterRed = applyFormation({ ...afterBlue, phase: "deployment" }, 2, red);
  if (afterRed.phase !== "handoff")
    throw new Error("Both armies must be ready");
  return confirmHandoff({ ...afterRed, selectedSquare: null, combatLog: [] });
}
function applyTurn(state, turn) {
  const played = playTurn(state, turn.seat, turn.commands);
  if (stateFingerprint(played.state) !== turn.fingerprint)
    throw new Error("Turn outcome does not match its fingerprint");
  return played;
}
function playTurn(state, seat, commands) {
  if (state.phase !== "playing" || state.currentPlayer !== seat)
    throw new Error("Not this seat's turn");
  if (!Array.isArray(commands) || commands.length === 0 || commands.length > 200)
    throw new Error("Invalid turn");
  const steps = [];
  let current = state;
  for (const [i, command] of commands.entries()) {
    if (current.phase !== "playing")
      throw new Error("Orders after the turn ended");
    if (command?.type === "continue" || command?.type === "concede")
      throw new Error("Not a turn order");
    if (command?.type === "card")
      throw new Error("Command Cards are not played online");
    const { state: next, attackResult } = applyBattleCommand(current, commandEnvelope(current, 0, command), 0);
    steps.push({ before: current, after: next, attack: attackResult });
    current = next.phase === "handoff" ? confirmHandoff(next) : next;
    const last = i === commands.length - 1;
    if (!last && (command.type === "endTurn" || current.phase === "game-over"))
      throw new Error("Orders after the turn ended");
    if (last && command.type !== "endTurn" && current.phase !== "game-over")
      throw new Error("Turn was not finished");
  }
  return { state: current, steps };
}
function reconstructBattle(initial, blue, red, turns) {
  let state = battleStart(initial, blue, red);
  for (const [index, turn] of turns.entries()) {
    if (turn.seat !== seatForTurn(index))
      throw new Error("Turn submitted by the wrong seat");
    state = applyTurn(state, turn).state;
  }
  return state;
}
async function hashFormation(formation, salt) {
  const data = new TextEncoder().encode(`${salt}|${JSON.stringify(formation.map((p) => [p.id, p.col]))}`);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}
async function verifyFormation(formation, salt, commitHash) {
  return validFormation(formation) && typeof salt === "string" && salt.length >= 16 && await hashFormation(formation, salt) === commitHash;
}

// src/ranked-referee.ts
var RANKED_SCENARIO_COUNT = SCENARIOS.length;
function rankedInitialState(scenario) {
  if (!Number.isInteger(scenario) || !SCENARIOS[scenario])
    throw new Error("Invalid scenario");
  return createDeploymentState(SCENARIOS[scenario]);
}
async function validateRankedReveal(initial, seat, formation, salt, hash) {
  if (typeof salt !== "string" || salt.length > 256 || !await verifyFormation(formation, salt, hash))
    throw new Error("Formation does not match commitment");
  placeFormation(initial, seat, formation);
}
function refereeTurn(initial, blue, red, turns, proposed) {
  return applyTurn(reconstructBattle(initial, blue, red, turns), proposed).state;
}
async function rankedBotDeployment(initial, seat, seed) {
  if (!/^[0-9a-f]{33,}$/.test(seed))
    throw new Error("Invalid bot seed");
  const salt = seed.slice(0, 32);
  const mirror = parseInt(seed[32], 16) % 2 === 1;
  const formation = extractFormation(quickDeployment({ ...initial, currentPlayer: seat }), seat).map(({ id, col }) => ({ id, col: mirror ? 2 - col : col }));
  placeFormation(initial, seat, formation);
  return { formation, salt, commitHash: await hashFormation(formation, salt) };
}
function rankedBotTurn(state, difficulty, seed) {
  if (!/^[0-9a-f]{41,}$/.test(seed))
    throw new Error("Invalid bot seed");
  let hash = 2166136261;
  for (const char of `${seed.slice(33)}|${state.turnNumber}|${state.currentPlayer}`)
    hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  const random = seeded(hash);
  const seat = state.currentPlayer;
  const recording = new BattleRecording;
  let current = state;
  try {
    for (let i = 0;i < 40 && current.phase === "playing"; i++) {
      const step = computerStep(current, difficulty, random);
      if (!step)
        break;
      const winner = step.state.winner ?? checkWinCondition(step.state);
      const next = winner ? { ...step.state, phase: "game-over", winner } : step.state;
      recording.capture(current, next, step.attackResult);
      current = next;
    }
  } catch (error) {
    console.error("AI order not recordable", error);
  }
  const commands = recording.commandsFrom(0);
  if (current.phase === "playing")
    commands.push({ type: "endTurn" });
  return { seat, commands, fingerprint: stateFingerprint(playTurn(state, seat, commands).state) };
}
export {
  RANKED_SCENARIO_COUNT,
  RULES_VERSION,
  rankedBotDeployment,
  rankedBotTurn,
  rankedInitialState,
  reconstructBattle,
  refereeTurn,
  validateRankedReveal
};
