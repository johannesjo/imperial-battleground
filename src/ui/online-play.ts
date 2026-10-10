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
import { commitDeployment, createMatch, finishMatch, forgetFormation, openMatch, revealDeployment, storedFormation, submitTurn, watchMatch } from '../online-match';
import type { MatchRecord, MatchSnapshot } from '../online-match';
import { setupRankedMenu } from '../ranked-ui';
import { rankedBattleNote, RankedError, rankedRequest } from '../ranked';
import type { RankedBattleView } from '../ranked';
import { activeAnimation, animationEnd, beginAnimation, clearOrders, clearSelection, computeSquarePreviews, handOverTurn, recording, recordingFailed, returnToMenu, setOpeningState, setState, startBattle, state } from '../battle-controller';
import { battleSound, chooseMap, rankedMode, setPlayMode } from './menus';
import { setFeedback } from './command-panel';
import { dropHorde } from './horde-camp';
import { draw } from './view';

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
  /** Ranked only: opponent, stakes and rated result, reloaded when the match status, seats or turn change. */
  ranked: {
    view: RankedBattleView | null;
    /** The status|guest the view was last settled for: loaded, or given up on after three failures. */
    key: string | null;
    loading: boolean;
    /** Consecutive failures for `failureKey`; a retry timer is pending while `retrying`. */
    failures: number; failureKey: string | null; retrying: boolean;
    resultText: string | null;
  };
}
export let online: OnlineSession | null = null;
let rankedMenu: ReturnType<typeof setupRankedMenu>;
/** The referee runs other rules than this copy of the game (see RULES_VERSION): usually this copy is stale. */
const OTHER_VERSION = 'Your version of the game doesn’t match the server’s. Reload the page or update the app to continue this battle.';
const inviteButton = document.getElementById('online-invite') as HTMLButtonElement;
const leaveButton = document.getElementById('online-leave') as HTMLButtonElement;
const onlineDialog = document.getElementById('online-dialog') as HTMLDialogElement;
const stopSearchButton = document.getElementById('online-cancel') as HTMLButtonElement;

export function setupOnline() {
  // Created before any online code can run, since leaving a ranked battle refreshes its count.
  rankedMenu = setupRankedMenu(() => chooseMap('ranked'), id => joinOnline(id, true), matchmakeRanked);
  inviteButton.onclick = showInvite;
  leaveButton.onclick = () => {
    if (!online || !window.confirm('Leave this battle? It stays open, and you can return with the same link.')) return;
    exitOnline();
  };
  // Withdraws a waiting matchmaking battle. The server refuses once someone has joined, so this can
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
  document.getElementById('online-copy')!.onclick = async () => {
    const input = document.getElementById('online-link') as HTMLInputElement;
    try { await navigator.clipboard.writeText(input.value); document.getElementById('online-copy')!.textContent = 'Copied'; }
    catch { input.select(); }
  };
  document.getElementById('online-share')!.onclick = () => {
    void navigator.share?.({ title: 'Imperial Battleground', text: 'Join my battle!', url: (document.getElementById('online-link') as HTMLInputElement).value }).catch(() => {});
  };
}

/** Keeps the ranked menu's battle count fresh. Coming back to the app is when an opponent's move is most likely to be waiting. */
export function watchRankedBattles() {
  void rankedMenu.check();
  document.addEventListener('visibilitychange', () => { if (!document.hidden && !online) void rankedMenu.check(); });
}

/** Opens the battle a shared link points at, if any; returns whether there was one. */
export function openSharedMatch(): boolean {
  const sharedMatch = matchIdFromUrl();
  if (!sharedMatch) return false;
  if (new URLSearchParams(window.location.search).get('ranked') === '1') void rankedMenu.open(sharedMatch);
  else void joinOnline(sharedMatch);
  return true;
}

/** Shows the invite and leave buttons only while they are the way forward. */
export function syncOnlineButtons() {
  inviteButton.hidden = online?.phase !== 'waiting';
  // While the opponent holds things up (not joined, or not revealed), there is no other way back to
  // the menu: reloading rejoins from the URL. In battle, Retreat concedes instead.
  leaveButton.hidden = !online || !['connecting', 'waiting', 'committed'].includes(online.phase);
}

/** Ranked battles name the opponent and the stakes above the board. */
export function syncRankedNote() {
  const rankedNote = document.getElementById('ranked-match-note')!;
  rankedNote.hidden = !online?.match.ranked;
  if (online?.match.ranked) {
    const settled = online.ranked.key === rankedViewKey(online.match) && !online.ranked.loading;
    const note = rankedBattleNote(online.ranked.view, online.match.status, !settled);
    rankedNote.textContent = note.text;
    rankedNote.title = note.text;
    rankedNote.className = note.tone ? `ranked-${note.tone}` : '';
  }
}

