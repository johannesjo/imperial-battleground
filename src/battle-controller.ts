// src/battle-controller.ts
// The battle in progress: its state, the player's selection and lined-up orders, undo history, the
// replay recording and the running animation. Every order from the board, the command panel or the
// keyboard goes through handleAction; other screens change the battle only through the functions here.
import type { AttackResult, GameState, Player, Position, SquarePreview } from './types';
import { boardCols, createInitialState, flagSquare, getSquare, getReserve, getHomeRow, ordersLeft, ordersText, sortedReserve } from './game-state';
import { getValidMoves, getValidAttacks, canDeploy } from './rules';
import { deployUnits, moveUnit, moveUnits, moveSelection, attackSquare, endTurn, confirmHandoff, checkWinCondition, formSquare, overwatchVolley, squareFormers, standTo, standToRegiments } from './actions';
import type { Ride } from './actions';
import { BATTLE_DURATION, MOVE_DURATION, IMPACT_TIME, RETURN_IMPACT, battlePhase } from './battle-animation';
import type { BattleAnimation } from './battle-animation';
import { unitName, coordinate, armyName, attackRestriction, assaultFeedback, selectionFeedback, blockedMoveFeedback, battleEvent } from './feedback';
import type { Feedback } from './feedback';
import { attackDuration, AUTO_END_DELAY } from './settings';
import { BattleRecording } from './commands';
import { createDeploymentState, placeDeployment, placeDeployments, returnToReserve, quickDeployment, resetDeployment, readyDeployment, canReadyDeployment, deploymentView } from './deployment';
import { planComputerStep } from './ai-client';
import { forecastAttack, forecastMove } from './forecast';
import { victoryReason, battleReport, assaultHighlight, battleHighlights, type AssaultHighlight } from './battle-summary';
import { screenToScenario } from './renderer';
import type { GameAction } from './input';
import { OVERWATCH_POWER, SCENARIOS } from './types';
import { hordeMarshal } from './horde';
import { openFieldTerrain, randomTerrain, withTerrain } from './terrain';
import { CARDS, cardTargets, cardUnavailable, hand, playCard, withCards } from './cards';
import { passEnemyTurn } from './tutorial';
import { battleReplay, battleSaveSummary, loadBattleSave, writeBattleSave } from './battle-save';
import { candidatesFor, excludedFromAssault, planAssault as planSelectionAssault, samePos, selectionMoves, selectionTargets } from './assault-plan';
import type { AssaultPlan } from './assault-plan';
import { battleHaptics, battleSound, choosingMap, onlineMode, opponent, setChoosingMap, setOpponent, setPlayMode, settings, solo } from './ui/menus';
import { closeCommands, closeOptions, setFeedback } from './ui/command-panel';
import { campOpen, clearHordeRun, dailyDay, horde, hordeConceded, resetWave } from './ui/horde-camp';
import { campaign, campaignMapOpen, dropCampaign } from './ui/campaign-map';
import { dropTutorial, exitTutorial, heldBack, inPuzzles, lessonDecided, lessonTurnEnded, noteTutorialAttack, tutorial, tutorialHold } from './ui/tutorial-coach';
import { hostOnline, leaveOnline, online, onlineWaitFeedback, resignOnline, sealFormation, sendOnlineTurn } from './ui/online-play';
import { draw, needsAnimation, rc, startAnimLoop } from './ui/view';

export let state: GameState = createInitialState();
export let selectedUnitIds: string[] = [];
export let selectedSquares: Position[] = [];
export let validMoves: Position[] = [];
export let validAttacks: Position[] = [];
/** The selection the Stand to note was last shown for, so redraws of the same selection count once. */
let standToTipFor = '';
// Enemy squares the selection can only reach by its cavalry riding one square and charging in the same order.
export let chargeTargets: Position[] = [];
export let queuedCharge: { rides: Ride[]; squares: Position[]; ids: string[]; target: Position } | null = null;
/** Open Field: a Stand to volley, played once the move that set it off has been shown. */
let queuedVolley: { before: GameState; after: GameState; attack: AttackResult } | null = null;
// Regiments that could join the planned assault; marked for the player, never selected automatically.
export let assaultCandidates: string[] = [];
/** Hand slot of a Command Card waiting for the player to tap its regiment or tile. */
export let cardSlot: number | null = null;
export let deployMode = false;
export let activeAnimation: BattleAnimation | null = null;
let lastEvent: Feedback | null = null;
let animationPhase = '';
export let computerRunning = false;
let playbackSpeed = 1;
export let maneuverHistory: GameState[] = [];
export let openingState: GameState | null = null;
export let strongestAssault: AssaultHighlight | null = null;
/** Blue's own heaviest assault, which the battle's strongest may not be. */
export let bestBlueAssault: AssaultHighlight | null = null;
export let plannedTarget: Position | null = null;
export let plannedMove: Position | null = null;
export let movePreview: ReturnType<typeof forecastMove> = null;
export const recording = new BattleRecording();
export let recordingFailed = false;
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
export let squarePreviews = new Map<string, SquarePreview>();
let announcedWinner: 1 | 2 | null = null;
/** A Solo or Pass & Play battle started from the map menu, kept on the device as it is played. */
let savedMode: 'solo' | 'local' | null = null;
let savedState: GameState | null = null;

