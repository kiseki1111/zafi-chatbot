import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import axios from 'axios';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../core/prisma/prisma.service';
import * as fs from 'fs';
import * as path from 'path';

@Injectable()
export class WahaService implements OnApplicationBootstrap {
  private readonly logger = new Logger(WahaService.name);
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private isAutoRestoring = false;
  // ponytail: endpoint /contacts/about rusak di WEBJS engine tertentu; cooldown agar tidak spam 500
  private contactAboutDisabledUntil = 0;
  private readonly reconcileChains = new Map<string, Promise<any>>();

  private formatSafeSendError(error: any): string {
    const rawStatus = error?.response?.status;
    const status =
      typeof rawStatus === 'number' && Number.isFinite(rawStatus)
        ? rawStatus
        : undefined;
    const rawCode = typeof error?.code === 'string' ? error.code.trim() : '';
    const code = /^[A-Z0-9_.-]{1,64}$/i.test(rawCode) ? rawCode : '';
    let responseLen = 0;
    if (error?.response?.data !== undefined) {
      try {
        responseLen =
          typeof error.response.data === 'string'
            ? error.response.data.length
            : JSON.stringify(error.response.data).length;
      } catch {
        responseLen = 0;
      }
    }
    const parts = [
      status !== undefined ? `status=${status}` : null,
      code ? `code=${code}` : null,
      responseLen > 0 ? `responseLen=${responseLen}` : null,
    ].filter(Boolean);
    return parts.join(' ') || 'unknown error';
  }

  constructor(
    private readonly configService: ConfigService,
    private readonly prisma: PrismaService,
  ) {
    let url =
      this.configService.get<string>('WAHA_API_URL') ||
      process.env.WAHA_API_URL ||
      'http://127.0.0.1:3000';
    if (url.includes('waha:3000') && process.platform === 'win32') {
      url = url.replace('waha:3000', '127.0.0.1:3000');
    }
    this.baseUrl = url.replace(/\/$/, '');
    const key =
      this.configService.get<string>('WAHA_API_KEY') ||
      this.configService.get<string>('WHATSAPP_API_KEY') ||
      process.env.WAHA_API_KEY ||
      process.env.WHATSAPP_API_KEY ||
      '';
    this.apiKey = key;
    this.logger.log(`[WAHA SERVICE] Initialized with baseUrl: ${this.baseUrl}`);
  }

  private getHeaders() {
    return {
      Accept: 'application/json',
      'X-Api-Key': this.apiKey,
    };
  }

  // Helper for random delay (3-7 seconds) to simulate human typing
  private async randomDelay(
    minMs: number = 3000,
    maxMs: number = 7000,
  ): Promise<void> {
    const delay = Math.floor(Math.random() * (maxMs - minMs + 1)) + minMs;
    this.logger.log(
      `Sleeping for ${delay}ms before sending message (Anti-Spam)...`,
    );
    return new Promise((resolve) => setTimeout(resolve, delay));
  }

  async onApplicationBootstrap() {
    // Sesi WAHA dikelola independen di container WAHA dengan persistent storage.
    // Tidak memicu startSession paksa saat boot agar tidak meng-overwrite sesi yang sudah berstatus WORKING.
  }

  // Adaptive delay based on WPM (Words Per Minute)
  private async adaptiveWpmDelay(
    text: string,
    wpm: number = 70,
  ): Promise<void> {
    if (process.env.NODE_ENV === 'test') {
      return;
    }
    // User requested a strict 3-4 seconds delay
    const finalDelay = Math.floor(Math.random() * (4000 - 3000 + 1)) + 3000;

    this.logger.debug(`Typing delay: sleeping for ${finalDelay}ms...`);
    return new Promise((resolve) => setTimeout(resolve, finalDelay));
  }

  // Sends the 'typing...' status to WA
  async sendTypingPresence(sessionName: string, chatId: string): Promise<void> {
    try {
      const targetChat = chatId.includes('@') ? chatId : `${chatId}@c.us`;
      await axios.post(
        `${this.baseUrl}/api/startTyping`,
        { session: sessionName, chatId: targetChat },
        { headers: this.getHeaders(), timeout: 5000 },
      );
    } catch (error) {
      this.logger.debug(
        `Could not send typing presence for ${sessionName}. Error: ${error.message}`,
      );
    }
  }

  // Stops typing presence
  async stopTypingPresence(sessionName: string, chatId: string): Promise<void> {
    try {
      const targetChat = chatId.includes('@') ? chatId : `${chatId}@c.us`;
      await axios.post(
        `${this.baseUrl}/api/stopTyping`,
        { session: sessionName, chatId: targetChat },
        { headers: this.getHeaders(), timeout: 5000 },
      );
    } catch (error) {
      this.logger.debug(
        `Could not stop typing presence for ${sessionName}. Error: ${error.message}`,
      );
    }
  }

  // Sends blue ticks / read receipt (sendSeen)
  async sendSeen(
    sessionName: string,
    chatId: string,
    messageId?: string,
  ): Promise<void> {
    try {
      const targetChat = chatId.includes('@') ? chatId : `${chatId}@c.us`;
      const payload: any = { session: sessionName, chatId: targetChat };
      if (messageId) payload.messageId = messageId;
      await axios.post(`${this.baseUrl}/api/sendSeen`, payload, {
        headers: this.getHeaders(),
        timeout: 5000,
      });
    } catch (error) {
      this.logger.debug(
        `Could not send seen receipt for ${sessionName}. Error: ${error.message}`,
      );
    }
  }

  // Memeriksa apakah suatu nomor telepon terdaftar di WhatsApp via WAHA
  async checkNumberExists(
    sessionName: string,
    phone: string,
  ): Promise<{ exists: boolean | null; checked?: boolean; reason?: string; message?: string; jid?: string; profileName?: string }> {
    try {
      const cleanPhone = (phone || '')
        .replace(/\D/g, '')
        .replace(/^0/, '62');
      if (!cleanPhone || cleanPhone.length < 8) {
        return { exists: false, checked: true, message: 'Nomor telepon terlalu pendek' };
      }

      const contactId = `${cleanPhone}@c.us`;

      // 1. Coba endpoint check-exists langsung ke WAHA (respons instan ~500ms)
      try {
        const res = await axios.get(`${this.baseUrl}/api/contacts/check-exists`, {
          params: { session: sessionName, phone: cleanPhone },
          headers: this.getHeaders(),
          timeout: 3000,
        });
        if (res.data && typeof res.data.numberExists === 'boolean') {
          return {
            exists: res.data.numberExists,
            checked: true,
            jid: res.data.chatId || contactId,
          };
        }
      } catch (err: any) {
        const status = err?.response?.status;
        if (status === 404 || status === 422 || err?.code === 'ECONNREFUSED') {
          return {
            exists: null,
            checked: false,
            reason: 'SESSION_NOT_READY',
            message: `Sesi WhatsApp (${sessionName}) belum terhubung atau tidak aktif untuk pengecekan nomor.`,
          };
        }
      }

      // 2. Fallback via /api/contacts info hanya jika check-exists gagal/unsupported
      const contactData = await this.getContact(sessionName, contactId);
      if (contactData && (contactData.id || contactData.name || contactData.pushname)) {
        return {
          exists: true,
          checked: true,
          jid: contactData.id || contactId,
          profileName: contactData.pushname || contactData.name,
        };
      }

      return {
        exists: null,
        checked: false,
        reason: 'WAHA_UNAVAILABLE',
        message: 'Tidak dapat memverifikasi nomor ke server WhatsApp saat ini.',
      };
    } catch {
      return {
        exists: null,
        checked: false,
        reason: 'WAHA_ERROR',
        message: 'Terjadi gangguan saat memeriksa nomor ke server WhatsApp.',
      };
    }
  }

  // Mengambil info kontak lengkap dari WAHA (resolve LID ke nomor asli)
  async getContact(sessionName: string, contactId: string): Promise<any> {
    try {
      const response = await axios.get(`${this.baseUrl}/api/contacts`, {
        params: { session: sessionName, contactId },
        headers: this.getHeaders(),
        timeout: 4000,
      });
      return response.data;
    } catch {
      return null;
    }
  }

  // Mengambil foto profil kontak dari WAHA
  async getContactProfilePicture(
    sessionName: string,
    contactPhone: string,
  ): Promise<string | null> {
    try {
      const cleanPhone = (contactPhone || '')
        .replace(/@(c\.us|s\.whatsapp\.net|lid|broadcast)$/i, '')
        .replace(/^\+/, '');
      if (!cleanPhone || cleanPhone.length < 5 || cleanPhone === '0')
        return null;

      const contactId = `${cleanPhone}@c.us`;
      const response = await axios.get(
        `${this.baseUrl}/api/contacts/profile-picture`,
        {
          params: { session: sessionName, contactId },
          headers: this.getHeaders(),
          timeout: 4000,
        },
      );
      return response.data?.url || response.data?.profilePicture || null;
    } catch {
      return null;
    }
  }

