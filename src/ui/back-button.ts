// src/ui/back-button.ts
// Android's system back gesture: it steps back one layer at a time (a dialog, a menu, a selection, the screen)
// instead of closing the app. Only the Android app with the App plugin sends it; elsewhere this does nothing.
import { Capacitor } from '@capacitor/core';
import { App } from '@capacitor/app';
import { activeAnimation, battleResumable, cancelOrders, computerRunning, handleAction, plannedMove, plannedTarget, returnToMenu, selectedUnitIds, skipAnimation, state } from '../battle-controller';
import { choosingMap } from './menus';
import { closeCommands, closeOptions, optionsOpen } from './command-panel';
import { exitTutorial, tutorial } from './tutorial-coach';
import { horde } from './horde-camp';
import { campaign } from './campaign-map';
import { leaveOnlineBattle, online } from './online-play';
import { draw } from './view';

const button = (id: string) => document.getElementById(id) as HTMLButtonElement;
const shown = (element: HTMLElement) => !element.hidden && element.offsetParent !== null;

/** Closes the topmost dialog the way its own way-back button would; returns whether one was open. */
function closeDialog(): boolean {
  // Privacy opens over How to play and Ranked, and the Open Field briefing over the Horde camp, so they go first.
  const over = (dialog: HTMLDialogElement) => Number(dialog.id === 'privacy' || dialog.id === 'open-field-intro');
  const open = [...document.querySelectorAll<HTMLDialogElement>('dialog[open]')].sort((a, b) => over(b) - over(a))[0];
  if (!open) return false;
  // The camp and the campaign map refuse a plain close: back leaves them as their Save & exit or Main menu does.
  if (open.id === 'horde-camp') (shown(button('horde-camp-pause')) ? button('horde-camp-pause') : button('horde-leave')).click();
  else if (open.id === 'campaign') button('campaign-exit').click();
  else open.close();
  return true;
}

function goBack() {
  if (closeDialog()) return;
  if (optionsOpen()) { closeOptions(); return; }
  if (document.body.classList.contains('commands-open')) { closeCommands(); return; }
  if (state.phase === 'scenario-select') {
    if (choosingMap) button('back-to-modes').click();
    else void App.minimizeApp();
    return;
  }
  if (skipAnimation() || activeAnimation || computerRunning) return;
  if (tutorial) { exitTutorial(); return; }
  if (state.phase === 'game-over') { handleAction({ type: 'tap', x: 0, y: 0 }); return; }
  if (selectedUnitIds.length || plannedTarget || plannedMove) { cancelOrders(); return; }
  // Horde and campaign battles save and leave, as their Save & exit button does.
  if ((horde || campaign) && shown(button('horde-pause'))) { button('horde-pause').click(); return; }
  if (online) { leaveOnlineBattle(); return; }
  // Solo and Pass & Play battles are saved as they are played (deployment aside) and can be resumed from the menu.
  if (window.confirm(battleResumable() ? 'Leave this battle? You can resume it from the menu.' : 'Leave this battle? It will be lost.')) { returnToMenu(); draw(); }
}

export function setupBackButton() {
  if (Capacitor.getPlatform() !== 'android' || !Capacitor.isPluginAvailable('App')) return;
  void App.addListener('backButton', goBack);
}
