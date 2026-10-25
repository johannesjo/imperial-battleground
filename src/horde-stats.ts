// src/horde-stats.ts
// Run-wide Horde tallies for the final screen, added up battle by battle.
import { flagSquare, getSquare } from './game-state';
import { armyTotals, type AssaultHighlight } from './battle-summary';
import { hordeMarshal, type HordeRun } from './horde';
import type { GameState } from './types';

export interface HordeStats {
  /** Battles won, plus the one that ended the run (lost or abandoned); defeats retried in older versions are not kept. */
  readonly battles: number;
  readonly turns: number;
  /** Enemy regiments destroyed and enemy figures felled. */
  readonly routed: number;
  readonly felled: number;
  /** Blue figures lost. */
  readonly bled: number;
  readonly flags: number;
  readonly marshals: number;
  /** Blue's heaviest single assault and the wave it came in. */
  readonly bestHit: number;
  readonly bestWave: number;
}

export const NO_STATS: HordeStats = { battles: 0, turns: 0, routed: 0, felled: 0, bled: 0, flags: 0, marshals: 0, bestHit: 0, bestWave: 0 };
const STAT_KEYS = Object.keys(NO_STATS) as (keyof HordeStats)[];

/** Well-formed saved tallies, or undefined: they only feed the final screen, so damage never costs the run. */
export function validStats(value: unknown): HordeStats | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const stats = value as Record<string, unknown>;
  return STAT_KEYS.every(k => Number.isSafeInteger(stats[k]) && Number(stats[k]) >= 0) ? value as HordeStats : undefined;
}

/** The run's tallies with one more battle added; a battle still in deployment adds nothing. */
export function tallyBattle(run: HordeRun, opening: GameState, final: GameState, best: AssaultHighlight | null): HordeStats {
  const stats = run.stats ?? NO_STATS;
  if (final.phase === 'deployment' || final.phase === 'scenario-select') return stats;
  const won = final.phase === 'game-over' && final.winner === 1;
  const diff = (player: 1 | 2) => {
    const before = armyTotals(opening, player), after = armyTotals(final, player);
    return { regiments: Math.max(0, before.regiments - after.regiments), figures: Math.max(0, before.strength - after.strength) };
  };
  const red = diff(2), blue = diff(1);
  const flag = won && !!getSquare(final, flagSquare(final, 2))?.units.some(u => u.owner === 1);
  const hit = best?.player === 1 ? best.damage : 0;
  // A held line is won as the turn counter passes the last enemy turn: that turn was never fought.
  return { battles: stats.battles + 1, turns: stats.turns + Math.min(final.turnNumber, final.holdTurns ?? Infinity),
    routed: stats.routed + red.regiments, felled: stats.felled + red.figures, bled: stats.bled + blue.figures,
    flags: stats.flags + (flag ? 1 : 0), marshals: stats.marshals + (won && hordeMarshal(run) ? 1 : 0),
    ...hit > stats.bestHit ? { bestHit: hit, bestWave: run.wave } : { bestHit: stats.bestHit, bestWave: stats.bestWave } };
}

export interface StatTile { readonly value: string; readonly label: string; readonly note?: string }

/** The final screen's tiles, most telling first; tiles with nothing to say are left out. */
export function statTiles(stats: HordeStats, retries = 0): StatTile[] {
  const plural = (n: number, one: string, many = `${one}s`) => n === 1 ? one : many;
  const ratio = stats.bled ? stats.felled / stats.bled : 0;
  return [
    { value: String(stats.routed), label: `${plural(stats.routed, 'Regiment')} routed` },
    { value: String(stats.felled), label: `${plural(stats.felled, 'Figure')} felled` },
    { value: !stats.bled ? (stats.felled ? 'Flawless' : '—') : `${ratio >= 10 ? Math.round(ratio) : ratio.toFixed(1)}:1`,
      label: 'Exchange', note: `${stats.bled} lost` },
    ...stats.bestHit ? [{ value: String(stats.bestHit), label: 'Best assault', note: `Wave ${stats.bestWave}` }] : [],
    { value: String(stats.turns), label: `${plural(stats.turns, 'Turn')} fought`, note: `${stats.battles} ${plural(stats.battles, 'battle')}` },
    ...stats.flags ? [{ value: String(stats.flags), label: `${plural(stats.flags, 'Flag')} taken` }] : [],
    ...stats.marshals ? [{ value: String(stats.marshals), label: `${plural(stats.marshals, 'Marshal')} beaten` }] : [],
    ...retries ? [{ value: String(retries), label: `${plural(retries, 'Retry', 'Retries')}` }] : [],
  ];
}