function showOnlineDialog(title: string, text: string, link?: string) {
  document.getElementById('online-title')!.textContent = title;
  document.getElementById('online-text')!.textContent = text;
  document.getElementById('online-link-row')!.hidden = !link;
  (document.getElementById('online-link') as HTMLInputElement).value = link ?? '';
  document.getElementById('online-share')!.hidden = !link || !navigator.share;
  stopSearchButton.hidden = true;
  if (!onlineDialog.open) onlineDialog.showModal();
  document.getElementById('online-title')!.focus({ preventScroll: true });
}
function showInvite() {
  if (!online) return;
  if (online.match.matchmaking) {
    showOnlineDialog('Searching for an opponent',
      `Ranked battle ${online.id} is waiting for a random opponent: the next player who taps Find random opponent joins it. You command Blue and move first. Arrange your army meanwhile, or close the game and come back from Ranked. You can also share this link or code with a friend.`,
      matchShareUrl(online.id, true));
    stopSearchButton.hidden = false;
    return;
  }
  const text = online.match.ranked
    ? `Ranked battle ${online.id}: your friend opens Ranked in the Android app and pastes this link or code. You command Blue and move first. Wins and losses affect Elo; a turn left idle for 14 days is a loss.`
    : 'Send this link to a friend. They command Red; you command Blue and move first. Arrange your army meanwhile — both formations stay sealed until each side is ready.';
  showOnlineDialog(online.match.ranked ? 'Ranked invite' : 'Invite your opponent', text, matchShareUrl(online.id, online.match.ranked));
}
function exitOnline() {
  leaveOnline();
  returnToMenu(); draw();
}

