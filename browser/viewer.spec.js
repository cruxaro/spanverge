import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { exampleFile, spanId } from '../public/example.js';

test('inspects a parallel wait, narrows the timeline and exports the candidate evidence', async ({ page }, info) => {
  await page.goto('/');
  const title = page.getByRole('heading', { level: 1 });
  await expect(title).toHaveText('POST /dispatch');
  const inspector = page.getByRole('complementary', { name: 'Span evidence' });
  await expect(inspector.getByText('Recorded wait · 42 ms to 92 ms')).toBeVisible();
  await expect(inspector.getByText('Could finish last')).toBeVisible();
  await expect(inspector.getByText('Reserve stock').locator('..')).toContainText('Earlier completion');
  await expect(page.locator('[data-span="' + spanId(4) + '"] + .track .bar.path')).toHaveCount(1);
  await page.screenshot({ path: info.outputPath('trace-desktop.png'), fullPage: true });

  const waiter = page.getByRole('button', { name: 'Quote dispatch tax dispatch · 42 ms Path candidate' });
  await expect(waiter).toBeVisible();
  await waiter.click();
  await inspector.getByRole('button', { name: 'Analyze this span' }).click();
  await expect(title).toHaveText('Quote dispatch tax');
  await expect(page.getByLabel('Bounds')).toHaveValue('anchor');
  await page.getByLabel('Path only').check();
  await expect(page.getByRole('button', { name: /Metrics rollup/ })).toHaveCount(0);

  const saving = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export analysis' }).click();
  const download = await saving;
  const report = JSON.parse(await readFile(await download.path(), 'utf8'));
  expect(report.anchor).toBe(spanId(4));
  expect(report.waits.some(wait => wait.onPath && wait.pathWinners.includes(spanId(5)))).toBe(true);
  expect(report.rows.find(row => row.id === spanId(4)).duration).toBe('42000000');
});

test('imports bare OTLP, follows cross-trace evidence and passes narrow accessibility', async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  const input = page.locator('#file');
  const example = exampleFile();
  await input.setInputFiles({
    name: 'dispatch.otlp.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(example.otlp)),
  });
  await expect(page.getByRole('status')).toHaveText('Trace imported.');
  await expect(page.getByText('Inferred wait', { exact: false }).first()).toBeVisible();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('POST /dispatch');

  await input.setInputFiles({ name: 'invalid.json', mimeType: 'application/json', buffer: Buffer.from('{}') });
  await expect(page.getByRole('status')).toContainText('resourceSpans');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('POST /dispatch');

  const selector = page.getByLabel('Trace', { exact: true });
  const linked = example.otlp.resourceSpans[3].scopeSpans[0].spans[0];
  await selector.selectOption(linked.traceId);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Confirm dispatch');
  const inspector = page.getByRole('complementary', { name: 'Span evidence' });
  await inspector.getByRole('button', { name: 'Enqueue confirmation' }).click();
  await expect(inspector.getByRole('heading', { name: 'Enqueue confirmation' })).toBeVisible();

  await page.getByRole('button', { name: 'Load example' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('POST /dispatch');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  const scan = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  expect(scan.violations).toEqual([]);
  await page.screenshot({ path: info.outputPath('trace-narrow.png'), fullPage: true });
});
