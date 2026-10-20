// src/ai-worker.ts
// Plans the computer's orders off the main thread, so the board stays responsive while the deeper levels think.
import { computerStep, type AIDifficulty } from './ai';
import type { GameState } from './types';

self.onmessage = (event: MessageEvent<{ id: number; state: GameState; difficulty: AIDifficulty }>) => {
  const { id, state, difficulty } = event.data;
  // A planning error is reported back, so the order fails instead of never arriving.
  try { postMessage({ id, step: computerStep(state, difficulty) }); }
  catch (error) { postMessage({ id, error: String(error instanceof Error ? error.stack ?? error.message : error) }); }
};
