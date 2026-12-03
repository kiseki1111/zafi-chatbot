import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../core/prisma/prisma.service';
import axios from 'axios';

interface TenantHrisConfig {
  baseUrl: string;
  integrationUrl: string;
  apiKey: string;
}

interface ConsoleHrisAccessResponse {
  allowed: boolean;
  hrisUrl: string | null;
  secret: string | null;
  message: string | null;
}

/** Cache resolusi per-tenant sebentar saja -- cukup untuk menghindari memanggil Console di setiap
 * request, tapi tidak lama (akses dicabut/diaktifkan di Console harus terasa cepat). */
const TENANT_HRIS_CACHE_MS = 60_000;
const CONSOLE_TIMEOUT_MS = 10_000;
const HRIS_TIMEOUT_MS = 8_000;

const NOT_CONFIGURED = { success: false, message: 'Integrasi HRIS belum dikonfigurasi untuk perusahaan ini.' };
const CONSOLE_UNREACHABLE = {
  success: false,
  unreachable: true,
  message: 'Koneksi ke ZAF Console sedang bermasalah atau timeout. Silakan coba lagi sebentar.',
};

type TenantResolveOutcome =
  | { ok: true; config: TenantHrisConfig }
  | { ok: false; reason: 'NOT_CONFIGURED' | 'CONSOLE_UNREACHABLE' };

@Injectable()
export class HrisService {
  private readonly logger = new Logger(HrisService.name);
  private readonly tenantConfigCache = new Map<
    string,
    { outcome: TenantResolveOutcome; expiresAt: number }
  >();

  constructor(
    private readonly configService: ConfigService,
    private readonly prisma: PrismaService,
  ) {}

  /**
   * Alamat server HRIS + kunci integrasi KHUSUS tenant ini, ditanyakan ke ZAF Console (yang tahu
   * Tenant.consoleCustomerId -> Customer.hrisUrl lewat SSO) -- bukan config global, supaya tenant
   * chatbot A tidak pernah bisa melihat data HRIS tenant B. Error jaringan/timeout tidak di-cache
   * supaya pesan berikutnya langsung bisa pulih tanpa menunggu 60 detik.
   */
  private async resolveTenantOutcome(tenantId: string | null): Promise<TenantResolveOutcome> {
    if (!tenantId) {
      return { ok: false, reason: 'NOT_CONFIGURED' };
    }
    const cached = this.tenantConfigCache.get(tenantId);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.outcome;
    }

