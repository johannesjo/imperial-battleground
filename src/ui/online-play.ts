// src/ui/online-play.ts
// Online and ranked battles: hosting, joining and matchmaking, sealed deployments, sending our turns
// and replaying the opponent's, results, and the invite and status dialogs.
import type { Player } from '../types';
import type { Feedback } from '../feedback';
import { armyName } from '../feedback';
import { createDeploymentState } from '../deployment';
import { rulesMismatch, stateFingerprint } from '../commands';
import { SCENARIOS } from '../types';
import { matchIdFromUrl, matchShareUrl, setMatchInUrl } from '../online';
import { applyTurn, battleStart, extractFormation, isFairInitialState, placeFormation, reconstructBattle, resignStatus, statusWinner, turnCommands, verifyFormation, winnerStatus } from '../online-core';
import type { MatchStatus, TurnRecord } from '../online-core';
import { commitDeployment, createMatch, finishMatch, forgetFormation, markBattleEnded, openMatch, revealDeployment, shareIdentity, storedFormation, submitTurn, watchMatch } from '../online-match';
import type { MatchRecord, MatchSnapshot } from '../online-match';
import { setupRankedMenu } from '../ranked-ui';
import { setupMyBattles } from './my-battles';
import { casualBattleNote } from '../online-battles';
import { validAvatar } from '../player-identity';
import { offerTurnAlerts, setupTurnAlertControls } from './turn-alerts';
import { showingBattle, turnAlertsOn, type OpenedAlert } from '../turn-alerts';
import { rankedBattleNote, RankedError, rankedRequest } from '../ranked';
import type { RankedBattleView } from '../ranked';
import { emptyRankedView, loadRankedView as loadRankedViewState, rankedViewSettled } from '../ranked-view';
import type { RankedViewState } from '../ranked-view';
import { activeAnimation, animationEnd, battleResumable, beginAnimation, clearOrders, clearSelection, computerRunning, computeSquarePreviews, handOverTurn, recording, recordingFailed, returnToMenu, setOpeningState, setState, startBattle, state } from '../battle-controller';
import { backLabel, battleSound, setPlayMode } from './menus';
import { setFeedback } from './command-panel';
import { clearHordeRun, closeCamp } from './horde-camp';
import { closeCampaignMap, dropCampaign } from './campaign-map';
import { draw } from './view';
import { setArmyBadges } from '../renderer';

// The durable log is the source of truth: deployment commitments, then one row per turn. This screen
// plays its own seat; the opponent's turns are replayed through the command authority and animated
// like the computer's.
interface OnlineSession {
  id: string;
  seat: Player;
  match: MatchRecord;
  phase: 'connecting' | 'waiting' | 'deploying' | 'committed' | 'battle' | 'over';
  /** Turns already reflected in `state`. */
  applied: number;
  /** recording.commandCount when this seat's current turn began. */
  turnStart: number;
  /** Our finished turn, until the server confirms it. */
  pending: { index: number; turn: TurnRecord } | null;
  busy: boolean;
  /** Ready was pressed and the commitment is in flight; snapshots must not reopen deployment. */
  sealing: boolean;
  revealing: boolean;
  latest: MatchSnapshot | null;
  error: string | null;
  stop: () => void;
  ranked: RankedViewState;
  /** The log as last seen, and since when: an AI opponent that stays quiet is asked again (see nudgeIdleBot). */
  idle: { key: string; since: number };
}
export let online: OnlineSession | null = null;
let rankedMenu: ReturnType<typeof setupRankedMenu>;
let myBattles: ReturnType<typeof setupMyBattles>;
/** The referee runs other rules than this copy of the game (see RULES_VERSION): usually this copy is stale. */
const OTHER_VERSION = 'Your version of the game doesn’t match the server’s. Reload the page or update the app to continue this battle.';
const inviteButton = document.getElementById('online-invite') as HTMLButtonElement;
const leaveButton = document.getElementById('online-leave') as HTMLButtonElement;
const onlineDialog = document.getElementById('online-dialog') as HTMLDialogElement;
const stopSearchButton = document.getElementById('online-cancel') as HTMLButtonElement;
/** The online request in flight, if any. Cancelling its dialog drops the reply, so a slow server can never pull the
 *  player into a battle after they moved on to something else. */
let onlineRequest = 0, requestPending = false;
function beginRequest(title: string, text: string): number {
  showOnlineDialog(title, text);
  document.getElementById('online-close')!.textContent = 'Cancel';
  requestPending = true;
  return ++onlineRequest;
}
/** Whether the reply to `token` still counts; it ends the request either way. */
function requestCurrent(token: number): boolean {
  if (token !== onlineRequest) return false;
  requestPending = false;
  return true;
}

