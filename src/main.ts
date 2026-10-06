// src/main.ts
import type { AttackResult, GameState, Position, SquarePreview } from './types';
import { createInitialState, createBattleState, getSquare, getReserve, getHomeRow } from './game-state';
import { getValidMoves, getValidGroupMoves, getValidAttacks, canDeploy } from './rules';
import { deployUnit, moveUnit, moveUnits, attackSquare, endTurn, confirmHandoff, checkWinCondition, previewAttack } from './actions';
import { BATTLE_DURATION, MOVE_DURATION, IMPACT_TIME, battlePhase } from './battle-animation';
import type { BattleAnimation } from './battle-animation';
import { UNIT_NAMES, coordinate, armyName, attackRestriction, assaultFeedback, selectionFeedback, blockedMoveFeedback, battleEvent } from './feedback';
import type { Feedback } from './feedback';
import { loadArt } from './art';
import { computerStep } from './ai';
import { createRenderContext, render, renderHandoff, renderGameOver, renderScenarioSelect, screenToScenario, setAnimTime } from './renderer';
import { setupInput } from './input';
import type { GameAction } from './input';
import { GRID_COLS, SCENARIOS } from './types';

const canvas = document.getElementById('game') as HTMLCanvasElement;

function resize() {
  const dpr = window.devicePixelRatio || 1;
  const bounds = document.getElementById('stage')!.getBoundingClientRect();
  canvas.width = bounds.width * dpr;
  canvas.height = bounds.height * dpr;
  canvas.style.width = bounds.width + 'px';
  canvas.style.height = bounds.height + 'px';
}

window.addEventListener('resize', resize);
resize();

let state: GameState = createInitialState();
let selectedUnitIds: string[] = [];
let selectedSquares: Position[] = [];
let validMoves: Position[] = [];
let validAttacks: Position[] = [];
let deployMode = false;
let activeAnimation: BattleAnimation | null = null;
let lastEvent: Feedback | null = null;
let animationPhase = '';
let solo = true;
let computerRunning = false;
let plannedTarget: Position | null = null;
let squarePreviews = new Map<string, SquarePreview>();

let rc = createRenderContext(canvas);

// Recreate render context on resize
window.addEventListener('resize', () => {
  resize();
  rc = createRenderContext(canvas);
  draw();
});

function isFlipped(): boolean {
  return !solo && state.currentPlayer === 2;
}

function samePos(a: Position, b: Position): boolean {
  return a.col === b.col && a.row === b.row;
}

function clearSelection() {
  plannedTarget = null;
  selectedUnitIds = [];
  selectedSquares = [];
  validMoves = [];
  validAttacks = [];
  deployMode = false;
  squarePreviews = new Map();
  state = { ...state, selectedSquare: null };
}

function recalcMoves(): void {
  if (selectedUnitIds.length === 0 || selectedSquares.length === 0) {
    validMoves = [];
    return;
  }
  if (selectedUnitIds.length === 1) {
    const onlyId = selectedUnitIds[0]!;
    const onlySq = selectedSquares[0]!;
    const onlyUnit = getSquare(state, onlySq)?.units.find(u => u.id === onlyId);
    validMoves = onlyUnit && !onlyUnit.hasMoved ? getValidMoves(state, onlyUnit, onlySq) : [];
    return;
  }
  // Multi-unit: only if all from same square
  if (selectedSquares.length !== 1) {
    validMoves = [];
    return;
  }
  const sq = getSquare(state, selectedSquares[0]!);
  if (!sq) { validMoves = []; return; }
  const units = selectedUnitIds.map(id => sq.units.find(u => u.id === id)).filter((u): u is typeof sq.units[number] => !!u);
  if (units.length !== selectedUnitIds.length) { validMoves = []; return; }
  validMoves = getValidGroupMoves(state, units, selectedSquares[0]!);
}

