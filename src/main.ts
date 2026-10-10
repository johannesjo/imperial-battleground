// src/main.ts
import { Capacitor, registerPlugin } from '@capacitor/core';
import type { AttackResult, GameState, Player, Position, SquarePreview } from './types';
import type { PrimaryAction } from './renderer';
import { createInitialState, getSquare, getReserve, getHomeRow, sortedReserve } from './game-state';
import { getValidMoves, getValidGroupMoves, getValidAttacks, canDeploy } from './rules';
import { deployUnits, moveUnit, moveUnits, attackSquare, endTurn, confirmHandoff, checkWinCondition, chargeApproach, planRides, previewAttack, formSquare, squareFormers } from './actions';
import type { Ride } from './actions';
import { BATTLE_DURATION, MOVE_DURATION, IMPACT_TIME, battlePhase } from './battle-animation';
import type { BattleAnimation } from './battle-animation';
import { UNIT_NAMES, coordinate, armyName, attackRestriction, assaultFeedback, selectionFeedback, blockedMoveFeedback, battleEvent } from './feedback';
import type { Feedback } from './feedback';
import { loadArt } from './art';
import { enemyArt, regimentArt, upgradeArt } from './card-art';
import { BattleSound } from './sound';
import { loadSettings, saveSettings, attackDuration, AUTO_END_DELAY } from './settings';
import { BattleRecording, replayBattle, rulesMismatch, stateFingerprint } from './commands';
import { createDeploymentState, placeDeployment, placeDeployments, returnToReserve, quickDeployment, resetDeployment, readyDeployment, canReadyDeployment, deploymentView } from './deployment';
import { computerStep } from './ai';
import type { AIDifficulty } from './ai';
import { forecastAttack, forecastMove } from './forecast';
import { defenceOrder, isGuard, remainingHealth } from './combat';
import { armyTotals, flagExposed, victoryReason, battleReport, assaultHighlight, battleHighlights, type AssaultHighlight } from './battle-summary';
import { LANDSCAPE_PHONE_QUERY, battleButtons, upperStrip, setCoachFocus, setPrimaryAction, createRenderContext, render, renderHandoff, renderGameOver, renderScenarioSelect, screenToScenario, screenToGrid, setAnimTime, pixelRatio } from './renderer';
import { setupInput } from './input';
import type { GameAction } from './input';
import { assaultVerb, GRID_COLS, SCENARIOS } from './types';
import { startHorde, createHordeBattle, completeHordeWave, chooseHordeCards, applyHordeCard, chooseHordeRoutes, chooseHordeRoute, troopRank, troopPowerBonus, hordeExperience, forcedMarchRegiments, hordeEnemyRegiments, hordeSpoils, regimentCount, HORDE_ARMIES, HORDE_COMMANDERS, HORDE_FINAL_WAVE, isFinalWave, hordeWaveName, hordeMarshal, hordeRandom, chooseHordeCommanders, dailySeed, hordeRunLosses } from './horde';
import type { HordeCommanderId, HordePlan, HordeRun } from './horde';
import { loadHordeSave, writeHordeSave, type HordeSave } from './horde-save';
import { CAMPAIGN_BATTLES, CAMPAIGN_TITLE, campaignArmySummary, campaignComplete, campaignObjective, campaignRanks, completeCampaignBattle, createCampaignBattle, currentCampaignBattle, startCampaign, type CampaignBattle, type CampaignRun } from './campaign';
import { loadCampaignSave, writeCampaignSave } from './campaign-save';
import type { TerrainMap } from './terrain';
import { beginDailyRecord, dailyCounts, dailyKey, fetchDailyBoard, flushDailyRecord, updateDailyRecord } from './daily';
import { randomTerrain, withTerrain } from './terrain';
import { matchIdFromUrl, matchShareUrl, setMatchInUrl } from './online';
import { applyTurn, battleStart, extractFormation, isFairInitialState, placeFormation, reconstructBattle, resignStatus, statusWinner, turnCommands, verifyFormation, winnerStatus } from './online-core';
import type { MatchStatus, TurnRecord } from './online-core';
import { commitDeployment, createMatch, finishMatch, forgetFormation, openMatch, revealDeployment, storedFormation, submitTurn, watchMatch } from './online-match';
import type { MatchRecord, MatchSnapshot } from './online-match';
import { setupRankedMenu } from './ranked-ui';
import { rankedBattleNote, RankedError, rankedRequest } from './ranked';
import type { RankedBattleView } from './ranked';
import { emptyRankedView, loadRankedView as loadRankedViewState, rankedViewSettled } from './ranked-view';
import type { RankedViewState } from './ranked-view';
import { coachGuidance, passEnemyTurn, TUTORIAL } from './tutorial';

let hoveredScenario: number | null = null;
const canvas = document.getElementById('game') as HTMLCanvasElement;

canvas.addEventListener('pointermove', event => {
  if (state.phase !== 'scenario-select') return;
  const bounds = canvas.getBoundingClientRect();
  const next = screenToScenario(rc, event.clientX - bounds.left, event.clientY - bounds.top, SCENARIOS.length);
  if (next !== hoveredScenario) {
    hoveredScenario = next;
    canvas.style.cursor = next === null ? 'default' : 'pointer';
    draw();
  }
});
canvas.addEventListener('pointerleave', () => {
  hoveredScenario = null;
  canvas.style.cursor = 'default';
  if (state.phase === 'scenario-select') draw();
});

function resize() {
  const dpr = pixelRatio();
  const bounds = document.getElementById('stage')!.getBoundingClientRect();
  canvas.width = bounds.width * dpr;
  canvas.height = bounds.height * dpr;
  canvas.style.width = bounds.width + 'px';
  canvas.style.height = bounds.height + 'px';
}

window.addEventListener('resize', resize);
resize();

let state: GameState = createInitialState();
let choosingMap = false;
let selectedUnitIds: string[] = [];
let selectedSquares: Position[] = [];
let validMoves: Position[] = [];
let validAttacks: Position[] = [];
// Enemy squares the selection can only reach by its cavalry riding one square and charging in the same order.
let chargeTargets: Position[] = [];
let queuedCharge: { rides: Ride[]; squares: Position[]; ids: string[]; target: Position } | null = null;
// Regiments that could join the planned assault; marked for the player, never selected automatically.
let assaultCandidates: string[] = [];
let deployMode = false;
let activeAnimation: BattleAnimation | null = null;
let lastEvent: Feedback | null = null;
let animationPhase = '';
let solo = true;
let horde: HordeRun | null = null;
/** The campaign in progress; its battles reuse waveSettled to show the result once. */
let campaign: CampaignRun | null = null;
let campaignSaved = true;
/** The guided tutorial: which drill is open, the assaults resolved in it so far, and the pending move to the next drill. */
let tutorial: { index: number; attacks: AttackResult[]; complete: boolean; advance?: ReturnType<typeof setTimeout> } | null = null;
let waveSettled = false;
let bestHordeScore = 0;
/** The UTC day of the daily run in progress, or null for an ordinary run. */
let dailyDay: string | null = null;
/** Whether the daily run in progress is the day's board run, rather than practice. */
let boardRun = false;
let computerRunning = false;
let playbackSpeed = 1;
const settings = loadSettings();
/** The computer's level in the battle being set up or fought: the saved choice, a resumed Horde run's own
 *  level, or Recruit for the battle that follows the tutorial. The Daily March ignores it. */
let opponent: AIDifficulty = settings.difficulty;
let maneuverHistory: GameState[] = [];
let openingState: GameState | null = null;
let strongestAssault: AssaultHighlight | null = null;
let plannedTarget: Position | null = null;
let plannedMove: Position | null = null;
let movePreview: ReturnType<typeof forecastMove> = null;
const recording = new BattleRecording();
let recordingFailed = false;
let savingReplay = false;
function recordTransition(before: GameState, after: GameState, attack?: AttackResult) {
  if (recordingFailed) return;
  try { recording.capture(before, after, attack); }
  catch (error) { recordingFailed = true; console.error('Battle recording failed', error); }
}
function recordedEndTurn(before: GameState) {
  const after = endTurn(before); recordTransition(before, after); return after;
}
function recordedHandoff(before: GameState) {
  if (before.phase === 'game-over') return before;
  const after = confirmHandoff(before); recordTransition(before, after); return after;
}
let squarePreviews = new Map<string, SquarePreview>();

let rc = createRenderContext(canvas, state.phase === 'deployment');

// Recreate render context on resize
window.addEventListener('resize', () => {
  resize();
  rc = createRenderContext(canvas, state.phase === 'deployment');
  draw();
});

function isFlipped(): boolean {
  return online ? online.seat === 2 : !solo && state.currentPlayer === 2;
}

/** The army this screen commands when only one side is local (solo or online). */
function localArmy(): Player | null {
  return online ? online.seat : solo ? 1 : null;
}

/** Orders come from elsewhere: the computer is thinking, or the online opponent holds the turn. */
function inputLocked(): boolean {
  if (computerRunning) return true;
  if (!online) return false;
  return online.busy || online.phase === 'committed' || online.phase === 'connecting'
    || (online.phase === 'battle' && state.phase === 'playing' && state.currentPlayer !== online.seat);
}

function samePos(a: Position, b: Position): boolean {
  return a.col === b.col && a.row === b.row;
}

function clearSelection() {
  plannedMove = null; movePreview = null;
  plannedTarget = null;
  selectedUnitIds = [];
  selectedSquares = [];
  validMoves = [];
  validAttacks = [];
  chargeTargets = [];
  assaultCandidates = [];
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
    validMoves = onlyUnit ? getValidMoves(state, onlyUnit, onlySq) : [];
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
  chargeTargets = [];
  assaultCandidates = plannedTarget ? candidatesFor(plannedTarget) : [];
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
  chargeTargets = state.grid.flat().map(sq => sq.position).filter(pos =>
    !validAttacks.some(a => samePos(a, pos)) && !!planAssault(pos)?.rides.length);
}

interface AssaultPlan { state: GameState; squares: Position[]; ids: string[]; rides: Ride[] }

let planCache: { state: GameState; selection: string; plans: Map<string, AssaultPlan | null> } | null = null;

/** How the selected regiments would attack `target` with one order. Regiments already in range
 *  attack from where they stand; selected cavalry from any square may first ride one square to join. */
function planAssault(target: Position): AssaultPlan | null {
  // Previews, highlights, and the Launch button all ask for the same plans; reuse them until something changes.
  const selection = `${selectedUnitIds.join()}|${selectedSquares.map(coordinate).join()}`;
  if (planCache?.state !== state || planCache.selection !== selection) planCache = { state, selection, plans: new Map() };
  const key = coordinate(target);
  if (!planCache.plans.has(key)) planCache.plans.set(key, computeAssault(target));
  return planCache.plans.get(key)!;
}

function computeAssault(target: Position): AssaultPlan | null {
  if (state.actionPoints <= 0 || !getSquare(state, target)?.units.some(u => u.owner !== state.currentPlayer)) return null;
  const located = selectedUnitIds.flatMap(id => {
    const pos = selectedSquares.find(p => getSquare(state, p)?.units.some(u => u.id === id));
    return pos ? [{ id, pos }] : [];
  });
  const inRange = located.filter(e => getValidAttacks(state, e.pos, e.id).some(t => samePos(t, target)));
  const squares = inRange.map(e => e.pos).filter((p, i, all) => all.findIndex(q => samePos(p, q)) === i);
  const ids = inRange.map(e => e.id);
  const direct: AssaultPlan | null = ids.length ? { state, squares, ids, rides: [] } : null;
  const riders = located.filter(e => !inRange.includes(e) && getSquare(state, e.pos)?.units.find(u => u.id === e.id)?.type === 'cavalry');
  const groups = riders.map(e => e.pos).filter((p, i, all) => all.findIndex(q => samePos(p, q)) === i)
    .map(from => ({ from, ids: riders.filter(e => samePos(e.pos, from)).map(e => e.id) }));
  const ridden = groups.length ? planRides(state, groups, target, { squares, ids }, true) : null;
  if (!ridden) return direct;
  // Riding only pays off when it adds damage; otherwise the cavalry stay free for other orders.
  if (direct && previewAttack(ridden.moved, ridden.squares, target, ridden.ids).damagePoints <= previewAttack(state, squares, target, ids).damagePoints) return direct;
  return { state: ridden.moved, squares: ridden.squares, ids: ridden.ids, rides: ridden.rides };
}

/** Why selected regiments take no part in the planned assault; they stay selected for other orders. */
function excludedFromAssault(target: Position, plan: AssaultPlan | null): string[] {
  return selectedUnitIds.filter(id => !plan?.ids.includes(id)).flatMap(id => {
    const pos = selectedSquares.find(p => getSquare(state, p)?.units.some(u => u.id === id));
    const unit = pos && getSquare(state, pos)!.units.find(u => u.id === id);
    if (!pos || !unit) return [];
    // A rider that could charge alone was left out either for a stronger ride or because the attack needs no ride.
    const reason = chargeApproach(state, [id], pos, target)
      ? plan?.rides.length ? 'its ride adds no damage, or its approach tile is taken' : 'riding in adds no damage to this attack'
      : (attackRestriction(unit, pos, target) ?? 'cannot reach this target').replace(/\.$/, '');
    return [`Sits out: ${UNIT_NAMES[unit.type]} at ${coordinate(pos)} — ${reason}.`];
  });
}

/** Ready regiments that could attack `target` this order, directly or by riding one square first. */
function candidatesFor(target: Position): string[] {
  if (state.actionPoints <= 0) return [];
  return state.grid.flat().flatMap(sq => sq.units.filter(u => u.owner === state.currentPlayer && (
    getValidAttacks(state, sq.position, u.id).some(t => samePos(t, target)) ||
    !!chargeApproach(state, [u.id], sq.position, target))).map(u => u.id));
}