export function setupOnline() {
  // Created before any online code can run, since leaving a ranked battle refreshes its count.
  myBattles = setupMyBattles(id => joinOnline(id));
  // Signing out of Ranked takes the Play Games name and picture off casual battles too.
  rankedMenu = setupRankedMenu(id => joinOnline(id, true), matchmakeRanked, () => myBattles.reshare());
  // An alert that arrives while the game is open: the menu's battle counts are out of date.
  setupTurnAlertControls(openAlertedBattle, () => { if (!online) { void rankedMenu.check(); void myBattles.check(); } });
  inviteButton.onclick = showInvite;
  leaveButton.onclick = leaveOnlineBattle;
  // Withdraws a waiting matchmaking battle or a legacy ranked invite. The server refuses once someone has joined, so this can
  // never become a rated resignation; a battle joined meanwhile simply carries on.
  stopSearchButton.onclick = async () => {
    const session = online;
    if (!session || stopSearchButton.disabled) return;
    stopSearchButton.disabled = true;
    let status: MatchStatus;
    try { status = (await rankedRequest<{ match: { status: MatchStatus } }>('cancel', { id: session.id })).match.status; }
    catch (error) { showOnlineDialog('Could not stop searching', error instanceof Error ? error.message : 'Try again.'); return; }
    finally { stopSearchButton.disabled = false; }
    if (online !== session) return;
    onlineDialog.close();
    if (status === 'abandoned') exitOnline();
  };
  document.getElementById('online-close')!.onclick = () => onlineDialog.close();
  onlineDialog.addEventListener('close', () => { if (requestPending) { requestPending = false; onlineRequest++; } });
  document.getElementById('online-copy')!.onclick = async () => {
    const input = document.getElementById('online-link') as HTMLInputElement;
    try { await navigator.clipboard.writeText(input.value); document.getElementById('online-copy')!.textContent = 'Copied'; }
    catch { input.select(); }
  };
  document.getElementById('online-share')!.onclick = () => {
    void navigator.share?.({ title: 'Imperial Battleground', text: 'Join my battle!', url: (document.getElementById('online-link') as HTMLInputElement).value }).catch(() => {});
  };
}

/** Keeps the menu's battle counts fresh. Coming back to the app is when an opponent's move is most likely to be waiting. */
export function watchOpenBattles() {
  void rankedMenu.check(); void myBattles.check();
  document.addEventListener('visibilitychange', () => { if (!document.hidden && !online) { void rankedMenu.check(); void myBattles.check(); } });
}

/** Opens the battle a shared link points at, if any; returns whether there was one. */
export function openSharedMatch(): boolean {
  const sharedMatch = matchIdFromUrl();
  if (!sharedMatch) return false;
  if (new URLSearchParams(window.location.search).get('ranked') === '1') void rankedMenu.open();
  else void joinOnline(sharedMatch);
  return true;
}

/** Shows the invite and leave buttons only while they are the way forward. */
export function syncOnlineButtons() {
  // The host may seal before anyone joins, so the invite stays on offer until the guest arrives.
  inviteButton.hidden = !online || !!online.match.guestPlayer || !['waiting', 'committed'].includes(online.phase);
  // While the opponent holds things up (not joined, or not revealed), there is no other way back to
  // the menu: reloading rejoins from the URL. In battle, Retreat concedes instead.
  // After our own turn the same wait can last hours: offer the way back to the menu there too.
  leaveButton.hidden = !online || !(['connecting', 'waiting', 'committed'].includes(online.phase) || waitingOnOpponent());
  leaveButton.textContent = waitingOnOpponent() ? 'Back to menu' : 'Leave battle';
  if (online && (['waiting', 'committed'].includes(online.phase) || waitingOnOpponent())) offerTurnAlerts();
}

/** A tapped turn alert: open its battle, unless it is already on screen. Leaving another battle for it
 *  asks first, as that battle's own way out would. An animation or computer turn finishes first. */
function openAlertedBattle(alert: OpenedAlert) {
  if (online?.id === alert.match) return;
  if (activeAnimation || computerRunning || online?.busy) { setTimeout(() => openAlertedBattle(alert), 300); return; }
  const question = online ? leaveQuestion() : state.phase === 'scenario-select' ? null
    : battleResumable() ? 'Leave this battle for your online one? You can resume it from the menu.' : 'Leave this battle for your online one? It will be lost.';
  if (question && !window.confirm(question)) return;
  // The menus' own dialogs would stay open over the battle; the camp and the campaign map close as the battle opens.
  for (const open of document.querySelectorAll<HTMLDialogElement>('dialog[open]')) if (!['horde-camp', 'campaign'].includes(open.id)) open.close();
  void joinOnline(alert.match, alert.ranked);
}

