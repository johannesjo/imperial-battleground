// src/ui/command-panel.ts
// The command panel and battle controls around the board: what the selection can do and why, the
// order buttons, the regiment picker, the options menu, and keyboard shortcuts.
import { Capacitor, registerPlugin } from '@capacitor/core';
import type { PrimaryAction } from '../renderer';
import { LANDSCAPE_PHONE_QUERY, battleButtons, setBarOrders, setPrimaryAction } from '../renderer';
import { IMPACT_TIME } from '../battle-animation';
import { coordinate, armyName, poolName, selectionFeedback, unitName } from '../feedback';
import type { Feedback } from '../feedback';
import { replayBattle } from '../commands';
import { LOSING_TRADE, losingTrade } from '../forecast';
import { flagSquare, getSquare, ordersLeft } from '../game-state';
import { isFast } from '../rules';
import { defenceOrder, isGuard, remainingHealth } from '../combat';
import { armyTotals, flagExposed } from '../battle-summary';
import { HORDE_ARMIES, hordeMarshal, hordeWaveName, troopPowerBonus, troopRank } from '../horde';
import { CAMPAIGN_BATTLES, campaignComplete } from '../campaign';
import { assaultVerb } from '../types';
import { CARDS, cardExpiring, cardUnavailable, feinting, hand } from '../cards';
import { activeAnimation, animationProgress, assaultCandidates, availableOrders, cancelOrders, cardSlot, chooseCard, clearSelection, computeSquarePreviews, cyclePlaybackSpeed, deployMode, handleAction, inputLocked, localArmy, maneuverHistory, modeDialogOpen, movePreview, orderFormSquare, orderStandTo, planAssault, plannedMove, plannedTarget, quickFormation, recording, recordingFailed, regimentEntries, returnSelectedToReserve, scheduleAutoEnd, selectedSquares, selectedUnitIds, selectNextReady, skipAnimation, squareOrderAt, standToOrderAt, squarePreviews, state, undoManeuver } from '../battle-controller';
import { backLabel } from './menus';
import { horde, hordeSaved } from './horde-camp';
import { campaign, campaignSaved } from './campaign-map';
import { tutorial, tutorialGuidance, tutorialHold } from './tutorial-coach';
import { syncOnlineButtons } from './online-play';
import { canvas, draw, rc } from './view';

