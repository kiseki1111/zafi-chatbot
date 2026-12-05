import { test, expect, type BrowserContext, type Page } from '@playwright/test';

const tenantId = 't-sso-test';
const dashboardPath = `/api/v1/tenant/${tenantId}/dashboard`;
const manager = {
  id: 'u-sso-manager',
  name: 'Owner Uji',
  email: 'manager@chatbot.test',
  roles: ['manager'],
  tenantId,
  hasSubscription: true,
};
const dashboard = {
  data: {
    tenant: { id: tenantId, name: 'Toko Uji', isOnboarded: true, metadata: {} },
    isGlobalOnboardingDisabled: true,
  },
};

async function mockLogin(context: BrowserContext, user: Omit<typeof manager, 'tenantId'> & { tenantId: string | null } = manager) {
  await context.route('**/api/v1/auth/login', (route) =>
    route.fulfill({ json: { user } }),
  );
}

async function submitLogin(page: Page, email = manager.email) {
  await page.getByLabel('Email', { exact: true }).fill(email);
  await page.locator('#password').fill('Password123!');
  await page.getByRole('button', { name: 'Masuk', exact: true }).click();
}

async function checkDashboardSession(page: Page) {
  return page.evaluate(async (url) => (await fetch(url)).status, `${dashboardPath}?testSession=1`);
}

