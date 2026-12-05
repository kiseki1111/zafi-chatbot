import { test, expect, type Page } from '@playwright/test';

const superadmin = {
  id: 'fixture-superadmin',
  name: 'Admin Uji',
  email: 'superadmin@chatbot.test',
  roles: ['superadmin'],
  tenantId: null,
  hasSubscription: true,
};

async function submitLogin(page: Page, email: string) {
  await page.getByLabel('Email', { exact: true }).fill(email);
  await page.locator('#password').fill('Password123!');
  await page.getByRole('button', { name: 'Masuk', exact: true }).click();
}

async function openTrialForm(page: Page) {
  await page.route('**/api/v1/auth/login', (route) => route.fulfill({ json: { user: superadmin } }));
  await page.route('**/api/v1/platform/stats', (route) => route.fulfill({ json: { data: {
    totalClients: 0, totalInstances: 0, activeInstances: 0, totalMessages: 0,
    totalContacts: 0, totalWebhookLogs: 0, totalAiMessages: 0, instancesByStatus: [],
  } } }));
  await page.route('**/api/v1/tenant/clients/all', (route) => route.fulfill({ json: { data: [] } }));

  await page.goto('/');
  await submitLogin(page, superadmin.email);
  await page.getByRole('button', { name: 'Kelola Klien', exact: true }).click();
  await page.getByRole('button', { name: 'Tambah Perusahaan Baru' }).click();
  const form = page.getByRole('dialog', { name: 'Tambah Perusahaan Klien Baru' });
  await expect(form).toBeVisible();
  await form.getByPlaceholder('Contoh: PT Harmoni Land Properti').fill('PT Properti Trial Uji');
  await form.getByPlaceholder('Contoh: Budi Pratama').fill('Manager Uji');
  await form.getByPlaceholder('manager@perusahaan.com').fill('trial@chatbot.test');
  return form;
}

test.describe('Tier & Trial Accounts UI (mock API)', () => {
  test.beforeEach(async ({ page }) => {
    for (const path of ['contacts/hot-leads?*', 'waha/instances*', 'waha/instances/db?*', 'knowledge?*']) {
      await page.route(`**/api/v1/${path}`, (route) => route.fulfill({ json: { data: [] } }));
    }
  });

  test('form login menerima email dan password akun trial', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByLabel('Email', { exact: true })).toHaveAttribute('type', 'email');
    await expect(page.locator('#password')).toHaveAttribute('type', 'password');
    await expect(page.getByRole('button', { name: 'Masuk', exact: true })).toBeEnabled();
  });

  test('superadmin membuat trial 14 hari dan menyalin pesan WhatsApp', async ({ page }) => {
    const welcomeMessage = 'Halo Manager Uji, trial PT Properti Trial Uji aktif selama 14 hari.';
    await page.addInitScript(() => {
      Object.defineProperty(navigator.clipboard, 'writeText', {
        value: async (value: string) => { sessionStorage.setItem('test:clipboard', value); },
      });
    });
    await page.route('**/api/v1/tenant/clients', (route) => route.fulfill({
      status: 201,
      json: { trialExpiresAt: '2026-12-18T12:00:00.000Z', welcomeMessage },
    }));
    const form = await openTrialForm(page);

    const create = page.waitForRequest((request) =>
      new URL(request.url()).pathname === '/api/v1/tenant/clients' && request.method() === 'POST',
    );
    await form.getByRole('button', { name: 'Buat Akun Trial 14 Hari' }).click();
    expect((await create).postDataJSON()).toMatchObject({
      companyName: 'PT Properti Trial Uji',
      managerName: 'Manager Uji',
      managerEmail: 'trial@chatbot.test',
      category: 'general',
      enabledMenus: expect.arrayContaining(['overview', 'chatbot']),
    });

    await expect(form).toBeHidden();
    const success = page.getByRole('dialog', { name: 'Akun Trial 14 Hari Berhasil Dibuat!' });
    await expect(success).toContainText('trial@chatbot.test');
    await expect(success).toContainText('14 Hari (s/d 18 Desember 2026)');
    await expect(success).toContainText(welcomeMessage);
    await success.getByRole('button', { name: 'Salin Pesan WhatsApp' }).click();
    await expect.poll(() => page.evaluate(() => sessionStorage.getItem('test:clipboard'))).toBe(welcomeMessage);
    await success.getByRole('button', { name: 'Selesai' }).click();
    await expect(success).toBeHidden();
  });

  test('pembuatan trial yang ditolak menampilkan alasan dan mempertahankan form', async ({ page }) => {
    const error = 'Email manager sudah digunakan.';
    await page.route('**/api/v1/tenant/clients', (route) =>
      route.fulfill({ status: 409, json: { message: error } }),
    );
    const form = await openTrialForm(page);

    await form.getByRole('button', { name: 'Buat Akun Trial 14 Hari' }).click();
    await expect(page.getByText(error, { exact: true })).toBeVisible();
    await expect(form).toBeVisible();
    await expect(form.getByPlaceholder('manager@perusahaan.com')).toHaveValue('trial@chatbot.test');
    await expect(page.getByRole('dialog', { name: 'Akun Trial 14 Hari Berhasil Dibuat!' })).toBeHidden();
  });

  test('trial kedaluwarsa menampilkan penolakan 403 dari API', async ({ page }) => {
    const error = 'Masa trial 14 hari akun Anda telah berakhir.';
    await page.route('**/api/v1/auth/login', (route) =>
      route.fulfill({ status: 403, json: { message: error } }),
    );
    await page.goto('/');
    await submitLogin(page, 'trial.expired@chatbot.test');

    await expect(page.getByText(error, { exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Masuk ke akun Anda' })).toBeVisible();
  });

  for (const tier of ['lite', 'bronze', 'silver', 'gold', 'developer']) {
    test(`akun ${tier} aktif masuk dengan kredensial akun tersebut`, async ({ page }) => {
      const email = `manager.${tier}@chatbot.test`;
      const tenantId = `fixture-tenant-${tier}`;
      const name = `Manager Paket ${tier}`;
      await page.route('**/api/v1/auth/login', (route) => route.fulfill({ json: { user: {
        id: `fixture-user-${tier}`, name, email, roles: ['manager'], tenantId, hasSubscription: true,
      } } }));
      await page.route(`**/api/v1/tenant/${tenantId}/dashboard`, (route) => route.fulfill({ json: { data: {
        tenant: { id: tenantId, name: `Tenant ${tier}`, isOnboarded: true, metadata: {} },
        isGlobalOnboardingDisabled: true,
      } } }));
      await page.goto('/');
      const login = page.waitForRequest((request) =>
        new URL(request.url()).pathname === '/api/v1/auth/login' && request.method() === 'POST',
      );
      await submitLogin(page, email);

      expect((await login).postDataJSON()).toMatchObject({ email, passwordPlain: 'Password123!' });
      await expect(page).toHaveURL(/\?view=overview$/);
      await expect(page.getByRole('button', { name: 'Dashboard', exact: true }).first()).toBeVisible();
      await expect(page.getByText(name, { exact: true }).first()).toBeVisible();
    });
  }
});