/** Our orders are in and the opponent holds the turn. Not while their turn is being replayed: leaving then would
 *  pull the animation out from under it. */
function waitingOnOpponent(): boolean {
  return !!online && online.phase === 'battle' && state.phase === 'playing' && state.currentPlayer !== online.seat
    && !online.busy && !activeAnimation;
}

/** Online battles name the opponent above the board, with their picture when they have one; ranked ones add the stakes. */
export function syncRankedNote() {
  const note = document.getElementById('ranked-match-note')!;
  const text = document.getElementById('match-note-text')!;
  const avatar = document.getElementById('opponent-avatar') as HTMLImageElement;
  let shown: { text: string; tone: 'win' | 'loss' | null; avatar: string | null } | null = null;
  if (online?.match.ranked) {
    const settled = rankedViewSettled(online.ranked, online.match);
    const opponent = online.ranked.view?.opponent;
    shown = { ...rankedBattleNote(online.ranked.view, online.match.status, !settled), avatar: validAvatar(opponent?.avatar_url) ? opponent.avatar_url : null };
  } else if (online) {
    const opponent = online.match.players[online.seat === 1 ? 2 : 1];
    const line = casualBattleNote(opponent);
    if (line) shown = { text: line, tone: null, avatar: opponent.avatar };
  }
  // The board's status bar names the opponent too: on phones the line above stays folded away.
  const name = online?.match.ranked ? online.ranked.view?.opponent?.display_name : online?.match.players[online.seat === 1 ? 2 : 1].name;
  setArmyBadges(online && name ? { [online.seat === 1 ? 2 : 1]: { name, picture: loadPicture(shown?.avatar ?? null) } } : {});
  note.hidden = !shown;
  if (!shown) return;
  text.textContent = shown.text;
  note.title = shown.text;
  note.className = shown.tone ? `ranked-${shown.tone}` : '';
  // Set only on change, so each redraw doesn't restart the download; a picture that fails to load stays hidden.
  if (avatar.dataset.src !== (shown.avatar ?? '')) {
    avatar.dataset.src = shown.avatar ?? '';
    avatar.hidden = !shown.avatar;
    if (shown.avatar) { avatar.onerror = () => { avatar.hidden = true; }; avatar.src = shown.avatar; }
    else avatar.removeAttribute('src');
  }
}

const pictures = new Map<string, HTMLImageElement>();
/** A profile picture for the board, loaded once; the board redraws when it arrives. */
function loadPicture(url: string | null): HTMLImageElement | null {
  if (!url) return null;
  let picture = pictures.get(url);
  if (!picture) {
    picture = Object.assign(new Image(), { referrerPolicy: 'no-referrer', decoding: 'async' });
    picture.onload = () => draw();
    picture.src = url;
    pictures.set(url, picture);
  }
  return picture;
}

function showOnlineDialog(title: string, text: string, link?: string) {
  document.getElementById('online-title')!.textContent = title;
  document.getElementById('online-text')!.textContent = text;
  document.getElementById('online-link-row')!.hidden = !link;
  (document.getElementById('online-link') as HTMLInputElement).value = link ?? '';
  document.getElementById('online-share')!.hidden = !link || !navigator.share;
  stopSearchButton.hidden = true;
  document.getElementById('online-close')!.textContent = backLabel();
  document.getElementById('online-copy')!.textContent = 'Copy';
  if (!onlineDialog.open) onlineDialog.showModal();
  document.getElementById('online-title')!.focus({ preventScroll: true });
}
function showInvite() {
  if (!online) return;
  if (online.match.matchmaking) {
    showOnlineDialog('Searching for an opponent',
      'Waiting for a random opponent. If no player joins, an AI commander usually takes their place within a minute or two. You command Blue and move first. Arrange your army meanwhile, or close the game and come back from Ranked.');
    stopSearchButton.textContent = 'Stop searching';
    stopSearchButton.hidden = false;
    return;
  }
  // An unjoined ranked invite from before invites were withdrawn: nobody can join it any more.
  if (online.match.ranked) {
    showOnlineDialog('Invite withdrawn', 'Ranked battles are now only against random opponents, so nobody can join this invite. Cancel it, then tap Find random opponent in Ranked.');
    stopSearchButton.textContent = 'Cancel invite';
    stopSearchButton.hidden = false;
    return;
  }
  showOnlineDialog('Invite your opponent', 'Send this link to a friend. They command Red; you command Blue and move first. Deploy and press Ready now if you like — both formations stay sealed until each side is ready.', matchShareUrl(online.id));
}
function exitOnline() {
  leaveOnline();
  returnToMenu(); draw();
}
/** Leaves the online battle on screen for the menu once the player confirms. The battle itself stays open to return to. */
export function leaveOnlineBattle() {
  if (!online) return;
  const question = leaveQuestion();
  if (!question || window.confirm(question)) exitOnline();
}

