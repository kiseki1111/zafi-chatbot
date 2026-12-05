import { test, expect, type Page } from '@playwright/test';

const email = process.env.E2E_CONSOLE_EMAIL;
const password = process.env.E2E_CONSOLE_PASSWORD;

function assertLocalChatbotE2eStack() {
  const baseUrl = process.env.PLAYWRIGHT_TEST_BASE_URL;
  if (!baseUrl) {
    throw new Error('Tes live harus memakai PLAYWRIGHT_TEST_BASE_URL=http://localhost:27331 agar menulis hanya ke database E2E terisolasi.');
  }
  const url = new URL(baseUrl);
  if (url.hostname !== 'localhost' || url.port !== '27331') {
    throw new Error('Tes live hanya boleh dijalankan terhadap stack E2E lokal di port 27331.');
  }
}

async function loginWithConsoleAccount(page: Page) {
  if (!email || !password) {
    throw new Error('Isi E2E_CONSOLE_EMAIL dan E2E_CONSOLE_PASSWORD dengan akun fixture Console yang memiliki paket Chatbot.');
  }
  await page.goto('/', { waitUntil: 'commit' });
  await page.locator('#email').fill(email);
  await page.locator('#password').fill(password);
  const login = page.waitForResponse((response) =>
    new URL(response.url()).pathname === '/api/v1/auth/login' && response.request().method() === 'POST');
  await page.getByRole('button', { name: 'Masuk', exact: true }).click();
  const response = await login;
  const body = await response.json();
  const { data } = body;
  expect(response.status(), `status login akun fixture: ${JSON.stringify(body.message ?? data?.message ?? body.error)}`).toBe(200);
  expect(data.user).toMatchObject({ email, hasSubscription: true });
  expect(data.user.tenantId).toEqual(expect.any(String));
  await expect(page.getByRole('navigation').getByRole('button', { name: 'Dashboard' })).toBeVisible();
  return data.user.tenantId as string;
}

