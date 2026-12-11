import { test, expect } from '@playwright/test';
import { mockModuleApi } from './module-fixtures';

test.describe('E2E Chatbot & Live Chat Operator (Human Takeover)', () => {
  test.beforeEach(async ({ page }) => {
    await mockModuleApi(page);

    // Mock WAHA instance & chats
    await page.route('**/api/v1/waha/instances*', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([
          { name: 'cs-utama', status: 'WORKING' },
        ]),
      });
    });

    await page.route(/\/api\/v1\/chats(\?.*)?$/, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          data: [
            {
              id: 'chat-1',
              instanceName: 'cs-utama',
              status: 'OPEN',
              unreadCount: 1,
              contactId: 'c-1',
              contactName: 'Budi Santoso',
              contactNumber: '6281299887711',
              contact: {
                id: 'c-1',
                name: 'Budi Santoso',
                phone: '6281299887711',
              },
              messages: [
                {
                  id: 'm-1-1',
                  content: 'Halo kak, saya mau tanya rumah tipe 45',
                  senderType: 'customer',
                  createdAt: new Date().toISOString(),
                },
              ],
              lastMessageAt: new Date().toISOString(),
              mode: 'bot',
            },
          ],
        }),
      });
    });

    await page.route('**/api/v1/chats/stream*', (route) => route.fulfill({ status: 204 }));
    await page.route('**/api/v1/chats/chat-1/read', (route) => route.fulfill({ json: {} }));

    await page.route('**/api/v1/chats/*/messages*', async (route) => {
      if (route.request().method() === 'GET') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            data: [
              {
                id: 'm-1-1',
                conversationId: 'chat-1',
                senderType: 'customer',
                content: 'Halo kak, saya mau tanya rumah tipe 45',
                status: 'RECEIVED',
                createdAt: new Date().toISOString(),
              },
              {
                id: 'm-1-2',
                conversationId: 'chat-1',
                senderType: 'bot',
                content: 'Halo Bapak Budi! Tipe 45/90 ready.',
                status: 'SENT',
                createdAt: new Date().toISOString(),
              },
            ],
          }),
        });
      } else {
        await route.fallback();
      }
    });

    await page.route('**/api/v1/chats/*/profile*', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          name: 'Budi Santoso',
          phone: '6281299887711',
          about: 'Minat Tipe 45 Cluster Sakura',
        }),
      });
    });

    await page.route('**/api/v1/tenant/clients/*/quota*', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          plan: 'pro',
          planName: 'Pro',
          planPrice: 500000,
          priceLabel: 'Rp 500.000',
          mauUsed: 5,
          maxMau: 100,
          aiResponsesUsed: 20,
          maxAiResponses: 1000,
        }),
      });
    });

    await page.route('**/api/v1/tenant/*/dashboard*', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ tenant: { name: 'Zafi Royal Residence' } }),
      });
    });

    // 1. Masuk sebagai Demo Manajer
    await page.goto('/');
    const demoManagerBtn = page.locator('button:has-text("Demo Manajer")');
    await expect(demoManagerBtn).toBeVisible({ timeout: 10000 });
    await demoManagerBtn.click();

    // 2. Navigasi ke modul Bot WhatsApp
    await expect(page.locator('text=Dashboard').first()).toBeVisible({ timeout: 10000 });
    const botMenuBtn = page.locator('button:has-text("Bot WhatsApp")').first();
    await expect(botMenuBtn).toBeVisible();
    await botMenuBtn.click();

    // Pastikan antarmuka Live Chat ter-load
    await expect(page.locator('input[placeholder*="Cari nama atau nomor"]').first()).toBeVisible({ timeout: 10000 });
  });

  test('1. Menampilkan daftar kontak percakapan dan memilih obrolan aktif', async ({ page }) => {
    // Verifikasi nama kontak teridentifikasi (Budi Santoso) muncul menggantikan angka
    const contactItem = page.getByRole('button', { name: /Lead Budi Santoso/ });
    await contactItem.click();

    // Verifikasi timeline obrolan aktif menampilkan pesan dan tombol status bot
    await expect(page.locator('button:has-text("Bot AI"), button:has-text("Mode Manual")').first()).toBeVisible();
    await expect(page.locator('text=Halo Bapak Budi! Tipe 45/90 ready.').first()).toBeVisible();
  });

  test('Membaca sesi WhatsApp dari envelope API bertingkat', async ({ page }) => {
    await page.route(/\/api\/v1\/waha\/instances(?:\?.*)?$/, (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          data: { data: [{ name: 'cs-envelope', instanceName: 'cs-envelope', status: 'WORKING' }] },
        }),
      }),
    );
    await page.reload();

    await expect(page.getByText('cs-envelope', { exact: true })).toBeVisible();
    await expect(page.getByText('Online', { exact: true })).toBeVisible();
  });

  test('2. Operator dapat melakukan Human Takeover (berpindah antara Bot AI dan Mode Manual)', async ({ page }) => {
    await page.route('**/api/v1/chats/chat-1/takeover', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ mode: 'human', assignedToId: 'agent-demo-1' }),
      });
    });

    await page.route('**/api/v1/chats/chat-1/release', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ mode: 'bot', assignedToId: null }),
      });
    });

    const botMode = page.getByRole('button', { name: 'Bot AI', exact: true });
    const manualMode = page.getByRole('button', { name: 'Mode Manual', exact: true });
    const [takeover] = await Promise.all([
      page.waitForRequest('**/api/v1/chats/chat-1/takeover'),
      botMode.click(),
    ]);
    expect(takeover.method()).toBe('POST');
    const [release] = await Promise.all([
      page.waitForRequest('**/api/v1/chats/chat-1/release'),
      manualMode.click(),
    ]);
    expect(release.method()).toBe('POST');
    await expect(botMode).toBeVisible();
  });

  test('3. Operator dapat mengetik dan mengirim pesan manual ke pelanggan', async ({ page }) => {
    await page.route('**/api/v1/chats/chat-1/takeover', (route) => route.fulfill({ json: { mode: 'human' } }));
    await page.route('**/api/v1/chats/chat-1/send', (route) => route.fulfill({ json: { status: 'SENT' } }));
    await page.getByRole('button', { name: 'Bot AI', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Mode Manual', exact: true })).toBeVisible();

    // Cari input pesan
    const msgInput = page.locator('textarea[aria-label="Pesan untuk pelanggan"]');
    await expect(msgInput).toBeVisible();

    // Ketik pesan balasan operator
    const testMessage = 'Halo Pak Budi, jadwal survey besok jam 10 pagi sudah kami konfirmasi ya!';
    await msgInput.fill(testMessage);
    await expect(msgInput).toHaveValue(testMessage);

    // Klik tombol kirim
    const sendBtn = page.locator('button[title="Kirim pesan"]').first();
    await expect(sendBtn).toBeEnabled();
    const [response] = await Promise.all([
      page.waitForResponse('**/api/v1/chats/chat-1/send'),
      sendBtn.click(),
    ]);
    expect(response.ok()).toBe(true);
    expect(response.request().method()).toBe('POST');
    expect(response.request().postDataJSON()).toEqual({ text: testMessage });

    // Input harus kosong kembali setelah terkirim
    await expect(msgInput).toHaveValue('');
    await expect(page.getByText(testMessage, { exact: true })).toBeVisible();
  });

  test('4. Balasan riwayat chat ter-render rapi di timeline', async ({ page }) => {
    // Verifikasi bubble pesan customer dan bubble respon bot
    await expect(page.locator('text=Halo kak, saya mau tanya rumah tipe 45').first()).toBeVisible();
    await expect(page.locator('text=Halo Bapak Budi! Tipe 45/90 ready.').first()).toBeVisible();
  });

  test('5. Membuka panel detail info kontak dan melihat metadata prospek', async ({ page }) => {
    // Klik tombol info kontak
    await page.getByRole('button', { name: 'Info kontak' }).click();
    const panel = page.getByRole('dialog', { name: 'Detail Kontak' });
    await expect(panel.getByText('Budi Santoso', { exact: true })).toBeVisible();
    await expect(panel.getByText('+6281299887711', { exact: true })).toBeVisible();
    await expect(panel.getByText('Tahap Pipeline')).toBeVisible();
  });

  test('Kontrol utama tetap mudah disentuh pada viewport ponsel sempit', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 568 });

    const closeGuide = page.getByRole('button', { name: 'Tutup panduan' });
    const closeBox = await closeGuide.boundingBox();
    expect(closeBox?.width).toBeGreaterThanOrEqual(44);
    expect(closeBox?.height).toBeGreaterThanOrEqual(44);

    await page.getByRole('button', { name: 'Kembali ke daftar percakapan' }).click();
    const search = page.getByPlaceholder(/Cari nama atau nomor/);
    const searchBox = await search.boundingBox();
    expect(searchBox?.height).toBeGreaterThanOrEqual(44);

    const filter = page.getByRole('button', { name: 'Belum Dibaca' });
    const filterBox = await filter.boundingBox();
    expect(filterBox?.height).toBeGreaterThanOrEqual(44);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

    await page.getByRole('button', { name: /Lead Budi Santoso/ }).click();
    const infoBox = await page.getByRole('button', { name: 'Info kontak' }).boundingBox();
    expect(infoBox?.width).toBeGreaterThanOrEqual(44);
    expect(infoBox?.height).toBeGreaterThanOrEqual(44);

    const composer = page.getByRole('textbox', { name: 'Pesan untuk pelanggan' });
    const composerBox = await composer.boundingBox();
    expect(composerBox?.height).toBeGreaterThanOrEqual(44);
    expect(await composer.evaluate((el) => getComputedStyle(el).fontSize)).toBe('16px');
  });

  test('Header profil dapat dibuka dengan keyboard dan composer mendukung pesan multi-baris', async ({ page }) => {
    const profileButton = page.getByRole('button', { name: 'Buka profil WhatsApp Budi Santoso' });
    await profileButton.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('dialog', { name: 'Detail Profil WhatsApp' })).toBeVisible();
    await page.keyboard.press('Escape');

    await page.route('**/api/v1/chats/chat-1/takeover', (route) => route.fulfill({ json: { mode: 'human' } }));
    await page.route('**/api/v1/chats/chat-1/send', (route) => route.fulfill({ json: { status: 'SENT' } }));
    await page.getByRole('button', { name: 'Bot AI', exact: true }).click();
    const composer = page.getByRole('textbox', { name: 'Pesan untuk pelanggan' });
    await composer.fill('Baris pertama');
    await composer.press('Shift+Enter');
    await composer.type('Baris kedua');
    await expect(composer).toHaveValue('Baris pertama\nBaris kedua');
    const multilineBox = await composer.boundingBox();
    expect(multilineBox?.height).toBeGreaterThanOrEqual(56);

    const [response] = await Promise.all([
      page.waitForResponse('**/api/v1/chats/chat-1/send'),
      page.getByRole('button', { name: 'Kirim pesan' }).click(),
    ]);
    expect(response.ok()).toBe(true);
    expect(response.request().postDataJSON()).toEqual({ text: 'Baris pertama\nBaris kedua' });
  });
});
