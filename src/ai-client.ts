// src/ai-client.ts
// The computer's next order, planned in a worker where one can run. Every level is deterministic, so the
// worker and the main-thread fallback always agree.
import { overwatchVolley } from './actions';
import { computerStep, type AIDifficulty } from './ai';
import type { AttackResult, GameState } from './types';

/** `volley`: the Stand to volley the order's move set off, if any (see overwatchVolley). */
type Step = { state: GameState; attackResult?: AttackResult; volley?: ReturnType<typeof overwatchVolley> } | null;
interface Job { resolve: (step: Step) => void; reject: (error: unknown) => void; state: GameState; difficulty: AIDifficulty }
let worker: Worker | null | undefined;
let nextId = 0;
const waiting = new Map<number, Job>();

/** Plan on the main thread; a planning error fails the order rather than leaving the battle waiting for it. */
function planHere(job: Job) {
  try { const step = computerStep(job.state, job.difficulty); job.resolve(step && { ...step, volley: overwatchVolley(step.state) }); } catch (error) { job.reject(error); }
}

/** Plan on the main thread from now on, settling whatever the worker still owed. */
function dropWorker() {
  worker?.terminate();
  worker = null;
  for (const [id, job] of waiting) { waiting.delete(id); planHere(job); }
}

function aiWorker(): Worker | null {
  if (worker !== undefined) return worker;
  try {
    worker = new Worker(new URL('./ai-worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (event: MessageEvent<{ id: number; step?: Step; error?: string }>) => {
      const job = waiting.get(event.data.id);
      waiting.delete(event.data.id);
      if (!job) return;
      if (event.data.error !== undefined) job.reject(new Error(event.data.error));
      else job.resolve(event.data.step ?? null);
    };
    worker.onerror = event => { event.preventDefault(); dropWorker(); };
    worker.onmessageerror = () => dropWorker();
  } catch { worker = null; }
  return worker;
}

export function planComputerStep(state: GameState, difficulty: AIDifficulty): Promise<Step> {
  const planner = aiWorker();
  return new Promise((resolve, reject) => {
    const job = { resolve, reject, state, difficulty };
    if (!planner) { planHere(job); return; }
    const id = nextId++;
    waiting.set(id, job);
    try { planner.postMessage({ id, state, difficulty }); } catch { dropWorker(); }
  });
}
