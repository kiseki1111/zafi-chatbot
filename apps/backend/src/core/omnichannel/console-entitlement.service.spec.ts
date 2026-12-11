import { ConfigService } from '@nestjs/config';
import axios from 'axios';
import { ConsoleEntitlementService } from './console-entitlement.service';

jest.mock('axios');

describe('ConsoleEntitlementService', () => {
  const env: Record<string, string | undefined> = {
    CONSOLE_SSO_KEY: 's'.repeat(40),
    CONSOLE_API_URL: 'https://console.example.test/',
  };
  const validKey = 's'.repeat(40);
  let service: ConsoleEntitlementService;

  beforeEach(() => {
    env.CONSOLE_SSO_KEY = validKey;
    env.CONSOLE_API_URL = 'https://console.example.test/';
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-12-05T12:00:00.000Z'));
    jest.resetAllMocks();
    service = new ConsoleEntitlementService({
      get: (key: string) => env[key],
    } as unknown as ConfigService);
  });

  afterEach(() => jest.useRealTimers());

  it('fetches the SSO entitlement with the configured key and validates the response', async () => {
    (axios.get as jest.Mock).mockResolvedValueOnce({
      data: {
        allowed: true,
        limits: {
          aiResponsesPerMonth: 1000,
          activeContactsPerMonth: 300,
          extra: 'ignored',
        },
      },
    });

    await expect(service.chatbotEntitlement('customer/1')).resolves.toEqual({
      allowed: true,
      limits: { aiResponsesPerMonth: 1000, activeContactsPerMonth: 300 },
    });
    expect(axios.get).toHaveBeenCalledWith(
      'https://console.example.test/api/integration/v1/sso/chatbot-entitlement/customer%2F1',
      {
        timeout: 3000,
        headers: { Authorization: `Bearer ${env.CONSOLE_SSO_KEY}` },
      },
    );
  });

  it('checks Console account status for the same customer without caching it', async () => {
    (axios.post as jest.Mock)
      .mockResolvedValueOnce({ data: { active: true } })
      .mockResolvedValueOnce({ data: { active: false } });

    await expect(
      service.chatbotAccountActive('cust-1', ' User@Example.Test '),
    ).resolves.toBe(true);
    await expect(
      service.chatbotAccountActive('cust-1', 'user@example.test'),
    ).resolves.toBe(false);
    expect(axios.post).toHaveBeenNthCalledWith(
      1,
      'https://console.example.test/api/integration/v1/sso/account-status',
      { customerId: 'cust-1', email: 'user@example.test' },
      {
        timeout: 3000,
        headers: { Authorization: `Bearer ${env.CONSOLE_SSO_KEY}` },
      },
    );
    expect(axios.post).toHaveBeenCalledTimes(2);
  });

  it.each([undefined, {}, { active: 'true' }])(
    'fails closed on malformed Console account status %j',
    async (data) => {
      (axios.post as jest.Mock).mockResolvedValueOnce({ data });
      await expect(
        service.chatbotAccountActive('cust-1', 'user@example.test'),
      ).resolves.toBeNull();
    },
  );

  it('fails closed when Console account status cannot be reached', async () => {
    (axios.post as jest.Mock).mockRejectedValueOnce(new Error('timeout'));
    await expect(
      service.chatbotAccountActive('cust-1', 'user@example.test'),
    ).resolves.toBeNull();
  });

  it('reuses the latest Console response for 30 seconds, then refreshes it', async () => {
    (axios.get as jest.Mock)
      .mockResolvedValueOnce({
        data: {
          allowed: true,
          limits: { aiResponsesPerMonth: 1000, activeContactsPerMonth: 300 },
        },
      })
      .mockResolvedValueOnce({ data: { allowed: false, limits: {} } });

    await service.chatbotEntitlement('cust-1');
    await service.chatbotEntitlement('cust-1');
    expect(axios.get).toHaveBeenCalledTimes(1);

    jest.advanceTimersByTime(30_001);
    await expect(service.chatbotEntitlement('cust-1')).resolves.toEqual({
      allowed: false,
      limits: {},
    });
    expect(axios.get).toHaveBeenCalledTimes(2);
  });

  it('does not call Console or allow access without a valid SSO key', async () => {
    env.CONSOLE_SSO_KEY = 'short';

    await expect(service.chatbotEntitlement('cust-1')).resolves.toBeNull();
    expect(axios.get).not.toHaveBeenCalled();
  });

  it('fails closed when Console request fails', async () => {
    (axios.get as jest.Mock).mockRejectedValueOnce(new Error('timeout'));

    await expect(service.chatbotEntitlement('cust-1')).resolves.toBeNull();
  });

  it.each([
    ['response has no allowed flag', { limits: {} }],
    ['response has invalid limits', { allowed: true, limits: [] }],
    [
      'response omits a required quota',
      { allowed: true, limits: { aiResponsesPerMonth: 1000 } },
    ],
    [
      'response has a malformed quota',
      {
        allowed: true,
        limits: {
          aiResponsesPerMonth: '1000',
          activeContactsPerMonth: 300,
        },
      },
    ],
    [
      'response has a negative quota',
      {
        allowed: true,
        limits: {
          aiResponsesPerMonth: -1,
          activeContactsPerMonth: 300,
        },
      },
    ],
  ])('fails closed when %s', async (_reason, data) => {
    (axios.get as jest.Mock).mockResolvedValueOnce({ data });

    await expect(service.chatbotEntitlement('cust-1')).resolves.toBeNull();
  });

  it('deduplicates simultaneous entitlement lookups for the same customer', async () => {
    let resolveRequest!: (value: unknown) => void;
    (axios.get as jest.Mock).mockReturnValueOnce(
      new Promise((resolve) => {
        resolveRequest = resolve;
      }),
    );

    const first = service.chatbotEntitlement('cust-1');
    const second = service.chatbotEntitlement('cust-1');
    resolveRequest({
      data: {
        allowed: true,
        limits: { aiResponsesPerMonth: 1000, activeContactsPerMonth: 300 },
      },
    });

    await expect(Promise.all([first, second])).resolves.toEqual([
      {
        allowed: true,
        limits: { aiResponsesPerMonth: 1000, activeContactsPerMonth: 300 },
      },
      {
        allowed: true,
        limits: { aiResponsesPerMonth: 1000, activeContactsPerMonth: 300 },
      },
    ]);
    expect(axios.get).toHaveBeenCalledTimes(1);
  });
});