/** What leaving the online battle on screen needs to ask, or null. Waiting on the opponent, or a battle
 *  that is over, is safe to leave unasked, unless our orders are still being sent. */
function leaveQuestion(): string | null {
  if (!online) return null;
  if (online.pending) return 'Your last orders have not reached the server yet. Leave anyway?';
  if (waitingOnOpponent() || online.phase === 'over') return null;
  return online.match.ranked ? 'Leave this battle? It stays open: return to it from Ranked.' : 'Leave this battle? It stays open: return to it from Multiplayer.';
}

export function onlineWaitFeedback(): Feedback | null {
  if (!online) return null;
  if (online.pending) return { title: 'Sending orders…', summary: 'Your turn is being saved.', reasons: [], tags: ['Online'] };
  if (state.phase === 'game-over') return null;
  const enemy = armyName(online.seat === 1 ? 2 : 1);
  const menu = online.match.ranked ? 'Ranked' : 'Multiplayer';
  if (online.error) return { title: 'Connection problem', summary: online.error, reasons: [online.error], tags: ['Online', 'Retrying'] };
  if (online.phase === 'connecting') return { title: 'Joining battle…', summary: 'Connecting to the battlefield.', reasons: [], tags: ['Online'] };
  // With turn alerts on, the player can leave without having to remember to come back.
  const alerted = turnAlertsOn() ? ': you’ll get an alert when it’s your move.' : null;
  if (online.phase === 'committed' && !online.match.guestPlayer) return { title: 'Formation sealed', summary: `Waiting for your friend to join. Tap Invite link to resend it, or close the game${alerted ?? ` and return from ${menu}.`}`, reasons: ['Both formations are revealed together, so neither side can react to the other.'], tags: ['Online', 'Waiting for opponent'] };
  if (online.phase === 'committed') return { title: 'Formation sealed', summary: `Waiting for the ${enemy.toLowerCase()} to finish deploying. You can close the game${alerted ?? ` and return from ${menu}.`}`, reasons: ['Both formations are revealed together, so neither side can react to the other.'], tags: ['Online', 'Waiting for opponent'] };
  if (online.phase === 'battle' && state.phase === 'playing' && state.currentPlayer !== online.seat) {
    return { title: `${enemy} · planning`, summary: `Your turn is done. Tap Back to menu${alerted ?? ` and return from ${menu} later.`}`, reasons: [], tags: ['Online', 'Enemy turn'] };
  }
  return null;
}

function setOnlineError(message: string | null) {
  if (!online || online.error === message) return;
  online.error = message;
  if (!activeAnimation) computeSquarePreviews();
  draw();
}

export async function hostOnline(scenario: number) {
  const token = beginRequest('Raising the battle…', 'Creating an online battle.');
  const initial = createDeploymentState(SCENARIOS[scenario]!);
  let match: MatchRecord | null;
  try { match = await createMatch(scenario, initial); }
  catch (error) { if (requestCurrent(token)) showOnlineDialog('Could not create the battle', error instanceof Error ? error.message : 'Try again.'); return; }
  if (!requestCurrent(token)) return;
  if (!match) { showOnlineDialog('Could not create the battle', 'Online play is unavailable right now. Check your connection and try again.'); return; }
  enterOnline(match, 1);
  showInvite();
}

/** Ranked random matchmaking: joins a waiting player's battle, or opens one that waits for the next searcher. */
async function matchmakeRanked() {
  const token = beginRequest('Finding an opponent…', 'Looking for a commander who is waiting for a ranked battle.');
  let id: string;
  try { id = (await rankedRequest<{ match: { id: string } }>('matchmake')).match.id; }
  catch (error) { if (requestCurrent(token)) showOnlineDialog('Could not find an opponent', error instanceof Error ? error.message : 'Try again.'); return; }
  if (!requestCurrent(token)) return; // The battle stays listed under Ranked.
  await joinOnline(id, true);
  if (online?.id === id && !online.match.guestPlayer) showInvite();
}

