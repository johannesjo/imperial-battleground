// src/ui/view.ts
// The battlefield canvas: its size, the draw pass that keeps the page in step with the battle, and
// the animation loop.
import type { RenderContext } from '../renderer';
import { createRenderContext, render, renderHandoff, renderGameOver, renderScenarioSelect, setAnimTime, pixelRatio } from '../renderer';
import { syncWeatherAir } from '../render/weather';
import { victoryReason } from '../battle-summary';
import { deploymentView } from '../deployment';
import { boardCols, boardRows } from '../game-state';
import { SCENARIOS } from '../types';
import { activeAnimation, animationProgress, announceResult, persistBattle, assaultCandidates, chargeTargets, completeAnimation, computeSquarePreviews, endTurnSuggested, inputLocked, isFlipped, localArmy, movePreview, narrateAnimation, plannedTarget, selectedSquares, selectedUnitIds, squarePreviews, state, validAttacks, validMoves } from '../battle-controller';
import { choosingMap, hoveredScenario, syncMenus } from './menus';
import { syncCommandBar } from './command-panel';
import { campAfterBattle, syncHordeControls } from './horde-camp';
import { campaignAfterBattle, syncCampaignButton } from './campaign-map';
import { syncTutorial, tutorial } from './tutorial-coach';
import { syncRankedNote } from './online-play';

export const canvas = document.getElementById('game') as HTMLCanvasElement;
export let rc: RenderContext;

function resize() {
  const dpr = pixelRatio();
  const bounds = document.getElementById('stage')!.getBoundingClientRect();
  canvas.width = bounds.width * dpr;
  canvas.height = bounds.height * dpr;
  canvas.style.width = bounds.width + 'px';
  canvas.style.height = bounds.height + 'px';
}

/** Sized for the battle on screen: its phase and its board (the Open Field's is wider). */
const battleContext = () => createRenderContext(canvas, state.phase === 'deployment', boardCols(state), boardRows(state));

export function setupView() {
  resize();
  rc = battleContext();
  // Recreate render context on resize
  window.addEventListener('resize', () => {
    resize();
    rc = battleContext();
    draw();
  });
}

export function observeStage() {
  new ResizeObserver(() => { resize(); rc = battleContext(); draw(); }).observe(document.getElementById('stage')!);
}

// --- Animation loop ---
// Runs only when something is animating (selection glow, attack anim, handoff/gameover effects)
let animLoopRunning = false;

export function needsAnimation(): boolean {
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

export function startAnimLoop(): void {
  if (animLoopRunning) return;
  animLoopRunning = true;
  requestAnimationFrame(animTick);
}

function animTick(timestamp: number): void {
  if (!animLoopRunning) return;

  setAnimTime(timestamp / 1000);

  if (activeAnimation && animationProgress() >= 1) {
    completeAnimation();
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

export function draw(syncControls = true) {
  announceResult();
  persistBattle();
  // Animation frames repaint canvas and phase feedback without rewriting the control panel.
  if (syncControls) {
    if (rc.deployment !== (state.phase === 'deployment') || rc.cols !== boardCols(state) || rc.rows !== boardRows(state)) rc = battleContext();
    document.body.classList.toggle('deploying', state.phase === 'deployment');
    document.body.classList.toggle('choosing', state.phase === 'scenario-select');
    if (state.phase !== 'scenario-select') canvas.style.cursor = 'default';
    const choosingMode = syncMenus();
    syncHordeControls();
    syncCampaignButton();
    const stage = document.getElementById('stage')!;
    if (stage.hidden !== choosingMode) {
      stage.hidden = choosingMode;
      // Size the canvas before painting a screen that was previously hidden.
      resize();
      rc = battleContext();
    }
    syncRankedNote();
    syncTutorial();
    syncCommandBar();
  }
  narrateAnimation();
  setAnimTime(performance.now() / 1000);
  // The weather's air layer shows only over a battlefield, not over the handoff, result or menu screens.
  const battlefield = state.phase !== 'scenario-select' && state.phase !== 'handoff' && state.phase !== 'deployment-handoff'
    && !(state.phase === 'game-over' && state.winner && !activeAnimation);
  syncWeatherAir(rc, battlefield ? state.weather : null);
  if (state.phase === 'scenario-select') {
    if (choosingMap) renderScenarioSelect(rc, SCENARIOS, hoveredScenario);
    return;
  }
  if (state.phase === 'handoff' || state.phase === 'deployment-handoff') {
    renderHandoff(rc, state.currentPlayer, state.phase === 'deployment-handoff' ? state.openField && state.currentPlayer === 2 ? "Tap to deploy against Blue's line" : 'Tap to arrange your army privately' : 'Tap to begin your turn');
    return;
  }
  if (state.phase === 'game-over' && state.winner && !activeAnimation) {
    renderGameOver(rc, state.winner, victoryReason(state), localArmy() !== null && state.winner !== localArmy());
    campAfterBattle();
    campaignAfterBattle();
    return;
  }
  render(rc, deploymentView(state), validMoves, [...validAttacks, ...chargeTargets], isFlipped(), selectedUnitIds, selectedSquares, activeAnimation, animationProgress(), squarePreviews, plannedTarget, inputLocked(), movePreview, plannedTarget ? assaultCandidates : [], endTurnSuggested());
}
