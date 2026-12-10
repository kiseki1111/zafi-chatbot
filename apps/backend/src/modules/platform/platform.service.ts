import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../core/prisma/prisma.service';
import { AgentSharedService } from '../../core/agent-shared/agent-shared.service';

const QUOTA_OVERVIEW_CONCURRENCY = 4;

// Ponytail: Satu model generik key-value PlatformConfig untuk pricing & ai_config.
// Upgrade ke model terpisah kalau butuh query relasional / audit per-field.
@Injectable()
export class PlatformService {
  private readonly logger = new Logger(PlatformService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly agentSharedService: AgentSharedService,
  ) {}

  async getOpenRouterStats() {
    return this.agentSharedService.getOpenRouterAccountStats();
  }

  async getOpenRouterGeneration(id: string) {
    return this.agentSharedService.getOpenRouterGeneration(id);
  }

  async getConfig(key: string) {
    const row = await this.prisma.platformConfig.findUnique({
      where: { key },
    });
    return row?.value ?? null;
  }

  async getPricingPlans() {
    const config = await this.getConfig('pricing');
    if (Array.isArray(config) && config.length > 0) {
      return config;
    }
    return null;
  }

  async setConfig(key: string, value: any) {
    return this.prisma.platformConfig.upsert({
      where: { key },
      update: { value },
      create: { key, value },
    });
  }

  async getStats() {
    const [tenants, instances, instancesDb, webhookLogs, messages, contacts] =
      await Promise.all([
        this.prisma.tenant.count(),
        this.prisma.whatsappInstance.groupBy({
          by: ['status'],
          _count: { status: true },
        }),
        this.prisma.whatsappInstance.count(),
        this.prisma.webhookLog.count(),
        this.prisma.message.count(),
        this.prisma.contact.count(),
      ]);

    // MAU & AI-response per tenant: jumlah message + aiSession pakai
    const aiMessages = await this.prisma.aiMessage.count().catch(() => 0);

    return {
      totalClients: tenants,
      totalInstances: instancesDb,
      activeInstances: instances
        .filter((i) => i.status === 'WORKING' || i.status === 'CONNECTED')
        .reduce((acc, i) => acc + i._count.status, 0),
      totalMessages: messages,
      totalContacts: contacts,
      totalWebhookLogs: webhookLogs,
      totalAiMessages: aiMessages,
      instancesByStatus: instances,
    };
  }

  private async buildTenantQuotaOverview(t: {
    id: string;
    name: string;
    metadata: any;
    _count: { whatsappInstances: number };
  }) {
    const meta = (t.metadata as any) || {};
    const maxMau = meta.maxMau ?? 0;
    const maxAi = meta.maxAiResponses ?? 0;

    // Jalankan kedua query metrik per tenant agar satu kegagalan tidak menutup metrik lainnya
    // dan tidak pernah disulap menjadi angka 0 palsu.
    const [mauResult, aiResult] = await Promise.allSettled([
      this.prisma.contact.count({
        where: {
          conversations: {
            some: {
              whatsappInstance: { tenantId: t.id },
            },
          },
        },
      }),
      this.prisma.message.count({
        where: {
          senderType: 'bot',
          conversation: {
            whatsappInstance: { tenantId: t.id },
          },
        },
      }),
    ]);

    const mauError = mauResult.status === 'rejected';
    const aiError = aiResult.status === 'rejected';

    if (mauError) {
      this.logger.error(
        `Gagal menghitung MAU tenant=${t.id}: ${mauResult.reason?.message || mauResult.reason}`,
      );
    }
    if (aiError) {
      this.logger.error(
        `Gagal menghitung AI response tenant=${t.id}: ${aiResult.reason?.message || aiResult.reason}`,
      );
    }

    const mauUsed = mauError ? null : mauResult.value;
    const aiUsed = aiError ? null : aiResult.value;
    const mauPercent =
      mauUsed === null ? null : maxMau ? Math.round((mauUsed / maxMau) * 100) : 0;
    const aiPercent =
      aiUsed === null ? null : maxAi ? Math.round((aiUsed / maxAi) * 100) : 0;

    const storedTokens = Number(meta.totalTokensUsed);
    const hasStoredTokens =
      meta.totalTokensUsed !== undefined &&
      meta.totalTokensUsed !== null &&
      Number.isFinite(storedTokens) &&
      storedTokens > 0;
    const tokensUsed = hasStoredTokens
      ? storedTokens
      : aiUsed !== null
        ? Math.round(aiUsed * 1700)
        : null;
    const estimatedCostIdr =
      tokensUsed !== null ? Math.round((tokensUsed / 1000) * 2.56) : null;

    return {
      id: t.id,
      name: t.name,
      plan: meta.plan ?? null,
      planName: meta.planName ?? (meta.plan ? meta.plan : 'Belum Ada Paket'),
      maxMau,
      maxAiResponses: maxAi,
      mauUsed,
      aiUsed,
      mauPercent,
      aiPercent,
      mauError,
      aiError,
      usageUnavailable: mauError || aiError,
      usageStatus:
        mauError && aiError
          ? 'unavailable'
          : mauError || aiError
            ? 'partial'
            : 'ok',
      tokensUsed,
      estimatedCostIdr,
      instances: t._count.whatsappInstances,
    };
  }

  async getQuotaOverview() {
    // Semua klien + berapa sisa kuota MAU/AI
    const tenants = await this.prisma.tenant.findMany({
      select: {
        id: true,
        name: true,
        createdAt: true,
        metadata: true,
        _count: { select: { whatsappInstances: true } },
      },
    });

    if (tenants.length === 0) {
      return [];
    }

    const results = new Array<
      Awaited<ReturnType<PlatformService['buildTenantQuotaOverview']>>
    >(tenants.length);
    let nextIndex = 0;
    const workerCount = Math.min(QUOTA_OVERVIEW_CONCURRENCY, tenants.length);

    const runWorker = async () => {
      while (nextIndex < tenants.length) {
        const currentIndex = nextIndex++;
        results[currentIndex] = await this.buildTenantQuotaOverview(
          tenants[currentIndex],
        );
      }
    };

    await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
    return results;
  }

  async webhookLogs(limit = 200) {
    return this.prisma.webhookLog.findMany({
      orderBy: { createdAt: 'desc' },
      take: limit,
    });
  }
}
