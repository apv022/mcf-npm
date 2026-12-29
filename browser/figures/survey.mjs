/**
 * Opens every lesson of a compiled course at two widths, light and dark, and checks that all
 * figures are interactive, nothing is wider than the page, and the console stays empty.
 * With --shots DIR it writes a picture of every figure and worked example.
 */
import { mkdir, readdir } from 'node:fs/promises';
import path from 'node:path';
import { watch } from './harness.mjs';

export const WIDTHS = [360, 1280];

export async function survey({ browser, origin, folder, shots, check }) {
  if (shots) await mkdir(shots, { recursive: true });
  const lessons = (await readdir(path.join(folder, 'lessons'))).sort();
  for (const width of WIDTHS)
    for (const colorScheme of ['light', 'dark']) {
      const context = await browser.newContext({
        viewport: { width, height: width < 600 ? 780 : 900 },
        colorScheme,
        hasTouch: width < 600,
        isMobile: width < 600,
      });
      for (const file of lessons) {
        const name = file.replace('.html', '');
        const page = await context.newPage();
        const seen = await watch(page);
        await page.goto(`${origin}/course/lessons/${file}`);
        await page.evaluate(() => document.fonts.ready);
        await page.waitForTimeout(150);
        const at = `${name} ${width} ${colorScheme}`;
        const found = await page.evaluate(() => {
          const wide = [];
          const limit = document.documentElement.clientWidth;
          if (document.documentElement.scrollWidth > limit)
            for (const node of document.querySelectorAll('.main *')) {
              const box = node.getBoundingClientRect();
              if (box.right > limit + 1 && box.width && !node.closest('.katex, svg'))
                wide.push(`${node.tagName}.${node.className} ${Math.round(box.right)}`);
            }
          return {
            wide: wide.slice(0, 4),
            overflow: document.documentElement.scrollWidth - limit,
            dead: [...document.querySelectorAll('[data-mcf-figure]')]
              .filter((node) => !node.querySelector(':scope > .mcf-ui.mcf-figure'))
              .map((node) => `${node.dataset.mcfFigure}: ${node.textContent.slice(-160)}`),
            figures: document.querySelectorAll('[data-mcf-figure]').length,
            steps: [...document.querySelectorAll('[data-mcf-steps]')].filter(
              (node) => !node.querySelector('.mcf-step-controls'),
            ).length,
            inputs: [...document.querySelectorAll('.question .responses:empty')].length,
          };
        });
        check(
          `${at}: ${found.figures} figures are interactive`,
          !found.dead.length && !found.steps,
          found.dead,
        );
        check(`${at}: no overflow`, found.overflow <= 0, found.wide);
        check(`${at}: every question has an input`, !found.inputs);
        const problems = await seen.all();
        check(`${at}: nothing on the console`, !problems.length, problems.slice(0, 5));
        // A tall window: Playwright gives up touch emulation for parts taller than the window.
        if (shots) {
          await page.setViewportSize({ width, height: 2600 });
          await page.waitForTimeout(100);
          for (const [n, part] of (
            await page.locator('[data-mcf-figure], [data-mcf-steps]').all()
          ).entries())
            await part.screenshot({
              path: path.join(shots, `${name}-${n + 1}-${width}-${colorScheme}.png`),
            });
        }
        await page.close();
      }
      await context.close();
    }
}