async function joinOnline(id: string, ranked = false) {
  const token = beginRequest('Joining battle…', 'Connecting to the battlefield.');
  let result: Awaited<ReturnType<typeof openMatch>>;
  try { result = await openMatch(id, ranked); }
  catch (error) { if (requestCurrent(token)) showOnlineDialog('Could not join', error instanceof Error ? error.message : 'Try again.'); return; }
  if (!requestCurrent(token)) return;
  if ('error' in result) { setMatchInUrl(null); showOnlineDialog('Could not join', result.error); return; }
  // Checked first: other rules may also mean other scenario armies. The referee voids such ranked battles.
  const mismatch = rulesMismatch(result.match.initialState.rules ?? 1);
  if (mismatch) { setMatchInUrl(null); showOnlineDialog('Battle can’t be continued', mismatch); return; }
  if (!isFairInitialState(result.match.initialState, result.match.scenario)) {
    setMatchInUrl(null); showOnlineDialog('Could not join', 'This battle’s armies do not match its scenario.'); return;
  }
  onlineDialog.close();
  enterOnline(result.match, result.seat);
}

function enterOnline(match: MatchRecord, seat: Player) {
  leaveOnline();
  // A join that completes behind a Horde or campaign screen must not leave it blocking the battle.
  closeCamp(); closeCampaignMap();
  clearHordeRun(); dropCampaign(); setPlayMode(match.ranked ? 'ranked' : 'online');
  setMatchInUrl(match.id, match.ranked);
  showingBattle(match.id);
  online = { id: match.id, seat, match, phase: 'connecting', applied: 0, turnStart: 0, pending: null, busy: false, sealing: false, revealing: false, latest: null, error: null, stop: () => {},
    ranked: emptyRankedView(), idle: { key: '', since: 0 } };
  startBattle({ ...match.initialState, currentPlayer: seat });
  const session = online;
  // Tell the opponent who we are; the next snapshot carries it back to this screen too.
  if (!match.ranked && ['open', 'active'].includes(match.status)) void shareIdentity(match.id, seat, match.players[seat]);
  session.stop = watchMatch(match.id, snapshot => { if (online === session) onSnapshot(snapshot); }, match.ranked, () => {
    if (online !== session) return;
    leaveOnline(); returnToMenu(); draw();
    showOnlineDialog('Battle no longer available', 'This ranked battle was removed or your account no longer has access. Open Ranked to check your rating and remaining battles.');
  });
  draw();
}

export function leaveOnline() {
  if (!online) return;
  online.stop();
  if (online.match.ranked) void rankedMenu.check(); else void myBattles.check();
  if (online.phase === 'over' || ['host_won', 'guest_won', 'abandoned'].includes(online.match.status)) {
    forgetFormation(online.id);
    if (!online.match.ranked) markBattleEnded(online.id);
  }
  online = null;
  setMatchInUrl(null);
  showingBattle(null);
  inviteButton.hidden = true;
  leaveButton.hidden = true;
}

/** Reconcile local play with the durable log. Runs on every Realtime change and poll. */
function onSnapshot(snapshot: MatchSnapshot) {
  const session = online!;
  session.latest = snapshot;
  const arrived = !session.match.guestPlayer && !!snapshot.match.guestPlayer;
  // A rename or a picture changes nothing else, so nothing below would redraw for it.
  const other = session.seat === 1 ? 2 : 1, before = session.match.players[other], after = snapshot.match.players[other];
  const renamed = before.name !== after.name || before.avatar !== after.avatar;
  session.match = snapshot.match;
  if (arrived) {
    battleSound.cue('turn');
    if (onlineDialog.open) onlineDialog.close();
    // A host who sealed early stays committed: only the waiting note and invite button change.
    if (!activeAnimation) computeSquarePreviews();
  }
  if (arrived || renamed) draw();
  void loadRankedView(session);
  nudgeIdleBot(session, snapshot);
  if (session.busy) return; // playOnlineTurns re-checks the latest snapshot when it finishes
  if (applyMatchStatus(session, snapshot)) return;

  if (session.phase !== 'battle' && session.phase !== 'over') { void syncDeployment(snapshot); return; }
  if (session.pending) { flushOnlineTurn(); return; }
  if (snapshot.turns.length > session.applied) void playOnlineTurns();
}

/** How long an AI opponent may stay quiet after our move before the server is asked again. */
const BOT_NUDGE_MS = 30_000;
/** An AI opponent answers each of our moves on the server. If that run failed, asking for the battle
 *  makes the server retry it, rather than leave the player waiting until they reopen Ranked. */