  // Mengambil status bio / about kontak dari WAHA
  async getContactAbout(
    sessionName: string,
    contactPhone: string,
  ): Promise<string | null> {
    if (Date.now() < this.contactAboutDisabledUntil) return null;
    try {
      const cleanPhone = (contactPhone || '')
        .replace(/@(c\.us|s\.whatsapp\.net|lid|broadcast)$/i, '')
        .replace(/^\+/, '');
      if (!cleanPhone || cleanPhone.length < 5 || cleanPhone === '0')
        return null;

      const contactId = `${cleanPhone}@c.us`;
      const response = await axios.get(`${this.baseUrl}/api/contacts/about`, {
        params: { session: sessionName, contactId },
        headers: this.getHeaders(),
        timeout: 4000,
      });
      return response.data?.about || response.data?.status || null;
    } catch {
      // fitur bio opsional; kalau WAHA menolak, jangan spam request yang sama tiap buka chat
      this.contactAboutDisabledUntil = Date.now() + 10 * 60 * 1000;
      return null;
    }
  }

  // Menolak panggilan masuk secara otomatis
  async rejectCall(sessionName: string, callId: string): Promise<any> {
    try {
      const response = await axios.post(
        `${this.baseUrl}/api/${sessionName}/calls/reject`,
        { callId },
        { headers: this.getHeaders(), timeout: 5000 },
      );
      return response.data;
    } catch (error) {
      this.logger.debug(`Could not reject call ${callId}: ${error.message}`);
      return null;
    }
  }

  private sessionWebhooks() {
    const configuredUrl =
      process.env.WEBHOOK_URL || this.configService.get<string>('WEBHOOK_URL');
    const internalUrl = 'http://backend:3030/api/v1/waha/webhook';
    const webhookPath = '/api/v1/waha/webhook';
    const trustedUrls = new Set([internalUrl]);
    if (configuredUrl?.trim()) {
      const url = new URL(configuredUrl.trim());
      url.pathname =
        url.pathname.replace(/\/$/, '').replace(/\/api\/(?:v1\/)?waha\/webhook$/, '') +
        webhookPath;
      url.hash = '';
      trustedUrls.add(url.toString());
    }

    const secret =
      process.env.WAHA_WEBHOOK_SECRET ||
      this.configService.get<string>('WAHA_WEBHOOK_SECRET');

    return Array.from(trustedUrls, (url) => ({
      url,
      events: [
        'message',
        'message.any',
        'session.status',
        'call.received',
        'presence.update',
      ],
      retries: { delaySeconds: 5, attempts: 3, policy: 'fixed' },
      ...(secret
        ? { customHeaders: [{ name: 'X-Webhook-Secret', value: secret }] }
        : {}),
    }));
  }

  private sessionWithoutConfig(data: any) {
    if (!data || typeof data !== 'object') return data;
    // WAHA includes webhook credentials in session configuration.
    const { config, ...session } = data;
    return session;
  }

  async startSession(
    sessionName: string,
    channelAccountId?: string,
    tenantId?: string,
  ): Promise<any> {
    try {
      const webhooks = this.sessionWebhooks();
      // Selalu upsert ke database agar sesi selalu tercatat
      // Verify tenantId exists if provided
      let validTenantId: string | undefined = tenantId;
      if (tenantId) {
        const tenant = await this.prisma.tenant
          .findUnique({ where: { id: tenantId } })
          .catch(() => null);
        if (!tenant) {
          this.logger.warn(
            `Tenant ${tenantId} not found, creating instance without tenant association`,
          );
          validTenantId = undefined;
        }
      }

      await this.prisma.whatsappInstance.upsert({
        where: { instanceName: sessionName },
        update: {
          ...(channelAccountId ? { channelAccountId } : {}),
          // ponytail: jangan set tenantId/channelAccountId ke null saat update tanpa nilai
          // (mis. restart), karena bisa melepas ikatan tenant dari sesi yang sudah valid.
          ...(validTenantId ? { tenantId: validTenantId } : {}),
        },
        create: {
          instanceName: sessionName,
          channelAccountId: channelAccountId || null,
          tenantId: validTenantId || null,
          status: 'STOPPED',
        },
      });

      // ponytail: default engine NOWEB (ringan, tanpa Chromium/Puppeteer)
      const engine =
        this.configService.get<string>('WAHA_ENGINE') ||
        process.env.WAHA_ENGINE ||
        'NOWEB';
      const payload = {
        name: sessionName,
        engine,
        config: {
          webhooks,
          noweb: {
            markOnline: false,
            store: { enabled: true, fullSync: false },
          },
          ignore: { status: true, groups: true, channels: true, broadcast: true },
        },
      };

      const response = await axios.post(
        `${this.baseUrl}/api/sessions/start`,
        payload,
        { headers: this.getHeaders() },
      );
      return this.sessionWithoutConfig(response.data);
    } catch (error) {
      this.logger.error(
        `Failed to start session ${sessionName}`,
        error.message,
      );
      throw error;
    }
  }

  public normalizePhoneDigits(raw?: string | null): string {
    if (!raw) return '';
    const cleaned = String(raw)
      .replace(/@(c\.us|s\.whatsapp\.net|lid|broadcast)$/i, '')
      .replace(/:\d+$/, '')
      .replace(/\D/g, '');
    return cleaned.length >= 7 ? cleaned : '';
  }

  private async getLastWebhookSummary(instanceName: string): Promise<{
    lastWebhookAt: Date | null;
    lastWebhookEvent: string | null;
  }> {
    if (!this.prisma.webhookLog?.findFirst) {
      return { lastWebhookAt: null, lastWebhookEvent: null };
    }
    const last = await this.prisma.webhookLog
      .findFirst({
        where: { instanceName },
        orderBy: { createdAt: 'desc' },
        select: { event: true, createdAt: true },
      })
      .catch(() => null);
    return {
      lastWebhookAt: last?.createdAt ?? null,
      lastWebhookEvent: last?.event ?? null,
    };
  }

