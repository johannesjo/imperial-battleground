// src/__tests__/combat.test.ts
import { describe, expect, test } from 'bun:test';
import {
  calculateBonuses,
  calculatePower,
  getArtilleryPower,
  distributeDamage,
  figureHp,
  remainingHealth,
} from '../combat';
import { createUnit } from '../game-state';
import type { Unit } from '../types';
import { BASE_POWER, MIN_POWER, MAX_POWER, FIGURE_HP } from '../types';

describe('calculateBonuses', () => {
  test('no bonuses for single infantry from one square', () => {
    const attackers = new Map<string, Unit[]>();
    attackers.set('1,1', [createUnit('infantry', 1, 2)]);
    const bonuses = calculateBonuses(attackers);
    expect(bonuses).toEqual([]);
  });

  test('combined arms 2 for two different types', () => {
    const attackers = new Map<string, Unit[]>();
    attackers.set('1,1', [
      createUnit('infantry', 1, 2),
      createUnit('cavalry', 1, 2),
    ]);
    const bonuses = calculateBonuses(attackers);
    expect(bonuses).toContain('combined-arms-2');
  });

  test('combined arms 3 for all three types', () => {
    const attackers = new Map<string, Unit[]>();
    attackers.set('1,1', [
      createUnit('infantry', 1, 2),
      createUnit('cavalry', 1, 2),
      createUnit('artillery', 1, 2),
    ]);
    const bonuses = calculateBonuses(attackers);
    expect(bonuses).toContain('combined-arms-3');
    expect(bonuses).not.toContain('combined-arms-2');
  });

  test('flanking 2 for attacks from 2 columns', () => {
    const attackers = new Map<string, Unit[]>();
    attackers.set('0,1', [createUnit('infantry', 1, 2)]);
    attackers.set('1,0', [createUnit('infantry', 1, 2)]);
    const bonuses = calculateBonuses(attackers);
    expect(bonuses).toContain('flanking-2');
  });

  test('flanking 3 for attacks from 3 columns', () => {
    const attackers = new Map<string, Unit[]>();
    attackers.set('0,1', [createUnit('infantry', 1, 2)]);
    attackers.set('1,0', [createUnit('infantry', 1, 2)]);
    attackers.set('2,1', [createUnit('infantry', 1, 2)]);
    const bonuses = calculateBonuses(attackers);
    expect(bonuses).toContain('flanking-3');
  });

  test('flanking includes two squares in the same column', () => {
    const attackers = new Map<string, Unit[]>();
    attackers.set('1,0', [createUnit('infantry', 1, 2)]);
    attackers.set('1,2', [createUnit('infantry', 1, 2)]);
    const bonuses = calculateBonuses(attackers);
    expect(bonuses).toContain('flanking-2');
    expect(bonuses).not.toContain('flanking-3');
  });

  test('cavalry charge when cavalry moved 1 square', () => {
    const cav = createUnit('cavalry', 1, 2);
    cav.hasMoved = true;
    cav.movedSquares = 1;
    const attackers = new Map<string, Unit[]>();
    attackers.set('1,1', [cav]);
    const bonuses = calculateBonuses(attackers);
    expect(bonuses).toContain('cavalry-charge');
  });

  test('no cavalry charge when cavalry did not move', () => {
    const cav = createUnit('cavalry', 1, 2);
    const attackers = new Map<string, Unit[]>();
    attackers.set('1,1', [cav]);
    const bonuses = calculateBonuses(attackers);
    expect(bonuses).not.toContain('cavalry-charge');
  });
});

describe('calculatePower', () => {
  test('base power with no bonuses', () => {
    expect(calculatePower([])).toBe(BASE_POWER);
  });

  test('adds bonus values correctly', () => {
    expect(calculatePower(['combined-arms-2'])).toBe(BASE_POWER + 6);
    expect(calculatePower(['cavalry-charge'])).toBe(BASE_POWER + 6);
  });

  test('stacks multiple bonuses (clamped to max)', () => {
    expect(calculatePower(['combined-arms-3', 'flanking-3', 'cavalry-charge']))
      .toBe(MAX_POWER); // 16+10+20+6 = 52, clamped to 36
  });

  test('clamps to minimum 2', () => {
    expect(calculatePower([])).toBeGreaterThanOrEqual(MIN_POWER);
  });

  test('clamps to maximum 36', () => {
    expect(calculatePower([
      'combined-arms-3', 'flanking-3', 'cavalry-charge',
    ])).toBeLessThanOrEqual(MAX_POWER);
  });
});

