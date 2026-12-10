import { test, expect, type Page } from '@playwright/test';
import { mockModuleApi } from './module-fixtures';

async function loginAs(page: Page, user: { id: string; name: string; email: string; role: string; roles: string[]; tenantId: string }) {
  await page.route('**/api/v1/auth/login', (route) =>
    route.fulfill({ json: { user: { ...user, hasSubscription: true } } }),
  );
  await page.goto('/');
  await page.getByLabel('Email', { exact: true }).fill(user.email);
  await page.locator('#password').fill('Password123!');
  await page.getByRole('button', { name: 'Masuk', exact: true }).click();
}

test.describe('WhatsApp Connection Hardening UI', () => {
  test('operator tidak melihat tab Bot Asisten atau alert koneksi PA di topbar', async ({ page }) => {
    await mockModuleApi(page);

    await page.route('**/api/v1/waha/instances/db*', (route) =>
      route.fulfill({
        json: {
          data: [
            { id: '1', instanceName: 'cs-utama', status: 'WORKING', phone: '628111' },
            { id: '2', instanceName: 'asisten-tenant-1', status: 'STOPPED', phone: '628222' },
          ],
        },
      }),
    );

    await loginAs(page, {
      id: 'u-op-1',
      name: 'Operator Toko',
      email: 'op@toko.test',
      role: 'operator',
      roles: ['operator'],
      tenantId: 'tenant-11112222',
    });

    await expect(page.getByRole('button', { name: 'Pengaturan', exact: true })).toBeVisible({ timeout: 10000 });
    // Topbar tidak boleh membocorkan nama sesi asisten-* yang offline ke operator
    await expect(page.locator('text=asisten-tenant-1')).toHaveCount(0);

    await page.getByRole('button', { name: 'Pengaturan', exact: true }).click();
    await expect(page.getByRole('tab', { name: 'Bot CS' })).toBeVisible();
    await expect(page.getByRole('tab', { name: 'Bot Asisten' })).toHaveCount(0);
  });

  test('manager melihat indikator webhook, pemisahan Putuskan vs Hapus Permanen, dan gagal parsial tidak dilaporkan sukses', async ({ page }) => {
    await mockModuleApi(page);

    let logoutCalls = 0;
    let deleteCalls = 0;
    const nowIso = new Date().toISOString();

    await page.route('**/api/v1/waha/instances/db*', (route) =>
      route.fulfill({
        json: {
          data: [
            {
              id: '1',
              instanceName: 'cs-utama',
              status: 'WORKING',
              phone: '628111222333',
              lastWebhookEvent: 'message',
              lastWebhookAt: nowIso,
            },
          ],
        },
      }),
    );
    await page.route('**/api/v1/waha/instances*', (route) => {
      if (route.request().url().includes('/instances/db')) return route.fallback();
      return route.fulfill({
        json: {
          data: [
            {
              name: 'cs-utama',
              instanceName: 'cs-utama',
              status: 'WORKING',
              phone: '628111222333',
              lastWebhookEvent: 'message',
              lastWebhookAt: nowIso,
            },
            {
              name: 'asisten-tenant-1',
              instanceName: 'asisten-tenant-1',
              status: 'WORKING',
              phone: '628444555666',
              lastWebhookEvent: 'session.status',
              lastWebhookAt: nowIso,
            },
          ],
        },
      });
    });

    await page.route('**/api/v1/waha/instances/cs-utama/logout', (route) => {
      logoutCalls += 1;
      return route.fulfill({ json: { status: 'STOPPED' } });
    });

    await page.route('**/api/v1/waha/instances/cs-utama?*', (route) => {
      if (route.request().method() === 'DELETE') {
        deleteCalls += 1;
        return route.fulfill({
          status: 502,
          json: { message: 'Gagal menghapus sesi cs-utama di WAHA' },
        });
      }
      return route.fallback();
    });

    await page.route('**/api/v1/waha/instances/asisten-tenant-1/logout', (route) => {
      logoutCalls += 1;
      return route.fulfill({ json: { status: 'STOPPED' } });
    });

    await loginAs(page, {
      id: 'u-mgr-1',
      name: 'Manager Toko',
      email: 'mgr@toko.test',
      role: 'manager',
      roles: ['manager'],
      tenantId: 'tenant-11112222',
    });

    await page.getByRole('button', { name: 'Pengaturan', exact: true }).click();
    await expect(page.getByText(/Webhook terakhir: message/)).toBeVisible({ timeout: 10000 });

    // 1. Putuskan rutin hanya memanggil POST /logout (bukan DELETE)
    await page.getByRole('button', { name: 'Putuskan', exact: true }).click();
    await expect(page.getByText(/Seluruh riwayat chat dan data pelanggan tetap tersimpan aman/)).toBeVisible();
    await page.getByRole('button', { name: 'Ya, Putuskan Koneksi' }).click();
    await expect.poll(() => logoutCalls).toBe(1);
    expect(deleteCalls).toBe(0);

    // 2. Hapus permanen butuh konfirmasi eksplisit, tidak melakukan double logout, dan error 502 tidak dilaporkan sukses
    await page.getByTitle('Hapus permanen beserta riwayat chat').click();
    const confirmDeleteBtn = page.getByRole('button', { name: 'Ya, Hapus Permanen' });
    await expect(confirmDeleteBtn).toBeDisabled();
    await page.getByLabel(/Saya mengerti sesi/).check();
    await expect(confirmDeleteBtn).toBeEnabled();
    await confirmDeleteBtn.click();
    await expect.poll(() => deleteCalls).toBe(1);
    // Tidak ada logout ganda dari UI sebelum DELETE
    expect(logoutCalls).toBe(1);
    await expect(page.getByText(/Gagal menghapus sesi cs-utama di WAHA/)).toBeVisible();
    await page.getByRole('button', { name: 'Batal' }).click();

    // 3. Tab Bot Asisten: Putuskan Nomor hanya memanggil POST /logout (tidak memanggil DELETE)
    await page.getByRole('tab', { name: 'Bot Asisten' }).click();
    await page.getByRole('button', { name: 'Putuskan Nomor' }).click();
    await expect.poll(() => logoutCalls).toBe(2);
    expect(deleteCalls).toBe(1);
  });

  test('riwayat chat sesi CS yang terputus tetap tampil di Bot WhatsApp', async ({ page }) => {
    await mockModuleApi(page);

    await page.route('**/api/v1/waha/instances*', (route) =>
      route.fulfill({
        json: [
          { name: 'cs-terputus', instanceName: 'cs-terputus', status: 'STOPPED' },
        ],
      }),
    );

    await page.route(/\/api\/v1\/chats(\?.*)?$/, (route) =>
      route.fulfill({
        json: {
          data: [
            {
              id: 'conv-offline-1',
              instanceName: 'cs-terputus',
              status: 'OPEN',
              unreadCount: 0,
              contactId: 'c-1',
              contactName: 'Sari Dewi',
              contactNumber: '6281234567890',
              contact: { id: 'c-1', name: 'Sari Dewi', phone: '6281234567890' },
              messages: [
                {
                  id: 'm-1',
                  content: 'Pesan lama sebelum disconnect',
                  senderType: 'customer',
                  createdAt: new Date().toISOString(),
                },
              ],
              lastMessageAt: new Date().toISOString(),
              mode: 'bot',
            },
          ],
        },
      }),
    );

    await page.route('**/api/v1/chats/conv-offline-1/messages*', (route) =>
      route.fulfill({
        json: {
          data: [
            {
              id: 'm-1',
              conversationId: 'conv-offline-1',
              senderType: 'customer',
              content: 'Pesan lama sebelum disconnect',
              status: 'RECEIVED',
              createdAt: new Date().toISOString(),
            },
          ],
        },
      }),
    );
    await page.route('**/api/v1/chats/stream*', (route) => route.fulfill({ status: 204 }));
    await page.route('**/api/v1/chats/conv-offline-1/read', (route) => route.fulfill({ json: {} }));
    await page.route('**/api/v1/chats/conv-offline-1/profile*', (route) =>
      route.fulfill({ json: { name: 'Sari Dewi', phone: '6281234567890' } }),
    );

    await loginAs(page, {
      id: 'u-mgr-2',
      name: 'Manager Toko',
      email: 'mgr2@toko.test',
      role: 'manager',
      roles: ['manager'],
      tenantId: 'tenant-11112222',
    });

    await page.getByRole('button', { name: 'Bot WhatsApp', exact: true }).click();
    await expect(page.getByText('Sari Dewi').first()).toBeVisible({ timeout: 10000 });
    await expect(page.getByText('Pesan lama sebelum disconnect').first()).toBeVisible();
  });
});
