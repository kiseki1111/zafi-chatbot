import { test, expect } from '@playwright/test';

const tenantId = 'tenant-hris-e2e';
const employee = {
  id: 'employee-e2e',
  employeeName: 'Rani E2E',
  phone: '628123450001',
  nik: 'E2E-01',
  department: 'Operasional',
  position: 'Staf',
  isRegisteredOnWa: true,
  enabled: true,
  lastActive: 'Terverifikasi',
};

test.describe('Asisten HR & Finance', () => {
  test.beforeEach(async ({ page }) => {
    // Unknown API calls never reach local or remote services.
    await page.route('**/api/v1/**', async (route) => {
      await route.fulfill({ status: 501, json: { message: 'API belum disiapkan di fixture tes' } });
    });
    await page.route('**/api/v1/auth/login', (route) => route.fulfill({
      json: { data: { user: { id: 'manager-e2e', name: 'Manajer E2E', email: 'manager@hris.test', roles: ['manager'], tenantId, hasSubscription: true } } },
    }));
    await page.route(`**/api/v1/tenant/${tenantId}/dashboard`, (route) => route.fulfill({
      json: { data: { tenant: { id: tenantId, name: 'Tenant HRIS E2E', isOnboarded: true, metadata: { enabledMenus: ['assistant_chat', 'wa_whitelist', 'integrations'] } }, isGlobalOnboardingDisabled: true } },
    }));
    await page.route(/\/api\/v1\/(?:waha\/instances|knowledge|contacts\/hot-leads)(?:\/db)?(?:\?.*)?$/, (route) => route.fulfill({ json: { data: [] } }));
    await page.route('**/api/v1/hris/assistant/stream', (route) => route.fulfill({ status: 204 }));
    await page.goto('/', { waitUntil: 'commit' });
    await page.getByLabel('Email', { exact: true }).fill('manager@hris.test');
    await page.locator('#password').fill('fixture-password');
    await page.getByRole('button', { name: 'Masuk', exact: true }).click();
    await expect(page.getByRole('navigation').getByRole('button', { name: 'Dashboard' })).toBeVisible();
  });

  test('menampilkan riwayat kontak whitelist dan detail hasil tool cuti', async ({ page }) => {
    await page.route('**/api/v1/hris/whitelist', (route) => route.fulfill({ json: { data: { items: [employee] } } }));
    await page.route('**/api/v1/hris/assistant/messages?*', (route) => {
      expect(new URL(route.request().url()).searchParams.get('phone')).toBe(employee.phone);
      return route.fulfill({
        json: { data: [
          { id: 'incoming-e2e', sender: 'user', content: 'Berapa sisa cuti saya?', createdAt: '2026-01-01T00:01:00Z' },
          { id: 'reply-e2e', sender: 'bot', content: 'Sisa cuti Anda 8 hari.', createdAt: '2026-01-01T00:02:00Z',
            toolCalls: [{ name: 'hris.cek_sisa_cuti', params: { nik: employee.nik }, status: 'SUCCESS', result: { sisa: 8 } }] },
        ] },
      });
    });

    await page.getByRole('button', { name: 'Chat Asisten', exact: true }).click();
    await expect(page.getByText('Berapa sisa cuti saya?', { exact: true })).toBeVisible();
    await expect(page.getByText('Sisa cuti Anda 8 hari.', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: /hris\.cek_sisa_cuti/ }).click();
    const inspector = page.getByRole('dialog');
    await expect(inspector.getByRole('heading', { name: 'Detail Pemanggilan Tool' })).toBeVisible();
    await expect(inspector).toContainText(employee.nik);
    await expect(inspector).toContainText('"sisa": 8');
    await expect(inspector).toContainText('SUCCESS');
  });

  test('menyinkronkan data karyawan dan menampilkan kontak hasil sinkronisasi', async ({ page }) => {
    await page.route('**/api/v1/hris/whitelist', (route) => route.fulfill({ json: { data: { items: [] } } }));
    await page.route('**/api/v1/hris/whitelist/sync', (route) => {
      expect(route.request().method()).toBe('POST');
      return route.fulfill({ json: { data: { items: [employee], syncedCount: 1 } } });
    });

    await page.getByRole('button', { name: 'Whitelist Nomor WA', exact: true }).click();
    await expect(page.getByText(/Belum ada nomor di whitelist/)).toBeVisible();
    await page.getByRole('button', { name: 'Sinkron Data Karyawan' }).click();
    const row = page.getByRole('row', { name: /Rani E2E/ });
    await expect(row).toContainText(employee.position);
    await expect(row.getByRole('switch', { name: 'Toggle izin Rani E2E' })).toBeChecked();
    await expect(page.getByText(/1 nomor karyawan berhasil disinkronkan/)).toBeVisible();
  });

  test('menampilkan jumlah karyawan saat HRIS terhubung dan status saat offline', async ({ page }) => {
    let connected = true;
    await page.route('**/api/v1/hris/health', (route) => route.fulfill({
      json: { data: connected
        ? { status: 'CONNECTED', totalKaryawanAktif: 17, latencyMs: 35 }
        : { status: 'OFFLINE', totalKaryawanAktif: 0, latencyMs: 0 } },
    }));

    await page.getByRole('button', { name: 'Integrasi Sistem', exact: true }).click();
    await expect(page.getByText('17 Orang', { exact: true })).toBeVisible();
    connected = false;
    await page.getByRole('button', { name: 'Periksa Koneksi' }).click();
    await expect(page.getByText('Offline', { exact: true })).toBeVisible();
    await expect(page.getByText('17 Orang', { exact: true })).toHaveCount(0);
  });

  for (const succeeds of [true, false]) {
    test(`perubahan izin whitelist ${succeeds ? 'tersimpan saat API sukses' : 'dibatalkan saat API menolak'}`, async ({ page }) => {
      let enabled = true;
      await page.route('**/api/v1/hris/whitelist', (route) => route.fulfill({
        json: { data: { items: [{ ...employee, enabled }] } },
      }));
      await page.route(`**/api/v1/hris/whitelist/${employee.id}`, (route) => {
        expect(route.request().method()).toBe('PATCH');
        expect(route.request().postDataJSON()).toEqual({ enabled: false });
        if (succeeds) enabled = false;
        return route.fulfill({ status: succeeds ? 200 : 403, json: {} });
      });

      const menu = page.getByRole('button', { name: 'Whitelist Nomor WA', exact: true });
      const toggle = page.getByRole('switch', { name: 'Toggle izin Rani E2E' });
      await menu.click();
      await expect(toggle).toBeChecked();
      const result = page.waitForResponse((response) =>
        new URL(response.url()).pathname === `/api/v1/hris/whitelist/${employee.id}` && response.request().method() === 'PATCH');
      await toggle.click();
      expect((await result).status()).toBe(succeeds ? 200 : 403);

      if (succeeds) {
        await expect(page.getByText('Rani E2E diblokir dari Asisten')).toBeVisible();
        await page.getByRole('navigation').getByRole('button', { name: 'Dashboard' }).click();
        await menu.click();
        await expect(toggle).toBeVisible();
        await expect(toggle).not.toBeChecked();
      } else {
        await expect(toggle).toBeChecked();
      }
    });
  }
});