describe('deterministic damage allocation', () => {
  test('screens guns, preserves wounds and spills only after destruction', () => {
    const gun = createUnit('artillery', 2, 3), infantry = createUnit('infantry', 2, 2);
    const result = distributeDamage(88, [gun, infantry]);
    expect(result.map(d => d.unitId)).toEqual([infantry.id, gun.id]);
    expect(result[0]).toMatchObject({ damage: 2, healthDamage: 80, destroyed: true });
    expect(result[1]).toMatchObject({ damage: 0, healthDamage: 8, wounds: 8, remainingHealth: 112 });
  });
  test('Horde Veterans and Elites have hardier figures', () => {
    const recruit = createUnit('infantry', 1, 3);
    const veteran = { ...recruit, experience: 2 }, elite = { ...recruit, experience: 6 };
    expect([recruit, veteran, elite].map(figureHp)).toEqual([40, 45, 60]);
    expect(figureHp({ ...recruit, experience: 5 })).toBe(45);
    expect(remainingHealth({ ...elite, wounds: 10 })).toBe(170);
    expect(distributeDamage(80, [recruit])[0]).toMatchObject({ damage: 2, wounds: 0, figureHp: 40 });
    expect(distributeDamage(80, [veteran])[0]).toMatchObject({ damage: 1, wounds: 35, remainingHealth: 55, figureHp: 45 });
    expect(distributeDamage(80, [elite])[0]).toMatchObject({ damage: 1, wounds: 20, remainingHealth: 100, figureHp: 60 });
  });
  test('arrival order breaks same-type ties and excess damage is capped', () => {
    const first = createUnit('infantry', 2, 1), second = createUnit('infantry', 2, 1);
    expect(distributeDamage(16, [second, first])[0]!.unitId).toBe(second.id);
    expect(distributeDamage(200, [first, second]).reduce((n, d) => n + d.healthDamage, 0)).toBe(80);
  });
});

describe('combined arms with selective attackers', () => {
  test('single unit type yields no combined arms', () => {
    const attackers = new Map<string, Unit[]>();
    attackers.set('1,1', [createUnit('infantry', 1, 2)]);
    const bonuses = calculateBonuses(attackers);
    const hasCombinedArms = bonuses.some(b => b.startsWith('combined-arms'));
    expect(hasCombinedArms).toBe(false);
  });

  test('cavalry charge applies with single cavalry', () => {
    const cav = createUnit('cavalry', 1, 2);
    cav.hasMoved = true;
    cav.movedSquares = 1;
    const attackers = new Map<string, Unit[]>();
    attackers.set('1,1', [cav]);
    const bonuses = calculateBonuses(attackers);
    expect(bonuses).toContain('cavalry-charge');
    expect(bonuses).not.toContain('combined-arms-2');
    expect(bonuses).not.toContain('combined-arms-3');
  });

  test('all bonuses stack: combined-arms-3 + flanking-2 + cavalry-charge', () => {
    const cav = createUnit('cavalry', 1, 2);
    cav.hasMoved = true;
    cav.movedSquares = 1;
    const attackers = new Map<string, Unit[]>();
    attackers.set('1,1', [
      createUnit('infantry', 1, 2),
      cav,
      createUnit('artillery', 1, 2),
    ]);
    attackers.set('0,1', [createUnit('infantry', 1, 2)]);
    const bonuses = calculateBonuses(attackers);

    expect(bonuses).toContain('combined-arms-3');
    expect(bonuses).toContain('flanking-2');
    expect(bonuses).toContain('cavalry-charge');

    const power = calculatePower(bonuses);
    expect(power).toBe(MAX_POWER); // 16+10+10+6 = 42, capped at MAX_POWER
  });

  test('no cavalry charge when cavalry moved 2 squares', () => {
    const cav = createUnit('cavalry', 1, 2);
    cav.hasMoved = true;
    cav.movedSquares = 2;
    const attackers = new Map<string, Unit[]>();
    attackers.set('1,1', [cav]);
    const bonuses = calculateBonuses(attackers);
    expect(bonuses).not.toContain('cavalry-charge');
  });
});

describe('getArtilleryPower', () => {
  test('distance 1 (adjacent): 12 damage per gun', () => {
    expect(getArtilleryPower(1)).toBe(12);
    expect(getArtilleryPower(1) / FIGURE_HP).toBeCloseTo(0.3);
  });

  test('distance 2: 20 damage per gun', () => {
    expect(getArtilleryPower(2)).toBe(20);
    expect(getArtilleryPower(2) / FIGURE_HP).toBeCloseTo(0.5);
  });

  test('distance 3: 6 damage per gun', () => {
    expect(getArtilleryPower(3)).toBe(6);
    expect(getArtilleryPower(3) / FIGURE_HP).toBeCloseTo(0.15);
  });

  test('distance 0 or invalid returns 0', () => {
    expect(getArtilleryPower(0)).toBe(0);
    expect(getArtilleryPower(5)).toBe(0);
  });
});
