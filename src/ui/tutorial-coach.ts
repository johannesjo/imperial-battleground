// src/ui/tutorial-coach.ts
// The guided tutorial and the puzzles: which drill or puzzle is open, the coach beside the board, and the
// way into and out of them. Puzzles reuse the drills' coach, but it only gives the goal, and hints on request.
import type { AttackResult } from '../types';
import type { Feedback } from '../feedback';
import { LANDSCAPE_PHONE_QUERY, setCoachFocus, upperStrip } from '../renderer';
import { regimentArt } from '../card-art';
import { createDeploymentState } from '../deployment';
import { randomTerrain, withTerrain } from '../terrain';
import { SCENARIOS } from '../types';
import { coachGuidance, TUTORIAL, type TutorialLesson, type TutorialView } from '../tutorial';
import { applyPuzzleStep, PUZZLE_LESSONS, PUZZLES, solvePuzzle, type PuzzleStep } from '../puzzles';
import { stateFingerprint } from '../commands';
import { activeAnimation, clearOrders, plannedMove, plannedTarget, queuedCharge, returnToMenu, selectedUnitIds, startBattle, startDrill, state } from '../battle-controller';
import { battleSound, setChoosingMap, setOpponent, setPlayMode } from './menus';
import { commandPanel, launchButton, moveButton, undoButton } from './command-panel';
import { clearHordeRun, dropHorde } from './horde-camp';
import { dropCampaign } from './campaign-map';
import { leaveOnline } from './online-play';
import { canvas, draw, rc, startAnimLoop } from './view';

/** The tutorial drills, or the puzzles. */
type Course = 'drills' | 'puzzles';
const lessonsOf = (course: Course): readonly TutorialLesson[] => course === 'puzzles' ? PUZZLE_LESSONS : TUTORIAL;
/** A puzzle hint: the answer from where it was worked out (null: no win from there), and the board's fingerprint
 *  before each of its steps, so the hint follows the player along the answer, through charges and undos too. */
interface Hint { readonly trail: readonly string[]; readonly steps: readonly PuzzleStep[] | null }
/** The open drill or puzzle: the assaults resolved in it so far, the pending move to the next one, and any hint. */
export let tutorial: { course: Course; index: number; attacks: AttackResult[]; complete: boolean; advance?: ReturnType<typeof setTimeout>;
  hint?: Hint; thinking?: boolean;
  /** A puzzle started over because the turn ended: the fresh board's fingerprint, until the first order. */
  retried?: string } | null = null;