function computeSquarePreviews(): void {
  squarePreviews = new Map();
  const waiting = onlineWaitFeedback();
  if (waiting) { validMoves = []; validAttacks = []; plannedTarget = null; plannedMove = null; movePreview = null; setFeedback(waiting, 'pin'); return; }
  if (state.phase === 'deployment') {
    validAttacks = []; plannedTarget = null; plannedMove = null; movePreview = null;
    const selected = regimentEntries().find(e => selectedUnitIds.includes(e.unit.id));
    validMoves = selected ? [0, 1, 2].map(col => ({ col, row: getHomeRow(state.currentPlayer) }))
      .filter(pos => getSquare(state, pos)!.units.length < 3 && !getSquare(state, pos)!.units.some(u => u.id === selected.unit.id)) : [];
    for (const pos of validMoves) squarePreviews.set(`${pos.col},${pos.row}`, { type: 'move', apCost: 0 });
    const deployed = regimentEntries().filter(e => !e.reserve).length;
    const placing = deployMode && selectedUnitIds.length > 1, marshal = horde && hordeMarshal(horde);
    setFeedback({ title: placing ? `Place ${selectedUnitIds.length} regiments` : selected ? `Place ${UNIT_NAMES[selected.unit.type]} · ${selected.unit.level} figures` : `${armyName(state.currentPlayer)} · deployment`,
      summary: placing ? 'Tap a highlighted home tile to place them together; any that do not fit stay in reserve. Tap more reserve troops to add them.'
        : selected ? `Tap a highlighted home tile to place this regiment.${deployMode ? ' Tap more reserve troops to place several at once.' : ''} Rearrange freely before Ready.`
        : marshal ? `${marshal.name} leads the enemy. ${marshal.description} Place troops on your home row, or use Quick formation, then press Ready.`
        : 'Place troops on your home row or use Quick formation, then press Ready. Extras can stay in reserve.',
      reasons: ['Place at least one regiment; each home tile holds three. Setup costs no attack orders.', 'Select a placed regiment to reposition it, or use To reserve to hold it back.',
        'Quick formation replaces your current setup with a balanced formation. Reset returns your troops to reserve.', 'Both formations stay hidden until both armies are ready. Initially deployed troops can act on turn one.', 'Later reinforcements still wait until their next turn to act.'],
      tags: [...marshal ? [`Marshal: ${marshal.name}`] : [], `${deployed} deployed`, `${getReserve(state, state.currentPlayer).length} in reserve`, 'Private setup']  }, selected || placing ? null : 'brief');
    return;
  }
  if (state.phase === 'game-over' && state.winner && openingState) {
    setFeedback({ title: `${armyName(state.winner)} wins · Turn ${state.turnNumber}`, summary: victoryReason(state),
      reasons: [...battleReport(openingState, state), ...battleHighlights(state, onlineMode ? null : strongestAssault)], tags: ['Battle complete', 'Why / details: casualty report'] }, 'pin');
    return;
  }
  for (const m of validMoves) squarePreviews.set(`${m.col},${m.row}`, { type: 'move', apCost: 0 });
  for (const target of [...validAttacks, ...chargeTargets]) {
    const plan = planAssault(target);
    if (plan) squarePreviews.set(`${target.col},${target.row}`, { type: 'attack', ...forecastAttack(plan.state, plan.squares, target, plan.ids) });
  }
  movePreview = plannedMove ? forecastMove(state, selectedUnitIds, deployMode ? null : selectedSquares[0] ?? null, plannedMove) : null;
  if (movePreview && plannedMove) {
    const route = movePreview.route.map(coordinate).join(' → ');
    setFeedback({ title: `${deployMode ? 'Deploy' : 'Move'} preview · ${route}`, summary: movePreview.notes.join(' '),
      reasons: [...movePreview.notes, 'Tap the destination again or press Move here to confirm. No attack orders spent.'],
      tags: [movePreview.wins ? 'Winning move' : movePreview.exposed ? 'Flag at risk' : '0 attack orders', 'Preview — not moved yet'] }, 'pin');
  } else if (plannedTarget) {
    const plan = planAssault(plannedTarget);
    const excluded = excludedFromAssault(plannedTarget, plan);
    if (!plan) {
      const count = assaultCandidates.filter(id => !selectedUnitIds.includes(id)).length;
      setFeedback({ title: `Target ${coordinate(plannedTarget)} · ${selectedUnitIds.length ? 'selection cannot attack' : 'choose attackers'}`,
        summary: (selectedUnitIds.length ? 'None of the selected regiments can attack this target. ' : '')
          + (count ? `${count} regiment${count === 1 ? '' : 's'} can join, marked on the field. Tap them to add, then tap the target again or the attack button below.`
          : 'No other ready regiment can reach this target.'),
        reasons: [...excluded, 'Nothing is selected for you, so regiments you leave out stay free to move or attack elsewhere.',
          'Cavalry one ride away can join: they ride one tile and charge in the same order.'], tags: [`${count} can join`, '1 attack order'] }, 'pin');
    } else {
      const feedback = assaultFeedback(plan.state, plan.squares, plannedTarget, plan.ids);
      const vias = [...new Set(plan.rides.map(r => coordinate(r.via)))].join(' and ');
      const withRide = plan.rides.length ? { ...feedback, title: `Ride to ${vias} and charge ${coordinate(plannedTarget)} · 1 attack order`,
        reasons: [`Cavalry ride one tile to ${vias}, then everyone attacks in the same order.`, ...feedback.reasons], tags: ['Move + charge', ...feedback.tags] } : feedback;
      setFeedback(excluded.length ? { ...withRide, reasons: [...excluded, ...withRide.reasons], tags: [`${excluded.length} selected sit out`, ...withRide.tags] } : withRide, 'pin');
    }
  } else if (selectedUnitIds.length) {
    const units = selectedUnitIds.map(id => state.grid.flat().flatMap(sq => sq.units).concat(getReserve(state, state.currentPlayer)).find(u => u.id === id)!).filter(Boolean);
    const positions = units.map(u => state.grid.flat().find(sq => sq.units.some(v => v.id === u.id))?.position ?? { col: 1, row: getHomeRow(u.owner) });
    setFeedback(selectionFeedback(state, units, positions, deployMode));
  } else if (lastEvent) {
    setFeedback(lastEvent, 'brief');
  } else {
    setFeedback({ title: `${armyName(state.currentPlayer)} · your turn`, summary: `Moving is free. ${state.actionPoints} attack order${state.actionPoints === 1 ? '' : 's'} this turn. ${state.holdTurns ? 'Protect your flag.' : 'Capture the enemy flag.'}`, reasons: ['Select a regiment to see what it can still do this turn and where it can go.', 'Tap an enemy to assemble an assault, then use Why / details for the full damage breakdown.', 'Green means move; orange means attack. Labels A1–C4 identify tiles in reports.'], tags: [`${state.actionPoints} attack order${state.actionPoints === 1 ? '' : 's'} left`, 'Green: move', 'Orange: attack'] });
  }
}

