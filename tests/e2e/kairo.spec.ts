import { expect, test } from '@playwright/test';

test.describe('Kairo end-to-end journey', () => {
  test('registers, chats with streaming context, persists reload, handles stop & XSS, saves settings, and logs out', async ({
    page,
  }, testInfo) => {
    const uniqueEmail = `e2e-${testInfo.project.name}-${Date.now()}@example.com`;
    const isMobile = testInfo.project.name.includes('mobile');

    await page.goto('/register');
    await expect(page.getByRole('heading', { name: 'Create your account' })).toBeVisible();

    await page.getByLabel('Full name').fill('Aarav Mehta');
    await page.getByLabel('Email').fill(uniqueEmail);
    await page.getByLabel('Password', { exact: true }).fill('kairo e2e strong passphrase');
    await page.getByRole('button', { name: 'Create account' }).click();

    await expect(page).toHaveURL(/\/chat$/);
    await expect(page.getByText('What are we working on, Aarav?')).toBeVisible();

    // Starter fills editable composer without auto-sending.
    await page.getByRole('button', { name: /Explain a concept/i }).click();
    const composer = page.getByLabel(/Message Kairo/i);
    await expect(composer).toHaveValue(/stack data structure/i);

    // Send first prompt.
    await page.getByRole('button', { name: 'Send message' }).click();
    await expect(page).toHaveURL(/\/chat\/[a-f\d]{24}$/);
    await expect(page.getByText('deterministic reply')).toBeVisible({ timeout: 15000 });

    // Capture active streaming/completed chat screenshot on desktop Chromium.
    if (testInfo.project.name === 'chromium-desktop') {
      await page.screenshot({ path: 'test-results/screenshots/active-chat-desktop.png' });
    }

    // Reload and verify durable MongoDB history without duplication.
    await page.reload();
    await expect(
      page
        .getByLabel('Conversation transcript')
        .getByText(/stack data structure/i)
        .first(),
    ).toBeVisible();
    await expect(page.getByText('deterministic reply')).toHaveCount(1);

    // Follow-up verifies multi-turn context count.
    await page.getByLabel(/Message Kairo/i).fill('Follow up question');
    await page.getByRole('button', { name: 'Send message' }).click();
    await expect(page.getByText(/Context count: 1/)).toBeVisible({ timeout: 15000 });

    // Rate completed reply.
    await page.getByRole('button', { name: 'Helpful reply' }).first().click();
    await expect(page.getByRole('button', { name: 'Helpful reply' }).first()).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    // Verify untrusted HTML and javascript: URLs are neutralized.
    await page.getByLabel(/Message Kairo/i).fill('[test:xss] check');
    await page.getByRole('button', { name: 'Send message' }).click();
    await expect(page.getByText(/Safe output check:/)).toBeVisible({ timeout: 15000 });
    const xssFlag = await page.evaluate(() => (window as unknown as { __xss?: number }).__xss);
    expect(xssFlag).toBeUndefined();

    // Stop mid-stream test.
    await page.getByLabel(/Message Kairo/i).fill('[test:slow] stream');
    await page.getByRole('button', { name: 'Send message' }).click();
    const stopBtn = page.getByRole('button', { name: 'Stop generating' });
    await expect(stopBtn).toBeVisible({ timeout: 5000 });
    await stopBtn.click();
    await expect(page.getByText('Stopped').first()).toBeVisible({ timeout: 10000 });

    // Navigate to Settings (via drawer on mobile).
    if (isMobile) {
      await page.getByRole('button', { name: 'Toggle sidebar' }).click();
    }
    await page.getByRole('link', { name: 'Settings' }).click();
    await expect(page).toHaveURL(/\/settings$/);
    await page.getByRole('button', { name: 'Light' }).click();
    await page.getByLabel('Assistant display name').fill('Kairo Studio');
    await page.getByRole('button', { name: 'Save preferences' }).click();
    await expect(page.getByText('Preferences saved.')).toBeVisible();

    if (testInfo.project.name === 'chromium-desktop') {
      await page.screenshot({ path: 'test-results/screenshots/settings-light-desktop.png' });
    }

    // Refresh Settings to confirm persistence.
    await page.reload();
    await expect(page.getByLabel('Assistant display name')).toHaveValue('Kairo Studio');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');

    // No horizontal page overflow check.
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
    );
    expect(overflow).toBe(false);

    // Sign out.
    await page.getByRole('button', { name: 'Sign out' }).first().click();
    await expect(page).toHaveURL(/\/login$/);
  });
});
