// src/ui/horde-camp.ts
// Horde runs between battles: the commander choice, the camp after each wave (the route's reward, then the next
// route), the final result, autosaves (the battle in progress included), and the Daily March board.
import type { HordeCommander, HordeCommanderId, HordeRun } from '../horde';
import { startHorde, createHordeBattle, completeHordeWave, chooseHordeCards, applyHordeCard, chooseHordeRoutes, chooseHordeRoute, troopRank, hordeExperience, hordeReward, hordeRewardText, breakCamp, CAMP_EXPERIENCE, forcedMarchRegiments, hordeEnemyRegiments, hordeSpoils, regimentCount, HORDE_ARMIES, HORDE_COMMANDERS, HORDE_FINAL_WAVE, HORDE_HOLD_TURNS, HORDE_GLORY, isFinalWave, hordeMarshal, hordeRandom, chooseHordeCommanders, dailySeed, hordeRunLosses, hordeArmySummary } from '../horde';
import { loadHordeSave, writeHordeSave, type HordeBattleSave, type HordeSave } from '../horde-save';
import { levelRecord, loadHordeRecords, recordHordeRun, saveHordeRecords, unlockedGlory } from '../horde-records';
import type { AIDifficulty } from '../ai';
import { saveSettings } from '../settings';
import { statTiles, tallyBattle, type HordeStats } from '../horde-stats';
import type { TerrainMap } from '../terrain';
import type { Weather } from '../types';
import { beginDailyRecord, dailyCounts, dailyKey, fetchDailyBoard, flushDailyRecord, updateDailyRecord } from '../daily';
import { battleReport, battleHighlights } from '../battle-summary';
import { enemyArt, upgradeArt, weatherIcon } from '../card-art';
import { activeAnimation, bestBlueAssault, computerRunning, hordeBattle, hordeBattleProgress, openingState, resumeHordeBattle, returnToMenu, startBattle, state, strongestAssault } from '../battle-controller';
import { introduceOpenField, opponent, setOpponent, setPlayMode, settings } from './menus';
import { coordinate, WEATHER_TEXT } from '../feedback';
import { flagColOf } from '../game-state';
import { leaveOnline } from './online-play';
import { campaign, dropCampaign, leaveCampaign } from './campaign-map';
import { draw } from './view';

export let horde: HordeRun | null = null;
/** The battle's result has been shown (camp or campaign map), so it is not shown again. */
export let waveSettled = false;
/** Bests, commander records and glory unlocks on this device, per opponent level. */
let records = loadHordeRecords();
const LEVEL_NAMES: Record<AIDifficulty, string> = { recruit: 'Recruit', veteran: 'Veteran', marshal: 'Marshal', emperor: 'Emperor' };
/** The opponent level of the run in progress: the Daily March always faces the Veteran. */
const runLevel = (): AIDifficulty => dailyDay ? 'veteran' : opponent;
/** The UTC day of the daily run in progress, or null for an ordinary run. */
export let dailyDay: string | null = null;
/** Whether the daily run in progress is the day's board run, rather than practice. */
let boardRun = false;
const hordeButton = document.getElementById('start-horde') as HTMLButtonElement;
const hordeCamp = document.getElementById('horde-camp') as HTMLDialogElement;
const hordeBoard = document.getElementById('horde-board')!;
const hordeMarshalNote = document.getElementById('horde-marshal')!;
const commanderTitle = (run: HordeRun | null) => run?.commander ? HORDE_COMMANDERS[run.commander].title : '';
const ordinal = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'}`;
type DailyOutcome = import('../daily').DailyOutcome | 'practice';
/** The finished daily run and how its submission went, so showing the final screen again never submits twice. */
let dailyFinish: { run: HordeRun; outcome: Promise<DailyOutcome> } | null = null;
let boardRequest = 0;
let savedHorde = loadHordeSave(false), savedDaily = loadHordeSave(true);
export let hordeSaved = true;
let campReport: string[] = [], campSummary = '';
/** The last finished run added to the records, so showing its final screen again never counts it twice. */
let recordedRun: HordeRun | null = null;

/** The camp dialog is up: the board takes no orders. */
export function campOpen(): boolean { return hordeCamp.open; }
export function closeCamp() { hordeCamp.close(); }
export function settleWave() { waveSettled = true; }
/** Leaves any Horde run; its autosave stays for Continue. */
export function dropHorde() { horde = null; }
export function clearHordeRun() { horde = null; dailyDay = null; boardRun = false; }
/** A battle is starting: it is fought before the camp shows again. */
export function resetWave() {
  if (horde) hordeCamp.dataset.screen = 'battle';
  waveSettled = false;
}