function nudgeIdleBot(session: OnlineSession, snapshot: MatchSnapshot) {
  const key = `${snapshot.match.status}|${snapshot.turns.length}|${snapshot.deployments.map(d => `${d.seat}${d.formation ? 'r' : 'c'}`).join()}`;
  const now = Date.now();
  if (session.idle.key !== key) { session.idle = { key, since: now }; return; }
  // Their turn in the battle, or deploying: our formation is sealed and theirs isn't, or ours is revealed and theirs isn't.
  const mine = snapshot.deployments.find(d => d.seat === session.seat), theirs = snapshot.deployments.find(d => d.seat !== session.seat);
  const theirMove = session.phase === 'battle' ? snapshot.turns.length % 2 !== session.seat - 1 : !!mine && (!theirs || (!!mine.formation && !theirs.formation));
  if (!session.ranked.view?.opponent?.bot || snapshot.match.status !== 'active' || !theirMove || session.pending || now - session.idle.since < BOT_NUDGE_MS) return;
  session.idle.since = now;
  void rankedRequest('match', { id: session.id }).catch(() => { /* the next quiet poll asks again */ });
}

/** End the battle when the server says it is over but the turn log doesn't: a resignation or a
 *  timeout. Results reached by a logged turn are left to the replay. */
function applyMatchStatus(session: OnlineSession, snapshot: MatchSnapshot): boolean {
  const status = snapshot.match.status;
  if (status !== 'abandoned' && !statusWinner(status)) return false;
  const winner = statusWinner(status);
  if (snapshot.turns.length > session.applied) return false;
  if (state.phase === 'game-over' && (!session.match.ranked || state.winner === winner)) return false; // an abandoned battle has no winner
  setState({ ...state, phase: 'game-over', winner });
  session.phase = 'over';
  clearOrders();
  if (!winner) showOnlineDialog('Battle abandoned', 'This battle ended without a result: it was left idle too long, or ended by a game update.');
  else {
    showOnlineDialog(winner === session.seat ? 'Battle won' : 'Battle lost', '');
    showResultText(session, winner);
  }
  draw();
  return true;
}

/** The resignation/timeout dialog text. Ranked battles name the exact outcome once it is rated. */
function showResultText(session: OnlineSession, winner: Player) {
  const { match, ranked } = session;
  let text = `${armyName(winner)} wins: the other side conceded or ran out of time.`;
  if (ranked.view?.result) text = `${rankedBattleNote(ranked.view).text}.`;
  else if (match.ranked) text += !rankedViewSettled(ranked, match) ? ' Updating your Elo…' : ' Open Ranked from the menu to see your new rating.';
  ranked.resultText = text;
  document.getElementById('online-text')!.textContent = text;
}

/** Fetch who this ranked battle is against and what it is worth; see ranked-view.ts for the retries. */
function loadRankedView(session: OnlineSession) {
  return loadRankedViewState(session.ranked, {
    match: () => session.match,
    active: () => online === session,
    fetch: async () => (await rankedRequest<{ battle: RankedBattleView }>('match', { id: session.id })).battle,
    schedule: (run, delayMs) => { setTimeout(run, delayMs); },
    changed: () => {
      // Only touch the dialog while it still shows this battle's result, not a later join or invite.
      const text = document.getElementById('online-text')!;
      const winner = statusWinner(session.match.status);
      if (onlineDialog.open && winner && session.ranked.resultText !== null && text.textContent === session.ranked.resultText) showResultText(session, winner);
      draw();
    },
  });
}

/** Replace local play with the logged battle after its first `turnCount` turns. Throws on a
 *  tampered log; returns false if the snapshot predates both reveals. */
function rebuildFromLog(session: OnlineSession, snapshot: MatchSnapshot, turnCount: number): boolean {
  const { match, deployments, turns } = snapshot;
  const blue = deployments.find(d => d.seat === 1)?.formation, red = deployments.find(d => d.seat === 2)?.formation;
  if (!blue || !red) return false;
  startBattle(reconstructBattle(match.initialState, blue, red, turns.slice(0, turnCount)));
  session.applied = turnCount;
  session.turnStart = recording.commandCount;
  return true;
}

/** Results are written only by the side they go against (see ib_matches_guard): a winner's
 *  claim would be indistinguishable from a concession on the other screen. */
function confirmResult(session: OnlineSession) {
  if (state.phase !== 'game-over' || !state.winner) return;
  session.phase = 'over';
  if (!session.match.ranked && state.winner !== session.seat) void settleMatch(session, winnerStatus(state.winner));
}

/** Keep trying through an outage until the server has the result or this session is left. */
async function settleMatch(session: OnlineSession, status: MatchStatus) {
  while (online === session && !await finishMatch(session.id, status)) {
    await new Promise(resolve => setTimeout(resolve, 5000));
  }
}

