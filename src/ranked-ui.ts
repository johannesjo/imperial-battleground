import { Capacitor } from '@capacitor/core';
import { battleStateLabel, getRankedClient, opponentLabel, profileSummary, rankedAvailable, rankedInviteId, rankedRequest, rankTitle, resultLabel, signInRanked } from './ranked';
import type { RankedAccount, RankedLeaderboard, RankedProfile } from './ranked';
import { SCENARIOS } from './types';

/** Ranked account controls only appear in the mode menu, never during an active battle. */
export function setupRankedMenu(onCreate: () => void, onJoin: (id: string) => Promise<void>) {
  const button = document.getElementById('play-ranked') as HTMLButtonElement;
  const dialog = document.getElementById('ranked-dialog') as HTMLDialogElement;
  const status = document.getElementById('ranked-status')!;
  const account = document.getElementById('ranked-account')!;
  const signIn = document.getElementById('ranked-sign-in') as HTMLButtonElement;
  const create = document.getElementById('ranked-create') as HTMLButtonElement;
  const join = document.getElementById('ranked-join') as HTMLButtonElement;
  const invite = document.getElementById('ranked-invite') as HTMLInputElement;
  const remove = document.getElementById('ranked-delete') as HTMLButtonElement;
  const signOut = document.getElementById('ranked-sign-out') as HTMLButtonElement;
  const list = document.getElementById('ranked-battles')!;
  const history = document.getElementById('ranked-history')!;
  const board = document.getElementById('ranked-leaderboard')!;
  const buttonLabel = button.textContent ?? '';
  let busy = false;
  let available = false;
  let profile: RankedProfile | null = null;
  let pendingInvite: string | null = null;

  function controls() {
    for (const control of [signIn, create, join, remove, signOut]) control.disabled = busy;
    create.hidden = join.hidden = invite.hidden = remove.hidden = signOut.hidden = !profile;
    signIn.hidden = !!profile || !available;
    document.getElementById('ranked-details')!.hidden = !profile;
    account.replaceChildren();
    if (!profile) return;
    const name = document.createElement('strong');
    name.textContent = profile.display_name;
    account.append(name, document.createElement('br'), profileSummary(profile));
    if (profile.provisional) {
      const note = document.createElement('small');
      note.textContent = `Provisional rating: your first 10 battles move it faster (${profile.games}/10 played).`;
      account.append(document.createElement('br'), note);
    }
  }
  function clear() {
    profile = null;
    list.replaceChildren(); history.replaceChildren(); board.replaceChildren();
    showWaiting(0);
  }
  /** The menu button counts battles where this player is expected to act. */
  function showWaiting(count: number) {
    button.textContent = count ? `${buttonLabel} · ${count} awaiting you` : buttonLabel;
  }
  function item(text: string, className?: string) {
    const li = document.createElement('li');
    li.textContent = text;
    if (className) li.className = className;
    return li;
  }
  async function run(work: () => Promise<void>) {
    if (busy) return;
    busy = true; controls(); status.textContent = 'Connecting…';
    try { await work(); status.textContent = ''; }
    catch (error) { status.textContent = error instanceof Error ? error.message : 'Could not connect. Try again.'; }
    finally { busy = false; controls(); }
  }
  async function refresh() {
    const result = await rankedRequest<RankedAccount>('me');
    profile = result.profile;
    list.replaceChildren(); history.replaceChildren(); board.replaceChildren();
    if (!profile) { showWaiting(0); return; }
    showWaiting(result.matches.filter(battle => battle.state === 'your_turn').length);
    if (!result.matches.length) list.append(item('No battles in progress. Invite an opponent to start one.'));
    for (const battle of result.matches) {
      const li = document.createElement('li');
      const resume = document.createElement('button');
      const scenario = SCENARIOS[battle.scenario];
      const title = document.createElement('strong');
      title.textContent = battleStateLabel(battle);
      resume.append(title, document.createElement('br'), `${opponentLabel(battle.opponent)} · ${scenario?.name ?? 'Battle'} · ${battle.id}`);
      if (battle.state === 'your_turn') resume.className = 'ranked-your-turn';
      resume.onclick = () => { void run(async () => { dialog.close(); await onJoin(battle.id); }); };
      li.append(resume); list.append(li);
    }
    for (const entry of result.history ?? []) {
      const map = entry.scenario === null ? '' : ` · ${SCENARIOS[entry.scenario]?.name ?? 'Battle'}`;
      history.append(item(`${resultLabel(entry)}${map}`, entry.won ? 'ranked-win' : 'ranked-loss'));
    }
    if (!result.history?.length) history.append(item('No rated battles yet.'));
    const { players, you } = await rankedRequest<RankedLeaderboard>('leaderboard');
    if (!players.length) board.append(item('Complete a ranked battle to join the leaderboard.'));
    const row = (player: RankedProfile) => item(`${player.rank ? `#${player.rank} ` : ''}${player.display_name} — ${rankTitle(player.rating)} · ${player.rating} Elo (${player.wins}W ${player.losses}L)${player.provisional ? ' · provisional' : ''}`,
      player.you ? 'ranked-you' : undefined);
    for (const player of players) board.append(row(player));
    // Players outside the top 100 still see their own standing below it.
    if (you?.rank && !players.some(player => player.you)) board.append(item('…'), row(you));
  }
  async function open(id?: string) {
    pendingInvite = id ?? null;
    invite.value = id ?? '';
    if (!dialog.open) dialog.showModal();
    await run(async () => {
      available = await rankedAvailable();
      if (!available) throw new Error(`Ranked play requires the Android app with ranked support.${id ? ` Open Ranked there and enter battle code ${id}.` : ' This app version does not have ranked support enabled.'}`);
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
    if (pendingInvite) invite.value = pendingInvite;
  }); };
  create.onclick = () => { if (!busy && profile) { dialog.close(); onCreate(); } };
  join.onclick = () => { void run(async () => {
    const id = rankedInviteId(invite.value);
    if (!id) throw new Error('Paste a battle link or its six-character code.');
    dialog.close(); await onJoin(id);
  }); };
  signOut.onclick = () => { void run(async () => {
    const { error } = await getRankedClient().auth.signOut({ scope: 'local' });
    if (error) throw new Error('Could not sign out. Try again.');
    clear();
  }); };
  remove.onclick = () => {
    if (busy || !window.confirm('Delete your ranked profile and ranked match data? Joined ranked battles count as losses. This cannot be undone. Your Google account and casual matches are not deleted.')) return;
    void run(async () => {
      await rankedRequest('deleteProfile');
      await getRankedClient().auth.signOut({ scope: 'local' });
      clear();
    });
  };
  /** Quietly refresh the "awaiting you" count, e.g. when returning to the menu. Never prompts sign-in. */
  async function check() {
    if (busy || button.hidden || !await rankedAvailable()) return;
    try {
      const { data: { session } } = await getRankedClient().auth.getSession();
      if (!session) return;
      const result = await rankedRequest<RankedAccount>('me');
      if (!busy) showWaiting(result.profile ? result.matches.filter(battle => battle.state === 'your_turn').length : 0);
    } catch { /* offline: keep the plain label */ }
  }
  controls();
  return { open, check };
}