/** How far the saved battle had got, so the save is rewritten only after a new order. */
let savedProgress: string | null = null;
function checkpointHorde(stage: HordeSave['stage'], battle?: HordeBattleSave) {
  if (!horde) return;
  if (!battle) savedProgress = null;
  const save: HordeSave = { version: 1, run: horde, stage, dailyDay, boardRun,
    difficulty: opponent, ...battle ? { battle } : {},
    report: campReport, summary: campSummary };
  if (dailyDay) savedDaily = save; else savedHorde = save;
  hordeSaved = writeHordeSave(!!dailyDay, save);
}
function openHorde(daily: boolean) {
  const save = daily ? savedDaily : savedHorde;
  if (!save) { showHordeCommanders(daily); return; }
  leaveOnline(); setPlayMode('solo'); dropCampaign();
  horde = save.run; dailyDay = save.dailyDay; boardRun = save.boardRun;
  campReport = save.report; campSummary = save.summary;
  setOpponent(save.difficulty);
  hideBoard();
  if (save.stage === 'battle') {
    // Switching runs from the commander screen goes straight back into battle, where it was left. A battle that
    // can't be replayed (saved under other rules, or damaged) starts again from the wave's opening army.
    hordeCamp.close();
    const opening = createHordeBattle(horde);
    if (!save.battle || !resumeHordeBattle(save.battle, opening)) {
      // Saves from before battles resumed in place restart a battle that had begun: counted as the retry it was.
      if (save.begun) {
        horde = { ...horde, retries: Math.min(1000, (horde.retries ?? 0) + 1) };
        if (boardRun && dailyDay) updateDailyRecord(dailyDay, horde.wave - 1, horde.lost ?? 0, horde.retries);
      }
      checkpointHorde('battle');
      startBattle(opening);
    }
  }
  else {
    waveSettled = true;
    document.getElementById('horde-title')!.textContent = save.stage === 'reward' ? `Wave ${horde.wave} cleared` : 'Choose your next battle';
    document.getElementById('horde-summary')!.textContent = campSummary;
    renderHordeReport(campReport);
    if (save.stage === 'reward') showHordeReward(); else showHordeRoutes();
    presentCamp();
  }
  draw();
}
/** Opens or keeps the camp open on a new screen from its top, so the heading and summary show first on short (landscape) phones. */
function presentCamp(focus?: HTMLElement | null) {
  if (!hordeCamp.open) hordeCamp.showModal();
  focus?.focus({ preventScroll: true });
  hordeCamp.scrollTop = 0;
}
/** Your army and its upgrades, shown while choosing an upgrade or a battle. */
function renderHordeArmy() {
  const line = document.getElementById('horde-army')!;
  line.hidden = !horde;
  if (!horde) return;
  const { army, upgrades } = hordeArmySummary(horde);
  const strong = document.createElement('strong'); strong.textContent = army;
  const span = document.createElement('span'); span.textContent = upgrades ? `Upgrades: ${upgrades}` : 'No upgrades yet';
  line.replaceChildren(strong, span);
}
function renderHordeReport(lines: string[]) {
  const report = document.getElementById('horde-report')!;
  report.hidden = !lines.length;
  report.textContent = lines.join('\n');
}
function pauseHorde() {
  if (!horde || activeAnimation || computerRunning) return;
  if (!hordeSaved && !window.confirm('Autosave is unavailable. Leave anyway? This run may be lost when you close the game.')) return;
  hordeCamp.close(); clearHordeRun();
  returnToMenu(); draw();
}
/** Play Horde opens the Daily March: one in progress, or today's while its board run is still open; otherwise a free run. */
const opensDaily = () => !!savedDaily || dailyCounts(dailyKey());
/** The Daily March / Free run switch atop the commander screen; a run's autosave resumes when switched to. */
function syncHordeMode() {
  for (const button of document.querySelectorAll<HTMLButtonElement>('[data-horde-mode]')) {
    const daily = button.dataset.hordeMode === 'daily', save = daily ? savedDaily : savedHorde;
    button.setAttribute('aria-checked', String(daily === !!dailyDay));
    button.querySelector('small')!.textContent = save ? `Saved · wave ${save.run.wave}`
      : daily ? dailyCounts(dailyKey()) ? 'Today · leaderboard' : 'Practice today' : 'Any level · Glory';
    button.onclick = () => {
      if (hordeCamp.dataset.screen !== 'commander' || daily === !!dailyDay) return;
      openHorde(daily);
    };
  }
}
/** Opens the commander choice for a new run; a daily run seeds it with today's date. */
function showHordeCommanders(daily: boolean) {
  dailyDay = daily ? dailyKey() : null;
  horde = null;
  const seed = dailyDay ? dailySeed(dailyDay) : undefined, practice = !!dailyDay && !dailyCounts(dailyDay);
  hordeCamp.dataset.screen = 'commander';
  // The switch above already names the run.
  document.getElementById('horde-title')!.textContent = 'Choose your commander';
  document.getElementById('horde-summary')!.textContent = !dailyDay
    ? 'Your commander sets your starting army and how it grows. Enemy marshals lead the 5th and final waves.'
    : practice
    ? 'Everyone faces the same commanders, battles and Veteran opponent today. Your board run is already in; this one is practice.'
    : 'Everyone faces the same commanders, battles and Veteran opponent today. Saved until you finish or end it.';
  document.getElementById('horde-choice')!.textContent = `Choose a commander → Wave 1${practice ? ' · practice run' : dailyDay ? ' · counts for the board' : ''}`;
  hordeMarshalNote.hidden = true;
  syncHordeMode();
  syncHordeOptions();
  commanderOffer = chooseHordeCommanders(seed);
  renderCommanders(seed);
  document.getElementById('horde-leave')!.textContent = 'Main menu';
  // A board run left unfinished, or sent while offline, goes out first so the board includes it.
  if (dailyDay) { const day = dailyDay; void showDailyBoard(day, flushDailyRecord(day).then(outcome => outcome ?? undefined)); } else hideBoard();
  presentCamp(document.getElementById('horde-cards')!.firstElementChild as HTMLElement | null);
}
/** The commanders on offer, kept while the run options change so the choice never reshuffles. */
let commanderOffer: HordeCommander[] = [];
/** Each commander's card, with their record at the chosen opponent level. */
function renderCommanders(seed: number | undefined) {
  const cards = document.getElementById('horde-cards')!;
  const level = dailyDay ? 'veteran' : settings.difficulty;
  cards.replaceChildren(...commanderOffer.map(commander => {
    const button = document.createElement('button');
    const title = document.createElement('strong'); title.textContent = commander.title;
    const description = document.createElement('span'); description.textContent = commander.description;
    const art = upgradeArt(`commander-${commander.id}`);
    if (art) button.append(art);
    button.append(title, description);
    const record = levelRecord(records, level).commanders[commander.id];
    if (record) {
      const line = document.createElement('small'); line.className = 'record';
      line.textContent = `${LEVEL_NAMES[level]} best: ${record.best}/${HORDE_FINAL_WAVE}${record.wins ? ` · ${record.wins} win${record.wins === 1 ? '' : 's'}` : ''}`;
      button.append(line);
    }
    button.onclick = () => {
      if (!hordeCamp.open || hordeCamp.dataset.screen !== 'commander') return;
      beginHordeRun(commander.id, seed);
    };
    return button;
  }));
}
/** The commander screen's run options: opponent, glory and the Open Field, for ordinary runs only. */
function syncHordeOptions() {
  const options = document.getElementById('horde-options')!;
  options.hidden = !!dailyDay;
  if (dailyDay) return;
  const level = settings.difficulty, unlocked = unlockedGlory(records, level), glory = Math.min(records.glory, unlocked);
  for (const button of document.querySelectorAll<HTMLButtonElement>('[data-horde-level]')) {
    button.setAttribute('aria-checked', String(button.dataset.hordeLevel === level));
    button.onclick = () => {
      if (hordeCamp.dataset.screen !== 'commander') return;
      settings.difficulty = button.dataset.hordeLevel as AIDifficulty;
      saveSettings(settings); setOpponent(settings.difficulty);
      syncHordeOptions(); renderCommanders(undefined);
    };
  }
  document.getElementById('horde-glory-row')!.hidden = unlocked < 1;
  const note = document.getElementById('horde-glory-note')!;
  note.hidden = unlocked < 1;
  document.getElementById('horde-glory')!.replaceChildren(...Array.from({ length: unlocked + 1 }, (_, value) => {
    const button = document.createElement('button');
    button.setAttribute('role', 'radio');
    button.setAttribute('aria-checked', String(value === glory));
    button.textContent = value ? String(value) : 'Off';
    button.onclick = () => { if (hordeCamp.dataset.screen !== 'commander') return; records = { ...records, glory: value }; saveHordeRecords(records); syncHordeOptions(); };
    return button;
  }));
  note.textContent = glory ? `${HORDE_GLORY[glory - 1]!.description}${glory > 1 ? ` Plus Glory ${glory === 2 ? '1' : `1–${glory - 1}`}.` : ''}`
    : `You have unlocked harder runs: Glory 1 to ${unlocked}.`;
  const field = document.getElementById('horde-open-field')!;
  field.setAttribute('aria-pressed', String(settings.openField));
  document.getElementById('horde-open-field-note')!.textContent = settings.openField ? 'On · 4×5, shoves' : 'Off · 3×4';
  field.onclick = () => {
    if (hordeCamp.dataset.screen !== 'commander') return;
    settings.openField = !settings.openField; saveSettings(settings); syncHordeOptions();
    if (settings.openField) introduceOpenField();
  };
}
function beginHordeRun(commander: HordeCommanderId, seed?: number) {
  hordeCamp.close();
  leaveOnline();
  setPlayMode('solo'); dropCampaign();
  setOpponent(dailyDay ? 'veteran' : settings.difficulty);
  const glory = dailyDay ? 0 : Math.min(records.glory, unlockedGlory(records, settings.difficulty));
  horde = startHorde(undefined, { commander, seed: seed ?? Math.floor(Math.random() * 0x100000000),
    ...!dailyDay ? { glory, openField: settings.openField } : {} });
  campReport = []; campSummary = '';
  boardRun = !!dailyDay && dailyCounts(dailyDay);
  if (boardRun) beginDailyRecord(dailyDay!, commander);
  checkpointHorde('battle');
  startBattle(createHordeBattle(horde));
  draw();
}
function hideBoard() { boardRequest++; hordeBoard.hidden = true; }
/** Fills the daily leaderboard, after the run's submission when one is given; replies for an older screen are dropped. */
async function showDailyBoard(day: string, outcome?: Promise<DailyOutcome | undefined>) {
  const request = ++boardRequest, stale = () => request !== boardRequest || !hordeCamp.open;
  hordeBoard.hidden = false;
  const title = document.createElement('h3'); title.textContent = day === dailyKey() ? `Today's board` : `Board · ${day}`;
  const status = document.createElement('p'); status.className = 'board-status'; status.setAttribute('role', 'status');
  const note = document.createElement('p'); note.className = 'board-note'; note.textContent = 'Loading…';
  hordeBoard.replaceChildren(title, note);
  status.textContent = 'Sending your run to the board…';
  if (outcome) title.after(status);
  const result = await outcome;
  if (stale()) return;
  if (!result) status.remove();
  else {
    status.dataset.tone = result;
    status.textContent = result === 'recorded' ? 'Recorded on this board.'
      : result === 'practice' ? 'Practice run: your board run is already in.'
      : result === 'already' ? 'Your earlier run is already on this board.'
      : result === 'expired' ? 'This run started too long ago to enter the board.'
      : 'Couldn\'t reach the board yet. Your run will be sent the next time you open Daily March.';
  }
  const entries = await fetchDailyBoard(day);
  if (stale()) return;
  if (!entries) { note.textContent = 'The board is out of reach. Check your connection.'; return; }
  if (!entries.length) { note.textContent = 'No runs recorded on this board.'; return; }
  const mine = entries.find(entry => entry.mine);
  if (mine && result && result !== 'offline' && result !== 'expired') status.textContent += ` ${result === 'recorded' ? 'You stand' : 'It stands'} ${ordinal(mine.place)}.`;
  const list = document.createElement('ol');
  list.append(...entries.map((entry, i) => {
    const item = document.createElement('li');
    if (entry.mine) item.className = 'mine';
    if (i && entry.place > entries[i - 1]!.place + 1) item.classList.add('gap');
    const place = document.createElement('span'); place.className = 'place'; place.textContent = String(entry.place);
    const who = document.createElement('span'); who.className = 'who';
    const name = document.createElement('span'); name.textContent = `${entry.name}${entry.mine ? ' (you)' : ''}`; name.title = name.textContent;
    const commander = document.createElement('small'); commander.textContent = HORDE_COMMANDERS[entry.commander]?.title ?? entry.commander;
    who.append(name, commander);
    const score = document.createElement('span'); score.className = 'score'; score.textContent = `${entry.waves}/${HORDE_FINAL_WAVE}`;
    const lost = document.createElement('small'); lost.textContent = `${entry.lost} lost${entry.retries ? ` · ${entry.retries} ${entry.retries === 1 ? 'retry' : 'retries'}` : ''}`;
    score.append(lost);
    item.append(place, who, score);
    return item;
  }));
  note.remove();
  hordeBoard.append(list);
  const row = list.querySelector<HTMLElement>('li.mine');
  if (row) list.scrollTop = row.offsetTop - (list.clientHeight - row.offsetHeight) / 2;
}
/** Opens the camp once a Horde battle is decided and the computer has finished its turn. */
export function campAfterBattle() {
  if (horde && !computerRunning && !waveSettled) showHordeCamp();
}
function showHordeCamp() {
  if (!horde) return;
  waveSettled = true;
  // No retries: a defeat ends the run.
  if (state.winner !== 1) { showHordeFinal(horde.wave - 1, hordeRunLosses(horde, state)); return; }
  if (isFinalWave(horde)) { showHordeFinal(horde.wave, hordeRunLosses(horde, state)); return; }
  const previousArmy = horde.army;
  const stats = openingState ? tallyBattle(horde, openingState, state, bestBlueAssault) : horde.stats;
  horde = { ...completeHordeWave(horde, state), ...stats ? { stats } : {} };
  if (boardRun && dailyDay) updateDailyRecord(dailyDay, horde.wave, horde.lost ?? 0, horde.retries ?? 0);
  hordeCamp.dataset.screen = 'reward';
  document.getElementById('horde-title')!.textContent = `Wave ${horde.wave} cleared`;
  const reinforcements = horde.army.filter(unit => !previousArmy.some(previous => previous.id === unit.id));
  const recruited = (['infantry', 'warriors', 'cavalry', 'artillery'] as const).map(type => [type, reinforcements.filter(unit => unit.type === type).length] as const)
    .filter(([, count]) => count).map(([type, count]) => `+${regimentCount(type, count)}`).join(' · ');
  const camp = hordeReward(horde.plan) === 'camp';
  const healed = horde.army.filter(unit => {
    const previous = previousArmy.find(u => u.id === unit.id);
    return previous && previous.level < (previous.maxLevel ?? previous.level) && unit.level === unit.maxLevel;
  }).length, wounded = horde.army.filter(unit => unit.level < (unit.maxLevel ?? unit.level)).length;
  const experience = hordeExperience(horde.plan);
  const health = camp ? `Camp: all healed · +${experience + CAMP_EXPERIENCE} XP fought, +${CAMP_EXPERIENCE} rested`
    : `${[healed && `${healed} rested to full`, wounded ? `${wounded} wounded` : 'No wounded'].filter(Boolean).join(' · ')} · +${experience} XP for deployed survivors`;
  document.getElementById('horde-summary')!.textContent = `${horde.commander ? `${commanderTitle(horde)} · ` : ''}${health}${recruited ? ` · ${recruited}` : ''}`;
  const promotions = horde.army.filter(unit => {
    const previous = previousArmy.find(u => u.id === unit.id);
    return previous && troopRank(previous) !== troopRank(unit);
  });
  campReport = [...openingState ? battleReport(openingState, state) : [], ...battleHighlights(state, strongestAssault)];
  if (promotions.length) campReport.push(`Promoted: ${(['Veteran', 'Elite'] as const).map(rank => [rank, promotions.filter(u => troopRank(u) === rank).length] as const)
    .filter(([, count]) => count).map(([rank, count]) => `${count} ${rank}`).join(' · ')}`);
  campSummary = document.getElementById('horde-summary')!.textContent!;
  // A camp has no card to choose: the march goes straight on to the next battle.
  if (camp) {
    horde = breakCamp(horde); renderHordeReport(campReport); showHordeRoutes();
    document.getElementById('horde-title')!.textContent = `Wave ${horde.wave - 1} cleared`;
    return;
  }
  checkpointHorde('reward');
  showHordeReward();
}
function showHordeReward() {
  if (!horde) return;
  hordeCamp.dataset.screen = 'reward';
  renderHordeReport(campReport);
  renderHordeArmy();
  const reinforcements = hordeReward(horde.plan) === 'reinforcements' && horde.army.length < 24;
  document.getElementById('horde-choice')!.textContent = `Choose ${reinforcements ? 'reinforcements' : 'an upgrade'} → ${horde.wave + 1 >= HORDE_FINAL_WAVE ? 'Final wave' : `Wave ${horde.wave + 1} of ${HORDE_FINAL_WAVE}`}`;
  const cards = document.getElementById('horde-cards')!;
  const offered = chooseHordeCards(horde, hordeRandom(horde, 'cards'));
  cards.replaceChildren(...offered.map(card => {
    const button = document.createElement('button');
    if (card.id === 'guard-cavalry') button.classList.add('guard-card');
    const title = document.createElement('strong'); title.textContent = card.title;
    const description = document.createElement('span'); description.textContent = card.description;
    const art = upgradeArt(card.id);
    if (art) button.append(art);
    button.append(title, description);
    button.onclick = () => {
      if (!horde || !hordeCamp.open || hordeCamp.dataset.screen !== 'reward') return;
      horde = applyHordeCard(horde, card.id);
      showHordeRoutes();
    };
    return button;
  }));
  document.getElementById('horde-leave')!.textContent = 'End run';
  hordeMarshalNote.hidden = true;
  hideBoard();
  presentCamp(document.getElementById('horde-cards')!.firstElementChild as HTMLElement | null);
}
/** A miniature of the field, enemy home row on top, as blue sees it. */
export function terrainSketch(plan: { terrain: TerrainMap; weather?: Weather }): HTMLElement {
  const sketch = document.createElement('div');
  sketch.className = 'route-map';
  // The weather is painted over the field: mist, rain streaks or churned mud.
  if (plan.weather) sketch.dataset.weather = plan.weather;
  sketch.setAttribute('aria-hidden', 'true');
  sketch.style.gridTemplateColumns = `repeat(${plan.terrain[0]?.length ?? 3}, 1fr)`;
  for (const row of [...plan.terrain].reverse()) for (const terrain of row) {
    const cell = document.createElement('i');
    cell.className = terrain;
    sketch.append(cell);
  }
  return sketch;
}
export function terrainSummary(plan: { terrain: TerrainMap }): string {
  const count = (terrain: string) => plan.terrain.flat().filter(t => t === terrain).length;
  const woods = count('woods'), hills = count('hill'), farmhouses = count('farmhouse');
  const parts = [woods && `${woods} wood${woods === 1 ? '' : 's'}`, hills && `${hills} hill${hills === 1 ? '' : 's'}`,
    farmhouses && `${farmhouses} farmhouse${farmhouses === 1 ? '' : 's'}`].filter(Boolean);
  return parts.length ? parts.join(', ') : 'All plain';
}
function showHordeRoutes() {
  if (!horde) return;
  hordeCamp.dataset.screen = 'route';
  document.getElementById('horde-title')!.textContent = 'Choose your next battle';
  renderHordeArmy();
  checkpointHorde('route');
  document.getElementById('horde-leave')!.textContent = 'End run';
  const marshal = hordeMarshal(horde);
  document.getElementById('horde-choice')!.textContent = (isFinalWave(horde)
    ? 'Final wave: the enemy\'s strongest army'
    : `Wave ${horde.wave} of ${HORDE_FINAL_WAVE} · pick one · take their flag or destroy their army`);
  hordeMarshalNote.hidden = !marshal;
  if (marshal) {
    const name = document.createElement('strong'); name.textContent = `${marshal.name}${marshal.epithet.startsWith('of ') ? ` ${marshal.epithet}` : `, ${marshal.epithet},`} takes the field`;
    const edge = document.createElement('span'); edge.textContent = `He leads whichever army you face. ${marshal.description}`;
    hordeMarshalNote.replaceChildren(name, edge);
  }
  const cards = document.getElementById('horde-cards')!;
  const run = horde;
  cards.replaceChildren(...chooseHordeRoutes(run, hordeRandom(run, 'routes')).map(plan => {
    const army = HORDE_ARMIES[plan.army];
    const button = document.createElement('button');
    if (plan.forced) button.classList.add('forced-card');
    const title = document.createElement('strong'); title.textContent = army.title;
    const description = document.createElement('span'); description.textContent = army.description;
    const visuals = document.createElement('div'); visuals.className = 'route-visuals';
    visuals.append(enemyArt(plan.army), terrainSketch(plan));
    // Labelled rows read faster than a run of sentences.
    const facts = document.createElement('dl');
    const fact = (label: string, text: string, className?: string) => {
      const term = document.createElement('dt'), detail = document.createElement('dd');
      term.textContent = label; detail.textContent = text;
      if (className) term.className = detail.className = className;
      facts.append(term, detail);
    };
    // What differs between the routes comes first, so they compare without scrolling back on a phone.
    // Each row states its numbers outright; the orange edge alone marks the forced march.
    if (plan.reward) fact('Reward', hordeRewardText(run, plan), `reward ${plan.reward}`);
    // Weather hampers one arm, so it is weighed against the army: it comes right after the reward.
    if (plan.weather) {
      fact('Weather', `${WEATHER_TEXT[plan.weather].name}: ${WEATHER_TEXT[plan.weather].rule}`, 'weather');
      facts.lastElementChild!.prepend(weatherIcon(plan.weather));
    }
    const enemies = hordeEnemyRegiments(run, plan), extra = forcedMarchRegiments(run.wave);
    fact('Enemy', isFinalWave(run) ? `${enemies} regiments, all Veterans`
      : `${enemies} regiments${plan.forced ? ` (${extra} extra)` : ''}`, plan.forced ? 'forced' : undefined);
    fact('You gain', isFinalWave(run) ? 'Victory: the run is won' : hordeSpoils(run, plan).join('\n'));
    // The usual objective is in the marching orders above; only a held line is spelled out.
    if (plan.objective === 'hold') fact('Objective', `Hold ${coordinate({ col: flagColOf(plan.terrain[0]!.length, 1), row: 0 })} for ${HORDE_HOLD_TURNS} enemy turns, or win as usual`, 'hold');
    fact('Ground', terrainSummary(plan));
    button.append(visuals, title, description, facts);
    button.onclick = () => {
      if (!horde || !hordeCamp.open || hordeCamp.dataset.screen !== 'route') return;
      horde = chooseHordeRoute(horde, plan);
      campReport = []; campSummary = '';
      checkpointHorde('battle');
      hordeCamp.close();
      startBattle(createHordeBattle(horde));
      draw();
    };
    return button;
  }));
  presentCamp(cards.firstElementChild as HTMLElement | null);
}
/** The player conceded a Horde battle: the run ends with the waves cleared so far. */
export function hordeConceded() {
  if (horde) { waveSettled = true; showHordeFinal(horde.wave - 1, hordeRunLosses(horde, state)); }
}
/** The run is over: won, lost (there are no retries) or ended. Its autosave goes. */
function showHordeFinal(cleared: number, lost = horde?.lost ?? 0) {
  if (dailyDay) savedDaily = null; else savedHorde = null;
  hordeSaved = writeHordeSave(!!dailyDay, null);
  // The battle that ended the run is still on the board; earlier ones are in the run's tallies.
  const lastBattle = hordeCamp.dataset.screen === 'battle' ? openingState : null;
  renderHordeReport(lastBattle ? [...battleReport(lastBattle, state), ...battleHighlights(state, strongestAssault)] : campReport);
  renderHordeStats(horde ? lastBattle ? tallyBattle(horde, lastBattle, state, bestBlueAssault) : horde.stats : undefined, horde?.retries ?? 0);
  const retry = document.getElementById('horde-retry')!;
  retry.textContent = dailyDay ? 'Rally again → Today\'s Daily March' : 'Rally again → New run';
  if (dailyDay && horde?.commander) {
    const day = dailyDay, run = horde;
    if (dailyFinish?.run !== run) {
      if (boardRun) updateDailyRecord(day, cleared, lost, run.retries ?? 0);
      dailyFinish = { run, outcome: !boardRun ? Promise.resolve<DailyOutcome>('practice')
        : flushDailyRecord().then(outcome => outcome ?? 'offline') };
      boardRun = false;
    }
    const { outcome } = dailyFinish;
    void showDailyBoard(day, outcome);
    void outcome.then(result => {
      if (dailyFinish?.run === run && hordeCamp.dataset.screen === 'final' && day === dailyKey())
        retry.textContent = 'Rally again → Practice run';
    });
  } else hideBoard();
  hordeMarshalNote.hidden = true;
  const level = runLevel(), won = cleared >= HORDE_FINAL_WAVE;
  // Each finished run is recorded once.
  let newBest = false, unlocked: number | null = null;
  if (horde && recordedRun !== horde) {
    const result = recordHordeRun(records, { level, commander: horde.commander, cleared, glory: horde.glory });
    records = result.records; newBest = result.newBest; unlocked = result.unlocked;
    saveHordeRecords(records);
    recordedRun = horde;
  }
  const best = levelRecord(records, level).best;
  hordeCamp.dataset.screen = 'final';
  document.getElementById('horde-title')!.textContent = won ? 'The horde is broken' : newBest ? 'A new personal best' : 'Your next stand awaits';
  document.getElementById('horde-summary')!.textContent = won
    ? `All ${HORDE_FINAL_WAVE} waves cleared. The enemy's last and strongest army has fallen.`
    : cleared
    ? 'Well fought. Now take it one wave further.'
    : 'Every commander starts somewhere. Regroup and conquer your first wave.';
  document.getElementById('horde-score')!.textContent = `${cleared}/${HORDE_FINAL_WAVE}`;
  document.getElementById('horde-score-label')!.textContent = `Waves cleared${horde?.commander ? ` · ${commanderTitle(horde)}` : ''}`;
  document.getElementById('horde-best')!.textContent = unlocked
    ? `Glory ${unlocked} unlocked: ${HORDE_GLORY[unlocked - 1]!.description}`
    : best >= HORDE_FINAL_WAVE
    ? `${LEVEL_NAMES[level]} best: ${best} · Horde conquered${horde?.glory ? ` · Glory ${horde.glory}` : ''}`
    : `${LEVEL_NAMES[level]} best: ${best} · Next target: ${best + 1} cleared`;
  document.getElementById('horde-leave')!.textContent = 'Main menu';
  presentCamp(retry);
}
/** The run's tallies as a grid of tiles under the score; hidden before any battle was fought. */
function renderHordeStats(stats: HordeStats | undefined, retries: number) {
  const grid = document.getElementById('horde-stats')!;
  grid.hidden = !stats?.battles;
  if (!stats?.battles) { grid.replaceChildren(); return; }
  grid.replaceChildren(...statTiles(stats, retries).map(tile => {
    const item = document.createElement('div');
    const value = document.createElement('strong'); value.textContent = tile.value;
    const label = document.createElement('span'); label.textContent = tile.label;
    item.append(value, label);
    if (tile.note) { const note = document.createElement('small'); note.textContent = tile.note; item.append(note); }
    return item;
  }));
}