  /**
   * Rekonsiliasi riwayat percakapan saat sesi CS baru menautkan nomor WhatsApp yang sama
   * dengan sesi CS non-aktif sebelumnya di TENANT YANG SAMA.
   * Tidak pernah menggabungkan data lintas-tenant atau sesi asisten-*.
   * Seluruh pembacaan dan revalidasi target/sumber dilakukan di dalam transaksi Serializable
   * dengan row-level lock bersyarat tenantId agar transfer tenant bersamaan selalu abort/aman.
   */
  async reconcileSameTenantHistory(
    targetInstanceName: string,
    rawPhone?: string | null,
  ): Promise<{ reconciled: number; sourceInstances: string[] }> {
    const normalizedPhone = this.normalizePhoneDigits(rawPhone);
    if (
      !targetInstanceName ||
      targetInstanceName.toLowerCase().startsWith('asisten-') ||
      !normalizedPhone ||
      !this.prisma.whatsappInstance?.findUnique ||
      !this.prisma.whatsappInstance?.findMany ||
      !this.prisma.conversation?.findMany
    ) {
      return { reconciled: 0, sourceInstances: [] };
    }

    const executeReconcile = async () => {
      const runInTx = async (tx: any) => {
        // Baca & kunci target di dalam transaksi (tidak pernah memakai snapshot sebelum lock)
        const targetInstance = await tx.whatsappInstance
          .findUnique({ where: { instanceName: targetInstanceName } })
          .catch(() => null);
        // Isolasi ketat: jangan pernah menggabungkan sesi tanpa tenantId atau nomor target berbeda
        if (
          !targetInstance ||
          !targetInstance.tenantId ||
          this.normalizePhoneDigits(targetInstance.phone) !== normalizedPhone
        ) {
          return { reconciled: 0, sourceInstances: [], tenantId: null as string | null };
        }
        const expectedTenantId: string = targetInstance.tenantId;

        // Pada PostgreSQL, UPDATE bersyarat tenant_id + phone mengakuisisi row lock sampai transaksi commit
        // dan memicu rollback/serialization conflict bila tenantId atau phone target baru saja berubah.
        if (tx.whatsappInstance?.updateMany) {
          const lockedTarget = await tx.whatsappInstance.updateMany({
            where: {
              instanceName: targetInstance.instanceName,
              tenantId: expectedTenantId,
              phone: targetInstance.phone,
            },
            data: { updatedAt: new Date() },
          });
          if (lockedTarget?.count !== 1) {
            throw new Error(
              `Abort reconcile: target tenantId or phone changed for ${targetInstance.instanceName}`,
            );
          }
        }

        const siblings = await tx.whatsappInstance
          .findMany({
            where: {
              tenantId: expectedTenantId,
              instanceName: { not: targetInstance.instanceName },
            },
          })
          .catch(() => []);

        const matchingSources = siblings.filter(
          (s: any) =>
            s.tenantId === expectedTenantId &&
            !String(s.instanceName || '').toLowerCase().startsWith('asisten-') &&
            s.status !== 'WORKING' &&
            this.normalizePhoneDigits(s.phone) === normalizedPhone,
        );

        if (matchingSources.length === 0) {
          return { reconciled: 0, sourceInstances: [], tenantId: expectedTenantId };
        }

        let totalMoved = 0;
        const sourceInstances: string[] = [];

        for (const source of matchingSources) {
          // Kunci & revalidasi setiap sumber masih berada pada tenantId, phone, dan status yang diseleksi
          if (tx.whatsappInstance?.updateMany) {
            const lockedSource = await tx.whatsappInstance.updateMany({
              where: {
                instanceName: source.instanceName,
                tenantId: expectedTenantId,
                phone: source.phone,
                status: source.status,
              },
              data: { updatedAt: new Date() },
            });
            if (lockedSource?.count !== 1) {
              throw new Error(
                `Abort reconcile: source state changed for ${source.instanceName}`,
              );
            }
          }

          // Revalidasi target & sumber tepat sebelum memindahkan percakapan
          const verifiedTarget = await tx.whatsappInstance
            .findUnique({ where: { instanceName: targetInstance.instanceName } })
            .catch(() => null);
          if (
            !verifiedTarget ||
            verifiedTarget.tenantId !== expectedTenantId ||
            this.normalizePhoneDigits(verifiedTarget.phone) !== normalizedPhone
          ) {
            throw new Error(
              `Abort reconcile: target state changed before move for ${targetInstance.instanceName}`,
            );
          }

          const verifiedSource = await tx.whatsappInstance
            .findUnique({ where: { instanceName: source.instanceName } })
            .catch(() => null);
          if (
            !verifiedSource ||
            verifiedSource.tenantId !== expectedTenantId ||
            verifiedSource.status === 'WORKING' ||
            verifiedSource.status !== source.status ||
            this.normalizePhoneDigits(verifiedSource.phone) !== normalizedPhone
          ) {
            throw new Error(
              `Abort reconcile: source state changed before move for ${source.instanceName}`,
            );
          }

          const sourceConvs = await tx.conversation.findMany({
            where: { instanceName: source.instanceName },
          });
          if (!Array.isArray(sourceConvs) || sourceConvs.length === 0) continue;

          sourceInstances.push(source.instanceName);
          for (const conv of sourceConvs) {
            if (conv.instanceName === targetInstance.instanceName) continue;

            const existingTarget = await tx.conversation.findUnique({
              where: {
                instanceName_contactId: {
                  instanceName: targetInstance.instanceName,
                  contactId: conv.contactId,
                },
              },
            });

            if (existingTarget?.id === conv.id) {
              continue;
            }

            if (!existingTarget) {
              await tx.conversation.update({
                where: { id: conv.id },
                data: { instanceName: targetInstance.instanceName },
              });
              totalMoved++;
            } else {
              await tx.message.updateMany({
                where: { conversationId: conv.id },
                data: { conversationId: existingTarget.id },
              });
              if (tx.note?.updateMany) {
                await tx.note.updateMany({
                  where: { conversationId: conv.id },
                  data: { conversationId: existingTarget.id },
                });
              }
              if (tx.conversationAssignment?.updateMany) {
                await tx.conversationAssignment.updateMany({
                  where: { conversationId: conv.id },
                  data: { conversationId: existingTarget.id },
                });
              }
              if (tx.aiSession?.updateMany) {
                await tx.aiSession.updateMany({
                  where: { conversationId: conv.id },
                  data: { conversationId: existingTarget.id },
                });
              }
              if (
                conv.lastMessageAt &&
                existingTarget.lastMessageAt &&
                new Date(conv.lastMessageAt) > new Date(existingTarget.lastMessageAt)
              ) {
                await tx.conversation.update({
                  where: { id: existingTarget.id },
                  data: { lastMessageAt: conv.lastMessageAt },
                });
              }
              await tx.conversation.delete({ where: { id: conv.id } });
              totalMoved++;
            }
          }

          if (tx.followUp?.findMany) {
            const sourceFollowUps = await tx.followUp.findMany({
              where: { instanceName: source.instanceName },
            });
            for (const fu of sourceFollowUps) {
              if (fu.instanceName === targetInstance.instanceName) continue;
              const dup = await tx.followUp.findUnique({
                where: {
                  contactId_instanceName: {
                    contactId: fu.contactId,
                    instanceName: targetInstance.instanceName,
                  },
                },
              });
              if (dup?.id === fu.id) continue;
              if (!dup) {
                await tx.followUp.update({
                  where: { id: fu.id },
                  data: { instanceName: targetInstance.instanceName },
                });
              } else {
                await tx.followUp.delete({ where: { id: fu.id } });
              }
            }
          }
        }

        return { reconciled: totalMoved, sourceInstances, tenantId: expectedTenantId };
      };

      const txResult =
        typeof (this.prisma as any).$transaction === 'function'
          ? await (this.prisma as any).$transaction(runInTx, {
              isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
            })
          : await runInTx(this.prisma);

      if (txResult.reconciled > 0) {
        this.logger.log(
          `[WAHA Reconcile] Memindahkan ${txResult.reconciled} percakapan ke sesi ${targetInstanceName} dari [${txResult.sourceInstances.join(', ')}] (tenant=${txResult.tenantId})`,
        );
      }
      return {
        reconciled: txResult.reconciled,
        sourceInstances: txResult.sourceInstances,
      };
    };

    // Serialisasi in-process per targetInstanceName agar pembacaan/validasi selalu terjadi di dalam lock & transaksi
    const lockKey = targetInstanceName;
    const prev = this.reconcileChains.get(lockKey) || Promise.resolve();
    const current = prev.catch(() => undefined).then(() => executeReconcile());
    this.reconcileChains.set(lockKey, current);
    try {
      return await current;
    } finally {
      if (this.reconcileChains.get(lockKey) === current) {
        this.reconcileChains.delete(lockKey);
      }
    }
  }