function recalcAttacks(): void {
  if (selectedUnitIds.length === 0) { validAttacks = []; return; }

  if (state.actionPoints <= 0) { validAttacks = []; return; }
  // Union: only eligible units participate in the selected target’s attack.
  // Each unit is checked against the square it's actually on
  let result: Position[] | null = null;
  for (const uid of selectedUnitIds) {
    // Find which square this unit is on
    const unitSq = selectedSquares.find(sq => {
      const square = getSquare(state, sq);
      return square?.units.some(u => u.id === uid);
    });
    if (!unitSq) continue;

    const targets = getValidAttacks(state, unitSq, uid);
    if (result === null) {
      result = [...targets];
    } else {
      result.push(...targets.filter(t => !result!.some(r => samePos(r, t))));
    }
  }
  validAttacks = result ?? [];
}

function computeSquarePreviews(): void {
  squarePreviews = new Map();
  for (const m of validMoves) squarePreviews.set(`${m.col},${m.row}`, { type: 'move', apCost: 0 });
  for (const target of validAttacks) {
    const plan = previewAttack(state, selectedSquares, target, selectedUnitIds);
    squarePreviews.set(`${target.col},${target.row}`, { type: 'attack', ...plan });
  }
  if (plannedTarget) {
    setFeedback(assaultFeedback(state, selectedSquares, plannedTarget, selectedUnitIds));
  } else if (selectedUnitIds.length) {
    const units = selectedUnitIds.map(id => state.grid.flat().flatMap(sq => sq.units).concat(getReserve(state, state.currentPlayer)).find(u => u.id === id)!).filter(Boolean);
    const positions = units.map(u => state.grid.flat().find(sq => sq.units.some(v => v.id === u.id))?.position ?? { col: 1, row: getHomeRow(u.owner) });
    setFeedback(selectionFeedback(state, units, positions, deployMode));
  } else {
    setFeedback(lastEvent ?? { title: `${armyName(state.currentPlayer)} · your turn`, summary: 'Move troops for free. Two attack orders per turn. Capture the enemy flag.', reasons: ['Select a regiment to see its abilities, remaining actions, and legal destinations.', 'Tap an enemy to assemble an assault, then use Why / details for the full odds breakdown.', 'Green means move; orange means attack. Labels A1–C4 identify squares in reports.'], tags: [`${state.actionPoints} attack orders left`, 'Green: move', 'Orange: attack'] });
  }
}

const status = document.getElementById('battle-hint')!;
const commandPanel = document.getElementById('command-panel')!;
const commandTitle = document.getElementById('command-title')!;
const tags = document.getElementById('tactical-tags')!;
const launchButton = document.getElementById('launch-attack') as HTMLButtonElement;
const cancelButton = document.getElementById('cancel-selection') as HTMLButtonElement;
const info = document.getElementById('battle-info') as HTMLDialogElement;
let currentFeedback: Feedback = { title: 'Command the field', summary: 'Select a regiment or an enemy to see what works and why.', reasons: [], tags: [] };
function setFeedback(feedback: Feedback) {
  currentFeedback = feedback;
  commandTitle.textContent = feedback.title;
  status.textContent = feedback.summary;
  tags.replaceChildren(...feedback.tags.map(text => { const span = document.createElement('span'); span.textContent = text; return span; }));
  launchButton.hidden = !plannedTarget || !!activeAnimation;
  launchButton.disabled = state.actionPoints === 0 || !plannedTarget || !validAttacks.some(p => samePos(p, plannedTarget!));
  cancelButton.hidden = (!plannedTarget && selectedUnitIds.length === 0) || !!activeAnimation;
}
function showInfo(feedback: Feedback) {
  document.getElementById('info-title')!.textContent = feedback.title;
  document.getElementById('info-summary')!.textContent = feedback.summary;
  document.getElementById('info-list')!.replaceChildren(...feedback.reasons.map(text => {
    const li = document.createElement('li'); li.textContent = text; return li;
  }));
  info.showModal();
}
document.getElementById('inspect')!.onclick = () => showInfo(currentFeedback);
document.getElementById('close-info')!.onclick = () => info.close();
document.getElementById('battle-log')!.onclick = () => showInfo({ title: 'Battle log', summary: 'Last 40 actions, most recent first.', reasons: state.combatLog.length ? [...state.combatLog].reverse().map(e => `Turn ${e.turn} — ${e.action}. ${e.details}`) : ['No actions yet.'], tags: [] });
launchButton.onclick = () => {
  if (plannedTarget) handleAction({ type: 'selectGrid', ...plannedTarget, unitIndex: -1 });
};
cancelButton.onclick = () => { if (!activeAnimation && !computerRunning) { clearSelection(); computeSquarePreviews(); draw(); } };

