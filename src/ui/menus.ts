// src/ui/menus.ts
// The main menu and the map menu: which kind of battle is being set up, the options menu settings,
// sound, and the rules and privacy dialogs.
import { Capacitor } from '@capacitor/core';
import type { AIDifficulty } from '../ai';
import { BattleSound } from '../sound';
import { BattleHaptics } from '../haptics';
import { loadSettings, saveSettings } from '../settings';
import { screenToScenario } from '../renderer';
import { SCENARIOS } from '../types';
import { resumeBattle, state } from '../battle-controller';
import { battleSaveSummary } from '../battle-save';
import { canvas, draw, rc } from './view';

/** Set once the Open Field briefing has been shown on this device. */
const OPEN_FIELD_INTRO_KEY = 'open-field-intro';
function seen(key: string): boolean {
  try { return localStorage.getItem(key) === '1'; } catch { return true; }
}
function remember(key: string): void {
  try { localStorage.setItem(key, '1'); } catch { /* shown again next session */ }
}

/** Who commands the armies: the computer, two players at one screen, or an online opponent. */
export type PlayMode = 'solo' | 'local' | 'online' | 'ranked';
export let solo = true;
export let onlineMode = false;
export let rankedMode = false;
export let choosingMap = false;
export let hoveredScenario: number | null = null;
export const settings = loadSettings();
/** The computer's level in the battle being set up or fought: the saved choice, a resumed Horde run's own
 *  level, or Recruit for the battle that follows the tutorial. The Daily March ignores it. */
export let opponent: AIDifficulty = settings.difficulty;
export const battleSound = new BattleSound();
export const battleHaptics = new BattleHaptics();
battleHaptics.enabled = settings.haptics;
/** The sound setting; a saved "on" starts the audio at the first tap, as browsers require. */
let sound = settings.sound;

const playMenu = document.getElementById('play-menu')!;
const soundButton = document.getElementById('sound') as HTMLButtonElement;
const difficultyButtons = [...document.querySelectorAll<HTMLButtonElement>('[data-difficulty]')];
const resumeButton = document.getElementById('resume-battle') as HTMLButtonElement;
const LEVEL_NAMES: Record<AIDifficulty, string> = { recruit: 'Recruit', veteran: 'Veteran', marshal: 'Marshal', emperor: 'Emperor' };

export function setPlayMode(mode: PlayMode) {
  solo = mode === 'solo';
  onlineMode = mode === 'online' || mode === 'ranked';
  rankedMode = mode === 'ranked';
}
export function setChoosingMap(choosing: boolean) { choosingMap = choosing; }
/** The label for a dialog's way back: to the battle when one is on, otherwise just back to where the player was. */
export const backLabel = () => ['deployment', 'playing'].includes(state.phase) ? 'Back to battle' : 'Back';
export function setOpponent(level: AIDifficulty) { opponent = level; }

/** Moves on from the play menu to choosing a map for `mode`. */
export function chooseMap(mode: PlayMode) {
  setPlayMode(mode);
  opponent = settings.difficulty;
  choosingMap = true;
  hoveredScenario = null;
  draw();
  document.getElementById('back-to-modes')!.focus();
}

/** Shows the play menu or the map menu to match the battle state; returns whether the play menu is up. */
export function syncMenus(): boolean {
  const choosingMode = state.phase === 'scenario-select' && !choosingMap;
  document.body.classList.toggle('choosing-modes', choosingMode);
  playMenu.hidden = !choosingMode;
  if (choosingMode) syncResume();
  document.getElementById('map-menu')!.hidden = state.phase !== 'scenario-select' || !choosingMap;
  document.getElementById('map-menu')!.dataset.mode = rankedMode ? 'ranked' : onlineMode ? 'online' : solo ? 'solo' : 'local';
  const hint = onlineMode ? 'Multiplayer · Choose a battle, then invite a friend' : solo ? 'Solo · Choose a battle' : 'Pass & Play · Choose a battle';
  const modeHint = document.getElementById('mode-hint')!;
  if (modeHint.textContent !== hint) modeHint.textContent = hint; // A live region: only changes are announced.
  document.getElementById('difficulty-label')!.hidden = !solo || state.phase !== 'scenario-select';
  // The Open Field is a local variant: online and ranked battles stay classic.
  document.getElementById('battle-variants')!.hidden = onlineMode;
  syncVariants();
  syncDifficulty();
  return choosingMode;
}

/** The Open Field toggle; Horde runs set the same setting from their commander screen. */
function syncVariants() {
  const sync = (id: string, on: boolean, note: string) => {
    document.getElementById(id)!.setAttribute('aria-pressed', String(on));
    const element = document.getElementById(`${id}-note`)!;
    if (element.textContent !== note) element.textContent = note;
  };
  sync('open-field', settings.openField, settings.openField ? 'On · 4×5, charges shove, long guns' : 'Off · classic 3×4 board');
}