  async getSessions(tenantId?: string): Promise<any> {
    try {
      let wahaSessions: any[] = [];
      let wahaReachable = false;
      try {
        const response = await axios.get(`${this.baseUrl}/api/sessions`, {
          headers: this.getHeaders(),
          timeout: 5000,
        });
        wahaSessions = response.data || [];
        wahaReachable = true;
      } catch (httpErr) {
        this.logger.warn(
          `WAHA API is unreachable: ${httpErr.message}. Falling back to database records.`,
        );
      }

      // If WAHA API unreachable or returned empty, fall back to database records
      if (!wahaReachable || wahaSessions.length === 0) {
        // ponytail: hanya tandai STOPPED jika WAHA benar-benar merespons kosong,
        // bukan saat WAHA sedang down/network error (hindari false offline massal).
        if (wahaReachable) {
          await this.prisma.whatsappInstance
            .updateMany({
              where: { status: 'WORKING' },
              data: { status: 'STOPPED' },
            })
            .catch(() => null);
        }

        const dbInstances = await this.prisma.whatsappInstance.findMany({
          where: tenantId ? { tenantId } : {},
          orderBy: { createdAt: 'desc' },
        });
        return Promise.all(
          dbInstances.map(async (inst) => {
            const botMessages = await Promise.resolve(
              this.prisma.message.findMany({
                where: {
                  senderType: 'bot',
                  conversation: { instanceName: inst.instanceName },
                },
                select: { metadata: true },
              }),
            ).catch(() => []);

            let sessionTokens = 0;
            for (const m of botMessages) {
              const meta = m.metadata as any;
              sessionTokens += Number(meta?.tokens?.total) || 1230;
            }
            const estimatedCostIdr = Math.round((sessionTokens / 1000) * 2.56);

            const cleanPhone = (inst.phone || '').replace(/@(c\.us|s\.whatsapp\.net)$/i, '');
            const webhookSummary = await this.getLastWebhookSummary(inst.instanceName);
            const liveStatus = !wahaReachable
              ? 'OFFLINE'
              : inst.status === 'WORKING'
                ? 'STOPPED'
                : inst.status || 'STOPPED';
            return {
              name: inst.instanceName,
              instanceName: inst.instanceName,
              status: liveStatus,
              wahaReachable,
              phone: cleanPhone,
              rawPhone: inst.phone,
              profileName: inst.profileName,
              tenantId: inst.tenantId,
              me: { id: inst.phone, pushName: inst.profileName },
              messagesCount: botMessages.length,
              tokensUsed: sessionTokens,
              estimatedCostIdr,
              ...webhookSummary,
              dbStats: {
                ...inst,
                messagesCount: botMessages.length,
                tokensUsed: sessionTokens,
                estimatedCostIdr,
                ...webhookSummary,
              },
            };
          }),
        );
      }

      const activeNames = new Set(wahaSessions.map((ws) => ws.name));
      // Tandai instance DB yang tidak ada di WAHA aktif sebagai STOPPED
      await this.prisma.whatsappInstance
        .updateMany({
          where: {
            instanceName: { notIn: Array.from(activeNames) },
            status: 'WORKING',
          },
          data: { status: 'STOPPED' },
        })
        .catch(() => null);

      const rawMerged = await Promise.all(
        wahaSessions.map(async (ws) => {
          // ponytail: simpan nomor bersih tanpa suffix @c.us; jangan hapus phone lama saat sesi STOPPED/FAILED
          const storedPhone = ws.me?.id
            ? String(ws.me.id).replace(/@(c\.us|s\.whatsapp\.net)$/i, '')
            : null;
          // ponytail: hanya update sesi yang memang terdaftar. Jangan buat row baru
          // dari daftar WAHA — itu sumber sesi orphan tenantId NULL.
          let instance: any = await this.prisma.whatsappInstance.findUnique({
            where: { instanceName: ws.name },
          });
          // Skip sesi tenant lain sebelum rekonsiliasi/statistik pesan bot
          if (tenantId && (!instance || instance.tenantId !== tenantId)) {
            return null;
          }
          if (instance) {
            instance = await this.prisma.whatsappInstance.update({
              where: { instanceName: ws.name },
              data: {
                status: ws.status,
                ...(storedPhone ? { phone: storedPhone } : {}),
                ...(ws.me?.pushName ? { profileName: ws.me.pushName } : {}),
                ...(ws.status === 'WORKING' ? { lastConnectedAt: new Date() } : {}),
              },
            });
            if (ws.status === 'WORKING' && storedPhone) {
              await this.reconcileSameTenantHistory(ws.name, storedPhone).catch(
                (err) =>
                  this.logger.warn(
                    `Reconcile skipped for ${ws.name}: ${err?.message || err}`,
                  ),
              );
            }
          } else {
            instance = {
              id: `waha-${ws.name}`,
              instanceName: ws.name,
              tenantId: null,
              status: ws.status,
              phone: storedPhone,
              profileName: ws.me?.pushName,
            };
          }

          // ponytail: hitung akumulasi pesan bot & token yang terpakai pada sesi WAHA ini
          const botMessages = await Promise.resolve(
            this.prisma.message.findMany({
              where: {
                senderType: 'bot',
                conversation: { instanceName: ws.name },
              },
              select: { metadata: true },
            }),
          ).catch(() => []);

          let sessionTokens = 0;
          for (const m of botMessages) {
            const meta = m.metadata as any;
            sessionTokens += Number(meta?.tokens?.total) || 1230;
          }
          const estimatedCostIdr = Math.round((sessionTokens / 1000) * 2.56);

          const rawPhone = ws.me?.id || instance.phone || null;
          const cleanPhone = rawPhone ? rawPhone.replace(/@(c\.us|s\.whatsapp\.net)$/i, '') : null;
          const profileName = ws.me?.pushName || instance.profileName || null;
          const webhookSummary = await this.getLastWebhookSummary(ws.name);

          return {
            ...this.sessionWithoutConfig(ws),
            instanceName: ws.name,
            phone: cleanPhone,
            rawPhone,
            profileName,
            tenantId: instance.tenantId,
            messagesCount: botMessages.length,
            tokensUsed: sessionTokens,
            estimatedCostIdr,
            ...webhookSummary,
            dbStats: {
              ...instance,
              messagesCount: botMessages.length,
              tokensUsed: sessionTokens,
              estimatedCostIdr,
              ...webhookSummary,
            },
          };
        }),
      );

      const mergedSessions = rawMerged.filter(
        (s): s is NonNullable<typeof s> => Boolean(s),
      );

      // Filter by tenantId if provided
      if (tenantId) {
        return mergedSessions.filter((s) => s.dbStats?.tenantId === tenantId);
      }

      return mergedSessions;
    } catch (error) {
      this.logger.error(`Failed to get sessions: ${error.message}`);
      throw error;
    }
  }

  /** Cek status live WAHA ringan untuk satu sesi tanpa rekonsiliasi histori atau metrik pesan. */
  async getLiveStatus(
    sessionName: string,
  ): Promise<{ name: string; status: string; wahaReachable: boolean }> {
    try {
      const response = await axios.get(
        `${this.baseUrl}/api/sessions/${encodeURIComponent(sessionName)}`,
        { headers: this.getHeaders(), timeout: 2000 },
      );
      const sanitized = this.sessionWithoutConfig(response.data);
      return {
        name: sanitized?.name || sessionName,
        status: sanitized?.status || 'STOPPED',
        wahaReachable: true,
      };
    } catch {
      return {
        name: sessionName,
        status: 'OFFLINE',
        wahaReachable: false,
      };
    }
  }

  async getSession(sessionName: string): Promise<any> {
    try {
      const response = await axios.get(
        `${this.baseUrl}/api/sessions/${sessionName}`,
        { headers: this.getHeaders(), timeout: 2000 },
      );
      const sanitized = this.sessionWithoutConfig(response.data);
      const status = String(sanitized?.status || '').toUpperCase();
      const storedPhone = sanitized?.me?.id
        ? String(sanitized.me.id).replace(/@(c\.us|s\.whatsapp\.net)$/i, '')
        : null;
      if (status && this.prisma.whatsappInstance?.updateMany) {
        try {
          await Promise.resolve(
            this.prisma.whatsappInstance.updateMany({
              where: { instanceName: sessionName },
              data: {
                status: sanitized.status,
                ...(storedPhone ? { phone: storedPhone } : {}),
                ...(sanitized?.me?.pushName
                  ? { profileName: sanitized.me.pushName }
                  : {}),
                ...(status === 'WORKING' ? { lastConnectedAt: new Date() } : {}),
              },
            }),
          ).catch(() => null);
          if (status === 'WORKING' && storedPhone) {
            await this.reconcileSameTenantHistory(sessionName, storedPhone).catch(
              () => null,
            );
          }
        } catch {
          // best-effort DB status sync
        }
      }
      return sanitized;
    } catch {
      try {
        const db = await this.prisma.whatsappInstance.findUnique({
          where: { instanceName: sessionName },
        });
        return db
          ? {
              name: db.instanceName,
              status: 'OFFLINE',
              wahaReachable: false,
              me: { id: db.phone, pushName: db.profileName },
            }
          : { name: sessionName, status: 'OFFLINE', wahaReachable: false };
      } catch {
        return { name: sessionName, status: 'OFFLINE', wahaReachable: false };
      }
    }
  }

  // ponytail: dev safety guard: if WAHA_DEV_TEST_PHONE is set, allow sending real messages ONLY to this specified number.
  private isAllowedDevTarget(chatId: string): boolean {
    if (process.env.NODE_ENV === 'test') return true;
    // ponytail: guard ini hanya untuk dev. Di production jangan pernah mem-mock pengiriman.
    if (process.env.NODE_ENV === 'production') return true;
    const devAllowedPhone =
      process.env.WAHA_DEV_TEST_PHONE ||
      this.configService?.get<string>('WAHA_DEV_TEST_PHONE');
    if (!devAllowedPhone) return true;

    const cleanTarget = (chatId || '').replace(/[^0-9]/g, '');
    const cleanAllowed = devAllowedPhone.replace(/[^0-9]/g, '');
    return cleanTarget === cleanAllowed;
  }

  async sendMessage(
    sessionName: string,
    chatId: string,
    text: string,
  ): Promise<any> {
    if (!this.isAllowedDevTarget(chatId)) {
      this.logger.warn(
        `[WAHA DEV GUARD] Pengiriman ke ${chatId} dialihkan ke simulasi karena dibatasi hanya ke nomor uji: ${process.env.WAHA_DEV_TEST_PHONE}`,
      );
      return { id: `mock-dev-${Date.now()}`, body: text, devGuarded: true };
    }
    try {
      this.logger.log(
        `[WahaService] Menyiapkan pengiriman balasan ke ${chatId} (Sesi: ${sessionName})...`,
      );
      // Simulate human typing presence
      await this.sendTypingPresence(sessionName, chatId);

      // Apply Adaptive WPM Delay (around 70 WPM)
      await this.adaptiveWpmDelay(text, 70);

      this.logger.log(
        `[WahaService] Mengirim teks ke endpoint WAHA /api/sendText...`,
      );
      const response = await axios.post(
        `${this.baseUrl}/api/sendText`,
        { session: sessionName, chatId: chatId, text: text },
        { headers: this.getHeaders(), timeout: 15000 },
      );

      const resData = response.data || {};
      const wahaMsgId = resData.id?._serialized || resData.id || 'OK';
      const msgLen = typeof (resData.body || text) === 'string'
        ? (resData.body || text).length
        : 0;
      this.logger.log(
        `[WAHA KONFIRMASI TERKIRIM] Sesi: "${sessionName}" | Ke: ${chatId} | ID Pesan: ${wahaMsgId} | Panjang: ${msgLen} karakter`,
      );

      // Increment messagesSent
      await this.prisma.whatsappInstance
        .update({
          where: { instanceName: sessionName },
          data: { messagesSent: { increment: 1 } },
        })
        .catch((e) =>
          this.logger.warn(
            `Failed to increment messagesSent for ${sessionName}`,
          ),
        );

      return response.data;
    } catch (error) {
      this.logger.error(
        `Failed to send message (${this.formatSafeSendError(error)})`,
      );

      // Increment messagesFailed
      await this.prisma.whatsappInstance
        .update({
          where: { instanceName: sessionName },
          data: { messagesFailed: { increment: 1 } },
        })
        .catch((e) =>
          this.logger.warn(
            `Failed to increment messagesFailed for ${sessionName}`,
          ),
        );

      throw error;
    }
  }