const status = document.getElementById('battle-hint')!;
const commandPanel = document.getElementById('command-panel')!;
const commandTitle = document.getElementById('command-title')!;
const tags = document.getElementById('tactical-tags')!;
const launchButton = document.getElementById('launch-attack') as HTMLButtonElement;
const moveButton = document.getElementById('confirm-move') as HTMLButtonElement;
const cancelButton = document.getElementById('cancel-selection') as HTMLButtonElement;
const squareButton = document.getElementById('form-square') as HTMLButtonElement;
/** The selected square where musketeers could form square now, if any. */
function squareOrderAt(): Position | null {
  if (state.phase !== 'playing' || deployMode || plannedTarget || selectedSquares.length !== 1 || inputLocked()) return null;
  const pos = selectedSquares[0]!;
  return squareFormers(state, pos).some(u => selectedUnitIds.includes(u.id)) ? pos : null;
}
const quickButton = document.getElementById('quick-formation') as HTMLButtonElement;
const reserveButton = document.getElementById('return-reserve') as HTMLButtonElement;
const info = document.getElementById('battle-info') as HTMLDialogElement;
let currentFeedback: Feedback = { title: 'Command the field', summary: 'Select a regiment or an enemy to see what works and why.', reasons: [], tags: [] };
// On phones the command bar is a single row of buttons. Feedback worth reading right away (forecasts,
// refusals, results) pops up as a note below it; a tap dismisses it and results fade on their own.
const battleNote = document.getElementById('battle-note')!;
let noteKey = '', noteHidden = false, noteTimer = 0;
function showNote(visible: boolean) {
  noteHidden = !visible;
  document.body.classList.toggle('has-note', !!noteKey && visible);
}
battleNote.onclick = () => showNote(false);
function setFeedback(feedback: Feedback, note: 'pin' | 'brief' | null = null) {
  currentFeedback = feedback;
  const plan = plannedTarget && !activeAnimation ? squarePreviews.get(`${plannedTarget.col},${plannedTarget.row}`) : undefined;
  const breakdown = document.getElementById('attack-breakdown')!;
  document.body.classList.toggle('planning', !!plan);
  breakdown.hidden = !plan;
  breakdown.textContent = plan?.pools?.map(p => `${UNIT_NAMES[p.type]} ${p.shots} × ${p.power}${p.modifiers.length ? ` (${p.modifiers.join(', ')})` : ''}`).join(' + ') ?? '';
  if (plan?.unitDamage?.some(d => d.wounds > 0)) breakdown.textContent += ` · Wounded figure: ${plan.unitDamage.filter(d => d.wounds > 0).map(d => `${d.figureHp - d.wounds}/${d.figureHp}`).join(', ')}`;
  if (plan && (plan.damagePoints ?? 0) > (plan.healthDamage ?? 0)) breakdown.textContent += ` · ${(plan.damagePoints ?? 0) - (plan.healthDamage ?? 0)} excess damage`;
  const marshal = horde && hordeMarshal(horde);
  commandTitle.textContent = `${campaign && !campaignComplete(campaign) ? `Battle ${campaign.battle + 1}/${CAMPAIGN_BATTLES.length} · ` : ''}${horde ? `${hordeWaveName(horde.wave)}${marshal ? ` · ${marshal.name}` : ''}${horde.plan ? ` · ${HORDE_ARMIES[horde.plan.army].title}` : ''} · ` : ''}${feedback.title}`;
  status.textContent = feedback.summary;
  if ((horde || campaign) && state.holdTurns && state.phase !== 'game-over') status.textContent = `Hold the line: defend B1 through ${state.holdTurns} enemy turns (${Math.min(state.turnNumber - 1, state.holdTurns)}/${state.holdTurns} held). Capture or elimination also wins. ${feedback.summary}`;
  if ((horde && !hordeSaved) || (campaign && !campaignSaved)) status.textContent += ' Autosave unavailable on this device; keep the game open.';
  const key = note ? `${note}\n${commandTitle.textContent}\n${status.textContent}` : '';
  if (key !== noteKey) {
    noteKey = key; clearTimeout(noteTimer);
    if (note === 'brief') noteTimer = window.setTimeout(() => showNote(false), 5000);
    showNote(true);
  } else showNote(!noteHidden);
  tags.replaceChildren(...feedback.tags.map(text => { const span = document.createElement('span'); span.textContent = text; return span; }));
  moveButton.hidden = !movePreview || !!activeAnimation;
  moveButton.textContent = deployMode ? 'Deploy here' : 'Move here';
  launchButton.hidden = !plannedTarget || !!activeAnimation;
  launchButton.textContent = plan?.pools?.length ? `${assaultVerb(plan.pools.map(p => p.type))} · ${plan.healthDamage ?? 0} damage` : 'Attack';
  launchButton.disabled = state.actionPoints === 0 || !plannedTarget || !planAssault(plannedTarget) || !!tutorialHold();
  cancelButton.hidden = (!plannedTarget && selectedUnitIds.length === 0) || !!activeAnimation;
  squareButton.hidden = !squareOrderAt() || !!activeAnimation || !!tutorial;
  quickButton.hidden = state.phase !== 'deployment';
  reserveButton.hidden = state.phase !== 'deployment' || !selectedSquares.length || inputLocked();
  quickButton.hidden ||= inputLocked();
  inviteButton.hidden = online?.phase !== 'waiting';
  // While the opponent holds things up (not joined, or not revealed), there is no other way back to
  // the menu: reloading rejoins from the URL. In battle, Retreat concedes instead.
  leaveButton.hidden = !online || !['connecting', 'waiting', 'committed'].includes(online.phase);
  updateArmyPanel();
}
function regimentEntries() {
  return state.grid.flat().flatMap(sq => sq.units.map((unit, index) => ({ unit, position: sq.position, index, reserve: false })))
    .filter(entry => entry.unit.owner === state.currentPlayer)
    .concat(sortedReserve(state, state.currentPlayer).map((unit, index) => ({ unit, position: { col: 1, row: getHomeRow(unit.owner) }, index, reserve: true })));
}
function availableOrders(entry: ReturnType<typeof regimentEntries>[number]): string[] {
  const { unit, position, reserve } = entry;
  if (state.phase === 'deployment') return [reserve ? 'place' : 'reposition'];
  if (reserve) return [0, 1, 2].some(col => canDeploy(state, unit.owner, { col, row: position.row })) ? ['deploy'] : [];
  return [getValidMoves(state, unit, position).length ? 'move' : '',
    state.actionPoints > 0 && getValidAttacks(state, position, unit.id).length ? (unit.type === 'cavalry' ? 'charge' : 'fire') : '',
    squareFormers(state, position).some(u => u.id === unit.id) ? 'square' : ''].filter(Boolean);
}
function selectNextReady() {
  if (activeAnimation || inputLocked() || !['playing', 'deployment'].includes(state.phase)) return;
  const ready = regimentEntries().filter(entry => availableOrders(entry).length);
  if (!ready.length) return;
  const next = ready[(ready.findIndex(entry => selectedUnitIds.includes(entry.unit.id)) + 1) % ready.length]!;
  clearSelection();
  handleAction(next.reserve ? { type: 'selectReserve', player: next.unit.owner, unitIndex: next.index }
    : { type: 'selectGrid', ...next.position, unitIndex: next.index });
}
function updateArmyPanel() {
  nextButton.disabled = !!activeAnimation || inputLocked() || !['playing', 'deployment'].includes(state.phase) || !regimentEntries().some(entry => availableOrders(entry).length);
  const visibleState = activeAnimation?.attack && animationProgress() < IMPACT_TIME ? activeAnimation.before : state;
  const blue = armyTotals(visibleState, 1), red = armyTotals(visibleState, 2);
  const flagOwner = localArmy() ?? state.currentPlayer;
  const warning = visibleState.phase === 'playing' && flagExposed(visibleState, flagOwner);
  document.getElementById('army-overview')!.textContent = warning
    ? `${armyName(flagOwner)}: flag exposed — enemy can capture next turn!`
    : `Blue ${blue.strength} figures · Red ${red.strength} figures`;
  document.getElementById('army-overview')!.style.color = warning ? '#ffc090' : '';
  const picker = document.getElementById('regiment-list')!;
  if (!['playing', 'deployment'].includes(state.phase) || activeAnimation || inputLocked()) { picker.replaceChildren(); return; }
  const entries = regimentEntries();
  picker.replaceChildren(...entries.map(entry => {
    const { unit, position, index, reserve } = entry;
    const orders = availableOrders(entry);
    const button = document.createElement('button');
    const selected = selectedUnitIds.includes(unit.id);
    const spent = !reserve && !unit.advance && (unit.hasAttacked || (unit.hasMoved && (unit.type !== 'cavalry' || unit.movedSquares !== 1)));
    button.textContent = `${isGuard(unit) ? 'Guard Cuirassiers' : UNIT_NAMES[unit.type]} · ${unit.level} · ${reserve ? 'Reserve' : coordinate(position)}${unit.wounds ? ` · ${remainingHealth(unit)} HP` : ''}${!reserve && defenceOrder(getSquare(state, position)!.units)[0]?.id === unit.id ? ' · front' : ''}${unit.shaken ? ' · shaken' : ''}${unit.square ? ' · in square' : ''}${spent ? ' · spent' : orders.length ? ` · ${orders.join(' / ')}` : ' · blocked'}`;
    if (horde) {
      const bonus = troopPowerBonus(unit);
      button.textContent += ` · ${troopRank(unit)} (${unit.experience ?? 0} XP)${bonus ? ` · +${bonus} damage` : ''}`;
    }
    button.dataset.ready = String(orders.length > 0);
    button.title = selectionFeedback(state, [unit], [position], reserve).summary;
    button.setAttribute('aria-pressed', String(selected));
    if (unit.id === selectedUnitIds.at(-1)) requestAnimationFrame(() => {
      if (button.isConnected) button.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    });
    button.onclick = () => {
      // Reserve regiments add to a reserve selection; anything else starts afresh.
      if (deployMode && !reserve) clearSelection();
      handleAction(reserve ? { type: 'selectReserve', player: unit.owner, unitIndex: index }
        : { type: 'selectGrid', ...position, unitIndex: index });
    };
    return button;
  }));
}
function showInfo(feedback: Feedback) {
  document.getElementById('info-title')!.textContent = feedback.title;
  document.getElementById('info-summary')!.textContent = feedback.summary;
  document.getElementById('info-list')!.replaceChildren(...feedback.reasons.map(text => {
    const li = document.createElement('li'); li.textContent = text; return li;
  }));
  info.showModal();
  document.getElementById('info-title')!.focus({ preventScroll: true });
  info.scrollTop = 0;
}
quickButton.onclick = () => {
  if (activeAnimation || inputLocked() || state.phase !== 'deployment') return;
  animateDeployment(quickDeployment(state)); computeSquarePreviews(); draw();
};
reserveButton.onclick = () => {
  if (activeAnimation || inputLocked() || state.phase !== 'deployment' || !selectedUnitIds[0]) return;
  state = returnToReserve(state, selectedUnitIds[0]); clearSelection(); computeSquarePreviews(); draw();
};
const replayExport = registerPlugin<{ save(options: { data: string; filename: string }): Promise<{ cancelled: boolean }> }>('ReplayExport');
document.getElementById('export-replay')!.onclick = async () => {
  const replay = recording.export();
  if (!replay || recordingFailed || savingReplay) return;
  // The Android picker stays open across taps; a second save request would be rejected with an error.
  savingReplay = true; draw();
  try {
    replayBattle(replay);
    const data = JSON.stringify(replay, null, 2);
    const filename = `imperial-battle-turn-${state.turnNumber}.json`;
    if (Capacitor.getPlatform() === 'android') {
      if (!Capacitor.isPluginAvailable('ReplayExport')) throw new Error('Update the Android app to save replays.');
      await replayExport.save({ data, filename });
      return;
    }
    const url = URL.createObjectURL(new Blob([data], { type: 'application/json' }));
    const link = document.createElement('a'); link.href = url; link.download = filename;
    link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch (error) { showInfo({ title: 'Replay could not be saved', summary: String(error), reasons: [], tags: [] }); }
  finally { savingReplay = false; draw(); }
};
document.getElementById('inspect')!.onclick = () => showInfo(currentFeedback);
document.getElementById('close-info')!.onclick = () => info.close();
document.getElementById('battle-log')!.onclick = () => showInfo({ title: 'Battle log', summary: 'Last 40 actions, most recent first.', reasons: state.combatLog.length ? [...state.combatLog].reverse().map(e => `Turn ${e.turn} — ${e.action}. ${e.details}`) : ['No actions yet.'], tags: [] });
launchButton.onclick = () => {
  if (plannedTarget) handleAction({ type: 'selectGrid', ...plannedTarget, unitIndex: -1 });
};
moveButton.onclick = () => {
  if (plannedMove) handleAction({ type: 'selectGrid', ...plannedMove, unitIndex: -1 });
};
squareButton.onclick = () => {
  const pos = squareOrderAt();
  if (!pos || activeAnimation) return;
  beginAnimation(state, formSquare(state, pos));
  computeSquarePreviews(); draw();
};
cancelButton.onclick = () => { if (!activeAnimation && !inputLocked()) { clearSelection(); computeSquarePreviews(); draw(); } };

const commandToggle = document.getElementById('toggle-commands')!;
commandToggle.onclick = () => {
  const open = document.body.classList.toggle('commands-open');
  commandToggle.setAttribute('aria-expanded', String(open));
};
const optionsToggle = document.getElementById('toggle-options')!;
optionsToggle.onclick = () => {
  const open = document.querySelector('header')!.classList.toggle('options-open');
  optionsToggle.setAttribute('aria-expanded', String(open));
  const menu = document.getElementById('options-menu')!, toggle = optionsToggle.getBoundingClientRect();
  // Landscape phones keep the toggle at the foot of the side column: open upwards from there.
  if (rc.mobile && landscapePhone.matches) Object.assign(menu.style, { top: 'auto', bottom: `${window.innerHeight - toggle.top + 6}px` });
  else if (rc.mobile) Object.assign(menu.style, { top: `${toggle.bottom + 6}px`, bottom: '' });
};

document.addEventListener('pointerdown', event => {
  const target = event.target as Node;
  if (!optionsToggle.contains(target) && !document.getElementById('options-menu')!.contains(target)) {
    document.querySelector('header')!.classList.remove('options-open');
    optionsToggle.setAttribute('aria-expanded', 'false');
  }
});

const playMenu = document.getElementById('play-menu')!;
const modeButtons = playMenu.querySelectorAll<HTMLButtonElement>('[data-mode]');
const speedButton = document.getElementById('speed') as HTMLButtonElement;
const undoButton = document.getElementById('undo') as HTMLButtonElement;
const nextButton = document.getElementById('next-ready') as HTMLButtonElement;
nextButton.onclick = selectNextReady;
speedButton.onclick = () => {
  if (activeAnimation) return;
  playbackSpeed = playbackSpeed === 1 ? 2 : playbackSpeed === 2 ? 3 : 1;
  speedButton.textContent = `Speed ${playbackSpeed}×`;
};
const UNDO_ICON = undoButton.querySelector('path')!.getAttribute('d')!;
const UNDO_SHIFT = undoButton.querySelector('path')!.getAttribute('transform')!;
const CANCEL_ICON = 'M7 7l10 10M17 7 7 17';
undoButton.onclick = () => {
  if (undoButton.dataset.mode === 'cancel') { cancelButton.click(); return; }
  if (activeAnimation || inputLocked() || state.phase !== 'playing') return;
  const previous = maneuverHistory.pop();
  if (!previous) return;
  recording.rewind(previous);
  state = previous; lastEvent = null;
  clearSelection(); computeSquarePreviews(); draw();
};
window.addEventListener('keydown', event => {
  if (!document.querySelector('dialog[open]') && [' ', 'Enter', 'Escape'].includes(event.key) && !event.repeat && skipAnimation()) { event.preventDefault(); return; }
  if (document.querySelector('dialog[open]') || activeAnimation || inputLocked() || !['playing', 'deployment'].includes(state.phase)) return;
  if (event.altKey || event.ctrlKey || event.metaKey || event.repeat) return;
  if (event.target instanceof HTMLButtonElement && ['Enter', ' '].includes(event.key)) return;
  if (event.key === 'Escape') { clearSelection(); computeSquarePreviews(); draw(); }
  else if (event.key.toLowerCase() === 'e') { event.preventDefault(); handleAction({ type: 'endTurn' }); }
  else if (event.key === 'Enter' && plannedMove) { event.preventDefault(); moveButton.click(); }
  else if (event.key === 'Enter' && plannedTarget) { event.preventDefault(); launchButton.click(); }
  else if (event.key.toLowerCase() === 'n') { event.preventDefault(); selectNextReady(); }
});
let onlineMode = false;
let rankedMode = false;
modeButtons.forEach(button => {
  button.onclick = () => {
    rankedMode = false;
    solo = button.dataset.mode === 'solo';
    opponent = settings.difficulty;
    onlineMode = button.dataset.mode === 'online';
    choosingMap = true;
    hoveredScenario = null;
    draw();
    document.getElementById('back-to-modes')!.focus();
  };
});
document.getElementById('back-to-modes')!.onclick = () => {
  choosingMap = false;
  draw();
  const mode = onlineMode ? 'online' : solo ? 'solo' : 'local';
  if (rankedMode) document.getElementById('play-ranked')!.focus();
  else playMenu.querySelector<HTMLButtonElement>(`[data-mode="${mode}"]`)!.focus();
};
const help = document.getElementById('help') as HTMLDialogElement;
for (const id of ['rules', 'menu-rules']) document.getElementById(id)!.onclick = () => help.showModal();

const TUTORIAL_KEY = 'tutorial-complete';
const TUTORIAL_PROGRESS_KEY = 'tutorial-progress';
const coach = document.getElementById('tutorial-coach')!;
const tutorialDoneDialog = document.getElementById('tutorial-complete') as HTMLDialogElement;
const coachTask = document.getElementById('coach-task')!;
const coachTip = document.getElementById('coach-tip')!;
const coachNext = document.getElementById('coach-next') as HTMLButtonElement;
function stored(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}
function store(key: string, value: string) {
  try { localStorage.setItem(key, value); } catch { /* remembered for this session only */ }
}
const tutorialSeen = () => stored(TUTORIAL_KEY) === '1';
/** The first drill not yet completed, for resuming from the menu. */
const tutorialProgress = () => Math.min(TUTORIAL.length - 1, Math.max(0, Number(stored(TUTORIAL_PROGRESS_KEY)) || 0));
function startLesson(index: number) {
  leaveOnline();
  if (tutorial) clearTimeout(tutorial.advance);
  tutorial = { index, attacks: [], complete: false };
  horde = null; campaign = null; dailyDay = null; boardRun = false; solo = true; onlineMode = false; rankedMode = false; choosingMap = false;
  // Drills are not real battles: nothing to record or save as a replay.
  recording.reset(); recordingFailed = true; strongestAssault = null; queuedCharge = null; announcedWinner = null;
  battleSound.cue('ready');
  state = TUTORIAL[index]!.setup();
  openingState = state; maneuverHistory = []; lastEvent = null; activeAnimation = null;
  clearSelection(); computeSquarePreviews(); draw(); startAnimLoop();
}
function progressDots(list: HTMLElement) {
  const key = `${tutorial?.index}:${tutorial?.complete}`;
  if (list.dataset.key === key) return;
  list.dataset.key = key;
  list.replaceChildren(...TUTORIAL.map((_, i) => {
    const dot = document.createElement('li');
    dot.className = i < (tutorial?.index ?? 0) || (i === tutorial?.index && tutorial.complete) ? 'cleared' : i === tutorial?.index ? 'current' : '';
    return dot;
  }));
}
/** Leaves the tutorial for the menu. Leaving early counts as seen too: it will not start by itself again. */
function exitTutorial() {
  store(TUTORIAL_KEY, '1');
  if (tutorial) clearTimeout(tutorial.advance);
  tutorial = null;
  tutorialDoneDialog.close();
  state = createInitialState(); activeAnimation = null; queuedCharge = null; lastEvent = null;
  clearSelection(); draw();
  document.getElementById('start-tutorial')!.focus();
}
function showTutorialComplete() {
  if (tutorialDoneDialog.open) return;
  document.getElementById('complete-art')!.replaceChildren(regimentArt({ regiments: [{ type: 'infantry' }, { type: 'cavalry' }, { type: 'artillery' }], badge: '⚑' }));
  tutorialDoneDialog.showModal();
}
/** What a drill still needs before the player may commit (the attack, or Ready), if anything. */
function tutorialHold(): string | undefined {
  const guidance = tutorialGuidance();
  return guidance?.done ? undefined : guidance?.hold;
}
function tutorialGuidance() {
  if (!tutorial || activeAnimation || queuedCharge) return undefined;
  return coachGuidance(TUTORIAL[tutorial.index]!, { state, attacks: tutorial.attacks, selected: selectedUnitIds, target: plannedTarget, move: plannedMove }, tutorial.complete);
}
const heldBack = (summary: string): Feedback => ({ title: 'Hold your fire!', summary, reasons: [summary], tags: ['Tutorial'] });
function setPulse(element: Element, on: boolean) { element.classList.toggle('coach-pulse', on); }
/** Keeps the coach in step with the battle: the next instruction, what it points at, and the payoff once done. */
function updateCoach() {
  coach.hidden = !tutorial || state.phase === 'scenario-select';
  document.body.classList.toggle('in-tutorial', !coach.hidden);
  if (!tutorial || coach.hidden) {
    setCoachFocus(null);
    for (const el of [launchButton, moveButton, undoButton]) setPulse(el, false);
    return;
  }
  const lesson = TUTORIAL[tutorial.index]!;
  const last = tutorial.index === TUTORIAL.length - 1;
  // Combat plays out before the coach moves on, so the payoff lands with the result.
  const busy = !!activeAnimation || !!queuedCharge;
  const guidance = busy ? null : coachGuidance(lesson, { state, attacks: tutorial.attacks, selected: selectedUnitIds, target: plannedTarget, move: plannedMove }, tutorial.complete);
  if (guidance?.done && !tutorial.complete) {
    tutorial.complete = true;
    store(TUTORIAL_PROGRESS_KEY, String(Math.max(tutorialProgress(), Math.min(tutorial.index + 1, TUTORIAL.length - 1))));
    if (state.phase !== 'game-over') battleSound.cue('ready');
    // Restart the flourish even when the class was already set by an earlier drill.
    coach.classList.remove('celebrate'); void coach.offsetWidth; coach.classList.add('celebrate');
    coach.addEventListener('animationend', () => coach.classList.remove('celebrate'), { once: true });
    // Let the payoff sink in, then move straight on: no button to press between drills.
    const session = tutorial;
    if (last) store(TUTORIAL_KEY, '1');
    tutorial.advance = setTimeout(() => {
      if (tutorial !== session) return;
      if (last) showTutorialComplete(); else startLesson(session.index + 1);
    }, last ? 1400 : 2200);
  }
  if (guidance) {
    coach.classList.toggle('done', guidance.done);
    // A live region: rewriting the same words would make screen readers announce them again.
    if (coachTask.textContent !== guidance.text) coachTask.textContent = guidance.text;
  }
  setCoachFocus(guidance && !guidance.done ? { tiles: guidance.tiles ?? [], units: guidance.units, reserve: guidance.reserve, endTurn: ['end', 'launch', 'move'].includes(guidance.control ?? ''), exitLabel: true } : { tiles: [], exitLabel: true });
  setPulse(launchButton, guidance?.control === 'launch');
  setPulse(moveButton, guidance?.control === 'move');
  setPulse(undoButton, guidance?.control === 'undo');
  setPulse(document.getElementById('coach-restart')!, guidance?.control === 'restart');
  document.getElementById('coach-step')!.textContent = `${tutorial.index + 1}/${TUTORIAL.length}`;
  document.getElementById('coach-title')!.textContent = lesson.title;
  coachTip.textContent = lesson.tip;
  progressDots(document.getElementById('coach-progress')!);
  // Once a drill is done the next one follows by itself; eager players can jump straight there.
  coachNext.hidden = tutorial.complete && last;
  coachNext.textContent = tutorial.complete ? `Next: ${TUTORIAL[tutorial.index + 1]?.title} →` : last ? 'Skip' : 'Skip →';
  coachNext.classList.toggle('coach-pulse', tutorial.complete);
  (document.getElementById('coach-restart') as HTMLButtonElement).disabled = busy;
  // Wide, tall screens dock the coach atop the command panel; elsewhere it floats over the empty
  // enemy reserve, or beside the board when there is room.
  if (!dockedPanel.matches) {
    if (coach.parentElement !== document.body) document.body.append(coach);
    const area = upperStrip(rc), bounds = canvas.getBoundingClientRect(), gutter = area.x - 16;
    // Landscape phones have room beside the narrow board; portrait ones use the strip above it.
    coach.classList.toggle('side', gutter >= 220);
    if (gutter >= 220) Object.assign(coach.style, { left: `${bounds.left + 8}px`, top: `${bounds.top + 8}px`,
      width: `${Math.min(gutter, 360)}px`, height: '', maxHeight: `${bounds.height - 16}px` });
    else {
      // A narrow board leaves empty space on both sides, so the coach may widen past it, centred above it.
      const width = Math.max(area.width, Math.min(420, bounds.width - 16));
      const left = width > area.width ? (bounds.width - width) / 2 : area.x;
      Object.assign(coach.style, { left: `${bounds.left + left}px`, top: `${bounds.top + area.y + 4}px`,
        width: `${width}px`, height: `${area.height - 8}px`, maxHeight: '' });
    }
  } else {
    coach.classList.remove('side');
    if (coach.parentElement !== commandPanel) commandPanel.prepend(coach);
    coach.removeAttribute('style');
  }
}
// Desktop and landscape phones have a side column for the coach; portrait phones float it over the board.
const dockedPanel = window.matchMedia(`(min-width: 900px) and (min-height: 600px), ${LANDSCAPE_PHONE_QUERY}`);
const landscapePhone = window.matchMedia(LANDSCAPE_PHONE_QUERY);
function startTutorialFromMenu() {
  startLesson(tutorialSeen() ? 0 : tutorialProgress());
}
document.getElementById('start-tutorial')!.onclick = startTutorialFromMenu;
// Short landscape screens scroll the page; the floating coach follows the board.
window.addEventListener('scroll', () => { if (tutorial && !dockedPanel.matches) updateCoach(); });
document.getElementById('help-tutorial')!.onclick = () => {
  if (state.phase !== 'scenario-select' && !tutorial) return;
  help.close(); startLesson(0);
};
document.getElementById('coach-restart')!.onclick = () => { if (tutorial && !activeAnimation) startLesson(tutorial.index); };
document.getElementById('coach-exit')!.onclick = () => exitTutorial();
coachNext.onclick = () => {
  if (!tutorial || activeAnimation) return;
  if (tutorial.index < TUTORIAL.length - 1) startLesson(tutorial.index + 1);
  else exitTutorial();
};
document.getElementById('complete-menu')!.onclick = () => exitTutorial();
document.getElementById('complete-battle')!.onclick = () => {
  store(TUTORIAL_KEY, '1');
  if (tutorial) clearTimeout(tutorial.advance);
  tutorial = null;
  tutorialDoneDialog.close();
  leaveOnline();
  horde = null; campaign = null; solo = true; onlineMode = false; rankedMode = false;
  opponent = 'recruit';
  // The smallest battle against the gentler opponent: one regiment of each kind.
  startBattle(withTerrain(createDeploymentState(SCENARIOS[0]!), randomTerrain({ symmetric: true })));
  draw();
};
tutorialDoneDialog.addEventListener('close', () => { if (tutorial) exitTutorial(); });
document.getElementById('close-help')!.onclick = () => help.close();
const privacy = document.getElementById('privacy') as HTMLDialogElement;
const privacyFrame = document.getElementById('privacy-frame') as HTMLIFrameElement;
for (const id of ['privacy-link', 'menu-privacy', 'ranked-privacy']) document.getElementById(id)!.onclick = event => {
  // The Android shell opens same-site links in its only WebView, which would discard the in-memory battle.
  if (Capacitor.getPlatform() !== 'android') return;
  event.preventDefault();
  privacyFrame.onload = () => privacyFrame.contentDocument?.querySelector('a[href="./"]')?.remove(); // "Back to game" would load the game inside the frame.
  privacyFrame.src = id === 'ranked-privacy' ? './privacy-policy.html#ranked' : './privacy-policy.html';
  privacy.showModal();
};
document.getElementById('close-privacy')!.onclick = () => privacy.close();
const battleSound = new BattleSound();
let sound = false;
const soundButton = document.getElementById('sound') as HTMLButtonElement;
soundButton.setAttribute('aria-pressed', 'false');
soundButton.onclick = async () => {
  soundButton.disabled = true;
  sound = await battleSound.setEnabled(!sound);
  soundButton.textContent = sound ? 'Sound on' : 'Sound off';
  soundButton.setAttribute('aria-pressed', String(sound));
  soundButton.disabled = false;
  if (sound) battleSound.cue('ready');
};
function settingToggle(id: string, key: 'quickBattles' | 'autoEndTurn', label: string) {
  const button = document.getElementById(id) as HTMLButtonElement;
  const sync = () => {
    button.textContent = `${label} ${settings[key] ? 'on' : 'off'}`;
    button.setAttribute('aria-pressed', String(settings[key]));
  };
  button.onclick = () => { settings[key] = !settings[key]; saveSettings(settings); sync(); draw(); };
  sync();
}
settingToggle('quick-battles', 'quickBattles', 'Quick battles');
settingToggle('auto-end-turn', 'autoEndTurn', 'Auto end turn');
const difficultyButtons = [...document.querySelectorAll<HTMLButtonElement>('[data-difficulty]')];
function chooseDifficulty(level: AIDifficulty) {
  opponent = settings.difficulty = level;
  saveSettings(settings);
  draw();
}
/** Shows the active level: checked state, one tab stop for the group, and its one-line description. */
function syncDifficulty() {
  for (const button of difficultyButtons) {
    const checked = button.dataset.difficulty === opponent;
    button.setAttribute('aria-checked', String(checked));
    button.tabIndex = checked ? 0 : -1;
    if (checked) document.getElementById('difficulty-note')!.textContent = button.dataset.note ?? '';
  }
}
difficultyButtons.forEach((button, index) => {
  button.onclick = () => chooseDifficulty(button.dataset.difficulty as AIDifficulty);
  button.onkeydown = event => {
    const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    const next = difficultyButtons[(index + step + difficultyButtons.length) % difficultyButtons.length]!;
    chooseDifficulty(next.dataset.difficulty as AIDifficulty);
    next.focus();
  };
});
syncDifficulty();
document.addEventListener('visibilitychange', () => { if (document.hidden) battleSound.stop(); else battleSound.resume(); });
document.addEventListener('pointerdown', () => battleSound.resume());
document.addEventListener('click', event => {
  const button = (event.target as Element).closest('button');
  if (button && button !== soundButton && !button.disabled) battleSound.cue(
    ['cancel-selection', 'return-reserve', 'undo', 'close-info', 'close-help', 'close-privacy'].includes(button.id) ? 'cancel' : 'select');
});
let announcedWinner: 1 | 2 | null = null;
const hordeButton = document.getElementById('start-horde') as HTMLButtonElement;
const hordeCamp = document.getElementById('horde-camp') as HTMLDialogElement;
hordeCamp.addEventListener('cancel', event => event.preventDefault());
const hordeBoard = document.getElementById('horde-board')!;
const hordeMarshalNote = document.getElementById('horde-marshal')!;
const commanderTitle = (run: HordeRun | null) => run?.commander ? HORDE_COMMANDERS[run.commander].title : '';
const ordinal = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'}`;
type DailyOutcome = import('./daily').DailyOutcome | 'practice';
/** The finished daily run and how its submission went, so showing the final screen again never submits twice. */
let dailyFinish: { run: HordeRun; outcome: Promise<DailyOutcome> } | null = null;
let boardRequest = 0;
let savedHorde = loadHordeSave(false), savedDaily = loadHordeSave(true);
let hordeSaved = true;
let campReport: string[] = [], campSummary = '';
function checkpointHorde(stage: HordeSave['stage']) {
  if (!horde) return;
  const save: HordeSave = { version: 1, run: horde, stage, dailyDay, boardRun,
    difficulty: opponent,
    report: campReport, summary: campSummary };
  if (dailyDay) savedDaily = save; else savedHorde = save;
  hordeSaved = writeHordeSave(!!dailyDay, save);
}
function openHorde(daily: boolean) {
  const save = daily ? savedDaily : savedHorde;
  if (!save) { showHordeCommanders(daily); return; }
  leaveOnline(); solo = true; onlineMode = false; rankedMode = false; campaign = null;
  horde = save.run; dailyDay = save.dailyDay; boardRun = save.boardRun;
  campReport = save.report; campSummary = save.summary;
  opponent = save.difficulty;
  hideBoard();
  if (save.stage === 'battle') startBattle(createHordeBattle(horde));
  else {
    waveSettled = true;
    document.getElementById('horde-title')!.textContent = save.stage === 'reward' ? `Wave ${horde.wave} cleared` : `Wave ${horde.wave} · Choose your battle`;
    document.getElementById('horde-summary')!.textContent = campSummary;
    renderHordeReport(campReport);
    if (save.stage === 'reward') showHordeReward(); else showHordeRoutes();
    presentCamp();
  }
  draw();
}
/** Opens or keeps the camp open on a new screen from its top, so the heading and summary show first on short (landscape) phones. */
function presentCamp(focus?: HTMLElement | null) {
  if (!hordeCamp.open) hordeCamp.showModal();
  focus?.focus({ preventScroll: true });
  hordeCamp.scrollTop = 0;
}
function renderHordeReport(lines: string[]) {
  const report = document.getElementById('horde-report')!;
  report.hidden = !lines.length;
  report.textContent = lines.join('\n');
}
function pauseHorde() {
  if (!horde || activeAnimation || computerRunning) return;
  if (!hordeSaved && !window.confirm('Autosave is unavailable. Leave anyway? This run may be lost when you close the game.')) return;
  hordeCamp.close(); horde = null; dailyDay = null; boardRun = false;
  state = createInitialState(); lastEvent = null; clearSelection(); draw();
}
document.getElementById('horde-pause')!.onclick = () => { if (campaign) leaveCampaign(); else pauseHorde(); };
document.getElementById('horde-camp-pause')!.onclick = pauseHorde;
document.getElementById('horde-abort')!.onclick = () => {
  if (!horde || activeAnimation || computerRunning || !window.confirm('Abandon this Horde run? Its autosave will be deleted.')) return;
  waveSettled = true;
  showHordeFinal(horde.wave - 1, state.phase === 'deployment' ? horde.lost ?? 0 : hordeRunLosses(horde, state));
};
/** Opens the commander choice for a new run; a daily run seeds it with today's date. */
function showHordeCommanders(daily: boolean) {
  dailyDay = daily ? dailyKey() : null;
  horde = null;
  const seed = dailyDay ? dailySeed(dailyDay) : undefined, practice = !!dailyDay && !dailyCounts(dailyDay);
  hordeCamp.dataset.screen = 'commander';
  document.getElementById('horde-title')!.textContent = dailyDay ? `Daily march · ${dailyDay}` : 'Choose your commander';
  document.getElementById('horde-summary')!.textContent = !dailyDay
    ? 'Your commander sets your starting army and how it grows. Enemy marshals lead the 5th and final waves.'
    : practice
    ? 'Everyone faces the same commanders and battles today, and the same upgrade offers where their armies allow. Your board run is already in; this one is practice.'
    : 'Everyone faces the same commanders and battles today, and the same upgrade offers where their armies allow. This run is saved until you finish or end it, then goes on the board.';
  document.getElementById('horde-choice')!.textContent = `Choose a commander → Wave 1${practice ? ' · practice run' : dailyDay ? ' · counts for the board' : ''}`;
  hordeMarshalNote.hidden = true;
  const cards = document.getElementById('horde-cards')!;
  cards.replaceChildren(...chooseHordeCommanders(seed).map(commander => {
    const button = document.createElement('button');
    const title = document.createElement('strong'); title.textContent = commander.title;
    const description = document.createElement('span'); description.textContent = commander.description;
    const art = upgradeArt(`commander-${commander.id}`);
    if (art) button.append(art);
    button.append(title, description);
    button.onclick = () => {
      if (!hordeCamp.open || hordeCamp.dataset.screen !== 'commander') return;
      beginHordeRun(commander.id, seed);
    };
    return button;
  }));
  document.getElementById('horde-leave')!.textContent = 'Main menu';
  // A board run left unfinished, or sent while offline, goes out first so the board includes it.
  if (dailyDay) { const day = dailyDay; void showDailyBoard(day, flushDailyRecord(day).then(outcome => outcome ?? undefined)); } else hideBoard();
  presentCamp(cards.firstElementChild as HTMLElement | null);
}
function beginHordeRun(commander: HordeCommanderId, seed?: number) {
  hordeCamp.close();
  leaveOnline();
  solo = true; onlineMode = false; rankedMode = false; campaign = null;
  opponent = dailyDay ? 'veteran' : settings.difficulty;
  horde = startHorde(undefined, { commander, seed: seed ?? Math.floor(Math.random() * 0x100000000) });
  campReport = []; campSummary = '';
  strongestAssault = null;
  boardRun = !!dailyDay && dailyCounts(dailyDay);
  if (boardRun) beginDailyRecord(dailyDay!, commander);
  checkpointHorde('battle');
  startBattle(createHordeBattle(horde));
  draw();
}
function hideBoard() { boardRequest++; hordeBoard.hidden = true; }
/** Fills the daily leaderboard, after the run's submission when one is given; replies for an older screen are dropped. */
async function showDailyBoard(day: string, outcome?: Promise<DailyOutcome | undefined>) {
  const request = ++boardRequest, stale = () => request !== boardRequest || !hordeCamp.open;
  hordeBoard.hidden = false;
  const title = document.createElement('h3'); title.textContent = day === dailyKey() ? `Today's board` : `Board · ${day}`;
  const status = document.createElement('p'); status.className = 'board-status';
  const note = document.createElement('p'); note.className = 'board-note'; note.textContent = 'Loading…';
  hordeBoard.replaceChildren(title, note);
  status.textContent = 'Sending your run to the board…';
  if (outcome) title.after(status);
  const result = await outcome;
  if (stale()) return;
  if (!result) status.remove();
  else {
    status.dataset.tone = result;
    status.textContent = result === 'recorded' ? 'Recorded on this board.'
      : result === 'practice' ? 'Practice run: your board run is already in.'
      : result === 'already' ? 'Your earlier run is already on this board.'
      : result === 'expired' ? 'This run is too old for leaderboard submission. Your progress remained playable.'
      : 'Couldn\'t reach the board yet. Your run will be sent the next time you open Daily March.';
  }
  const entries = await fetchDailyBoard(day);
  if (stale()) return;
  if (!entries) { note.textContent = 'The board is out of reach. Check your connection.'; return; }
  if (!entries.length) { note.textContent = 'No runs recorded on this board.'; return; }
  const mine = entries.find(entry => entry.mine);
  if (mine && result && result !== 'offline' && result !== 'expired') status.textContent += ` ${result === 'recorded' ? 'You stand' : 'It stands'} ${ordinal(mine.place)}.`;
  const list = document.createElement('ol');
  list.append(...entries.map((entry, i) => {
    const item = document.createElement('li');
    if (entry.mine) item.className = 'mine';
    if (i && entry.place > entries[i - 1]!.place + 1) item.classList.add('gap');
    const place = document.createElement('span'); place.className = 'place'; place.textContent = String(entry.place);
    const who = document.createElement('span'); who.className = 'who';
    const name = document.createElement('span'); name.textContent = `${entry.name}${entry.mine ? ' (you)' : ''}`; name.title = name.textContent;
    const commander = document.createElement('small'); commander.textContent = HORDE_COMMANDERS[entry.commander]?.title ?? entry.commander;
    who.append(name, commander);
    const score = document.createElement('span'); score.className = 'score'; score.textContent = `${entry.waves}/${HORDE_FINAL_WAVE}`;
    const lost = document.createElement('small'); lost.textContent = `${entry.lost} lost`;
    score.append(lost);
    item.append(place, who, score);
    return item;
  }));
  note.remove();
  hordeBoard.append(list);
  const row = list.querySelector<HTMLElement>('li.mine');
  if (row) list.scrollTop = row.offsetTop - (list.clientHeight - row.offsetHeight) / 2;
}
hordeButton.onclick = () => openHorde(false);
document.getElementById('start-daily')!.onclick = () => openHorde(true);
document.getElementById('horde-retry')!.onclick = () => {
  if (hordeCamp.dataset.screen === 'defeat') { hordeCamp.close(); openHorde(!!dailyDay); }
  else showHordeCommanders(!!dailyDay);
};
function startBattle(next: GameState) {
  if (horde) hordeCamp.dataset.screen = 'battle';
  choosingMap = false; tutorial = null;
  recording.reset(); recordingFailed = false; strongestAssault = null; queuedCharge = null;
  announcedWinner = null; waveSettled = false;
  battleSound.cue('ready');
  state = next;
  if (solo) {
    state = readyDeployment(quickDeployment({ ...state, currentPlayer: 2 }));
    state = { ...state, phase: 'deployment' };
  }
  openingState = state;
  maneuverHistory = [];
  lastEvent = null;
  activeAnimation = null;
  clearSelection();
  computeSquarePreviews();
}
function showHordeCamp() {
  if (!horde) return;
  waveSettled = true;
  if (state.winner !== 1) { showHordeFinal(horde.wave - 1, hordeRunLosses(horde, state), false); return; }
  if (isFinalWave(horde)) { showHordeFinal(horde.wave, hordeRunLosses(horde, state)); return; }
  const previousArmy = horde.army;
  horde = completeHordeWave(horde, state);
  if (boardRun && dailyDay) updateDailyRecord(dailyDay, horde.wave, horde.lost ?? 0);
  hordeCamp.dataset.screen = 'reward';
  document.getElementById('horde-title')!.textContent = `Wave ${horde.wave} cleared`;
  const reinforcements = horde.army.filter(unit => !previousArmy.some(previous => previous.id === unit.id));
  const recruited = (['infantry', 'cavalry', 'artillery'] as const).map(type => [type, reinforcements.filter(unit => unit.type === type).length] as const)
    .filter(([, count]) => count).map(([type, count]) => `+${regimentCount(type, count)}`).join(' · ');
  document.getElementById('horde-summary')!.textContent = `${horde.commander ? `${commanderTitle(horde)} · ` : ''}Army healed · +${hordeExperience(horde.plan)} XP for deployed survivors${recruited ? ` · ${recruited}` : ''}`;
  const promotions = horde.army.filter(unit => {
    const previous = previousArmy.find(u => u.id === unit.id);
    return previous && troopRank(previous) !== troopRank(unit);
  });
  campReport = [...openingState ? battleReport(openingState, state) : [], ...battleHighlights(state, strongestAssault)];
  if (promotions.length) campReport.push(`Promoted: ${(['Veteran', 'Elite'] as const).map(rank => [rank, promotions.filter(u => troopRank(u) === rank).length] as const)
    .filter(([, count]) => count).map(([rank, count]) => `${count} ${rank}`).join(' · ')}`);
  campSummary = document.getElementById('horde-summary')!.textContent!;
  checkpointHorde('reward');
  showHordeReward();
}
function showHordeReward() {
  if (!horde) return;
  hordeCamp.dataset.screen = 'reward';
  renderHordeReport(campReport);
  document.getElementById('horde-choice')!.textContent = `Choose an upgrade → ${horde.wave + 1 >= HORDE_FINAL_WAVE ? 'Final wave' : `Wave ${horde.wave + 1} of ${HORDE_FINAL_WAVE}`}`;
  const cards = document.getElementById('horde-cards')!;
  const offered = chooseHordeCards(horde, hordeRandom(horde, 'cards'));
  cards.replaceChildren(...offered.map(card => {
    const button = document.createElement('button');
    if (card.id === 'guard-cavalry') button.classList.add('guard-card');
    const title = document.createElement('strong'); title.textContent = card.title;
    const description = document.createElement('span'); description.textContent = card.description;
    const art = upgradeArt(card.id);
    if (art) button.append(art);
    button.append(title, description);
    button.onclick = () => {
      if (!horde || !hordeCamp.open || hordeCamp.dataset.screen !== 'reward') return;
      horde = applyHordeCard(horde, card.id);
      showHordeRoutes();
    };
    return button;
  }));
  document.getElementById('horde-leave')!.textContent = 'End run';
  hordeMarshalNote.hidden = true;
  hideBoard();
  presentCamp(document.getElementById('horde-cards')!.firstElementChild as HTMLElement | null);
}
/** A miniature of the field, enemy home row on top, as blue sees it. */
function terrainSketch(plan: { terrain: TerrainMap }): HTMLElement {
  const sketch = document.createElement('div');
  sketch.className = 'route-map';
  sketch.setAttribute('aria-hidden', 'true');
  for (const row of [...plan.terrain].reverse()) for (const terrain of row) {
    const cell = document.createElement('i');
    cell.className = terrain;
    sketch.append(cell);
  }
  return sketch;
}
function terrainSummary(plan: { terrain: TerrainMap }): string {
  const count = (terrain: string) => plan.terrain.flat().filter(t => t === terrain).length;
  const woods = count('woods'), hills = count('hill'), farmhouses = count('farmhouse');
  const parts = [woods && `${woods} wood${woods === 1 ? '' : 's'}`, hills && `${hills} hill${hills === 1 ? '' : 's'}`,
    farmhouses && `${farmhouses} farmhouse${farmhouses === 1 ? '' : 's'}`].filter(Boolean);
  return parts.length ? parts.join(', ') : 'Open field';
}
function showHordeRoutes() {
  if (!horde) return;
  hordeCamp.dataset.screen = 'route';
  document.getElementById('horde-title')!.textContent = `Wave ${horde.wave} · Choose your battle`;
  checkpointHorde('route');
  document.getElementById('horde-leave')!.textContent = 'End run';
  const marshal = hordeMarshal(horde);
  document.getElementById('horde-choice')!.textContent = (isFinalWave(horde)
    ? `Choose your last battle → Final wave: the enemy's strongest army`
    : `Choose your next battle → Wave ${horde.wave} of ${HORDE_FINAL_WAVE}`);
  hordeMarshalNote.hidden = !marshal;
  if (marshal) {
    const name = document.createElement('strong'); name.textContent = `${marshal.name}${marshal.epithet.startsWith('of ') ? ` ${marshal.epithet}` : `, ${marshal.epithet},`} takes the field`;
    const edge = document.createElement('span'); edge.textContent = `He leads whichever army you face. ${marshal.description}`;
    hordeMarshalNote.replaceChildren(name, edge);
  }
  const cards = document.getElementById('horde-cards')!;
  const run = horde;
  cards.replaceChildren(...chooseHordeRoutes(run, hordeRandom(run, 'routes')).map(plan => {
    const army = HORDE_ARMIES[plan.army];
    const button = document.createElement('button');
    if (plan.forced) button.classList.add('forced-card');
    const title = document.createElement('strong'); title.textContent = army.title;
    const description = document.createElement('span'); description.textContent = army.description;
    const visuals = document.createElement('div'); visuals.className = 'route-visuals';
    visuals.append(enemyArt(plan.army), terrainSketch(plan));
    // Labelled rows read faster than a run of sentences.
    const facts = document.createElement('dl');
    const fact = (label: string, text: string, className?: string) => {
      const term = document.createElement('dt'), detail = document.createElement('dd');
      term.textContent = label; detail.textContent = text;
      if (className) term.className = detail.className = className;
      facts.append(term, detail);
    };
    if (marshal) fact('Led by', marshal.name, 'marshal');
    fact('Objective', plan.objective === 'hold' ? 'Hold the line: defend B1 through 5 enemy turns. Capture or elimination also wins.' : 'Capture the flag or eliminate the enemy');
    fact('Ground', terrainSummary(plan));
    // Each row states its numbers outright; the orange edge alone marks the forced march.
    const enemies = hordeEnemyRegiments(run, plan), extra = forcedMarchRegiments(run.wave);
    fact('Enemy', isFinalWave(run) ? `${enemies} regiments, all Veterans`
      : `${enemies} regiments${plan.forced ? ` (${extra} extra)` : ''}`, plan.forced ? 'forced' : undefined);
    fact('You gain', isFinalWave(run) ? 'Victory: the run is won' : hordeSpoils(run, plan).join('\n'));
    button.append(visuals, title, description, facts);
    button.onclick = () => {
      if (!horde || !hordeCamp.open || hordeCamp.dataset.screen !== 'route') return;
      horde = chooseHordeRoute(horde, plan);
      campReport = []; campSummary = '';
      checkpointHorde('battle');
      hordeCamp.close();
      startBattle(createHordeBattle(horde));
      draw();
    };
    return button;
  }));
  presentCamp(cards.firstElementChild as HTMLElement | null);
}
/** A defeat keeps the opening checkpoint. Only completion or deliberate abandonment ends the run. */
function showHordeFinal(cleared: number, lost = horde?.lost ?? 0, finished = true) {
  if (finished) {
    if (dailyDay) savedDaily = null; else savedHorde = null;
    hordeSaved = writeHordeSave(!!dailyDay, null);
  }
  renderHordeReport(['battle', 'defeat'].includes(hordeCamp.dataset.screen ?? '') && openingState
    ? [...battleReport(openingState, state), ...battleHighlights(state, strongestAssault)] : campReport);
  const retry = document.getElementById('horde-retry')!;
  retry.textContent = !finished ? `Retry wave ${horde?.wave}` : dailyDay ? 'Rally again → Today\'s march' : 'Rally again → New run';
  if (finished && dailyDay && horde?.commander) {
    const day = dailyDay, run = horde;
    if (dailyFinish?.run !== run) {
      if (boardRun) updateDailyRecord(day, cleared, lost);
      dailyFinish = { run, outcome: !boardRun ? Promise.resolve<DailyOutcome>('practice')
        : flushDailyRecord().then(outcome => outcome ?? 'offline') };
      boardRun = false;
    }
    const { outcome } = dailyFinish;
    void showDailyBoard(day, outcome);
    void outcome.then(result => {
      if (dailyFinish?.run === run && hordeCamp.dataset.screen === 'final' && day === dailyKey())
        retry.textContent = 'Rally again → Practice run';
    });
  } else hideBoard();
  hordeMarshalNote.hidden = true;
  const newBest = cleared > bestHordeScore, won = cleared >= HORDE_FINAL_WAVE;
  bestHordeScore = Math.max(bestHordeScore, cleared);
  hordeCamp.dataset.screen = finished ? 'final' : 'defeat';
  document.getElementById('horde-title')!.textContent = !finished ? `Wave ${horde?.wave} lost` : won ? 'The horde is broken' : newBest ? 'A new personal best' : 'Your next stand awaits';
  document.getElementById('horde-summary')!.textContent = !finished
    ? 'Your army at the start of this wave is saved. Retry the wave, or save and return later.'
    : won
    ? `All ${HORDE_FINAL_WAVE} waves cleared. The enemy's last and strongest army has fallen.`
    : cleared
    ? 'You held the line. Now take it one wave further.'
    : 'Every commander starts somewhere. Regroup and conquer your first wave.';
  document.getElementById('horde-score')!.textContent = `${cleared}/${HORDE_FINAL_WAVE}`;
  document.getElementById('horde-score-label')!.textContent = `Waves cleared${horde?.commander ? ` · ${commanderTitle(horde)}` : ''}`;
  document.getElementById('horde-best')!.textContent = bestHordeScore >= HORDE_FINAL_WAVE
    ? `Best this session: ${bestHordeScore} · Horde conquered`
    : `Best this session: ${bestHordeScore} · Next target: ${bestHordeScore + 1} cleared`;
  document.getElementById('horde-leave')!.textContent = finished ? 'Main menu' : 'Abandon run';
  presentCamp(retry);
}
document.getElementById('horde-leave')!.onclick = () => {
  if (horde && ['reward', 'route', 'defeat'].includes(hordeCamp.dataset.screen ?? '')
      && !window.confirm('End this Horde run? Its autosave will be deleted.')) return;
  if (horde && hordeCamp.dataset.screen === 'defeat') { showHordeFinal(horde.wave - 1, hordeRunLosses(horde, state)); return; }
  if (horde && hordeCamp.dataset.screen === 'reward') { showHordeFinal(horde.wave); return; }
  // The upgrade already advanced the wave counter.
  if (horde && hordeCamp.dataset.screen === 'route') { showHordeFinal(horde.wave - 1); return; }
  hordeCamp.close(); horde = null; dailyDay = null; boardRun = false;
  state = createInitialState(); lastEvent = null;
  clearSelection(); draw();
};

const campaignDialog = document.getElementById('campaign') as HTMLDialogElement;
campaignDialog.addEventListener('cancel', event => event.preventDefault());
const campaignButton = document.getElementById('start-campaign') as HTMLButtonElement;
let savedCampaign = loadCampaignSave();
/** Short lines about the last victory, kept with the save. */
let campaignReport: string[] = [];
/** Horde and campaign screens are modal: the battlefield ignores input while one is open. */
function modeDialogOpen() { return hordeCamp.open || campaignDialog.open; }
function checkpointCampaign() {
  if (!campaign) return;
  savedCampaign = { version: 1, run: campaign, difficulty: opponent, report: campaignReport };
  campaignSaved = writeCampaignSave(savedCampaign);
}
/** Opening the map only previews a new campaign; it is saved once the first march begins or on restart. */
function newCampaign(save = true) {
  campaign = startCampaign(); campaignReport = [];
  opponent = settings.difficulty;
  if (save) checkpointCampaign();
}
function openCampaign() {
  leaveOnline();
  horde = null; dailyDay = null; boardRun = false; solo = true; onlineMode = false; rankedMode = false; choosingMap = false;
  if (savedCampaign) {
    campaign = savedCampaign.run; campaignReport = savedCampaign.report;
    opponent = savedCampaign.difficulty;
  } else newCampaign(false);
  showCampaignMap(campaignComplete(campaign!) ? 'complete' : 'map');
  draw();
}
function leaveCampaign() {
  if (activeAnimation || computerRunning) return;
  if (!campaignSaved && !window.confirm('Autosave is unavailable. Leave anyway? This campaign may be lost when you close the game.')) return;
  campaignDialog.close(); campaign = null;
  state = createInitialState(); lastEvent = null; clearSelection(); draw();
}
const TROOPS = { infantry: 'musketeers', cavalry: 'cavalry', artillery: 'guns' } as const;
const TROOP = { infantry: 'musketeers', cavalry: 'cavalry', artillery: 'gun' } as const;
function enemySummary(battle: CampaignBattle): string {
  const types = (['infantry', 'cavalry', 'artillery'] as const).map(type => [type, battle.enemy.filter(u => u.type === type).length] as const)
    .filter(([, count]) => count).map(([type, count]) => `${count} ${count === 1 ? TROOP[type] : TROOPS[type]}`).join(', ');
  const elites = battle.enemy.filter(u => (u.xp ?? 0) >= 6).length;
  return `${types}${elites ? ` · ${elites} Elite` : ''}`;
}
function campaignReward(battle: CampaignBattle): string {
  if (battle === CAMPAIGN_BATTLES.at(-1)) return 'Victory in the war';
  const joining = (['infantry', 'cavalry', 'artillery'] as const).map(type => [type, battle.reinforcements.filter(t => t === type).length] as const)
    .filter(([, count]) => count).map(([type, count]) => `+${count} ${count === 1 ? TROOP[type] : TROOPS[type]}`);
  return [...joining, `+${battle.experience} XP`].join(' · ');
}
/** The campaign map: battles won, the next one in full, and those still ahead. */
function showCampaignMap(screen: 'map' | 'defeat' | 'complete', report = campaignReport) {
  if (!campaign) return;
  const run = campaign, current = currentCampaignBattle(run);
  campaignDialog.dataset.screen = screen;
  document.getElementById('campaign-kicker')!.textContent = `Campaign · ${CAMPAIGN_TITLE}`;
  document.getElementById('campaign-title')!.textContent = !current ? 'The war is won'
    : `Battle ${run.battle + 1} of ${CAMPAIGN_BATTLES.length}${screen === 'defeat' ? ' lost' : ''}`;
  document.getElementById('campaign-summary')!.textContent = !current ? `All ${CAMPAIGN_BATTLES.length} battles won · ${campaignArmySummary(run)}`
    : screen === 'defeat' ? 'Your army is restored to how it marched in. Try again.' : `Your army: ${campaignArmySummary(run)}`;
  const reportLine = document.getElementById('campaign-report')!;
  reportLine.hidden = !report.length;
  reportLine.textContent = report.join('\n');
  document.getElementById('campaign-battles')!.replaceChildren(...CAMPAIGN_BATTLES.map((battle, i) => {
    const item = document.createElement('li');
    item.className = i < run.battle ? 'done' : i === run.battle ? 'current' : 'locked';
    const step = document.createElement('span'); step.className = 'step'; step.textContent = i < run.battle ? '✓' : String(i + 1);
    const name = document.createElement('span'); name.className = 'name'; name.textContent = battle.title;
    item.append(step, name);
    if (battle === current) {
      const detail = document.createElement('div'); detail.className = 'detail';
      const story = document.createElement('p'); story.textContent = battle.story;
      const row = document.createElement('div'); row.className = 'detail-row';
      const facts = document.createElement('dl');
      const fact = (label: string, text: string) => {
        const term = document.createElement('dt'), value = document.createElement('dd');
        term.textContent = label; value.textContent = text; facts.append(term, value);
      };
      fact('Goal', campaignObjective(battle));
      fact('Enemy', enemySummary(battle));
      fact('Ground', terrainSummary(battle));
      fact('Reward', campaignReward(battle));
      row.append(terrainSketch(battle), facts);
      detail.append(story, row);
      item.append(detail);
    }
    return item;
  }));
  const march = document.getElementById('campaign-march')!;
  march.textContent = !current ? 'New campaign' : screen === 'defeat' ? 'Retry battle →' : 'March to battle →';
  document.getElementById('campaign-restart')!.hidden = !current;
  if (!campaignDialog.open) campaignDialog.showModal();
  campaignDialog.scrollTop = 0;
  march.focus({ preventScroll: true });
}
function showCampaignResult() {
  if (!campaign) return;
  waveSettled = true;
  const before = campaign, battle = currentCampaignBattle(before);
  if (!battle) return;
  if (state.winner !== 1) { showCampaignMap('defeat', [victoryReason(state)]); return; }
  campaign = completeCampaignBattle(before, state);
  const lost = campaign.lost - before.lost;
  const promoted = campaignRanks(campaign.army.filter(unit => {
    const previous = before.army.find(u => u.id === unit.id);
    return previous && troopRank(previous) !== troopRank(unit);
  }));
  const joined = campaignReward(battle).split(' · ').filter(part => !part.endsWith('XP'));
  const gains = [...promoted ? [`Promoted: ${promoted}`] : [], ...joined.length && !campaignComplete(campaign) ? [`Joined: ${joined.join(', ')}`] : []];
  campaignReport = [`Victory at ${battle.title} · ${lost ? `${lost} regiment${lost === 1 ? '' : 's'} lost` : 'no losses'}`, ...gains.length ? [gains.join(' · ')] : []];
  checkpointCampaign();
  showCampaignMap(campaignComplete(campaign) ? 'complete' : 'map');
}
campaignButton.onclick = openCampaign;
document.getElementById('campaign-march')!.onclick = () => {
  if (!campaign || !campaignDialog.open) return;
  if (campaignComplete(campaign)) { newCampaign(); showCampaignMap('map'); draw(); return; }
  checkpointCampaign();
  campaignDialog.close();
  startBattle(createCampaignBattle(campaign));
  draw();
};
document.getElementById('campaign-exit')!.onclick = leaveCampaign;
document.getElementById('campaign-restart')!.onclick = () => {
  if (!campaign || !window.confirm('Restart the campaign? Your army and progress will be lost.')) return;
  newCampaign(); showCampaignMap('map'); draw();
};
// --- Online matches ---
// Declared before any online code can run, since leaving a ranked battle refreshes its count.
const rankedMenu = setupRankedMenu(id => joinOnline(id, true), matchmakeRanked);
// The durable log is the source of truth: deployment commitments, then one row per turn. This screen
// plays its own seat; the opponent's turns are replayed through the command authority and animated
// like the computer's.
interface OnlineSession {
  id: string;
  seat: Player;
  match: MatchRecord;
  phase: 'connecting' | 'waiting' | 'deploying' | 'committed' | 'battle' | 'over';
  /** Turns already reflected in `state`. */
  applied: number;
  /** recording.commandCount when this seat's current turn began. */
  turnStart: number;
  /** Our finished turn, until the server confirms it. */
  pending: { index: number; turn: TurnRecord } | null;
  busy: boolean;
  /** Ready was pressed and the commitment is in flight; snapshots must not reopen deployment. */
  sealing: boolean;
  revealing: boolean;
  latest: MatchSnapshot | null;
  error: string | null;
  stop: () => void;
  ranked: RankedViewState;
}
let online: OnlineSession | null = null;
/** The referee runs other rules than this copy of the game (see RULES_VERSION): usually this copy is stale. */
const OTHER_VERSION = 'Your version of the game doesn’t match the server’s. Reload the page or update the app to continue this battle.';
const inviteButton = document.getElementById('online-invite') as HTMLButtonElement;
const onlineDialog = document.getElementById('online-dialog') as HTMLDialogElement;
const stopSearchButton = document.getElementById('online-cancel') as HTMLButtonElement;

function showOnlineDialog(title: string, text: string, link?: string) {
  document.getElementById('online-title')!.textContent = title;
  document.getElementById('online-text')!.textContent = text;
  document.getElementById('online-link-row')!.hidden = !link;
  (document.getElementById('online-link') as HTMLInputElement).value = link ?? '';
  document.getElementById('online-share')!.hidden = !link || !navigator.share;
  stopSearchButton.hidden = true;
  if (!onlineDialog.open) onlineDialog.showModal();
  document.getElementById('online-title')!.focus({ preventScroll: true });
}
function showInvite() {
  if (!online) return;
  if (online.match.matchmaking) {
    showOnlineDialog('Searching for an opponent',
      'Waiting for a random opponent. If no player joins within a minute or two, an AI commander takes their place. You command Blue and move first. Arrange your army meanwhile, or close the game and come back from Ranked.');
    stopSearchButton.textContent = 'Stop searching';
    stopSearchButton.hidden = false;
    return;
  }
  // An unjoined ranked invite from before invites were withdrawn: nobody can join it any more.
  if (online.match.ranked) {
    showOnlineDialog('Invite withdrawn', 'Ranked battles are now only against random opponents, so nobody can join this invite. Cancel it, then tap Find random opponent in Ranked.');
    stopSearchButton.textContent = 'Cancel invite';
    stopSearchButton.hidden = false;
    return;
  }
  showOnlineDialog('Invite your opponent', 'Send this link to a friend. They command Red; you command Blue and move first. Arrange your army meanwhile — both formations stay sealed until each side is ready.', matchShareUrl(online.id));
}
inviteButton.onclick = showInvite;
const leaveButton = document.getElementById('online-leave') as HTMLButtonElement;
leaveButton.onclick = () => {
  if (!online || !window.confirm('Leave this battle? It stays open, and you can return with the same link.')) return;
  exitOnline();
};
function exitOnline() {
  leaveOnline();
  state = createInitialState();
  activeAnimation = null; lastEvent = null;
  clearSelection(); draw();
}
// Withdraws a waiting matchmaking battle or a legacy ranked invite. The server refuses once someone has joined, so this can
// never become a rated resignation; a battle joined meanwhile simply carries on.
stopSearchButton.onclick = async () => {
  const session = online;
  if (!session || stopSearchButton.disabled) return;
  stopSearchButton.disabled = true;
  let status: MatchStatus;
  try { status = (await rankedRequest<{ match: { status: MatchStatus } }>('cancel', { id: session.id })).match.status; }
  catch (error) { showOnlineDialog('Could not stop searching', error instanceof Error ? error.message : 'Try again.'); return; }
  finally { stopSearchButton.disabled = false; }
  if (online !== session) return;
  onlineDialog.close();
  if (status === 'abandoned') exitOnline();
};
document.getElementById('online-close')!.onclick = () => onlineDialog.close();
document.getElementById('online-copy')!.onclick = async () => {
  const input = document.getElementById('online-link') as HTMLInputElement;
  try { await navigator.clipboard.writeText(input.value); document.getElementById('online-copy')!.textContent = 'Copied'; }
  catch { input.select(); }
};
document.getElementById('online-share')!.onclick = () => {
  void navigator.share?.({ title: 'Imperial Battleground', text: 'Join my battle!', url: (document.getElementById('online-link') as HTMLInputElement).value }).catch(() => {});
};

function onlineWaitFeedback(): Feedback | null {
  if (!online) return null;
  if (online.pending) return { title: 'Sending orders…', summary: 'Your turn is being saved.', reasons: [], tags: ['Online'] };
  if (state.phase === 'game-over') return null;
  const enemy = armyName(online.seat === 1 ? 2 : 1);
  if (online.error) return { title: 'Connection problem', summary: online.error, reasons: [online.error], tags: ['Online', 'Retrying'] };
  if (online.phase === 'connecting') return { title: 'Joining battle…', summary: 'Connecting to the battlefield.', reasons: [], tags: ['Online'] };
  if (online.phase === 'committed') return { title: 'Formation sealed', summary: `Waiting for the ${enemy.toLowerCase()} to finish deploying. You can close the game and return with the same link.`, reasons: ['Both formations are revealed together, so neither side can react to the other.'], tags: ['Online', 'Waiting for opponent'] };
  if (online.phase === 'battle' && state.phase === 'playing' && state.currentPlayer !== online.seat) {
    return { title: `${enemy} · planning`, summary: 'Your opponent is planning their turn. You can close the game; it resumes from the same link.', reasons: [], tags: ['Online', 'Enemy turn'] };
  }
  return null;
}

function setOnlineError(message: string | null) {
  if (!online || online.error === message) return;
  online.error = message;
  if (!activeAnimation) computeSquarePreviews();
  draw();
}

async function hostOnline(scenario: number) {
  showOnlineDialog('Raising the battle…', 'Creating an online battle.');
  const initial = createDeploymentState(SCENARIOS[scenario]!);
  let match: MatchRecord | null;
  try { match = await createMatch(scenario, initial); }
  catch (error) { showOnlineDialog('Could not create the battle', error instanceof Error ? error.message : 'Try again.'); return; }
  if (!match) { showOnlineDialog('Could not create the battle', 'Online play is unavailable right now. Check your connection and try again.'); return; }
  enterOnline(match, 1);
  showInvite();
}

/** Ranked random matchmaking: joins a waiting player's battle, or opens one that waits for the next searcher. */
async function matchmakeRanked() {
  showOnlineDialog('Finding an opponent…', 'Looking for a commander who is waiting for a ranked battle.');
  let id: string;
  try { id = (await rankedRequest<{ match: { id: string } }>('matchmake')).match.id; }
  catch (error) { showOnlineDialog('Could not find an opponent', error instanceof Error ? error.message : 'Try again.'); return; }
  await joinOnline(id, true);
  if (online?.id === id && !online.match.guestPlayer) showInvite();
}

async function joinOnline(id: string, ranked = false) {
  showOnlineDialog('Joining battle…', 'Connecting to the battlefield.');
  let result: Awaited<ReturnType<typeof openMatch>>;
  try { result = await openMatch(id, ranked); }
  catch (error) { showOnlineDialog('Could not join', error instanceof Error ? error.message : 'Try again.'); return; }
  if ('error' in result) { setMatchInUrl(null); showOnlineDialog('Could not join', result.error); return; }
  // Checked first: other rules may also mean other scenario armies. The referee voids such ranked battles.
  const mismatch = rulesMismatch(result.match.initialState.rules ?? 1);
  if (mismatch) { setMatchInUrl(null); showOnlineDialog('Battle can’t be continued', mismatch); return; }
  if (!isFairInitialState(result.match.initialState, result.match.scenario)) {
    setMatchInUrl(null); showOnlineDialog('Could not join', 'This battle’s armies do not match its scenario.'); return;
  }
  onlineDialog.close();
  enterOnline(result.match, result.seat);
}

function enterOnline(match: MatchRecord, seat: Player) {
  leaveOnline();
  // A join that completes behind a Horde or campaign screen must not leave it blocking the battle.
  hordeCamp.close(); campaignDialog.close();
  horde = null; campaign = null; solo = false; onlineMode = true; rankedMode = match.ranked;
  setMatchInUrl(match.id, match.ranked);
  online = { id: match.id, seat, match, phase: 'connecting', applied: 0, turnStart: 0, pending: null, busy: false, sealing: false, revealing: false, latest: null, error: null, stop: () => {},
    ranked: emptyRankedView() };
  startBattle({ ...match.initialState, currentPlayer: seat });
  const session = online;
  session.stop = watchMatch(match.id, snapshot => { if (online === session) onSnapshot(snapshot); }, match.ranked, () => {
    if (online !== session) return;
    leaveOnline(); state = createInitialState(); activeAnimation = null; lastEvent = null;
    clearSelection(); draw();
    showOnlineDialog('Battle no longer available', 'This ranked battle was removed or your account no longer has access. Open Ranked to check your rating and remaining battles.');
  });
  draw();
}

function leaveOnline() {
  if (!online) return;
  online.stop();
  if (online.match.ranked) void rankedMenu.check();
  if (online.phase === 'over' || ['host_won', 'guest_won', 'abandoned'].includes(online.match.status)) forgetFormation(online.id);
  online = null;
  setMatchInUrl(null);
  inviteButton.hidden = true;
  leaveButton.hidden = true;
}

/** Reconcile local play with the durable log. Runs on every Realtime change and poll. */
function onSnapshot(snapshot: MatchSnapshot) {
  const session = online!;
  session.latest = snapshot;
  session.match = snapshot.match;
  void loadRankedView(session);
  if (session.busy) return; // playOnlineTurns re-checks the latest snapshot when it finishes
  if (applyMatchStatus(session, snapshot)) return;

  if (session.phase !== 'battle' && session.phase !== 'over') { void syncDeployment(snapshot); return; }
  if (session.pending) { flushOnlineTurn(); return; }
  if (snapshot.turns.length > session.applied) void playOnlineTurns();
}

/** End the battle when the server says it is over but the turn log doesn't: a resignation or a
 *  timeout. Results reached by a logged turn are left to the replay. */
function applyMatchStatus(session: OnlineSession, snapshot: MatchSnapshot): boolean {
  const status = snapshot.match.status;
  if (status !== 'abandoned' && !statusWinner(status)) return false;
  const winner = statusWinner(status);
  if (snapshot.turns.length > session.applied) return false;
  if (state.phase === 'game-over' && (!session.match.ranked || state.winner === winner)) return false; // an abandoned battle has no winner
  state = { ...state, phase: 'game-over', winner };
  session.phase = 'over';
  lastEvent = null; clearSelection(); computeSquarePreviews();
  if (!winner) showOnlineDialog('Battle abandoned', 'This battle ended without a result: it was left idle too long, or ended by a game update.');
  else {
    showOnlineDialog(winner === session.seat ? 'Battle won' : 'Battle lost', '');
    showResultText(session, winner);
  }
  draw();
  return true;
}

/** The resignation/timeout dialog text. Ranked battles name the exact outcome once it is rated. */
function showResultText(session: OnlineSession, winner: Player) {
  const { match, ranked } = session;
  let text = `${armyName(winner)} wins by resignation or timeout.`;
  if (ranked.view?.result) text = `${rankedBattleNote(ranked.view).text}.`;
  else if (match.ranked) text += !rankedViewSettled(ranked, match) ? ' Updating your Elo…' : ' Open Ranked from the menu to see your new rating.';
  ranked.resultText = text;
  document.getElementById('online-text')!.textContent = text;
}

/** Fetch who this ranked battle is against and what it is worth; see ranked-view.ts for the retries. */
function loadRankedView(session: OnlineSession) {
  return loadRankedViewState(session.ranked, {
    match: () => session.match,
    active: () => online === session,
    fetch: async () => (await rankedRequest<{ battle: RankedBattleView }>('match', { id: session.id })).battle,
    schedule: (run, delayMs) => { setTimeout(run, delayMs); },
    changed: () => {
      // Only touch the dialog while it still shows this battle's result, not a later join or invite.
      const text = document.getElementById('online-text')!;
      const winner = statusWinner(session.match.status);
      if (onlineDialog.open && winner && session.ranked.resultText !== null && text.textContent === session.ranked.resultText) showResultText(session, winner);
      draw();
    },
  });
}

/** Replace local play with the logged battle after its first `turnCount` turns. Throws on a
 *  tampered log; returns false if the snapshot predates both reveals. */
function rebuildFromLog(session: OnlineSession, snapshot: MatchSnapshot, turnCount: number): boolean {
  const { match, deployments, turns } = snapshot;
  const blue = deployments.find(d => d.seat === 1)?.formation, red = deployments.find(d => d.seat === 2)?.formation;
  if (!blue || !red) return false;
  startBattle(reconstructBattle(match.initialState, blue, red, turns.slice(0, turnCount)));
  session.applied = turnCount;
  session.turnStart = recording.commandCount;
  return true;
}

/** Results are written only by the side they go against (see ib_matches_guard): a winner's
 *  claim would be indistinguishable from a concession on the other screen. */
function confirmResult(session: OnlineSession) {
  if (state.phase !== 'game-over' || !state.winner) return;
  session.phase = 'over';
  if (!session.match.ranked && state.winner !== session.seat) void settleMatch(session, winnerStatus(state.winner));
}

/** Keep trying through an outage until the server has the result or this session is left. */
async function settleMatch(session: OnlineSession, status: MatchStatus) {
  while (online === session && !await finishMatch(session.id, status)) {
    await new Promise(resolve => setTimeout(resolve, 5000));
  }
}

/** After a reload the sealed formation lives only in this device's storage; put it back on the board. */
function showSealedFormation(session: OnlineSession) {
  const secret = storedFormation(session.id, session.match.ranked ? session.seat : undefined);
  if (!secret) return; // sealed on another device: the board stays empty until both reveal
  try { state = placeFormation(state, session.seat, secret.formation); }
  catch (error) { console.warn('Stored formation does not fit this battle', error); }
}

async function syncDeployment(snapshot: MatchSnapshot) {
  const session = online!;
  const mine = snapshot.deployments.find(d => d.seat === session.seat);
  const theirs = snapshot.deployments.find(d => d.seat !== session.seat);
  const previous = session.phase;
  if (!snapshot.match.guestPlayer) session.phase = 'waiting';
  else if (!mine) { if (!session.sealing) session.phase = 'deploying'; }
  else session.phase = 'committed';
  if (previous === 'connecting' && session.phase === 'committed') showSealedFormation(session);
  if (previous === 'waiting' && session.phase !== 'waiting') {
    battleSound.cue('turn');
    if (onlineDialog.open) onlineDialog.close();
  }
  if (mine && theirs && !mine.formation && !session.revealing) {
    session.revealing = true;
    let revealed = false;
    try { revealed = await revealDeployment(session.id, session.seat, session.match.ranked); }
    // An app on another version stays blocked (revealing) rather than resending on every snapshot.
    catch (error) {
      if (!(error instanceof RankedError && error.outdated)) session.revealing = false;
      setOnlineError(error instanceof RankedError ? error.message : 'Could not reveal your formation. Retrying…'); return;
    }
    if (!revealed) {
      setOnlineError(storedFormation(session.id, session.match.ranked ? session.seat : undefined) ? 'Could not reveal your formation. Retrying…'
        : 'Your sealed formation was lost from this device, so it cannot be revealed. Open the battle on the device you deployed from.');
    }
    session.revealing = false;
    return; // the reveal itself triggers the next snapshot
  }
  if (mine?.formation && theirs?.formation) {
    if (!theirs.salt || !await verifyFormation(theirs.formation, theirs.salt, theirs.commitHash)) {
      setOnlineError('Your opponent’s formation does not match their sealed commitment.'); return;
    }
    // Phase may have moved on while we awaited: a concurrent sync already started the battle.
    if (online !== session || ['battle', 'over'].includes(session.phase as string)) return;
    const [blue, red] = session.seat === 1 ? [mine, theirs] : [theirs, mine];
    try {
      const initial = snapshot.match.initialState;
      startBattle(reconstructBattle(initial, blue.formation, red.formation, snapshot.turns));
      openingState = battleStart(initial, blue.formation, red.formation);
    } catch (error) { setOnlineError(`This battle’s record is inconsistent (${String(error)}).`); return; }
    session.phase = 'battle';
    session.applied = snapshot.turns.length;
    session.turnStart = recording.commandCount;
    if (state.phase === 'game-over') session.phase = 'over';
    battleSound.cue('turn');
    if (applyMatchStatus(session, snapshot)) return;
  }
  if (session.phase !== previous || session.phase === 'battle') { clearSelection(); computeSquarePreviews(); draw(); }
}

async function sealFormation() {
  const session = online!;
  if (!session.match.guestPlayer) {
    setFeedback({ title: 'Waiting for your opponent', summary: session.match.matchmaking
      ? 'Nobody has been paired with you yet. Press Ready once your opponent arrives.'
      : 'Nobody has joined yet. Send the invite link, then press Ready once they arrive.', reasons: [], tags: ['Online'] }, 'pin');
    showInvite(); return;
  }
  battleSound.cue('ready');
  clearSelection();
  session.phase = 'committed';
  session.sealing = true;
  computeSquarePreviews(); draw();
  let sealed = false, problem = 'Check your connection and press Ready again.';
  try { sealed = await commitDeployment(session.id, session.seat, extractFormation(state, session.seat), session.match.ranked); }
  catch (error) { if (error instanceof RankedError) problem = error.message; }
  session.sealing = false;
  if (!sealed) {
    session.phase = 'deploying';
    computeSquarePreviews();
    setFeedback({ title: 'Could not seal your formation', summary: problem, reasons: [], tags: ['Online'] }, 'pin');
    draw();
  }
}

/** Queue our finished turn (ended, or won mid-turn) and send it. */
function sendOnlineTurn() {
  const session = online;
  if (!session || session.phase !== 'battle' || session.pending) return;
  if (recordingFailed) { setOnlineError('Your orders could not be recorded, so this turn cannot be sent. Reload to resume from the last saved turn.'); return; }
  const commands = turnCommands(recording.commandsFrom(session.turnStart));
  if (!commands.length) return;
  session.pending = { index: session.applied, turn: { seat: session.seat, commands, fingerprint: stateFingerprint(state) } };
  flushOnlineTurn();
}

let flushing = false;
async function flushOnlineTurn() {
  const session = online;
  if (!session?.pending || flushing) return;
  flushing = true;
  const { index, turn } = session.pending;
  const result = await submitTurn(session.id, index, turn, session.match.ranked);
  flushing = false;
  if (online !== session) return;
  if (result === 'retry') { setOnlineError('Could not send your orders. Retrying…'); setTimeout(() => void flushOnlineTurn(), 5000); return; }
  session.pending = null;
  if (result === 'outdated') { setOnlineError(OTHER_VERSION); return; }
  if (result === 'rejected') {
    // Another tab took this turn, or the battle ended meanwhile: fall back to the durable log.
    const latest = session.latest;
    try {
      if (!latest || session.busy || !rebuildFromLog(session, latest, Math.min(index, latest.turns.length))) return;
    } catch (error) { setOnlineError(`This battle’s record is inconsistent (${String(error)}).`); return; }
    setOnlineError('The server did not accept your turn, so the battle was reloaded from its record.');
    onSnapshot(latest);
    return;
  }
  session.applied = index + 1;
  session.turnStart = recording.commandCount;
  confirmResult(session);
  setOnlineError(null);
  if (session.latest && session.latest.turns.length > session.applied) { void playOnlineTurns(); return; }
  if (!activeAnimation) computeSquarePreviews();
  draw();
}

/** Animate every logged turn we have not shown yet. */
async function playOnlineTurns() {
  const session = online!;
  session.busy = true;
  try {
    // Nothing is replayed onto a finished battle (e.g. we resigned while their turn was in flight).
    while (online === session && session.latest && session.applied < session.latest.turns.length && state.phase !== 'game-over') {
      const turn = session.latest.turns[session.applied]!;
      if (turn.seat === session.seat) {
        // Our own turn from another device or tab: rebuild without animation.
        rebuildFromLog(session, session.latest, session.applied + 1);
        continue;
      }
      const { steps } = applyTurn(state, turn); // validates the whole turn before showing any of it
      for (const step of steps) {
        if (step.after.phase === 'handoff') {
          state = recordedHandoff(recordedEndTurn(state));
          battleSound.cue('turn');
          continue;
        }
        beginAnimation(state, step.after, step.attack);
        draw();
        await animationEnd();
      }
      if (stateFingerprint(state) !== turn.fingerprint) throw new Error('Replayed turn diverged');
      session.applied++;
      session.turnStart = recording.commandCount;
      confirmResult(session);
    }
    if (online === session && session.latest) applyMatchStatus(session, session.latest);
    setOnlineError(null);
  } catch (error) {
    setOnlineError(`Your opponent’s orders could not be verified (${String(error)}).`);
  } finally {
    session.busy = false;
    if (online === session) { lastEvent = null; clearSelection(); computeSquarePreviews(); draw(); }
  }
}

/** Tapping reserve troops builds a selection to deploy together; tapping one again drops it. */
function toggleReserveSelection(index: number) {
  const unit = sortedReserve(state, state.currentPlayer)[index];
  const kept = deployMode ? selectedUnitIds : [];
  const ids = !unit ? [] : kept.includes(unit.id) ? kept.filter(id => id !== unit.id) : [...kept, unit.id];
  clearSelection();
  selectedUnitIds = ids;
  deployMode = ids.length > 0;
}
function finishAction() {
  const winner = checkWinCondition(state);
  if (winner) state = { ...state, phase: 'game-over', winner };
}
function animateDeployment(after: GameState) {
  const before = state;
  state = after;
  clearSelection();
  if (after === before) return;
  // Setup remains private and never creates combat events, undo entries, or victory checks.
  activeAnimation = { before: deploymentView(before), after: deploymentView(after),
    startedAt: performance.now(), duration: MOVE_DURATION / playbackSpeed };
  battleSound.battle(activeAnimation, isFlipped());
  startAnimLoop();
}
function beginAnimation(before: GameState, after: GameState, attack?: AttackResult) {
  document.body.classList.remove('commands-open');
  commandToggle.setAttribute('aria-expanded', 'false');
  const remote = online ? before.currentPlayer !== online.seat : solo && before.currentPlayer === 2;
  if (attack || remote) maneuverHistory = [];
  else maneuverHistory.push(before);
  if (tutorial && attack) tutorial.attacks.push(attack);
  if (attack) {
    const highlight = assaultHighlight(before, attack);
    if (!strongestAssault || highlight.damage > strongestAssault.damage) strongestAssault = highlight;
  }
  const event = battleEvent(before, after, attack);
  const explanation = attack ? assaultFeedback(before, attack.attackerSquares, attack.targetSquare, attack.attackerIds).reasons : [event.details];
  state = { ...after, combatLog: [...before.combatLog, event].slice(-40) };
  lastEvent = { title: event.action, summary: event.details, reasons: [event.details, ...explanation], tags: [`${state.actionPoints} attack order${state.actionPoints === 1 ? '' : 's'} left`] };
  activeAnimation = { before, after: state, attack, startedAt: performance.now(), duration: (attack ? attackDuration(BATTLE_DURATION, settings.quickBattles) : MOVE_DURATION) / playbackSpeed };
  animationPhase = '';
  clearSelection();
  battleSound.battle(activeAnimation, isFlipped());
  finishAction();
  recordTransition(before, state, attack);
  if (online && !remote && state.phase === 'game-over') sendOnlineTurn();
  startAnimLoop();
}
async function runComputer() {
  computerRunning = true;
  try {
    for (let i = 0; i < 40 && !tutorial && state.phase === 'playing' && state.currentPlayer === 2; i++) {
      setFeedback({ title: 'Red army · planning', summary: 'The enemy commander is choosing an action.', reasons: [], tags: [] });
      await new Promise(resolve => setTimeout(resolve, 350 / playbackSpeed));
      if (tutorial) break;
      const before = state;
      // Daily runs share one board, so they always face the Veteran opponent.
      const next = computerStep(state, dailyDay ? 'veteran' : opponent);
      if (!next) break;
      beginAnimation(before, next.state, next.attackResult);
      draw();
      await animationEnd();
    }
    if (state.phase === 'playing' && !tutorial) {
      state = recordedHandoff(recordedEndTurn(state));
      battleSound.cue('turn');
      clearSelection();
      lastEvent = null;
      computeSquarePreviews();
    }
  } finally { computerRunning = false; computeSquarePreviews(); draw(); }
}

/** Concede an online battle. Allowed on the opponent's turn too, so a stalled or unverifiable match
 *  can always be left; not mid-replay or while our turn is sending, which would race the log. */
function resignOnline(session: OnlineSession) {
  if (session.busy || activeAnimation) return;
  if (session.pending) {
    setFeedback({ title: 'Orders still sending', summary: 'Concede once your last turn has been saved.', reasons: [], tags: ['Online'] }, 'pin');
    return;
  }
  if (!window.confirm(session.match.ranked ? 'Concede this ranked battle? This counts as a loss for Elo.' : 'Concede this battle?')) return;
  if (session.match.ranked) { void resignRanked(session); return; }
  state = { ...state, phase: 'game-over', winner: session.seat === 1 ? 2 : 1 };
  session.phase = 'over';
  void settleMatch(session, resignStatus(session.seat));
  clearSelection();
  draw();
}

async function resignRanked(session: OnlineSession) {
  session.busy = true; draw();
  try {
    await finishMatch(session.id, resignStatus(session.seat), true);
    // The next snapshot supplies the actual result if a winning turn raced the concession.
    setOnlineError(null);
  } catch (error) {
    setOnlineError(error instanceof Error ? error.message : 'Could not concede. Try again.');
  } finally {
    session.busy = false;
    if (online === session) { if (session.latest) onSnapshot(session.latest); draw(); }
  }
}

function handleAction(action: GameAction) {
  if (action.type === 'primary') {
    // The main button carries out whatever is lined up, exactly like tapping the tile again.
    const at = plannedTarget ?? plannedMove;
    if (at) handleAction({ type: 'selectGrid', ...at, unitIndex: -1 });
    return;
  }
  if (action.type === 'retreat' && online?.phase === 'battle' && state.phase === 'playing' && !modeDialogOpen()) {
    resignOnline(online); return;
  }
  if (action.type !== 'retreat' && skipAnimation()) return;
  if (inputLocked() || activeAnimation || modeDialogOpen()) return;
  const beforeAction = state;
  if (action.type === 'selectGrid' || action.type === 'selectReserve') battleSound.cue('select');
  else if (action.type === 'tap') battleSound.cue('cancel');
  let resolvedAttack: AttackResult | undefined;
  let feedbackOverride: Feedback | null = null;
  if (state.phase === 'scenario-select') {
    if (choosingMap && action.type === 'tap') {
      const idx = screenToScenario(rc, action.x, action.y, SCENARIOS.length);
      if (idx != null && onlineMode) void hostOnline(idx);
      else if (idx != null) {
        horde = null; campaign = null;
        // Local battles vary the ground; online battles keep the classic field both sides verify.
        startBattle(withTerrain(createDeploymentState(SCENARIOS[idx]!), randomTerrain({ symmetric: true })));
      }
    }
    draw();
    return;
  }

  if (state.phase === 'game-over') {
    // Leaving drops the session, so a winning turn still being sent would never reach the opponent.
    // Once sending has failed, let the player go if they insist: a reload resumes from the log.
    if (online?.pending && (!online.error || !window.confirm('Your last orders have not reached the server yet. Leave anyway?'))) { draw(); return; }
    if (action.type === 'tap' || action.type === 'selectGrid' || action.type === 'selectReserve') {
      if (tutorial) {
        if (tutorial.index !== TUTORIAL.length - 1) startLesson(tutorial.complete ? tutorial.index + 1 : tutorial.index);
        else if (state.winner === 1) showTutorialComplete();
        else exitTutorial();
        return;
      }
      horde = null; campaign = null;
      leaveOnline();
      state = createInitialState();
      activeAnimation = null;
      lastEvent = null;
      clearSelection();
    }
    draw();
    return;
  }

  if (state.phase === 'handoff' || state.phase === 'deployment-handoff') {
    if (action.type === 'tap' || action.type === 'selectGrid' || action.type === 'selectReserve') {
      battleSound.cue('turn');
      state = state.phase === 'deployment-handoff' ? { ...state, phase: 'deployment' } : recordedHandoff(state);
      clearSelection();
      lastEvent = null;
      computeSquarePreviews();
    }
    draw();
    return;
  }

  if (state.phase === 'deployment') {
    if (action.type === 'endTurn') {
      if (!canReadyDeployment(state)) {
        battleSound.cue('invalid');
        setFeedback({ title: 'Place at least one regiment', summary: 'Choose troops from reserve or use Quick formation before pressing Ready.', reasons: [], tags: ['Deployment incomplete'] }, 'pin');
        draw(); return;
      }
      const hold = tutorialHold();
      if (hold) { battleSound.cue('invalid'); setFeedback(heldBack(hold), 'pin'); draw(); return; }
      if (online) { void sealFormation(); draw(); return; }
      battleSound.cue('ready');
      state = readyDeployment(state);
      document.body.classList.remove('commands-open');
      commandToggle.setAttribute('aria-expanded', 'false');
      if (solo && state.phase === 'handoff') state = recordedHandoff(state);
      clearSelection(); lastEvent = null;
    } else if (action.type === 'quickFormation') {
      animateDeployment(quickDeployment(state));
    } else if (action.type === 'retreat') {
      battleSound.cue('cancel');
      state = resetDeployment(state); clearSelection();
    } else if (action.type === 'selectReserve' && action.player === state.currentPlayer) {
      toggleReserveSelection(action.unitIndex);
    } else if (action.type === 'selectGrid') {
      const pos = { col: action.col, row: action.row };
      const unit = getSquare(state, pos)?.units[action.unitIndex];
      if (selectedUnitIds[0] && validMoves.some(p => samePos(p, pos)) && (deployMode || !unit)) {
        animateDeployment(deployMode ? placeDeployments(state, selectedUnitIds, pos) : placeDeployment(state, selectedUnitIds[0], pos));
      } else {
        clearSelection();
        if (unit?.owner === state.currentPlayer) { selectedUnitIds = [unit.id]; selectedSquares = [pos]; }
      }
    } else if (action.type === 'tap') clearSelection();
    if (state.phase === 'deployment' || state.phase === 'playing') computeSquarePreviews();
    draw(); if (needsAnimation()) startAnimLoop();
    return;
  }

  switch (action.type) {
    case 'selectReserve': {
      if (action.player !== state.currentPlayer || !sortedReserve(state, state.currentPlayer)[action.unitIndex]) break;
      toggleReserveSelection(action.unitIndex);
      if (!deployMode) break;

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
      if (deployMode) {
        if (validMoves.some(m => m.col === pos.col && m.row === pos.row)) {
          if (!plannedMove || !samePos(plannedMove, pos)) {
            plannedMove = pos; plannedTarget = null; computeSquarePreviews(); break;
          }
          state = deployUnits(state, selectedUnitIds, pos);
          clearSelection();
          const winner = checkWinCondition(state);
          if (winner) state = { ...state, phase: 'game-over', winner };
          break;
        }
        clearSelection();
        break;
      }

      // Tapping open ground (or the MOVE HERE label) in a valid destination previews the move.
      // Tapping a friendly regiment there selects it, so groups and assaults can still be built
      // across squares; once the move is previewed, a tap anywhere in that square confirms it.
      if (selectedUnitIds.length >= 1 && selectedSquares.length === 1 && validMoves.some(m => samePos(m, pos))) {
        const targetSq = getSquare(state, pos);
        const friendlyUnits = targetSq?.units.filter(u => u.owner === state.currentPlayer) ?? [];
        const tappedExistingUnit = friendlyUnits[action.unitIndex];
        if (!tappedExistingUnit || (plannedMove && samePos(plannedMove, pos))) {
          if (!plannedMove || !samePos(plannedMove, pos)) {
            plannedMove = pos; plannedTarget = null; computeSquarePreviews(); break;
          }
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

      plannedMove = null; movePreview = null;

      // First tap on an enemy targets it; a second tap commits the assault. The selection is never
      // changed for the player: regiments that could join are marked, and ones that cannot are explained.
      const enemy = getSquare(state, pos)?.units.some(u => u.owner !== state.currentPlayer);
      if (enemy && state.actionPoints > 0 && (!plannedTarget || !samePos(plannedTarget, pos))) {
        plannedMove = null; movePreview = null;
        plannedTarget = pos;
        recalcMoves();
        recalcAttacks();
        computeSquarePreviews();
        if (!assaultCandidates.length) {
          const enemyUnits = getSquare(state, pos)?.units ?? [];
          const reasons = state.grid.flat().flatMap(sq => sq.units.filter(u => u.owner === state.currentPlayer).map(u => `${UNIT_NAMES[u.type]} at ${coordinate(sq.position)}: ${attackRestriction(u, sq.position, pos) ?? 'Ready'}`));
          feedbackOverride = { title: `No attackers in range · ${enemyUnits.length} enemy regiments`, summary: 'No ready regiment can reach this target. See details for each regiment’s restriction.', reasons, tags: [] };
        }
        break;
      }
      const hold = enemy && plannedTarget && samePos(plannedTarget, pos) ? tutorialHold() : undefined;
      if (hold) { feedbackOverride = heldBack(hold); break; }
      const assault = enemy && plannedTarget && samePos(plannedTarget, pos) ? planAssault(pos) : null;
      if (enemy && plannedTarget && samePos(plannedTarget, pos) && !assault) {
        feedbackOverride = { title: 'Choose attackers first', summary: 'Tap marked regiments to add them to the assault, then tap the target again.', reasons: [], tags: [] };
        break;
      }
      if (assault?.rides.length) {
        // Cavalry ride first, one formation per animated move; the attack follows the last ride.
        const [first, ...rest] = assault.rides;
        const next = ride(state, first!);
        // Queue the charge only if the ride really moved; a stale queue would fire after an unrelated animation.
        if (next.grid !== state.grid) queuedCharge = { rides: rest, squares: assault.squares, ids: assault.ids, target: pos };
        state = next;
        clearSelection();
        break;
      }
      if (assault) {
        const result = attackSquare(state, assault.squares, pos, assault.ids);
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
          // Deselect this unit; an assault target stays chosen so other attackers can still be picked.
          selectedUnitIds.splice(idx, 1);
          if (selectedUnitIds.length === 0) {
            const target = plannedTarget;
            clearSelection();
            if (target) { plannedTarget = target; recalcAttacks(); }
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
        feedbackOverride = { title: 'No attack orders left', summary: 'End your turn to refill your attack orders. Unused troops can still move.', reasons: ['Movement and reinforcement deployment do not consume attack orders.'], tags: [] };
      } else if (selectedUnitIds.length && selectedSquares.length) {
        const units = selectedSquares.flatMap(p => getSquare(state, p)?.units.filter(u => selectedUnitIds.includes(u.id)) ?? []);
        if (selectedSquares.length > 1) {
          feedbackOverride = { title: 'Move one formation at a time', summary: 'Only regiments on the same tile can move together.', reasons: ['Deselect the other tiles, or cancel and select a single formation. Selecting several tiles is for coordinated assaults.'], tags: [] };
        } else if (units.length > 1 && (units.some(u => u.type === 'artillery') || (getSquare(state, pos)?.units.length ?? 0) + units.length > 3)) {
          const reason = units.some(u => u.type === 'artillery') ? 'Field guns move individually, along the home row.' : 'The formation will not fit: at most three regiments per tile.';
          feedbackOverride = { title: 'Formation cannot move there', summary: reason, reasons: [reason], tags: [] };
        } else if (units[0]) feedbackOverride = blockedMoveFeedback(state, units[0], selectedSquares[0]!, pos);
      } else {
        clearSelection();
      }
      break;
    }

    case 'endTurn': {
      battleSound.cue('turn');
      maneuverHistory = [];
      if (tutorial) {
        // Red holds still in drills, so the turn comes straight back with fresh orders.
        state = passEnemyTurn(state);
        clearSelection(); computeSquarePreviews(); draw();
        return;
      }
      state = recordedEndTurn(state);
      clearSelection();
      if (online) { state = recordedHandoff(state); sendOnlineTurn(); }
      else if (solo) { state = recordedHandoff(state); void runComputer(); }
      break;
    }

    case 'retreat': {
      if (tutorial) { exitTutorial(); return; }
      if (!window.confirm(horde ? 'Concede and abandon this Horde run? Its autosave will be deleted.'
        : campaign ? 'Concede this battle? You can retry it from the campaign map.' : 'Concede this battle?')) break;
      const winner: 1 | 2 = state.currentPlayer === 1 ? 2 : 1;
      state = { ...state, phase: 'game-over', winner };
      recordTransition(beforeAction, state);
      clearSelection();
      if (horde) { waveSettled = true; showHordeFinal(horde.wave - 1, hordeRunLosses(horde, state)); }
      break;
    }

    case 'tap':
      clearSelection();
      break;
  }

  if (state.grid !== beforeAction.grid && state.currentPlayer === beforeAction.currentPlayer) beginAnimation(beforeAction, state, resolvedAttack);
  else if (state.phase === 'playing') finishAction();
  if (!computerRunning && !activeAnimation) computeSquarePreviews();
  if (feedbackOverride) { battleSound.cue('invalid'); setFeedback(feedbackOverride, 'pin'); }
  draw();
  if (needsAnimation()) startAnimLoop();
}

function ride(from: GameState, step: Ride): GameState {
  return step.ids.length === 1 ? moveUnit(from, step.ids[0]!, step.from, step.via) : moveUnits(from, step.ids, step.from, step.via);
}

/** A ride-and-charge order continues after each animated ride: the next ride, then the attack. */
function launchQueuedCharge() {
  const charge = queuedCharge;
  queuedCharge = null;
  if (!charge || state.phase !== 'playing') return;
  const [next, ...rest] = charge.rides;
  if (next) {
    const after = ride(state, next);
    if (after.grid === state.grid) return;
    queuedCharge = { ...charge, rides: rest };
    beginAnimation(state, after);
    return;
  }
  const result = attackSquare(state, charge.squares, charge.target, charge.ids);
  if (result.attackResult.attackerIds.length) beginAnimation(state, result.state, result.attackResult);
}

/** Resolves when the current animation finishes, early if it is skipped. */
const animationWaiters: Array<() => void> = [];
function animationEnd(): Promise<void> {
  const animation = activeAnimation;
  if (!animation) return Promise.resolve();
  return new Promise(resolve => {
    // The timer still settles the wait if the animation is cleared without finishing (e.g. leaving a battle).
    const timer = setTimeout(done, animation.startedAt + animation.duration + 60 - performance.now());
    function done() { clearTimeout(timer); resolve(); }
    animationWaiters.push(done);
  });
}
/** Quick battles: a tap or key jumps the running animation to its end. */
function skipAnimation(): boolean {
  if (!settings.quickBattles || !activeAnimation) return false;
  activeAnimation.startedAt = performance.now() - activeAnimation.duration;
  battleSound.stop();
  // Stopping the sound also cancels a pending victory or defeat cue; the next draw announces it again.
  announcedWinner = null;
  return true;
}
/** The local player has spent every attack order, or no regiment can do anything more. */
/** What the main button does while an attack or move is lined up, if anything. */
function primaryAction(): PrimaryAction | null {
  if (state.phase !== 'playing' || activeAnimation || inputLocked() || modeDialogOpen()) return null;
  // A target nobody can reach leaves the button as END TURN: there is nothing to carry out.
  if (plannedTarget && (assaultCandidates.length || selectedUnitIds.length)) {
    const plan = squarePreviews.get(`${plannedTarget.col},${plannedTarget.row}`);
    const verb = assaultVerb(plan?.pools?.map(p => p.type) ?? []);
    if (state.actionPoints <= 0) return { label: 'NO ATTACK ORDERS LEFT', short: 'NO ORDERS', ready: false };
    if (launchButton.disabled || !plan?.pools?.length) return { label: 'CHOOSE ATTACKERS', short: 'CHOOSE', ready: false };
    return { label: `${verb} · ${plan.healthDamage ?? 0} DAMAGE`, short: verb, ready: true };
  }
  if (plannedMove && movePreview) {
    const label = deployMode ? 'DEPLOY HERE' : 'MOVE HERE';
    return { label: `${label}  →`, short: deployMode ? 'DEPLOY' : 'MOVE', ready: true };
  }
  return null;
}
function endTurnSuggested(): boolean {
  if (state.phase !== 'playing' || activeAnimation || inputLocked() || modeDialogOpen()) return false;
  return state.actionPoints <= 0 || !regimentEntries().some(entry => availableOrders(entry).length);
}
let autoEnd: { timer: ReturnType<typeof setTimeout>; state: GameState } | null = null;
/** Auto end turn: once nothing is left to order, end the turn after a short pause; any new order or undo restarts it. */
function scheduleAutoEnd() {
  // Drills teach ending the turn by hand, so auto end turn waits for real battles.
  const idle = settings.autoEndTurn && !tutorial && endTurnSuggested() && !regimentEntries().some(entry => availableOrders(entry).length);
  if (idle && autoEnd?.state === state) return;
  if (autoEnd) { clearTimeout(autoEnd.timer); autoEnd = null; }
  if (!idle) return;
  const waiting = state;
  autoEnd = { state: waiting, timer: setTimeout(() => {
    autoEnd = null;
    if (state !== waiting) return;
    // A dialog closing does not redraw, so wait it out here rather than dropping the countdown.
    if (document.querySelector('dialog[open]')) { scheduleAutoEnd(); return; }
    if (endTurnSuggested()) { handleAction({ type: 'endTurn' }); draw(); }
  }, AUTO_END_DELAY) };
}

function animationProgress(): number {
  return activeAnimation ? Math.min(1, (performance.now() - activeAnimation.startedAt) / activeAnimation.duration) : 0;
}

// --- Animation loop ---
// Runs only when something is animating (selection glow, attack anim, handoff/gameover effects)
let animLoopRunning = false;

function needsAnimation(): boolean {
  if (activeAnimation) return true;
  if (endTurnSuggested()) return true;
  if (selectedUnitIds.length > 0) return true;
  if (validMoves.length > 0 || validAttacks.length > 0) return true;
  if (state.phase === 'handoff' || state.phase === 'deployment-handoff') return true;
  if (state.phase === 'game-over') return true;
  if (tutorial) return true; // The coach's markers pulse.
  return false;
}

// Highlights and banners only pulse gently, so idle redraws are throttled to save battery.
const IDLE_FRAME_MS = 1000 / 20;
let lastIdleFrame = 0;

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
    for (const resolve of animationWaiters.splice(0)) resolve();
    launchQueuedCharge();
    computeSquarePreviews();
    draw();
  } else if (activeAnimation || timestamp - lastIdleFrame >= IDLE_FRAME_MS - 2) {
    lastIdleFrame = timestamp;
    draw(false);
  }

  if (needsAnimation()) {
    requestAnimationFrame(animTick);
  } else {
    animLoopRunning = false;
  }
}

function draw(syncControls = true) {
  if (state.phase === 'game-over' && state.winner && !announcedWinner) {
    announcedWinner = state.winner;
    const local = localArmy();
    battleSound.cue(local && state.winner !== local ? 'defeat' : 'victory',
      activeAnimation ? Math.max(0, (activeAnimation.startedAt + activeAnimation.duration - performance.now()) / 1000) : 0);
  }
  // Animation frames repaint canvas and phase feedback without rewriting the control panel.
  if (syncControls) {
    if (rc.deployment !== (state.phase === 'deployment')) rc = createRenderContext(canvas, state.phase === 'deployment');
    document.body.classList.toggle('deploying', state.phase === 'deployment');
    document.body.classList.toggle('choosing', state.phase === 'scenario-select');
    if (state.phase !== 'scenario-select') canvas.style.cursor = 'default';
    const choosingMode = state.phase === 'scenario-select' && !choosingMap;
    document.body.classList.toggle('choosing-modes', choosingMode);
    playMenu.hidden = !choosingMode;
    hordeButton.querySelector('strong')!.textContent = savedHorde ? `Continue Horde · Wave ${savedHorde.run.wave}` : 'Play Horde';
    document.querySelector('#start-daily strong')!.textContent = savedDaily ? `Continue Daily · ${savedDaily.dailyDay}` : 'Daily March';
    hordeButton.querySelector('.mode-text > span')!.textContent = savedHorde
      ? (savedHorde.stage === 'battle' ? 'Autosaved · restart from the beginning of this wave' : 'Autosaved · continue choosing your next upgrade or battle')
      : 'Survive 10 escalating waves · upgrade your army after every victory';
    const next = savedCampaign && currentCampaignBattle(savedCampaign.run);
    campaignButton.querySelector('strong')!.textContent = !savedCampaign ? 'Campaign'
      : next ? `Continue Campaign · ${savedCampaign.run.battle + 1}/${CAMPAIGN_BATTLES.length}` : 'Campaign won';
    campaignButton.querySelector('.mode-text > span')!.textContent = next ? `Autosaved · next: ${next.title}`
      : savedCampaign ? 'Play the five battles again' : `${CAMPAIGN_BATTLES.length} linked battles · your army carries over`;
    for (const id of ['horde-pause', 'horde-abort']) {
      const button = document.getElementById(id) as HTMLButtonElement;
      button.hidden = !(horde || (campaign && id === 'horde-pause')) || state.phase === 'game-over' || state.phase === 'scenario-select';
      button.title = campaign ? 'Continue from the start of this battle' : id === 'horde-pause' ? 'Continue from the start of this wave' : '';
      button.disabled = !!activeAnimation || computerRunning;
    }
    const bestBadge = document.getElementById('horde-best-badge')!;
    bestBadge.hidden = !bestHordeScore;
    bestBadge.textContent = `Best run · ${bestHordeScore} wave${bestHordeScore === 1 ? '' : 's'}`;
    document.getElementById('map-menu')!.hidden = state.phase !== 'scenario-select' || !choosingMap;
    const stage = document.getElementById('stage')!;
    if (stage.hidden !== choosingMode) {
      stage.hidden = choosingMode;
      // Size the canvas before painting a screen that was previously hidden.
      resize();
      rc = createRenderContext(canvas, state.phase === 'deployment');
    }
    document.getElementById('mode-hint')!.textContent = onlineMode
      ? 'Multiplayer · Choose a map to invite a friend'
      : solo ? 'Solo · Choose a map' : 'Pass & Play · Choose a map';
    const rankedNote = document.getElementById('ranked-match-note')!;
    rankedNote.hidden = !online?.match.ranked;
    if (online?.match.ranked) {
      const settled = rankedViewSettled(online.ranked, online.match);
      const note = rankedBattleNote(online.ranked.view, online.match.status, !settled);
      rankedNote.textContent = note.text;
      rankedNote.title = note.text;
      rankedNote.className = note.tone ? `ranked-${note.tone}` : '';
    }
    (document.getElementById('export-replay') as HTMLButtonElement).disabled = !recording.hasCommands || recordingFailed || savingReplay || !!tutorial;
    const badge = document.getElementById('tutorial-badge')!, progress = tutorialProgress();
    badge.hidden = tutorialSeen();
    badge.textContent = progress ? `Continue · drill ${progress + 1}` : 'New? Start here';
    document.getElementById('start-tutorial')!.classList.toggle('suggested', !tutorialSeen());
    // Mid-battle the tutorial would abandon the battle, so How to play only offers it from the menu.
    document.getElementById('help-tutorial-row')!.hidden = state.phase !== 'scenario-select' && !tutorial;
    updateCoach();
    document.getElementById('difficulty-label')!.hidden = !solo || state.phase !== 'scenario-select';
    syncDifficulty();
    speedButton.hidden = state.phase === 'scenario-select' || state.phase === 'deployment';
    undoButton.hidden = rc.mobile ? state.phase !== 'playing' : speedButton.hidden;
    const primary = primaryAction();
    setPrimaryAction(primary);
    document.body.classList.toggle('primary-action', !!primary);
    // Beside the main button, the undo slot cancels whatever is lined up.
    // Unless a drill is asking for Undo right now.
    const cancelSlot = rc.mobile && !!primary && tutorialGuidance()?.control !== 'undo';
    if (undoButton.dataset.mode !== (cancelSlot ? 'cancel' : 'undo')) {
      undoButton.dataset.mode = cancelSlot ? 'cancel' : 'undo';
      const icon = undoButton.querySelector('path')!;
      icon.setAttribute('d', cancelSlot ? CANCEL_ICON : UNDO_ICON);
      icon.setAttribute('transform', cancelSlot ? '' : UNDO_SHIFT);
      undoButton.setAttribute('aria-label', cancelSlot ? 'Cancel' : 'Undo last maneuver');
      undoButton.title = cancelSlot ? 'Cancel' : 'Undo last maneuver';
    }
    const optionsParent = rc.mobile && state.phase !== 'scenario-select' ? document.getElementById('command-actions')! : document.querySelector('header')!;
    if (optionsToggle.parentElement !== optionsParent) optionsParent.append(optionsToggle);
    if (rc.mobile && !undoButton.hidden) {
      const buttons = battleButtons(rc), bounds = canvas.getBoundingClientRect();
      Object.assign(undoButton.style, { left: `${bounds.left + buttons.undoX}px`, top: `${bounds.top + buttons.y}px`,
        width: `${buttons.undoWidth}px`, height: `${buttons.height}px` });
    } else undoButton.removeAttribute('style');
    speedButton.disabled = !!activeAnimation;
    undoButton.disabled = !!activeAnimation || inputLocked() || state.phase !== 'playing' || (!cancelSlot && !maneuverHistory.length);
    scheduleAutoEnd();
    commandPanel.style.visibility = state.phase === 'deployment' || state.phase === 'playing' || state.phase === 'game-over' || activeAnimation ? 'visible' : 'hidden';
    document.body.classList.toggle('panel-hidden', commandPanel.style.visibility === 'hidden');
  }
  if (activeAnimation && state.phase !== 'deployment') {
    const t = animationProgress();
    const phase = battlePhase(activeAnimation, t);
    if (phase !== animationPhase) {
      animationPhase = phase;
      const attack = activeAnimation.attack;
      const preview = attack ? assaultFeedback(activeAnimation.before, attack.attackerSquares, attack.targetSquare, attack.attackerIds) : null;
      setFeedback({ title: `${armyName(activeAnimation.before.currentPlayer)} · ${phase}`, summary: t >= IMPACT_TIME || !attack ? lastEvent!.summary : preview!.summary, reasons: lastEvent!.reasons, tags: [phase, 'Resolving…'] }, 'pin');
    }
  }
  setAnimTime(performance.now() / 1000);
  if (state.phase === 'scenario-select') {
    if (choosingMap) renderScenarioSelect(rc, SCENARIOS, hoveredScenario);
    return;
  }
  if (state.phase === 'handoff' || state.phase === 'deployment-handoff') {
    renderHandoff(rc, state.currentPlayer, state.phase === 'deployment-handoff' ? 'Tap to arrange your army privately' : 'Tap to begin your turn');
    return;
  }
  if (state.phase === 'game-over' && state.winner && !activeAnimation) {
    renderGameOver(rc, state.winner, victoryReason(state), localArmy() !== null && state.winner !== localArmy());
    if (horde && !computerRunning && !waveSettled) showHordeCamp();
    if (campaign && !computerRunning && !waveSettled) showCampaignResult();
    return;
  }
  render(rc, deploymentView(state), validMoves, [...validAttacks, ...chargeTargets], isFlipped(), selectedUnitIds, selectedSquares, activeAnimation, animationProgress(), squarePreviews, plannedTarget, inputLocked(), movePreview, plannedTarget ? assaultCandidates : [], endTurnSuggested());
}

setupInput(canvas, () => rc, isFlipped, handleAction, () => ({
  p1: state.p1Reserve.length,
  p2: state.p2Reserve.length,
}), () => state.phase === 'scenario-select', () => deploymentView(state), () => validMoves);
draw();
// Canvas text does not wait for web fonts, so repaint once they arrive.
void document.fonts?.ready.then(() => draw());

void loadArt().then(() => draw());
void rankedMenu.check();
// Coming back to the app is when an opponent's move is most likely to be waiting.
document.addEventListener('visibilitychange', () => { if (!document.hidden && !online) void rankedMenu.check(); });
const sharedMatch = matchIdFromUrl();
if (sharedMatch) {
  if (new URLSearchParams(window.location.search).get('ranked') === '1') void rankedMenu.open();
  else void joinOnline(sharedMatch);
} else if (!tutorialSeen()) startLesson(tutorialProgress()); // First launch: straight into the first drill.
new ResizeObserver(() => { resize(); rc = createRenderContext(canvas, state.phase === 'deployment'); draw(); }).observe(document.getElementById('stage')!);
// The phone screenshot checks (tests/screens) read the battle to find the tiles to tap. Dev server only.
if ((import.meta as ImportMeta & { env?: { DEV?: boolean } }).env?.DEV) {
  Object.assign(window, { __ibScreens: { state: () => state, rc: () => rc, flipped: isFlipped, screenToGrid,
    mapAt: (x: number, y: number) => screenToScenario(rc, x, y, SCENARIOS.length) } });
}