/** Selecting regiments copies the state without changing the battle: nothing new to save. */
function sameBattle(a: GameState, b: GameState | null): boolean {
  return !!b && a.grid === b.grid && a.phase === b.phase && a.cards === b.cards && a.currentPlayer === b.currentPlayer && a.actionPoints === b.actionPoints;
}

/** Keeps the saved battle in step with the board: written after each order, dropped once the battle is decided. */
export function persistBattle() {
  if (!savedMode || sameBattle(state, savedState)) return;
  savedState = state;
  // A battle that can no longer be recorded cannot be resumed either: drop it rather than keep a stale position.
  if (state.phase === 'game-over' || recordingFailed) { writeBattleSave(null); savedMode = null; return; }
  const recorded = recording.export();
  const replay = battleReplay(recorded, state);
  if (!replay) return;
  writeBattleSave({ version: 1, mode: savedMode, difficulty: opponent, turn: state.turnNumber, replay,
    ...!recorded && state.phase === 'handoff' ? { handoff: true } : {}, strongest: strongestAssault, bestBlue: bestBlueAssault });
}

/** Whether leaving now keeps the battle to resume: a saved Solo or Pass & Play battle past deployment. */
export function battleResumable(): boolean {
  return savedMode !== null && sameBattle(state, savedState) && !['deployment', 'deployment-handoff'].includes(state.phase)
    && battleSaveSummary() !== null;
}

/** Picks the saved Solo or Pass & Play battle back up where it was left; false if it can no longer be read. */
export function resumeBattle(): boolean {
  const resumed = loadBattleSave();
  if (!resumed) { writeBattleSave(null); return false; }
  const { save, frames } = resumed;
  setPlayMode(save.mode); setOpponent(save.difficulty);
  clearHordeRun(); dropCampaign(); resetWave(); setChoosingMap(false); dropTutorial();
  openBattle(frames.at(-1)!, true);
  recording.restore(save.replay, frames);
  strongestAssault = save.strongest; bestBlueAssault = save.bestBlue;
  savedMode = save.mode; savedState = state;
  settleOpening();
  // The casualty report counts from the line-up the battle opened with.
  openingState = frames[0]!;
  if (solo && state.phase === 'playing' && state.currentPlayer === 2) void runComputer();
  return true;
}

/** An order that cannot be given: a dull click, and a light tap on phones. */
function refuse() { battleSound.cue('invalid'); battleHaptics.buzz('invalid'); }

/** Replaces the battle state outright, e.g. with an online result or a revealed formation. */
export function setState(next: GameState) { state = next; }
export function setOpeningState(next: GameState) { openingState = next; }

export function isFlipped(): boolean {
  return online ? online.seat === 2 : !solo && state.currentPlayer === 2;
}

/** The army this screen commands when only one side is local (solo or online). */
export function localArmy(): Player | null {
  return online ? online.seat : solo ? 1 : null;
}

/** Horde and campaign screens are modal: the battlefield ignores input while one is open. */
export function modeDialogOpen() { return campOpen() || campaignMapOpen(); }

/** Orders come from elsewhere: the computer is thinking, or the online opponent holds the turn. */
export function inputLocked(): boolean {
  if (computerRunning) return true;
  if (!online) return false;
  return online.busy || online.phase === 'committed' || online.phase === 'connecting'
    || (online.phase === 'battle' && state.phase === 'playing' && state.currentPlayer !== online.seat);
}

export function clearSelection() {
  plannedMove = null; movePreview = null; standToTipFor = '';
  plannedTarget = null;
  selectedUnitIds = [];
  selectedSquares = [];
  validMoves = [];
  validAttacks = [];
  chargeTargets = [];
  assaultCandidates = [];
  cardSlot = null;
  deployMode = false;
  squarePreviews = new Map();
  state = { ...state, selectedSquare: null };
}

/** Drops the last event and anything lined up, then shows what the board offers now. */
export function clearOrders() {
  lastEvent = null;
  clearSelection();
  computeSquarePreviews();
}

function recalcMoves(): void {
  validMoves = selectionMoves(state, selectedUnitIds, selectedSquares);
}

function recalcAttacks(): void {
  assaultCandidates = plannedTarget ? candidatesFor(state, plannedTarget) : [];
  ({ attacks: validAttacks, charges: chargeTargets } = selectionTargets(state, selectedUnitIds, selectedSquares));
}

/** How the current selection would attack `target` with one order. */
export function planAssault(target: Position): AssaultPlan | null {
  return planSelectionAssault(state, selectedUnitIds, selectedSquares, target);
}

