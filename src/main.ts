// src/main.ts
// Wires the screens together and starts the game. The battle itself lives in battle-controller.ts;
// the screens around it in src/ui/.
import { loadArt } from './art';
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

setupMenus();
setupView();
setupCommandPanel();
setupTutorial();
setupHordeCamp();
setupCampaign();
setupOnline();

setupInput(canvas, () => rc, isFlipped, handleAction, () => ({
  p1: state.p1Reserve.length,
  p2: state.p2Reserve.length,
}), () => state.phase === 'scenario-select', () => deploymentView(state), () => validMoves);
draw();
// Canvas text does not wait for web fonts, so repaint once they arrive.
void document.fonts?.ready.then(() => draw());

void loadArt().then(() => draw());
watchRankedBattles();
if (!openSharedMatch() && !tutorialSeen()) startLesson(tutorialProgress()); // First launch: straight into the first drill.
observeStage();
