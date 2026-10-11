import { Capacitor } from '@capacitor/core';
import { battleStateLabel, FORMER_OPPONENT, formatDelta, getRankedClient, nextRank, profileSummary, rankedAvailable, rankProgress, rankedRequest, rankTitle, resultHeadline, signInRanked, timeAgo } from './ranked';
import type { RankedAccount, RankedBattle, RankedLeaderboard, RankedProfile, RankedResult } from './ranked';
import { SCENARIOS } from './types';
import { battlesBadge } from './online-battles';
import { rememberRankedIdentity, validAvatar } from './player-identity';
import { forgetRankedDevice } from './turn-alerts';

type Child = Node | string;
function el(tag: string, className: string | null, ...children: Child[]): HTMLElement {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.append(...children);
  return node;
}
/** Player names come from Play Games: always text, isolated so right-to-left names don't reorder the line. */
const name = (text: string) => el('bdi', null, text);
const mapName = (scenario: number | null) => scenario === null ? null : SCENARIOS[scenario]?.name ?? 'Battle';

/** A Play Games profile picture, or nothing when there is none or it fails to load. */
function avatarImage(url: string | null | undefined): HTMLElement[] {
  if (!validAvatar(url)) return [];
  const picture = Object.assign(document.createElement('img'), { className: 'player-avatar', alt: '', src: url, referrerPolicy: 'no-referrer', decoding: 'async' });
  picture.onerror = () => picture.remove();
  return [picture];
}

export function battleItem(battle: RankedBattle, onOpen: () => void): HTMLElement {
  const opponent = battle.opponent;
  // An older backend sends no state or opponent: show only what it knows.
  const who: Child[] = opponent ? ['vs ', name(opponent.display_name), ` · ${rankTitle(opponent.rating)} ${opponent.rating}`]
    : battle.state === 'invite' ? [battle.matchmaking ? 'Random opponent · code ' : 'Withdrawn invite · code ', battle.id] : [`Code ${battle.id}`];
  const playing = battle.state === 'your_turn' || battle.state === 'their_turn';
  const details = [mapName(battle.scenario), playing && !battle.deploying && battle.turn_count !== undefined ? `turn ${battle.turn_count + 1}` : null, opponent ? battle.id : null]
    .filter(Boolean).join(' · ');
  const button = el('button', battle.state === 'your_turn' ? 'ranked-row ranked-your-turn' : 'ranked-row',
    ...avatarImage(opponent?.avatar_url), el('span', 'ranked-main', el('strong', null, battleStateLabel(battle)), el('small', null, ...who), el('small', null, details)),
    el('span', 'ranked-side', battle.state === 'your_turn' ? 'Play' : 'Open'));
  const whoText = who.map(part => typeof part === 'string' ? part : part.textContent).join('');
  button.setAttribute('aria-label', [battleStateLabel(battle), whoText, details].filter(Boolean).join('. '));
  button.onclick = onOpen;
  return el('li', null, button);
}

export function resultItem(result: RankedResult): HTMLElement {
  const when = [mapName(result.scenario), timeAgo(result.finished_at)].filter(Boolean).join(' · ');
  const outcome = el('span', 'ranked-outcome', result.won ? 'W' : 'L');
  outcome.setAttribute('aria-hidden', 'true');
  return el('li', `ranked-row ${result.won ? 'ranked-win' : 'ranked-loss'}`, outcome,
    el('span', 'ranked-main', el('span', null, `${resultHeadline(result)} vs `, result.opponent ? name(result.opponent) : FORMER_OPPONENT), el('small', null, when)),
    el('span', 'ranked-side', formatDelta(result.delta)));
}

export function ladderItem(player: RankedProfile): HTMLElement {
  const record = [rankTitle(player.rating), `${player.wins}W ${player.losses}L`, player.provisional ? 'provisional' : null].filter(Boolean).join(' · ');
  const row = el('li', player.you ? 'ranked-row ranked-you' : 'ranked-row',
    el('span', 'ranked-place', player.rank ? `#${player.rank}` : '–'),
    el('span', 'ranked-main', el('span', null, name(player.display_name), player.you ? ' (you)' : ''), el('small', null, record)),
    el('span', 'ranked-side', `${player.rating} `, el('small', null, 'Elo')));
  if (player.rank && player.rank <= 3) row.dataset.place = String(player.rank);
  if (player.you) row.setAttribute('aria-current', 'true');
  return row;
}