/** After a reload the sealed formation lives only in this device's storage; put it back on the board. */
function showSealedFormation(session: OnlineSession) {
  const secret = storedFormation(session.id, session.match.ranked ? session.seat : undefined);
  if (!secret) return; // sealed on another device: the board stays empty until both reveal
  try { setState(placeFormation(state, session.seat, secret.formation)); }
  catch (error) { console.warn('Stored formation does not fit this battle', error); }
}

async function syncDeployment(snapshot: MatchSnapshot) {
  const session = online!;
  const mine = snapshot.deployments.find(d => d.seat === session.seat);
  const theirs = snapshot.deployments.find(d => d.seat !== session.seat);
  const previous = session.phase;
  // A casual host can seal before the guest joins: then the battle is committed while it still waits.
  if (mine) session.phase = 'committed';
  else if (!session.sealing) session.phase = snapshot.match.guestPlayer ? 'deploying' : 'waiting';
  if (previous === 'connecting' && session.phase === 'committed') showSealedFormation(session);
  if (mine && theirs && !mine.formation && !session.revealing) {
    session.revealing = true;
    let revealed = false;
    try { revealed = await revealDeployment(session.id, session.seat, session.match.ranked); }
    // An app on another version stays blocked (revealing) rather than resending on every snapshot.
    catch (error) {
      if (!(error instanceof RankedError && error.outdated)) session.revealing = false;
      setOnlineError(error instanceof RankedError ? error.message : 'Could not reveal your formation. Retrying…'); return;
    }
    if (!revealed) {
      setOnlineError(storedFormation(session.id, session.match.ranked ? session.seat : undefined) ? 'Could not reveal your formation. Retrying…'
        : 'Your sealed formation was lost from this device, so it cannot be revealed. Open the battle on the device you deployed from.');
    }
    session.revealing = false;
    return; // the reveal itself triggers the next snapshot
  }
  if (mine?.formation && theirs?.formation) {
    if (!theirs.salt || !await verifyFormation(theirs.formation, theirs.salt, theirs.commitHash)) {
      setOnlineError('Your opponent’s formation does not match their sealed commitment.'); return;
    }
    // Phase may have moved on while we awaited: a concurrent sync already started the battle.
    if (online !== session || ['battle', 'over'].includes(session.phase as string)) return;
    const [blue, red] = session.seat === 1 ? [mine, theirs] : [theirs, mine];
    try {
      const initial = snapshot.match.initialState;
      startBattle(reconstructBattle(initial, blue.formation, red.formation, snapshot.turns));
      setOpeningState(battleStart(initial, blue.formation, red.formation));
    } catch (error) { setOnlineError(`This battle’s record is inconsistent (${String(error)}).`); return; }
    session.phase = 'battle';
    session.applied = snapshot.turns.length;
    session.turnStart = recording.commandCount;
    if (state.phase === 'game-over') session.phase = 'over';
    battleSound.cue('turn');
    if (applyMatchStatus(session, snapshot)) return;
  }
  if (session.phase !== previous || session.phase === 'battle') { clearSelection(); computeSquarePreviews(); draw(); }
}

export async function sealFormation() {
  const session = online!;
  // Ranked commitments go through the referee, which takes them only once both seats are filled.
  if (session.match.ranked && !session.match.guestPlayer) {
    setFeedback({ title: 'Waiting for your opponent', summary: 'Nobody has been paired with you yet. Press Ready once your opponent arrives.', reasons: [], tags: ['Online'] }, 'pin');
    showInvite(); return;
  }
  battleSound.cue('ready');
  clearSelection();
  session.phase = 'committed';
  session.sealing = true;
  computeSquarePreviews(); draw();
  // A server not yet updated for early sealing refuses it until the guest joins: say so rather than blame the connection.
  let sealed = false, problem = session.match.guestPlayer ? 'Check your connection and press Ready again.'
    : 'Check your connection, or press Ready again once your friend joins.';
  try { sealed = await commitDeployment(session.id, session.seat, extractFormation(state, session.seat), session.match.ranked); }
  catch (error) { if (error instanceof RankedError) problem = error.message; }
  session.sealing = false;
  if (!sealed) {
    session.phase = session.match.guestPlayer ? 'deploying' : 'waiting';
    computeSquarePreviews();
    setFeedback({ title: 'Could not seal your formation', summary: problem, reasons: [], tags: ['Online'] }, 'pin');
    draw();
  }
}

/** Queue our finished turn (ended, or won mid-turn) and send it. */
export function sendOnlineTurn() {
  const session = online;
  if (!session || session.phase !== 'battle' || session.pending) return;
  if (recordingFailed) { setOnlineError('Your orders could not be recorded, so this turn cannot be sent. Reload to resume from the last saved turn.'); return; }
  const commands = turnCommands(recording.commandsFrom(session.turnStart));
  if (!commands.length) return;
  session.pending = { index: session.applied, turn: { seat: session.seat, commands, fingerprint: stateFingerprint(state) } };
  flushOnlineTurn();
}

