// The in-battle ranked header (opponent, stakes, rated result): when to fetch it and how to retry.
// Kept free of the DOM so the retry rules can be tested; src/ui/online-play.ts supplies the side effects.
import type { MatchRecord } from './online-match';
import type { RankedBattleView } from './ranked';

/** Ranked only: opponent, stakes and rated result, reloaded when the match status, seats or turn change. */
export interface RankedViewState {
  view: RankedBattleView | null;
  /** The key the view was last settled for: loaded, or given up on after `RANKED_VIEW_ATTEMPTS` failures. */
  key: string | null;
  loading: boolean;
  /** Consecutive failures for `failureKey`; a retry timer is pending while `retrying`. */
  failures: number; failureKey: string | null; retrying: boolean;
  resultText: string | null;
}

export interface RankedViewHost {
  /** The match as currently known; snapshots can replace it while a request is in flight. */
  match(): MatchRecord;
  /** False once the player left this battle; nothing is stored or scheduled after that. */
  active(): boolean;
  fetch(): Promise<RankedBattleView>;
  /** A request settled (loaded, failed or gave up): refresh what shows the view. */
  changed(): void;
  schedule(run: () => void, delayMs: number): void;
}

export const RANKED_VIEW_ATTEMPTS = 3;
/** Wait before retry `failures` (1-based): 4s, then 8s. */
export const rankedViewDelay = (failures: number) => 2000 * 2 ** failures;

export const emptyRankedView = (): RankedViewState =>
  ({ view: null, key: null, loading: false, failures: 0, failureKey: null, retrying: false, resultText: null });

// Stakes come from both players' current ratings, which another ranked battle can change at any
// time, so the view is also refreshed every turn, not only on status or seat changes.
export const rankedViewKey = (match: MatchRecord) => `${match.status}|${match.guestPlayer ?? ''}|${match.turnCount}`;

/** The view is current for this match: nothing to wait for before naming the outcome. */
export const rankedViewSettled = (state: RankedViewState, match: MatchRecord) => state.key === rankedViewKey(match) && !state.loading;

/** Fetch the view once per status, seat or turn change. Failures retry with backoff, so a blip at
 *  the end of a battle doesn't hide the rating change; snapshots arriving meanwhile wait for the
 *  pending retry rather than skipping the backoff. */
export async function loadRankedView(state: RankedViewState, host: RankedViewHost, retry = false): Promise<void> {
  const match = host.match();
  const key = rankedViewKey(match);
  if (!match.ranked || state.loading || state.key === key || (state.retrying && !retry)) return;
  if (state.failureKey !== key) { state.failureKey = key; state.failures = 0; }
  state.loading = true;
  let loaded = false;
  try {
    const battle = await host.fetch();
    if (host.active()) state.view = battle;
    loaded = true;
  } catch { /* retried below */ }
  state.loading = false;
  if (!host.active()) return;
  if (loaded || ++state.failures >= RANKED_VIEW_ATTEMPTS) state.key = key;
  else {
    state.retrying = true;
    host.schedule(() => {
      state.retrying = false;
      if (host.active()) void loadRankedView(state, host, true);
    }, rankedViewDelay(state.failures));
  }
  host.changed();
  // The match may have changed while this request was in flight.
  if (state.key === key && rankedViewKey(host.match()) !== key) void loadRankedView(state, host);
}
