/** Without scripts, without a network, with reduced motion, broken figures, other hosts, and speed. */
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { compileSingleFile } from '../../dist/src/compiler.js';
import { serve, watch } from './harness.mjs';

const LESSONS = [
  'annotated-cell',
  'charging-a-capacitor',
  'damped-spring',
  'press-and-reformation',
  'riemann-sums',
  'surfaces',
];

export async function conditions({ browser, origin, course, check }) {
  // Without scripts every figure shows its fallback, and every step its text.
  {
    const context = await browser.newContext({ javaScriptEnabled: false });
    const page = await context.newPage();
    for (const lesson of LESSONS) {
      await page.goto(`${origin}/course/lessons/${lesson}.html`);
      const figures = page.locator('[data-mcf-figure]');
      const total = await figures.count();
      let shown = 0;
      for (const figure of await figures.all())
        if (
          (await figure.locator('.mcf-figure-fallback').isVisible()) &&
          (await figure.locator('.mcf-figure-description').isVisible())
        )
          shown++;
      check(`no scripts: ${lesson} shows ${total} fallbacks`, total > 0 && shown === total);
      const steps = page.locator('.mcf-step');
      check(
        `no scripts: ${lesson} shows all steps`,
        (await steps.count()) === (await page.locator('.mcf-step:visible').count()),
      );
    }
    await context.close();
  }

  // One file, opened from the disk while offline.
  {
    const folder = await mkdtemp(path.join(tmpdir(), 'mcf-single-'));
    const { file } = await compileSingleFile(course, path.join(folder, 'course.html'));
    const context = await browser.newContext({ offline: true });
    const page = await context.newPage();
    const requests = [];
    page.on('request', (request) => {
      if (/^https?:/.test(request.url())) requests.push(request.url());
    });
    const seen = await watch(page);
    await page.goto(`${pathToFileURL(file)}#lesson-surfaces`);
    const dead = await page.evaluate(
      () =>
        [...document.querySelectorAll('[data-mcf-figure]')].filter(
          (n) => !n.querySelector('.mcf-views'),
        ).length,
    );
    check('offline: all figures of the single file are interactive', dead === 0);
    check(
      'offline: the lesson of the address has drawn its scene',
      (await page
        .locator(
          '.standalone-lesson.active .mcf-scene polygon, .standalone-lesson.active .mcf-scene path',
        )
        .count()) > 50,
    );
    await page.locator('.lesson-link', { hasText: 'spring' }).first().click();
    await page.waitForTimeout(200);
    check(
      'offline: another lesson draws when it is opened',
      (await page.locator('.standalone-lesson.active svg.mcf-svg path').count()) > 5,
    );
    check('offline: no request', !requests.length, requests);
    const problems = await seen.all();
    check('offline: nothing on the console', !problems.length, problems.slice(0, 4));
    await context.close();
    await rm(folder, { recursive: true, force: true });
  }

  // Reduced motion: play shows a few still states.
  {
    const context = await browser.newContext({ reducedMotion: 'reduce' });
    const page = await context.newPage();
    await page.goto(`${origin}/course/lessons/damped-spring.html`);
    const clock = page.locator('.mcf-clock');
    await clock.locator('input[type=range]').focus();
    await page.keyboard.press('Home');
    await page.waitForTimeout(50);
    await page.evaluate(() => {
      window.states = new Set();
      const value = document.querySelector('.mcf-clock .mcf-value');
      new MutationObserver(() => window.states.add(value.textContent)).observe(value, {
        subtree: true,
        childList: true,
        characterData: true,
      });
    });
    await clock.locator('.mcf-play').click();
    await page.waitForTimeout(2600);
    const states = await page.evaluate(() => window.states.size);
    check('reduced motion: a few states, no animation', states >= 2 && states <= 4, String(states));
    await context.close();
  }

  // Narrowest width, and text twice as large
  {
    const context = await browser.newContext({ viewport: { width: 320, height: 640 } });
    const page = await context.newPage();
    for (const lesson of LESSONS) {
      await page.goto(`${origin}/course/lessons/${lesson}.html`);
      const over = () =>
        page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        );
      check(`320 px: ${lesson} fits`, (await over()) <= 0, String(await over()));
      if (lesson === 'riemann-sums' || lesson === 'damped-spring') {
        await page.setViewportSize({ width: 640, height: 640 });
        await page.evaluate(() => {
          const link = document.createElement('link');
          link.rel = 'stylesheet';
          link.href = '/large.css';
          document.head.append(link);
        });
        await page.waitForTimeout(250);
        check(
          `640 px, text at 200%: figures of ${lesson} fit`,
          await page.evaluate(() =>
            [...document.querySelectorAll('.mcf-ui.mcf-figure')].every(
              (n) => n.scrollWidth <= n.clientWidth + 1,
            ),
          ),
        );
        await page.setViewportSize({ width: 320, height: 640 });
      }
    }
    await context.close();
  }
}

