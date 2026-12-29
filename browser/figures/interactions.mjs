/** Works every control kind and question type by keyboard, mouse, and touch. */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { watch } from './harness.mjs';

const figureOf = (page, id) => page.locator(`[data-mcf-figure="${id}"] > .mcf-ui`);
/** Drawings and controls are updated in the next frame. */
const settle = (page) =>
  page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  );
const paths = (figure) =>
  figure.evaluate((node) =>
    [...node.querySelectorAll('.mcf-views svg.mcf-svg')].map((svg) => svg.innerHTML).join(),
  );
const readouts = (figure) => figure.locator('.mcf-readouts dd').allTextContents();

async function courseOf(folder) {
  const course = JSON.parse(await readFile(path.join(folder, 'course.json'), 'utf8'));
  const figures = new Map();
  const questions = [];
  for (const lesson of course.lessons)
    for (const activity of lesson.activities) {
      for (const block of activity.blocks ?? [])
        if (block.kind === 'figure') figures.set(`${lesson.id}/${block.figure.id}`, block.figure);
      for (const question of activity.questions ?? [])
        questions.push({ lesson: lesson.id, activity, question });
    }
  return { figures, questions };
}

export async function controls({ browser, origin, folder, check }) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const open = async (lesson) => {
    const page = await context.newPage();
    const seen = await watch(page);
    await page.goto(`${origin}/course/lessons/${lesson}.html`);
    return { page, seen };
  };

  // Number with a slider: arrow keys, Home and End, buttons, and typing.
  {
    const { page, seen } = await open('riemann-sums');
    const figure = figureOf(page, 'riemann');
    const slider = figure.locator('input[type=range]').first();
    const field = figure.locator('input[type=number]').first();
    const before = { drawing: await paths(figure), values: await readouts(figure) };
    await slider.focus();
    await page.keyboard.press('ArrowRight');
    await settle(page);
    check('slider: arrow key moves one step', (await field.inputValue()) === '7');
    check('slider: drawing follows', (await paths(figure)) !== before.drawing);
    check('slider: readouts follow', `${await readouts(figure)}` !== `${before.values}`);
    check('slider: value is spoken', (await slider.getAttribute('aria-valuetext')) === '7');
    await page.keyboard.press('Home');
    await settle(page);
    check('slider: Home goes to the minimum', (await field.inputValue()) === '1');
    const less = figure.locator('.mcf-slide button').first();
    check(
      'stepper: disabled at the end of the range',
      (await less.getAttribute('aria-disabled')) === 'true',
    );
    await figure.locator('.mcf-slide button').nth(1).click();
    await settle(page);
    check('stepper: plus adds one step', (await field.inputValue()) === '2');
    await field.fill('9999');
    await field.press('Enter');
    await settle(page);
    const top = Number(await field.inputValue());
    check('field: typed value is limited', top > 2 && top < 9999, String(top));
    await field.fill('');
    await field.press('Tab');
    await settle(page);
    check('field: an empty field restores the value', Number(await field.inputValue()) === top);
    // Choice: a radio group.
    const choice = figure.locator('.mcf-choices input');
    await choice.nth(2).focus();
    const right = await readouts(figure);
    await page.keyboard.press('ArrowLeft');
    await settle(page);
    check('choice: arrow key selects the neighbour', await choice.nth(1).isChecked());
    check('choice: readouts follow', `${await readouts(figure)}` !== `${right}`);
    // Reset
    await figure.locator('.mcf-reset').click();
    await settle(page);
    check('reset: initial values are back', `${await readouts(figure)}` === `${before.values}`);
    check('reset: initial drawing is back', (await paths(figure)) === before.drawing);
    await page.waitForTimeout(800);
    check(
      'changes are announced once',
      /Sum/.test(await figure.locator('.mcf-live').textContent()),
    );
    // The data alternative
    await figure.locator('summary', { hasText: 'Values as a table' }).click();
    await page.waitForTimeout(50);
    const cells = figure.locator('.mcf-data td');
    check('table: holds the drawn values', (await cells.count()) > 20);
    check('controls: nothing on the console', !(await seen.all()).length, await seen.all());
    await page.close();
  }
  // Boolean
  {
    const { page } = await open('annotated-cell');
    const figure = figureOf(page, 'cell');
    const toggle = figure.locator('input[role=switch]');
    const count = () => figure.locator('svg .mcf-label').count();
    const labels = await count();
    await toggle.focus();
    await page.keyboard.press('Space');
    await settle(page);
    check('switch: Space changes the drawing', (await count()) < labels);
    // Explanations of marks
    const part = figure.locator('svg [tabindex="0"][data-key]').first();
    await part.focus();
    await page.keyboard.press('Enter');
    const popover = figure.locator('.mcf-popover');
    check(
      'explanation: Enter opens it and takes the focus',
      await popover.evaluate((n) => n === document.activeElement),
    );
    await page.keyboard.press('Escape');
    check('explanation: Escape closes it', (await popover.count()) === 0);
    check(
      'explanation: the focus returns',
      await part.evaluate((n) => n === document.activeElement),
    );
    await figure.locator('.mcf-sign').first().click();
    check('explanation: a click on the sign opens it', (await popover.count()) === 1);
    await page.close();
  }
  // Points that are dragged
  {
    const { page } = await open('projection-and-fitting');
    const figure = figureOf(page, 'projection');
    const handle = figure.locator('.mcf-handle').first();
    const fields = figure.locator('input[type=number]');
    const values = () => fields.evaluateAll((list) => list.map((n) => Number(n.value)));
    await handle.scrollIntoViewIfNeeded();
    const start = await values();
    const box = await handle.locator('.mcf-dot').boundingBox();
    const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x - 40, y + 30, { steps: 6 });
    await page.mouse.up();
    await settle(page);
    const moved = await values();
    check(
      'drag: the point moves both parameters',
      moved[1] < start[1] && moved[2] < start[2],
      `${start} ${moved}`,
    );
    const at = await handle.locator('.mcf-dot').boundingBox();
    check(
      'drag: the point is under the pointer',
      Math.hypot(at.x + at.width / 2 - (x - 40), at.y + at.height / 2 - (y + 30)) < 12,
    );
    await handle.focus();
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowUp');
    await settle(page);
    const stepped = await values();
    check(
      'drag: arrow keys move the point',
      stepped[1] > moved[1] && stepped[2] > moved[2],
      `${moved} ${stepped}`,
    );
    check(
      'drag: the focus stays on the point',
      await handle.evaluate((n) => n === document.activeElement),
    );
    await page.close();
  }
  // Time
  {
    const { page } = await open('damped-spring');
    const figure = figureOf(page, 'spring');
    const clock = figure.locator('.mcf-clock');
    const time = async () => parseFloat(await clock.locator('.mcf-value').textContent());
    const [back, play, forward] = [0, 1, 2].map((n) =>
      clock.locator('.mcf-transport button').nth(n),
    );
    await page.waitForTimeout(300);
    const first = await time();
    await page.waitForTimeout(300);
    check('time: nothing plays by itself', (await time()) === first);
    const scrubber = clock.locator('input[type=range]');
    await scrubber.focus();
    await page.keyboard.press('Home');
    await settle(page);
    check('time: Home goes to the start', (await time()) === 0);
    await forward.click();
    await settle(page);
    const one = await time();
    check('time: step forward', one > 0 && one < 1, String(one));
    await back.click();
    await settle(page);
    check('time: back', (await time()) === 0);
    await play.click();
    await page.waitForTimeout(700);
    const label = await play.getAttribute('aria-label');
    const during = await time();
    await play.click();
    await settle(page);
    const paused = await time();
    await page.waitForTimeout(250);
    check('time: play moves the clock', during > 0.2 && during < 5, String(during));
    check('time: the button offers a pause while playing', label === 'Pause');
    check('time: pause stops it', (await time()) === paused);
    await figure.locator('.mcf-reset').click();
    await settle(page);
    check('time: reset goes back', (await time()) === first);
    await page.close();
  }
  // Space
  {
    const { page } = await open('surfaces');
    const figure = figureOf(page, 'surface');
    const scene = figure.locator('.mcf-scene');
    await scene.scrollIntoViewIfNeeded();
    const start = await scene.innerHTML();
    const box = await scene.boundingBox();
    await page.mouse.move(box.x + 60, box.y + 60);
    await page.mouse.down();
    await page.mouse.move(box.x + 160, box.y + 90, { steps: 5 });
    await page.mouse.up();
    await settle(page);
    const turned = await scene.innerHTML();
    check('space: dragging turns the scene', turned !== start);
    await scene.focus();
    await page.keyboard.press('ArrowLeft');
    await settle(page);
    check('space: arrow keys turn the scene', (await scene.innerHTML()) !== turned);
    await figure.locator('.mcf-turn button').first().click();
    await figure.locator('.mcf-reset').click();
    await settle(page);
    check('space: reset turns it back', (await scene.innerHTML()) === start);
    await page.close();
  }
  // Timeline
  {
    const { page } = await open('press-and-reformation');
    const event = page.locator('.mcf-event-button').first();
    await event.focus();
    await page.keyboard.press('Enter');
    check(
      'timeline: Enter opens an event',
      (await event.getAttribute('aria-expanded')) === 'true' &&
        (await page.locator('.mcf-event-detail').first().isVisible()),
    );
    await page.close();
  }
  // Worked examples
  {
    const { page } = await open('riemann-sums');
    const steps = page.locator('[data-mcf-steps]').first();
    const visible = () => steps.locator('.mcf-step:visible').count();
    check('steps: one step is shown', (await visible()) === 1);
    await steps.locator('button', { hasText: 'Hint' }).first().click();
    check('steps: the hint opens', await steps.locator('.mcf-step-hint').first().isVisible());
    await steps.locator('button', { hasText: 'Show the next step' }).focus();
    await page.keyboard.press('Enter');
    check('steps: the next step opens', (await visible()) === 2);
    check(
      'steps: its title has the focus',
      await steps
        .locator('.mcf-step-title')
        .nth(1)
        .evaluate((n) => n === document.activeElement),
    );
    await steps.locator('button', { hasText: 'Show all steps' }).click();
    check(
      'steps: all steps and the conclusion',
      (await visible()) === (await steps.locator('.mcf-step').count()),
    );
    await steps.locator('button', { hasText: 'Start over' }).click();
    check('steps: start over', (await visible()) === 1);
    await page.close();
  }
  await context.close();
}