    const outcome = await this.fetchTenantConfig(tenantId);
    // ponytail: jangan cache CONSOLE_UNREACHABLE sebagai null 60 detik — bikin blip sesaat jadi error palsu berkepanjangan
    if (outcome.ok || outcome.reason === 'NOT_CONFIGURED') {
      this.tenantConfigCache.set(tenantId, { outcome, expiresAt: Date.now() + TENANT_HRIS_CACHE_MS });
    }
    return outcome;
  }

  private errorReply(outcome: Extract<TenantResolveOutcome, { ok: false }>) {
    return outcome.reason === 'CONSOLE_UNREACHABLE' ? CONSOLE_UNREACHABLE : NOT_CONFIGURED;
  }

  private async fetchTenantConfig(tenantId: string): Promise<TenantResolveOutcome> {
    const devBypass = this.devBypassConfig(tenantId);
    if (devBypass) {
      return { ok: true, config: devBypass };
    }

    const tenant = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { consoleCustomerId: true },
    });
    if (!tenant?.consoleCustomerId) {
      this.logger.warn(`[HrisService] Resolusi dilewati: tenant=${tenantId} belum punya consoleCustomerId.`);
      return { ok: false, reason: 'NOT_CONFIGURED' };
    }

    const ssoKey = this.configService.get<string>('CONSOLE_SSO_KEY');
    if (!ssoKey) {
      this.logger.warn(`[HrisService] Resolusi dilewati: CONSOLE_SSO_KEY belum diset (tenant=${tenantId}).`);
      return { ok: false, reason: 'NOT_CONFIGURED' };
    }
    const consoleApiUrl = (
      this.configService.get<string>('CONSOLE_API_URL') || 'http://localhost:17342'
    ).replace(/\/$/, '');
    const targetUrl = `${consoleApiUrl}/api/integration/v1/sso/hris-access/${tenant.consoleCustomerId}`;

    for (let attempt = 1; attempt <= 2; attempt++) {
      const startedAt = Date.now();
      try {
        const res = await axios.get<ConsoleHrisAccessResponse>(targetUrl, {
          timeout: CONSOLE_TIMEOUT_MS,
          headers: { Authorization: `Bearer ${ssoKey}` },
        });
        const latencyMs = Date.now() - startedAt;
        const data = res.data;
        if (!data?.allowed || !data.hrisUrl || !data.secret) {
          this.logger.warn(
            `[HrisService] Console menolak akses HRIS tenant=${tenantId} customerId=${tenant.consoleCustomerId} status=${res?.status ?? 200} allowed=${Boolean(data?.allowed)} msg="${data?.message || '-'}" (${latencyMs}ms)`,
          );
          return { ok: false, reason: 'NOT_CONFIGURED' };
        }
        const baseUrl = data.hrisUrl.replace(/\/$/, '');
        this.logger.log(
          `[HrisService] Resolusi Console OK tenant=${tenantId} customerId=${tenant.consoleCustomerId} hrisUrl=${baseUrl} attempt=${attempt} (${latencyMs}ms)`,
        );
        return {
          ok: true,
          config: {
            baseUrl: `${baseUrl}/api/assistant`,
            integrationUrl: `${baseUrl}/api/integration/v1/assistant`,
            apiKey: data.secret,
          },
        };
      } catch (err: any) {
        const latencyMs = Date.now() - startedAt;
        const status = err?.response?.status;
        const transient = !status || status >= 500;
        this.logger.warn(
          `[HrisService] Resolusi Console gagal tenant=${tenantId} customerId=${tenant.consoleCustomerId} url=${targetUrl} attempt=${attempt}/2 status=${status ?? 'none'} code=${err?.code || 'none'} err="${err?.message}" (${latencyMs}ms)`,
        );
        if (attempt === 1 && transient) {
          continue;
        }
        return { ok: false, reason: 'CONSOLE_UNREACHABLE' };
      }
    }

    return { ok: false, reason: 'CONSOLE_UNREACHABLE' };
  }

  /**
   * ponytail: jalan pintas SATU tenant saja untuk masa testing -- kantor yang belum punya akun
   * Console (belum bisa ditautkan lewat SSO) tetap bisa diuji lewat HRIS_API_URL/HRIS_API_KEY
   * langsung, tanpa menyentuh tenant lain mana pun (HRIS_DEV_BYPASS_TENANT_ID harus cocok PERSIS
   * dengan tenant yang login). Hapus tiga env ini begitu tenant itu ditautkan sungguhan lewat
   * Console (lihat docs SSO-HRIS-SPEC / hris-access) -- jangan biarkan aktif di production umum.
   */
  private devBypassConfig(tenantId: string): TenantHrisConfig | null {
    const bypassTenantId = this.configService.get<string>('HRIS_DEV_BYPASS_TENANT_ID')?.trim();
    if (!bypassTenantId || bypassTenantId !== tenantId) {
      return null;
    }
    const rawUrl = this.configService.get<string>('HRIS_API_URL')?.trim();
    const apiKey = this.configService.get<string>('HRIS_API_KEY')?.trim();
    if (!rawUrl || !apiKey) {
      return null;
    }
    const baseUrl = rawUrl.replace(/\/$/, '');
    this.logger.warn(
      `[HrisService] DEV BYPASS aktif untuk tenant ${tenantId} -- memakai HRIS_API_URL langsung, bukan resolusi SSO Console.`,
    );
    return {
      baseUrl: `${baseUrl}/api/assistant`,
      integrationUrl: `${baseUrl}/api/integration/v1/assistant`,
      apiKey,
    };
  }

  private headers(apiKey: string) {
    return {
      Accept: 'application/json',
      'X-Assistant-Key': apiKey,
      Authorization: `Bearer ${apiKey}`,
    };
  }

  private async getFromHris(
    tenantId: string | null,
    useIntegrationUrl: boolean,
    path: string,
    params?: Record<string, any>,
    extraOnError?: Record<string, any>,
    flagUnreachable = false,
  ) {
    const outcome = await this.resolveTenantOutcome(tenantId);
    if (!outcome.ok) {
      return { ...this.errorReply(outcome), ...extraOnError };
    }
    const base = useIntegrationUrl ? outcome.config.integrationUrl : outcome.config.baseUrl;
    const url = `${base}${path}`;
    const startedAt = Date.now();
    try {
      const res = await axios.get(url, {
        ...(params ? { params } : {}),
        headers: this.headers(outcome.config.apiKey),
        timeout: HRIS_TIMEOUT_MS,
      });
      const latencyMs = Date.now() - startedAt;
      this.logger.log(
        `[HrisService] HRIS GET ${url} tenant=${tenantId} status=${res?.status ?? 200} ok=${res.data?.success !== false} (${latencyMs}ms)`,
      );
      return res.data;
    } catch (err: any) {
      const latencyMs = Date.now() - startedAt;
      const status = err?.response?.status;
      const unreachable = flagUnreachable && (!status || status >= 500);
      this.logger.warn(
        `[HrisService] HRIS GET gagal ${url} tenant=${tenantId} status=${status ?? 'none'} code=${err?.code || 'none'} err="${err.response?.data?.message || err.message}" (${latencyMs}ms)`,
      );
      return {
        success: false,
        ...(status === 409 ? { conflict: true } : {}),
        ...(unreachable ? { unreachable: true } : {}),
        ...extraOnError,
        message: err.response?.data?.message || err.message,
      };
    }
  }

  async getHealth(tenantId: string | null) {
    const outcome = await this.resolveTenantOutcome(tenantId);
    if (!outcome.ok) {
      if (outcome.reason === 'CONSOLE_UNREACHABLE') {
        return {
          success: false,
          status: 'OFFLINE',
          system: 'ZAF Console (tidak terjangkau)',
          totalKaryawanAktif: 0,
          latencyMs: 0,
        };
      }
      return { success: false, status: 'DISABLED', system: 'HRIS (belum dikonfigurasi)', totalKaryawanAktif: 0, latencyMs: 0 };
    }
    const { config } = outcome;
    const start = Date.now();
    try {
      const res = await axios.get(`${config.baseUrl}/health`, {
        headers: this.headers(config.apiKey),
        timeout: HRIS_TIMEOUT_MS,
      });
      const latencyMs = Date.now() - start;
      return {
        success: true,
        status: res.data?.status || 'CONNECTED',
        system: res.data?.system || 'HRIS Laravel 10',
        totalKaryawanAktif: res.data?.total_karyawan_aktif ?? 0,
        latencyMs,
      };
    } catch (err) {
      const latencyMs = Date.now() - start;
      this.logger.warn(`Failed to connect to HRIS: ${err.message}`);
      return {
        success: false,
        status: 'OFFLINE',
        system: 'HRIS Laravel 10 (Not reachable)',
        totalKaryawanAktif: 0,
        latencyMs,
        error: err.message,
      };
    }
  }

  getEmployeesList(tenantId: string | null, page?: number, perPage?: number) {
    const params =
      page || perPage
        ? { ...(page ? { page } : {}), ...(perPage ? { per_page: perPage } : {}) }
        : undefined;
    return this.getFromHris(tenantId, false, '/karyawan/list', params, { data: [] });
  }

  lookupKaryawan(tenantId: string | null, phone?: string, nik?: string) {
    return this.getFromHris(tenantId, false, '/karyawan/lookup', { phone, nik }, undefined, true);
  }

  getCutiBalance(tenantId: string | null, nik: string) {
    return this.getFromHris(
      tenantId,
      false,
      `/karyawan/${encodeURIComponent(nik)}/cuti`,
    );
  }

  getPresensiSummary(tenantId: string | null, nik: string) {
    return this.getFromHris(
      tenantId,
      false,
      `/karyawan/${encodeURIComponent(nik)}/presensi`,
    );
  }

  getSlipGaji(tenantId: string | null, nik: string) {
    return this.getFromHris(
      tenantId,
      false,
      `/karyawan/${encodeURIComponent(nik)}/slip-gaji`,
    );
  }

  private async includePersonalNames(tenantId: string | null): Promise<boolean> {
    if (!tenantId || typeof this.prisma?.tenant?.findUnique !== 'function') {
      return false;
    }
    const tenant = await this.prisma.tenant
      .findUnique({ where: { id: tenantId }, select: { metadata: true } })
      .catch(() => null);
    const meta = (tenant?.metadata as Record<string, any> | null) || null;
    return meta?.assistantPersonalData === true;
  }

  // ponytail: endpoints integrasi konsol / hub HRD (daily, monthly, requests, employees)
  async getDailyAttendance(tenantId: string | null, date?: string) {
    const names = await this.includePersonalNames(tenantId);
    const params: Record<string, any> = {};
    if (date) params.date = date;
    if (names) params.names = '1';
    return this.getFromHris(tenantId, true, '/attendance/daily', params);
  }

  async getPendingRequests(tenantId: string | null) {
    const names = await this.includePersonalNames(tenantId);
    return this.getFromHris(tenantId, true, '/requests', names ? { names: '1' } : undefined);
  }

  /** Log audit platform ZAF (bukan data HRIS pelanggan) -- dijaga superadmin-only di controller. */
  async getRecentAuditLogs() {
    try {
      const logs = await this.prisma.auditLog.findMany({
        take: 50,
        orderBy: { createdAt: 'desc' },
        include: { user: true },
      });
      return { success: true, data: logs };
    } catch (err) {
      return { success: false, data: [], message: err.message };
    }
  }

  async getEmployeesSummary(tenantId: string | null) {
    const names = await this.includePersonalNames(tenantId);
    return this.getFromHris(tenantId, true, '/employees', names ? { names: '1' } : undefined);
  }
}
