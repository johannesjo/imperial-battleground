// src/ui/menus.ts
// The main menu and the map menu: which kind of battle is being set up, the options menu settings,
// sound, and the rules and privacy dialogs.
import { Capacitor } from '@capacitor/core';
import type { AIDifficulty } from '../ai';
import { BattleSound } from '../sound';
import { loadSettings, saveSettings } from '../settings';
import { screenToScenario } from '../renderer';
import { SCENARIOS } from '../types';
import { state } from '../battle-controller';
import { canvas, draw, rc } from './view';

/** Who commands the armies: the computer, two players at one screen, or an online opponent. */
export type PlayMode = 'solo' | 'local' | 'online' | 'ranked';
export let solo = true;
export let onlineMode = false;
export let rankedMode = false;
export let choosingMap = false;
export let hoveredScenario: number | null = null;
export const settings = loadSettings();
export const battleSound = new BattleSound();
let sound = false;

const playMenu = document.getElementById('play-menu')!;
const difficultySelect = document.getElementById('difficulty') as HTMLSelectElement;
const soundButton = document.getElementById('sound') as HTMLButtonElement;

export function setPlayMode(mode: PlayMode) {
  solo = mode === 'solo';
  onlineMode = mode === 'online' || mode === 'ranked';
  rankedMode = mode === 'ranked';
}
export function setChoosingMap(choosing: boolean) { choosingMap = choosing; }
export function difficulty(): AIDifficulty { return difficultySelect.value as AIDifficulty; }
export function setDifficulty(value: AIDifficulty) { difficultySelect.value = value; }

/** Moves on from the play menu to choosing a map for `mode`. */
export function chooseMap(mode: PlayMode) {
  setPlayMode(mode);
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
  document.getElementById('map-menu')!.hidden = state.phase !== 'scenario-select' || !choosingMap;
  document.getElementById('mode-hint')!.textContent = onlineMode
    ? rankedMode ? 'Ranked · Choose a map to invite an Android opponent' : 'Multiplayer · Choose a map to invite a friend'
    : solo ? 'Solo · Choose a map' : 'Pass & Play · Choose a map';
  document.getElementById('difficulty-label')!.hidden = !solo || state.phase !== 'scenario-select';
  return choosingMode;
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
  for (const id of ['rules', 'menu-rules']) document.getElementById(id)!.onclick = () => help.showModal();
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
  soundButton.setAttribute('aria-pressed', 'false');
  soundButton.onclick = async () => {
    soundButton.disabled = true;
    sound = await battleSound.setEnabled(!sound);
    soundButton.textContent = sound ? 'Sound on' : 'Sound off';
    soundButton.setAttribute('aria-pressed', String(sound));
    soundButton.disabled = false;
    if (sound) battleSound.cue('ready');
  };
  settingToggle('quick-battles', 'quickBattles', 'Quick battles');
  settingToggle('auto-end-turn', 'autoEndTurn', 'Auto end turn');
  document.addEventListener('visibilitychange', () => { if (document.hidden) battleSound.stop(); else battleSound.resume(); });
  document.addEventListener('pointerdown', () => battleSound.resume());
  document.addEventListener('click', event => {
    const button = (event.target as Element).closest('button');
    if (button && button !== soundButton && !button.disabled) battleSound.cue(
      ['cancel-selection', 'return-reserve', 'undo', 'close-info', 'close-help', 'close-privacy'].includes(button.id) ? 'cancel' : 'select');
  });
}

function settingToggle(id: string, key: keyof typeof settings, label: string) {
  const button = document.getElementById(id) as HTMLButtonElement;
  const sync = () => {
    button.textContent = `${label} ${settings[key] ? 'on' : 'off'}`;
    button.setAttribute('aria-pressed', String(settings[key]));
  };
  button.onclick = () => { settings[key] = !settings[key]; saveSettings(settings); sync(); draw(); };
  sync();
}