test.describe('SSO Frontend & UX Comprehensive Scenarios (G-H)', () => {
  test.beforeEach(async ({ context }) => {
    for (const path of ['contacts/hot-leads?*', 'waha/instances*', 'waha/instances/db?*', 'knowledge?*']) {
      await context.route(`**/api/v1/${path}`, (route) => route.fulfill({ json: { data: [] } }));
    }
    await context.route(`**${dashboardPath}`, (route) => route.fulfill({ json: dashboard }));
    await context.route('**/api/v1/platform/stats', (route) => route.fulfill({ json: { data: {
      totalClients: 0, totalInstances: 0, activeInstances: 0, totalMessages: 0,
      totalContacts: 0, totalWebhookLogs: 0, totalAiMessages: 0, instancesByStatus: [],
    } } }));
    await context.route('**/api/v1/auth/logout', (route) => route.fulfill({ json: {} }));
  });

  test('G-01: akun tanpa langganan melihat dialog, tautan Console, dan pratinjau', async ({ page, context }) => {
    const email = 'unsub@chatbot.test';
    await mockLogin(context, { ...manager, email, hasSubscription: false });
    await page.goto('/');
    await submitLogin(page, email);

    const dialog = page.getByRole('dialog', { name: 'Langganan ZAF Chatbot Belum Aktif' });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText(email);
    await expect(dialog.getByRole('link', { name: 'Buka Portal Langganan ZAF Console' }))
      .toHaveAttribute('href', 'http://localhost:17341/akun/langganan');
    await expect(page.locator('div.blur-sm.pointer-events-none')).toBeVisible();

    await dialog.getByRole('button', { name: /Mode Pengujian: Pratinjau Antarmuka/i }).click();
    await expect(dialog).toBeHidden();
    await expect(page.locator('div.blur-sm.pointer-events-none')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Dashboard', exact: true }).first()).toBeVisible();
  });

  test('G-02: akun berlangganan masuk langsung ke dashboard', async ({ page, context }) => {
    await mockLogin(context);
    await page.goto('/');
    await submitLogin(page);

    await expect(page).toHaveURL(/\?view=overview$/);
    await expect(page.getByRole('button', { name: 'Dashboard', exact: true }).first()).toBeVisible();
    await expect(page.getByRole('dialog', { name: 'Langganan ZAF Chatbot Belum Aktif' })).toBeHidden();
  });

  test('S-01: sesi kedaluwarsa diperbarui sebelum request yang sama diulang', async ({ page, context }) => {
    const sequence: string[] = [];
    await mockLogin(context);
    await page.route('**/api/v1/auth/refresh', (route) => {
      expect(route.request().method()).toBe('POST');
      sequence.push('refresh');
      return route.fulfill({ json: {} });
    });
    await page.route(`**${dashboardPath}?testSession=1`, (route) => {
      sequence.push('dashboard');
      return sequence.length === 1
        ? route.fulfill({ status: 401, json: { message: 'Sesi kedaluwarsa' } })
        : route.fulfill({ json: dashboard });
    });
    await page.goto('/');
    await submitLogin(page);
    await expect(page).toHaveURL(/\?view=overview$/);

    expect(await checkDashboardSession(page)).toBe(200);
    expect(sequence).toEqual(['dashboard', 'refresh', 'dashboard']);
    await expect(page.getByRole('button', { name: 'Dashboard', exact: true }).first()).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Masuk ke akun Anda' })).toBeHidden();
  });

  test('S-02: refresh ditolak dan sesi lokal dibersihkan hingga melewati reload', async ({ page, context }) => {
    const sequence: string[] = [];
    await mockLogin(context);
    await page.route('**/api/v1/auth/refresh', (route) => {
      sequence.push('refresh');
      return route.fulfill({ status: 401, json: { message: 'Refresh token tidak valid.' } });
    });
    await page.route(`**${dashboardPath}?testSession=1`, (route) => {
      sequence.push('dashboard');
      return route.fulfill({ status: 401, json: { message: 'Sesi kedaluwarsa' } });
    });
    await page.goto('/');
    await submitLogin(page);
    await expect(page).toHaveURL(/\?view=overview$/);

    expect(await checkDashboardSession(page)).toBe(401);
    expect(sequence).toEqual(['dashboard', 'refresh']);
    await expect(page.getByRole('heading', { name: 'Masuk ke akun Anda' })).toBeVisible();
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('umkm-auth') ?? '{}').state))
      .toMatchObject({ isAuthenticated: false, user: null });
    await page.reload({ waitUntil: 'commit' });
    await expect(page.getByRole('heading', { name: 'Masuk ke akun Anda' })).toBeVisible();
  });

  test('S-03: gangguan server saat refresh mempertahankan sesi untuk dicoba lagi', async ({ page, context }) => {
    let refreshRequests = 0;
    await mockLogin(context);
    await page.route('**/api/v1/auth/refresh', (route) => {
      refreshRequests++;
      return route.fulfill({ status: 503, json: { message: 'Layanan sementara tidak tersedia.' } });
    });
    await page.route(`**${dashboardPath}?testSession=1`, (route) =>
      route.fulfill({ status: 401, json: { message: 'Sesi kedaluwarsa' } }),
    );
    await page.goto('/');
    await submitLogin(page);
    await expect(page).toHaveURL(/\?view=overview$/);

    expect(await checkDashboardSession(page)).toBe(401);
    expect(refreshRequests).toBe(1);
    await expect(page.getByRole('button', { name: 'Dashboard', exact: true }).first()).toBeVisible();
  });

  test('S-04: 401 setelah refresh berhasil menghentikan percobaan dan menutup sesi', async ({ page, context }) => {
    const sequence: string[] = [];
    await mockLogin(context);
    await page.route('**/api/v1/auth/refresh', (route) => {
      sequence.push('refresh');
      return route.fulfill({ json: {} });
    });
    await page.route(`**${dashboardPath}?testSession=1`, (route) => {
      sequence.push('dashboard');
      return route.fulfill({ status: 401, json: { message: 'Unauthorized' } });
    });
    await page.goto('/');
    await submitLogin(page);
    await expect(page).toHaveURL(/\?view=overview$/);

    expect(await checkDashboardSession(page)).toBe(401);
    expect(sequence).toEqual(['dashboard', 'refresh', 'dashboard']);
    await expect(page.getByRole('heading', { name: 'Masuk ke akun Anda' })).toBeVisible();
  });

  for (const { status, message } of [
    { status: 401, message: 'Email ini sudah dipakai akun chatbot lain. Hubungi tim ZAF.' },
    { status: 403, message: 'Masa trial 14 hari akun Anda telah berakhir. Silakan hubungi tim kami untuk memperpanjang atau upgrade ke paket berbayar.' },
  ]) {
    test(`G-03: penolakan login ${status} menampilkan pesan API dan mempertahankan form`, async ({ page }) => {
      await page.route('**/api/v1/auth/login', (route) => route.fulfill({ status, json: { message } }));
      await page.goto('/');
      await submitLogin(page);

      await expect(page.getByText(message, { exact: true })).toBeVisible();
      await expect(page.getByRole('heading', { name: 'Masuk ke akun Anda' })).toBeVisible();
    });
  }

  test('G-04 & H-02: tombol Masuk nonaktif selama login dan hanya mengirim satu request', async ({ page }) => {
    let loginRequests = 0;
    let releaseResponse!: () => void;
    const responseGate = new Promise<void>((resolve) => { releaseResponse = resolve; });
    await page.route('**/api/v1/auth/login', async (route) => {
      loginRequests++;
      await responseGate;
      await route.fulfill({ status: 401, json: { message: 'Alamat email atau password keliru.' } });
    });
    await page.goto('/');
    await submitLogin(page);
    const submit = page.locator('button[type="submit"]');
    try {
      await expect(submit).toBeDisabled();
      await submit.click({ force: true });
    } finally {
      releaseResponse();
    }
    await expect(page.getByText('Alamat email atau password keliru.', { exact: true })).toBeVisible();
    await expect(submit).toBeEnabled();
    expect(loginRequests).toBe(1);
  });

  test('G-05: akun superadmin masuk ke Ringkasan Platform', async ({ page, context }) => {
    const email = 'superadmin@chatbot.test';
    await mockLogin(context, { ...manager, email, roles: ['superadmin'], tenantId: null });
    await page.goto('/');
    await submitLogin(page, email);

    await expect(page).toHaveURL(/\?view=platform_overview$/);
    await expect(page.getByRole('button', { name: 'Kelola Klien' }).first()).toBeVisible();
  });

  test('G-06: Service Worker aktif meneruskan setiap POST login', async ({ page }) => {
    const emails: string[] = [];
    await page.route('**/api/v1/auth/login', (route) => {
      expect(route.request().method()).toBe('POST');
      emails.push(route.request().postDataJSON().email);
      return route.fulfill({ status: 401, json: { message: `Login ditolak (${emails.length}).` } });
    });
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Masuk ke akun Anda' })).toBeVisible();
    await page.evaluate(async () => {
      await navigator.serviceWorker.register('/sw.js');
      await navigator.serviceWorker.ready;
    });
    await expect.poll(() => page.evaluate(() => navigator.serviceWorker.controller?.scriptURL))
      .toMatch(/\/sw\.js$/);

    for (const [index, email] of ['first@chatbot.test', 'second@chatbot.test'].entries()) {
      await submitLogin(page, email);
      await expect(page.getByText(`Login ditolak (${index + 1}).`, { exact: true })).toBeVisible();
    }
    expect(emails).toEqual(['first@chatbot.test', 'second@chatbot.test']);
  });

  test('G-07 & H-01: tab baru membaca sesi dan reload setelah logout kembali ke login', async ({ page, context }) => {
    await mockLogin(context, { ...manager, hasSubscription: false });
    await page.goto('/');
    await submitLogin(page);
    await expect(page.getByRole('dialog', { name: 'Langganan ZAF Chatbot Belum Aktif' })).toBeVisible();

    const secondTab = await context.newPage();
    await secondTab.goto('/');
    await expect(secondTab.getByRole('dialog', { name: 'Langganan ZAF Chatbot Belum Aktif' })).toBeVisible();

    const logout = page.waitForRequest((request) =>
      new URL(request.url()).pathname === '/api/v1/auth/logout' && request.method() === 'POST',
    );
    await page.getByRole('dialog').getByRole('button', { name: /Keluar \(Logout\)/i }).click();
    await logout;
    await expect(page.getByRole('heading', { name: 'Masuk ke akun Anda' })).toBeVisible();
    await secondTab.reload({ waitUntil: 'commit' });
    await expect(secondTab.getByRole('heading', { name: 'Masuk ke akun Anda' })).toBeVisible();
  });
});