/** The signed-in player's card: Elo medallion, title, record and progress to the next title. */
export function accountCard(profile: RankedProfile): Child[] {
  const medal = el('span', 'ranked-medal', el('b', null, String(profile.rating)), el('small', null, 'ELO'));
  medal.setAttribute('aria-hidden', 'true');
  const chips = [profile.rank ? `#${profile.rank} on ladder` : 'Unranked', `${profile.wins}W ${profile.losses}L`,
    profile.wins + profile.losses ? `${Math.round(100 * profile.wins / (profile.wins + profile.losses))}% wins` : null,
    profile.peak_rating && profile.peak_rating > profile.rating ? `Peak ${profile.peak_rating}` : null];
  const card: Child[] = [medal,
    el('span', 'ranked-who', el('strong', null, name(profile.display_name)), el('span', null, rankTitle(profile.rating))),
    el('span', 'ranked-chips', ...chips.filter((chip): chip is string => !!chip).map(chip => el('span', null, chip)))];
  const next = nextRank(profile.rating);
  const bar = el('div', null, el('i', null));
  (bar.firstChild as HTMLElement).style.width = `${Math.round(rankProgress(profile.rating) * 100)}%`;
  bar.setAttribute('aria-hidden', 'true');
  card.push(el('span', 'ranked-progress', bar, el('small', null, next ? `${next.needed} Elo to ${next.title}` : 'Highest rank reached')));
  if (profile.provisional) card.push(el('small', 'ranked-note', `Provisional: your first 10 rated battles move your rating faster (${profile.games}/10 played).`));
  return card;
}

