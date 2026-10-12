// src/ui/campaign-map.ts
// The campaign: five linked battles with a persistent army, its map between battles and its autosave.
import { ELITE_XP, VETERAN_XP } from '../types';
import { CAMPAIGN_BATTLES, CAMPAIGN_TITLE, campaignArmySummary, campaignComplete, campaignObjective, campaignRanks, completeCampaignBattle, createCampaignBattle, currentCampaignBattle, startCampaign, type CampaignBattle, type CampaignRun } from '../campaign';
import { loadCampaignSave, writeCampaignSave } from '../campaign-save';
import { regimentCount, troopRank } from '../horde';
import { victoryReason } from '../battle-summary';
import { activeAnimation, computerRunning, returnToMenu, startBattle, state } from '../battle-controller';
import { opponent, setChoosingMap, setOpponent, setPlayMode, settings } from './menus';
import { clearHordeRun, settleWave, terrainSketch, terrainSummary, waveSettled } from './horde-camp';
import { leaveOnline } from './online-play';
import { draw } from './view';

/** The campaign in progress; its battles reuse waveSettled to show the result once. */
export let campaign: CampaignRun | null = null;
export let campaignSaved = true;
const campaignDialog = document.getElementById('campaign') as HTMLDialogElement;
const campaignButton = document.getElementById('start-campaign') as HTMLButtonElement;
let savedCampaign = loadCampaignSave();
/** Short lines about the last victory, kept with the save. */
let campaignReport: string[] = [];

export function campaignMapOpen(): boolean { return campaignDialog.open; }
export function closeCampaignMap() { campaignDialog.close(); }
/** Leaves any campaign; its autosave stays for Continue. */
export function dropCampaign() { campaign = null; }

