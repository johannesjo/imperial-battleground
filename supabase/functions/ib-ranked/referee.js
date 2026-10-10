// src/types.ts
var SCENARIOS = [
  {
    name: "Border Clash",
    description: "Open flanks • 3 regiments",
    army: [
      { type: "infantry", level: 2 },
      { type: "cavalry", level: 2 },
      { type: "artillery", level: 2 }
    ]
  },
  {
    name: "Battle Lines",
    description: "Combined arms • reserves",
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
    description: "Large armies • gun batteries",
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
var RULES_VERSION = 2;
var GRID_COLS = 3;
var GRID_ROWS = 4;
var MAX_UNITS_PER_SQUARE = 3;
var DEFAULT_AP = 2;
var MAX_EXTRA_ORDERS = 2;
var OPENING_BARRAGE_ORDERS = 2;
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
  1: 6,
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
var CANISTER_POWER = 16;
var SQUARE_CAVALRY_COVER = 12;
var SQUARE_GUN_POWER = 10;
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
  const rank = { infantry: 0, cavalry: 1, artillery: 2 };
  return [...units].sort((a, b) => rank[a.type] - rank[b.type]);
}
var figureHp = (unit) => {
  const experience = unit.experience ?? 0;
  return FIGURE_HP + (experience >= ELITE_XP ? ELITE_FIGURE_HP : experience >= VETERAN_XP ? VETERAN_FIGURE_HP : 0);
};
var isElite = (unit) => (unit.experience ?? 0) >= ELITE_XP;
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
function createGrid() {
  const rows = [];
  for (let r = 0;r < GRID_ROWS; r++) {
    const row = [
      createSquare(0, r),
      createSquare(1, r),
      createSquare(2, r)
    ];
    rows.push(row);
  }
  return rows;
}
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
function createInitialState(scenario) {
  return {
    grid: createGrid(),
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
function getSquare(state, pos) {
  const row = state.grid[pos.row];
  if (!row)
    return;
  return row[pos.col];
}
function getReserve(state, player) {
  return player === 1 ? state.p1Reserve : state.p2Reserve;
}
function getHomeRow(player) {
  return player === 1 ? 0 : 3;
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
function isInBounds(pos) {
  return pos.col >= 0 && pos.col < GRID_COLS && pos.row >= 0 && pos.row < GRID_ROWS;
}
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
function getValidMoves(state, unit, from) {
  if (unit.owner !== state.currentPlayer)
    return [];
  if (unit.advance)
    return canFitInSquare(state, unit.advance, unit) ? [unit.advance] : [];
  if (unit.hasMoved || unit.hasAttacked)
    return [];
  const moves = [];
  const homeRow = getHomeRow(unit.owner);
  const engaged = isEngaged(state, from, unit.owner);
  const allowed = (pos) => !engaged || !isEngaged(state, pos, unit.owner);
  if (unit.type === "artillery") {
    for (const dir of ORTHOGONAL) {
      const to = { col: from.col + dir.col, row: from.row + dir.row };
      if (isInBounds(to) && to.row === homeRow && canFitInSquare(state, to, unit) && allowed(to)) {
        moves.push(to);
      }
    }
    return moves;
  }
  if (unit.type === "infantry") {
    for (const dir of ORTHOGONAL) {
      const to = { col: from.col + dir.col, row: from.row + dir.row };
      if (isInBounds(to) && canFitInSquare(state, to, unit) && allowed(to)) {
        moves.push(to);
      }
    }
    return moves;
  }
  if (unit.type === "cavalry") {
    for (const dir of ORTHOGONAL) {
      const step1 = { col: from.col + dir.col, row: from.row + dir.row };
      if (isInBounds(step1) && canFitInSquare(state, step1, unit) && allowed(step1)) {
        moves.push(step1);
        if (isEngaged(state, step1, unit.owner))
          continue;
        const step2 = { col: step1.col + dir.col, row: step1.row + dir.row };
        if (isInBounds(step2) && canFitInSquare(state, step2, unit) && allowed(step2)) {
          moves.push(step2);
        }
      }
      if (isInBounds(step1) && !hasEnemyUnits(state, step1, unit.owner) && canEnterTerrain(state, step1, unit) && allowed(step1) && !isEngaged(state, step1, unit.owner)) {
        for (const dir2 of ORTHOGONAL) {
          if (dir2.col === -dir.col && dir2.row === -dir.row)
            continue;
          if (dir2.col === dir.col && dir2.row === dir.row)
            continue;
          const step2 = { col: step1.col + dir2.col, row: step1.row + dir2.row };
          if (isInBounds(step2) && canFitInSquare(state, step2, unit) && allowed(step2) && !(step2.col === from.col && step2.row === from.row)) {
            if (!moves.some((m) => m.col === step2.col && m.row === step2.row)) {
              moves.push(step2);
            }
          }
        }
      }
    }
    return moves;
  }
  return moves;
}
function getValidGroupMoves(state, units, from) {
  if (units.length < 2)
    return [];
  const advance = units[0].advance;
  if (advance && units.every((u) => u.advance?.col === advance.col && u.advance.row === advance.row)) {
    const sq = getSquare(state, advance);
    return sq && units.every((u) => canFitInSquare(state, advance, u)) && sq.units.length + units.length <= MAX_UNITS_PER_SQUARE ? [advance] : [];
  }
  if (units.some((u) => u.hasMoved || u.hasAttacked || u.type === "artillery"))
    return [];
  const allCavalry = units.every((u) => u.type === "cavalry");
  const candidates = getValidMoves(state, units[0], from);
  return candidates.filter((to) => (allCavalry || Math.abs(to.col - from.col) + Math.abs(to.row - from.row) === 1) && units.every((unit) => getValidMoves(state, unit, from).some((p) => p.col === to.col && p.row === to.row)) && (getSquare(state, to)?.units.length ?? 3) + units.length <= MAX_UNITS_PER_SQUARE);
}
function canDeploy(state, player, target) {
  const homeRow = getHomeRow(player);
  if (target.row !== homeRow)
    return false;
  if (!isInBounds(target))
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
  if (unit.type === "cavalry" && unit.hasMoved && unit.movedSquares > 1)
    return false;
  return true;
}
function hasEnemyUnits(state, pos, attackerOwner) {
  const sq = getSquare(state, pos);
  if (!sq)
    return false;
  return sq.units.some((u) => u.owner !== attackerOwner);
}
function getValidAttacks(state, from, unitId) {
  const sq = getSquare(state, from);
  if (!sq)
    return [];
  let attackers = sq.units.filter((u) => canUnitAttack(u));
  if (unitId) {
    attackers = attackers.filter((u) => u.id === unitId);
  }
  if (attackers.length === 0)
    return [];
  const owner = attackers[0].owner;
  const targets = [];
  const hasAdjacentAttacker = attackers.some((u) => u.type === "infantry" || u.type === "cavalry");
  const hasArtillery = attackers.some((u) => u.type === "artillery");
  if (hasAdjacentAttacker) {
    for (const dir of ORTHOGONAL) {
      const target = { col: from.col + dir.col, row: from.row + dir.row };
      if (isInBounds(target) && hasEnemyUnits(state, target, owner)) {
        targets.push(target);
      }
    }
  }
  if (hasArtillery) {
    for (let r = 0;r < GRID_ROWS; r++) {
      if (r === from.row)
        continue;
      const target = { col: from.col, row: r };
      if (hasEnemyUnits(state, target, owner) && !targets.some((t) => t.col === target.col && t.row === target.row)) {
        targets.push(target);
      }
    }
  }
  return targets;
}
function isEngaged(state, pos, owner) {
  return ORTHOGONAL.some((d) => getSquare(state, { col: pos.col + d.col, row: pos.row + d.row })?.units.some((u) => u.owner !== owner && u.type !== "artillery"));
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
function createDeploymentState(scenario) {
  let state = { ...createBattleState(scenario), phase: "deployment", deploymentReady: [], rules: RULES_VERSION };
  state = resetDeployment(state);
  state = resetDeployment({ ...state, currentPlayer: 2 });
  return { ...state, currentPlayer: 1 };
}
function placeDeployment(state, id, to) {
  if (!editable(state) || to.row !== getHomeRow(state.currentPlayer))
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
  const troops = army(next), queues = ["infantry", "cavalry", "artillery"].map((type) => troops.filter((u) => u.type === type));
  const row = getHomeRow(state.currentPlayer);
  const hill = (col) => getSquare(state, { col, row })?.terrain === "hill";
  for (let rank = 0;rank < 3; rank++)
    for (const [type, queue] of queues.entries()) {
      const unit = queue[rank];
      if (!unit)
        continue;
      const preferred = (type === 0 ? [1, 0, 2] : type === 1 ? [0, 2, 1] : [2, 1, 0]).map((col) => state.currentPlayer === 1 ? col : 2 - col);
      if (type === 2)
        preferred.sort((a, b) => Number(hill(b)) - Number(hill(a)));
      for (let offset = 0;offset < 3; offset++) {
        const col = preferred[(rank + offset) % 3];
        const placed = placeDeployment(next, unit.id, { col, row });
        if (placed !== next) {
          next = placed;
          break;
        }
      }
    }
  for (const unit of getReserve(next, next.currentPlayer))
    for (const col of [1, 0, 2]) {
      const placed = placeDeployment(next, unit.id, { col, row: getHomeRow(next.currentPlayer) });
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

// src/horde.ts
var CARD_POWER = 3;
var regiments = (type, level, count) => Array.from({ length: count }, () => ({ type, level }));
var HORDE_COMMANDERS = {
  drillmaster: {
    id: "drillmaster",
    title: "The Drillmaster",
    description: `Musketeers, cavalry and a field gun. Musketeers start drilled: +${CARD_POWER} damage per figure.`,
    army: SCENARIOS[0].army,
    power: { infantry: CARD_POWER }
  },
  cavalry: {
    id: "cavalry",
    title: "Cavalry General",
    description: `Two heavy cavalry regiments (+${CARD_POWER} damage per figure) and a musketeer regiment, no guns. With no losses, replacements are cavalry.`,
    army: [{ type: "infantry", level: 2 }, ...regiments("cavalry", 2, 2)],
    power: { cavalry: CARD_POWER },
    fallback: "cavalry"
  },
  gunner: {
    id: "gunner",
    title: "Master Gunner",
    description: `Two field guns firing canister (${CANISTER_POWER} damage at range 1) and two musketeer regiments, no cavalry. With no losses, replacements are field guns.`,
    army: [...regiments("infantry", 2, 2), ...regiments("artillery", 2, 2)],
    canister: true,
    fallback: "artillery"
  },
  levy: {
    id: "levy",
    title: "Levée en Masse",
    description: "Eight one-figure musketeer regiments and a field gun. Every victory adds a one-figure conscript regiment.",
    army: [...regiments("infantry", 1, 8), { type: "artillery", level: 2 }],
    conscripts: 1
  },
  guard: {
    id: "guard",
    title: "Old Guard",
    description: "Elite Guard cuirassiers, a Veteran musketeer regiment and a Veteran field gun. No replacements after victories: only captured regiments and reinforcement cards add regiments.",
    army: [{ type: "cavalry", level: 3, xp: ELITE_XP, guard: true }, { type: "infantry", level: 3, xp: VETERAN_XP }, { type: "artillery", level: 2, xp: VETERAN_XP }],
    replacements: false
  }
};
var MARSHAL_POWER = 4;
var COLONEL_ELITES = 2;
var HORDE_MARSHALS = {
  gunner: {
    id: "gunner",
    name: "Marshal Valcourt",
    epithet: "the Gunner",
    description: `His guns fire canister (${CANISTER_POWER} damage at range 1) and deal +${MARSHAL_POWER} damage per figure.`
  },
  hammer: {
    id: "hammer",
    name: "General Adler",
    epithet: "the Hammer",
    description: `+${OPENING_BARRAGE_ORDERS} attack orders on his first turn.`
  },
  anvil: { id: "anvil", name: "Marshal Brandt", epithet: "the Anvil", description: "+1 attack order every turn." },
  raider: {
    id: "raider",
    name: "Count Orsini",
    epithet: "the Raider",
    description: `His cavalry ride with +1 figure (max 5) and +${MARSHAL_POWER} damage per figure.`
  },
  colonel: {
    id: "colonel",
    name: "The Grey Colonel",
    epithet: "of the Old Guard",
    description: `${COLONEL_ELITES} of his regiments are Elites: +${ELITE_POWER} damage and +${ELITE_FIGURE_HP} health per figure, and they never fall back.`
  }
};
var HORDE_ARMIES = {
  line: {
    id: "line",
    title: "Line Regiments",
    description: "A balanced mix of musketeers, cavalry and guns.",
    pattern: ["infantry", "cavalry", "artillery", "infantry"]
  },
  cavalry: {
    id: "cavalry",
    title: "Cavalry Screen",
    description: "Fast riders that hunt exposed guns and flanks.",
    pattern: ["cavalry", "infantry", "cavalry", "cavalry", "artillery"],
    captured: "cavalry"
  },
  battery: {
    id: "battery",
    title: "Gun Line",
    description: "Massed guns behind a thin musketeer screen.",
    pattern: ["artillery", "infantry", "artillery", "infantry", "cavalry"],
    captured: "artillery"
  },
  columns: {
    id: "columns",
    title: "Massed Columns",
    description: "Deep musketeer columns, little support.",
    pattern: ["infantry", "infantry", "cavalry", "infantry", "infantry", "artillery"],
    experience: 1
  },
  siege: {
    id: "siege",
    title: "Siege Train",
    description: `Guns fire canister: ${CANISTER_POWER} damage at range 1.`,
    pattern: ["artillery", "artillery", "infantry", "artillery", "cavalry", "infantry"],
    captured: "artillery",
    canister: true
  },
  raiders: {
    id: "raiders",
    title: "Raiding Party",
    description: `Fast riders: +${OPENING_BARRAGE_ORDERS} attack orders on turn one.`,
    pattern: ["cavalry", "cavalry", "infantry", "cavalry"],
    captured: "cavalry",
    openingOrders: OPENING_BARRAGE_ORDERS
  },
  woods: {
    id: "woods",
    title: "Woods Screen",
    description: `Dug into woods: −${WOODS_COVER} per shot, no charge bonus.`,
    pattern: ["infantry", "infantry", "artillery", "infantry", "cavalry"],
    experience: 1,
    dugIn: true
  }
};
var CARDS = [
  { id: "infantry-power", title: "Drilled Musketeers", description: "+3 damage per figure for all musketeers, new recruits too." },
  { id: "cavalry-power", title: "Heavy Cavalry", description: "+3 damage per figure for all cavalry, new recruits too." },
  { id: "artillery-power", title: "Improved Guns", description: "+3 damage per figure for all guns, new recruits too." },
  { id: "figures", title: "Expanded Regiments", description: "+1 figure for every regiment, new recruits too. Max 5 figures." },
  { id: "infantry-reinforcements", title: "Fresh Musketeers", description: "2 musketeer regiments join." },
  { id: "combined-reinforcements", title: "Specialist Reinforcements", description: "1 cavalry and 1 field gun join." },
  { id: "orders", title: "Staff Officers", description: `+1 attack order every turn. Max ${DEFAULT_AP + MAX_EXTRA_ORDERS} per turn.` },
  { id: "guard-cavalry", title: "Guard Cuirassiers", description: "An Elite heavy cavalry regiment joins. Once per run." },
  { id: "artillery-reinforcements", title: "Grand Battery", description: "2 field guns join." },
  { id: "conscript-reinforcements", title: "Conscription", description: "3 one-figure musketeer regiments join. Numbers, not quality." },
  { id: "barrage", title: "Opening Barrage", description: `+${OPENING_BARRAGE_ORDERS} attack orders on your first turn of every battle.` },
  { id: "canister", title: "Canister Shot", description: `Guns deal ${CANISTER_POWER} damage per figure at range 1, up from 6.` }
];
function troopPowerBonus(unit) {
  const experience = unit.experience ?? 0;
  return (unit.powerBonus ?? 0) + (experience >= ELITE_XP ? ELITE_POWER : experience >= VETERAN_XP ? VETERAN_POWER : 0);
}

// src/actions.ts
function mapGrid(state, fn) {
  return state.grid.map((gridRow, r) => gridRow.map((sq, c) => fn(sq, c, r)));
}
function withoutAdvance({ advance: _, ...unit }) {
  return unit;
}
function marching({ square: _, ...unit }) {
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
  const homeRow = getHomeRow(state.currentPlayer);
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
  return newState;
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
  return newState;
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
  return newState;
}
function resetPlayerUnits(state, player) {
  const grid = mapGrid(state, (sq) => ({
    ...sq,
    units: sq.units.map((u) => u.owner === player ? { ...withoutAdvance(u), hasMoved: false, hasAttacked: false, movedSquares: 0 } : u)
  }));
  return { ...state, grid };
}
function ordersPerTurn(state, player, turn = state.turnNumber) {
  return DEFAULT_AP + (state.extraOrders?.[player] ?? 0) + (turn === 1 ? state.openingOrders?.[player] ?? 0 : 0);
}
function recoverPlayerUnits(state, player) {
  if (!state.grid.some((row) => row.some((sq) => sq.units.some((u) => u.owner === player && (u.shaken || u.advance)))))
    return state;
  const grid = mapGrid(state, (sq) => ({
    ...sq,
    units: sq.units.map((u) => {
      if (u.owner !== player || !u.shaken && !u.advance)
        return u;
      const { shaken: _, ...rest } = withoutAdvance(u);
      return rest;
    })
  }));
  return { ...state, grid };
}
function endTurn(state) {
  const nextPlayer = state.currentPlayer === 1 ? 2 : 1;
  const nextTurn = nextPlayer === 1 ? state.turnNumber + 1 : state.turnNumber;
  const newState = resetPlayerUnits(recoverPlayerUnits(state, state.currentPlayer), nextPlayer);
  const orders = ordersPerTurn(state, nextPlayer, nextTurn);
  const held = state.holdTurns !== undefined && nextPlayer === 1 && nextTurn > state.holdTurns;
  const winner = held ? state.winner ?? checkWinCondition(state) ?? 1 : state.winner;
  return {
    ...newState,
    winner,
    currentPlayer: nextPlayer,
    actionPoints: orders,
    maxActionPoints: orders,
    selectedSquare: null,
    phase: winner ? "game-over" : "handoff",
    turnNumber: nextTurn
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
    const eligible = getSquare(state, from)?.units.filter((u) => u.owner === state.currentPlayer && (!unitIds || unitIds.includes(u.id)) && getValidAttacks(state, from, u.id).some((t) => t.col === target.col && t.row === target.row)) ?? [];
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
  const cover = TERRAIN_COVER[targetTerrain] ?? 0;
  const power = Math.max(MIN_POWER, Math.min(MAX_POWER, calculatePower(bonuses) + (exposedGuns ? ARTILLERY_VULNERABILITY_POWER : 0)) - cover);
  const terrainNotes = cover ? [`${targetTerrain === "farmhouse" ? "Farmhouse" : "Woods"} cover: −${cover} damage per incoming shot.`] : [];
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
          modifiers.push(targetTerrain === "farmhouse" ? "farmhouse prevents charge bonus" : "woods prevent charge bonus");
        if (square) {
          unitPower = Math.max(MIN_POWER, unitPower - SQUARE_CAVALRY_COVER);
          modifiers.push(`square −${SQUARE_CAVALRY_COVER}`);
        }
      }
      if (cover)
        modifiers.push(`${targetTerrain} −${cover}`);
      if (exposedGuns && unit.type !== "artillery")
        modifiers.push("exposed guns +4");
      const training = troopPowerBonus(unit);
      if (training) {
        unitPower += training;
        modifiers.push(`Horde rank & upgrades +${training}`);
      }
      pools.push({ unitId: unit.id, type: unit.type, distance, shots: unit.level, power: unitPower, modifiers });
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
  const retreats = [];
  const retreatMoves = [];
  const cornered = [];
  const garrison = getSquare(state, target)?.terrain === "farmhouse";
  for (const [index, damage] of unitDamage.entries()) {
    if (damage.destroyed || damage.damage < (plan.bombardment ? 1 : 2))
      continue;
    const unit = getSquare(newState, target)?.units.find((u) => u.id === damage.unitId);
    if (!unit || isElite(unit) || garrison && unit.type === "infantry")
      continue;
    const to = { col: target.col, row: target.row + (unit.owner === 1 ? -1 : 1) };
    if (canFitInSquare(newState, to, unit)) {
      newState = removeUnitFromSquare(newState, target, unit.id);
      newState = addUnitToSquare(newState, to, { ...marching(unit), hasMoved: true, movedSquares: 1, shaken: true });
      retreats.push(to);
      retreatMoves.push({ unitId: unit.id, to });
      continue;
    }
    const hp = figureHp(unit), level = unit.level - 1;
    const remaining = level * hp;
    unitDamage[index] = {
      ...damage,
      damage: damage.damage + 1,
      healthDamage: damage.healthDamage + damage.remainingHealth - remaining,
      remainingHealth: remaining,
      wounds: 0,
      destroyed: level === 0
    };
    newState = level > 0 ? { ...newState, grid: mapGrid(newState, (sq, c, r) => r === target.row && c === target.col ? { ...sq, units: sq.units.map((u) => u.id === unit.id ? { ...marching(u), level, wounds: 0, shaken: true } : u) } : sq) } : removeUnitFromSquare(newState, target, unit.id);
    cornered.push(unit.id);
  }
  const advanceIds = getSquare(newState, target)?.units.length ? [] : allAttackers.filter((u) => u.type !== "artillery" && canEnterTerrain(newState, target, u) && plan.attackerSquares.some((p) => Math.abs(p.col - target.col) + Math.abs(p.row - target.row) === 1 && getSquare(newState, p)?.units.some((v) => v.id === u.id))).map((u) => u.id);
  if (advanceIds.length)
    newState = { ...newState, grid: mapGrid(newState, (sq) => sq.units.some((u) => advanceIds.includes(u.id)) ? { ...sq, units: sq.units.map((u) => advanceIds.includes(u.id) ? { ...u, advance: target } : u) } : sq) };
  return {
    state: { ...newState, actionPoints: state.actionPoints - 1 },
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
      hasMelee: plan.lineShots > 0,
      hasArtillery: allAttackers.some((u) => u.type === "artillery")
    }
  };
}
function checkWinCondition(state) {
  for (const player of [1, 2]) {
    const enemyHome = getHomeRow(player === 1 ? 2 : 1);
    if (getSquare(state, { col: 1, row: enemyHome })?.units.some((u) => u.owner === player))
      return player;
  }
  const p1OnGrid = state.grid.some((row) => row.some((sq) => sq.units.some((u) => u.owner === 1)));
  const p1InReserve = state.p1Reserve.length > 0;
  const p2OnGrid = state.grid.some((row) => row.some((sq) => sq.units.some((u) => u.owner === 2)));
  const p2InReserve = state.p2Reserve.length > 0;
  if (!p2OnGrid && !p2InReserve)
    return 1;
  if (!p1OnGrid && !p1InReserve)
    return 2;
  return null;
}

// src/ai.ts
function strongestAttack(state) {
  if (!state.actionPoints)
    return 0;
  const squares = state.grid.flat();
  const sources = squares.filter((sq) => sq.units.some((u) => u.owner === state.currentPlayer)).map((sq) => sq.position);
  return Math.max(0, ...squares.filter((sq) => sq.units.some((u) => u.owner !== state.currentPlayer)).map((sq) => Math.min(sq.units.reduce((n, u) => n + remainingHealth(u) / FIGURE_HP, 0), previewAttack(state, sources, sq.position).damage)));
}
function artilleryPotential(state, id, from) {
  const ready = {
    ...state,
    actionPoints: state.maxActionPoints,
    grid: state.grid.map((row) => row.map((sq) => ({ ...sq, units: sq.units.map((u) => u.id === id ? { ...u, hasMoved: false, hasAttacked: false, movedSquares: 0 } : u) })))
  };
  return Math.max(0, ...ready.grid.flat().filter((sq) => sq.units.some((u) => u.owner !== state.currentPlayer)).map((sq) => Math.min(sq.units.reduce((sum, u) => sum + remainingHealth(u) / FIGURE_HP, 0), previewAttack(ready, [from], sq.position, [id]).damage)));
}
function replyRisk(state) {
  const reply = confirmHandoff(endTurn(state));
  let risk = strongestAttack(reply);
  for (const sq of reply.grid.flat()) {
    for (const unit of sq.units.filter((u) => u.owner === reply.currentPlayer)) {
      for (const to of getValidMoves(reply, unit, sq.position)) {
        const moved = moveUnit(reply, unit.id, sq.position, to);
        if (checkWinCondition(moved) === reply.currentPlayer)
          return 1000;
        risk = Math.max(risk, strongestAttack(moved));
      }
    }
  }
  return risk;
}
function coordinationValue(state) {
  const own = state.grid.flat().filter((sq) => sq.units.some((u) => u.owner === state.currentPlayer));
  const enemy = state.grid.flat().filter((sq) => sq.units.some((u) => u.owner !== state.currentPlayer));
  const distance = (a, b) => Math.abs(a.col - b.col) + Math.abs(a.row - b.row);
  let value = 0;
  for (const sq of own) {
    if (sq.units.some((u) => u.type === "artillery")) {
      const screened = own.some((guard) => guard.units.some((u) => u.type === "infantry") && guard.position.col === sq.position.col && (guard.position.row === sq.position.row || guard.position.row === sq.position.row + (state.currentPlayer === 1 ? 1 : -1)));
      const threatened = enemy.some((target) => target.units.some((u) => u.type !== "artillery") && distance(target.position, sq.position) <= 2);
      value += screened ? threatened ? 2 : 0.6 : threatened ? -1 : 0;
    }
    if (sq.units.some((u) => u.type === "cavalry"))
      for (const target of enemy) {
        if (distance(sq.position, target.position) !== 1)
          continue;
        const otherDirection = own.some((ally) => ally !== sq && distance(ally.position, target.position) === 1 && ally.units.some((u) => u.type !== "artillery"));
        if (otherDirection)
          value += 1.4;
        if (target.units.every((u) => u.type === "artillery"))
          value += 0.8;
      }
  }
  return value;
}
function computerStep(state, difficulty = "veteran") {
  const own = state.grid.flat().filter((sq) => sq.units.some((u) => u.owner === state.currentPlayer));
  const enemy = state.grid.flat().filter((sq) => sq.units.some((u) => u.owner !== state.currentPlayer));
  const sources = own.map((sq) => sq.position);
  const enemyHome = getHomeRow(state.currentPlayer === 1 ? 2 : 1);
  const candidates = [];
  const offer = (score, action) => {
    candidates.push({ score, action });
  };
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
      const plan = previewAttack(state, group.sources, target.position, group.ids);
      const key = plan.pools.map((p) => p.unitId).sort().join(",");
      if (considered.has(key))
        continue;
      considered.add(key);
      if (state.actionPoints > 0 && plan.totalShots > 0) {
        const hp = target.units.reduce((sum, u) => sum + remainingHealth(u) / FIGURE_HP, 0);
        const flagThreat = target.position.row === getHomeRow(state.currentPlayer) + (state.currentPlayer === 1 ? 1 : -1);
        offer(Math.min(hp, plan.damage) * 3 + (flagThreat ? 1 : 0) - plan.totalShots * 0.08, () => attackSquare(state, group.sources, target.position, group.ids));
      }
    }
  }
  for (const square of own) {
    for (const unit of square.units) {
      const artillery = unit.type === "artillery";
      const previousPotential = artillery ? artilleryPotential(state, unit.id, square.position) : 0;
      for (const to of getValidMoves(state, unit, square.position)) {
        const moved = moveUnit(state, unit.id, square.position, to);
        if (checkWinCondition(moved) === state.currentPlayer)
          return { state: moved };
        const distance = (pos) => artillery ? Math.min(3, ...enemy.map((sq) => Math.abs(sq.position.col - pos.col))) : Math.abs(pos.row - enemyHome) + Math.abs(pos.col - 1);
        const progress = distance(square.position) - distance(to);
        const enemiesNearby = enemy.filter((sq) => Math.abs(sq.position.row - to.row) + Math.abs(sq.position.col - to.col) === 1);
        const support = getSquare(moved, to).units.reduce((sum, u) => sum + u.level, 0);
        const danger = enemiesNearby.reduce((sum, sq) => sum + sq.units.reduce((n, u) => n + remainingHealth(u) / FIGURE_HP, 0), 0);
        const attackGain = state.actionPoints ? bestAttack(moved) - previousAttack : 0;
        const terrainValue = (pos) => getSquare(state, pos)?.terrain === "hill" && unit.type === "artillery" ? 1.8 : getSquare(state, pos)?.terrain === "woods" ? 0.4 : getSquare(state, pos)?.terrain === "farmhouse" ? 0.7 : 0;
        const abandonsFlag = square.position.col === 1 && square.position.row === getHomeRow(state.currentPlayer) && square.units.length === 1 && enemy.some((sq) => Math.abs(sq.position.row - square.position.row) + Math.abs(sq.position.col - 1) <= 2);
        const futureGain = artillery ? artilleryPotential(moved, unit.id, to) - previousPotential : 0;
        offer((artillery ? progress * 2 : 0.3 + progress * 1.4) + attackGain * 3 + futureGain * 2.5 + (difficulty === "veteran" ? coordinationValue(moved) - previousCoordination : 0) + terrainValue(to) - terrainValue(square.position) - Math.max(0, danger - support) * 0.15 - (abandonsFlag ? 5 : 0) - (unit.square ? Math.max(0, squareValue(square.position)) : 0), () => ({ state: moved }));
      }
    }
  }
  for (const square of own) {
    const value = squareValue(square.position);
    if (!value || !squareFormers(state, square.position).length)
      continue;
    offer(value - 0.6, () => ({ state: formSquare(state, square.position) }));
  }
  const reserve = getReserve(state, state.currentPlayer);
  for (const unit of reserve) {
    for (let col = 0;col < 3; col++) {
      const to = { col, row: getHomeRow(state.currentPlayer) };
      if (canDeploy(state, state.currentPlayer, to)) {
        const guardingFlag = col === 1 && !getSquare(state, to).units.length;
        offer(guardingFlag ? 5 : 0.5, () => ({ state: deployUnit(state, unit.id, to) }));
      }
    }
  }
  const risk = (next) => difficulty === "veteran" ? replyRisk(next) * 1.2 : 0;
  let bestScore = -risk(state) + strongestAttack(state) * 0.7;
  let chosen = null;
  for (const candidate of candidates.sort((a, b) => b.score - a.score).slice(0, difficulty === "veteran" ? 12 : 3)) {
    let score = candidate.score;
    const projected = candidate.action().state;
    score += checkWinCondition(projected) === state.currentPlayer ? 1000 : strongestAttack(projected) * 0.7 - risk(projected);
    if (score > bestScore + 0.01) {
      bestScore = score;
      chosen = candidate.action;
    }
  }
  return chosen?.() ?? null;
}

// src/commands.ts
var object = (value) => !!value && typeof value === "object" && !Array.isArray(value);
var integer = (value, min, max) => Number.isInteger(value) && Number(value) >= min && Number(value) <= max;
var position = (value) => object(value) && integer(value.col, 0, 2) && integer(value.row, 0, 3);
var ids = (value) => Array.isArray(value) && value.length > 0 && value.length <= 36 && value.every((id) => typeof id === "string" && id.length > 0 && id.length <= 100) && new Set(value).size === value.length;
function validCommand(value) {
  if (!object(value))
    return false;
  switch (value.type) {
    case "move":
      return ids(value.ids) && position(value.from) && position(value.to);
    case "deploy":
      return typeof value.id === "string" && value.id.length > 0 && value.id.length <= 100 && position(value.to);
    case "attack":
      return ids(value.ids) && position(value.target);
    case "square":
      return position(value.at);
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
    ...u.square ? ["square"] : []
  ];
  const extra = state.extraOrders ? [[state.extraOrders[1] ?? 0, state.extraOrders[2] ?? 0]] : [];
  const opening = state.openingOrders ? [["opening", state.openingOrders[1] ?? 0, state.openingOrders[2] ?? 0]] : [];
  const canister = state.canister?.length ? [["canister", ...[...state.canister].sort()]] : [];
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
    ...state.holdTurns !== undefined ? [["hold", state.holdTurns]] : [],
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
  if (!object(value) || !integer(value.sequence, 0, Number.MAX_SAFE_INTEGER) || value.sequence !== expectedSequence || value.player !== state.currentPlayer || value.turn !== state.turnNumber || value.before !== stateFingerprint(state) || !validCommand(value.command))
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
    if (attack)
      command = { type: "attack", ids: attack.attackerIds, target: attack.targetSquare };
    else if (before.phase === "handoff")
      command = { type: "continue" };
    else if (before.currentPlayer !== after.currentPlayer)
      command = { type: "endTurn" };
    else {
      const moved = after.grid.flat().flatMap((sq) => sq.units.map((unit) => ({
        unit,
        to: sq.position,
        from: before.grid.flat().find((old) => old.units.some((u) => u.id === unit.id))?.position
      }))).filter((p) => !p.from || p.from.col !== p.to.col || p.from.row !== p.to.row);
      const first = moved[0];
      if (moved.length > 1 && moved.every((p) => !p.from)) {
        const last = moved.reduce((step, p) => {
          const next = deployUnit(step, p.unit.id, p.to);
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
        if (!formed)
          throw new Error("Unrecognized battle transition");
        command = { type: "square", at: formed.position };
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
  export() {
    if (!this.initial)
      return null;
    return structuredClone({ version: 2, rules: RULES_VERSION, initial: this.initial, commands: this.commands, final: this.fingerprints.at(-1) });
  }
}

// src/online-core.ts
function seatForTurn(index) {
  return index % 2 === 0 ? 1 : 2;
}
function extractFormation(state, player) {
  const row = getHomeRow(player);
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
    const placed = placeDeployment(next, id, { col, row: getHomeRow(player) });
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
function rankedBotTurn(state, difficulty) {
  const seat = state.currentPlayer;
  const recording = new BattleRecording;
  let current = state;
  try {
    for (let i = 0;i < 40 && current.phase === "playing"; i++) {
      const step = computerStep(current, difficulty);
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