/** Ranked account controls only appear in the mode menu, never during an active battle. */
export function setupRankedMenu(onOpen: (id: string) => Promise<void>, onMatchmake: () => Promise<void>, onSignedOut: () => void = () => {}) {
  const button = document.getElementById('play-ranked') as HTMLButtonElement;
  const dialog = document.getElementById('ranked-dialog') as HTMLDialogElement;
  const status = document.getElementById('ranked-status')!;
  const account = document.getElementById('ranked-account')!;
  const signIn = document.getElementById('ranked-sign-in') as HTMLButtonElement;
  const matchmake = document.getElementById('ranked-matchmake') as HTMLButtonElement;
  const intro = document.getElementById('ranked-intro')!;
  const remove = document.getElementById('ranked-delete') as HTMLButtonElement;
  const signOut = document.getElementById('ranked-sign-out') as HTMLButtonElement;
  const list = document.getElementById('ranked-battles')!;
  const history = document.getElementById('ranked-history')!;
  const board = document.getElementById('ranked-leaderboard')!;
  const waitingBadge = document.getElementById('ranked-waiting-badge')!;
  const rules = document.getElementById('ranked-rules') as HTMLDetailsElement;
  let busy = false;
  let available = false;
  let signedIn: boolean | null = null;
  // Bumped whenever the account changes, so a slow background check can't repaint a stale count.
  let generation = 0;
  for (const listElement of [list, history, board]) listElement.setAttribute('role', 'list'); // list-style:none drops it in WebKit
  let profile: RankedProfile | null = null;
  // The intro waits for the first session check, so a signed-in player never sees it flash.
  let known = false;

  function controls() {
    for (const control of [signIn, matchmake, remove, signOut]) control.disabled = busy;
    matchmake.hidden = remove.hidden = signOut.hidden = !profile;
    signIn.hidden = !!profile || !available;
    intro.hidden = !!profile || (busy && !known);
    document.getElementById('ranked-details')!.hidden = !profile;
    // Explain the rules before sign-in; afterwards the player's own standing comes first.
    if (signedIn !== !!profile) rules.open = !profile;
    signedIn = !!profile;
    account.replaceChildren();
    account.removeAttribute('aria-label');
    if (!profile) return;
    account.append(...accountCard(profile));
    account.setAttribute('role', 'group');
    account.setAttribute('aria-label', `${profile.display_name}: ${profileSummary(profile)}`);
  }
  function clear() {
    known = true;
    generation++;
    profile = null;
    rememberRankedIdentity(null);
    list.replaceChildren(); history.replaceChildren(); board.replaceChildren();
    showWaiting([]);
  }
  /** The menu card shows whose move the player's battles wait on. */
  function showWaiting(battles: readonly RankedBattle[]) {
    const shown = battlesBadge(battles.map(battle => battle.state), 'Searching…');
    waitingBadge.hidden = !shown;
    waitingBadge.textContent = shown?.text ?? '';
    waitingBadge.classList.toggle('your-turn', !!shown?.yourTurn);
  }
  const empty = (text: string) => el('li', 'ranked-empty', text);
  async function run(work: () => Promise<void>) {
    if (busy) return;
    busy = true; controls(); status.textContent = 'Connecting…';
    try { await work(); status.textContent = ''; }
    catch (error) { status.textContent = error instanceof Error ? error.message : 'Could not connect. Try again.'; }
    finally { busy = false; controls(); }
  }
  async function refresh() {
    generation++;
    const result = await rankedRequest<RankedAccount>('me');
    profile = result.profile;
    known = true;
    // Casual battles show the same name and picture (see player-identity.ts).
    rememberRankedIdentity(profile);
    list.replaceChildren(); history.replaceChildren(); board.replaceChildren();
    if (!profile) { showWaiting([]); return; }
    showWaiting(result.matches);
    if (!result.matches.length) list.append(empty('No battles in progress. Find a random opponent to start.'));
    for (const battle of result.matches) {
      list.append(battleItem(battle, () => { void run(async () => { dialog.close(); await onOpen(battle.id); }); }));
    }
    history.parentElement!.querySelector<HTMLElement>('#ranked-history-title')!.hidden = !result.history;
    for (const entry of result.history ?? []) history.append(resultItem(entry));
    if (result.history && !result.history.length) history.append(empty('No rated battles yet.'));
    const { players, you } = await rankedRequest<RankedLeaderboard>('leaderboard');
    if (!players.length) board.append(empty('Complete a ranked battle to join the leaderboard.'));
    for (const player of players) board.append(ladderItem(player));
    // Players outside the top 100 still see their own standing below it.
    if (you?.rank && !players.some(player => player.you)) {
      const gap = el('li', 'ranked-gap', '⋮');
      gap.setAttribute('aria-hidden', 'true');
      board.append(gap, ladderItem(you));
    }
  }
  async function open() {
    if (!dialog.open) dialog.showModal();
    await run(async () => {
      available = await rankedAvailable();
      if (!available) throw new Error('Ranked play requires the Android app with ranked support. This app version does not have ranked support enabled.');
      const { data: { session } } = await getRankedClient().auth.getSession();
      if (session) await refresh();
      else clear();
    });
  }
  button.hidden = Capacitor.getPlatform() !== 'android';
  button.onclick = () => { void open(); };
  document.getElementById('ranked-close')!.onclick = () => dialog.close();
  signIn.onclick = () => { void run(async () => {
    profile = await signInRanked();
    await refresh();
  }); };
  matchmake.onclick = () => { void run(async () => { dialog.close(); await onMatchmake(); }); };
  signOut.onclick = () => { void run(async () => {
    // While still signed in: this device stops hearing about the account's battles.
    await forgetRankedDevice();
    const { error } = await getRankedClient().auth.signOut({ scope: 'local' });
    if (error) throw new Error('Could not sign out. Try again.');
    clear(); onSignedOut();
  }); };
  remove.onclick = () => {
    if (busy || !window.confirm('Delete your ranked profile and ranked match data? Joined ranked battles count as losses. This cannot be undone. Your Google account and casual matches are not deleted.')) return;
    void run(async () => {
      await forgetRankedDevice();
      await rankedRequest('deleteProfile');
      await getRankedClient().auth.signOut({ scope: 'local' });
      clear(); onSignedOut();
    });
  };
  /** Quietly refresh the menu badge, e.g. when returning to the menu. Never prompts sign-in. */
  async function check() {
    if (busy || button.hidden || !await rankedAvailable()) return;
    const started = generation;
    try {
      const { data: { session } } = await getRankedClient().auth.getSession();
      if (!session) return;
      const result = await rankedRequest<RankedAccount>('me');
      if (!busy && generation === started) { rememberRankedIdentity(result.profile); showWaiting(result.profile ? result.matches : []); }
    } catch { /* offline: keep the plain label */ }
  }
  controls();
  return { open, check };
}