  async sendText(
    sessionName: string,
    chatId: string,
    text: string,
  ): Promise<any> {
    return this.sendMessage(sessionName, chatId, text);
  }

  private getMediaBaseUrl(): string {
    return (
      this.configService.get<string>('PUBLIC_URL') ||
      this.configService.get<string>('BACKEND_PUBLIC_URL') ||
      'https://nexara.zafitech.my.id'
    ).replace(/\/+$/, '');
  }

  private resolveMediaUrl(url: string): string {
    if (!url) return url;
    // Path relatif /uploads/... atau /api/... -> ubah ke URL absolut
    if (url.startsWith('/')) {
      return `${this.getMediaBaseUrl()}${url}`;
    }
    return url;
  }

  private isWebOrSocialUrl(url: string): boolean {
    if (!url) return false;
    const lower = url.toLowerCase();
    return (
      lower.includes('instagram.com') ||
      lower.includes('instagr.am') ||
      lower.includes('tiktok.com') ||
      lower.includes('youtube.com') ||
      lower.includes('youtu.be') ||
      lower.includes('facebook.com') ||
      lower.includes('fb.watch') ||
      lower.includes('threads.net') ||
      lower.includes('twitter.com') ||
      lower.includes('x.com')
    );
  }

  /**
   * Jika URL mengarah ke /uploads/ (publik), coba baca file langsung dari disk lokal
   * untuk menghindari loop HTTP ke Cloudflare (ETIMEDOUT). Mengembalikan path file lokal
   * atau null jika file tidak ditemukan di disk.
   */
  private resolveToLocalFile(mediaUrl: string): string | null {
    if (!mediaUrl) return null;
    try {
      const baseUrl = this.getMediaBaseUrl();
      let pathPart: string | null = null;

      if (mediaUrl.startsWith('/')) {
        pathPart = mediaUrl;
      } else if (mediaUrl.startsWith(baseUrl)) {
        pathPart = mediaUrl.substring(baseUrl.length);
      }

      if (!pathPart) return null;

      // Hanya tangani file di folder uploads lokal
      const uploadsIdx = pathPart.indexOf('/uploads/');
      if (uploadsIdx === -1) return null;
      const relPath = pathPart.substring(uploadsIdx + '/uploads/'.length);

      const uploadsRoot = path.resolve(process.cwd(), 'uploads');
      const localFile = path.resolve(
        process.cwd(),
        'uploads',
        decodeURIComponent(relPath),
      );
      // SECURITY: pastikan file resolved masih di dalam folder uploads (cegah path traversal)
      if (!localFile.startsWith(uploadsRoot + path.sep) && localFile !== uploadsRoot) {
        return null;
      }
      if (fs.existsSync(localFile)) {
        return localFile;
      }
      return null;
    } catch (e) {
      return null;
    }
  }

  private readLocalMediaFile(
    localFile: string,
    fallbackMime: string,
  ): { data: Buffer; mime: string } | null {
    try {
      const buffer = fs.readFileSync(localFile);
      const ext = path.extname(localFile).toLowerCase().replace('.', '');
      const mimeMap: Record<string, string> = {
        jpg: 'image/jpeg',
        jpeg: 'image/jpeg',
        png: 'image/png',
        gif: 'image/gif',
        webp: 'image/webp',
        mp4: 'video/mp4',
        mov: 'video/quicktime',
        webm: 'video/webm',
      };
      return { data: buffer, mime: mimeMap[ext] || fallbackMime };
    } catch (e) {
      return null;
    }
  }

  async sendImage(
    sessionName: string,
    chatId: string,
    imageUrl: string,
    caption?: string,
  ): Promise<any> {
    if (!this.isAllowedDevTarget(chatId)) {
      this.logger.warn(
        `[WAHA DEV GUARD] Pengiriman gambar ke ${chatId} dialihkan ke simulasi karena dibatasi hanya ke nomor uji: ${process.env.WAHA_DEV_TEST_PHONE}`,
      );
      return { id: `mock-dev-img-${Date.now()}`, devGuarded: true };
    }
    try {
      imageUrl = this.resolveMediaUrl(imageUrl);
      this.logger.log(
        `[WAHA-SEND-IMAGE] Sesi=${sessionName} | Chat=${chatId} | URL yang diakses: ${imageUrl}`,
      );
      // Simulate human typing presence
      await this.sendTypingPresence(sessionName, chatId);

      // Guard: Jika URL adalah tautan web/sosial media, kirim sebagai teks dengan link preview
      if (this.isWebOrSocialUrl(imageUrl)) {
        this.logger.warn(
          `[WAHA-SEND-IMAGE] URL ${imageUrl} adalah tautan web/sosial media. Mengirim sebagai pesan teks tautan.`,
        );
        const textMsg = caption ? `${caption}\n${imageUrl}` : imageUrl;
        return this.sendText(sessionName, chatId, textMsg);
      }

      // Prioritaskan baca dari disk lokal (hindari loop HTTP ke Cloudflare)
      let base64Data: string;
      let mimeType: string;
      const localFile = this.resolveToLocalFile(imageUrl);
      if (localFile) {
        const fileData = this.readLocalMediaFile(localFile, 'image/jpeg');
        if (fileData) {
          base64Data = fileData.data.toString('base64');
          mimeType = fileData.mime;
          this.logger.log(
            `[WAHA-SEND-IMAGE] Membaca dari disk lokal: ${localFile}`,
          );
        } else {
          const imageResponse = await axios.get(imageUrl, {
            responseType: 'arraybuffer',
          });
          const contentType = String(
            imageResponse.headers['content-type'] || '',
          ).toLowerCase();
          if (
            contentType.includes('text/html') ||
            contentType.startsWith('text/')
          ) {
            this.logger.warn(
              `[WAHA-SEND-IMAGE] URL ${imageUrl} mengembalikan '${contentType}' (bukan data gambar). Mengirim sebagai teks tautan.`,
            );
            const textMsg = caption ? `${caption}\n${imageUrl}` : imageUrl;
            return this.sendText(sessionName, chatId, textMsg);
          }
          base64Data = Buffer.from(imageResponse.data).toString('base64');
          mimeType = contentType || 'image/jpeg';
        }
      } else {
        const imageResponse = await axios.get(imageUrl, {
          responseType: 'arraybuffer',
        });
        const contentType = String(
          imageResponse.headers['content-type'] || '',
        ).toLowerCase();
        if (
          contentType.includes('text/html') ||
          contentType.startsWith('text/')
        ) {
          this.logger.warn(
            `[WAHA-SEND-IMAGE] URL ${imageUrl} mengembalikan '${contentType}' (bukan data gambar). Mengirim sebagai teks tautan.`,
          );
          const textMsg = caption ? `${caption}\n${imageUrl}` : imageUrl;
          return this.sendText(sessionName, chatId, textMsg);
        }
        base64Data = Buffer.from(imageResponse.data).toString('base64');
        mimeType = contentType || 'image/jpeg';
      }

      return await this.postWahaImage(
        sessionName,
        chatId,
        base64Data,
        mimeType,
        'property-image.jpg',
        caption,
      );
    } catch (error) {
      this.logger.error(
        `Failed to send image (${this.formatSafeSendError(error)})`,
      );

      await this.prisma.whatsappInstance
        .update({
          where: { instanceName: sessionName },
          data: { messagesFailed: { increment: 1 } },
        })
        .catch((e) =>
          this.logger.warn(
            `Failed to increment messagesFailed for ${sessionName}`,
          ),
        );

      throw error;
    }
  }

  private async postWahaImage(
    sessionName: string,
    chatId: string,
    base64Data: string,
    mimeType: string,
    filename: string,
    caption?: string,
  ): Promise<any> {
    const payload: any = {
      session: sessionName,
      chatId,
      file: {
        mimetype: mimeType,
        filename,
        data: base64Data,
      },
    };
    if (caption) {
      payload.caption = caption;
    }

    const response = await axios.post(
      `${this.baseUrl}/api/sendImage`,
      payload,
      { headers: this.getHeaders(), timeout: 30000 },
    );

    await this.prisma.whatsappInstance
      .update({
        where: { instanceName: sessionName },
        data: { messagesSent: { increment: 1 } },
      })
      .catch(() =>
        this.logger.warn(
          `Failed to increment messagesSent for ${sessionName}`,
        ),
      );

    return response.data;
  }

