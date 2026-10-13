// src/ui/tutorial-coach.ts
// The guided tutorial: which drill is open, the coach that walks the player through it, and the
// way into and out of the drills.
import type { AttackResult } from '../types';
import type { Feedback } from '../feedback';
import { LANDSCAPE_PHONE_QUERY, setCoachFocus, upperStrip } from '../renderer';
import { regimentArt } from '../card-art';
import { createDeploymentState } from '../deployment';
import { randomTerrain, withTerrain } from '../terrain';
import { SCENARIOS } from '../types';
import { coachGuidance, TUTORIAL } from '../tutorial';
import { activeAnimation, plannedMove, plannedTarget, queuedCharge, returnToMenu, selectedUnitIds, startBattle, startDrill, state } from '../battle-controller';
import { battleSound, setChoosingMap, setOpponent, setPlayMode } from './menus';
import { commandPanel, launchButton, moveButton, undoButton } from './command-panel';
import { clearHordeRun, dropHorde } from './horde-camp';
import { dropCampaign } from './campaign-map';
import { leaveOnline } from './online-play';
import { canvas, draw, rc, startAnimLoop } from './view';

/** The guided tutorial: which drill is open, the assaults resolved in it so far, and the pending move to the next drill. */
export let tutorial: { index: number; attacks: AttackResult[]; complete: boolean; advance?: ReturnType<typeof setTimeout> } | null = null;
const TUTORIAL_KEY = 'tutorial-complete';
const TUTORIAL_PROGRESS_KEY = 'tutorial-progress';
const coach = document.getElementById('tutorial-coach')!;
const tutorialDoneDialog = document.getElementById('tutorial-complete') as HTMLDialogElement;
const coachTask = document.getElementById('coach-task')!;
const coachTip = document.getElementById('coach-tip')!;
const coachNext = document.getElementById('coach-next') as HTMLButtonElement;
// Desktop and landscape phones have a side column for the coach; portrait phones float it over the board.
const dockedPanel = window.matchMedia(`(min-width: 900px) and (min-height: 600px), ${LANDSCAPE_PHONE_QUERY}`);
function stored(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}
function store(key: string, value: string) {
  try { localStorage.setItem(key, value); } catch { /* remembered for this session only */ }
}
export const tutorialSeen = () => stored(TUTORIAL_KEY) === '1';
/** The first drill not yet completed, for resuming from the menu. */
export const tutorialProgress = () => Math.min(TUTORIAL.length - 1, Math.max(0, Number(stored(TUTORIAL_PROGRESS_KEY)) || 0));
/** A battle replaces the tutorial; a pending move to the next drill sees this and stays put. */
export function dropTutorial() { tutorial = null; }
export function noteTutorialAttack(attack: AttackResult) {
  if (tutorial) tutorial.attacks.push(attack);
}
export function startLesson(index: number) {
  leaveOnline();
  if (tutorial) clearTimeout(tutorial.advance);
  tutorial = { index, attacks: [], complete: false };
  clearHordeRun(); dropCampaign(); setPlayMode('solo'); setChoosingMap(false);
  // Drills are not real battles: nothing to record or save as a replay.
  startDrill(TUTORIAL[index]!.setup());
  draw(); startAnimLoop();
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
export function exitTutorial() {
  store(TUTORIAL_KEY, '1');
  if (tutorial) clearTimeout(tutorial.advance);
  tutorial = null;
  tutorialDoneDialog.close();
  returnToMenu(); draw();
  document.getElementById('start-tutorial')!.focus();
}
export function showTutorialComplete() {
  if (tutorialDoneDialog.open) return;
  document.getElementById('complete-art')!.replaceChildren(regimentArt({ regiments: [{ type: 'infantry' }, { type: 'cavalry' }, { type: 'artillery' }], badge: '⚑' }));
  tutorialDoneDialog.showModal();
  // Open at the top so short phones show the art and heading first: focusing the button at the bottom scrolled past them.
  document.getElementById('complete-battle')!.focus({ preventScroll: true });
  tutorialDoneDialog.scrollTop = 0;
}
/** What a drill still needs before the player may commit (the attack, or Ready), if anything. */
export function tutorialHold(): string | undefined {
  const guidance = tutorialGuidance();
  return guidance?.done ? undefined : guidance?.hold;
}
export function tutorialGuidance() {
  if (!tutorial || activeAnimation || queuedCharge) return undefined;
  return coachGuidance(TUTORIAL[tutorial.index]!, { state, attacks: tutorial.attacks, selected: selectedUnitIds, target: plannedTarget, move: plannedMove }, tutorial.complete);
}
export const heldBack = (summary: string): Feedback => ({ title: 'Hold your fire!', summary, reasons: [summary], tags: ['Tutorial'] });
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
/** The menu's tutorial badge, the How to play entry and the coach, refreshed on every draw. */
export function syncTutorial() {
  const badge = document.getElementById('tutorial-badge')!, progress = tutorialProgress();
  badge.hidden = tutorialSeen();
  badge.textContent = progress ? `Continue · drill ${progress + 1}` : 'New? Start here';
  document.getElementById('start-tutorial')!.classList.toggle('suggested', !tutorialSeen());
  // Mid-battle the tutorial would abandon the battle, so How to play only offers it from the menu.
  document.getElementById('help-tutorial-row')!.hidden = state.phase !== 'scenario-select' && !tutorial;
  // Inside a drill the button starts over from the first one.
  document.getElementById('help-tutorial')!.textContent = tutorial ? 'Restart tutorial' : 'Start tutorial';
  updateCoach();
}

export function setupTutorial() {
  const help = document.getElementById('help') as HTMLDialogElement;
  document.getElementById('start-tutorial')!.onclick = () => startLesson(tutorialSeen() ? 0 : tutorialProgress());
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
    dropHorde(); dropCampaign(); setPlayMode('solo');
    setOpponent('recruit');
    // The smallest battle against the gentler opponent: one regiment of each kind.
    startBattle(withTerrain(createDeploymentState(SCENARIOS[0]!), randomTerrain({ symmetric: true })));
    draw();
  };
  tutorialDoneDialog.addEventListener('close', () => { if (tutorial) exitTutorial(); });
}
