import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import axios from 'axios';

export interface ChatbotEntitlement {
  allowed: boolean;
  limits: Record<string, number | boolean>;
}

@Injectable()
export class ConsoleEntitlementService {
  private readonly cache = new Map<
    string,
    { expiresAt: number; value: ChatbotEntitlement }
  >();
  private readonly pending = new Map<
    string,
    Promise<ChatbotEntitlement | null>
  >();

  constructor(private readonly config: ConfigService) {}

  async chatbotAccountActive(
    customerId: string,
    email: string,
  ): Promise<boolean | null> {
    if (!customerId || !email) return null;
    const key = this.config.get<string>('CONSOLE_SSO_KEY')?.trim() ?? '';
    if (key.length < 32) return null;
    const baseUrl = (
      this.config.get<string>('CONSOLE_API_URL') || 'http://localhost:17342'
    ).replace(/\/$/, '');
    try {
      const response = await axios.post<unknown>(
        `${baseUrl}/api/integration/v1/sso/account-status`,
        { customerId, email: email.trim().toLowerCase() },
        { timeout: 3000, headers: { Authorization: `Bearer ${key}` } },
      );
      const body = response.data as Record<string, unknown> | null;
      return body && typeof body.active === 'boolean' ? body.active : null;
    } catch {
      return null;
    }
  }

  async chatbotEntitlement(
    customerId: string,
  ): Promise<ChatbotEntitlement | null> {
    if (!customerId) return null;
    const cached = this.cache.get(customerId);
    if (cached && cached.expiresAt > Date.now()) return cached.value;

    let request = this.pending.get(customerId);
    if (!request) {
      request = this.fetchEntitlement(customerId);
      this.pending.set(customerId, request);
    }
    try {
      const result = await request;
      if (result) {
        // shortcut: Console changes may take up to 30 seconds to affect routing; lower this TTL if faster revocation is required.
        this.cache.set(customerId, {
          value: result,
          expiresAt: Date.now() + 30_000,
        });
      }
      return result;
    } finally {
      if (this.pending.get(customerId) === request)
        this.pending.delete(customerId);
    }
  }

  private async fetchEntitlement(
    customerId: string,
  ): Promise<ChatbotEntitlement | null> {
    const key = this.config.get<string>('CONSOLE_SSO_KEY')?.trim() ?? '';
    if (key.length < 32) return null;
    const baseUrl = (
      this.config.get<string>('CONSOLE_API_URL') || 'http://localhost:17342'
    ).replace(/\/$/, '');
    try {
      const response = await axios.get<unknown>(
        `${baseUrl}/api/integration/v1/sso/chatbot-entitlement/${encodeURIComponent(customerId)}`,
        { timeout: 3000, headers: { Authorization: `Bearer ${key}` } },
      );
      const body = response.data as Record<string, unknown> | null;
      if (
        !body ||
        typeof body.allowed !== 'boolean' ||
        !body.limits ||
        typeof body.limits !== 'object' ||
        Array.isArray(body.limits)
      ) {
        return null;
      }
      const rawLimits = body.limits as Record<string, unknown>;
      if (
        body.allowed &&
        ['aiResponsesPerMonth', 'activeContactsPerMonth'].some(
          (key) =>
            typeof rawLimits[key] !== 'number' ||
            !Number.isInteger(rawLimits[key]) ||
            Number(rawLimits[key]) < 0,
        )
      ) {
        return null;
      }
      const limits = Object.fromEntries(
        Object.entries(rawLimits).filter(
          ([, value]) =>
            typeof value === 'number' || typeof value === 'boolean',
        ),
      ) as Record<string, number | boolean>;
      return { allowed: body.allowed, limits };
    } catch {
      return null;
    }
  }
}