const modeButton = document.getElementById('mode') as HTMLButtonElement;
modeButton.onclick = () => {
  solo = !solo;
  modeButton.textContent = solo ? 'Solo · vs computer' : 'Two players · pass & play';
};
const help = document.getElementById('help') as HTMLDialogElement;
document.getElementById('rules')!.onclick = () => help.showModal();
document.getElementById('close-help')!.onclick = () => help.close();
let sound = false;
let audioContext: AudioContext | null = null;
document.getElementById('sound')!.onclick = () => {
  sound = !sound;
  document.getElementById('sound')!.textContent = sound ? 'Sound on' : 'Sound off';
  if (sound) { audioContext ??= new AudioContext(); void audioContext.resume(); }
};
function playImpact(result: AttackResult, before: GameState) {
  if (!sound || !audioContext) return;
  const context = audioContext;
  const firingCount = before.grid.flat().flatMap(sq => sq.units).filter(u => result.attackerIds.includes(u.id) && u.type !== 'cavalry').length;
  // A short noise burst provides the musket crack; low tones give guns their report.
  const length = Math.floor(context.sampleRate * 0.2);
  const buffer = context.createBuffer(1, length, context.sampleRate);
  const samples = buffer.getChannelData(0);
  let seed = 12345;
  for (let i = 0; i < length; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    samples[i] = seed / 2147483648 - 1;
  }
  for (let i = 0; i < Math.min(3, firingCount); i++) {
    const at = context.currentTime + i * 0.065;
    const source = context.createBufferSource(); source.buffer = buffer;
    const volume = context.createGain();
    volume.gain.setValueAtTime(0.07, at);
    volume.gain.exponentialRampToValueAtTime(0.001, at + 0.18);
    source.connect(volume).connect(context.destination); source.start(at); source.stop(at + 0.2);
  }
  if (result.hasArtillery) {
    const oscillator = context.createOscillator(), volume = context.createGain();
    oscillator.frequency.setValueAtTime(95, context.currentTime);
    oscillator.frequency.exponentialRampToValueAtTime(28, context.currentTime + 0.4);
    volume.gain.setValueAtTime(0.16, context.currentTime);
    volume.gain.exponentialRampToValueAtTime(0.001, context.currentTime + 0.4);
    oscillator.connect(volume).connect(context.destination); oscillator.start(); oscillator.stop(context.currentTime + 0.42);
  }
}
function finishAction() {
  const winner = checkWinCondition(state);
  if (winner) state = { ...state, phase: 'game-over', winner };
}
function beginAnimation(before: GameState, after: GameState, attack?: AttackResult) {
  const event = battleEvent(before, after, attack);
  const explanation = attack ? assaultFeedback(before, attack.attackerSquares, attack.targetSquare, attack.attackerIds).reasons : [event.details];
  state = { ...after, combatLog: [...before.combatLog, event].slice(-40) };
  lastEvent = { title: event.action, summary: event.details, reasons: [event.details, ...explanation], tags: [`${state.actionPoints} attack orders left`] };
  activeAnimation = { before, after: state, attack, startedAt: performance.now(), duration: attack ? BATTLE_DURATION : MOVE_DURATION };
  animationPhase = '';
  clearSelection();
  if (attack) window.setTimeout(() => playImpact(attack, before), BATTLE_DURATION * 0.2);
  finishAction();
  startAnimLoop();
}
async function runComputer() {
  computerRunning = true;
  try {
    for (let i = 0; i < 40 && state.phase === 'playing' && state.currentPlayer === 2; i++) {
      setFeedback({ title: 'Red army · planning', summary: 'The enemy commander is choosing an action.', reasons: [], tags: [] });
      await new Promise(resolve => setTimeout(resolve, 350));
      const before = state;
      const next = computerStep(state);
      if (!next) break;
      beginAnimation(before, next.state, next.attackResult);
      draw();
      await new Promise(resolve => setTimeout(resolve, (next.attackResult ? BATTLE_DURATION : MOVE_DURATION) + 60));
    }
    if (state.phase === 'playing') {
      state = confirmHandoff(endTurn(state));
      clearSelection();
      lastEvent = null;
      computeSquarePreviews();
    }
  } finally { computerRunning = false; draw(); }
}