/** Menu buttons and in-battle Horde controls, refreshed on every draw. */
export function syncHordeControls() {
  // Once the armies meet, the battle is saved after every order, so leaving it (or Android closing the app) is never a retry.
  const save = dailyDay ? savedDaily : savedHorde, progress = horde && !waveSettled && save?.stage === 'battle' ? hordeBattleProgress() : null;
  if (progress && progress !== savedProgress) {
    const battle = hordeBattle();
    if (battle) { checkpointHorde('battle', battle); savedProgress = progress; }
  }
  // Short titles: on a phone a long one wraps and strands its last word. The details go in the line below.
  const daily = opensDaily();
  hordeButton.querySelector('strong')!.textContent = savedDaily || (savedHorde && !daily) ? 'Continue Horde' : 'Play Horde';
  hordeButton.querySelector('.mode-text > span')!.textContent = savedDaily
    ? `Daily March · wave ${savedDaily.run.wave} · autosaved`
    : daily ? `Today's Daily March · ${savedHorde ? 'free run saved' : 'leaderboard'}`
    : savedHorde ? `Wave ${savedHorde.run.wave} · ${savedHorde.stage === 'battle' ? savedHorde.battle ? 'battle in progress' : 'ready to march' : 'choose your next upgrade or battle'}`
    : `Survive ${HORDE_FINAL_WAVE} waves · one life`;
  for (const id of ['horde-pause', 'horde-abort']) {
    const button = document.getElementById(id) as HTMLButtonElement;
    button.hidden = !(horde || (campaign && id === 'horde-pause')) || state.phase === 'game-over' || state.phase === 'scenario-select';
    button.title = id !== 'horde-pause' ? '' : campaign ? 'Save and leave; resume at the start of this battle' : 'Save and leave; resume where you left off';
    button.disabled = !!activeAnimation || computerRunning;
  }
  const bestBadge = document.getElementById('horde-best-badge')!;
  const best = levelRecord(records, settings.difficulty).best;
  bestBadge.hidden = !best;
  bestBadge.textContent = `Best · ${best} wave${best === 1 ? '' : 's'} · ${LEVEL_NAMES[settings.difficulty]}`;
}

