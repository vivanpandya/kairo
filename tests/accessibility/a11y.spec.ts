import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

test.describe('Kairo accessibility @a11y', () => {
  test('auth pages and empty chat pass axe checks with zero serious/critical violations', async ({
    page,
  }, testInfo) => {
    await page.goto('/login');
    await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible();
    if (testInfo.project.name === 'chromium-desktop') {
      await page.screenshot({ path: 'test-results/screenshots/login-desktop.png' });
    }
    const loginResults = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
    const loginViolations = loginResults.violations.filter(
      (v) => v.impact === 'serious' || v.impact === 'critical',
    );
    expect(loginViolations).toEqual([]);

    await page.goto('/register');
    await page.getByLabel('Full name').fill('A11y Tester');
    await page.getByLabel('Email').fill(`a11y-${Date.now()}@example.com`);
    await page.getByLabel('Password', { exact: true }).fill('accessible passphrase 1234');
    await page.getByRole('button', { name: 'Create account' }).click();

    await expect(page).toHaveURL(/\/chat$/);
    await expect(page.getByText('What are we working on, A11y?')).toBeVisible();
    if (testInfo.project.name === 'chromium-desktop') {
      await page.screenshot({ path: 'test-results/screenshots/new-chat-desktop.png' });
    }
    if (testInfo.project.name === 'mobile-chrome') {
      await page.screenshot({ path: 'test-results/screenshots/new-chat-mobile.png' });
    }

    const chatResults = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
    const chatViolations = chatResults.violations.filter(
      (v) => v.impact === 'serious' || v.impact === 'critical',
    );
    expect(chatViolations).toEqual([]);

    // Settings page axe check.
    await page.goto('/settings');
    await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible();
    const settingsResults = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa'])
      .analyze();
    const settingsViolations = settingsResults.violations.filter(
      (v) => v.impact === 'serious' || v.impact === 'critical',
    );
    expect(settingsViolations).toEqual([]);
  });
});
