import { test, expect } from '@playwright/test';

test.describe('Web CMS & Dashboard Authentication Flow', () => {
  test.beforeEach(async ({ context }) => {
    for (const path of ['contacts/hot-leads?*', 'waha/instances*', 'waha/instances/db?*', 'knowledge?*']) {
      await context.route(`**/api/v1/${path}`, (route) => route.fulfill({ json: { data: [] } }));
    }
    await context.route('**/api/v1/platform/stats', (route) => route.fulfill({ json: { data: {
      totalClients: 0, totalInstances: 0, activeInstances: 0, totalMessages: 0,
      totalContacts: 0, totalWebhookLogs: 0, totalAiMessages: 0, instancesByStatus: [],
    } } }));
  });

  test('Halaman utama menampilkan form login dengan elemen input email & password', async ({ page }) => {
    await page.goto('/');

    await expect(page.locator('text=Masuk ke akun Anda')).toBeVisible();
    await expect(page.locator('#email')).toBeVisible();
    await expect(page.locator('#password')).toBeVisible();
    await expect(page.locator('#password')).toHaveAttribute('required', '');
    await expect(page.locator('#remember')).toHaveCount(0);
    await expect(page.locator('button:has-text("Masuk")')).toBeVisible();
  });

  test('Reset password menjelaskan jalur administrator tanpa mengklaim email terkirim', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Lupa password?' }).click();

    await expect(page.getByRole('heading', { name: 'Reset kata sandi' })).toBeVisible();
    await expect(page.getByText(/Hubungi administrator sistem atau manajemen perusahaan/)).toBeVisible();
    await expect(page.getByText(/tidak mengirim tautan reset otomatis/i)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Kembali ke login' })).toBeVisible();
  });

  test('Status WhatsApp dashboard mengikuti pemeriksaan sesi live', async ({ page }) => {
    await page.route(/\/api\/v1\/waha\/instances(?:\?.*)?$/, (route) =>
      route.fulfill({ json: { data: { data: [{ name: 'cs-audit', instanceName: 'cs-audit', status: 'WORKING' }] } } }),
    );
    await page.route(/\/api\/v1\/waha\/instances\/cs-audit\/status(?:\?.*)?$/, (route) =>
      route.fulfill({ json: { data: { status: 'STOPPED' } } }),
    );
    await page.goto('/');
    await page.getByRole('button', { name: 'Demo Manajer' }).click();

    await expect(page.getByText('cs-audit', { exact: true })).toBeVisible();
    await expect(page.getByText('Offline', { exact: true })).toBeVisible();
    await expect(page.getByText('WhatsApp terputus')).toBeVisible();
  });

  test('Demo Manajer tetap di dashboard saat API tanpa sesi server mengembalikan 401', async ({ page }) => {
    let refreshRequests = 0;
    await page.route('**/api/v1/auth/refresh', (route) => {
      refreshRequests++;
      return route.fulfill({ status: 401, json: { message: 'Refresh token tidak valid.' } });
    });
    await page.route('**/api/v1/auth/logout', (route) => route.fulfill({ json: {} }));
    await page.route('**/api/v1/tenant/*/dashboard*', (route) => route.fulfill({ status: 401, json: { message: 'Unauthorized' } }));
    await page.goto('/');

    const unauthorizedDashboard = page.waitForResponse((response) =>
      new URL(response.url()).pathname.endsWith('/dashboard') && response.status() === 401,
    );
    await page.getByRole('button', { name: 'Demo Manajer' }).click();
    const dashboardUrl = (await unauthorizedDashboard).url();
    // Wait for the interceptor to finish handling a rejected request.
    const status = await page.evaluate(async (url) => (await fetch(url)).status, dashboardUrl);
    expect(status).toBe(401);
    expect(refreshRequests).toBe(0);
    await expect(page.getByRole('button', { name: 'Dashboard', exact: true }).first()).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Masuk ke akun Anda' })).toBeHidden();
  });

  test('Preset login Demo Superadmin berhasil masuk ke halaman Superadmin', async ({ page }) => {
    await page.goto('/');

    const demoSuperadminBtn = page.locator('button:has-text("Demo Superadmin")');
    await expect(demoSuperadminBtn).toBeVisible();
    await demoSuperadminBtn.click();

    // Superadmin diarahkan ke menu manajemen platform
    await expect(page.locator('text=Ringkasan Platform').or(page.locator('text=Kelola Klien')).first()).toBeVisible();
    await expect(page.getByRole('button', { name: 'Follow-Up', exact: true })).toHaveCount(0);

    await page.keyboard.press('Control+k');
    const searchDialog = page.getByRole('dialog');
    const searchInput = searchDialog.getByPlaceholder(/Cari kontak/);
    await expect(searchInput).toBeVisible();
    await expect(searchDialog.getByText('Follow-Up', { exact: true })).toHaveCount(0);

    await searchInput.fill('follow-up');
    await expect(searchDialog.getByText('Follow-Up', { exact: true })).toHaveCount(0);

    await page.goto('/?view=followup');
    await expect(page).toHaveURL(/view=platform_overview/);
    await expect(page.getByRole('button', { name: 'Kelola Klien' }).first()).toBeVisible();
  });
});
