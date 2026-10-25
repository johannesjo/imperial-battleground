// Key screens on phone sizes (see playwright.config.ts for the sizes). Each test snapshots the viewport and checks
// that the controls a player needs there are on screen and not covered by an overlay.
import { test, expect, openGame, settle, tapMap, tapBoardButton, tapTile, battle, expectUnobstructed, expectBoardTargetClear, expectScreen } from './fixtures';
import type { Page } from '@playwright/test';
import { startHorde } from '../../src/horde';

/** Solo, first map, quick formation, Ready: Blue's first turn against a seeded computer deployment. */
async function startSoloBattle(page: Page) {
  await openGame(page);
  await page.getByRole('button', { name: /^Solo/ }).tap();
  await settle(page, 1000);
  await tapMap(page, 0);
  await tapBoardButton(page, 'quickFormation');
  await tapBoardButton(page, 'endTurn'); // Ready
  await settle(page, 8000);
  expect(await battle(page, s => `${s.phase}:${s.currentPlayer}`)).toBe('playing:1');
}

/** Board position of the first regiment of a type and owner, as [col, row, index on the tile]. */
function find(page: Page, owner: number, type: string) {
  return battle(page, new Function('s', `for (const sq of s.grid.flat()) { const i = sq.units.findIndex(u => u.owner === ${owner} && u.type === '${type}');
    if (i >= 0) return [sq.position.col, sq.position.row, i]; } return null;`) as (s: unknown) => [number, number, number] | null);
}

test('main menu', async ({ page }) => {
  await openGame(page);
  await expectScreen(page, 'main-menu');
  await expectUnobstructed(page.locator('#menu-title'));
  await expectUnobstructed(page.locator('#start-horde'));
  await expectUnobstructed(page.locator('#toggle-options'));
  // Online play sits right under Horde, so it shows without a scroll.
  await expectUnobstructed(page.locator('#play-online'));
  // Lower modes may need a scroll on short screens, but must be reachable and uncovered.
  for (const name of [/^Tutorial/, /^Solo/, /^Pass & Play/]) {
    const button = page.getByRole('button', { name });
    await button.scrollIntoViewIfNeeded();
    await expectUnobstructed(button);
  }
});

