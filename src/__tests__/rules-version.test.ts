// A tripwire for RULES_VERSION: computer-vs-computer battles, played through the command authority,
// must end exactly as recorded. When this fails, decide why and update GOLDEN:
// - rules changed outcomes: bump RULES_VERSION in src/types.ts, copy the new fingerprint, and follow
//   the rest of the bump checklist in DEPLOYMENT.md ("Rules versions");
// - only the AI changed (it plays these battles): copy the new fingerprint, keep the version.
import { expect, test } from 'bun:test';
import { checkWinCondition, confirmHandoff, endTurn } from '../actions';
import { computerStep } from '../ai';
import { BattleRecording, replayBattle, stateFingerprint } from '../commands';
import { createDeploymentState, quickDeployment } from '../deployment';
import { battleStart, extractFormation } from '../online-core';
import { CLASSIC_TERRAIN, withTerrain, type TerrainMap } from '../terrain';
import { RULES_VERSION, SCENARIOS } from '../types';
import type { GameState, Unit } from '../types';

/** Every battle's fingerprints hashed together, and the rules version they were recorded under. */
const GOLDEN = { rules: 1, fingerprint: 'f18637df-30.47.70' };

// Woods, hills and farmhouses on both halves, so cover, hill guns and garrisons all come into play.
const ROUGH: TerrainMap = [
  ['hill', 'plain', 'woods'],
  ['plain', 'farmhouse', 'woods'],
  ['woods', 'farmhouse', 'plain'],
  ['woods', 'plain', 'hill'],
];
const BATTLES: Array<[number, TerrainMap]> = [[0, CLASSIC_TERRAIN], [1, CLASSIC_TERRAIN], [2, ROUGH]];

/** Unit ids come from a global counter, so rename them to be independent of test order. */
function canonical(state: GameState): GameState {
  const rename = (list: Unit[]) => list.map((u, i) => ({ ...u, id: `${u.owner}-${u.type}-${i}` }));
  return { ...state, p1Reserve: rename(state.p1Reserve), p2Reserve: rename(state.p2Reserve) };
}

function playBattle(scenario: number, terrain: TerrainMap) {
  const deployment = canonical(withTerrain(createDeploymentState(SCENARIOS[scenario]!), terrain));
  let state = battleStart(deployment, extractFormation(quickDeployment(deployment), 1),
    extractFormation(quickDeployment({ ...deployment, currentPlayer: 2 }), 2));
  const recording = new BattleRecording(), seen = { fallback: 0, cornered: 0, advance: 0 };
  const record = (next: GameState, attack?: Parameters<BattleRecording['capture']>[2]) => { recording.capture(state, next, attack); state = next; };
  for (let i = 0; i < 400 && state.phase === 'playing'; i++) {
    const step = computerStep(state, 'veteran');
    if (!step) { record(endTurn(state)); record(confirmHandoff(state)); continue; }
    const attack = step.attackResult, winner = checkWinCondition(step.state);
    if (attack?.retreatMoves?.length) seen.fallback++;
    if (attack?.cornered?.length) seen.cornered++;
    if (attack?.advanceIds?.length) seen.advance++;
    record(winner ? { ...step.state, phase: 'game-over', winner } : step.state, attack);
  }
  expect(state.phase).toBe('game-over');
  // The same battle, rebuilt from its replay alone.
  const frames = replayBattle(JSON.parse(JSON.stringify(recording.export())));
  return { fingerprints: frames.map(stateFingerprint), seen };
}

test('the golden battles still end as recorded; bump RULES_VERSION if rules changed', () => {
  const battles = BATTLES.map(([scenario, terrain]) => playBattle(scenario, terrain));
  // The battles must keep exercising fallbacks, cornered regiments and advances.
  for (const key of ['fallback', 'cornered', 'advance'] as const) expect(battles.reduce((n, b) => n + b.seen[key], 0)).toBeGreaterThan(0);
  const data = JSON.stringify(battles.map(b => b.fingerprints));
  let hash = 2166136261;
  for (let i = 0; i < data.length; i++) hash = Math.imul(hash ^ data.charCodeAt(i), 16777619);
  const fingerprint = `${(hash >>> 0).toString(16).padStart(8, '0')}-${battles.map(b => b.fingerprints.length).join('.')}`;
  expect({ rules: RULES_VERSION, fingerprint }).toEqual(GOLDEN);
});