export function setupHordeCamp() {
  hordeCamp.addEventListener('cancel', event => event.preventDefault());
  document.getElementById('horde-pause')!.onclick = () => { if (campaign) leaveCampaign(); else pauseHorde(); };
  document.getElementById('horde-camp-pause')!.onclick = pauseHorde;
  document.getElementById('horde-abort')!.onclick = () => {
    if (!horde || activeAnimation || computerRunning || !window.confirm('Abandon this Horde run? Its autosave will be deleted.')) return;
    waveSettled = true;
    showHordeFinal(horde.wave - 1, state.phase === 'deployment' ? horde.lost ?? 0 : hordeRunLosses(horde, state));
  };
  hordeButton.onclick = () => openHorde(opensDaily());
  document.getElementById('horde-retry')!.onclick = () => showHordeCommanders(!!dailyDay);
  document.getElementById('horde-leave')!.onclick = () => {
    if (horde && ['reward', 'route'].includes(hordeCamp.dataset.screen ?? '')
        && !window.confirm('End this Horde run? Its autosave will be deleted.')) return;
    if (horde && hordeCamp.dataset.screen === 'reward') { showHordeFinal(horde.wave); return; }
    // The upgrade already advanced the wave counter.
    if (horde && hordeCamp.dataset.screen === 'route') { showHordeFinal(horde.wave - 1); return; }
    hordeCamp.close(); clearHordeRun();
    returnToMenu(); draw();
  };
}