const status = document.getElementById('battle-hint')!;
export const commandPanel = document.getElementById('command-panel')!;
const commandTitle = document.getElementById('command-title')!;
const tags = document.getElementById('tactical-tags')!;
export const launchButton = document.getElementById('launch-attack') as HTMLButtonElement;
export const moveButton = document.getElementById('confirm-move') as HTMLButtonElement;
const cancelButton = document.getElementById('cancel-selection') as HTMLButtonElement;
const squareButton = document.getElementById('form-square') as HTMLButtonElement;
const standToButton = document.getElementById('stand-to') as HTMLButtonElement;
const quickButton = document.getElementById('quick-formation') as HTMLButtonElement;
const reserveButton = document.getElementById('return-reserve') as HTMLButtonElement;
const info = document.getElementById('battle-info') as HTMLDialogElement;
const commandToggle = document.getElementById('toggle-commands')!;
const optionsToggle = document.getElementById('toggle-options')!;
const speedButton = document.getElementById('speed') as HTMLButtonElement;
export const undoButton = document.getElementById('undo') as HTMLButtonElement;
const nextButton = document.getElementById('next-ready') as HTMLButtonElement;
const cardStrip = document.getElementById('card-strip')!;
const cardButtons = [...cardStrip.querySelectorAll<HTMLButtonElement>('.command-card')];
const UNDO_ICON = undoButton.querySelector('path')!.getAttribute('d')!;
const UNDO_SHIFT = undoButton.querySelector('path')!.getAttribute('transform')!;
const CANCEL_ICON = 'M7 7l10 10M17 7 7 17';
const landscapePhone = window.matchMedia(LANDSCAPE_PHONE_QUERY);
let currentFeedback: Feedback = { title: 'Command the field', summary: 'Select a regiment or an enemy to see what works and why.', reasons: [], tags: [] };
let savingReplay = false;
// On phones the command bar is a single row of buttons. Feedback worth reading right away (forecasts,
// refusals, results) pops up as a note below it; a tap dismisses it and results fade on their own.
const battleNote = document.getElementById('battle-note')!;
let noteKey = '', noteHidden = false, noteTimer = 0;
function showNote(visible: boolean) {
  noteHidden = !visible;
  document.body.classList.toggle('has-note', !!noteKey && visible);
}
export function setFeedback(feedback: Feedback, note: 'pin' | 'brief' | null = null) {
  currentFeedback = feedback;
  const plan = plannedTarget && !activeAnimation ? squarePreviews.get(`${plannedTarget.col},${plannedTarget.row}`) : undefined;
  const breakdown = document.getElementById('attack-breakdown')!;
  document.body.classList.toggle('planning', !!plan);
  breakdown.hidden = !plan;
  breakdown.textContent = plan?.pools?.map(p => `${poolName(p)} ${p.shots} × ${p.power}${p.modifiers.length ? ` (${p.modifiers.join(', ')})` : ''}`).join(' + ') ?? '';
  if (plan?.unitDamage?.some(d => d.wounds > 0)) breakdown.textContent += ` · Wounded figure: ${plan.unitDamage.filter(d => d.wounds > 0).map(d => `${d.figureHp - d.wounds}/${d.figureHp}`).join(', ')}`;
  if (plan && (plan.damagePoints ?? 0) > (plan.healthDamage ?? 0)) breakdown.textContent += ` · ${(plan.damagePoints ?? 0) - (plan.healthDamage ?? 0)} excess damage`;
  const marshal = horde && hordeMarshal(horde);
  // What happened comes first: a phone shows one line and cuts off the rest. The battle's context follows.
  const context = [...campaign && !campaignComplete(campaign) ? [`Battle ${campaign.battle + 1}/${CAMPAIGN_BATTLES.length}`] : [],
    ...horde ? [hordeWaveName(horde.wave), ...marshal ? [marshal.name] : [], ...horde.plan ? [HORDE_ARMIES[horde.plan.army].title] : []] : []];
  commandTitle.textContent = [feedback.title, ...context].join(' · ');
  let summary = feedback.summary;
  if ((horde || campaign) && state.holdTurns && state.phase !== 'game-over') summary = `Hold ${coordinate(flagSquare(state, 1))}: ${Math.min(state.turnNumber - 1, state.holdTurns)}/${state.holdTurns} enemy turns. ${summary}`;
  if ((horde && !hordeSaved) || (campaign && !campaignSaved)) summary += ' Autosave unavailable on this device; keep the game open.';
  // A live region: writing the same words again would make screen readers repeat them.
  if (status.textContent !== summary) status.textContent = summary;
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
  // Drills show Form square only when the coach asks for it.
  squareButton.hidden = !squareOrderAt() || !!activeAnimation || (!!tutorial && tutorialGuidance()?.control !== 'square');
  standToButton.hidden = !standToOrderAt() || !!activeAnimation || !!tutorial;
  quickButton.hidden = state.phase !== 'deployment';
  reserveButton.hidden = state.phase !== 'deployment' || !selectedSquares.length || inputLocked();
  quickButton.hidden ||= inputLocked();
  syncOnlineButtons();
  updateArmyPanel();
}
function updateArmyPanel() {
  // Once the battle is decided there is nothing left to select.
  nextButton.hidden = state.phase === 'game-over';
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
    const spent = !reserve && !unit.advance && ((unit.hasAttacked && !feinting(state, unit)) || (unit.hasMoved && (!isFast(unit) || unit.movedSquares !== 1)));
    button.textContent = `${isGuard(unit) ? 'Guard Cuirassiers' : unitName(unit)} · ${unit.level} · ${reserve ? 'Reserve' : coordinate(position)}${unit.wounds ? ` · ${remainingHealth(unit)} HP` : ''}${!reserve && defenceOrder(getSquare(state, position)!.units)[0]?.id === unit.id ? ' · front' : ''}${unit.shaken ? ' · shaken' : ''}${unit.square ? ' · in square' : ''}${unit.alert ? ' · standing to' : ''}${unit.volleyed ? ' · fired its volley' : ''}${spent ? ' · spent' : orders.length ? ` · ${orders.join(' / ')}` : ' · blocked'}`;
    // Horde and campaign armies carry their experience from battle to battle.
    if (horde || campaign) {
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
export function showInfo(feedback: Feedback) {
  document.getElementById('info-title')!.textContent = feedback.title;
  document.getElementById('info-summary')!.textContent = feedback.summary;
  // Each line once, and none that only repeats the summary above the list.
  const reasons = [...new Set(feedback.reasons)].filter(text => text !== feedback.summary);
  document.getElementById('info-list')!.replaceChildren(...reasons.map(text => {
    const li = document.createElement('li'); li.textContent = text; return li;
  }));
  document.getElementById('close-info')!.textContent = backLabel();
  info.showModal();
  document.getElementById('info-title')!.focus({ preventScroll: true });
  info.querySelector('.sheet-body')!.scrollTop = 0;
}
/** Folds the phone command drawer away, e.g. while a battle animation plays. */
export function closeCommands() {
  document.body.classList.remove('commands-open');
  commandToggle.setAttribute('aria-expanded', 'false');
}
export const optionsOpen = () => document.querySelector('header')!.classList.contains('options-open');
export function closeOptions() {
  document.querySelector('header')!.classList.remove('options-open');
  optionsToggle.setAttribute('aria-expanded', 'false');
}

/** What the main button does while an attack or move is lined up, if anything. */
function primaryAction(): PrimaryAction | null {
  if (state.phase !== 'playing' || activeAnimation || inputLocked() || modeDialogOpen()) return null;
  // A target nobody can reach leaves the button as END TURN: there is nothing to carry out.
  if (plannedTarget && (assaultCandidates.length || selectedUnitIds.length)) {
    const plan = squarePreviews.get(`${plannedTarget.col},${plannedTarget.row}`);
    const verb = assaultVerb(plan?.pools?.map(p => p.type) ?? []);
    if (state.actionPoints <= 0) return { label: 'NO ATTACK ORDERS LEFT', short: 'NO ORDERS', ready: false };
    if (launchButton.disabled || !plan?.pools?.length) return { label: 'CHOOSE ATTACKERS', short: 'CHOOSE', ready: false };
    // Ending the battle outranks every other note on the button.
    if (plan.decides) return plan.decides === state.currentPlayer ? { label: `${verb} · WINS THE BATTLE`, short: `${verb} · WINS`, ready: true }
      : { label: `${verb} · LOSES THE BATTLE`, short: `${verb} · LOSES`, ready: true, warn: true };
    // Spending a battle-long reserve order should never happen unnoticed.
    if (!ordersLeft(state).regular) return { label: `${verb} · USES RESERVE ORDER`, short: `${verb} · RESERVE`, ready: true, warn: losingTrade(plan) };
    if (losingTrade(plan)) return { label: `${verb} · ${LOSING_TRADE}`, short: `${verb} · LOSE MORE`, ready: true, warn: true };
    return { label: `${verb} · ${plan.healthDamage ?? 0} DAMAGE`, short: verb, ready: true };
  }
  if (plannedMove && movePreview) {
    const label = deployMode ? 'DEPLOY HERE' : 'MOVE HERE';
    if (movePreview.loses) return { label: `${label} · LOSES THE BATTLE`, short: `${deployMode ? 'DEPLOY' : 'MOVE'} · LOSES`, ready: true, warn: true };
    return { label: `${label}  →`, short: deployMode ? 'DEPLOY' : 'MOVE', ready: true };
  }
  return null;
}

/** The Command Cards hand: below the board on portrait phones, in the command panel elsewhere. Its room is
 *  kept for the whole battle, so the board does not jump between turns. */
function syncCardStrip() {
  cardStrip.hidden = !state.cards || !!tutorial || state.phase === 'scenario-select';
  if (cardStrip.hidden) return;
  const stage = document.getElementById('stage')!;
  if (rc.mobile && !landscapePhone.matches) { if (cardStrip.previousElementSibling !== stage) stage.after(cardStrip); }
  else if (cardStrip.parentElement !== commandPanel) tags.after(cardStrip);
  // Only the hand of a side commanded on this screen shows: in Solo the computer's stays hidden.
  const local = localArmy();
  cardStrip.classList.toggle('waiting', state.phase !== 'playing' || (local !== null && state.currentPlayer !== local));
  const cards = hand(state), played = state.cards?.played?.slot;
  cardButtons.forEach((button, slot) => {
    const card = cards[slot];
    // A hand is short only between turns; an empty slot keeps its room.
    button.style.visibility = card ? '' : 'hidden';
    if (!card) return;
    const info = CARDS[card];
    if (button.dataset.card !== card) {
      button.dataset.card = card;
      button.querySelector('.card-icon use')!.setAttribute('href', `#card-icon-${card}`);
    }
    const [name, short] = [button.querySelector('strong')!, button.querySelector('span')!];
    if (name.textContent !== info.name) name.textContent = info.name;
    const note = played === slot ? '✓ Played' : info.short;
    if (short.textContent !== note) short.textContent = note;
    const expiring = cardExpiring(state, slot);
    (button.querySelector('.card-expiring') as SVGElement).toggleAttribute('hidden', !expiring);
    button.classList.toggle('played', played === slot);
    button.setAttribute('aria-pressed', String(cardSlot === slot));
    button.setAttribute('aria-disabled', String(played !== slot && !!cardUnavailable(state, card)));
    button.setAttribute('aria-label', `${info.name}: ${info.text}${played === slot ? ' Played this turn.' : expiring ? ' Oldest card: dropped at your next draw unless you play a card.' : ''}`);
    button.title = info.text;
    button.disabled = !!activeAnimation || inputLocked() || state.phase !== 'playing';
  });
}

/** Keeps the battle controls (replay, speed, undo, main button, options) in step with the battle. */
export function syncCommandBar() {
  syncCardStrip();
  (document.getElementById('export-replay') as HTMLButtonElement).disabled = !recording.hasCommands || recordingFailed || savingReplay || !!tutorial;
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
  // Phones keep every order in the bottom bar: Form square and Stand to sit beside Undo, under the thumb.
  const orders = [squareButton, standToButton].filter(button => !button.hidden);
  setBarOrders(rc.mobile ? orders.length : 0);
  const buttons = battleButtons(rc), bounds = canvas.getBoundingClientRect();
  for (const button of [squareButton, standToButton]) {
    if (rc.mobile) { if (button.parentElement !== undoButton.parentElement) undoButton.before(button); }
    else if (button.parentElement !== launchButton.parentElement) cancelButton.before(button);
    const slot = orders.indexOf(button);
    if (rc.mobile && slot >= 0) Object.assign(button.style, { left: `${bounds.left + buttons.orderX + slot * (buttons.orderWidth + 8)}px`,
      top: `${bounds.top + buttons.y}px`, width: `${buttons.orderWidth}px`, height: `${buttons.height}px` });
    else button.removeAttribute('style');
  }
  if (rc.mobile && !undoButton.hidden) {
    Object.assign(undoButton.style, { left: `${bounds.left + buttons.undoX}px`, top: `${bounds.top + buttons.y}px`,
      width: `${buttons.undoWidth}px`, height: `${buttons.height}px` });
  } else undoButton.removeAttribute('style');
  speedButton.disabled = !!activeAnimation;
  undoButton.disabled = !!activeAnimation || inputLocked() || state.phase !== 'playing' || (!cancelSlot && !maneuverHistory.length);
  scheduleAutoEnd();
  commandPanel.style.visibility = state.phase === 'deployment' || state.phase === 'playing' || state.phase === 'game-over' || activeAnimation ? 'visible' : 'hidden';
  document.body.classList.toggle('panel-hidden', commandPanel.style.visibility === 'hidden');
}

const replayExport = registerPlugin<{ save(options: { data: string; filename: string }): Promise<{ cancelled: boolean }> }>('ReplayExport');
async function exportReplay() {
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
}

export function setupCommandPanel() {
  battleNote.onclick = () => showNote(false);
  quickButton.onclick = quickFormation;
  reserveButton.onclick = returnSelectedToReserve;
  document.getElementById('export-replay')!.onclick = exportReplay;
  document.getElementById('inspect')!.onclick = () => showInfo(currentFeedback);
  document.getElementById('close-info')!.onclick = () => info.close();
  document.getElementById('battle-log')!.onclick = () => showInfo({ title: 'Battle log', summary: 'Last 40 actions, most recent first.', reasons: state.combatLog.length ? [...state.combatLog].reverse().map(e => `Turn ${e.turn} — ${e.action}. ${e.details}`) : ['No actions yet.'], tags: [] });
  launchButton.onclick = () => {
    if (plannedTarget) handleAction({ type: 'selectGrid', ...plannedTarget, unitIndex: -1 });
  };
  moveButton.onclick = () => {
    if (plannedMove) handleAction({ type: 'selectGrid', ...plannedMove, unitIndex: -1 });
  };
  squareButton.onclick = orderFormSquare;
  standToButton.onclick = orderStandTo;
  cardButtons.forEach((button, slot) => { button.onclick = () => chooseCard(slot); });
  cancelButton.onclick = cancelOrders;

  commandToggle.onclick = () => {
    const open = document.body.classList.toggle('commands-open');
    commandToggle.setAttribute('aria-expanded', String(open));
  };
  optionsToggle.onclick = () => {
    const open = document.querySelector('header')!.classList.toggle('options-open');
    optionsToggle.setAttribute('aria-expanded', String(open));
    const menu = document.getElementById('options-menu')!, toggle = optionsToggle.getBoundingClientRect();
    // Landscape phones keep the toggle at the foot of the side column: open upwards from there.
    if (rc.mobile && landscapePhone.matches) Object.assign(menu.style, { top: 'auto', bottom: `${window.innerHeight - toggle.top + 6}px` });
    else if (rc.mobile) Object.assign(menu.style, { top: `${toggle.bottom + 6}px`, bottom: '' });
  };

  // A tap outside the open options menu only closes it: it must not also select, attack or end the turn.
  let swallowClickUntil = 0;
  document.addEventListener('pointerdown', event => {
    if (event.isPrimary) swallowClickUntil = 0; // A fresh tap is a real click, even soon after a dragged close.
    const target = event.target as Node;
    if (!optionsOpen() || optionsToggle.contains(target) || document.getElementById('options-menu')!.contains(target)) return;
    closeOptions();
    event.stopPropagation(); event.preventDefault();
    swallowClickUntil = performance.now() + 600;
  }, true);
  document.addEventListener('click', event => {
    if (performance.now() > swallowClickUntil) return;
    swallowClickUntil = 0;
    event.stopPropagation(); event.preventDefault();
  }, true);
  // Entries that open something else close the menu behind them.
  for (const id of ['rules', 'export-replay']) document.getElementById(id)!.addEventListener('click', closeOptions);

  nextButton.onclick = selectNextReady;
  speedButton.onclick = () => {
    if (activeAnimation) return;
    speedButton.textContent = `Speed ${cyclePlaybackSpeed()}×`;
  };
  undoButton.onclick = () => {
    if (undoButton.dataset.mode === 'cancel') { cancelButton.click(); return; }
    undoManeuver();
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
}
