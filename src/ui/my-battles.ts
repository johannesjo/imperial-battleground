// src/ui/my-battles.ts
// "Your battles": the casual online battles to return to after leaving the game, so nobody needs the invite
// link again. Tapping Multiplayer opens the list whenever there are any; the map menu keeps a way back to it.
import { loadMyBattles } from '../online-match';
import { myBattleLabel, type MyBattle } from '../online-battles';
import { timeAgo } from '../ranked';
import { SCENARIOS } from '../types';
import { chooseMap } from './menus';

const LOAD_TIMEOUT_MS = 15_000;

export function setupMyBattles(onOpen: (id: string) => Promise<void>) {
  const dialog = document.getElementById('battles-dialog') as HTMLDialogElement;
  const list = document.getElementById('my-battles')!;
  const status = document.getElementById('battles-status')!;
  const badge = document.getElementById('online-waiting-badge')!;
  const mapButton = document.getElementById('my-battles-open') as HTMLButtonElement;
  list.setAttribute('role', 'list'); // list-style:none drops it in WebKit
  let battles: MyBattle[] = [];
  // Bumped by each load, so a slow answer can't repaint over a newer one.
  let generation = 0;
  let latest: Promise<boolean> = Promise.resolve(true);

  function show() {
    const waiting = battles.filter(battle => battle.state === 'your_turn').length;
    badge.hidden = !battles.length;
    badge.textContent = waiting ? (waiting === 1 ? 'Your turn!' : `${waiting} your turn!`) : battles.length ? 'Opponent’s turn' : '';
    badge.classList.toggle('your-turn', waiting > 0);
    mapButton.hidden = !battles.length;
    mapButton.textContent = waiting ? `Your battles (${waiting} waiting)` : `Your battles (${battles.length})`;
    list.replaceChildren(...battles.length ? battles.map(row)
      : [Object.assign(document.createElement('li'), { className: 'ranked-empty', textContent: 'No battles in progress. Start one and invite a friend.' })]);
  }

  function row(battle: MyBattle): HTMLElement {
    const yours = battle.state === 'your_turn';
    const label = myBattleLabel(battle);
    const details = [SCENARIOS[battle.scenario]?.name ?? 'Battle', battle.seat === 1 ? 'you are Blue' : 'you are Red',
      battle.deploying ? null : `turn ${battle.turnCount + 1}`].filter(Boolean).join(' · ');
    const when = [`Code ${battle.id}`, timeAgo(battle.lastMoveAt)].filter(Boolean).join(' · ');
    const main = document.createElement('span');
    main.className = 'ranked-main';
    main.append(Object.assign(document.createElement('strong'), { textContent: label }),
      Object.assign(document.createElement('small'), { textContent: details }),
      Object.assign(document.createElement('small'), { textContent: when }));
    const button = document.createElement('button');
    button.className = yours ? 'ranked-row ranked-your-turn' : 'ranked-row';
    button.append(main, Object.assign(document.createElement('span'), { className: 'ranked-side', textContent: yours ? 'Play' : 'Open' }));
    button.setAttribute('aria-label', `${label}. ${details}. ${when}`);
    button.onclick = () => { dialog.close(); void onOpen(battle.id); };
    const item = document.createElement('li');
    item.append(button);
    return item;
  }

  /** Reloads the list; resolves false when it could not be read. A load overtaken by a newer one answers with the newer one's result. */
  function check(): Promise<boolean> {
    const started = ++generation;
    // A stalled mobile connection must not leave "Checking…" up for good.
    const timeout = new Promise<null>(resolve => setTimeout(() => resolve(null), LOAD_TIMEOUT_MS));
    const run = Promise.race([loadMyBattles(), timeout]).then(loaded => {
      if (started !== generation) return latest;
      if (!loaded) return false;
      battles = loaded;
      show();
      return true;
    });
    latest = run;
    return run;
  }

  async function open() {
    show();
    status.textContent = 'Checking your battles…';
    if (!dialog.open) dialog.showModal();
    const read = await check();
    status.textContent = read ? '' : 'Could not reach the server. Check your connection and try again.';
  }

  // Straight to the maps while there is nothing to return to.
  document.getElementById('play-online')!.onclick = () => { if (battles.length) void open(); else chooseMap('online'); };
  mapButton.onclick = () => { void open(); };
  document.getElementById('battles-new')!.onclick = () => { dialog.close(); chooseMap('online'); };
  document.getElementById('battles-close')!.onclick = () => dialog.close();
  return { check, open };
}