export function onlineWaitFeedback(): Feedback | null {
  if (!online) return null;
  if (online.pending) return { title: 'Sending orders…', summary: 'Your turn is being saved.', reasons: [], tags: ['Online'] };
  if (state.phase === 'game-over') return null;
  const enemy = armyName(online.seat === 1 ? 2 : 1);
  if (online.error) return { title: 'Connection problem', summary: online.error, reasons: [online.error], tags: ['Online', 'Retrying'] };
  if (online.phase === 'connecting') return { title: 'Joining battle…', summary: 'Connecting to the battlefield.', reasons: [], tags: ['Online'] };
  if (online.phase === 'committed') return { title: 'Formation sealed', summary: `Waiting for the ${enemy.toLowerCase()} to finish deploying. You can close the game and return with the same link.`, reasons: ['Both formations are revealed together, so neither side can react to the other.'], tags: ['Online', 'Waiting for opponent'] };
  if (online.phase === 'battle' && state.phase === 'playing' && state.currentPlayer !== online.seat) {
    return { title: `${enemy} · planning`, summary: 'Your opponent is planning their turn. You can close the game; it resumes from the same link.', reasons: [], tags: ['Online', 'Enemy turn'] };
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
  showOnlineDialog('Raising the battle…', 'Creating an online battle.');
  const initial = createDeploymentState(SCENARIOS[scenario]!);
  let match: MatchRecord | null;
  try { match = await createMatch(scenario, initial, rankedMode); }
  catch (error) { showOnlineDialog('Could not create the battle', error instanceof Error ? error.message : 'Try again.'); return; }
  if (!match) { showOnlineDialog('Could not create the battle', 'Online play is unavailable right now. Check your connection and try again.'); return; }
  enterOnline(match, 1);
  showInvite();
}

/** Ranked random matchmaking: joins a waiting player's battle, or opens one that waits for the next searcher. */
async function matchmakeRanked() {
  showOnlineDialog('Finding an opponent…', 'Looking for a commander who is waiting for a ranked battle.');
  let id: string;
  try { id = (await rankedRequest<{ match: { id: string } }>('matchmake')).match.id; }
  catch (error) { showOnlineDialog('Could not find an opponent', error instanceof Error ? error.message : 'Try again.'); return; }
  await joinOnline(id, true);
  if (online?.id === id && !online.match.guestPlayer) showInvite();
}

async function joinOnline(id: string, ranked = false) {
  showOnlineDialog('Joining battle…', 'Connecting to the battlefield.');
  let result: Awaited<ReturnType<typeof openMatch>>;
  try { result = await openMatch(id, ranked); }
  catch (error) { showOnlineDialog('Could not join', error instanceof Error ? error.message : 'Try again.'); return; }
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
  dropHorde(); setPlayMode(match.ranked ? 'ranked' : 'online');
  setMatchInUrl(match.id, match.ranked);
  online = { id: match.id, seat, match, phase: 'connecting', applied: 0, turnStart: 0, pending: null, busy: false, sealing: false, revealing: false, latest: null, error: null, stop: () => {},
    ranked: { view: null, key: null, loading: false, failures: 0, failureKey: null, retrying: false, resultText: null } };
  startBattle({ ...match.initialState, currentPlayer: seat });
  const session = online;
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
  if (online.match.ranked) void rankedMenu.check();
  if (online.phase === 'over' || ['host_won', 'guest_won', 'abandoned'].includes(online.match.status)) forgetFormation(online.id);
  online = null;
  setMatchInUrl(null);
  inviteButton.hidden = true;
  leaveButton.hidden = true;
}

/** Reconcile local play with the durable log. Runs on every Realtime change and poll. */
function onSnapshot(snapshot: MatchSnapshot) {
  const session = online!;
  session.latest = snapshot;
  session.match = snapshot.match;
  void loadRankedView(session);
  if (session.busy) return; // playOnlineTurns re-checks the latest snapshot when it finishes
  if (applyMatchStatus(session, snapshot)) return;

  if (session.phase !== 'battle' && session.phase !== 'over') { void syncDeployment(snapshot); return; }
  if (session.pending) { flushOnlineTurn(); return; }
  if (snapshot.turns.length > session.applied) void playOnlineTurns();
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

// Stakes come from both players' current ratings, which another ranked battle can change at any
// time, so the view is also refreshed every turn, not only on status or seat changes.
const rankedViewKey = (match: MatchRecord) => `${match.status}|${match.guestPlayer ?? ''}|${match.turnCount}`;

/** The resignation/timeout dialog text. Ranked battles name the exact outcome once it is rated. */
function showResultText(session: OnlineSession, winner: Player) {
  const { match, ranked } = session;
  let text = `${armyName(winner)} wins by resignation or timeout.`;
  if (ranked.view?.result) text = `${rankedBattleNote(ranked.view).text}.`;
  else if (match.ranked) text += ranked.loading || ranked.key !== rankedViewKey(match) ? ' Updating your Elo…' : ' Open Ranked from the menu to see your new rating.';
  ranked.resultText = text;
  document.getElementById('online-text')!.textContent = text;
}

/** Fetch who this ranked battle is against and what it is worth, once per status, seat or turn change.
 *  Failures retry with backoff, so a blip at the end of a battle doesn't hide the rating change;
 *  snapshots arriving meanwhile wait for the pending retry rather than skipping the backoff. */
async function loadRankedView(session: OnlineSession, retry = false) {
  const { match, ranked } = session;
  const key = rankedViewKey(match);
  if (!match.ranked || ranked.loading || ranked.key === key || (ranked.retrying && !retry)) return;
  if (ranked.failureKey !== key) { ranked.failureKey = key; ranked.failures = 0; }
  ranked.loading = true;
  let loaded = false;
  try {
    const { battle } = await rankedRequest<{ battle: RankedBattleView }>('match', { id: session.id });
    if (online === session) ranked.view = battle;
    loaded = true;
  } catch { /* retried below */ }
  ranked.loading = false;
  if (online !== session) return;
  if (loaded || ++ranked.failures >= 3) ranked.key = key;
  else {
    ranked.retrying = true;
    setTimeout(() => {
      ranked.retrying = false;
      if (online === session) void loadRankedView(session, true);
    }, 2000 * 2 ** ranked.failures);
  }
  // Only touch the dialog while it still shows this battle's result, not a later join or invite.
  const text = document.getElementById('online-text')!;
  const winner = statusWinner(session.match.status);
  if (onlineDialog.open && winner && ranked.resultText !== null && text.textContent === ranked.resultText) showResultText(session, winner);
  draw();
  // The match may have changed while this request was in flight.
  if (ranked.key === key && rankedViewKey(session.match) !== key) void loadRankedView(session);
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
  if (!snapshot.match.guestPlayer) session.phase = 'waiting';
  else if (!mine) { if (!session.sealing) session.phase = 'deploying'; }
  else session.phase = 'committed';
  if (previous === 'connecting' && session.phase === 'committed') showSealedFormation(session);
  if (previous === 'waiting' && session.phase !== 'waiting') {
    battleSound.cue('turn');
    if (onlineDialog.open) onlineDialog.close();
  }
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
  if (!session.match.guestPlayer) {
    setFeedback({ title: 'Waiting for your opponent', summary: session.match.matchmaking
      ? 'Nobody has been paired with you yet. Press Ready once your opponent arrives.'
      : 'Nobody has joined yet. Send the invite link, then press Ready once they arrive.', reasons: [], tags: ['Online'] }, 'pin');
    showInvite(); return;
  }
  battleSound.cue('ready');
  clearSelection();
  session.phase = 'committed';
  session.sealing = true;
  computeSquarePreviews(); draw();
  let sealed = false, problem = 'Check your connection and press Ready again.';
  try { sealed = await commitDeployment(session.id, session.seat, extractFormation(state, session.seat), session.match.ranked); }
  catch (error) { if (error instanceof RankedError) problem = error.message; }
  session.sealing = false;
  if (!sealed) {
    session.phase = 'deploying';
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