/** The bundle in a page that is not the reader, under the full policy. */
export async function host({ browser, folders, check }) {
  const figure = {
    id: 'demo',
    title: 'Demo',
    description: 'A line with a slope.',
    parameters: [
      { id: 'm', label: 'Slope', type: 'number', minimum: -2, maximum: 2, step: 0.5, value: 1 },
      { id: 'n', label: 'Count', type: 'number', minimum: 1, maximum: 5, step: 1, value: 2 },
      { id: 'on', label: 'Show the line', type: 'boolean', value: true },
      {
        id: 'k',
        label: 'Shift',
        type: 'choice',
        value: 0,
        choices: [0, 1, 2, 3, 4, 5, 6, 7].map((value) => ({ value, label: `by ${value}` })),
      },
    ],
    observations: [{ id: 'end', label: 'End', expression: 'm*3 + k' }],
    views: [
      {
        type: 'plot',
        x: { minimum: 0, maximum: 3, label: 'x' },
        y: { minimum: -10, maximum: 15, label: 'y' },
        marks: [{ type: 'function', expression: 'm*x + k', label: 'line', visible: 'on' }],
      },
    ],
    fallback: { text: 'A line.' },
  };
  const broken = {
    ...figure,
    id: 'broken',
    observations: [{ id: 'end', label: 'End', expression: 'm*nothing' }],
  };
  // Every expression stays within its own budget; together they take too long.
  const heavy = {
    id: 'heavy',
    description: 'Level curves of a long sum.',
    parameters: [{ id: 'n', label: 'Terms', minimum: 1, maximum: 5000, step: 1, value: 2 }],
    views: [
      {
        type: 'plot',
        x: { minimum: 0, maximum: 1 },
        y: { minimum: 0, maximum: 1 },
        marks: [
          { type: 'contour', expression: 'sum(k, 1, n, sin(k*x*y))', levels: [0, 1] },
          { type: 'line', x: 0.5, repeat: { index: 'i', from: 1e300, to: 1e300 } },
        ],
      },
    ],
    fallback: { text: 'The fallback of the long sum.' },
  };
  const html = `<!doctype html><meta charset="utf-8"><title>Host</title>
<link rel="stylesheet" href="/dist/interactive/figures.css"><link rel="stylesheet" href="/host.css">
<div id="good"><p>Static text of the page.</p></div><div id="bad"><p>Static text that stays.</p></div><div id="empty"></div><div id="heavy"></div><div id="heavier"></div>
<script src="/dist/interactive/figures.js"></script><script src="/host.js"></script>
<script type="module" src="/module.js"></script>`;
  const script = `
const figure = ${JSON.stringify(figure)};
window.log = [];
window.good = MCFFigures.mountFigure(document.getElementById('good'), figure, { parameters: { m: 0.5 } });
good.onChange((state) => log.push(state));
window.bad = MCFFigures.mountFigure(document.getElementById('bad'), ${JSON.stringify(broken)}, { onFailure: (reason) => log.push(reason) });
window.empty = MCFFigures.mountFigure(document.getElementById('empty'), ${JSON.stringify(broken)});
const long = ${JSON.stringify(heavy)};
window.heavy = MCFFigures.mountFigure(document.getElementById('heavy'), long);
const start = performance.now();
window.heavier = MCFFigures.mountFigure(document.getElementById('heavier'), long, { parameters: { n: 5000 } });
window.took = performance.now() - start;`;
  const server = await serve(folders, {
    '/host.html': html,
    '/host.js': script,
    '/host.css': '.mcf-ui { --mcf-accent: rgb(120, 0, 120); } body { width: 700px; }',
    '/module.js':
      "import * as figures from '/dist/interactive/figures.mjs'; window.moduleNames = Object.keys(figures).length;",
  });
  const context = await browser.newContext();
  const page = await context.newPage();
  const seen = await watch(page);
  await page.goto(`${server.origin}/host.html`);
  await page.waitForFunction(() => window.moduleNames);
  check('host: mounts with the script file', await page.evaluate(() => window.good.interactive));
  check(
    'host: parameters to start with',
    (await page.evaluate(() => window.good.getParameters().m)) === 0.5,
  );
  check(
    'host: the module exports the same names',
    await page.evaluate(() => window.moduleNames === Object.keys(MCFFigures).length),
  );
  await page.locator('#good select').selectOption({ index: 7 });
  await page.waitForTimeout(50);
  const state = await page.evaluate(() => ({
    k: good.getParameters().k,
    end: good.evaluate('m*3 + k'),
    log: log.filter((item) => typeof item === 'object').length,
    by: log.at(-1).by,
    observed: good.getObservations()[0].value,
  }));
  check('host: a long choice is a list', state.k === 7);
  check(
    'host: evaluate and observations agree',
    state.end === 8.5 && state.observed === 8.5,
    JSON.stringify(state),
  );
  check('host: changes are told', state.log === 1 && state.by === 'hand');
  check(
    'host: colours follow the custom properties',
    (await page.locator('#good .mcf-choice, #good summary').count()) > 0 &&
      (await page.evaluate(() =>
        getComputedStyle(document.querySelector('#good input[type=range]'))
          .getPropertyValue('--_accent')
          .trim(),
      )) === 'rgb(120, 0, 120)',
  );
  check(
    'host: values that a parameter does not accept are ignored',
    await page.evaluate(() => {
      good.setParameters({ m: 9, n: 3, k: 'x' });
      const now = good.getParameters();
      return now.m === 0.5 && now.n === 3 && now.k === 7;
    }),
  );
  check(
    'failure: the static content stays',
    await page.locator('#bad > p', { hasText: 'Static text that stays.' }).isVisible(),
  );
  check('failure: the reason is shown', await page.locator('#bad .mcf-notice').isVisible());
  check(
    'failure: an empty element gets a fallback',
    await page.locator('#empty .mcf-fallback', { hasText: 'A line.' }).isVisible(),
  );
  const work = await page.evaluate(() => ({
    first: window.heavy.interactive,
    large: window.heavier.interactive,
    took: window.took,
  }));
  check('limit: a figure within the bound is drawn, also with a repeat of huge bounds', work.first);
  check(
    `limit: too much work for one drawing ends (${Math.round(work.took)} ms) in the fallback with the reason`,
    !work.large &&
      work.took < 5000 &&
      (await page.locator('#heavier', { hasText: 'The fallback of the long sum.' }).isVisible()) &&
      (await page.locator('#heavier .mcf-notice', { hasText: 'too much computation' }).isVisible()),
  );
  await page.evaluate(() => window.heavy.setParameters({ n: 5000 }));
  await page.waitForTimeout(1500);
  check(
    'limit: the same after a change of a parameter',
    await page.locator('#heavy .mcf-notice', { hasText: 'too much computation' }).isVisible(),
  );
  await page.evaluate(() => good.destroy());
  check(
    'destroy: the static content is back',
    (await page.locator('#good').innerHTML()) === '<p>Static text of the page.</p>',
  );
  const problems = await seen.all();
  check(
    'host: no style, script, or request against the strict policy',
    !problems.length && (await page.evaluate(() => window.__policy.katex)) === 0,
    problems,
  );
  await context.close();
  server.close();
}