  /** Kirim gambar base64 via WAHA dengan metric counter & error logging yang aman. */
  async sendImageBase64(
    sessionName: string,
    chatId: string,
    base64: string,
    mimeType: string,
    caption?: string,
  ): Promise<any> {
    if (!this.isAllowedDevTarget(chatId)) {
      this.logger.warn(
        `[WAHA DEV GUARD] Pengiriman gambar ke ${chatId} dialihkan ke simulasi karena dibatasi hanya ke nomor uji: ${process.env.WAHA_DEV_TEST_PHONE}`,
      );
      return { id: `mock-dev-img-${Date.now()}`, devGuarded: true };
    }
    try {
      return await this.postWahaImage(
        sessionName,
        chatId,
        base64,
        mimeType,
        'image.jpg',
        caption,
      );
    } catch (error) {
      this.logger.error(
        `Failed to send base64 image (${this.formatSafeSendError(error)})`,
      );
      await this.prisma.whatsappInstance
        .update({
          where: { instanceName: sessionName },
          data: { messagesFailed: { increment: 1 } },
        })
        .catch(() =>
          this.logger.warn(
            `Failed to increment messagesFailed for ${sessionName}`,
          ),
        );
      throw error;
    }
  }

  async sendMedia(
    sessionName: string,
    chatId: string,
    mediaUrl: string,
    caption?: string,
  ): Promise<any> {
    if (!this.isAllowedDevTarget(chatId)) {
      this.logger.warn(
        `[WAHA DEV GUARD] Pengiriman media ke ${chatId} dialihkan ke simulasi karena dibatasi hanya ke nomor uji: ${process.env.WAHA_DEV_TEST_PHONE}`,
      );
      return { id: `mock-dev-media-${Date.now()}`, devGuarded: true };
    }
    mediaUrl = this.resolveMediaUrl(mediaUrl);
    this.logger.log(
      `[WAHA-SEND-MEDIA] Sesi=${sessionName} | Chat=${chatId} | URL yang diakses: ${mediaUrl}`,
    );
    if (this.isWebOrSocialUrl(mediaUrl)) {
      this.logger.warn(
        `[WAHA-SEND-MEDIA] URL ${mediaUrl} adalah tautan web/sosial media. Mengirim sebagai teks dengan link preview.`,
      );
      const textMsg = caption ? `${caption}\n${mediaUrl}` : mediaUrl;
      return this.sendText(sessionName, chatId, textMsg);
    }
    const isVideo = /\.(mp4|mov|webm|mkv|ogg)($|\?)/i.test(mediaUrl);
    if (isVideo) {
      return this.sendVideo(sessionName, chatId, mediaUrl, caption);
    }
    const isPdfOrDoc = /\.(pdf|doc|docx|xls|xlsx|csv|txt)($|\?)/i.test(
      mediaUrl,
    );
    if (isPdfOrDoc) {
      return this.sendDocument(sessionName, chatId, mediaUrl, caption);
    }
    return this.sendImage(sessionName, chatId, mediaUrl, caption);
  }

  async sendDocument(
    sessionName: string,
    chatId: string,
    documentUrl: string,
    caption?: string,
  ): Promise<any> {
    try {
      documentUrl = this.resolveMediaUrl(documentUrl);
      this.logger.log(
        `[WAHA-SEND-DOC] Sesi=${sessionName} | Chat=${chatId} | URL: ${documentUrl}`,
      );
      await this.sendTypingPresence(sessionName, chatId);

      const isPdf = /\.pdf($|\?)/i.test(documentUrl);
      const defaultMime = isPdf
        ? 'application/pdf'
        : 'application/octet-stream';
      const cleanFilename =
        documentUrl.split('/').pop()?.split('?')[0] ||
        (isPdf ? 'document.pdf' : 'document');

      const filePayload: any = {
        mimetype: defaultMime,
        filename: cleanFilename,
      };

      const localFile = this.resolveToLocalFile(documentUrl);
      if (localFile && fs.existsSync(localFile)) {
        const fileBuffer = fs.readFileSync(localFile);
        filePayload.data = fileBuffer.toString('base64');
      } else {
        try {
          const downloadRes = await axios.get(documentUrl, {
            responseType: 'arraybuffer',
            timeout: 25000,
          });
          filePayload.data = Buffer.from(downloadRes.data).toString('base64');
          if (downloadRes.headers['content-type']) {
            filePayload.mimetype = downloadRes.headers['content-type'];
          }
        } catch (e: any) {
          filePayload.url = documentUrl;
        }
      }

      const payload: any = {
        session: sessionName,
        chatId: chatId,
        file: filePayload,
      };
      if (caption) payload.caption = caption;

      const response = await axios.post(
        `${this.baseUrl}/api/sendFile`,
        payload,
        {
          headers: this.getHeaders(),
          timeout: 45000,
        },
      );

      await this.prisma.whatsappInstance
        .update({
          where: { instanceName: sessionName },
          data: { messagesSent: { increment: 1 } },
        })
        .catch(() => null);

      return response.data;
    } catch (error: any) {
      this.logger.error(
        `Failed to send document (${this.formatSafeSendError(error)})`,
      );
      throw error;
    }
  }

  // Kirim video sebagai file/dokumen MP4 (kompatibel penuh dengan semua perangkat
  // tanpa memerlukan FFmpeg di WAHA tier free untuk metadata durasi native)
  async sendVideoFile(
    sessionName: string,
    chatId: string,
    videoUrl: string,
    caption?: string,
  ): Promise<any> {
    try {
      videoUrl = this.resolveMediaUrl(videoUrl);
      this.logger.log(
        `[WAHA-SEND-VIDEO] Sesi=${sessionName} | Chat=${chatId} | URL yang diakses: ${videoUrl}`,
      );
      await this.sendTypingPresence(sessionName, chatId);

      // Guard: Jika URL adalah tautan web/sosial media (IG, YouTube, TikTok, dsb.), kirim sebagai teks dengan link preview
      if (this.isWebOrSocialUrl(videoUrl)) {
        this.logger.warn(
          `[WAHA-SEND-VIDEO] URL ${videoUrl} adalah tautan web/sosial media. Mengirim sebagai teks dengan link preview.`,
        );
        const textMsg = caption ? `${caption}\n${videoUrl}` : videoUrl;
        return this.sendText(sessionName, chatId, textMsg);
      }

      const filePayload: any = {
        mimetype: 'video/mp4',
        filename: 'video-properti.mp4',
      };

      // Prioritaskan baca dari disk lokal (hindari loop HTTP ke Cloudflare)
      const localFile = this.resolveToLocalFile(videoUrl);
      if (localFile) {
        const fileData = this.readLocalMediaFile(localFile, 'video/mp4');
        if (fileData) {
          filePayload.data = fileData.data.toString('base64');
          filePayload.mimetype = fileData.mime;
          this.logger.log(
            `[WAHA-SEND-VIDEO] Membaca dari disk lokal: ${localFile}`,
          );
        }
      }

      if (!filePayload.data) {
        try {
          const downloadRes = await axios.get(videoUrl, {
            responseType: 'arraybuffer',
            headers: { 'User-Agent': 'Mozilla/5.0' },
            timeout: 40000,
          });

          const contentType = String(
            downloadRes.headers['content-type'] || '',
          ).toLowerCase();
          if (
            contentType.includes('text/html') ||
            contentType.startsWith('text/')
          ) {
            this.logger.warn(
              `[WAHA-SEND-VIDEO] URL ${videoUrl} mengembalikan '${contentType}' (bukan data video biner). Mengalihkan ke teks tautan.`,
            );
            const textMsg = caption ? `${caption}\n${videoUrl}` : videoUrl;
            return this.sendText(sessionName, chatId, textMsg);
          }

          const base64Data = Buffer.from(downloadRes.data).toString('base64');
          filePayload.data = base64Data;
          if (contentType && contentType.startsWith('video/')) {
            filePayload.mimetype = contentType.split(';')[0].trim();
          }
        } catch (dlErr: any) {
          if (!/\.(mp4|mov|avi|mkv|webm|m4v)($|\?)/i.test(videoUrl)) {
            this.logger.warn(
              `[WAHA-SEND-VIDEO] Gagal mengunduh URL ${videoUrl} dan bukan ekstensi video. Mengirim sebagai teks tautan.`,
            );
            const textMsg = caption ? `${caption}\n${videoUrl}` : videoUrl;
            return this.sendText(sessionName, chatId, textMsg);
          }
          // Fallback: kirim URL langsung jika unduhan lokal gagal
          filePayload.url = videoUrl;
        }
      }

      const payload: any = {
        session: sessionName,
        chatId: chatId,
        file: filePayload,
      };
      if (caption) payload.caption = caption;

      // /api/sendFile menghasilkan documentMessage MP4 yang bisa dibuka & diputar
      // di semua perangkat (iPhone & Android) tanpa bergantung FFmpeg di WAHA
      const response = await axios.post(
        `${this.baseUrl}/api/sendFile`,
        payload,
        {
          headers: this.getHeaders(),
          timeout: 50000,
        },
      );

      await this.prisma.whatsappInstance
        .update({
          where: { instanceName: sessionName },
          data: { messagesSent: { increment: 1 } },
        })
        .catch(() => null);

      return response.data;
    } catch (error: any) {
      this.logger.error(
        `Failed to send video file (${this.formatSafeSendError(error)})`,
      );
      throw error;
    }
  }

