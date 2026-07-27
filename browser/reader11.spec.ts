import { expect, test } from 'playwright/test';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const lesson = pathToFileURL(
  path.resolve('.browser-courses/feature-showcase/lessons/features.html'),
).href;

test('MCF 1.1 extended questions and assignment fallbacks are preserved', async ({ page }) => {
  await page.goto(lesson);
  await page.evaluate(() => localStorage.clear());
  await page.reload();

  const matching = page.locator('[data-id="match"]');
  const firstMatchingOrder = await matching
    .locator('[data-premise="notes"] option:not([value=""])')
    .evaluateAll((options) => options.map((option) => (option as HTMLOptionElement).value));
  expect(firstMatchingOrder).not.toEqual(['instruction', 'formative', 'evaluative']);
  await matching.locator('[data-premise="notes"]').selectOption('instruction');
  expect(
    await matching
      .locator('[data-premise="practice"] option[value="instruction"]')
      .evaluate((option) => (option as HTMLOptionElement).disabled),
  ).toBe(true);
  await matching.locator('[data-premise="practice"]').selectOption('formative');
  await matching.locator('[data-premise="assessment"]').selectOption('evaluative');
  await matching.getByRole('button', { name: 'Check answer' }).click();
  await expect(matching.locator('.feedback')).toContainText('Correct');

  const ordering = page.locator('[data-id="order"]');
  const answer = ['course', 'chapter', 'lesson', 'activity'];
  const initialOrder = await ordering
    .locator('[data-ordering-item]')
    .evaluateAll((items) => items.map((item) => (item as HTMLElement).dataset.orderingItem));
  expect(initialOrder).not.toEqual(answer);
  for (const [target, value] of answer.entries()) {
    const item = ordering.locator(`[data-ordering-item="${value}"]`);
    let current = await item.evaluate((node) => [...node.parentElement!.children].indexOf(node));
    while (current-- > target)
      await item.getByRole('button', { name: new RegExp(`Move .* up`) }).click();
  }
  await ordering.getByRole('button', { name: 'Check answer' }).click();
  await expect(ordering.locator('.feedback')).toContainText('Correct');
  await page.reload();
  await expect(page.locator('[data-id="order"] [data-ordering-item]')).toHaveCount(4);
  expect(
    await page
      .locator('[data-id="order"] [data-ordering-item]')
      .evaluateAll((items) => items.map((item) => (item as HTMLElement).dataset.orderingItem)),
  ).toEqual(answer);

  await expect(page.locator('.assignment-ui')).toContainText('Submission requirements');
  await expect(page.locator('.assignment-ui')).not.toContainText('{"');
  await expect(page.locator('[data-id="essay"] .evaluation-fallback')).toContainText(
    'manual evaluation',
  );
});

test('MCF 1.1 feature course fits a mobile viewport', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(lesson);
  const width = await page.evaluate(() => ({
    viewport: window.innerWidth,
    document: document.documentElement.scrollWidth,
  }));
  expect(width.document).toBeLessThanOrEqual(width.viewport);
});