let flushing = false;
async function flushOnlineTurn() {
  const session = online;
  if (!session?.pending || flushing) return;
  flushing = true;
  const { index, turn } = session.pending;
  const result = await submitTurn(session.id, index, turn, session.match.ranked);
  flushing = false;
  if (online !== session) return;
  if (result === 'retry') { setOnlineError('Could not send your orders. Retrying…'); setTimeout(() => void flushOnlineTurn(), 5000); return; }
  session.pending = null;
  if (result === 'outdated') { setOnlineError(OTHER_VERSION); return; }
  if (result === 'rejected') {
    // Another tab took this turn, or the battle ended meanwhile: fall back to the durable log.
    const latest = session.latest;
    try {
      if (!latest || session.busy || !rebuildFromLog(session, latest, Math.min(index, latest.turns.length))) return;
    } catch (error) { setOnlineError(`This battle’s record is inconsistent (${String(error)}).`); return; }
    setOnlineError('The server did not accept your turn, so the battle was reloaded from its record.');
    onSnapshot(latest);
    return;
  }
  session.applied = index + 1;
  session.turnStart = recording.commandCount;
  confirmResult(session);
  setOnlineError(null);
  if (session.latest && session.latest.turns.length > session.applied) { void playOnlineTurns(); return; }
  if (!activeAnimation) computeSquarePreviews();
  draw();
}

/** Animate every logged turn we have not shown yet. */
async function playOnlineTurns() {
  const session = online!;
  session.busy = true;
  try {
    // Nothing is replayed onto a finished battle (e.g. we resigned while their turn was in flight).
    while (online === session && session.latest && session.applied < session.latest.turns.length && state.phase !== 'game-over') {
      const turn = session.latest.turns[session.applied]!;
      if (turn.seat === session.seat) {
        // Our own turn from another device or tab: rebuild without animation.
        rebuildFromLog(session, session.latest, session.applied + 1);
        continue;
      }
      const { steps } = applyTurn(state, turn); // validates the whole turn before showing any of it
      for (const step of steps) {
        if (step.after.phase === 'handoff') {
          handOverTurn();
          continue;
        }
        beginAnimation(state, step.after, step.attack);
        draw();
        await animationEnd();
        // A move may be followed by a Stand to volley: wait for that too.
        if (activeAnimation?.attack?.overwatch) await animationEnd();
        // Left for the menu meanwhile: nothing more may land on its screen.
        if (online !== session) return;
      }
      if (stateFingerprint(state) !== turn.fingerprint) throw new Error('Replayed turn diverged');
      session.applied++;
      session.turnStart = recording.commandCount;
      confirmResult(session);
    }
    if (online === session && session.latest) applyMatchStatus(session, session.latest);
    setOnlineError(null);
  } catch (error) {
    setOnlineError(`Your opponent’s orders could not be verified (${String(error)}).`);
  } finally {
    session.busy = false;
    if (online === session) { clearOrders(); draw(); }
  }
}

/** Concede an online battle. Allowed on the opponent's turn too, so a stalled or unverifiable match
 *  can always be left; not mid-replay or while our turn is sending, which would race the log. */
export function resignOnline(session: OnlineSession) {
  if (session.busy || activeAnimation) return;
  if (session.pending) {
    setFeedback({ title: 'Orders still sending', summary: 'Concede once your last turn has been saved.', reasons: [], tags: ['Online'] }, 'pin');
    return;
  }
  if (!window.confirm(session.match.ranked ? 'Concede this ranked battle? This counts as a loss for Elo.' : 'Concede this battle?')) return;
  if (session.match.ranked) { void resignRanked(session); return; }
  setState({ ...state, phase: 'game-over', winner: session.seat === 1 ? 2 : 1 });
  session.phase = 'over';
  void settleMatch(session, resignStatus(session.seat));
  clearSelection();
  draw();
}

async function resignRanked(session: OnlineSession) {
  session.busy = true; draw();
  try {
    await finishMatch(session.id, resignStatus(session.seat), true);
    // The next snapshot supplies the actual result if a winning turn raced the concession.
    setOnlineError(null);
  } catch (error) {
    setOnlineError(error instanceof Error ? error.message : 'Could not concede. Try again.');
  } finally {
    session.busy = false;
    if (online === session) { if (session.latest) onSnapshot(session.latest); draw(); }
  }
}