  async sendVideo(
    sessionName: string,
    chatId: string,
    videoUrl: string,
    caption?: string,
  ): Promise<any> {
    try {
      videoUrl = this.resolveMediaUrl(videoUrl);
      await this.sendTypingPresence(sessionName, chatId);

      // Guard: Jika URL adalah tautan web/sosial media (IG, YouTube, TikTok, dsb.), kirim sebagai teks dengan link preview
      if (this.isWebOrSocialUrl(videoUrl)) {
        this.logger.warn(
          `[WAHA-SEND-VIDEO] URL ${videoUrl} adalah tautan web/sosial media. Mengirim sebagai teks dengan link preview.`,
        );
        const textMsg = caption ? `${caption}\n${videoUrl}` : videoUrl;
        return this.sendText(sessionName, chatId, textMsg);
      }

      const filePayload: any = {
        mimetype: 'video/mp4',
        filename: 'video.mp4',
      };

      // 1. Prioritaskan baca langsung dari disk lokal jika file ada di uploads
      const localFile = this.resolveToLocalFile(videoUrl);
      if (localFile) {
        try {
          const stats = fs.statSync(localFile);
          // Batas native player WhatsApp ~16MB. Di atas itu kirim via dokumen file agar tidak ditolak
          if (stats.size > 16 * 1024 * 1024) {
            this.logger.warn(
              `[WAHA-SEND-VIDEO] Ukuran video (${(stats.size / 1024 / 1024).toFixed(1)} MB) > 16MB. Mengirim via dokumen file...`,
            );
            return this.sendVideoFile(sessionName, chatId, videoUrl, caption);
          }
        } catch {}

        const fileData = this.readLocalMediaFile(localFile, 'video/mp4');
        if (fileData) {
          filePayload.data = fileData.data.toString('base64');
          this.logger.log(
            `[WAHA-SEND-VIDEO-NATIVE] Membaca video langsung dari disk lokal: ${localFile}`,
          );
        }
      }

      // 2. Jika bukan file lokal, download via HTTP
      if (!filePayload.data) {
        try {
          const downloadRes = await axios.get(videoUrl, {
            responseType: 'arraybuffer',
            headers: { 'User-Agent': 'Mozilla/5.0' },
            timeout: 35000,
          });

          const contentType = String(
            downloadRes.headers['content-type'] || '',
          ).toLowerCase();
          if (
            contentType.includes('text/html') ||
            contentType.startsWith('text/')
          ) {
            this.logger.warn(
              `[WAHA-SEND-VIDEO] URL ${videoUrl} mengembalikan '${contentType}' (bukan video biner). Mengalihkan ke teks tautan.`,
            );
            const textMsg = caption ? `${caption}\n${videoUrl}` : videoUrl;
            return this.sendText(sessionName, chatId, textMsg);
          }

          const base64Data = Buffer.from(downloadRes.data).toString('base64');
          filePayload.data = base64Data;
          if (contentType && contentType.startsWith('video/')) {
            filePayload.mimetype = contentType.split(';')[0].trim();
          }
        } catch (dlErr: any) {
          if (!/\.(mp4|mov|avi|mkv|webm|m4v)($|\?)/i.test(videoUrl)) {
            this.logger.warn(
              `[WAHA-SEND-VIDEO] Gagal mengunduh URL ${videoUrl} dan bukan ekstensi video. Mengirim sebagai teks tautan.`,
            );
            const textMsg = caption ? `${caption}\n${videoUrl}` : videoUrl;
            return this.sendText(sessionName, chatId, textMsg);
          }
          filePayload.url = videoUrl;
        }
      }

      const payload: any = {
        session: sessionName,
        chatId: chatId,
        file: filePayload,
      };
      if (caption) payload.caption = caption;

      // Gunakan /api/sendVideo untuk menghasilkan native playable videoMessage di WhatsApp
      const response = await axios.post(
        `${this.baseUrl}/api/sendVideo`,
        payload,
        {
          headers: this.getHeaders(),
          timeout: 45000,
        },
      );

      await this.prisma.whatsappInstance
        .update({
          where: { instanceName: sessionName },
          data: { messagesSent: { increment: 1 } },
        })
        .catch(() => null);

      return response.data;
    } catch (error: any) {
      this.logger.error(
        `Failed to send native video (${this.formatSafeSendError(error)})`,
      );

      if (this.isWebOrSocialUrl(videoUrl)) {
        const textMsg = caption ? `${caption}\n${videoUrl}` : videoUrl;
        return this.sendText(sessionName, chatId, textMsg);
      }

      this.logger.warn(`[WAHA] Mencoba fallback kirim video via sendFile...`);
      return this.sendVideoFile(sessionName, chatId, videoUrl, caption);
    }
  }

  async getMediaFile(
    sessionName: string,
    messageId: string,
  ): Promise<{ data: Buffer; mimetype: string } | null> {
    try {
      // WAHA provides endpoints to download media by message ID or file path
      const endpoints = [
        `${this.baseUrl}/api/${sessionName}/chats/messages/${encodeURIComponent(messageId)}/media`,
        `${this.baseUrl}/api/files/${encodeURIComponent(messageId)}`,
        `${this.baseUrl}/api/files/${sessionName}/${encodeURIComponent(messageId)}`,
      ];

      for (const endpoint of endpoints) {
        try {
          const res = await axios.get(endpoint, {
            headers: this.getHeaders(),
            responseType: 'arraybuffer',
          });
          if (res.status === 200 && res.data) {
            return {
              data: Buffer.from(res.data),
              mimetype: String(res.headers['content-type'] || 'image/jpeg'),
            };
          }
        } catch (e) {
          // Try next endpoint pattern
        }
      }
      return null;
    } catch (e) {
      this.logger.warn(
        `Could not retrieve media file for ${messageId}: ${e.message}`,
      );
      return null;
    }
  }

  getBaseUrl(): string {
    return this.baseUrl;
  }

  getApiKey(): string {
    return this.apiKey;
  }

  async getMediaStreamOrBuffer(
    pathPart: string,
  ): Promise<{ data: Buffer; mimetype: string } | null> {
    try {
      let decoded: string;
      try {
        decoded = decodeURIComponent(pathPart);
      } catch {
        this.logger.warn(`Blocked invalid encoded media path: ${pathPart}`);
        return null;
      }
      const cleanPath = decoded.replace(/^\/+/, '');
      // SECURITY: prevent path traversal & query/fragment injection setelah URL decode
      if (
        !cleanPath ||
        cleanPath.includes('..') ||
        cleanPath.startsWith('/') ||
        cleanPath.includes('\\') ||
        cleanPath.includes('?') ||
        cleanPath.includes('#') ||
        cleanPath.includes('\0')
      ) {
        this.logger.warn(`Blocked suspicious media path: ${pathPart}`);
        return null;
      }
      const targetUrl = `${this.baseUrl}/api/files/${cleanPath}`;
      const res = await axios.get(targetUrl, {
        headers: {
          'X-Api-Key': this.apiKey,
          Accept: '*/*',
        },
        responseType: 'arraybuffer',
        timeout: 30000,
      });
      return {
        data: Buffer.from(res.data),
        mimetype: String(
          res.headers['content-type'] || 'application/octet-stream',
        ),
      };
    } catch (e: any) {
      this.logger.warn(`Could not proxy media file ${pathPart}: ${e.message}`);
      return null;
    }
  }

  private getCleanExt(mimetype: string, fallback = 'jpg'): string {
    const raw = (mimetype.split('/')[1] || fallback)
      .split(';')[0]
      .trim()
      .toLowerCase();
    if (raw === 'jpeg') return 'jpg';
    if (raw === 'mpeg') return 'mp3';
    if (raw === 'oga' || raw === 'opus') return 'ogg';
    return raw;
  }