/** Sets a parameter of a figure through its control. */
async function setParameter(page, figure, source, id, value) {
  const n = source.parameters.findIndex((parameter) => parameter.id === id);
  const parameter = source.parameters[n];
  const control = figure.locator('.mcf-panel > .mcf-control:not(.mcf-clock)').nth(n);
  if (parameter.type === 'boolean')
    await control.locator('input').setChecked(value, { force: true });
  else if (parameter.type === 'choice')
    await control
      .locator('input')
      .nth(parameter.choices.findIndex((item) => item.value === value))
      .check({ force: true });
  else {
    await control.locator('input[type=number]').fill(String(value));
    await control.locator('input[type=number]').press('Enter');
  }
  await settle(page);
}

export async function questions({ browser, origin, folder, check }) {
  const { figures, questions: list } = await courseOf(folder);
  const kinds = { expression: 0, matrix: 0, manipulative: 0, observation: 0, code: 0 };
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  for (const { lesson, activity, question } of list) {
    if (!(question.type in kinds)) continue;
    kinds[question.type]++;
    const page = await context.newPage();
    const seen = await watch(page);
    await page.goto(`${origin}/course/lessons/${lesson}.html`);
    const box = page.locator(
      `[data-activity="${activity.id}"] .question[data-id="${question.id}"]`,
    );
    const name = `${question.type} ${question.id}`;
    const said = () => box.locator('.feedback').textContent();
    const hints = () => box.locator('[data-feedback]:visible').allTextContents();
    const assessment = activity.type === 'assessment';
    const answer = async (press = true) => {
      if (assessment) return;
      if (press) await box.locator('.check-button').click();
    };
    if (question.type === 'expression' || question.type === 'matrix') {
      const fill = async (value) => {
        if (question.type === 'expression') return box.locator('.mcf-text').fill(value);
        const cells = value.flat();
        for (const [n, cell] of cells.entries())
          await box.locator('.mcf-cell').nth(n).fill(String(cell));
      };
      const formula = question.type === 'expression';
      await fill(formula ? '2*(x + ' : question.answer.map((row) => row.map(() => '1/')));
      await page.keyboard.press('Tab'); // While it is typed, an open expression is no fault.
      check(`${name}: a fault is shown`, (await box.locator('[aria-invalid=true]').count()) > 0);
      if (!assessment) {
        await answer();
        check(
          `${name}: a fault is no attempt`,
          !/Correct|Not quite/.test(await said()) && (await said()).length > 0,
          await said(),
        );
        await fill(question.feedback_cases[0].answer);
        await answer();
        check(`${name}: wrong answer`, /Not quite|Partly/.test(await said()), await said());
        check(`${name}: its own feedback`, (await hints()).length > 0);
      }
      await fill(question.answer);
      await page.keyboard.press('Tab');
      if (formula)
        check(`${name}: read back`, /Read as/.test(await box.locator('.mcf-echo').textContent()));
      await answer();
      if (!assessment) check(`${name}: right answer`, /^Correct/.test(await said()), await said());
    } else if (question.type === 'manipulative') {
      const source = figures.get(`${lesson}/${question.figure}`);
      const figure = figureOf(page, question.figure);
      if (!assessment) {
        const parameter = source.parameters.find(
          ({ type }) => type !== 'boolean' && type !== 'choice',
        );
        const n = source.parameters.indexOf(parameter);
        const control = figure.locator('.mcf-panel > .mcf-control:not(.mcf-clock)').nth(n);
        await control.locator('input[type=range]').focus();
        await page.keyboard.press('Home');
        await settle(page);
        await answer();
        check(`${name}: wrong state`, /Not quite|Partly/.test(await said()), await said());
        check(`${name}: feedback of the failed check`, (await hints()).length > 0);
        await figure.locator('.mcf-reset').click();
        await settle(page);
      }
      for (const [id, value] of Object.entries(question.answer))
        await setParameter(page, figure, source, id, value);
      await answer();
      if (!assessment) check(`${name}: right state`, /^Correct/.test(await said()), await said());
    } else if (question.type === 'observation') {
      const source = figures.get(`${lesson}/${question.figure}`);
      const figure = figureOf(page, question.figure);
      const record = box.locator('button', { hasText: 'Record' });
      await record.click();
      await answer();
      check(`${name}: too few rows`, !/requirements met/.test(await said()), await said());
      const [parameter] = source.parameters;
      for (let n = 1; n < question.minimum_rows; n++) {
        await figure.locator(`.mcf-control button[aria-label^=Increase]`).first().click();
        await settle(page);
        await record.click();
      }
      const text = question.columns.findIndex(({ type }) => type === 'text');
      const rows = box.locator('tbody tr');
      check(
        `${name}: rows of ${parameter.id} differ`,
        new Set(
          await rows.evaluateAll((list) =>
            list.map((row) => [...row.querySelectorAll('input')].map((n) => n.value).join()),
          ),
        ).size === question.minimum_rows,
      );
      if (text >= 0)
        for (const row of await rows.all()) await row.locator('input').nth(text).fill('smaller');
      await answer();
      check(`${name}: enough rows`, /requirements met/.test(await said()), await said());
    } else {
      const editor = box.locator('textarea');
      check(
        `${name}: starts from the given code`,
        (await editor.inputValue()) === question.starter,
      );
      await editor.focus();
      await page.keyboard.press('Control+End');
      await page.keyboard.press('Tab');
      await page.keyboard.type('return y');
      check(
        `${name}: Tab indents`,
        /\n {4}return y$/.test(await editor.inputValue()),
        JSON.stringify((await editor.inputValue()).slice(-30)),
      );
      await page.keyboard.press('Escape');
      await page.keyboard.press('Tab');
      check(
        `${name}: Escape, then Tab, leaves`,
        await editor.evaluate((n) => n !== document.activeElement),
      );
      await answer();
      check(
        `${name}: handed in for review`,
        /Manual review is pending/.test(await said()),
        await said(),
      );
    }
    // The response is still there after a reload.
    await page.reload();
    const kept = await page.evaluate(() => Object.keys(localStorage).length);
    check(`${name}: saved`, kept > 0);
    if (!assessment && question.type === 'expression')
      check(`${name}: restored`, (await box.locator('.mcf-text').inputValue()) === question.answer);
    const problems = await seen.all();
    check(`${name}: nothing on the console`, !problems.length, problems);
    await page.evaluate(() => localStorage.clear());
    await page.close();
  }
  for (const [type, count] of Object.entries(kinds))
    check(`the course has a ${type} question`, count > 0);
  await context.close();
}

