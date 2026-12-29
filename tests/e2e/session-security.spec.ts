import { expect, test } from '@playwright/test';

test('protects the document, warns on secrets, scrubs reset fragments, and revokes sessions', async ({
  page,
  request,
  baseURL,
}) => {
  const response = await page.goto('/register');
  const policy = response?.headers()['content-security-policy'] ?? '';
  expect(policy).toContain("frame-ancestors 'none'");
  expect(policy).toContain("object-src 'none'");
  expect(policy).toMatch(/script-src [^;]*'nonce-[^']+'/);
  expect(policy.match(/script-src [^;]*/)?.[0]).not.toContain("'unsafe-inline'");

  const secondResponse = await page.reload();
  expect(secondResponse?.headers()['content-security-policy']).not.toEqual(policy);

  // Forgot-password displays a neutral confirmation message without disclosing accounts.
  await page.goto('/forgot-password');
  await page.getByLabel('Email').fill('unregistered-probe@example.com');
  await page.getByRole('button', { name: 'Send reset link' }).click();
  await expect(page.getByText(/If an eligible account matches that email/i)).toBeVisible();

  // Reset-password reads the fragment token once and scrubs it from the address bar.
  await page.goto('/reset-password#token=synthetic-scrub-token-check');
  await expect(page).not.toHaveURL(/#token=/);

  // Register a synthetic account and sign in.
  await page.goto('/register');
  const email = `session-${crypto.randomUUID()}@example.com`;
  const password = 'synthetic browser security test';
  await page.getByLabel('Full name').fill('Test User');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page).toHaveURL(/\/chat$/);

  // Composer displays local secret warning before sending suspected credentials.
  const composer = page.locator('#kairo-composer');
  await composer.fill(`key sk-${'a1b2'.repeat(8)}`);
  await expect(page.getByRole('alert').filter({ hasText: /API secret key/i })).toBeVisible();
  await composer.fill('');

  // Playwright's request fixture has its own cookie jar.
  const login = await request.post('/api/v1/auth/login', {
    data: { email, password },
    headers: { Origin: new URL(baseURL ?? page.url()).origin, 'X-Kairo-Client': 'web' },
  });
  expect(login.status()).toBe(200);
  expect((await request.get('/api/v1/auth/me')).status()).toBe(200);

  await page.goto('/settings');
  await expect(page.getByText('This device')).toBeVisible();

  await page.getByRole('button', { name: 'Sign out everywhere' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Sign out everywhere' }).click();
  await expect(page).toHaveURL(/\/login$/);
  expect((await request.get('/api/v1/auth/me')).status()).toBe(401);
  expect((await page.request.get('/api/v1/auth/me')).status()).toBe(401);
});