/** The first time the Open Field is switched on, say what the wider field changes; How to play keeps the full rules. */
export function introduceOpenField() {
  if (seen(OPEN_FIELD_INTRO_KEY)) return;
  remember(OPEN_FIELD_INTRO_KEY);
  const intro = document.getElementById('open-field-intro') as HTMLDialogElement;
  intro.showModal();
  // Open at the top so short landscape phones show the heading first, as the tutorial's closing dialog does.
  document.getElementById('close-open-field-intro')!.focus({ preventScroll: true });
  intro.scrollTop = 0;
}

/** The Resume card shows while a Solo or Pass & Play battle is saved on this device. */
function syncResume() {
  const saved = battleSaveSummary();
  resumeButton.hidden = !saved;
  if (!saved) return;
  const note = `${saved.mode === 'solo' ? `Solo · ${LEVEL_NAMES[saved.difficulty]}` : 'Pass & Play'} · Turn ${saved.turn}`;
  const element = document.getElementById('resume-battle-note')!;
  if (element.textContent !== note) element.textContent = note;
}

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
    const note = document.getElementById('difficulty-note')!;
    if (checked && note.textContent !== button.dataset.note) note.textContent = button.dataset.note ?? '';
  }
}

export function setupMenus() {
  // Map cards light up under the pointer on desktop.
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
  resumeButton.onclick = () => {
    if (!resumeBattle()) window.alert('This battle could not be resumed. It was saved by another version of the game or is damaged.');
    draw();
  };
  playMenu.querySelectorAll<HTMLButtonElement>('[data-mode]').forEach(button => {
    button.onclick = () => chooseMap(button.dataset.mode as PlayMode);
  });
  document.getElementById('back-to-modes')!.onclick = () => {
    choosingMap = false;
    draw();
    const mode = onlineMode ? 'online' : solo ? 'solo' : 'local';
    if (rankedMode) document.getElementById('play-ranked')!.focus();
    else playMenu.querySelector<HTMLButtonElement>(`[data-mode="${mode}"]`)!.focus();
  };
  const help = document.getElementById('help') as HTMLDialogElement;
  for (const id of ['rules', 'menu-rules']) document.getElementById(id)!.onclick = () => {
    document.getElementById('close-help')!.textContent = backLabel();
    help.showModal();
    help.querySelector('.sheet-body')!.scrollTop = 0;
  };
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
  if (Capacitor.getPlatform() === 'android') {
    // On the web address, which is this game's own host, the shell would swap this game for Lances Down in its only WebView.
    (document.getElementById('menu-more-games') as HTMLAnchorElement).href =
      'https://play.google.com/store/apps/details?id=de.thefrontend.lancesdown&referrer=utm_source%3Dimperial-battleground%26utm_medium%3Dmore-games';
  }
  const syncSound = () => {
    soundButton.textContent = sound ? 'Sound on' : 'Sound off';
    soundButton.setAttribute('aria-pressed', String(sound));
  };
  syncSound();
  soundButton.onclick = async () => {
    soundButton.disabled = true;
    sound = await battleSound.setEnabled(!sound);
    settings.sound = sound; saveSettings(settings);
    syncSound();
    soundButton.disabled = false;
    if (sound) battleSound.cue('ready');
  };
  if (sound) {
    // Audio may only start from a tap; the first one anywhere turns the saved sound back on.
    // A touch only counts as a user gesture once the finger lifts, hence pointerup.
    const start = async () => { if (sound) { sound = await battleSound.setEnabled(true); syncSound(); } };
    document.addEventListener('pointerup', start, { once: true, capture: true });
  }
  const hapticsButton = document.getElementById('haptics') as HTMLButtonElement;
  const syncHaptics = () => {
    hapticsButton.textContent = `Vibration ${settings.haptics ? 'on' : 'off'}`;
    hapticsButton.setAttribute('aria-pressed', String(settings.haptics));
  };
  hapticsButton.onclick = () => {
    settings.haptics = battleHaptics.enabled = !settings.haptics;
    saveSettings(settings); syncHaptics();
    battleHaptics.buzz('hit');
  };
  syncHaptics();
  document.getElementById('close-open-field-intro')!.onclick = () => (document.getElementById('open-field-intro') as HTMLDialogElement).close();
  document.getElementById('open-field')!.onclick = () => {
    settings.openField = !settings.openField; saveSettings(settings); syncVariants();
    if (settings.openField) introduceOpenField();
  };
  syncVariants();
  settingToggle('quick-battles', 'quickBattles', 'Quick battles');
  settingToggle('auto-end-turn', 'autoEndTurn', 'Auto end turn');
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
}

function settingToggle(id: string, key: 'quickBattles' | 'autoEndTurn', label: string) {
  const button = document.getElementById(id) as HTMLButtonElement;
  const sync = () => {
    button.textContent = `${label} ${settings[key] ? 'on' : 'off'}`;
    button.setAttribute('aria-pressed', String(settings[key]));
  };
  button.onclick = () => { settings[key] = !settings[key]; saveSettings(settings); sync(); draw(); };
  sync();
}
