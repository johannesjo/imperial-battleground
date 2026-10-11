// src/main.ts
// Wires the screens together and starts the game. The battle itself lives in battle-controller.ts;
// the screens around it in src/ui/.
import { loadArt } from './art';
import { screenToGrid, screenToScenario } from './renderer';
import { SCENARIOS } from './types';
import { deploymentView } from './deployment';
import { setupInput } from './input';
import { handleAction, isFlipped, state, validMoves } from './battle-controller';
import { setupMenus } from './ui/menus';
import { canvas, draw, observeStage, rc, setupView } from './ui/view';
import { setupCommandPanel } from './ui/command-panel';
import { setupTutorial, startLesson, tutorialProgress, tutorialSeen } from './ui/tutorial-coach';
import { setupHordeCamp } from './ui/horde-camp';
import { setupCampaign } from './ui/campaign-map';
import { openSharedMatch, setupOnline, watchRankedBattles } from './ui/online-play';
import { setupBackButton } from './ui/back-button';

setupMenus();
setupView();
setupCommandPanel();
setupTutorial();
setupHordeCamp();
setupCampaign();
setupOnline();
setupBackButton();

setupInput(canvas, () => rc, isFlipped, handleAction, () => ({
  p1: state.p1Reserve.length,
  p2: state.p2Reserve.length,
// Map choice, handoff and result screens take a tap anywhere, including where the battle buttons usually sit.
}), () => ['scenario-select', 'handoff', 'deployment-handoff', 'game-over'].includes(state.phase), () => deploymentView(state), () => validMoves);
draw();
// Canvas text does not wait for web fonts, so repaint once they arrive.
void document.fonts?.ready.then(() => draw());

void loadArt().then(() => draw());
watchRankedBattles();
if (!openSharedMatch() && !tutorialSeen()) startLesson(tutorialProgress()); // First launch: straight into the first drill.
observeStage();
// The phone screenshot checks (tests/screens) read the battle to find the tiles to tap. Dev server only.
if ((import.meta as ImportMeta & { env?: { DEV?: boolean } }).env?.DEV) {
  Object.assign(window, { __ibScreens: { state: () => state, rc: () => rc, flipped: isFlipped, screenToGrid,
    mapAt: (x: number, y: number) => screenToScenario(rc, x, y, SCENARIOS.length) } });
}