function checkpointCampaign() {
  if (!campaign) return;
  savedCampaign = { version: 1, run: campaign, difficulty: opponent, report: campaignReport };
  campaignSaved = writeCampaignSave(savedCampaign);
}
/** Opening the map only previews a new campaign; it is saved once the first march begins or on restart. */
function newCampaign(save = true) {
  campaign = startCampaign(); campaignReport = [];
  setOpponent(settings.difficulty);
  if (save) checkpointCampaign();
}
function openCampaign() {
  leaveOnline();
  clearHordeRun(); setPlayMode('solo'); setChoosingMap(false);
  if (savedCampaign) {
    campaign = savedCampaign.run; campaignReport = savedCampaign.report;
    setOpponent(savedCampaign.difficulty);
  } else newCampaign(false);
  showCampaignMap(campaignComplete(campaign!) ? 'complete' : 'map');
  draw();
}
export function leaveCampaign() {
  if (activeAnimation || computerRunning) return;
  if (!campaignSaved && !window.confirm('Autosave is unavailable. Leave anyway? This campaign may be lost when you close the game.')) return;
  campaignDialog.close(); campaign = null;
  returnToMenu(); draw();
}
const TROOPS = { infantry: 'musketeers', cavalry: 'cavalry', artillery: 'guns' } as const;
const TROOP = { infantry: 'musketeers', cavalry: 'cavalry', artillery: 'gun' } as const;
function enemySummary(battle: CampaignBattle): string {
  const types = (['infantry', 'cavalry', 'artillery'] as const).map(type => [type, battle.enemy.filter(u => u.type === type).length] as const)
    .filter(([, count]) => count).map(([type, count]) => `${count} ${count === 1 ? TROOP[type] : TROOPS[type]}`).join(', ');
  const elites = battle.enemy.filter(u => (u.xp ?? 0) >= ELITE_XP).length;
  const veterans = battle.enemy.filter(u => (u.xp ?? 0) >= VETERAN_XP && (u.xp ?? 0) < ELITE_XP).length;
  return `${types}${elites ? ` · ${elites} Elite` : ''}${veterans ? ` · ${veterans} Veteran` : ''}`;
}
function campaignReward(battle: CampaignBattle): string {
  if (battle === CAMPAIGN_BATTLES.at(-1)) return 'Victory in the war';
  const joining = (['infantry', 'cavalry', 'artillery'] as const).map(type => [type, battle.reinforcements.filter(t => t === type).length] as const)
    .filter(([, count]) => count).map(([type, count]) => `+${regimentCount(type, count)}`);
  return [...joining, `+${battle.experience} XP`].join(' · ');
}
/** The campaign map: battles won, the next one in full, and those still ahead. */
function showCampaignMap(screen: 'map' | 'defeat' | 'complete', report = campaignReport) {
  if (!campaign) return;
  const run = campaign, current = currentCampaignBattle(run);
  campaignDialog.dataset.screen = screen;
  document.getElementById('campaign-kicker')!.textContent = `Campaign · ${CAMPAIGN_TITLE}`;
  document.getElementById('campaign-title')!.textContent = !current ? 'The war is won'
    : `Battle ${run.battle + 1} of ${CAMPAIGN_BATTLES.length}${screen === 'defeat' ? ' lost' : ''}`;
  document.getElementById('campaign-summary')!.textContent = !current ? `All ${CAMPAIGN_BATTLES.length} battles won · ${campaignArmySummary(run)}`
    : screen === 'defeat' ? 'Your army is restored to how it marched in. Try again.' : `Your army: ${campaignArmySummary(run)}`;
  const reportLine = document.getElementById('campaign-report')!;
  reportLine.hidden = !report.length;
  reportLine.textContent = report.join('\n');
  document.getElementById('campaign-battles')!.replaceChildren(...CAMPAIGN_BATTLES.map((battle, i) => {
    const item = document.createElement('li');
    item.className = i < run.battle ? 'done' : i === run.battle ? 'current' : 'locked';
    const step = document.createElement('span'); step.className = 'step'; step.textContent = i < run.battle ? '✓' : String(i + 1);
    const name = document.createElement('span'); name.className = 'name'; name.textContent = battle.title;
    item.append(step, name);
    if (battle === current) {
      const detail = document.createElement('div'); detail.className = 'detail';
      const story = document.createElement('p'); story.textContent = battle.story;
      const row = document.createElement('div'); row.className = 'detail-row';
      const facts = document.createElement('dl');
      const fact = (label: string, text: string) => {
        const term = document.createElement('dt'), value = document.createElement('dd');
        term.textContent = label; value.textContent = text; facts.append(term, value);
      };
      fact('Goal', campaignObjective(battle));
      fact('Enemy', enemySummary(battle));
      fact('Ground', terrainSummary(battle));
      fact('Reward', campaignReward(battle));
      row.append(terrainSketch(battle), facts);
      detail.append(story, row);
      item.append(detail);
    }
    return item;
  }));
  const march = document.getElementById('campaign-march')!;
  march.textContent = !current ? 'New campaign' : screen === 'defeat' ? 'Retry battle →' : 'March to battle →';
  document.getElementById('campaign-restart')!.hidden = !current;
  if (!campaignDialog.open) campaignDialog.showModal();
  campaignDialog.scrollTop = 0;
  march.focus({ preventScroll: true });
}
/** Shows the campaign map once a campaign battle is decided and the computer has finished its turn. */
export function campaignAfterBattle() {
  if (campaign && !computerRunning && !waveSettled) showCampaignResult();
}
function showCampaignResult() {
  if (!campaign) return;
  settleWave();
  const before = campaign, battle = currentCampaignBattle(before);
  if (!battle) return;
  if (state.winner !== 1) { showCampaignMap('defeat', [victoryReason(state)]); return; }
  campaign = completeCampaignBattle(before, state);
  const lost = campaign.lost - before.lost;
  const promoted = campaignRanks(campaign.army.filter(unit => {
    const previous = before.army.find(u => u.id === unit.id);
    return previous && troopRank(previous) !== troopRank(unit);
  }));
  const joined = campaignReward(battle).split(' · ').filter(part => !part.endsWith('XP'));
  const gains = [...promoted ? [`Promoted: ${promoted}`] : [], ...joined.length && !campaignComplete(campaign) ? [`Joined: ${joined.join(', ')}`] : []];
  campaignReport = [`Victory at ${battle.title} · ${lost ? `${lost} regiment${lost === 1 ? '' : 's'} lost` : 'no losses'}`, ...gains.length ? [gains.join(' · ')] : []];
  checkpointCampaign();
  showCampaignMap(campaignComplete(campaign) ? 'complete' : 'map');
}

/** The menu's campaign button, refreshed on every draw. */
export function syncCampaignButton() {
  const next = savedCampaign && currentCampaignBattle(savedCampaign.run);
  campaignButton.querySelector('strong')!.textContent = !savedCampaign ? 'Campaign' : next ? 'Continue Campaign' : 'Campaign won';
  campaignButton.querySelector('.mode-text > span')!.textContent = next && savedCampaign ? `Battle ${savedCampaign.run.battle + 1}/${CAMPAIGN_BATTLES.length} · ${next.title}`
    : savedCampaign ? 'Play the five battles again' : `${CAMPAIGN_BATTLES.length} linked battles · your army carries over`;
}

export function setupCampaign() {
  campaignDialog.addEventListener('cancel', event => event.preventDefault());
  campaignButton.onclick = openCampaign;
  document.getElementById('campaign-march')!.onclick = () => {
    if (!campaign || !campaignDialog.open) return;
    if (campaignComplete(campaign)) { newCampaign(); showCampaignMap('map'); draw(); return; }
    checkpointCampaign();
    campaignDialog.close();
    startBattle(createCampaignBattle(campaign));
    draw();
  };
  document.getElementById('campaign-exit')!.onclick = leaveCampaign;
  document.getElementById('campaign-restart')!.onclick = () => {
    if (!campaign || !window.confirm('Restart the campaign? Your army and progress will be lost.')) return;
    newCampaign(); showCampaignMap('map'); draw();
  };
}
