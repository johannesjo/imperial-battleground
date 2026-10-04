import { Capacitor } from '@capacitor/core';
import { getRankedClient, rankedAvailable, rankedInviteId, rankedRequest, signInRanked } from './ranked';
import type { RankedAccount, RankedProfile } from './ranked';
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
  const board = document.getElementById('ranked-leaderboard')!;
  let busy = false;
  let available = false;
  let profile: RankedProfile | null = null;
  let pendingInvite: string | null = null;

  function controls() {
    for (const control of [signIn, create, join, remove, signOut]) control.disabled = busy;
    create.hidden = join.hidden = invite.hidden = remove.hidden = signOut.hidden = !profile;
    signIn.hidden = !!profile || !available;
    document.getElementById('ranked-details')!.hidden = !profile;
    account.textContent = profile ? `${profile.display_name} · ${profile.rating} Elo · ${profile.wins} wins / ${profile.losses} losses` : '';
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
    list.replaceChildren(); board.replaceChildren();
    if (!profile) return;
    for (const battle of result.matches) {
      const item = document.createElement('li');
      const resume = document.createElement('button');
      const scenario = SCENARIOS[battle.scenario];
      resume.textContent = `${scenario?.name ?? 'Battle'} · ${battle.id} · ${battle.status.replaceAll('_', ' ')}`;
      resume.onclick = () => { void run(async () => { dialog.close(); await onJoin(battle.id); }); };
      item.append(resume); list.append(item);
    }
    const { players } = await rankedRequest<{ players: RankedProfile[] }>('leaderboard');
    if (!players.length) board.textContent = 'Complete a ranked battle to join the leaderboard.';
    for (const player of players) {
      const item = document.createElement('li');
      item.textContent = `${player.display_name} — ${player.rating} Elo (${player.games} games)`;
      board.append(item);
    }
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
      else { profile = null; list.replaceChildren(); board.replaceChildren(); }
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
    profile = null; list.replaceChildren(); board.replaceChildren();
  }); };
  remove.onclick = () => {
    if (busy || !window.confirm('Delete your ranked profile and ranked match data? Joined ranked battles count as losses. This cannot be undone. Your Google account and casual matches are not deleted.')) return;
    void run(async () => {
      await rankedRequest('deleteProfile');
      await getRankedClient().auth.signOut({ scope: 'local' });
      profile = null; list.replaceChildren(); board.replaceChildren();
    });
  };
  controls();
  return { open };
}