export async function touch({ browser, origin, check }) {
  const context = await browser.newContext({
    viewport: { width: 360, height: 780 },
    hasTouch: true,
    isMobile: true,
  });
  const page = await context.newPage();
  const session = await context.newCDPSession(page);
  const swipe = async (from, to) => {
    const send = (type, points) =>
      session.send('Input.dispatchTouchEvent', { type, touchPoints: points });
    await send('touchStart', [from]);
    for (let n = 1; n <= 6; n++)
      await send('touchMove', [
        { x: from.x + ((to.x - from.x) * n) / 6, y: from.y + ((to.y - from.y) * n) / 6 },
      ]);
    await send('touchEnd', []);
    await settle(page);
  };
  const centre = async (locator) => {
    await locator.evaluate((node) => node.scrollIntoView({ block: 'center' }));
    const box = await locator.boundingBox();
    return { x: box.x + box.width / 2, y: box.y + box.height / 2, box };
  };

  await page.goto(`${origin}/course/lessons/projection-and-fitting.html`);
  let figure = figureOf(page, 'projection');
  const values = () =>
    figure.locator('input[type=number]').evaluateAll((list) => list.map((n) => Number(n.value)));
  const start = await values();
  let from = await centre(figure.locator('.mcf-handle .mcf-dot').first());
  const scroll = await page.evaluate(() => scrollY);
  await swipe(from, { x: from.x - 30, y: from.y + 40 });
  const moved = await values();
  check(
    'touch: a point follows the finger',
    moved[1] < start[1] && moved[2] < start[2],
    `${start} ${moved}`,
  );
  const after = await page.evaluate(() => scrollY);
  check('touch: the page does not scroll meanwhile', after === scroll, `${scroll} ${after}`);
  const range = figure.locator('input[type=range]').first();
  from = await centre(range);
  await page.touchscreen.tap(from.box.x + from.box.width * 0.9, from.y);
  await settle(page);
  check('touch: a tap on the slider sets it', (await values())[0] > start[0]);

  await page.goto(`${origin}/course/lessons/surfaces.html`);
  figure = figureOf(page, 'surface');
  const scene = figure.locator('.mcf-scene');
  const before = await scene.innerHTML();
  from = await centre(scene);
  await swipe({ x: from.x - 40, y: from.y }, { x: from.x + 40, y: from.y + 4 });
  check('touch: a sideways swipe turns the scene', (await scene.innerHTML()) !== before);

  // Sizes of what is tapped, on every lesson
  const { figures } = {
    figures: [
      'damped-spring',
      'riemann-sums',
      'annotated-cell',
      'surfaces',
      'eulers-method',
      'press-and-reformation',
    ],
  };
  for (const lesson of figures) {
    await page.goto(`${origin}/course/lessons/${lesson}.html`);
    const small = await page.evaluate(() =>
      [
        ...document.querySelectorAll(
          '.mcf-ui :is(button, summary, select, input:not([type=radio], [type=checkbox]), .mcf-switch, .mcf-choice)',
        ),
      ]
        .filter((node) => node.offsetParent)
        .map((node) => ({ node, box: node.getBoundingClientRect() }))
        .filter(({ box }) => box.height < 43.5)
        .map(({ node, box }) => `${node.outerHTML.slice(0, 80)} ${Math.round(box.height)}`),
    );
    check(`touch: targets of ${lesson} are 44 px high`, !small.length, small.slice(0, 4));
  }
  await context.close();
}