test('battle select', async ({ page }) => {
  await openGame(page);
  await page.getByRole('button', { name: /^Solo/ }).tap();
  await settle(page, 1000);
  await expectScreen(page, 'battle-select');
  await expectUnobstructed(page.locator('#back-to-modes'));
  await expect(page.locator('#difficulty-label .difficulty-options button')).toHaveCount(4);
  for (const option of await page.locator('#difficulty-label .difficulty-options button').all()) await expectUnobstructed(option);
  await expect(page.locator('#game')).toBeInViewport({ ratio: 0.9 });
  // Every map card is whole on the canvas, on screen and uncovered, so each one can be tapped.
  const problems = await page.evaluate(() => {
    const hook = (window as unknown as { __ibScreens: { mapAt: (x: number, y: number) => number | null } }).__ibScreens;
    const canvas = document.getElementById('game')!;
    const bounds = canvas.getBoundingClientRect();
    return [0, 1, 2].flatMap(index => {
      const xs: number[] = [], ys: number[] = [];
      // Past the canvas edges too: a card the canvas cuts off still hit-tests out there.
      for (let y = -100; y < bounds.height + 300; y += 2) for (let x = 0; x < bounds.width; x += 4)
        if (hook.mapAt(x, y) === index) { xs.push(x); ys.push(y); }
      if (!ys.length) return [`map ${index}: no card`];
      const top = Math.min(...ys), bottom = Math.max(...ys), left = Math.min(...xs), right = Math.max(...xs);
      const found: string[] = [];
      if (top < 0 || bottom >= bounds.height) found.push(`rows ${top}-${bottom} run past the ${Math.round(bounds.height)}px canvas`);
      if (bottom - top < 40) found.push(`only ${bottom - top}px tall`);
      if (bounds.top + top < 0 || bounds.top + bottom > innerHeight) found.push('off screen');
      const middle = document.elementFromPoint(bounds.left + (left + right) / 2, bounds.top + (top + bottom) / 2);
      if (middle && middle !== canvas) found.push(`covered by ${middle?.tagName.toLowerCase()}${middle?.id ? `#${middle.id}` : ''}`);
      return found.map(problem => `map ${index}: ${problem}`);
    });
  });
  expect(problems, 'every map card should be fully on the canvas and tappable').toEqual([]);
});

test('solo battle with a regiment selected', async ({ page }) => {
  await startSoloBattle(page);
  const guns = await find(page, 1, 'artillery');
  await tapTile(page, guns![0], guns![1], guns![2]);
  await expectScreen(page, 'battle-selected');
  for (const id of ['#cancel-selection', '#next-ready', '#toggle-options']) await expectUnobstructed(page.locator(id));
  await expectBoardTargetClear(page, { type: 'endTurn' });
  await expectBoardTargetClear(page, { type: 'grid', col: guns![0], row: guns![1], unitIndex: guns![2] });
});

test('pinned regiment and the enemy line', async ({ page }) => {
  await startSoloBattle(page);
  // Blue musketeers at B2 face Red musketeers at B3 and riders at C3 across open ground: held on two sides, pinned.
  await page.evaluate(() => {
    const s = (window as unknown as { __ibScreens: { state: () => any } }).__ibScreens.state();
    const all = s.grid.flat().flatMap((sq: any) => sq.units);
    const pick = (owner: number, type: string) => all.find((u: any) => u.owner === owner && u.type === type);
    for (const sq of s.grid.flat()) { sq.units = []; sq.terrain = 'open'; }
    for (const [owner, type, col, row] of [[1, 'infantry', 1, 1], [1, 'cavalry', 0, 0], [2, 'infantry', 1, 2], [2, 'cavalry', 2, 2]] as const)
      s.grid[row][col].units.push({ ...pick(owner, type), id: `${type}-${owner}-${col}${row}`, hasMoved: false, hasAttacked: false });
  });
  await tapTile(page, 1, 1, 0);
  await expectScreen(page, 'pinned-regiment');
  await expectBoardTargetClear(page, { type: 'grid', col: 1, row: 0, unitIndex: -1 }); // the withdrawal to B1
  await expectBoardTargetClear(page, { type: 'endTurn' });
});

test('an assault that loses more than it deals', async ({ page }) => {
  await startSoloBattle(page);
  // Two Blue figures at B2 fire into three Red figures in the woods at B3: 20 damage dealt, 36 back.
  await page.evaluate(() => {
    const s = (window as unknown as { __ibScreens: { state: () => any } }).__ibScreens.state();
    const all = s.grid.flat().flatMap((sq: any) => sq.units);
    const pick = (owner: number, type: string) => all.find((u: any) => u.owner === owner && u.type === type);
    for (const sq of s.grid.flat()) { sq.units = []; sq.terrain = 'open'; }
    s.grid[2][1].terrain = 'woods';
    for (const [owner, level, col, row] of [[1, 2, 1, 1], [2, 3, 1, 2], [2, 1, 0, 3]] as const)
      s.grid[row][col].units.push({ ...pick(owner, 'infantry'), id: `infantry-${owner}-${col}${row}`, level, wounds: 0, hasMoved: false, hasAttacked: false });
  });
  await tapTile(page, 1, 1, 0);
  await expectScreen(page, 'losing-trade');
  await tapTile(page, 1, 2, 0);
  await expect(page.getByText(/^Assault on B3 · 1 attack order$/)).toBeVisible();
  await expectScreen(page, 'losing-trade-planned');
  await expectBoardTargetClear(page, { type: 'primary' }); // Fire, with the warning
});

test('attack forecast', async ({ page }) => {
  await startSoloBattle(page);
  const guns = await find(page, 1, 'artillery'), target = await find(page, 2, 'infantry');
  await tapTile(page, guns![0], guns![1], guns![2]);
  await tapTile(page, target![0], target![1], target![2]);
  await expect(page.getByText(/^Assault on [A-C]\d · 1 attack order$/)).toBeVisible();
  await expectScreen(page, 'attack-forecast');
  await expectUnobstructed(page.getByText(/^Assault on [A-C]\d/));
  await expectUnobstructed(page.locator('#undo'));
  await expectBoardTargetClear(page, { type: 'primary' }); // Fire
  await expectBoardTargetClear(page, { type: 'grid', col: target![0], row: target![1], unitIndex: target![2] });
});

test('tutorial coach', async ({ page }) => {
  await openGame(page, { freshInstall: true }); // First launch opens the first drill.
  await expect(page.locator('#tutorial-coach')).toBeVisible();
  await expectScreen(page, 'tutorial-coach');
  for (const id of ['#coach-title', '#coach-task', '#coach-next', '#coach-exit']) await expectUnobstructed(page.locator(id));
  // The coach must not cover the troops it asks the player to tap.
  const enemy = await find(page, 2, 'infantry');
  await expectBoardTargetClear(page, { type: 'grid', col: enemy![0], row: enemy![1], unitIndex: enemy![2] });
  await expectBoardTargetClear(page, { type: 'endTurn' });
});

test('tutorial square drill', async ({ page }) => {
  await openGame(page, { freshInstall: true });
  for (let i = 0; i < 3; i++) await page.locator('#coach-next').click();
  await expect(page.locator('#coach-title')).toHaveText('Form square');
  const foot = await find(page, 1, 'infantry');
  await tapTile(page, foot![0], foot![1], foot![2]);
  // The coach asks for Form square, and the order is on screen, clear of the coach.
  await expectUnobstructed(page.locator('#form-square'));
  await expect(page.locator('#form-square')).toHaveClass(/coach-pulse/);
  await expect(page.locator('#stand-to')).toBeHidden();
  await page.locator('#form-square').click();
  await settle(page, 1000); // The square forms; the next drill follows two seconds later.
  await expect(page.locator('#coach-task')).toHaveText(/Square formed/);
});

test('puzzle with a hint', async ({ page }) => {
  await openGame(page);
  const puzzles = page.locator('#start-puzzles');
  await puzzles.scrollIntoViewIfNeeded();
  await expectUnobstructed(puzzles);
  await puzzles.tap();
  await expect(page.locator('#tutorial-coach')).toBeVisible();
  await page.locator('#coach-hint').tap();
  await expect(page.locator('#coach-task')).toHaveText('Working out a hint…');
  await settle(page, 300);
  await expect(page.locator('#coach-task')).toHaveText(/^Hint: /);
  await expectScreen(page, 'puzzle-hint');
  for (const id of ['#coach-title', '#coach-task', '#coach-restart', '#coach-hint', '#coach-next', '#coach-exit']) await expectUnobstructed(page.locator(id));
  // The hinted cavalry are on the board, clear of the coach.
  const riders = await find(page, 1, 'cavalry');
  await expectBoardTargetClear(page, { type: 'grid', col: riders![0], row: riders![1], unitIndex: riders![2] });
  await expectBoardTargetClear(page, { type: 'endTurn' });
});

test('horde camp', async ({ page }) => {
  await openGame(page);
  await page.locator('#start-horde').tap();
  await settle(page, 1000);
  const camp = page.locator('#horde-camp');
  await expect(camp).toBeVisible();
  // Play Horde opens on the Daily March, whose board fails offline at a moment set by the network, not the clock.
  const boardNote = page.locator('#horde-board .board-note');
  for (let i = 0; i < 60 && await boardNote.textContent() === 'Loading…'; i++) await settle(page, 1000);
  await expect(boardNote).toHaveText('The board is out of reach. Check your connection.');
  await expectScreen(page, 'horde-camp');
  await expect(camp).toBeInViewport({ ratio: 1 });
  // The camp opens at its top: the heading must show, not be scrolled away by focusing the first card.
  await expectUnobstructed(page.locator('#horde-title'));
  await expect(page.locator('[data-horde-mode="daily"]')).toHaveAttribute('aria-checked', 'true');
  await expectUnobstructed(page.locator('[data-horde-mode="free"]'));
  // Cards and buttons below may need a scroll on short screens, but must be reachable and uncovered.
  for (const control of [page.locator('#horde-cards > button').first(), page.locator('#horde-leave')]) {
    await control.scrollIntoViewIfNeeded();
    await expectUnobstructed(control);
  }
});

test('horde final stats', async ({ page }) => {
  await openGame(page);
  // A run saved at its wave 6 camp, ended there: six waves cleared with a full set of tallies.
  const run = { ...startHorde(undefined, { commander: 'guard', seed: 12345 }), wave: 6, lost: 4,
    stats: { battles: 6, turns: 41, routed: 23, felled: 61, bled: 19, flags: 4, marshals: 1, bestHit: 11, bestWave: 5 } };
  await page.evaluate(save => localStorage.setItem('ib-horde-save', save), JSON.stringify({ version: 1, run, stage: 'reward',
    dailyDay: null, boardRun: false, difficulty: 'recruit', report: [], summary: 'Army healed' }));
  await page.reload();
  await page.waitForLoadState('networkidle');
  await page.evaluate(() => document.fonts.ready);
  // Play Horde opens on today's Daily March; the saved free run resumes from the switch.
  await page.locator('#start-horde').tap();
  await settle(page, 1000);
  await page.locator('[data-horde-mode="free"]').tap();
  await settle(page, 1000);
  page.once('dialog', dialog => dialog.accept());
  await page.locator('#horde-leave').tap();
  await settle(page, 1000);
  await expect(page.locator('#horde-camp')).toHaveAttribute('data-screen', 'final');
  await expect(page.locator('#horde-stats > div')).toHaveCount(7);
  await expectScreen(page, 'horde-final');
  for (const control of [page.locator('#horde-stats'), page.locator('#horde-retry')]) {
    await control.scrollIntoViewIfNeeded();
    await expectUnobstructed(control);
  }
});

test('horde route', async ({ page }) => {
  await openGame(page);
  // A run at its wave 4 camp, its upgrade chosen: the army line, then two routes to compare.
  const run = { ...startHorde(undefined, { commander: 'drillmaster', seed: 12345 }), wave: 4 };
  await page.evaluate(save => localStorage.setItem('ib-horde-save', save), JSON.stringify({ version: 1, run, stage: 'route',
    dailyDay: null, boardRun: false, difficulty: 'veteran', report: ['Your army routed 4 regiments, lost 1.'], summary: 'Army healed · +1 XP for deployed survivors' }));
  await page.reload();
  await page.waitForLoadState('networkidle');
  await page.evaluate(() => document.fonts.ready);
  await page.locator('#start-horde').tap();
  await settle(page, 1000);
  await page.locator('[data-horde-mode="free"]').tap();
  await settle(page, 1000);
  await expect(page.locator('#horde-camp')).toHaveAttribute('data-screen', 'route');
  await expectScreen(page, 'horde-route');
  await expectUnobstructed(page.locator('#horde-army'));
  for (const control of [page.locator('#horde-cards > button').first(), page.locator('#horde-cards > button').last()]) {
    await control.scrollIntoViewIfNeeded();
    await expectUnobstructed(control);
  }
});

test('rules dialog', async ({ page }) => {
  await openGame(page);
  await page.locator('#menu-rules').tap();
  await settle(page, 1000);
  const help = page.locator('#help');
  await expect(help).toBeVisible();
  await expectScreen(page, 'rules');
  await expect(help).toBeInViewport({ ratio: 1 });
  await expectUnobstructed(help.locator('h2').first());
  await expectUnobstructed(page.locator('#close-help'));
});

test('command cards', async ({ page }) => {
  await openGame(page);
  await page.getByRole('button', { name: /^Solo/ }).tap();
  await settle(page, 1000);
  const toggle = page.locator('#command-cards');
  await toggle.scrollIntoViewIfNeeded();
  await expectUnobstructed(toggle);
  await toggle.tap();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await tapMap(page, 0);
  await tapBoardButton(page, 'quickFormation');
  await tapBoardButton(page, 'endTurn'); // Ready
  await settle(page, 8000);
  expect(await battle(page, s => `${s.phase}:${s.currentPlayer}:${s.cards?.drawn}:${s.cards?.hands[1].length}`)).toBe('playing:1:5:3');
  const cards = page.locator('#card-strip .command-card');
  await expect(cards).toHaveCount(3);
  await expectScreen(page, 'command-cards');
  for (const card of await cards.all()) await expectUnobstructed(card);
  // The hand never covers the board: the end-turn button and Blue's regiments stay tappable.
  await expectBoardTargetClear(page, { type: 'endTurn' });
  for (const type of ['infantry', 'cavalry', 'artillery']) {
    const own = await find(page, 1, type);
    if (own) await expectBoardTargetClear(page, { type: 'grid', col: own[0], row: own[1], unitIndex: own[2] });
  }
  // A card that needs a target marks where it can go and explains itself.
  const targeted = await page.evaluate(() => [...document.querySelectorAll('#card-strip .command-card')]
    .findIndex(b => /Forced March|Dig In|Feint/.test(b.textContent ?? '') && b.getAttribute('aria-disabled') !== 'true'));
  expect(targeted).toBeGreaterThanOrEqual(0);
  await cards.nth(targeted).tap();
  await settle(page, 500);
  await expect(cards.nth(targeted)).toHaveAttribute('aria-pressed', 'true');
  await expectScreen(page, 'command-card-target');
  await expectUnobstructed(cards.nth(targeted));
  // Tapping a marked regiment plays it; the hand shows it as played and the others as unavailable this turn.
  const marked = await battle(page, s => { for (const sq of s.grid.flat()) { const i = sq.units.findIndex((u: { owner: number; hasMoved: boolean }) => u.owner === 1 && !u.hasMoved);
    if (i >= 0) return [sq.position.col, sq.position.row, i]; } return null; });
  await tapTile(page, marked![0], marked![1], marked![2]);
  await settle(page, 1500);
  expect(await battle(page, s => s.cards.played?.slot)).toBe(targeted);
  await expect(cards.nth(targeted)).toContainText('Played');
  await expectScreen(page, 'command-card-played');
});

test('resume a saved battle', async ({ page }) => {
  await startSoloBattle(page);
  // Fire once, so the save holds an order, not just the opening position.
  const guns = await find(page, 1, 'artillery'), target = await find(page, 2, 'infantry');
  await tapTile(page, guns![0], guns![1], guns![2]);
  await tapTile(page, target![0], target![1], target![2]);
  await tapBoardButton(page, 'primary');
  await settle(page, 6000);
  const board = (s: { grid: { units: { id: string; level: number; wounds?: number; hasAttacked: boolean }[] }[][]; actionPoints: number }) =>
    JSON.stringify([s.actionPoints, s.grid.flat().map(sq => sq.units.map(u => [u.id, u.level, u.wounds ?? 0, u.hasAttacked]))]);
  const before = await battle(page, board);
  // Android may close the app at any moment: a reload stands in for that.
  await page.reload();
  await page.waitForLoadState('networkidle');
  await page.evaluate(() => document.fonts.ready);
  const resume = page.locator('#resume-battle');
  await expect(resume).toBeVisible();
  await expect(resume).toContainText('Solo · Veteran · Turn 1');
  await expectScreen(page, 'resume-menu');
  await expectUnobstructed(resume);
  await expectUnobstructed(page.locator('#start-horde'));
  await resume.tap();
  await settle(page, 1000);
  expect(await battle(page, s => `${s.phase}:${s.currentPlayer}`)).toBe('playing:1');
  expect(await battle(page, board)).toBe(before);
  await expectBoardTargetClear(page, { type: 'endTurn' });
});

test('battle options', async ({ page }) => {
  await startSoloBattle(page);
  await page.locator('#toggle-options').tap();
  await settle(page, 500);
  await expectScreen(page, 'battle-options');
  // Every setting, Vibration included, stays reachable on the smallest phone.
  for (const id of ['#rules', '#sound', '#haptics', '#quick-battles', '#auto-end-turn']) {
    const button = page.locator(id);
    await button.scrollIntoViewIfNeeded();
    await expectUnobstructed(button);
  }
  await page.locator('#haptics').tap();
  await expect(page.locator('#haptics')).toHaveText('Vibration off');
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('imperial-battleground:settings')!).haptics)).toBe(false);
});
