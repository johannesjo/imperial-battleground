// src/ai-worker.ts
// Plans the computer's orders off the main thread, so the board stays responsive while the deeper levels think.
import { overwatchVolley } from './actions';
import { computerStep, type AIDifficulty } from './ai';
import type { GameState } from './types';

self.onmessage = (event: MessageEvent<{ id: number; state: GameState; difficulty: AIDifficulty }>) => {
  const { id, state, difficulty } = event.data;
  // A planning error is reported back, so the order fails instead of never arriving.
  // A Stand to volley is kept beside the state it led to, which posting copies: send it along.
  try { const step = computerStep(state, difficulty); postMessage({ id, step: step && { ...step, volley: overwatchVolley(step.state) } }); }
  catch (error) { postMessage({ id, error: String(error instanceof Error ? error.stack ?? error.message : error) }); }
};
