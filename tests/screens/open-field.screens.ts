// The Open Field variant on phone sizes: the 5×5 board, Stand to, its volley and a charge shove.
import { test, expect, openGame, settle, tapMap, tapBoardButton, tapTile, battle, expectUnobstructed, expectBoardTargetClear, expectScreen } from './fixtures';
import type { Page } from '@playwright/test';

/** Solo with the Open Field on, Battle Lines, quick formation, Ready: Blue's first turn. */
async function startOpenField(page: Page) {
  await openGame(page);
  await page.getByRole('button', { name: /^Solo/ }).tap();
  await settle(page, 1000);
  const toggle = page.locator('#open-field');
  await expectUnobstructed(toggle);
  await toggle.tap();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  // The first switch-on explains what the wider field changes.
  const intro = page.locator('#open-field-intro');
  await expect(intro).toBeVisible();
  // It opens at its heading; short landscape phones scroll down to the button.
  await expect(intro.locator('h2')).toBeInViewport({ ratio: 1 });
  await page.locator('#close-open-field-intro').scrollIntoViewIfNeeded();
  await expectUnobstructed(page.locator('#close-open-field-intro'));
  await page.locator('#close-open-field-intro').tap();
  await expect(intro).toBeHidden();
  await tapMap(page, 1);
  await tapBoardButton(page, 'quickFormation');
  await tapBoardButton(page, 'endTurn'); // Ready
  await settle(page, 8000);
  expect(await battle(page, s => `${s.phase}:${s.currentPlayer}:${s.grid.length}x${s.grid[0].length}:${s.openField}`)).toBe('playing:1:5x5:true');
}

/** Replaces the board with a fixed position, by [owner, type, level, col, row, extra fields]. */
async function setUp(page: Page, units: Array<[number, string, number, number, number, Record<string, unknown>?]>) {
  await page.evaluate(units => {
    const s = (window as unknown as { __ibScreens: { state: () => any } }).__ibScreens.state();
    for (const sq of s.grid.flat()) { sq.units = []; sq.terrain = 'plain'; }
    s.grid[3][3].terrain = 'woods'; s.grid[1][1].terrain = 'woods';
    s.p1Reserve = []; s.p2Reserve = [];
    for (const [owner, type, level, col, row, extra] of units)
      s.grid[row][col].units.push({ id: `${owner}-${type}-${col}${row}`, type, owner, level, hasMoved: false, hasAttacked: false, movedSquares: 0, ...extra });
  }, units);
}

test('open field battle', async ({ page }) => {
  await startOpenField(page);
  await expectScreen(page, 'open-field-battle');
  await expectBoardTargetClear(page, { type: 'endTurn' });
  // Every Blue regiment on the wider board stays tappable.
  const own = await battle(page, s => s.grid.flat().flatMap((sq: any) => sq.units.map((u: any, i: number) => u.owner === 1 ? [sq.position.col, sq.position.row, i] : null)).filter(Boolean));
  for (const [col, row, index] of own as Array<[number, number, number]>) await expectBoardTargetClear(page, { type: 'grid', col, row, unitIndex: index });
});

test('open field stand to and its volley', async ({ page }) => {
  await startOpenField(page);
  await setUp(page, [
    [1, 'infantry', 3, 2, 1], [1, 'cavalry', 3, 0, 1], [1, 'artillery', 2, 2, 0],
    [2, 'infantry', 3, 1, 3, { alert: true }], [2, 'infantry', 2, 3, 3], [2, 'artillery', 2, 2, 4],
  ]);
  // Musketeers can stand to: the order sits beside Form square.
  await tapTile(page, 2, 1, 0);
  await expectUnobstructed(page.locator('#stand-to'));
  await expectScreen(page, 'open-field-stand-to-order');
  await page.locator('#stand-to').tap();
  await settle(page, 1500);
  expect(await battle(page, s => [s.grid[1][2].units[0].alert, s.actionPoints])).toEqual([true, 1]);
  // Riding next to Red musketeers standing to: the forecast warns of the volley before the move.
  await tapTile(page, 0, 1, 0);
  await tapTile(page, 1, 2);
  await expect(page.getByText(/Stand to! Enemy musketeers fire/)).toBeVisible();
  await expectScreen(page, 'open-field-volley-preview');
  await expectBoardTargetClear(page, { type: 'primary' });
  await tapBoardButton(page, 'primary');
  await settle(page, 6000);
  expect(await battle(page, s => [s.grid[3][1].units[0].alert, s.grid[2][1].units[0]?.level])).toEqual([undefined, 2]);
  await expectScreen(page, 'open-field-volley');
});

test('open field charge shove', async ({ page }) => {
  await startOpenField(page);
  await setUp(page, [
    [1, 'cavalry', 3, 2, 2, { hasMoved: true, movedSquares: 1 }], [1, 'infantry', 2, 1, 0],
    [2, 'infantry', 5, 2, 3], [2, 'artillery', 2, 2, 4],
  ]);
  await tapTile(page, 2, 2, 0);
  await tapTile(page, 2, 3, 0);
  await expect(page.getByText(/^Assault on C4 · 1 attack order$/)).toBeVisible();
  await expectScreen(page, 'open-field-shove');
  await expectBoardTargetClear(page, { type: 'primary' });
});