  /**
   * Unduh media yang diterima dan simpan ke folder uploads lokal (VPS disk),
   * agar gambar/video/audio dapat langsung ditampilkan dan diputar di dashboard monitoring.
   * Mengembalikan URL lokal (/uploads/...) atau null jika gagal.
   */
  public isInternalOrPrivateUrl(url: string): boolean {
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return true;
      }
      const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
      return (
        host === 'localhost' ||
        host === '127.0.0.1' ||
        /^127\./.test(host) ||
        host === '0.0.0.0' ||
        host === '::1' ||
        host === '169.254.169.254' || // AWS/GCP metadata
        /^169\.254\./.test(host) ||
        /^10\./.test(host) ||
        /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
        /^192\.168\./.test(host) ||
        host.endsWith('.internal') ||
        host.endsWith('.local')
      );
    } catch {
      return true; // invalid URL = treat as internal
    }
  }

  async downloadAndStoreMedia(
    sessionName: string,
    messageId: string,
    mediaUrl?: string | null,
  ): Promise<string | null> {
    try {
      this.logger.log(
        `[MEDIA-DOWNLOAD] Sesi=${sessionName} | MsgId=${messageId} | URL sumber: ${mediaUrl || '(tidak ada)'}`,
      );
      // Jika sudah URL lokal, tidak perlu diunduh lagi
      if (mediaUrl && mediaUrl.startsWith('/uploads/')) {
        return mediaUrl;
      }
      // Data URI (base64) — langsung simpan
      if (mediaUrl && mediaUrl.startsWith('data:')) {
        const match = mediaUrl.match(/^data:([^;]+);base64,(.*)$/);
        if (match) {
          const ext = this.getCleanExt(match[1], 'png');
          const buffer = Buffer.from(match[2], 'base64');
          return this.writeMediaBuffer(buffer, match[1], ext);
        }
      }

      // 1. Coba unduh via WAHA media endpoint (untuk URL proxy /api/v1/waha/media/...)
      if (mediaUrl && mediaUrl.includes('/api/v1/waha/media/')) {
        const file = await this.getMediaFile(sessionName, messageId);
        if (file && file.data.length > 0) {
          const ext = this.getCleanExt(file.mimetype, 'jpg');
          return this.writeMediaBuffer(file.data, file.mimetype, ext);
        }
      }

      // 2. Normalisasi URL sumber: redirect internal WAHA host ke baseUrl WAHA yang benar
      if (mediaUrl) {
        let targetUrl = mediaUrl;
        if (mediaUrl.includes('/api/files/')) {
          const pathPart = mediaUrl.substring(mediaUrl.indexOf('/api/files/'));
          targetUrl = `${this.baseUrl}${pathPart}`;
          this.logger.log(
            `[MEDIA-DOWNLOAD] Memperbaiki URL WAHA: ${mediaUrl} -> ${targetUrl}`,
          );
        } else if (mediaUrl.startsWith('/')) {
          targetUrl = `${this.baseUrl}${mediaUrl}`;
        }

        if (targetUrl.startsWith('http')) {
          const isWahaInternal =
            targetUrl.startsWith(this.baseUrl) ||
            targetUrl.includes('/api/files/');
          // SECURITY: block fetch ke alamat internal/private (SSRF protection)
          if (!isWahaInternal && this.isInternalOrPrivateUrl(targetUrl)) {
            this.logger.warn(
              `[MEDIA-DOWNLOAD] Blocked SSRF attempt: ${targetUrl}`,
            );
            return null;
          }
          const res = await axios.get(targetUrl, {
            responseType: 'arraybuffer',
            headers: {
              Accept: '*/*',
              ...(isWahaInternal && this.apiKey
                ? { 'X-Api-Key': this.apiKey }
                : {}),
            },
            timeout: 30000,
          });
          const mime = String(
            res.headers['content-type'] || 'application/octet-stream',
          );
          let ext = this.getCleanExt(mime, 'jpg');
          // ponytail: ambil ekstensi audio/media dari URL jika MIME type bersifat generik
          if (ext === 'octet-stream' || ext === 'jpg' || ext === 'plain') {
            const urlMatch = targetUrl.match(
              /\.(ogg|oga|opus|mp3|wav|m4a|aac|mp4|webm|jpg|jpeg|png|webp|pdf)($|\?)/i,
            );
            if (urlMatch) {
              const matchedExt = urlMatch[1].toLowerCase();
              ext =
                matchedExt === 'oga' || matchedExt === 'opus'
                  ? 'ogg'
                  : matchedExt;
            }
          }
          return this.writeMediaBuffer(Buffer.from(res.data), mime, ext);
        }
      }

      return null;
    } catch (e: any) {
      this.logger.warn(
        `Could not download & store media ${messageId}: ${e.message}`,
      );
      return null;
    }
  }

  private writeMediaBuffer(
    buffer: Buffer,
    mimetype: string,
    ext: string,
  ): string | null {
    try {
      // ponytail: normalisasi oga & opus ke ogg agar kompatibel penuh pemutar HTML5 web browser
      const rawExt = (ext || '').replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
      const normalizedExt =
        rawExt === 'oga' || rawExt === 'opus' ? 'ogg' : rawExt;
      // SECURITY: izinkan hanya ekstensi media/dokumen aman agar tidak ada HTML/SVG/JS stored XSS
      const SAFE_EXTS = new Set([
        'jpg',
        'jpeg',
        'png',
        'webp',
        'gif',
        'mp4',
        'mov',
        'webm',
        'ogg',
        'mp3',
        'wav',
        'm4a',
        'aac',
        'pdf',
        'doc',
        'docx',
        'xls',
        'xlsx',
        'csv',
        'txt',
      ]);
      const cleanExt = SAFE_EXTS.has(normalizedExt) ? normalizedExt : 'bin';
      const uploadsPath = path.join(process.cwd(), 'uploads', 'incoming');
      if (!fs.existsSync(uploadsPath)) {
        fs.mkdirSync(uploadsPath, { recursive: true });
      }
      const filename = `${Date.now()}-${Math.round(Math.random() * 1e6)}.${cleanExt}`;
      const filePath = path.join(uploadsPath, filename);
      fs.writeFileSync(filePath, buffer);
      return `/uploads/incoming/${filename}`;
    } catch (e: any) {
      this.logger.warn(`Could not write media to disk: ${e.message}`);
      return null;
    }
  }

  async getQrCode(sessionName: string): Promise<any> {
    const url = `${this.baseUrl}/api/${sessionName}/auth/qr`;
    this.logger.debug(`[WAHA QR] Fetching QR: ${url}`);
    try {
      const response = await axios.get(url, {
        headers: { ...this.getHeaders(), Accept: 'image/png' },
        responseType: 'arraybuffer',
      });
      return response.data;
    } catch (error) {
      this.logger.error(
        `[WAHA QR] First attempt failed: ${error.message} (status: ${error.response?.status})`,
      );
      try {
        const fallbackUrl = `${this.baseUrl}/api/sessions/${sessionName}/auth/qr`;
        this.logger.debug(`[WAHA QR] Trying fallback: ${fallbackUrl}`);
        const fallbackResponse = await axios.get(fallbackUrl, {
          headers: { ...this.getHeaders(), Accept: 'image/png' },
          responseType: 'arraybuffer',
        });
        return fallbackResponse.data;
      } catch (innerError) {
        this.logger.error(
          `Failed to get QR code for session ${sessionName}: ${innerError.message} (status: ${innerError.response?.status})`,
        );
        throw innerError;
      }
    }
  }

  async restartSession(sessionName: string): Promise<any> {
    const url = `${this.baseUrl}/api/sessions/${encodeURIComponent(sessionName)}`;
    const requestConfig = { headers: this.getHeaders(), timeout: 15000 };
    const current = await axios.get(url, requestConfig).catch((error) => {
      if (error.response?.status === 404) return null;
      throw error;
    });
    if (!current) return this.startSession(sessionName);

    const updated = await axios.put(
      url,
      {
        name: sessionName,
        config: { ...current.data?.config, webhooks: this.sessionWebhooks() },
      },
      requestConfig,
    );
    // WAHA restarts running sessions after a configuration update.
    if (current.data?.status !== 'STOPPED') {
      return this.sessionWithoutConfig(updated.data);
    }
    const started = await axios.post(`${url}/start`, {}, requestConfig);
    return this.sessionWithoutConfig(started.data);
  }

  async stopSession(sessionName: string): Promise<any> {
    try {
      const response = await axios.post(
        `${this.baseUrl}/api/sessions/stop`,
        { name: sessionName },
        { headers: this.getHeaders() },
      );
      return this.sessionWithoutConfig(response.data);
    } catch (error) {
      this.logger.error(`Failed to stop session ${sessionName}`, error.message);
      throw error;
    }
  }

  async logoutSession(sessionName: string): Promise<any> {
    try {
      const response = await axios.post(
        `${this.baseUrl}/api/sessions/logout`,
        { name: sessionName },
        { headers: this.getHeaders(), timeout: 10000 },
      );
      // Pertahankan row WhatsappInstance (beserta relasi conversation/message & phone) saat disconnect rutin
      if (this.prisma.whatsappInstance?.updateMany) {
        try {
          await Promise.resolve(
            this.prisma.whatsappInstance.updateMany({
              where: { instanceName: sessionName },
              data: { status: 'STOPPED', qrCode: null },
            }),
          ).catch(() => null);
        } catch {
          // best-effort DB sync
        }
      }
      return this.sessionWithoutConfig(response.data);
    } catch (error: any) {
      this.logger.error(
        `Failed to logout session ${sessionName}: ${error.message}`,
      );
      throw error;
    }
  }

  // ponytail: hapus sesi dari WAHA; hanya abaikan 404 (memang sudah tidak ada di WAHA)
  async deleteSession(sessionName: string): Promise<any> {
    try {
      const response = await axios.delete(
        `${this.baseUrl}/api/sessions/${encodeURIComponent(sessionName)}`,
        { headers: this.getHeaders(), timeout: 10000 },
      );
      return this.sessionWithoutConfig(response.data);
    } catch (error: any) {
      if (error?.response?.status === 404) {
        this.logger.warn(
          `WAHA session ${sessionName} already absent (404), continuing.`,
        );
        return { deleted: true, notFoundInWaha: true };
      }
      this.logger.error(
        `Failed to delete WAHA session ${sessionName}: ${error.message}`,
      );
      throw error;
    }
  }
}