export function computeSquarePreviews(): void {
  squarePreviews = new Map();
  const waiting = onlineWaitFeedback();
  if (waiting) { validMoves = []; validAttacks = []; plannedTarget = null; plannedMove = null; movePreview = null; setFeedback(waiting, 'pin'); return; }
  if (state.phase === 'deployment') {
    validAttacks = []; plannedTarget = null; plannedMove = null; movePreview = null;
    const selected = regimentEntries().find(e => selectedUnitIds.includes(e.unit.id));
    validMoves = selected ? Array.from({ length: boardCols(state) }, (_, col) => ({ col, row: getHomeRow(state.currentPlayer, state) }))
      .filter(pos => getSquare(state, pos)!.units.length < 3 && !getSquare(state, pos)!.units.some(u => u.id === selected.unit.id)) : [];
    for (const pos of validMoves) squarePreviews.set(`${pos.col},${pos.row}`, { type: 'move', apCost: 0 });
    const deployed = regimentEntries().filter(e => !e.reserve).length;
    const placing = deployMode && selectedUnitIds.length > 1, marshal = horde && hordeMarshal(horde);
    setFeedback({ title: placing ? `Place ${selectedUnitIds.length} regiments` : selected ? `Place ${unitName(selected.unit)} · ${selected.unit.level} figures` : `${armyName(state.currentPlayer)} · deployment`,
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
  if (cardSlot !== null && state.cards) {
    const card = CARDS[hand(state)[cardSlot]!];
    setFeedback({ title: `${card.name} · tap ${card.target === 'tile' ? 'one of your tiles' : 'a marked regiment'}`,
      summary: `${card.text} Tap the card again to cancel.`,
      reasons: [card.text, 'One card per turn. You draw one each turn; a full hand drops its oldest.'], tags: ['Command card', '0 attack orders'] }, 'pin');
    return;
  }
  for (const m of validMoves) squarePreviews.set(`${m.col},${m.row}`, { type: 'move', apCost: 0 });
  for (const target of [...validAttacks, ...chargeTargets]) {
    const plan = planAssault(target);
    if (plan) squarePreviews.set(`${target.col},${target.row}`, { type: 'attack', ...forecastAttack(plan.state, plan.squares, target, plan.ids) });
  }
  movePreview = plannedMove ? forecastMove(state, selectedUnitIds, deployMode ? null : selectedSquares, plannedMove) : null;
  if (movePreview && plannedMove) {
    const route = movePreview.route.map(coordinate).join(' → ');
    setFeedback({ title: `${deployMode ? 'Deploy' : 'Move'} preview · ${route}`, summary: movePreview.notes.join(' '),
      reasons: ['Tap the destination again or press Move here to confirm. No attack orders spent.'],
      tags: [movePreview.wins ? 'Winning move' : movePreview.volley ? 'Under fire: Stand to' : movePreview.exposed ? 'Flag at risk' : '0 attack orders', 'Preview — not moved yet'] }, 'pin');
  } else if (plannedTarget) {
    const plan = planAssault(plannedTarget);
    const excluded = excludedFromAssault(state, selectedUnitIds, selectedSquares, plannedTarget, plan);
    if (!plan) {
      const count = assaultCandidates.filter(id => !selectedUnitIds.includes(id)).length;
      setFeedback({ title: `Target ${coordinate(plannedTarget)} · ${selectedUnitIds.length ? 'selection cannot attack' : 'choose attackers'}`,
        summary: (selectedUnitIds.length ? 'None of the selected regiments can attack this target. ' : '')
          + (count ? `${count} regiment${count === 1 ? '' : 's'} can join, marked on the field. Tap them to add, then tap the target again or the attack button below.`
          : 'No other ready regiment can reach this target.'),
        reasons: [...excluded, 'Nothing is selected for you, so regiments you leave out stay free to move or attack elsewhere.',
          'Cavalry and warriors one move away can join: they move one tile and attack in the same order.'], tags: [`${count} can join`, '1 attack order'] }, 'pin');
    } else {
      const feedback = assaultFeedback(plan.state, plan.squares, plannedTarget, plan.ids);
      const vias = [...new Set(plan.rides.map(r => coordinate(r.via)))].join(' and ');
      // Warriors on foot advance and strike; any cavalry among the movers ride and charge.
      const onFoot = plan.rides.every(r => r.ids.every(id => getSquare(state, r.from)?.units.find(u => u.id === id)?.type === 'warriors'));
      const withRide = plan.rides.length ? { ...feedback, title: `${onFoot ? 'Advance' : 'Ride'} to ${vias} and ${onFoot ? 'strike' : 'charge'} ${coordinate(plannedTarget)} · 1 attack order`,
        reasons: [`${onFoot ? 'Warriors advance' : 'Cavalry ride'} one tile to ${vias}, then everyone attacks in the same order.`, ...feedback.reasons], tags: [onFoot ? 'Move + strike' : 'Move + charge', ...feedback.tags] } : feedback;
      setFeedback(excluded.length ? { ...withRide, reasons: [...excluded, ...withRide.reasons], tags: [`${excluded.length} selected sit out`, ...withRide.tags] } : withRide, 'pin');
    }
  } else if (selectedUnitIds.length) {
    const units = selectedUnitIds.map(id => state.grid.flat().flatMap(sq => sq.units).concat(getReserve(state, state.currentPlayer)).find(u => u.id === id)!).filter(Boolean);
    const positions = units.map(u => state.grid.flat().find(sq => sq.units.some(v => v.id === u.id))?.position ?? flagSquare(state, u.owner));
    // Open Field: the first few selections of musketeers that could stand to explain the order in a short note.
    const selection = selectionFeedback(state, units, positions, deployMode);
    const tip = standToOrderAt() && standToTip(selection);
    setFeedback(tip || selection, tip ? 'brief' : null);
  } else if (lastEvent) {
    setFeedback(lastEvent, 'brief');
  } else {
    setFeedback({ title: `${armyName(state.currentPlayer)} · your turn`, summary: `Moving is free. ${ordersText(state)} this turn. ${state.holdTurns ? 'Protect your flag.' : 'Capture the enemy flag.'}`, reasons: [...state.reserveOrders?.[state.currentPlayer] ? ['Reserve orders last the whole battle: they are used once this turn\'s regular orders run out, so end the turn early to save them.'] : [], 'Select a regiment to see what it can still do this turn and where it can go.', 'Tap an enemy to assemble an assault, then use Why / details for the full damage breakdown.', `Green means move; orange means attack. Labels A1–${state.openField ? 'E5' : 'C4'} identify tiles in reports.`], tags: [`${ordersText(state)} left`, 'Green: move', 'Orange: attack'] });
  }
}

/** The selected square where musketeers could form square now, if any. */
export function squareOrderAt(): Position | null {
  if (state.phase !== 'playing' || deployMode || plannedTarget || selectedSquares.length !== 1 || inputLocked()) return null;
  const pos = selectedSquares[0]!;
  return squareFormers(state, pos).some(u => selectedUnitIds.includes(u.id)) ? pos : null;
}
/** Open Field: the selected tile where selected musketeers could stand to now, if any. */
export function standToOrderAt(): Position | null {
  if (state.phase !== 'playing' || deployMode || plannedTarget || selectedSquares.length !== 1 || inputLocked()) return null;
  const pos = selectedSquares[0]!;
  return standToRegiments(state, pos, selectedUnitIds).length ? pos : null;
}
export function regimentEntries() {
  return state.grid.flat().flatMap(sq => sq.units.map((unit, index) => ({ unit, position: sq.position, index, reserve: false })))
    .filter(entry => entry.unit.owner === state.currentPlayer)
    .concat(sortedReserve(state, state.currentPlayer).map((unit, index) => ({ unit, position: flagSquare(state, unit.owner), index, reserve: true })));
}
export function availableOrders(entry: ReturnType<typeof regimentEntries>[number]): string[] {
  const { unit, position, reserve } = entry;
  if (state.phase === 'deployment') return [reserve ? 'place' : 'reposition'];
  if (reserve) return Array.from({ length: boardCols(state) }, (_, col) => col).some(col => canDeploy(state, unit.owner, { col, row: position.row })) ? ['deploy'] : [];
  return [getValidMoves(state, unit, position).length ? 'move' : '',
    state.actionPoints > 0 && getValidAttacks(state, position, unit.id).length ? (unit.type === 'cavalry' ? 'charge' : unit.type === 'warriors' ? 'strike' : 'fire') : '',
    squareFormers(state, position).some(u => u.id === unit.id) ? 'square' : '',
    standToRegiments(state, position, [unit.id]).length ? 'stand to' : ''].filter(Boolean);
}
export function selectNextReady() {
  if (activeAnimation || inputLocked() || !['playing', 'deployment'].includes(state.phase)) return;
  const ready = regimentEntries().filter(entry => availableOrders(entry).length);
  if (!ready.length) return;
  const next = ready[(ready.findIndex(entry => selectedUnitIds.includes(entry.unit.id)) + 1) % ready.length]!;
  clearSelection();
  handleAction(next.reserve ? { type: 'selectReserve', player: next.unit.owner, unitIndex: next.index }
    : { type: 'selectGrid', ...next.position, unitIndex: next.index });
}

/** Regiments marked while a card waits for its target: those it can be played on, or every regiment on a tile it can dig in. */
export function cardCandidates(): string[] {
  const card = cardSlot !== null ? hand(state)[cardSlot] : undefined;
  if (!card) return [];
  const targets = cardTargets(state, card);
  return state.grid.flat().flatMap(sq => sq.units.filter(u => u.owner === state.currentPlayer
    && targets.some(t => t.id === u.id || (t.at && samePos(t.at, sq.position)))).map(u => u.id));
}

/** A card in hand that would still let a regiment act this turn: Extra Orders or Rally for a regiment that could
 *  then attack, or Feint for one that has fired and could then move. Auto end turn waits for these only;
 *  optional plays such as Dig In don't hold the turn open. */
function cardStillActs(): boolean {
  if (!state.cards || state.cards.played || state.phase !== 'playing') return false;
  const canAct = (next: GameState) => next.grid.flat().some(sq => sq.units.some(u => u.owner === next.currentPlayer
    && (getValidAttacks(next, sq.position, u.id).length > 0 && next.actionPoints > 0 || (u.hasAttacked && getValidMoves(next, u, sq.position).length > 0))));
  return hand(state).some((card, slot) => (card === 'orders' || card === 'rally' || card === 'feint')
    && cardTargets(state, card).some(target => canAct(playCard(state, slot, target))));
}

/** Tapping a card in hand: play it, or wait for its target; tapping the waiting card again puts it back. */
export function chooseCard(slot: number) {
  if (activeAnimation || inputLocked() || modeDialogOpen() || state.phase !== 'playing' || !state.cards) return;
  const card = hand(state)[slot];
  if (!card) return;
  if (cardSlot === slot) { clearSelection(); computeSquarePreviews(); draw(); return; }
  const reason = state.cards.played?.slot === slot ? 'Played this turn. One card per turn.' : cardUnavailable(state, card);
  if (reason) {
    refuse();
    setFeedback({ title: `${CARDS[card].name} · ${state.cards.played?.slot === slot ? 'played' : 'not now'}`, summary: reason, reasons: [CARDS[card].text, 'Cards stay in your hand between turns.'], tags: ['Command card'] }, 'pin');
    draw(); return;
  }
  clearSelection();
  if (CARDS[card].target === 'none') beginAnimation(state, playCard(state, slot));
  else cardSlot = slot;
  computeSquarePreviews(); draw();
}

// --- Command panel orders ---
export function quickFormation() {
  if (activeAnimation || inputLocked() || state.phase !== 'deployment') return;
  animateDeployment(quickDeployment(state)); computeSquarePreviews(); draw();
}
export function returnSelectedToReserve() {
  if (activeAnimation || inputLocked() || state.phase !== 'deployment' || !selectedUnitIds[0]) return;
  state = returnToReserve(state, selectedUnitIds[0]); clearSelection(); computeSquarePreviews(); draw();
}
export function orderFormSquare() {
  const pos = squareOrderAt();
  if (!pos || activeAnimation) return;
  beginAnimation(state, formSquare(state, pos));
  computeSquarePreviews(); draw();
}
/** How often this device has explained Stand to: the note stops once the order is familiar. */
const STAND_TO_KEY = 'stand-to-tips';
const STAND_TO_LESSONS = 3;
function standToTips(): number {
  try { return Number(localStorage.getItem(STAND_TO_KEY)) || 0; } catch { return STAND_TO_LESSONS; }
}
function countStandToTip(): void {
  try { localStorage.setItem(STAND_TO_KEY, String(standToTips() + 1)); } catch { /* the note keeps showing this session */ }
}
function standToTip(selection: Feedback): Feedback | null {
  const key = selectedUnitIds.join();
  if (key !== standToTipFor) {
    if (standToTips() >= STAND_TO_LESSONS) return null;
    standToTipFor = key;
    countStandToTip();
  }
  const enemy = state.currentPlayer === 1 ? 'Red' : 'Blue';
  return { title: 'Stand to · 1 attack order',
    summary: `An ambush: these musketeers skip this turn. In ${enemy}'s turn they fire first at any enemy that steps next to them (${OVERWATCH_POWER} per figure), then sit out your next turn.`,
    reasons: ['Stand to uses the musketeers\' activation and 1 attack order. Each regiment fires once, together with any others standing to beside the same tile.',
      'Dashed tiles show where they fire. Arrivals that lose two figures are driven back and stay shaken through their next turn.',
      'Having fired early, the musketeers sit out your next turn. If nobody comes, the alert ends when your next turn begins.', selection.summary, ...selection.reasons],
    tags: ['Open Field', ...selection.tags] };
}
export function orderStandTo() {
  const pos = standToOrderAt();
  if (!pos || activeAnimation) return;
  beginAnimation(state, standTo(state, pos, selectedUnitIds));
  computeSquarePreviews(); draw();
}
export function cancelOrders() {
  if (!activeAnimation && !inputLocked()) { clearSelection(); computeSquarePreviews(); draw(); }
}
export function undoManeuver() {
  if (activeAnimation || inputLocked() || state.phase !== 'playing') return;
  const previous = maneuverHistory.pop();
  if (!previous) return;
  recording.rewind(previous);
  state = previous; lastEvent = null;
  clearSelection(); computeSquarePreviews(); draw();
}
/** Cycles 1× → 2× → 3× and returns the new speed. */
export function cyclePlaybackSpeed(): number {
  playbackSpeed = playbackSpeed === 1 ? 2 : playbackSpeed === 2 ? 3 : 1;
  return playbackSpeed;
}

// --- Starting and leaving battles ---
/** `save`: a Solo or Pass & Play battle, kept on the device as it is played. Its first save replaces any older one;
 *  until then (during deployment) the older battle can still be resumed. */
export function startBattle(next: GameState, save = false) {
  resetWave();
  setChoosingMap(false); dropTutorial();
  openBattle(next, true);
  if (save) savedMode = solo ? 'solo' : 'local';
  if (solo) {
    state = readyDeployment(quickDeployment({ ...state, currentPlayer: 2 }));
    state = { ...state, phase: 'deployment' };
  }
  settleOpening();
}
/** Opens a tutorial drill. Drills are not real battles: nothing to record or save as a replay. */
export function startDrill(next: GameState) {
  openBattle(next, false);
  settleOpening();
}
function openBattle(next: GameState, record: boolean) {
  recording.reset(); recordingFailed = !record; strongestAssault = null; bestBlueAssault = null; queuedCharge = null; queuedVolley = null;
  announcedWinner = null; savedMode = null;
  battleSound.cue('ready');
  state = next;
}
function settleOpening() {
  openingState = state;
  maneuverHistory = [];
  lastEvent = null;
  activeAnimation = null;
  clearSelection();
  computeSquarePreviews();
  // A new battle starts with the board in full view.
  closeCommands(); closeOptions();
}
/** Back to the main menu: the battle on screen is dropped. */
export function returnToMenu() {
  // The saved battle stays on the device, ready to resume from the menu.
  state = createInitialState(); activeAnimation = null; queuedCharge = null; queuedVolley = null; lastEvent = null; savedMode = null;
  clearSelection();
  closeCommands(); closeOptions();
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
/** `volley`: the Stand to volley a move set off, when `after` is no longer the state the move returned. */
export function beginAnimation(before: GameState, after: GameState, attack?: AttackResult, volley = attack ? undefined : overwatchVolley(after)) {
  closeCommands();
  const remote = online ? before.currentPlayer !== online.seat : solo && before.currentPlayer === 2;
  // Open Field: a move that met a Stand to volley plays as the move, then the volley; neither can be undone.
  if (attack || remote || volley) maneuverHistory = [];
  else maneuverHistory.push(before);
  if (attack) noteTutorialAttack(attack);
  if (attack) {
    const highlight = assaultHighlight(before, attack);
    if (!strongestAssault || highlight.damage > strongestAssault.damage) strongestAssault = highlight;
    if (highlight.player === 1 && (!bestBlueAssault || highlight.damage > bestBlueAssault.damage)) bestBlueAssault = highlight;
  }
  const event = volley ? battleEvent(volley.moved, after, volley.attack) : battleEvent(before, after, attack);
  const explanation = attack ? assaultFeedback(before, attack.attackerSquares, attack.targetSquare, attack.attackerIds).reasons : [];
  state = { ...after, combatLog: [...before.combatLog, event].slice(-40) };
  lastEvent = { title: event.action, summary: event.details, reasons: [event.details, ...explanation], tags: [`${ordersText(state)} left`] };
  activeAnimation = { before, after: volley ? volley.moved : state, attack, startedAt: performance.now(), duration: (attack ? attackDuration(BATTLE_DURATION, settings.quickBattles) : MOVE_DURATION) / playbackSpeed };
  queuedVolley = volley ? { before: volley.moved, after: state, attack: volley.attack } : null;
  if (volley) {
    const highlight = assaultHighlight(volley.moved, volley.attack);
    if (!strongestAssault || highlight.damage > strongestAssault.damage) strongestAssault = highlight;
  }
  animationPhase = '';
  clearSelection();
  battleSound.battle(activeAnimation, isFlipped());
  if (attack) battleHaptics.buzz(attack.unitDamage.some(u => u.destroyed) ? 'destroyed' : 'hit', activeAnimation.duration * IMPACT_TIME / 1000);
  if (attack?.returnFire?.length) battleHaptics.buzz(attack.returnFire.some(u => u.destroyed) ? 'destroyed' : 'hit', activeAnimation.duration * RETURN_IMPACT / 1000);
  finishAction();
  recordTransition(before, state, attack);
  if (online && !remote && state.phase === 'game-over') sendOnlineTurn();
  startAnimLoop();
}
/** The remote side's turn is over: end it and hand the board back to this screen's player. */
export function handOverTurn() {
  state = recordedHandoff(recordedEndTurn(state));
  battleSound.cue('turn');
  if (state.phase === 'playing') battleHaptics.buzz('turn');
}
async function runComputer() {
  computerRunning = true;
  try {
    for (let i = 0; i < 40 && !tutorial && state.phase === 'playing' && state.currentPlayer === 2; i++) {
      setFeedback({ title: 'Red army · planning', summary: 'The enemy commander is choosing an action.', reasons: [], tags: [] });
      const before = state;
      // Daily runs share one board, so they always face the Veteran opponent. Planning overlaps the pause.
      const [next] = await Promise.all([planComputerStep(state, horde && dailyDay ? 'veteran' : opponent),
        new Promise(resolve => setTimeout(resolve, 350 / playbackSpeed))]);
      if (tutorial) break;
      // The battle moved on while the order was planned: it is no longer this turn to finish.
      if (state !== before) return;
      if (!next) break;
      beginAnimation(before, next.state, next.attackResult, next.volley);
      draw();
      await animationEnd();
      // A move may be followed by a Stand to volley: wait for that too.
      if (activeAnimation?.attack?.overwatch) await animationEnd();
    }
    if (state.phase === 'playing' && !tutorial) {
      handOverTurn();
      clearOrders();
    }
  } finally { computerRunning = false; computeSquarePreviews(); draw(); }
}

export function handleAction(action: GameAction) {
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
  let resolvedVolley: ReturnType<typeof overwatchVolley>;
  let feedbackOverride: Feedback | null = null;
  if (state.phase === 'scenario-select') {
    if (choosingMap && action.type === 'tap') {
      const idx = screenToScenario(rc, action.x, action.y, SCENARIOS.length);
      if (idx != null && onlineMode) void hostOnline(idx);
      else if (idx != null) {
        clearHordeRun(); dropCampaign();
        // Local battles vary the ground; online battles keep the classic field both sides verify.
        const ground = settings.openField ? withTerrain(createDeploymentState(SCENARIOS[idx]!, true), openFieldTerrain())
          : withTerrain(createDeploymentState(SCENARIOS[idx]!), randomTerrain({ symmetric: true }));
        startBattle(settings.commandCards ? withCards(ground, Math.floor(Math.random() * 0x100000000)) : ground, true);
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
      if (tutorial) { lessonDecided(); return; }
      clearHordeRun(); dropCampaign();
      leaveOnline();
      returnToMenu();
    }
    draw();
    return;
  }

  if (state.phase === 'handoff' || state.phase === 'deployment-handoff') {
    if (action.type === 'tap' || action.type === 'selectGrid' || action.type === 'selectReserve') {
      battleSound.cue('turn');
      state = state.phase === 'deployment-handoff' ? { ...state, phase: 'deployment' } : recordedHandoff(state);
      clearOrders();
    }
    draw();
    return;
  }

  if (state.phase === 'deployment') {
    if (action.type === 'endTurn') {
      if (!canReadyDeployment(state)) {
        refuse();
        setFeedback({ title: 'Place at least one regiment', summary: 'Choose troops from reserve or use Quick formation before pressing Ready.', reasons: [], tags: ['Deployment incomplete'] }, 'pin');
        draw(); return;
      }
      const hold = tutorialHold();
      if (hold) { refuse(); setFeedback(heldBack(hold), 'pin'); draw(); return; }
      if (online) { void sealFormation(); draw(); return; }
      battleSound.cue('ready');
      state = readyDeployment(state);
      closeCommands();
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

      const homeRow = getHomeRow(state.currentPlayer, state);
      for (let c = 0; c < boardCols(state); c++) {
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

      // A card waiting for its target: the tapped regiment or tile, or the only one it can go to there.
      if (cardSlot !== null) {
        const slot = cardSlot, card = hand(state)[slot]!;
        const targets = cardTargets(state, card);
        const own = getSquare(state, pos)?.units.filter(u => u.owner === state.currentPlayer) ?? [];
        const options = CARDS[card].target === 'tile' ? targets.filter(t => t.at && samePos(t.at, pos)) : targets.filter(t => own.some(u => u.id === t.id));
        const tapped = own[action.unitIndex];
        const target = CARDS[card].target === 'regiment' && tapped ? options.find(t => t.id === tapped.id) : options.length === 1 ? options[0] : undefined;
        clearSelection();
        if (target) {
          beginAnimation(beforeAction, playCard(beforeAction, slot, target));
          computeSquarePreviews(); draw();
          return;
        }
        // A miss keeps the card waiting: tap a marked target, or the card again to put it back.
        cardSlot = slot;
        feedbackOverride = { title: `${CARDS[card].name} · not there`, summary: `Tap a ${CARDS[card].target === 'tile' ? 'tile you hold' : 'marked regiment'}, or the card again to cancel.`, reasons: [CARDS[card].text], tags: ['Command card'] };
        break;
      }

      // If in deploy mode, try to deploy
      if (deployMode) {
        if (validMoves.some(m => m.col === pos.col && m.row === pos.row)) {
          if (!plannedMove || !samePos(plannedMove, pos)) {
            plannedMove = pos; plannedTarget = null; computeSquarePreviews(); break;
          }
          state = deployUnits(state, selectedUnitIds, pos);
          resolvedVolley = overwatchVolley(state);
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
      if (selectedUnitIds.length >= 1 && validMoves.some(m => samePos(m, pos))) {
        const targetSq = getSquare(state, pos);
        const friendlyUnits = targetSq?.units.filter(u => u.owner === state.currentPlayer) ?? [];
        const tappedExistingUnit = friendlyUnits[action.unitIndex];
        if (!tappedExistingUnit || (plannedMove && samePos(plannedMove, pos))) {
          if (!plannedMove || !samePos(plannedMove, pos)) {
            plannedMove = pos; plannedTarget = null; computeSquarePreviews(); break;
          }
          state = moveSelection(state, selectedUnitIds, selectedSquares, pos);
          resolvedVolley = overwatchVolley(state);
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
          const reasons = state.grid.flat().flatMap(sq => sq.units.filter(u => u.owner === state.currentPlayer).map(u => `${unitName(u)} at ${coordinate(sq.position)}: ${attackRestriction(u, sq.position, pos) ?? 'Ready'}`));
          feedbackOverride = { title: `No attackers in range · ${enemyUnits.length} enemy regiment${enemyUnits.length === 1 ? '' : 's'}`, summary: 'No ready regiment can reach this target. See details for each regiment’s restriction.', reasons, tags: [] };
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
        resolvedVolley = overwatchVolley(next);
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
        // Explain the regiment that actually holds the selection back, not just the first one picked.
        const units = selectedSquares.flatMap(from => getSquare(state, from)?.units.filter(u => selectedUnitIds.includes(u.id)).map(u => ({ u, from })) ?? []);
        const blocker = units.find(({ u, from }) => !getValidMoves(state, u, from).some(m => samePos(m, pos)));
        if (blocker) {
          const blocked = blockedMoveFeedback(state, blocker.u, blocker.from, pos);
          feedbackOverride = units.length > 1 ? { ...blocked, title: `Blocked: ${unitName(blocker.u)}` } : blocked;
        } else if (units.length > 1) {
          const reason = 'They will not all fit: at most three regiments per tile.';
          feedbackOverride = { title: 'Formation cannot move there', summary: reason, reasons: [reason], tags: [] };
        }
      } else {
        clearSelection();
      }
      break;
    }

    case 'endTurn': {
      battleSound.cue('turn');
      maneuverHistory = [];
      if (tutorial) {
        // Red holds still in drills, so the turn comes straight back with fresh orders. A puzzle starts over.
        if (lessonTurnEnded() === 'drill') { state = passEnemyTurn(state); clearSelection(); computeSquarePreviews(); }
        draw();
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
      hordeConceded();
      break;
    }

    case 'tap':
      clearSelection();
      break;
  }

  if (state.grid !== beforeAction.grid && state.currentPlayer === beforeAction.currentPlayer) beginAnimation(beforeAction, state, resolvedAttack, resolvedVolley);
  else if (state.phase === 'playing') finishAction();
  if (!computerRunning && !activeAnimation) computeSquarePreviews();
  if (feedbackOverride) { refuse(); setFeedback(feedbackOverride, 'pin'); }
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
export function animationEnd(): Promise<void> {
  const animation = activeAnimation;
  if (!animation) return Promise.resolve();
  return new Promise(resolve => {
    // The timer still settles the wait if the animation is cleared without finishing (e.g. leaving a battle).
    const timer = setTimeout(done, animation.startedAt + animation.duration + 60 - performance.now());
    function done() { clearTimeout(timer); resolve(); }
    animationWaiters.push(done);
  });
}
/** Ends the finished animation: waiters resume and a queued charge carries on. */
export function completeAnimation() {
  activeAnimation = null;
  for (const resolve of animationWaiters.splice(0)) resolve();
  if (launchQueuedVolley()) return;
  launchQueuedCharge();
}
/** Fires a Stand to volley queued behind the move that set it off; false if none is waiting. */
function launchQueuedVolley(): boolean {
  const volley = queuedVolley;
  queuedVolley = null;
  if (!volley || state.grid !== volley.after.grid) return false;
  activeAnimation = { ...volley, startedAt: performance.now(), duration: attackDuration(BATTLE_DURATION, settings.quickBattles) / playbackSpeed };
  battleSound.battle(activeAnimation, isFlipped());
  battleHaptics.buzz(volley.attack.unitDamage.some(u => u.destroyed) ? 'destroyed' : 'hit', activeAnimation.duration * IMPACT_TIME / 1000);
  startAnimLoop();
  return true;
}
/** Quick battles: a tap or key jumps the running animation to its end. */
export function skipAnimation(): boolean {
  if (!settings.quickBattles || !activeAnimation) return false;
  activeAnimation.startedAt = performance.now() - activeAnimation.duration;
  battleSound.stop();
  battleHaptics.cancel();
  // Stopping the sound also cancels a pending victory or defeat cue; the next draw announces it again.
  announcedWinner = null;
  return true;
}
/** Cues victory or defeat once per battle, timed to land as the deciding animation ends. */
export function announceResult() {
  if (state.phase === 'game-over' && state.winner && !announcedWinner) {
    announcedWinner = state.winner;
    const local = localArmy();
    const delay = activeAnimation ? Math.max(0, (activeAnimation.startedAt + activeAnimation.duration - performance.now()) / 1000) : 0;
    const defeat = !!local && state.winner !== local;
    battleSound.cue(defeat ? 'defeat' : 'victory', delay);
    // Drills and puzzles end often and quickly: keep the phone still for those.
    if (!tutorial) battleHaptics.buzz(defeat ? 'defeat' : 'victory', delay);
  }
}
/** Names each phase of a running attack or move in the command panel as it plays. */
export function narrateAnimation() {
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
}
/** The local player has spent this turn's attack orders, or no regiment can do anything more. Reserve
 *  orders don't count: ending the turn is how they are saved. */
export function endTurnSuggested(): boolean {
  // In a puzzle ending the turn gives up, often just before the winning march: never urge it.
  if (state.phase !== 'playing' || activeAnimation || inputLocked() || modeDialogOpen() || inPuzzles()) return false;
  return ordersLeft(state).regular <= 0 || !regimentEntries().some(entry => availableOrders(entry).length);
}
let autoEnd: { timer: ReturnType<typeof setTimeout>; state: GameState } | null = null;
/** Auto end turn: once nothing is left to order, end the turn after a short pause; any new order or undo restarts it. */
export function scheduleAutoEnd() {
  // Drills teach ending the turn by hand, so auto end turn waits for real battles.
  const cardLeft = cardStillActs();
  const idle = settings.autoEndTurn && !tutorial && endTurnSuggested() && !cardLeft && !regimentEntries().some(entry => availableOrders(entry).length);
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

export function animationProgress(): number {
  return activeAnimation ? Math.min(1, (performance.now() - activeAnimation.startedAt) / activeAnimation.duration) : 0;
}
