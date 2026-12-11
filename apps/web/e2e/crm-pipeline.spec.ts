import { test, expect } from '@playwright/test';
import { mockModuleApi } from './module-fixtures';

test.describe('E2E CRM Pelanggan & Pipeline Leads', () => {
  const MOCK_CONTACTS = [
    {
      id: "crm-1",
      name: "Ummi Ruhama",
      phone: "081255443322",
      email: "ummi.ruhama@gmail.com",
      status: "Follow-Up",
      notes: "Minta SLIK Data sudah verifikasi",
      metadata: { perumahan: "Griya Amanah 2", tipeUnit: "Tipe 40", hargaUnit: 295000000 },
      createdAt: "2026-10-01T08:30:00Z",
      updatedAt: "2026-10-15T10:00:00Z",
    },
    {
      id: "crm-2",
      name: "Hamdiko Cikal Juliandi",
      phone: "081399881122",
      email: "hamdiko.c@gmail.com",
      status: "Survey",
      notes: "Rencana survey lokasi akhir pekan",
      metadata: { perumahan: "Zafi Residence", tipeUnit: "Tipe 36", hargaUnit: 192800000 },
      createdAt: "2026-10-02T09:15:00Z",
      updatedAt: "2026-10-14T11:20:00Z",
    },
  ];

  test.beforeEach(async ({ page }) => {
    await mockModuleApi(page);

    // Mock API contacts & availability
    await page.route(/\/api\/v1\/contacts(\?.*)?$/, async (route) => {
      if (route.request().method() === 'GET') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(MOCK_CONTACTS),
        });
      } else if (route.request().method() === 'POST') {
        const postData = JSON.parse(route.request().postData() || '{}');
        await route.fulfill({
          status: 201,
          contentType: 'application/json',
          body: JSON.stringify({
            data: {
              id: `crm-created-${Date.now()}`,
              name: postData.name || 'Anonim',
              phone: postData.phone || '08123456789',
              status: postData.status || 'Follow-Up',
              metadata: postData.metadata || {},
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
            },
          }),
        });
      } else {
        await route.fulfill({ status: 200, body: JSON.stringify({ success: true }) });
      }
    });

    await page.route('**/api/v1/availability/groups*', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([]),
      });
    });

    await page.route('**/api/v1/tenant/*/dashboard*', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ tenant: { name: "Zafi Royal Residence" } }),
      });
    });

    // 1. Masuk sebagai Demo Manajer
    await page.goto('/');
    const demoManagerBtn = page.locator('button:has-text("Demo Manajer")');
    await expect(demoManagerBtn).toBeVisible({ timeout: 10000 });
    await demoManagerBtn.click();

    // 2. Navigasi ke modul CRM Pelanggan
    await expect(page.locator('text=Dashboard').first()).toBeVisible({ timeout: 10000 });
    const crmMenuBtn = page.locator('button:has-text("Pelanggan")').first();
    await expect(crmMenuBtn).toBeVisible();
    await crmMenuBtn.click();

    // Verifikasi header Pelanggan ter-load
    await expect(page.getByRole('heading', { name: 'Pelanggan', exact: true })).toBeVisible({ timeout: 15000 });
  });

  test('1. Menampilkan header statistik dan tab filter status prospek', async ({ page }) => {
    // Verifikasi teks header jumlah pelanggan
    await expect(page.locator('text=data pelanggan terdaftar')).toBeVisible();

    // Verifikasi seluruh tab filter fase prospek ada
    const tabs = ['Semua', 'Follow-Up', 'Survey', 'SLIK', 'Booking', 'Closing'];
    for (const tab of tabs) {
      await expect(page.locator(`button:has-text("${tab}")`).first()).toBeVisible();
    }
  });

  test('2. Filter status dapat diklik dan memfilter daftar kontak secara instan', async ({ page }) => {
    // Tunggu data awal termuat di input tabel
    await expect(page.locator('input[value="Ummi Ruhama"]').first()).toBeVisible({ timeout: 10000 });

    // Klik tab filter "Survey" di header
    const surveyTab = page.getByRole('button', { name: 'Survey', exact: true });
    await surveyTab.click();
    await expect(surveyTab).toHaveClass(/bg-emerald-600/);

    // Di status Survey, kontak Hamdiko harus terlihat
    await expect(page.locator('input[value="Hamdiko Cikal Juliandi"]').first()).toBeVisible();
    await expect(page.locator('input[value="Ummi Ruhama"]:visible')).toHaveCount(0);

    // Kembalikan ke tab "Semua"
    const allTab = page.getByRole('button', { name: 'Semua', exact: true });
    await allTab.click();
    await expect(allTab).toHaveClass(/bg-emerald-600/);
    await expect(page.locator('input[value="Ummi Ruhama"]').first()).toBeVisible();
  });

  test('3. Kolom pencarian realtime memfilter nama, nomor, atau perumahan', async ({ page }) => {
    // Tunggu data awal termuat di input tabel
    await expect(page.locator('input[value="Ummi Ruhama"]').first()).toBeVisible({ timeout: 10000 });

    const searchInput = page.locator('input[placeholder*="Cari nama, nomor"]');
    await expect(searchInput).toBeVisible();

    // Ketik pencarian nama
    await searchInput.fill('Ummi');
    await expect(page.locator('input[value="Ummi Ruhama"]').first()).toBeVisible({ timeout: 5000 });
    await expect(page.locator('input[value="Hamdiko Cikal Juliandi"]:visible')).toHaveCount(0);

    // Kosongkan kembali
    await searchInput.fill('');
    await expect(searchInput).toHaveValue('');
  });

  test('4. Menambah pelanggan baru secara optimistik lewat tombol Tambah Pelanggan', async ({ page }) => {
    // Tunggu data awal termuat di input tabel
    await expect(page.locator('input[value="Ummi Ruhama"]').first()).toBeVisible({ timeout: 10000 });

    const addBtn = page.locator('button:has-text("Tambah Pelanggan")').first();
    await expect(addBtn).toBeVisible();
    const [create] = await Promise.all([
      page.waitForResponse((response) => response.url().endsWith('/api/v1/contacts') && response.request().method() === 'POST'),
      addBtn.click(),
    ]);
    expect(create.status()).toBe(201);
    expect(create.request().postDataJSON()).toMatchObject({
      name: 'Anonim', status: 'Follow-Up', source: 'CRM', phone: expect.stringMatching(/^08\d{9}$/),
    });

    // Verifikasi row/kartu baru "Anonim" muncul di daftar input
    await expect(page.locator('input[value="Anonim"]').first()).toBeVisible({ timeout: 5000 });
  });

  test('5. Tombol Unduh CSV mengunduh data pelanggan dalam format CSV', async ({ page }) => {
    const exportBtn = page.locator('button:has-text("Unduh CSV")').first();
    await expect(exportBtn).toBeVisible();

    // Siapkan listener event download
    const [download] = await Promise.all([page.waitForEvent('download'), exportBtn.click()]);
    expect(download.suggestedFilename()).toMatch(/^Data_Pelanggan_.*\.csv$/);
    expect(await download.failure()).toBeNull();
    const stream = await download.createReadStream();
    const chunks = [];
    for await (const chunk of stream) chunks.push(chunk);
    const csv = Buffer.concat(chunks).toString('utf8');
    expect(csv).toContain('Nama Pelanggan,No. WhatsApp,Produk Diminati');
    expect(csv).toContain('Ummi Ruhama');
    expect(csv).toContain('Hamdiko Cikal Juliandi');
  });

  test('Layout CRM pada layar sempit mempertahankan semua filter dan empty state yang dapat dijangkau', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 480 });
    await page.route(/\/api\/v1\/contacts(?:\?.*)?$/, async (route) => {
      if (route.request().method() === 'GET') {
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
      } else {
        await route.fallback();
      }
    });
    await page.reload();

    const heading = page.getByRole('heading', { name: 'Pelanggan', exact: true });
    await expect(heading).toBeVisible();
    const headingBox = await heading.boundingBox();
    expect(headingBox?.width).toBeGreaterThan(0);

    for (const label of ['Semua', 'Hot Lead', 'Follow-Up', 'Survey', 'SLIK', 'Booking', 'Closing']) {
      const tab = page.getByRole('button', { name: label, exact: true });
      await expect(tab).toBeVisible();
      const box = await tab.boundingBox();
      expect(box?.x).toBeGreaterThanOrEqual(0);
      expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(320);
    }

    const emptyState = page.getByRole('heading', { name: 'Belum Ada Data Pelanggan' });
    await expect(emptyState).toBeVisible();
    const addFirst = page.getByRole('button', { name: 'Tambah Pelanggan Pertama' });
    const emptyPanelShowsCta = await addFirst.evaluate((button) => {
      const panel = button.closest('.overflow-auto');
      if (!panel) return false;
      const panelBox = panel.getBoundingClientRect();
      const buttonBox = button.getBoundingClientRect();
      return buttonBox.top >= panelBox.top && buttonBox.bottom <= panelBox.bottom;
    });
    expect(emptyPanelShowsCta).toBe(true);
    await addFirst.scrollIntoViewIfNeeded();
    await expect(addFirst).toBeInViewport();
  });

  test('Paginasi dan filter lokal hanya memuat daftar kontak sekali', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    let listRequests = 0;
    const contacts = Array.from({ length: 51 }, (_, index) => ({
      id: `crm-page-${index + 1}`,
      name: `Pelanggan ${String(index + 1).padStart(2, '0')}`,
      phone: `08120000${String(index + 1).padStart(4, '0')}`,
      status: index === 50 ? 'Survey' : 'Follow-Up',
      notes: '',
      metadata: {},
      createdAt: '2026-10-01T08:30:00Z',
      updatedAt: '2026-10-15T10:00:00Z',
    }));
    await page.route(/\/api\/v1\/contacts(\?.*)?$/, async (route) => {
      if (route.request().method() === 'GET') {
        listRequests += 1;
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(contacts) });
      } else {
        await route.fallback();
      }
    });
    await page.reload();

    await expect(page.getByRole('heading', { name: 'Pelanggan', exact: true })).toBeVisible({ timeout: 10000 });
    const guideTitle = page.getByText('Buku Kontak & Lead Pelanggan', { exact: true });
    await expect(guideTitle).toBeVisible();
    const guideHeight = await guideTitle.evaluate((element) => element.closest('[data-slot="card"]')?.getBoundingClientRect().height ?? 0);
    expect(guideHeight).toBeGreaterThan(60);
    const search = page.getByRole('textbox', { name: 'Cari pelanggan' });
    await expect(page.locator('input[value="Pelanggan 01"]:visible').first()).toBeVisible();
    const nameField = page.getByRole('textbox', { name: 'Nama pelanggan Pelanggan 01' });
    const nameBox = await nameField.boundingBox();
    expect(nameBox?.height).toBeGreaterThanOrEqual(44);
    expect(await nameField.evaluate((field) => getComputedStyle(field).fontSize)).toBe('16px');
    const chatAction = page.getByRole('button', { name: 'Buka percakapan WhatsApp Pelanggan 01' });
    const chatBox = await chatAction.boundingBox();
    expect(chatBox?.width).toBeGreaterThanOrEqual(44);
    expect(chatBox?.height).toBeGreaterThanOrEqual(44);
    const propertySelect = page.getByRole('combobox', { name: 'Produk Diminati' }).first();
    const propertyBox = await propertySelect.boundingBox();
    expect(propertyBox?.height).toBeGreaterThanOrEqual(44);
    await search.fill('Pelanggan 51');
    await expect(page.locator('input[value="Pelanggan 51"]:visible').first()).toBeVisible();
    expect(listRequests).toBe(1);

    await search.fill('');
    await expect(page.getByText('51 data pelanggan terdaftar')).toBeVisible();
    await page.getByRole('button', { name: 'Berikutnya' }).click();
    await expect(page.getByText('Halaman 2 dari 2')).toBeVisible();
    await expect(page.locator('input[value="Pelanggan 51"]:visible').first()).toBeVisible();
    expect(listRequests).toBe(1);
  });

  test('Kegagalan menghapus kontak tidak disamarkan sebagai kegagalan memuat daftar', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await page.route(/\/api\/v1\/contacts\/crm-1$/, async (route) => {
      if (route.request().method() === 'DELETE') {
        await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ message: 'Delete failed' }) });
      } else {
        await route.fallback();
      }
    });

    const contactName = page.getByRole('textbox', { name: 'Nama pelanggan Ummi Ruhama' });
    await expect(contactName).toBeVisible();
    await page.getByRole('button', { name: 'Hapus Ummi Ruhama' }).click();
    await page.getByRole('button', { name: 'Ya, Hapus' }).click();

    await expect(page.getByRole('alert').filter({ hasText: 'Perubahan pelanggan gagal disimpan' })).toBeVisible();
    await expect(page.getByRole('alert').filter({ hasText: 'Data pelanggan gagal dimuat' })).toHaveCount(0);
    await expect(contactName).toBeVisible();
  });

  test('6. Tidak membocorkan katalog produk tenant demo lain ke tenant tanpa katalog sendiri', async ({ page }) => {
    // Tenant ini (preset "Demo Manajer") tidak punya availability groups sendiri
    // (dimock kosong di beforeEach) -- dropdown "Produk Diminati" wajib kosong,
    // bukan menampilkan katalog hardcode tenant demo properti lain.
    await expect(page.locator('input[value="Ummi Ruhama"]').first()).toBeVisible({ timeout: 10000 });

    const addBtn = page.locator('button:has-text("Tambah Pelanggan")').first();
    await addBtn.click();
    await expect(page.locator('input[value="Anonim"]').first()).toBeVisible({ timeout: 5000 });

    const newRow = page
      .locator('table tbody tr')
      .filter({ has: page.locator('input[value="Anonim"]') })
      .first();
    const productSelectTrigger = newRow.locator('td').nth(3).locator('[role="combobox"]');
    await productSelectTrigger.click();

    const leakedNames = ['Griya Amanah 2', 'Zafi Residence', 'Kahyana Residence'];
    for (const name of leakedNames) {
      await expect(page.locator(`[role="option"]:has-text("${name}")`)).toHaveCount(0);
    }
  });
});
