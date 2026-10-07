import { describe, expect, test } from 'bun:test';
import { createDeploymentState } from '../deployment';
import { CLASSIC_TERRAIN, randomTerrain, terrainOf, withTerrain } from '../terrain';
import { SCENARIOS } from '../types';

/** A deterministic stream so distributions are reproducible. */
function seeded(seed: number): () => number {
  return () => ((seed = Math.imul(seed ^ (seed >>> 15), 2246822507) + 0x9e3779b9 | 0) >>> 0) / 2 ** 32;
}

const features = (map: ReturnType<typeof randomTerrain>) => map.flat().filter(t => t !== 'plain').length;

describe('random terrain', () => {
  test('symmetric fields mirror every feature by rotation', () => {
    const random = seeded(1);
    for (let i = 0; i < 200; i++) {
      const map = randomTerrain({ symmetric: true }, random);
      map.forEach((row, r) => row.forEach((terrain, c) => expect(map[3 - r]![2 - c]).toBe(terrain)));
    }
  });

  test('hills only appear on home rows, where field guns can use them', () => {
    const random = seeded(2);
    for (let i = 0; i < 200; i++) for (const symmetric of [true, false]) {
      const map = randomTerrain({ symmetric }, random);
      expect([map[1], map[2]].flat()).not.toContain('hill');
    }
  });

  test('open fields are as common as one or two features, and three or more are rare', () => {
    const random = seeded(3);
    const tally = [0, 0, 0, 0];
    for (let i = 0; i < 4000; i++) tally[features(randomTerrain({ symmetric: true }, random)) / 2]!++;
    for (const count of tally.slice(0, 3)) expect(count / 4000).toBeGreaterThan(0.25);
    expect(tally[3]! / 4000).toBeLessThan(0.15);

    const horde = [0, 0, 0, 0, 0];
    for (let i = 0; i < 4000; i++) horde[features(randomTerrain({ symmetric: false }, random))]!++;
    for (const count of horde.slice(0, 3)) expect(count / 4000).toBeGreaterThan(0.25);
    expect((horde[3]! + horde[4]!) / 4000).toBeLessThan(0.2);
  });

  test('applies a layout without touching troops; the default field stays classic', () => {
    const state = createDeploymentState(SCENARIOS[1]!);
    expect(terrainOf(state)).toEqual(CLASSIC_TERRAIN);
    const map = randomTerrain({ symmetric: true }, seeded(4));
    const varied = withTerrain(state, map);
    expect(terrainOf(varied)).toEqual(map);
    expect(varied.p1Reserve).toBe(state.p1Reserve);
  });
});