function handleAction(action: GameAction) {
  if (computerRunning || activeAnimation) return;
  const beforeAction = state;
  let resolvedAttack: AttackResult | undefined;
  let feedbackOverride: Feedback | null = null;
  if (state.phase === 'scenario-select') {
    if (action.type === 'tap') {
      const idx = screenToScenario(rc, action.x, action.y, SCENARIOS.length);
      if (idx != null) {
        state = createBattleState(SCENARIOS[idx]!);
        clearSelection();
        computeSquarePreviews();
      }
    }
    draw();
    return;
  }

  if (state.phase === 'game-over') {
    if (action.type === 'tap' || action.type === 'selectGrid' || action.type === 'selectReserve') {
      state = createInitialState();
      activeAnimation = null;
      lastEvent = null;
      clearSelection();
    }
    draw();
    return;
  }

  if (state.phase === 'handoff') {
    if (action.type === 'tap' || action.type === 'selectGrid' || action.type === 'selectReserve') {
      state = confirmHandoff(state);
      clearSelection();
      lastEvent = null;
      computeSquarePreviews();
    }
    draw();
    return;
  }

  switch (action.type) {
    case 'selectReserve': {
      if (action.player !== state.currentPlayer) break;
      const reserve = getReserve(state, state.currentPlayer);
      if (reserve.length === 0) break;

      const reserveUnit = reserve[action.unitIndex] ?? reserve[0]!;
      deployMode = true;
      selectedUnitIds = [reserveUnit.id];
      selectedSquares = [];
      validMoves = [];
      validAttacks = [];

      const homeRow = getHomeRow(state.currentPlayer);
      for (let c = 0; c < GRID_COLS; c++) {
        const pos = { col: c, row: homeRow };
        if (canDeploy(state, state.currentPlayer, pos)) {
          validMoves.push(pos);
        }
      }
      computeSquarePreviews();
      state = { ...state, selectedSquare: null };
      break;
    }

    case 'selectGrid': {
      const pos: Position = { col: action.col, row: action.row };

      // If in deploy mode, try to deploy
      if (deployMode && selectedUnitIds.length === 1) {
        if (validMoves.some(m => m.col === pos.col && m.row === pos.row)) {
          state = deployUnit(state, selectedUnitIds[0]!, pos);
          clearSelection();
          const winner = checkWinCondition(state);
          if (winner) state = { ...state, phase: 'game-over', winner };
          break;
        }
        clearSelection();
        break;
      }

      // If units selected and tapping a valid move target
      // If tapping directly on a friendly unit in that cell, fall through to selection
      if (selectedUnitIds.length >= 1 && selectedSquares.length === 1 && validMoves.some(m => samePos(m, pos))) {
        const targetSq = getSquare(state, pos);
        const friendlyUnits = targetSq?.units.filter(u => u.owner === state.currentPlayer) ?? [];
        const tappedExistingUnit = friendlyUnits[action.unitIndex];
        if (!tappedExistingUnit) {
          if (selectedUnitIds.length === 1) {
            state = moveUnit(state, selectedUnitIds[0]!, selectedSquares[0]!, pos);
          } else {
            state = moveUnits(state, selectedUnitIds, selectedSquares[0]!, pos);
          }
          clearSelection();
          break;
        }
        // Tapped on an existing unit — fall through to select it
      }

      // First tap assembles/previews an assault; a second tap commits it.
      const enemy = getSquare(state, pos)?.units.some(u => u.owner !== state.currentPlayer);
      if (enemy && state.actionPoints > 0 && (!plannedTarget || !samePos(plannedTarget, pos))) {
        if (!selectedUnitIds.length || !validAttacks.some(a => samePos(a, pos))) {
          clearSelection();
          for (const sq of state.grid.flat()) {
            const eligible = sq.units.filter(u => u.owner === state.currentPlayer && getValidAttacks(state, sq.position, u.id).some(t => samePos(t, pos)));
            if (eligible.length) { selectedSquares.push(sq.position); selectedUnitIds.push(...eligible.map(u => u.id)); }
          }
        }
        plannedTarget = pos;
        recalcMoves();
        recalcAttacks();
        computeSquarePreviews();
        if (!validAttacks.length) {
          const enemyUnits = getSquare(state, pos)?.units ?? [];
          const reasons = state.grid.flat().flatMap(sq => sq.units.filter(u => u.owner === state.currentPlayer).map(u => `${UNIT_NAMES[u.type]} at ${coordinate(sq.position)}: ${attackRestriction(u, sq.position, pos) ?? 'Ready'}`));
          feedbackOverride = { title: `No attackers in range · ${enemyUnits.length} enemy regiments`, summary: 'No ready regiment can reach this target. See details for each regiment’s restriction.', reasons, tags: [] };
        }
        break;
      }
      if (selectedSquares.length > 0 && validAttacks.some(a => samePos(a, pos))) {
        const attackUnitIds = selectedUnitIds.length > 0 ? selectedUnitIds : undefined;
        const result = attackSquare(state, selectedSquares, pos, attackUnitIds);
        state = result.state;
        resolvedAttack = result.attackResult;
        clearSelection();
        const winner = checkWinCondition(state);
        if (winner) state = { ...state, phase: 'game-over', winner };
        break;
      }

      // Clicking a square with friendly units — require tapping a specific unit
      const sq = getSquare(state, pos);
      const myUnits = sq?.units.filter(u => u.owner === state.currentPlayer) ?? [];
      const tappedUnit = myUnits[action.unitIndex];

      if (tappedUnit) {
        // Toggle unit in/out of selection
        const idx = selectedUnitIds.indexOf(tappedUnit.id);
        if (idx >= 0) {
          // Deselect this unit
          selectedUnitIds.splice(idx, 1);
          if (selectedUnitIds.length === 0) {
            clearSelection();
            break;
          }
          // Remove square if no selected units remain on it
          const sqUnits = sq?.units.filter(u => selectedUnitIds.includes(u.id)) ?? [];
          if (sqUnits.length === 0) {
            selectedSquares = selectedSquares.filter(s => !samePos(s, pos));
          }
        } else {
          // Add this unit to selection
          selectedUnitIds.push(tappedUnit.id);
          if (!selectedSquares.some(s => samePos(s, pos))) {
            selectedSquares.push(pos);
          }
        }

        recalcMoves();
        recalcAttacks();
        computeSquarePreviews();
        state = { ...state, selectedSquare: selectedSquares[0] ?? null };
      } else if (enemy && state.actionPoints === 0) {
        feedbackOverride = { title: 'No attack orders left', summary: 'End your turn to get two new orders. Unused troops can still move.', reasons: ['Movement and reinforcement deployment do not consume attack orders.'], tags: [] };
      } else if (selectedUnitIds.length && selectedSquares.length) {
        const units = selectedSquares.flatMap(p => getSquare(state, p)?.units.filter(u => selectedUnitIds.includes(u.id)) ?? []);
        if (selectedSquares.length > 1) {
          feedbackOverride = { title: 'Move one formation at a time', summary: 'Only regiments in the same square can move together.', reasons: ['Deselect the other squares, or cancel and select a single formation. Multi-square selection is for coordinated assaults.'], tags: [] };
        } else if (units.length > 1 && (units.some(u => u.type === 'artillery') || (getSquare(state, pos)?.units.length ?? 0) + units.length > 3)) {
          const reason = units.some(u => u.type === 'artillery') ? 'Field guns move individually, along the home row.' : 'The formation will not fit: at most three regiments per square.';
          feedbackOverride = { title: 'Formation cannot move there', summary: reason, reasons: [reason], tags: [] };
        } else if (units[0]) feedbackOverride = blockedMoveFeedback(state, units[0], selectedSquares[0]!, pos);
      } else {
        clearSelection();
      }
      break;
    }

    case 'endTurn': {
      state = endTurn(state);
      clearSelection();
      if (solo) { state = confirmHandoff(state); void runComputer(); }
      break;
    }

    case 'retreat': {
      if (!window.confirm('Concede this battle?')) break;
      const winner: 1 | 2 = state.currentPlayer === 1 ? 2 : 1;
      state = { ...state, phase: 'game-over', winner };
      clearSelection();
      break;
    }

    case 'tap':
      clearSelection();
      break;
  }

  if (state.grid !== beforeAction.grid && state.currentPlayer === beforeAction.currentPlayer) beginAnimation(beforeAction, state, resolvedAttack);
  else if (state.phase === 'playing') finishAction();
  if (!computerRunning && !activeAnimation) computeSquarePreviews();
  if (feedbackOverride) setFeedback(feedbackOverride);
  draw();
  if (needsAnimation()) startAnimLoop();
}