test.describe('Integrasi live Chatbot dengan Console dan database', () => {
  test.skip(process.env.E2E_LIVE_INTEGRATION !== '1', 'Aktifkan E2E_LIVE_INTEGRATION=1 dan gunakan akun Console fixture pada stack E2E lokal.');

  test.beforeAll(assertLocalChatbotE2eStack);

  test('login akun Console membuka dashboard tenant dan menyimpan sesi HTTP', async ({ page }) => {
    const tenantId = await loginWithConsoleAccount(page);
    const response = await page.request.get(`/api/v1/tenant/${tenantId}/dashboard`);
    expect(response.status()).toBe(200);
    expect((await response.json()).data.tenant.id).toBe(tenantId);
  });

  test('produk dibuat, dibaca, diubah, dan dihapus melalui API nyata serta tetap terisolasi per tenant', async ({ page }) => {
    const tenantId = await loginWithConsoleAccount(page);
    const productsPath = `/api/v1/tenant/${tenantId}/products`;
    const otherTenant = await page.request.get(`/api/v1/tenant/other-${tenantId}/products`);
    expect(otherTenant.status()).toBe(403);

    const name = `Live E2E ${Date.now()}`;
    let productId: string | undefined;
    try {
      const createdResponse = await page.request.post(productsPath, {
        data: { name, category: 'E2E', price: 73125, stock: 2, description: 'Temporary live integration fixture' },
      });
      const createdBody = await createdResponse.json();
      productId = createdBody.data?.id;
      expect(createdResponse.status()).toBe(201);
      expect(createdBody.data).toMatchObject({ name, category: 'E2E', price: 73125, stock: 2 });

      const listedResponse = await page.request.get(productsPath);
      expect(listedResponse.status()).toBe(200);
      expect((await listedResponse.json()).data).toContainEqual(
        expect.objectContaining({ id: productId, name, price: 73125 }),
      );

      const updatedResponse = await page.request.patch(`${productsPath}/${productId}`, {
        data: { price: 84250, stock: 7 },
      });
      expect(updatedResponse.status()).toBe(200);
      expect((await updatedResponse.json()).data).toMatchObject({ id: productId, price: 84250, stock: 7 });

      const persistedResponse = await page.request.get(productsPath);
      expect((await persistedResponse.json()).data).toContainEqual(
        expect.objectContaining({ id: productId, price: 84250, stock: 7 }),
      );
    } finally {
      if (productId) {
        const deletedResponse = await page.request.delete(`${productsPath}/${productId}`);
        expect(deletedResponse.status()).toBe(200);
      }
    }

    const afterDelete = await page.request.get(productsPath);
    expect((await afterDelete.json()).data).not.toContainEqual(
      expect.objectContaining({ id: productId, name }),
    );
  });

  test('pesan WhatsApp masuk diproses backend dan balasan AI terkirim ke WAHA', async ({ page }) => {
    test.setTimeout(60_000);
    await loginWithConsoleAccount(page);

    const suffix = `${Date.now()}-${Math.floor(Math.random() * 10000)}`;
    const session = `live-e2e-${suffix}`;
    const sender = `628${Date.now().toString().slice(-9)}@c.us`;
    const question = `Mohon info produk untuk pengujian ${suffix}`;
    const created = await page.request.post('/api/v1/waha/instances', {
      data: { name: session },
    });
    expect([200, 201]).toContain(created.status());

    try {
      const injection = await fetch('http://127.0.0.1:27490/__sim/inject-webhook', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url: 'http://chatbot-backend:3030/api/v1/waha/webhook',
          session,
          event: 'message',
          payload: {
            id: `msg-${suffix}`,
            from: sender,
            body: question,
            fromMe: false,
          },
        }),
      });
      expect(injection.status).toBe(200);
      const injected = await injection.json();
      expect(injected.sent).toBe(1);
      expect(injected.results[0].status).toBeGreaterThanOrEqual(200);
      expect(injected.results[0].status).toBeLessThan(300);

      await expect.poll(async () => {
        const response = await fetch(
          `http://127.0.0.1:27490/__sim/outbox?session=${encodeURIComponent(session)}`,
        );
        const outbox = await response.json();
        return outbox.items.find((message: { chatId: string; text: string }) =>
          message.chatId === sender && message.text.includes('[sim-cs]'))?.text || '';
      }, {
        timeout: 45_000,
        intervals: [500, 1000, 2000],
        message: 'Chatbot did not send its AI response through the WAHA simulator',
      }).toContain('[sim-cs]');

      const outboxResponse = await fetch(
        `http://127.0.0.1:27490/__sim/outbox?session=${encodeURIComponent(session)}`,
      );
      const outbox = await outboxResponse.json();
      expect(outbox.items).toContainEqual(expect.objectContaining({
        session,
        chatId: sender,
        text: expect.stringContaining('[sim-cs]'),
      }));

      const llmRequests = await fetch('http://127.0.0.1:27491/__sim/requests');
      expect(llmRequests.status).toBe(200);
      const { items: requests } = await llmRequests.json();
      expect(requests.some((request: { messages: unknown }) =>
        JSON.stringify(request.messages).includes(question),
      )).toBe(true);
    } finally {
      const deleted = await page.request.delete(`/api/v1/waha/instances/${encodeURIComponent(session)}`);
      expect(deleted.status()).toBe(200);
    }
  });
});

test.describe('Integrasi live Chatbot dengan HRIS', () => {
  test.skip(process.env.E2E_LIVE_HRIS !== '1', 'Aktifkan E2E_LIVE_HRIS=1 hanya jika tenant fixture sudah diprovisikan ke HRIS.');

  test.beforeAll(assertLocalChatbotE2eStack);

  test('sesi Chatbot yang terautentikasi membaca status dan rekap presensi HRIS', async ({ page }) => {
    expect((await page.request.get('/api/v1/hris/health')).status()).toBe(401);
    await loginWithConsoleAccount(page);

    const health = await page.request.get('/api/v1/hris/health');
    expect(health.status()).toBe(200);
    const { data: status } = await health.json();
    expect(status.status).toBe('CONNECTED');
    expect(status.totalKaryawanAktif).toBeGreaterThanOrEqual(1);

    const attendance = await page.request.get('/api/v1/hris/attendance/daily');
    expect(attendance.status()).toBe(200);
    const { data: report } = await attendance.json();
    expect(report.jumlah.karyawan).toBeGreaterThanOrEqual(1);
  });
});