/** Answers worked out so far, by board fingerprint: solving can take a moment on a phone. */
const answers = new Map<string, readonly PuzzleStep[] | null>();
const TUTORIAL_KEY = 'tutorial-complete';
const TUTORIAL_PROGRESS_KEY = 'tutorial-progress';
const PUZZLES_SOLVED_KEY = 'puzzles-solved';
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
/** Puzzles solved this session, kept even where storage is unavailable. */
const solvedHere = new Set<string>();
/** Ids of the puzzles solved on this device. */
function solvedPuzzles(): Set<string> {
  let ids: unknown = [];
  try { ids = JSON.parse(stored(PUZZLES_SOLVED_KEY) ?? '[]'); } catch { /* unreadable: start afresh */ }
  return new Set([...Array.isArray(ids) ? ids.filter(id => typeof id === 'string') : [], ...solvedHere]);
}
/** How many of today's puzzles are solved; ids of puzzles since removed don't count. */
const solvedCount = () => { const solved = solvedPuzzles(); return PUZZLES.filter(p => solved.has(p.id)).length; };
function markSolved(index: number) {
  solvedHere.add(PUZZLES[index]!.id);
  store(PUZZLES_SOLVED_KEY, JSON.stringify([...solvedPuzzles()]));
}
/** The first puzzle not yet solved, or the first one once all are. */
const nextPuzzle = () => Math.max(0, PUZZLES.findIndex(p => !solvedPuzzles().has(p.id)));
export const inPuzzles = () => tutorial?.course === 'puzzles';
/** A battle replaces the tutorial; a pending move to the next drill sees this and stays put. */
export function dropTutorial() { tutorial = null; }
export function noteTutorialAttack(attack: AttackResult) {
  if (tutorial) tutorial.attacks.push(attack);
}
export function startLesson(index: number, course: Course = 'drills') {
  leaveOnline();
  if (tutorial) clearTimeout(tutorial.advance);
  tutorial = { course, index, attacks: [], complete: false };
  clearHordeRun(); dropCampaign(); setPlayMode('solo'); setChoosingMap(false);
  // Drills and puzzles are not real battles: nothing to record or save as a replay.
  startDrill(lessonsOf(course)[index]!.setup());
  draw(); startAnimLoop();
}
/** Starts the open drill or puzzle over. */
function restartLesson() {
  if (tutorial && !activeAnimation) startLesson(tutorial.index, tutorial.course);
}
/** Ending the turn in a drill passes straight back to Blue; in a puzzle the turn was the whole puzzle. */
export function lessonTurnEnded(): 'drill' | 'retry' {
  if (!inPuzzles()) return 'drill';
  restartLesson();
  if (tutorial) tutorial.retried = stateFingerprint(state);
  return 'retry';
}
/** A tap once a drill or puzzle is decided: on to the next one, or out. */
export function lessonDecided() {
  if (!tutorial) return;
  const lessons = lessonsOf(tutorial.course), last = tutorial.index === lessons.length - 1;
  if (tutorial.course === 'puzzles') {
    if (tutorial.complete && !last) startLesson(tutorial.index + 1, 'puzzles');
    else exitTutorial();
    return;
  }
  if (!last) startLesson(tutorial.complete ? tutorial.index + 1 : tutorial.index);
  else if (state.winner === 1) showTutorialComplete();
  else exitTutorial();
}
function progressDots(list: HTMLElement) {
  const key = `${tutorial?.course}:${tutorial?.index}:${tutorial?.complete}`;
  if (list.dataset.key === key) return;
  list.dataset.key = key;
  const solved = solvedPuzzles();
  list.replaceChildren(...lessonsOf(tutorial?.course ?? 'drills').map((_, i) => {
    const dot = document.createElement('li');
    const cleared = tutorial?.course === 'puzzles' ? solved.has(PUZZLES[i]!.id) : i < (tutorial?.index ?? 0);
    dot.className = cleared || (i === tutorial?.index && tutorial.complete) ? 'cleared' : i === tutorial?.index ? 'current' : '';
    return dot;
  }));
}
/** Leaves the tutorial or the puzzles for the menu. Leaving the tutorial early counts as seen too: it will not start by itself again. */
export function exitTutorial() {
  const course = tutorial?.course ?? 'drills';
  if (course === 'drills') store(TUTORIAL_KEY, '1');
  if (tutorial) clearTimeout(tutorial.advance);
  tutorial = null;
  tutorialDoneDialog.close();
  returnToMenu(); draw();
  document.getElementById(course === 'puzzles' ? 'start-puzzles' : 'start-tutorial')!.focus();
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
  return coachGuidance(lessonsOf(tutorial.course)[tutorial.index]!, lessonView(), tutorial.complete);
}
/** The rest of the hinted answer while the board is somewhere along it; off it the hint waits, in case of an undo. */
function currentHint(): Hint['steps'] | undefined {
  const hint = tutorial?.hint;
  if (!hint) return undefined;
  const at = hint.trail.indexOf(stateFingerprint(state));
  return at < 0 ? undefined : hint.steps && hint.steps.slice(at);
}
function lessonView(): TutorialView {
  return { state, attacks: tutorial?.attacks ?? [], selected: selectedUnitIds, target: plannedTarget, move: plannedMove, hint: currentHint() };
}
/** Works out the next step of an answer from the position on the board. */
function showHint() {
  if (!tutorial || tutorial.course !== 'puzzles' || tutorial.complete || tutorial.thinking || activeAnimation || queuedCharge || state.phase !== 'playing') return;
  const session = tutorial, from = state, key = stateFingerprint(from);
  // Whatever was lined up gives way, so the hinted regiments stand out.
  clearOrders();
  session.thinking = true;
  draw();
  // Let the coach say it is thinking before the search holds up the page.
  setTimeout(() => {
    session.thinking = false;
    if (tutorial !== session || stateFingerprint(state) !== key) { draw(); return; }
    if (!answers.has(key)) answers.set(key, solvePuzzle(from));
    const steps = answers.get(key)!;
    const trail = [key];
    let board = from;
    for (const step of steps?.slice(0, -1) ?? []) {
      board = applyPuzzleStep(board, step);
      trail.push(stateFingerprint(board));
    }
    session.hint = { trail, steps };
    draw();
  }, 30);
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
  const lessons = lessonsOf(tutorial.course), puzzles = tutorial.course === 'puzzles';
  const lesson = lessons[tutorial.index]!;
  const last = tutorial.index === lessons.length - 1;
  // Combat plays out before the coach moves on, so the payoff lands with the result.
  const busy = !!activeAnimation || !!queuedCharge;
  const guidance = busy ? null : coachGuidance(lesson, lessonView(), tutorial.complete);
  if (guidance?.done && !tutorial.complete) {
    tutorial.complete = true;
    if (puzzles) markSolved(tutorial.index);
    else store(TUTORIAL_PROGRESS_KEY, String(Math.max(tutorialProgress(), Math.min(tutorial.index + 1, TUTORIAL.length - 1))));
    if (state.phase !== 'game-over') battleSound.cue('ready');
    // Restart the flourish even when the class was already set by an earlier drill.
    coach.classList.remove('celebrate'); void coach.offsetWidth; coach.classList.add('celebrate');
    coach.addEventListener('animationend', () => coach.classList.remove('celebrate'), { once: true });
    // Let the payoff sink in, then move straight on: no button to press between drills.
    const session = tutorial;
    if (last && !puzzles) store(TUTORIAL_KEY, '1');
    // The last puzzle stays on the board: there is nothing to move on to.
    if (!(last && puzzles)) tutorial.advance = setTimeout(() => {
      if (tutorial !== session) return;
      if (last) showTutorialComplete(); else startLesson(session.index + 1, session.course);
    }, last ? 1400 : 2200);
  }
  if (guidance) {
    coach.classList.toggle('done', guidance.done);
    // The note on a reset board lasts until the first order.
    if (tutorial.retried && tutorial.retried !== stateFingerprint(state)) tutorial.retried = undefined;
    const retried = !guidance.done && !tutorial.hint && !!tutorial.retried;
    const text = guidance.done && puzzles && last ? `${guidance.text} ${solvedCount() === PUZZLES.length ? 'Every puzzle solved!' : 'That was the last puzzle.'}`
      : tutorial.thinking ? 'Working out a hint…'
      : retried ? 'The turn ended and Red still stands. The board is reset: try another plan.' : guidance.text;
    // A live region: rewriting the same words would make screen readers announce them again.
    if (coachTask.textContent !== text) coachTask.textContent = text;
  }
  setCoachFocus(guidance && !guidance.done ? { tiles: guidance.tiles ?? [], units: guidance.units, reserve: guidance.reserve, endTurn: ['end', 'launch', 'move'].includes(guidance.control ?? ''), exitLabel: true } : { tiles: [], exitLabel: true });
  setPulse(launchButton, guidance?.control === 'launch');
  setPulse(moveButton, guidance?.control === 'move');
  setPulse(undoButton, guidance?.control === 'undo');
  setPulse(document.getElementById('form-square')!, guidance?.control === 'square');
  setPulse(document.getElementById('coach-restart')!, guidance?.control === 'restart');
  document.getElementById('coach-step')!.textContent = `${tutorial.index + 1}/${lessons.length}`;
  document.getElementById('coach-title')!.textContent = lesson.title;
  coachTip.textContent = lesson.tip;
  progressDots(document.getElementById('coach-progress')!);
  // Once a drill is done the next one follows by itself; eager players can jump straight there.
  coachNext.hidden = (tutorial.complete || puzzles) && last;
  coachNext.textContent = tutorial.complete ? `Next: ${lessons[tutorial.index + 1]?.title} →` : last ? 'Skip' : 'Skip →';
  coachNext.classList.toggle('coach-pulse', tutorial.complete);
  const restart = document.getElementById('coach-restart') as HTMLButtonElement;
  restart.disabled = busy;
  restart.textContent = puzzles ? 'Retry' : 'Restart';
  const hint = document.getElementById('coach-hint') as HTMLButtonElement;
  hint.hidden = !puzzles || tutorial.complete;
  hint.disabled = busy || !!tutorial.thinking || state.phase !== 'playing';
  coach.setAttribute('aria-label', puzzles ? 'Puzzle' : 'Tutorial');
  const exit = document.getElementById('coach-exit')!;
  exit.title = puzzles ? 'Exit puzzles' : 'Exit tutorial';
  exit.setAttribute('aria-label', exit.title);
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
  document.getElementById('help-tutorial-row')!.hidden = inPuzzles() || (state.phase !== 'scenario-select' && !tutorial);
  // Inside a drill the button starts over from the first one.
  document.getElementById('help-tutorial')!.textContent = tutorial ? 'Restart tutorial' : 'Start tutorial';
  const solved = solvedCount();
  document.querySelector('#start-puzzles .mode-text > span')!.textContent = solved
    ? `${solved}/${PUZZLES.length} solved · win in one turn` : `${PUZZLES.length} puzzles · win in one turn`;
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
  document.getElementById('start-puzzles')!.onclick = () => startLesson(nextPuzzle(), 'puzzles');
  document.getElementById('coach-restart')!.onclick = restartLesson;
  document.getElementById('coach-hint')!.onclick = showHint;
  document.getElementById('coach-exit')!.onclick = () => exitTutorial();
  coachNext.onclick = () => {
    if (!tutorial || activeAnimation) return;
    if (tutorial.index < lessonsOf(tutorial.course).length - 1) startLesson(tutorial.index + 1, tutorial.course);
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
    startBattle(withTerrain(createDeploymentState(SCENARIOS[0]!), randomTerrain({ symmetric: true })), true);
    draw();
  };
  tutorialDoneDialog.addEventListener('close', () => { if (tutorial) exitTutorial(); });
}
