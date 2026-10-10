// TEMPORARY: compares Cinzel rendering between machines.
import { test, openGame } from './fixtures';
test('cinzel probe', async ({ page }, info) => {
  test.skip(info.project.name !== 'portrait-360x640');
  await openGame(page);
  const out = await page.evaluate(async () => {
    await document.fonts.ready;
    const faces = [...document.fonts].map(f => `${f.family}|${f.weight}|${f.status}`);
    const ctx = document.createElement('canvas').getContext('2d')!;
    const widths = [400, 600, 700, 900].map(w => { ctx.font = `${w} 23px Cinzel`; return `${w}:${ctx.measureText('CHOOSE YOUR COMMANDER').width.toFixed(3)}`; });
    const h2 = document.createElement('h2'); h2.textContent = 'Choose your commander'; h2.style.cssText = 'font: bold 23px Cinzel, serif; position:absolute';
    document.body.append(h2); const w = h2.getBoundingClientRect().width; h2.remove();
    return { faces, widths, h2: w, check: document.fonts.check('bold 23px Cinzel'), ua: navigator.userAgent, cpu: navigator.hardwareConcurrency };
  });
  console.log('PROBE', JSON.stringify(out));
});
