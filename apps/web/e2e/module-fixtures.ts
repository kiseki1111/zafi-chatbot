import type { Page } from '@playwright/test';

export async function mockModuleApi(page: Page) {
  // Register before per-spec routes so those routes take precedence.
  await page.route('**/api/v1/**', async (route) => {
    const { pathname } = new URL(route.request().url());
    if (route.request().method() === 'GET') {
      if (/^\/api\/v1\/tenant\/[^/]+\/dashboard$/.test(pathname)) {
        await route.fulfill({ json: {
          data: { tenant: { name: 'Toko Tes', isOnboarded: true, metadata: {} } },
        } });
        return;
      }
      if ([
        '/api/v1/contacts', '/api/v1/contacts/hot-leads', '/api/v1/waha/instances',
        '/api/v1/waha/instances/db', '/api/v1/knowledge', '/api/v1/availability/groups',
      ].includes(pathname)) {
        await route.fulfill({ json: { data: [] } });
        return;
      }
      if (pathname === '/api/v1/search/stream') {
        await route.fulfill({
          contentType: 'text/event-stream',
          body: 'data: {"category":"__done__","items":[]}\n\n',
        });
        return;
      }
    }
    // Prevent UI tests from sending unmocked reads or mutations to a local backend.
    await route.abort('blockedbyclient');
  });
}
