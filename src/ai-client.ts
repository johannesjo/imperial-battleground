// src/ai-client.ts
// The computer's next order, planned in a worker where one can run. Every level is deterministic, so the
// worker and the main-thread fallback always agree.
import { computerStep, type AIDifficulty } from './ai';
import type { AttackResult, GameState } from './types';

type Step = { state: GameState; attackResult?: AttackResult } | null;
let worker: Worker | null | undefined;
let nextId = 0;
const waiting = new Map<number, { resolve: (step: Step) => void; state: GameState; difficulty: AIDifficulty }>();

/** Plan on the main thread from now on, settling whatever the worker still owed. */
function dropWorker() {
  worker?.terminate();
  worker = null;
  for (const [id, job] of waiting) { waiting.delete(id); job.resolve(computerStep(job.state, job.difficulty)); }
}

function aiWorker(): Worker | null {
  if (worker !== undefined) return worker;
  try {
    worker = new Worker(new URL('./ai-worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (event: MessageEvent<{ id: number; step: Step }>) => {
      const job = waiting.get(event.data.id);
      waiting.delete(event.data.id);
      job?.resolve(event.data.step);
    };
    worker.onerror = event => { event.preventDefault(); dropWorker(); };
  } catch { worker = null; }
  return worker;
}

export function planComputerStep(state: GameState, difficulty: AIDifficulty): Promise<Step> {
  const planner = aiWorker();
  if (!planner) return Promise.resolve(computerStep(state, difficulty));
  return new Promise(resolve => {
    const id = nextId++;
    waiting.set(id, { resolve, state, difficulty });
    try { planner.postMessage({ id, state, difficulty }); } catch { dropWorker(); }
  });
}