function animationProgress(): number {
  return activeAnimation ? Math.min(1, (performance.now() - activeAnimation.startedAt) / activeAnimation.duration) : 0;
}

// --- Animation loop ---
// Runs only when something is animating (selection glow, attack anim, handoff/gameover effects)
let animLoopRunning = false;

function needsAnimation(): boolean {
  if (activeAnimation) return true;
  if (selectedUnitIds.length > 0) return true;
  if (validMoves.length > 0 || validAttacks.length > 0) return true;
  if (state.phase === 'handoff') return true;
  if (state.phase === 'game-over') return true;
  if (state.phase === 'scenario-select') return true;
  return false;
}

function startAnimLoop(): void {
  if (animLoopRunning) return;
  animLoopRunning = true;
  requestAnimationFrame(animTick);
}

function animTick(timestamp: number): void {
  if (!animLoopRunning) return;

  setAnimTime(timestamp / 1000);

  if (activeAnimation && animationProgress() >= 1) {
    activeAnimation = null;
    computeSquarePreviews();
  }

  draw();

  if (needsAnimation()) {
    requestAnimationFrame(animTick);
  } else {
    animLoopRunning = false;
  }
}

function draw() {
  modeButton.hidden = state.phase !== 'scenario-select';
  commandPanel.style.visibility = state.phase === 'playing' || state.phase === 'game-over' || activeAnimation ? 'visible' : 'hidden';
  if (activeAnimation) {
    const t = animationProgress();
    const phase = battlePhase(activeAnimation, t);
    if (phase !== animationPhase) {
      animationPhase = phase;
      const attack = activeAnimation.attack;
      const preview = attack ? assaultFeedback(activeAnimation.before, attack.attackerSquares, attack.targetSquare, attack.attackerIds) : null;
      setFeedback({ title: `${armyName(activeAnimation.before.currentPlayer)} · ${phase}`, summary: t >= IMPACT_TIME || !attack ? lastEvent!.summary : preview!.summary, reasons: lastEvent!.reasons, tags: [phase, 'Resolving…'] });
    }
  }
  setAnimTime(performance.now() / 1000);
  if (state.phase === 'scenario-select') {
    renderScenarioSelect(rc, SCENARIOS);
    return;
  }
  if (state.phase === 'handoff') {
    renderHandoff(rc, state.currentPlayer);
    return;
  }
  if (state.phase === 'game-over' && state.winner && !activeAnimation) {
    const flagTaken = getSquare(state, { col: 1, row: state.winner === 1 ? 3 : 0 })?.units.some(u => u.owner === state.winner);
    const enemiesRemain = state.grid.flat().some(sq => sq.units.some(u => u.owner !== state.winner)) || getReserve(state, state.winner === 1 ? 2 : 1).length > 0;
    renderGameOver(rc, state.winner, flagTaken ? 'The enemy standard was captured.' : enemiesRemain ? 'The opposing army conceded.' : 'The opposing army was eliminated.');
    return;
  }
  render(rc, state, validMoves, validAttacks, isFlipped(), selectedUnitIds, selectedSquares, activeAnimation, animationProgress(), squarePreviews, plannedTarget, computerRunning);
}

setupInput(canvas, () => rc, isFlipped, handleAction, () => ({
  p1: state.p1Reserve.length,
  p2: state.p2Reserve.length,
}), () => state.phase === 'scenario-select', () => state);
draw();
// Start animation loop for initial screen (scenario select has subtle effects)
startAnimLoop();

void loadArt().then(draw);