/** Time from a change to the finished drawing, for every figure with a slider. */
export async function speed({ browser, origin, folder, check, say }) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const rows = [];
  for (const file of (await readdir(path.join(folder, 'lessons'))).sort()) {
    await page.goto(`${origin}/course/lessons/${file}`);
    await page.waitForTimeout(200);
    rows.push(
      ...(await page.evaluate(
        async (lesson) => {
          const found = [];
          const frame = () => new Promise((done) => requestAnimationFrame(done));
          for (const box of document.querySelectorAll('[data-mcf-figure]')) {
            for (const [n, slider] of [
              ...box.querySelectorAll('.mcf-slide input, .mcf-clock input'),
            ].entries()) {
              const times = [];
              const last = Number(slider.max);
              for (let k = 0; k <= 12; k++) {
                slider.value = String(Math.round((last * k) / 12));
                const start = performance.now();
                slider.dispatchEvent(new Event('input', { bubbles: true }));
                const spent = performance.now() - start;
                // Runs after the redraw in the same frame, then adds style and layout.
                const drawn = await new Promise((done) => {
                  requestAnimationFrame(() => {
                    document.body.getBoundingClientRect();
                    done(performance.now() - document.timeline.currentTime);
                  });
                });
                times.push(spent + drawn);
                await frame();
              }
              times.sort((a, b) => a - b);
              found.push({
                lesson,
                figure: box.dataset.mcfFigure,
                control: slider.closest('.mcf-clock') ? 'time' : n,
                median: times[6],
                worst: times.at(-1),
              });
            }
          }
          return found;
        },
        file.replace('.html', ''),
      )),
    );
  }
  rows.sort((a, b) => b.median - a.median);
  for (const { lesson, figure, control, median, worst } of rows.slice(0, 5))
    say(
      `  ${lesson}/${figure} control ${control}: median ${median.toFixed(1)} ms, worst ${worst.toFixed(1)} ms`,
    );
  say(
    `  median of all ${rows.length} controls: ${rows[Math.floor(rows.length / 2)].median.toFixed(1)} ms`,
  );
  check('speed: the slowest figure takes less than 100 ms', rows[0].median < 100);
  await context.close();
}
