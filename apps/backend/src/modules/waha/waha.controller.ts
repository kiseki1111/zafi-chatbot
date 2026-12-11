import {
  Controller,
  Get,
  Post,
  Delete,
  Body,
  Param,
  Query,
  Req,
  Res,
  Logger,
  StreamableFile,
  ForbiddenException,
  BadRequestException,
  BadGatewayException,
  InternalServerErrorException,
  Headers,
  Optional,
  UseGuards,
  OnApplicationBootstrap,
  OnApplicationShutdown,
} from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { ConfigService } from '@nestjs/config';
import { SkipThrottle, Throttle } from '@nestjs/throttler';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { WahaService } from './waha.service';
import { HrisAssistantRelayService } from './hris-assistant-relay.service';
import { HrisAssistantService } from '../../features/hris/hris-assistant.service';
import { AvailabilityService } from '../availability/availability.service';
import { PrismaService } from '../../core/prisma/prisma.service';
import { OmnichannelQueueService } from '../../core/omnichannel/omnichannel-queue.service';
import { IncomingMessage } from '../../core/omnichannel/interfaces/incoming-message.interface';
import { ChatStreamService } from '../chats/chat-stream.service';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { Public } from '../../common/decorators/public.decorator';
import { resolveTenantCapacity } from '../../features/web-dashboard/tenant/tenant.service';

@UseGuards(JwtAuthGuard)
@Controller('api/v1/waha')
export class WahaController
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(WahaController.name);

  // Queue for CLI Mock output
  private cliOutputQueue: any[] = [];

  onApplicationShutdown() {
    if (this.assistantDebounceMap.size > 0) {
      this.logger.warn(
        `[WahaController] Shutdown membatalkan ${this.assistantDebounceMap.size} buffer debounce Asisten HRD yang belum terkirim.`,
      );
    }
    for (const entry of this.assistantDebounceMap.values()) {
      clearTimeout(entry.timer);
    }
    this.assistantDebounceMap.clear();
  }

  private readonly assistantProcessingChain = new Map<string, Promise<void>>();

  private isSuperadmin(req: any): boolean {
    return Boolean(
      req?.user?.roles?.some((r: string) => String(r).toLowerCase() === 'superadmin') ||
        String(req?.user?.role || '').toLowerCase() === 'superadmin',
    );
  }

  private getUserRoles(req: any): string[] {
    if (Array.isArray(req?.user?.roles) && req.user.roles.length > 0) {
      return req.user.roles.map((r: any) => String(r).toLowerCase());
    }
    return req?.user?.role ? [String(req.user.role).toLowerCase()] : [];
  }

  private canAccessAssistantSessions(req: any): boolean {
    if (this.isSuperadmin(req)) return true;
    const roles = this.getUserRoles(req);
    return roles.some((r) =>
      ['manager', 'administrator', 'owner', 'admin'].includes(r),
    );
  }

  private isSafeSecretMatch(provided: unknown, expected: string): boolean {
    if (typeof provided !== 'string' || !expected) return false;
    const a = Buffer.from(provided, 'utf8');
    const b = Buffer.from(expected, 'utf8');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  }

  private sanitizeWebhookLogPayload(payload: any, sessionName: string) {
    const event = payload?.event || 'unknown';
    const base: Record<string, any> = {
      event,
      session: sessionName,
      ...(payload?.id ? { eventId: payload.id } : {}),
      ...(payload?.timestamp ? { timestamp: payload.timestamp } : {}),
      ...(payload?.engine || payload?.environment?.engine
        ? { engine: payload.engine || payload.environment?.engine }
        : {}),
    };
    if (payload?.environment && typeof payload.environment === 'object') {
      base.environment = {
        ...(payload.environment.tier ? { tier: payload.environment.tier } : {}),
        ...(payload.environment.engine ? { engine: payload.environment.engine } : {}),
        ...(payload.environment.browser ? { browser: payload.environment.browser } : {}),
        ...(payload.environment.version ? { version: payload.environment.version } : {}),
        ...(payload.environment.platform ? { platform: payload.environment.platform } : {}),
      };
    }

    const inner = payload?.payload;
    if (event === 'session.status' && inner) {
      base.status = inner.status;
      const reason = inner.reason || inner.engine?.reason || inner.error;
      if (reason) base.reason = reason;
      if (Array.isArray(inner.statuses)) {
        base.transitions = inner.statuses.length;
      }
      if (inner.me?.id) {
        base.phone = String(inner.me.id).replace(/@(c\.us|s\.whatsapp\.net|lid)$/i, '');
      }
    } else if ((event === 'message' || event === 'message.any') && inner) {
      base.message = {
        msgId: inner.id?._serialized || inner.id || null,
        fromMe: Boolean(inner.fromMe),
        type: inner.type || 'unknown',
        timestamp: inner.timestamp || null,
        hasMedia: Boolean(inner.hasMedia || inner.media?.url || inner.mediaUrl),
        mimetype: inner.media?.mimetype || inner._data?.mimetype || null,
        bodyLength: typeof inner.body === 'string' ? inner.body.length : 0,
        hasQuotedMsg: Boolean(inner.hasQuotedMsg),
        ack: inner.ack ?? null,
      };
    } else if (event === 'message.ack' && inner) {
      base.ack = {
        msgId: inner.id?._serialized || inner.id || null,
        ack: inner.ack,
        ackName: inner.ackName || null,
      };
    } else if ((event === 'call.received' || event === 'call') && inner) {
      base.call = {
        callId: inner.id || null,
        isVideo: Boolean(inner.isVideo),
        isGroup: Boolean(inner.isGroup),
      };
    } else if (event === 'presence.update' && inner) {
      base.presence = {
        presencesCount: Array.isArray(inner.presences) ? inner.presences.length : 0,
      };
    }
    return base;
  }

  private getAssistantSessionConfig(sessionName: string): {
    hrdSession: string | null;
    isAssistant: boolean;
  } {
    const hrdSession = this.hrisAssistantRelay?.dedicatedSession?.() || null;
    const isAssistant =
      sessionName.startsWith('asisten-') ||
      Boolean(hrdSession && sessionName === hrdSession);
    return { hrdSession, isAssistant };
  }

  // ponytail: dedupe webhook retry / recovery agar satu pesan customer tidak diproses AI dua kali
  private processedInbound = new Map<string, number>();
  private claimInboundMessage(sessionName: string, msgId?: string): boolean {
    if (!msgId || msgId === 'unknown') return true;
    const key = `${sessionName}:${msgId}`;
    const now = Date.now();
    for (const [k, ts] of this.processedInbound) {
      if (now - ts > 10 * 60 * 1000) this.processedInbound.delete(k);
    }
    if (this.processedInbound.has(key)) return false;
    this.processedInbound.set(key, now);
    return true;
  }

  // Buffer debounce 15 detik untuk sesi Asisten HRIS (menggabungkan chat beruntun + efek mengetik seperti Chatbot CS)
  private readonly assistantDebounceMap = new Map<
    string,
    {
      texts: string[];
      timer: NodeJS.Timeout;
      media?: { messageType?: string; mediaUrl?: string | null };
    }
  >();

  constructor(
    private readonly wahaService: WahaService,
    private readonly prisma: PrismaService,
    private readonly omnichannelQueue: OmnichannelQueueService,
    @Optional() private readonly availabilityService?: AvailabilityService,
    @Optional() private readonly configService?: ConfigService,
    @Optional() private readonly hrisAssistantRelay?: HrisAssistantRelayService,
    @Optional() private readonly hrisAssistant?: HrisAssistantService,
  ) {}

  async onApplicationBootstrap() {
    if (process.env.NODE_ENV === 'test') return;
    // ponytail: recover customer messages from the last 5 minutes that had no bot reply (due to container restart)
    setTimeout(() => {
      this.recoverUnrepliedMessages().catch((e) =>
        this.logger.warn(
          `[Waha Startup Recovery] Gagal recover pesan tertinggal: ${e.message}`,
        ),
      );
      this.cleanDuplicateContacts().catch((e) =>
        this.logger.warn(
          `[Self-Healing] Gagal membersihkan kontak duplikat: ${e.message}`,
        ),
      );
    }, 3000);
  }

  // ponytail: self-healing cleanup for duplicate blank contacts (0 messages/notes) caused by outbound webhooks
  private async cleanDuplicateContacts() {
    try {
      // ponytail: scope per tenant agar tidak menghapus kontak tenant lain dengan nomor sama
      const duplicates = await this.prisma.contact.groupBy({
        by: ['phone', 'tenantId'],
        _count: { phone: true },
        having: { phone: { _count: { gt: 1 } } },
      });

      for (const dup of duplicates) {
        const contacts = await this.prisma.contact.findMany({
          where: { phone: dup.phone, tenantId: dup.tenantId },
          include: {
            conversations: {
              include: {
                messages: { select: { id: true } },
              },
            },
          },
        });

        // Urutkan: kontak dengan pesan terbanyak / data CRM terkaya diprioritaskan
        const sorted = contacts.sort((a, b) => {
          const aMsgs = a.conversations.reduce(
            (sum, c) => sum + c.messages.length,
            0,
          );
          const bMsgs = b.conversations.reduce(
            (sum, c) => sum + c.messages.length,
            0,
          );
          const aScore =
            (aMsgs > 0 ? 10 : 0) +
            (a.notes ? 5 : 0) +
            (a.status !== 'NEW' ? 3 : 0);
          const bScore =
            (bMsgs > 0 ? 10 : 0) +
            (b.notes ? 5 : 0) +
            (b.status !== 'NEW' ? 3 : 0);
          return bScore - aScore;
        });

        const toRemove = sorted.slice(1);
        for (const extra of toRemove) {
          const extraMsgs = extra.conversations.reduce(
            (sum, c) => sum + c.messages.length,
            0,
          );
          if (extraMsgs === 0) {
            await this.prisma.contact
              .delete({ where: { id: extra.id } })
              .catch(() => null);
            this.logger.log(
              `[Self-Healing] Hapus kontak duplikat kosong: ${dup.phone} (ID: ${extra.id})`,
            );
          }
        }
      }
    } catch (e) {
      this.logger.debug(`cleanDuplicateContacts error: ${e.message}`);
    }
  }

  // ponytail: cron worker berjalan setiap 30 detik untuk memastikan chat yang belum terbalas
  // (karena WAHA offline, LLM timeout, restart container) PASTI terkirim ke customer
  @Cron('*/30 * * * * *')
  async handleUnrepliedMessagesRecoveryCron() {
    if (process.env.NODE_ENV === 'test') return;
    await this.recoverUnrepliedMessages().catch((e) =>
      this.logger.debug(`[Recovery Cron] Skip: ${e.message}`),
    );
  }

  private async recoverUnrepliedMessages() {
    const { hrdSession } = this.getAssistantSessionConfig('');
    const assistantExclude = [
      { instanceName: { not: 'CLI_TEST_SESSION' } },
      { instanceName: { not: { startsWith: 'asisten-' } } },
      ...(hrdSession ? [{ instanceName: { not: hrdSession } }] : []),
    ];
    // 1. Recover pesan berstatus PENDING_RETRY yang sempat gagal dikirim ke WAHA
    try {
      const pendingRetryMessages = await this.prisma.message.findMany({
        where: {
          status: 'PENDING_RETRY',
          senderType: 'bot',
          conversation: { AND: assistantExclude },
        },
        include: {
          conversation: {
            include: { contact: true },
          },
        },
        take: 10,
      });

      for (const pMsg of pendingRetryMessages) {
        const sessionName = pMsg.conversation?.instanceName;
        const targetPhone = pMsg.conversation?.contact?.phone;
        if (!sessionName || !targetPhone) continue;

        const targetSender = targetPhone.includes('@')
          ? targetPhone
          : `${targetPhone}@c.us`;

        const meta = (pMsg.metadata as any) || {};
        const mediaUrl = meta.mediaUrl;

        try {
          let sendRes: any = null;
          if (pMsg.messageType === 'image' && mediaUrl) {
            sendRes = await this.wahaService.sendMedia(
              sessionName,
              targetSender,
              mediaUrl,
              meta.caption || '',
            );
          } else if (pMsg.messageType === 'video' && mediaUrl) {
            sendRes = await this.wahaService.sendVideo(
              sessionName,
              targetSender,
              mediaUrl,
              meta.caption || '',
            );
          } else if (pMsg.content) {
            sendRes = await this.wahaService.sendMessage(
              sessionName,
              targetSender,
              pMsg.content,
            );
          }

          if (sendRes?.devGuarded) {
            await this.prisma.message
              .update({
                where: { id: pMsg.id },
                data: { status: 'ERROR' },
              })
              .catch(() => null);
            continue;
          }

          const rawSentId = sendRes?.id?._serialized || sendRes?.id;
          const sentId =
            typeof rawSentId === 'string' && rawSentId ? rawSentId : undefined;
          try {
            const confirmedRetry = await this.prisma.message.update({
              where: { id: pMsg.id },
              data: sentId
                ? { wahaMessageId: sentId, status: 'SENT' }
                : { status: 'SENT' },
            });
            ChatStreamService.getInstance()?.emit({
              type: 'message',
              data: {
                conversationId: pMsg.conversationId,
                instanceName: sessionName,
                tenantId: pMsg.conversation?.contact?.tenantId || null,
                message: confirmedRetry,
              },
            });
          } catch (e: any) {
            if (e.code === 'P2002') {
              await this.prisma.message
                .delete({ where: { id: pMsg.id } })
                .catch(() => null);
            }
          }
          this.logger.log(
            `[Waha Self-Healing] Berhasil mengirimkan ulang pesan tertunda (${pMsg.id}) ke ${targetSender}`,
          );
        } catch (e: any) {
          // Tetap simpan status PENDING_RETRY untuk siklus cron berikutnya
          this.logger.debug(
            `[Waha Self-Healing] Retry pesan ${pMsg.id} masih gagal: ${e.message}`,
          );
        }
      }
    } catch (e: any) {
      this.logger.debug(`[Waha Recovery] Error scanning retry messages: ${e.message}`);
    }

    // Persisted claim states make recovery safe across API replicas and restarts.
    const staleProcessingBefore = new Date(Date.now() - 5 * 60 * 1000);
    // A crash after reply delivery may have an ambiguous WAHA outcome. Mark it
    // failed for operator review instead of generating and sending the reply again.
    await this.prisma.message.updateMany({
      where: {
        processingState: 'REPLY_STARTED',
        processingUpdatedAt: { lt: staleProcessingBefore },
        senderType: 'customer',
        conversation: { mode: 'bot', AND: assistantExclude },
      },
      data: { processingState: 'FAILED', processingUpdatedAt: new Date() },
    });
    await this.prisma.message.updateMany({
      where: {
        processingState: 'PROCESSING',
        processingUpdatedAt: { lt: staleProcessingBefore },
        senderType: 'customer',
        conversation: { mode: 'bot', AND: assistantExclude },
      },
      data: { processingState: 'QUEUED', processingUpdatedAt: new Date() },
    });

    const queuedMessages = await this.prisma.message.findMany({
      where: {
        processingState: 'QUEUED',
        senderType: 'customer',
        conversation: {
          mode: 'bot',
          AND: assistantExclude,
          contact: { phone: { not: { contains: 'broadcast' } } },
        },
      },
      include: { conversation: { include: { contact: true } } },
      orderBy: { createdAt: 'asc' },
      take: 100,
    });

    for (const inbound of queuedMessages) {
      const conv = inbound.conversation;
      const phone = conv?.contact?.phone;
      if (!conv || !phone) continue;

      const targetSender = phone.includes('@') ? phone : `${phone}@c.us`;
      this.logger.log(
        `[Waha Startup Recovery] Memulihkan pesan inbound ${inbound.id} di sesi ${conv.instanceName}.`,
      );

      const incomingMessage: IncomingMessage = {
        senderId: targetSender,
        text: inbound.content || '',
        provider: 'WAHA',
        sessionName: conv.instanceName,
        inboundMessages: [{ id: inbound.id, text: inbound.content || '' }],
        replyCallback: async (reply) => {
          if (!reply.text) return;
          const botMsg = await this.prisma.message.create({
            data: {
              conversationId: conv.id,
              senderType: 'bot',
              messageType: 'text',
              content: reply.text,
              status: 'PENDING',
            },
          });
          await this.prisma.conversation.update({
            where: { id: conv.id },
            data: { lastMessageAt: new Date() },
          });

          try {
            const sendRes = await this.wahaService.sendMessage(
              conv.instanceName,
              targetSender,
              reply.text,
            );
            if (sendRes?.devGuarded) {
              await this.prisma.message.update({
                where: { id: botMsg.id },
                data: { status: 'ERROR' },
              });
              return;
            }
            const rawId = sendRes?.id?._serialized || sendRes?.id;
            const sentId = typeof rawId === 'string' && rawId ? rawId : undefined;
            const confirmed = await this.prisma.message.update({
              where: { id: botMsg.id },
              data: sentId
                ? { wahaMessageId: sentId, status: 'SENT' }
                : { status: 'SENT' },
            });
            ChatStreamService.getInstance()?.emit({
              type: 'message',
              data: {
                conversationId: conv.id,
                instanceName: conv.instanceName,
                tenantId: conv.contact?.tenantId || null,
                message: confirmed,
              },
            });
          } catch (error: any) {
            await this.prisma.message.update({
              where: { id: botMsg.id },
              data: { status: 'PENDING_RETRY' },
            }).catch(() => null);
            throw error;
          }
        },
      };
      this.omnichannelQueue.enqueue(incomingMessage);
    }
  }

  @Throttle({ default: { ttl: 60000, limit: 15 } })
  @Post('instances')
  async createInstance(
    @Body('name') name: string,
    @Body('channelAccountId') channelAccountId?: string,
    @Body('tenantId') tenantId?: string,
    @Body('purpose') purpose?: string,
    @Req() req?: any,
  ) {
    try {
      if (!name || !name.trim()) {
        throw new BadRequestException('Nama sesi bot WhatsApp wajib diisi');
      }

      if (req?.user?.hasSubscription === false) {
        throw new ForbiddenException(
          'Langganan aktif diperlukan untuk mengelola sesi WhatsApp.',
        );
      }

      const cleanName = name.trim().replace(/\s+/g, '-').toLowerCase();

      const isSuper = this.isSuperadmin(req);
      const canManageAssistant = this.canAccessAssistantSessions(req);
      const hrdSession = this.hrisAssistantRelay?.dedicatedSession?.() || null;
      const isAssistantName =
        cleanName.startsWith('asisten-') ||
        Boolean(hrdSession && cleanName === hrdSession.toLowerCase());

      if (purpose === 'cs' && isAssistantName) {
        throw new BadRequestException(
          'Nama sesi Chatbot CS tidak boleh menggunakan awalan "asisten-".',
        );
      }

      if (isAssistantName && !canManageAssistant) {
        throw new ForbiddenException(
          'Hanya Manager atau Administrator yang dapat membuat sesi Asisten HRD.',
        );
      }

      const effectiveTenantId = isSuper
        ? tenantId && tenantId !== 'undefined' && tenantId !== 'null'
          ? tenantId
          : req?.user?.tenantId
        : req?.user?.tenantId;
      if (!isSuper && !effectiveTenantId) {
        throw new ForbiddenException(
          'Akun Anda tidak terhubung dengan tenant manapun.',
        );
      }

      if (isAssistantName) {
        if (!effectiveTenantId) {
          throw new BadRequestException(
            'Sesi Asisten HRD harus terikat pada tenant tertentu.',
          );
        }
        const existingAssistant = this.prisma.whatsappInstance?.findFirst
          ? await this.prisma.whatsappInstance
              .findFirst({
                where: {
                  tenantId: effectiveTenantId,
                  instanceName: { startsWith: 'asisten-' },
                },
              })
              .catch(() => null)
          : null;

        if (existingAssistant && existingAssistant.instanceName !== cleanName) {
          throw new BadRequestException(
            `Tenant ini sudah memiliki sesi Asisten (${existingAssistant.instanceName}). Tidak dapat membuat sesi asisten tambahan.`,
          );
        }

        if (!existingAssistant) {
          const expectedShort = `asisten-${effectiveTenantId.slice(0, 8).toLowerCase()}`;
          const expectedFull = `asisten-${effectiveTenantId.toLowerCase()}`;
          if (cleanName !== expectedShort && cleanName !== expectedFull) {
            throw new BadRequestException(
              `Nama sesi Asisten harus sesuai identitas tenant (${expectedShort}) dan tidak dapat dibuat bebas.`,
            );
          }
        }
      }

      // Cek apakah nama instance sudah digunakan oleh tenant lain atau belum tertaut
      const existing = await this.prisma.whatsappInstance.findUnique({
        where: { instanceName: cleanName },
      });

      if (existing && !isSuper && existing.tenantId !== effectiveTenantId) {
        throw new BadRequestException(
          `Nama sesi "${cleanName}" sudah digunakan atau belum tertaut ke akun Anda. Silakan pilih nama lain.`,
        );
      }

      // ponytail: validasi batas kuota nomor WhatsApp CS per tier (sesi asisten-* terpisah)
      if (effectiveTenantId && !isAssistantName) {
        const tenant = this.prisma.tenant?.findUnique
          ? await Promise.resolve(
              this.prisma.tenant.findUnique({
                where: { id: effectiveTenantId },
              }),
            ).catch(() => null)
          : null;
        if (tenant) {
          const capacity = resolveTenantCapacity(tenant.metadata);
          if (!capacity.isDeveloper && capacity.planKey !== null) {
            const instanceCount = this.prisma.whatsappInstance?.count
              ? ((await Promise.resolve(
                  this.prisma.whatsappInstance.count({
                    where: {
                      tenantId: effectiveTenantId,
                      instanceName: { not: { startsWith: 'asisten-' } },
                    },
                  }),
                ).catch(() => 0)) ?? 0)
              : 0;
            if (instanceCount >= capacity.maxWhatsapp) {
              throw new BadRequestException(
                `Batas kuota nomor WhatsApp (${capacity.maxWhatsapp} nomor) untuk paket ${capacity.planName} telah tercapai. Silakan tingkatkan paket Anda.`,
              );
            }
          }
        }
      }

      return await this.wahaService.startSession(
        cleanName,
        channelAccountId,
        effectiveTenantId,
      );
    } catch (error) {
      if (error instanceof ForbiddenException || error instanceof BadRequestException) {
        throw error;
      }
      if (error.response?.status === 422) {
        this.logger.warn(`Session ${name} already exists or is invalid.`);
        return {
          message:
            'Session already running or invalid state. Ignoring start command.',
          status: 'ignored',
        };
      }
      throw error;
    }
  }

  private async ensureInstanceBelongsToUserTenant(
    instanceName: string,
    req: any,
  ) {
    if (this.isSuperadmin(req)) return;

    if (req?.user?.hasSubscription === false) {
      throw new ForbiddenException(
        'Akses ditolak: Langganan aktif diperlukan.',
      );
    }

    const { isAssistant } = this.getAssistantSessionConfig(
      instanceName.toLowerCase(),
    );
    if (isAssistant && !this.canAccessAssistantSessions(req)) {
      throw new ForbiddenException(
        'Akses ditolak: Sesi Asisten HRD hanya dapat dikelola oleh Manager atau Administrator.',
      );
    }

    const tenantId = req?.user?.tenantId;
    if (!tenantId) {
      throw new ForbiddenException(
        'Akses ditolak: Akun Anda tidak terhubung dengan tenant manapun',
      );
    }
    const instance = await this.prisma.whatsappInstance.findUnique({
      where: { instanceName },
    });
    // SECURITY: instance tanpa tenantId hanya boleh diakses superadmin.
    // Sebelumnya, instance null-tenant lolos cek ownership dan bisa diakses tenant mana pun.
    if (!instance || instance.tenantId === null) {
      throw new ForbiddenException(
        'Akses ditolak: Sesi WAHA tidak terikat tenant tertentu',
      );
    }
    if (instance.tenantId !== tenantId) {
      throw new ForbiddenException(
        'Akses ditolak: Sesi WAHA ini milik akun lain',
      );
    }
  }

  @Get('contacts/check-exists')
  async checkContactExists(
    @Query('phone') phone: string,
    @Query('session') session?: string,
    @Req() req?: any,
  ) {
    if (!phone) {
      throw new BadRequestException('Parameter phone wajib diisi');
    }
    if (req?.user?.hasSubscription === false) {
      throw new ForbiddenException('Langganan aktif diperlukan.');
    }

    const clean = (phone || '').replace(/\D/g, '').replace(/^0/, '62');
    if (clean.length < 8) {
      return { exists: false, message: 'Nomor telepon terlalu pendek' };
    }

    // Cari sesi WAHA milik tenant ini yang sedang WORKING
    let sessionName = session;
    if (sessionName) {
      await this.ensureInstanceBelongsToUserTenant(sessionName, req);
    } else {
      const tenantId = req?.user?.tenantId;
      if (tenantId) {
        const tenantInst = await this.prisma.whatsappInstance.findFirst({
          where: { tenantId, status: 'WORKING' },
        });
        sessionName = tenantInst?.instanceName;
      }
      if (!sessionName) {
        return {
          exists: null,
          checked: false,
          reason: 'NO_ACTIVE_SESSION',
          message: 'Belum ada sesi WhatsApp milik perusahaan Anda yang terhubung untuk memeriksa nomor.',
        };
      }
    }

    return this.wahaService.checkNumberExists(sessionName, clean);
  }

  @Throttle({ default: { ttl: 60000, limit: 20 } })
  @Post('instances/:id/restart')
  async restartInstance(@Param('id') id: string, @Req() req: any) {
    await this.ensureInstanceBelongsToUserTenant(id, req);
    return this.wahaService.restartSession(id);
  }

  @Throttle({ default: { ttl: 60000, limit: 20 } })
  @Post('instances/:id/stop')
  async stopInstance(@Param('id') id: string, @Req() req: any) {
    await this.ensureInstanceBelongsToUserTenant(id, req);
    return this.wahaService.stopSession(id);
  }

  @Throttle({ default: { ttl: 60000, limit: 20 } })
  @Post('instances/:id/logout')
  async logoutInstance(@Param('id') id: string, @Req() req: any) {
    await this.ensureInstanceBelongsToUserTenant(id, req);
    return this.wahaService.logoutSession(id);
  }

  @Throttle({ default: { ttl: 60000, limit: 15 } })
  @Delete('instances/:id')
  async deleteInstance(@Param('id') id: string, @Req() req: any) {
    await this.ensureInstanceBelongsToUserTenant(id, req);

    try {
      await this.wahaService.logoutSession(id);
    } catch (e: any) {
      const status = e?.response?.status;
      if (status !== 404 && status !== 422) {
        this.logger.warn(
          `Logout before delete for session ${id} failed (${status || e.message}), proceeding to deleteSession`,
        );
      }
    }

    // Hapus dari WAHA terlebih dahulu; batalkan penghapusan DB bila WAHA gagal agar tidak ada hasil parsial
    try {
      await this.wahaService.deleteSession(id);
    } catch (e: any) {
      throw new BadGatewayException(
        `Gagal menghapus sesi ${id} di WAHA: ${e?.message || 'WAHA unavailable'}. Data riwayat di database tidak dihapus.`,
      );
    }

    try {
      await this.prisma.whatsappInstance.delete({ where: { instanceName: id } });
    } catch (e: any) {
      if (e?.code !== 'P2025') {
        throw e;
      }
    }
    return { success: true };
  }

  @SkipThrottle()
  @Get('instances')
  async getInstances(@Req() req: any) {
    const isSuper = this.isSuperadmin(req);
    const tenantId = isSuper
      ? req.query?.tenantId &&
        req.query.tenantId !== 'undefined' &&
        req.query.tenantId !== 'null'
        ? req.query.tenantId
        : req.user?.tenantId
      : req.user?.tenantId;
    // SECURITY: non-superadmin tanpa tenant tidak boleh melihat semua sesi
    if (!isSuper && !tenantId) return [];
    const sessions = await this.wahaService.getSessions(tenantId);
    if (!this.canAccessAssistantSessions(req) && Array.isArray(sessions)) {
      return sessions.filter(
        (s: any) =>
          !this.getAssistantSessionConfig(
            String(s?.instanceName || s?.name || '').toLowerCase(),
          ).isAssistant,
      );
    }
    return sessions;
  }

  // Endpoint baru: ambil langsung dari database (bukan dari WAHA API)
  // Opsional: filter by tenantId jika diberikan
  @SkipThrottle()
  @Get('instances/db')
  async getInstancesFromDb(@Req() req: any) {
    const isSuper = this.isSuperadmin(req);
    const canSeeAssistant = this.canAccessAssistantSessions(req);
    const tenantId = isSuper
      ? req.query?.tenantId &&
        req.query.tenantId !== 'undefined' &&
        req.query.tenantId !== 'null'
        ? req.query.tenantId
        : req.user?.tenantId
      : req.user?.tenantId;

    // SECURITY: non-superadmin tanpa tenant tidak boleh melihat semua instance
    if (!isSuper && !tenantId) return [];

    const { hrdSession } = this.getAssistantSessionConfig('');
    // Jika non-superadmin atau ada tenantId, filter hanya instance untuk tenant tersebut
    const where: any = tenantId ? { tenantId } : {};
    if (!canSeeAssistant) {
      where.AND = [
        { instanceName: { not: { startsWith: 'asisten-' } } },
        ...(hrdSession ? [{ instanceName: { not: hrdSession } }] : []),
      ];
    }

    const rawInstances = await this.prisma.whatsappInstance.findMany({
      where,
      orderBy: { createdAt: 'desc' },
    });
    const instances = canSeeAssistant
      ? rawInstances
      : rawInstances.filter(
          (inst) =>
            !this.getAssistantSessionConfig(
              String(inst?.instanceName || '').toLowerCase(),
            ).isAssistant,
        );

    return Promise.all(
      instances.map(async (inst) => {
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

        const lastWebhook = this.prisma.webhookLog?.findFirst
          ? await Promise.resolve(
              this.prisma.webhookLog.findFirst({
                where: { instanceName: inst.instanceName },
                orderBy: { createdAt: 'desc' },
                select: { event: true, createdAt: true },
              }),
            ).catch(() => null)
          : null;

        return {
          ...inst,
          messagesCount: botMessages.length,
          tokensUsed: sessionTokens,
          estimatedCostIdr,
          lastWebhookAt: lastWebhook?.createdAt ?? null,
          lastWebhookEvent: lastWebhook?.event ?? null,
        };
      }),
    );
  }

  @Throttle({ default: { ttl: 60000, limit: 60 } })
  @Get('instances/:id/status')
  async getInstanceStatus(
    @Param('id') id: string,
    @Query('lightweight') lightweight?: string,
    @Req() req?: any,
  ) {
    await this.ensureInstanceBelongsToUserTenant(id, req);
    if (lightweight === '1' || lightweight === 'true') {
      return this.wahaService.getLiveStatus(id);
    }
    return this.wahaService.getSession(id);
  }

  @Throttle({ default: { ttl: 60000, limit: 30 } })
  @Get('instances/:id/qr')
  async getQrCode(
    @Param('id') id: string,
    @Req() req: any,
    @Res() res: any,
  ) {
    await this.ensureInstanceBelongsToUserTenant(id, req);
    res.setHeader(
      'Cache-Control',
      'no-store, no-cache, must-revalidate, private',
    );
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
    try {
      const qrBuffer = await this.wahaService.getQrCode(id);
      res.setHeader('Content-Type', 'image/png');
      res.setHeader('Content-Disposition', `inline; filename="qr-${id}.png"`);
      return res.send(Buffer.from(qrBuffer));
    } catch (error) {
      this.logger.warn(`QR code for ${id} not available: ${error.message}`);
      return res.status(error.response?.status || 404).send({
        error:
          error.message || 'QR Code belum tersedia atau server WAHA offline.',
      });
    }
  }

  // SECURITY: endpoint ini dulu @Public() — siapa pun yang menebak session+messageId
  // bisa ambil media WhatsApp milik tenant lain. Sekarang wajib login + cek kepemilikan tenant.
  @SkipThrottle()
  @Get('media/:session/:messageId')
  async getMedia(
    @Param('session') session: string,
    @Param('messageId') messageId: string,
    @Req() req: any,
    @Res() res: any,
  ) {
    // Di luar try/catch: biar ForbiddenException lempar 403 asli, bukan ketangkep jadi 500 di bawah.
    await this.ensureInstanceBelongsToUserTenant(session, req);
    try {
      const media = await this.wahaService.getMediaFile(session, messageId);
      if (!media || !media.data) {
        return res.status(404).send({ error: 'Media not found' });
      }
      res.setHeader('Content-Type', media.mimetype || 'image/jpeg');
      res.setHeader('Content-Disposition', 'inline');
      return res.send(media.data);
    } catch (error) {
      this.logger.warn(`Failed to proxy media ${messageId}: ${error.message}`);
      return res.status(error.response?.status || 500).send({
        error: error.message,
      });
    }
  }

  // SECURITY: endpoint ini dulu @Public() — proxy file WAHA tanpa auth sama sekali.
  // Sekarang wajib login; kalau segmen pertama path cocok dengan instanceName yang ada,
  // kepemilikan tenant juga diverifikasi (path WAHA lazimnya `${session}/${messageId}`).
  @SkipThrottle()
  @Get('files/*')
  async proxyWahaFile(@Req() req: any, @Res() res: any) {
    const idx = req.url.indexOf('/files/');
    const pathPart =
      idx !== -1 ? req.url.substring(idx + '/files/'.length) : '';
    const firstSegment = decodeURIComponent(pathPart.split('/')[0] || '');
    if (!firstSegment) {
      throw new ForbiddenException('Akses ditolak: Sesi WAHA tidak valid');
    }
    const maybeInstance =
      (await this.prisma.whatsappInstance
        .findFirst({
          where: { instanceName: { equals: firstSegment, mode: 'insensitive' } },
        })
        .catch(() => null)) ||
      (await this.prisma.whatsappInstance.findUnique({
        where: { instanceName: firstSegment },
      }));
    const isSuper =
      req?.user?.roles?.some((r: string) => r?.toLowerCase() === 'superadmin') ||
      req?.user?.role?.toLowerCase() === 'superadmin';
    if (!maybeInstance && !isSuper) {
      throw new ForbiddenException('Akses ditolak: Sesi WAHA tidak dikenal');
    }
    if (maybeInstance) {
      // Di luar try/catch: biar ForbiddenException lempar 403 asli, bukan ketangkep jadi 404 di bawah.
      await this.ensureInstanceBelongsToUserTenant(
        maybeInstance.instanceName,
        req,
      );
    }
    try {
      const file = await this.wahaService.getMediaStreamOrBuffer(pathPart);
      if (!file || !file.data) {
        return res.status(404).send({ error: 'File not found' });
      }
      res.setHeader(
        'Content-Type',
        file.mimetype || 'application/octet-stream',
      );
      res.setHeader('Accept-Ranges', 'bytes');
      res.setHeader('Content-Disposition', 'inline');
      return res.send(file.data);
    } catch (e: any) {
      return res
        .status(e.response?.status || 404)
        .send({ error: 'File not found' });
    }
  }

  @Post('instances/:id/send')
  async sendMessage(
    @Param('id') id: string,
    @Body() body: { chatId: string; text: string },
    @Req() req: any,
  ) {
    await this.ensureInstanceBelongsToUserTenant(id, req);
    const inst = await this.prisma.whatsappInstance.findUnique({
      where: { instanceName: id },
    });
    const tenantId = inst?.tenantId || null;

    let contact = await this.prisma.contact.findFirst({
      where: {
        phone: body.chatId,
        ...(tenantId ? { tenantId } : {}),
      },
    });
    if (!contact) {
      contact = await this.prisma.contact.create({
        data: { name: body.chatId, phone: body.chatId, tenantId },
      });
    }

    // 1. Create Conversation if not exists
    const conversation = await this.prisma.conversation.upsert({
      where: {
        instanceName_contactId: { instanceName: id, contactId: contact.id },
      },
      update: { lastMessageAt: new Date() },
      create: { instanceName: id, contactId: contact.id, unreadCount: 0 },
    });

    // 2. Create Message as PENDING
    const dbMsg = await this.prisma.message.create({
      data: {
        conversationId: conversation.id,
        senderType: 'agent', // or user
        messageType: 'text',
        content: body.text,
        status: 'PENDING',
      },
    });

    // 3. Send to WAHA synchronously so caller knows if delivery failed
    let result: any;
    try {
      result = await this.wahaService.sendMessage(id, body.chatId, body.text);
    } catch (e: any) {
      await this.prisma.message
        .update({
          where: { id: dbMsg.id },
          data: { status: 'ERROR' },
        })
        .catch(() => null);
      throw new BadGatewayException({
        message:
          'Gagal mengirim pesan ke WhatsApp. Pastikan sesi WhatsApp aktif dan terhubung.',
        messageId: dbMsg.id,
      });
    }

    if (result?.devGuarded) {
      await this.prisma.message
        .update({
          where: { id: dbMsg.id },
          data: { status: 'ERROR' },
        })
        .catch(() => null);
      throw new BadGatewayException({
        message:
          'Pengiriman diblokir oleh WAHA_DEV_TEST_PHONE (mode simulasi dev, pesan tidak dikirim ke WhatsApp).',
        devGuarded: true,
        messageId: dbMsg.id,
      });
    }

    const rawId = result?.id?._serialized || result?.id;
    const wahaMessageId =
      typeof rawId === 'string' && rawId ? rawId : undefined;

    let confirmedMsg: any = null;
    try {
      confirmedMsg = await this.prisma.message.update({
        where: { id: dbMsg.id },
        data: {
          status: 'SENT',
          ...(wahaMessageId ? { wahaMessageId } : {}),
        },
      });
    } catch (e: any) {
      if (e.code === 'P2002' && wahaMessageId) {
        await this.prisma.message
          .delete({ where: { id: dbMsg.id } })
          .catch(() => null);
        const existing = await this.prisma.message
          .findUnique?.({ where: { wahaMessageId } })
          .catch(() => null);
        if (existing) {
          confirmedMsg = existing;
        }
      }
      if (!confirmedMsg) {
        this.logger.error(
          `[WahaController] Pesan ${dbMsg.id} sudah terkirim ke WAHA (wahaMessageId=${wahaMessageId || '-'}) tetapi gagal menyimpan status SENT ke DB: ${e?.message || e}`,
        );
        throw new InternalServerErrorException({
          message:
            'Pesan sudah terkirim ke WhatsApp, tetapi gagal menyimpan status terkirim ke database. Jangan kirim ulang sebelum memeriksa riwayat.',
          messageId: dbMsg.id,
          ...(wahaMessageId ? { wahaMessageId } : {}),
          sentViaWaha: true,
          statusPersisted: false,
        });
      }
    }

    await this.prisma.conversation
      .update({
        where: { id: conversation.id },
        data: { lastMessageAt: new Date() },
      })
      .catch(() => null);

    ChatStreamService.getInstance()?.emit({
      type: 'message',
      data: {
        conversationId: conversation.id,
        instanceName: id,
        tenantId,
        message: confirmedMsg,
      },
    });

    return {
      success: true,
      messageId: confirmedMsg.id,
      status: confirmedMsg.status,
      message: confirmedMsg,
    };
  }

  @Throttle({ default: { ttl: 60000, limit: 30 } })
  @Get('instances/:id/logs')
  async getLogs(@Param('id') id: string, @Req() req: any) {
    // SECURITY (Issue 12): Pastikan instance milik tenant pemanggil (kecuali superadmin)
    await this.ensureInstanceBelongsToUserTenant(id, req);
    return this.prisma.webhookLog.findMany({
      where: { instanceName: id },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
  }

  @Get('cli-poll')
  async cliPoll(@Req() req: any) {
    // SECURITY (Issue 12): Hanya superadmin atau development yang boleh membaca/mengosongkan CLI queue
    const isSuper =
      req?.user?.roles?.some((r: string) => r?.toLowerCase() === 'superadmin') ||
      req?.user?.role?.toLowerCase() === 'superadmin';
    if (!isSuper && process.env.NODE_ENV === 'production') {
      throw new ForbiddenException(
        'Akses ditolak: Endpoint CLI poll hanya untuk superadmin/debug',
      );
    }
    const messages = [...this.cliOutputQueue];
    this.cliOutputQueue = []; // flush
    return messages;
  }

  @SkipThrottle()
  @Public()
  @Post('webhook')
  async handleWebhook(
    @Body() payload: any,
    @Headers('x-webhook-secret') headerSecret?: string,
    @Req() req?: any,
  ) {
    const configuredSecret =
      process.env.WAHA_WEBHOOK_SECRET ||
      this.configService?.get<string>('WAHA_WEBHOOK_SECRET') ||
      (process.env.NODE_ENV === 'test'
        ? 'rahasia_waha_webhook_super_aman_789!'
        : undefined);

    // SECURITY: di non-test, secret WAJIB ada. Jika tidak ada, tolak semua request.
    if (process.env.NODE_ENV !== 'test' && !configuredSecret) {
      this.logger.error(
        '[WAHA Webhook] WAHA_WEBHOOK_SECRET tidak dikonfigurasi — semua request webhook DITOLAK.',
      );
      throw new ForbiddenException('Webhook secret not configured');
    }

    if (
      configuredSecret &&
      (process.env.NODE_ENV !== 'test' || req !== undefined)
    ) {
      const querySecret = req?.query?.secret;
      const isSecretMatch =
        this.isSafeSecretMatch(headerSecret, configuredSecret) ||
        this.isSafeSecretMatch(querySecret, configuredSecret);

      if (!isSecretMatch) {
        this.logger.warn(
          `[WAHA Webhook] Akses ditolak (Secret tidak cocok/hilang dari IP: ${req?.ip || 'unknown'})`,
        );
        throw new ForbiddenException('Invalid or missing webhook secret');
      }
    }

    if (!payload) return { status: 'ignored' };

    let sessionName = payload.session || 'unknown';

    // ponytail: log awal untuk semua event pesan supaya event yang di-drop tetap terlihat
    if (payload?.event === 'message' || payload?.event === 'message.any') {
      const m = payload.payload;
      this.logger.log(
        `[WAHA INBOUND] Event=${payload.event} Sesi=${sessionName} Dari=${m?.from || '-'} FromMe=${Boolean(m?.fromMe)} Tipe=${m?.type || '-'}`,
      );
    }

    // Perlindungan Sesi Pengujian Pribadi (Silent/No-Bot/Test-Video):
    // Jangan tanggapi pesan apa pun, jangan simpan kontak/chat pribadi, jangan tolak panggilan pribadi.
    // Hanya perbarui status koneksi jika ada perubahan status sesi.
    const isTestSession =
      sessionName.toLowerCase().includes('test-video') ||
      sessionName.toLowerCase().includes('silent') ||
      sessionName.toLowerCase().includes('manual-only');

    if (isTestSession) {
      if (payload?.event === 'session.status') {
        const status = payload.payload?.status;
        if (sessionName && status) {
          const updateData: any = { status };
          if (status === 'WORKING') updateData.lastConnectedAt = new Date();
          await this.prisma.whatsappInstance
            .upsert({
              where: { instanceName: sessionName },
              update: updateData,
              create: { instanceName: sessionName, status },
            })
            .catch(() => null);
        }
      }
      return { status: 'ignored_test_session' };
    }

    // SECURITY: hanya proses sesi yang terdaftar di DB (punya tenant).
    // Jangan buat row baru dari webhook — itu sumber sesi orphan tenantId NULL.
    let sessionInstance: any = null;
    if (sessionName !== 'unknown') {
      // jangan telan error DB — biarkan WAHA retry, jangan drop pesan karena DB hiccup
      let knownInstance = await this.prisma.whatsappInstance.findUnique({
        where: { instanceName: sessionName },
      });
      if (!knownInstance) {
        // fallback: cocokkan tanpa peduli besar/kecil huruf
        knownInstance = await this.prisma.whatsappInstance.findFirst({
          where: { instanceName: { equals: sessionName, mode: 'insensitive' } },
        });
        if (knownInstance) sessionName = knownInstance.instanceName;
      }
      sessionInstance = knownInstance;
      if (!knownInstance) {
        this.logger.warn(
          `[WAHA Webhook] Sesi "${sessionName}" tidak terdaftar di DB, event ${payload?.event} diabaikan. Pastikan sesi dibuat dari dashboard (POST /instances).`,
        );
        return { status: 'ignored_unknown_session' };
      }
    }

    const sessionTenantId: string | null = sessionInstance?.tenantId || null;
    const { isAssistant: isAssistantSession } =
      this.getAssistantSessionConfig(sessionName);

    if (payload?.event === 'message') {
      const message = payload.payload;
      const sender = message?.from;
      const text = message?.body;
      const mediaUrl = message?.mediaUrl; // Mock CLI image passing
      const msgId = message?.id?._serialized || message?.id || '-';
      const bodyLen = typeof text === 'string' ? text.length : 0;
      const hasMedia = Boolean(message?.hasMedia || mediaUrl || message?.media?.url);
      const msgType = message?.type || 'text';
      const timestamp = message?.timestamp
        ? new Date(message.timestamp * 1000).toLocaleString('id-ID', {
            timeZone: 'Asia/Jakarta',
          })
        : new Date().toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' });
      if (message?.fromMe) {
        this.logger.log(
          `[WAHA BALASAN BOT KELUAR] Waktu: ${timestamp} | Sesi: ${sessionName} | Ke: ${message?.to || sender} | MsgId=${msgId} | Tipe=${msgType} | Len=${bodyLen} | HasMedia=${hasMedia}`,
        );
      } else {
        this.logger.log(
          `[WAHA PESAN BARU - WHATSAPP] Waktu: ${timestamp} | Sesi: ${sessionName} | Dari: ${sender} | MsgId=${msgId} | Tipe=${msgType} | Len=${bodyLen} | HasMedia=${hasMedia}`,
        );
      }
    } else {
      this.logger.debug(`Received WAHA webhook event: ${payload?.event}`);
    }

    // Log metadata minimum event ke webhook_logs (tanpa body pesan/payload mentah media)
    if (sessionName && sessionName !== 'unknown' && payload?.event) {
      await this.prisma.webhookLog
        .create({
          data: {
            instanceName: sessionName,
            event: payload.event,
            payload: this.sanitizeWebhookLogPayload(payload, sessionName),
          },
        })
        .catch((e) =>
          this.logger.warn(
            `Failed to create webhookLog for ${sessionName}: ${e.message}`,
          ),
        );
    }

    // Handle call.received: Tolak otomatis dan catat pesan notifikasi (hanya untuk sesi CS, isolasi dari sesi Asisten)
    if (payload?.event === 'call.received' || payload?.event === 'call') {
      const callData = payload.payload;
      const caller =
        callData?.from || callData?.caller || callData?.participant;
      const callId = callData?.id;

      this.logger.log(`[PANGGILAN MASUK] Dari: ${caller} | Call ID: ${callId}`);

      if (sessionName && callId) {
        this.wahaService.rejectCall(sessionName, callId).catch(() => null);
      }

      if (caller && sessionName && !isAssistantSession) {
        const cleanCaller = caller
          .replace(/@(c\.us|s\.whatsapp\.net)$/i, '')
          .replace(/^\+/, '');
        try {
          const inst = await this.prisma.whatsappInstance.findUnique({
            where: { instanceName: sessionName },
          });
          const tenantId = inst?.tenantId || null;

          let contact = await this.prisma.contact.findFirst({
            where: {
              ...(tenantId ? { tenantId } : {}),
              OR: [
                { phone: cleanCaller },
                { phone: `+${cleanCaller}` },
                { phone: caller },
              ],
            },
          });
          if (!contact) {
            contact = await this.prisma.contact.create({
              data: {
                tenantId,
                phone: cleanCaller,
                name: `+${cleanCaller}`,
              },
            });
          }

          const conversation = await this.prisma.conversation.upsert({
            where: {
              instanceName_contactId: {
                instanceName: sessionName,
                contactId: contact.id,
              },
            },
            update: {
              lastMessageAt: new Date(),
              unreadCount: { increment: 1 },
            },
            create: {
              instanceName: sessionName,
              contactId: contact.id,
              unreadCount: 1,
            },
          });

          await this.prisma.message.create({
            data: {
              conversationId: conversation.id,
              senderType: 'system',
              messageType: 'CALL',
              content: '📞 Panggilan WhatsApp masuk (Otomatis ditolak)',
              status: 'RECEIVED',
              metadata: { callData },
            },
          });

          // Kirim balasan otomatis ke penelpon
          await this.wahaService
            .sendMessage(
              sessionName,
              caller,
              'Halo, mohon maaf nomor ini beroperasi secara otomatis dan tidak dapat menerima panggilan suara/video. Silakan tinggalkan pesan melalui chat teks, kami akan segera merespons. Terima kasih! 🙏',
            )
            .catch(() => null);
        } catch (e) {
          this.logger.warn(`Failed to process call.received: ${e.message}`);
        }
      }
    }

    // Handle event 'message' (dan 'message.any' untuk sinkronisasi pesan keluar WhatsApp web)
    if (payload?.event === 'message' || payload?.event === 'message.any') {
      const message = payload.payload;
      // ponytail: terima semua JID personal (termasuk LID baru), tolak grup/broadcast/newsletter saja.
      // Regex nomor ketat sebelumnya membuat pesan dari nomor/LID baru ikut terbuang.
      const isDirectPhone = (jid?: string): boolean =>
        Boolean(jid && !/@(g\.us|broadcast|newsletter)$/i.test(jid));

      const rawAlt =
        message?._data?.key?.remoteJidAlt ||
        message?._data?.remoteJidAlt ||
        message?._data?.senderAlt ||
        message?._data?.key?.participant;
      const realPhoneJid = rawAlt && !rawAlt.includes('@lid') ? rawAlt : null;

      // ponytail: untuk pesan keluar (message.fromMe === true), lawan bicara (kontak) adalah penerima (message.to atau remoteJid)
      let rawNumber = message?.fromMe
        ? (message._data?.key?.remoteJid && !message._data.key.remoteJid.includes('@lid')
            ? message._data.key.remoteJid
            : message.to || message._data?.key?.remoteJid || null)
        : (realPhoneJid || message?.from);

      // Jika nomor berupa LID (@lid), minta WAHA resolve ke nomor telepon asli (@c.us / @s.whatsapp.net)
      if (rawNumber && rawNumber.includes('@lid') && sessionName) {
        try {
          const wahaContact = await this.wahaService.getContact(
            sessionName,
            rawNumber,
          );
          if (wahaContact?.id && !wahaContact.id.includes('@lid')) {
            rawNumber = wahaContact.id;
          } else if (wahaContact?.number) {
            rawNumber = `${String(wahaContact.number).replace(/\D/g, '')}@c.us`;
          } else if (wahaContact?.phoneNumber) {
            rawNumber = `${String(wahaContact.phoneNumber).replace(/\D/g, '')}@c.us`;
          }
        } catch {}
      }

      // ponytail: echo "message.any" dari pesan keluar (fromMe) kadang membawa remoteJid/to
      // berupa @lid yang gagal diresolusi WAHA ke nomor asli. Pesan asli sudah tersimpan lewat
      // alur balasan bot (saveBotReply + linkSentMessage) di percakapan yang benar -- jangan
      // bikin kontak/percakapan baru dari LID abal-abal ini, itu yang menyebabkan kontak hantu
      // naik ke atas daftar monitoring tanpa ada chat baru.
      if (message.fromMe && rawNumber && rawNumber.includes('@lid')) {
        this.logger.debug(
          `[WAHA] Abaikan echo fromMe dengan LID tak teresolusi (${rawNumber}) sesi ${sessionName}`,
        );
        return { status: 'ignored_unresolved_lid_echo' };
      }

      const cleanNumber = (rawNumber || '')
        .replace(/@(c\.us|s\.whatsapp\.net|lid|broadcast)$/i, '')
        .replace(/:\d+$/, '')
        .replace(/^\+/, '');

      const contactNumber = cleanNumber || rawNumber;

      let currentConversationId: string | null = null;
      let activeContactId: string | null = null;
      let storedMediaUrl: string | null = null;
      // ponytail: fallback harus unik, 'unknown' akan saling menimpa karena wahaMessageId unik
      const msgId =
        message?.id?._serialized ||
        message?.id ||
        `unknown-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

      const isAudioMsg = Boolean(
        message.type === 'ptt' ||
        message.type === 'audio' ||
        message.type === 'voice' ||
        (message._data &&
          (message._data.mimetype?.startsWith('audio/') ||
            message._data.type === 'ptt' ||
            message._data.type === 'audio')),
      );
      const isVideoMsg = Boolean(
        message.type === 'video' ||
        (message._data &&
          (message._data.mimetype?.startsWith('video/') ||
            message._data.type === 'video')),
      );
      const isImageMsg = Boolean(
        message.type === 'image' ||
        (!isAudioMsg &&
          !isVideoMsg &&
          message._data &&
          (message._data.mimetype?.startsWith('image/') ||
            message._data.type === 'image')),
      );
      const isMediaMsg = Boolean(
        message.hasMedia ||
        isAudioMsg ||
        isVideoMsg ||
        isImageMsg ||
        message.media?.url ||
        message.mediaUrl,
      );

      let extractedMediaUrl =
        message.media?.url ||
        message.mediaUrl ||
        (message.hasMedia && message.media ? message.media.url : null);

      if (!extractedMediaUrl && isMediaMsg && msgId && msgId !== 'unknown') {
        extractedMediaUrl = `/api/v1/waha/media/${sessionName}/${encodeURIComponent(msgId)}`;
      }

      // ponytail: outbound tidak boleh memakai pushname pengirim (nama bot) sebagai nama kontak,
      // dan self-chat (bot mengirim ke nomornya sendiri) tidak perlu dibuat jadi percakapan.
      if (
        message.fromMe &&
        sessionInstance?.phone &&
        contactNumber &&
        contactNumber === String(sessionInstance.phone).replace(/\D/g, '')
      ) {
        this.logger.debug(
          `[WAHA] Abaikan self-chat sesi ${sessionName} (${contactNumber})`,
        );
        return { status: 'ignored_self_chat' };
      }

      const isTestSession =
        sessionName.toLowerCase().includes('test-video') ||
        sessionName.toLowerCase().includes('silent') ||
        sessionName.toLowerCase().includes('manual-only');
      const shouldQueueInbound =
        !isTestSession &&
        !isAssistantSession &&
        (payload.event === 'message' || payload.event === 'message.any') &&
        !message.fromMe &&
        isDirectPhone(message.from);
      const shouldProcessAssistantMessage =
        isAssistantSession &&
        (payload.event === 'message' || payload.event === 'message.any') &&
        !message.fromMe &&
        isDirectPhone(message.from);
      let queuedInboundMessage: { id: string } | undefined;

      // ponytail: sesi Asisten Personal (`asisten-*` & `hrdSession`) TIDAK pernah menyimpan kontak/pesan ke CRM CS
      if (sessionName && isDirectPhone(rawNumber) && !isAssistantSession) {
        const contactName = message.fromMe
          ? null
          : message._data?.notifyName || message.sender?.pushname || null;

        try {
          const crmTenantId = sessionTenantId;

          const phoneConditions = [
            { phone: contactNumber },
            { phone: `+${contactNumber}` },
            { phone: rawNumber },
            ...(message?.from ? [{ phone: message.from }] : []),
          ];

          // ponytail: JANGAN menaruh dua key OR (yang kedua menimpa filter phone).
          // Pakai AND agar pencarian tetap berdasarkan nomor DAN tenant.
          const contactWhere: any = { OR: phoneConditions };
          if (sessionTenantId) {
            contactWhere.AND = [
              { OR: [{ tenantId: sessionTenantId }, { tenantId: null }] },
            ];
          }
          let contact = await this.prisma.contact.findFirst({
            where: contactWhere,
          });

          // ponytail: fallback hanya ke kontak legacy tanpa tenant, jangan ke kontak tenant lain
          if (!contact) {
            contact = await this.prisma.contact.findFirst({
              where: { OR: phoneConditions, tenantId: null },
            });
          }
          let contactId;
          const defaultAnonName = 'Anonim';
          const isValidPushName = Boolean(
            contactName &&
            contactName.trim() !== '' &&
            contactName.trim().toLowerCase() !== 'anonim' &&
            !contactName.startsWith('+') &&
            contactName !== contactNumber,
          );

          if (contact) {
            const existingMeta =
              (contact.metadata as Record<string, any>) || {};
            const hasSelfDeclared = Boolean(existingMeta.selfDeclaredName);
            const hasRealName =
              contact.name &&
              contact.name !== 'Anonim' &&
              !contact.name.startsWith('+') &&
              contact.name !== contact.phone &&
              contact.name !== 'Pelanggan Baru';

            const updatedMeta = {
              ...existingMeta,
              ...(contactName ? { profileName: contactName } : {}),
            };

            // Nama dari nomor (pushname) hanya mengisi jika belum ada nama yang dinyatakan sendiri
            const shouldApplyProfileName =
              !hasSelfDeclared &&
              (!hasRealName || contact.name === defaultAnonName);

            await this.prisma.contact.update({
              where: { id: contact.id },
              data: {
                phone: contactNumber,
                ...(sessionTenantId && !contact.tenantId
                  ? { tenantId: sessionTenantId }
                  : {}),
                ...(shouldApplyProfileName && isValidPushName
                  ? { name: contactName }
                  : {}),
                metadata: updatedMeta,
              },
            });
            contactId = contact.id;
          } else {
            const newContact = await this.prisma.contact.create({
              data: {
                tenantId: sessionTenantId,
                phone: contactNumber,
                name: isValidPushName ? contactName : defaultAnonName,
                metadata: {
                  ...(contactName
                    ? {
                        profileName: contactName,
                        nameSource: isValidPushName ? 'profile' : 'none',
                      }
                    : {}),
                },
              },
            });
            contactId = newContact.id;
          }
          activeContactId = contactId;

          const conversation = await this.prisma.conversation.upsert({
            where: {
              instanceName_contactId: {
                instanceName: sessionName,
                contactId: contactId,
              },
            },
            update: {
              lastMessageAt: new Date(
                message.timestamp ? message.timestamp * 1000 : Date.now(),
              ),
              unreadCount: message.fromMe ? 0 : { increment: 1 },
            },
            create: {
              instanceName: sessionName,
              contactId: contactId,
              unreadCount: message.fromMe ? 0 : 1,
            },
          });
          currentConversationId = conversation.id;

          const finalMessageType = isAudioMsg
            ? 'audio'
            : isVideoMsg
              ? 'video'
              : isImageMsg
                ? 'image'
                : isMediaMsg
                  ? message.type || 'media'
                  : message.type || 'text';

          let defaultContent = '';
          if (isAudioMsg) defaultContent = 'Mengirim pesan suara';
          else if (isVideoMsg) defaultContent = 'Mengirim video';
          else if (isImageMsg) defaultContent = 'Mengirim foto';
          else if (isMediaMsg) defaultContent = 'Mengirim media';

          // Strategi baru: unduh media yang diterima & simpan ke storage lokal
          // agar bisa langsung ditampilkan di dashboard monitoring.
          if (isMediaMsg && extractedMediaUrl) {
            storedMediaUrl = await this.wahaService.downloadAndStoreMedia(
              sessionName,
              msgId,
              extractedMediaUrl,
            );
          }

          const msgMetadata = {
            ...message,
            ...(extractedMediaUrl
              ? { mediaUrl: storedMediaUrl || extractedMediaUrl }
              : {}),
            ...(storedMediaUrl ? { localMediaUrl: storedMediaUrl } : {}),
          };

          const messageData = {
            wahaMessageId: msgId,
            conversationId: conversation.id,
            senderType: message.fromMe ? 'bot' : 'customer',
            messageType: finalMessageType,
            content: message.body || defaultContent,
            status: message.fromMe ? 'SENT' : 'RECEIVED',
            metadata: msgMetadata,
          };
          const createdMsg = shouldQueueInbound
            ? await this.prisma.message.create({
                data: {
                  ...messageData,
                  processingState: 'QUEUED',
                  processingUpdatedAt: new Date(),
                },
              })
            : await this.prisma.message.upsert({
                where: { wahaMessageId: msgId },
                update: {
                  status: message.fromMe ? 'SENT' : 'RECEIVED',
                  messageType: finalMessageType,
                  metadata: msgMetadata,
                },
                create: messageData,
              });
          if (shouldQueueInbound) queuedInboundMessage = { id: createdMsg.id };

          // Broadcast SSE incoming customer message to dashboard
          ChatStreamService.getInstance()?.emit({
            type: 'message',
            data: {
              conversationId: conversation.id,
              instanceName: sessionName,
              tenantId: sessionTenantId || null,
              message: createdMsg,
            },
          });
        } catch (e) {
          if (e.code === 'P2002') {
            queuedInboundMessage = undefined;
            this.logger.debug(
              `Concurrent webhook for ${contactNumber}, ignoring unique constraint.`,
            );
          } else {
            this.logger.error(`Failed to save message to DB: ${e.message}`);
            throw e;
          }
        }
      }

      // Send to Omnichannel Queue (Hanya event 'message' dari nomor pribadi agar AI tidak membalas grup/status)
      if (queuedInboundMessage || shouldProcessAssistantMessage) {
        let text = message.body?.trim() || '';

        let quotedText = '';
        try {
          if (message.hasQuotedMsg) {
            quotedText =
              message._data?.quotedMsg?.body ||
              message._data?.message?.extendedTextMessage?.contextInfo
                ?.quotedMessage?.conversation ||
              message._data?.message?.extendedTextMessage?.contextInfo
                ?.quotedMessage?.extendedTextMessage?.text ||
              '';
          }
        } catch (e) {}

        if (quotedText) {
          text = `[Membalas pesan: "${quotedText}"]\n\n${text}`;
        }

        const isPhoneJid = (jid?: string | null) =>
          Boolean(jid && (jid.includes('@c.us') || jid.includes('@s.whatsapp.net')));
        const deliverableSender = isPhoneJid(realPhoneJid)
          ? realPhoneJid!
          : isPhoneJid(rawNumber)
            ? rawNumber!
            : message.from;
        const sender = deliverableSender;
        const msgId = message.id?._serialized || message.id || 'unknown';
        // Hanya media gambar yang diteruskan ke mediaUrls Vision AI agar tidak crash saat menerima audio/video
        const mediaUrls: string[] | undefined =
          !isAudioMsg && !isVideoMsg
            ? message.media?.url
              ? [message.media.url]
              : message.mediaUrl
                ? [message.mediaUrl]
                : []
            : undefined;

        const audioUrl = isAudioMsg
          ? storedMediaUrl ||
            extractedMediaUrl ||
            message.media?.url ||
            message.mediaUrl
          : undefined;

        if (isAudioMsg && !text) {
          text = '[Pelanggan mengirimkan pesan suara / Voice Note]';
        }

        if (
          text ||
          (mediaUrls && mediaUrls.length > 0) ||
          audioUrl ||
          message.hasMedia
        ) {
          // Tangkap ID conversation aktif dari webhook saat ini
          const activeConvId = currentConversationId;

          // Helper: simpan pesan balasan bot ke database agar tampil di monitoring
          const saveBotReply = async (
            replyText: string,
            msgType: string,
            meta?: any,
          ) => {
            try {
              let targetConversationId = activeConvId;
              if (!targetConversationId) {
                const replyContactNumber = (message.from || '').replace(
                  /@c\.us|@s\.whatsapp\.net|@lid/g,
                  '',
                );
                const contact = await this.prisma.contact.findFirst({
                  where: {
                    ...(sessionTenantId ? { tenantId: sessionTenantId } : {}),
                    OR: [
                      { phone: contactNumber },
                      { phone: rawNumber },
                      { phone: replyContactNumber },
                      { phone: { contains: replyContactNumber } },
                      ...(message?.from ? [{ phone: message.from }] : []),
                    ],
                  },
                });
                if (!contact) return;
                const conv = await this.prisma.conversation.findFirst({
                  where: {
                    instanceName: sessionName,
                    contactId: contact.id,
                  },
                });
                if (!conv) return;
                targetConversationId = conv.id;
              }

              const botMsg = await this.prisma.message.create({
                data: {
                  conversationId: targetConversationId,
                  senderType: 'bot',
                  messageType: msgType,
                  content: replyText || '',
                  status: 'PENDING',
                  metadata: meta || {},
                },
              });
              await this.prisma.conversation.update({
                where: { id: targetConversationId },
                data: { lastMessageAt: new Date() },
              });

              return botMsg;
            } catch (e) {
              this.logger.warn(`Failed to save bot reply: ${e.message}`);
              return null;
            }
          };

          // ponytail: webhook message.any bisa menyimpan pesan keluar lebih dulu.
          // Jika update wahaMessageId bentrok (P2002), hapus row sementara agar tidak dobel.
          const linkSentMessage = async (savedId: string, sendRes: any) => {
            if (!savedId) return;
            if (sendRes?.devGuarded) {
              await this.prisma.message
                .update({
                  where: { id: savedId },
                  data: { status: 'ERROR' },
                })
                .catch(() => null);
              return;
            }
            const rawId = sendRes?.id?._serialized || sendRes?.id;
            const wahaMessageId =
              typeof rawId === 'string' && rawId ? rawId : undefined;
            try {
              const updated = await this.prisma.message.update({
                where: { id: savedId },
                data: {
                  status: 'SENT',
                  ...(wahaMessageId ? { wahaMessageId } : {}),
                },
              });
              ChatStreamService.getInstance()?.emit({
                type: 'message',
                data: {
                  conversationId: updated.conversationId,
                  instanceName: sessionName,
                  tenantId: sessionTenantId || null,
                  message: updated,
                },
              });
            } catch (e: any) {
              if (e.code === 'P2002') {
                await this.prisma.message
                  .delete({ where: { id: savedId } })
                  .catch(() => null);
              } else {
                this.logger.error(
                  `[WahaController] Balasan bot ${savedId} sudah terkirim ke WAHA tetapi gagal update status SENT di DB: ${e?.message || e}`,
                );
              }
            }
          };

          const markReplyPendingRetry = async (savedId?: string) => {
            if (!savedId) return;
            await this.prisma.message
              .update({
                where: { id: savedId },
                data: { status: 'PENDING_RETRY' },
              })
              .catch(() => null);
          };

          const incomingMessage: IncomingMessage = {
            senderId: sender,
            text: text,
            ...(queuedInboundMessage
              ? { inboundMessages: [{ id: queuedInboundMessage.id, text }] }
              : {}),
            mediaUrls: mediaUrls,
            audioUrl: audioUrl,
            provider: 'WAHA',
            sessionName: sessionName,
            replyCallback: async (reply) => {
              this.logger.log(
                `[WahaController] AI selesai menyusun balasan (${reply.text?.length || 0} karakter), mengirim ke ${sender}...`,
              );
              // 1. Simpan pesan teks terlebih dahulu ke DB & dashboard (status PENDING/SENT)
              // agar jika jaringan WAHA lambat atau sempat terputus, pesan tetap masuk monitoring
              let savedTextMessage: any = null;
              if (reply.text && reply.text.length > 0) {
                if (sessionName === 'CLI_TEST_SESSION') {
                  this.cliOutputQueue.push({
                    type: 'text',
                    text: `[Waha Bot]: ${reply.text}`,
                  });
                } else {
                  savedTextMessage = await saveBotReply(reply.text, 'text');
                  try {
                    const sendRes = await this.wahaService.sendMessage(
                      sessionName,
                      sender,
                      reply.text,
                    );
                    if (savedTextMessage?.id) {
                      await linkSentMessage(savedTextMessage.id, sendRes);
                    }
                  } catch (sendErr: any) {
                    this.logger.warn(
                      `[WahaController] Gagal kirim teks ke WAHA (${sendErr.message}), pesan disimpan untuk retry worker.`,
                    );
                    await markReplyPendingRetry(savedTextMessage?.id);
                  }
                }
              }
              if (reply.order) {
                const instance = await this.prisma.whatsappInstance.findUnique({
                  where: { instanceName: sessionName },
                });
                if (instance?.tenantId) {
                  const tenant = await this.prisma.tenant.findUnique({
                    where: { id: instance.tenantId },
                  });

                  await this.prisma.salesRecord
                    .create({
                      data: {
                        receiptNumber: `INV-${Date.now()}`,
                        tenantId: instance.tenantId,
                        quantity: reply.order.quantity || 1,
                        totalPrice: reply.order.totalPrice || 0,
                        customerName:
                          reply.order.customerName || 'Pelanggan WA',
                        notes: reply.order.notes || '',
                        source: 'WAHA',
                        attributes: reply.order,
                      },
                    })
                    .catch((e) =>
                      this.logger.warn(`Order save failed: ${e.message}`),
                    );

                  if (tenant?.ownerChatId) {
                    const notifText = `🔥 *Pesanan Baru Masuk!*\n\nDari: ${reply.order.customerName || 'Pelanggan'}\nItem: ${reply.order.items || '-'}\nTotal: Rp${reply.order.totalPrice || 0}\n\nKetik "proses pesanan ini" jika sudah siap.`;
                    if (sessionName === 'CLI_TEST_SESSION') {
                      this.cliOutputQueue.push({
                        type: 'text',
                        text: `[NOTIF OWNER]: ${notifText}`,
                      });
                    } else {
                      await this.wahaService.sendMessage(
                        sessionName,
                        tenant.ownerChatId,
                        notifText,
                      );
                    }
                  }
                }
              }
              if (reply.lead) {
                try {
                  const replyContactNumber = (message.from || '').replace(
                    /@c\.us|@s\.whatsapp\.net|@lid/g,
                    '',
                  );
                  const contact = activeContactId
                    ? await this.prisma.contact.findUnique({
                        where: { id: activeContactId },
                      })
                    : await this.prisma.contact.findFirst({
                        where: {
                          ...(sessionTenantId
                            ? { tenantId: sessionTenantId }
                            : {}),
                          OR: [
                            { phone: contactNumber },
                            { phone: rawNumber },
                            { phone: replyContactNumber },
                            { phone: { contains: replyContactNumber } },
                            ...(message?.from ? [{ phone: message.from }] : []),
                          ],
                        },
                      });
                  if (contact) {
                    const existingMeta =
                      (contact.metadata as Record<string, any>) || {};
                    const existingLogs: Array<{
                      status?: string;
                      notes?: string;
                      timestamp: string;
                    }> = Array.isArray(existingMeta.statusLogs)
                      ? [...existingMeta.statusLogs]
                      : [];

                    const cleanLeadNotes =
                      reply.lead.notes && typeof reply.lead.notes === 'string'
                        ? reply.lead.notes.trim()
                        : '';
                    const newStatus = reply.lead.status || contact.status;
                    const lastLog = existingLogs[existingLogs.length - 1];
                    const isChanged =
                      !lastLog ||
                      lastLog.status !== newStatus ||
                      (cleanLeadNotes && lastLog.notes !== cleanLeadNotes);

                    if (isChanged && (newStatus || cleanLeadNotes)) {
                      existingLogs.push({
                        status: newStatus,
                        notes: cleanLeadNotes || contact.notes || '',
                        timestamp: new Date().toISOString(),
                      });
                    }

                    const updatedMeta = {
                      ...existingMeta,
                      ...(reply.lead.perumahan && {
                        perumahan: reply.lead.perumahan,
                      }),
                      ...(reply.lead.tipeUnit && {
                        tipeUnit: reply.lead.tipeUnit,
                      }),
                      ...(reply.lead.hargaUnit && {
                        hargaUnit: reply.lead.hargaUnit,
                      }),
                      statusLogs: existingLogs,
                    };

                    const latestNotes = cleanLeadNotes || contact.notes;

                    await this.prisma.contact.update({
                      where: { id: contact.id },
                      data: {
                        ...(reply.lead.customerName &&
                          (!contact.name ||
                            contact.name === contact.phone ||
                            contact.name.startsWith('+')) && {
                            name: reply.lead.customerName,
                          }),
                        ...(reply.lead.status && { status: reply.lead.status }),
                        ...(latestNotes !== undefined && {
                          notes: latestNotes,
                        }),
                        metadata: updatedMeta,
                      },
                    });
                  }
                } catch (e) {
                  this.logger.warn(`Lead auto-update failed: ${e.message}`);
                }
              }
              if (reply.images && reply.images.length > 0) {
                for (let img of reply.images) {
                  // ponytail: on-demand realtime siteplan generation saat diminta customer
                  if (
                    this.availabilityService &&
                    (img.url?.includes('siteplan') ||
                      /siteplan|denah/i.test(img.caption || '') ||
                      /siteplan|denah/i.test(reply.text || ''))
                  ) {
                    try {
                      const instance =
                        await this.prisma.whatsappInstance.findUnique({
                          where: { instanceName: sessionName },
                          select: { tenantId: true },
                        });
                      const effectiveTenantId =
                        instance?.tenantId || sessionTenantId;

                      const matchedGroup =
                        (effectiveTenantId && reply.lead?.perumahan
                          ? await this.prisma.resourceGroup.findFirst({
                              where: {
                                tenantId: effectiveTenantId,
                                name: {
                                  contains: reply.lead.perumahan,
                                  mode: 'insensitive' as const,
                                },
                              },
                            })
                          : null) ||
                        (effectiveTenantId
                          ? await this.prisma.resourceGroup.findFirst({
                              where: { tenantId: effectiveTenantId },
                            })
                          : null) ||
                        (await this.prisma.resourceGroup.findFirst({
                          where: {
                            tenant: {
                              whatsappInstances: {
                                some: { instanceName: sessionName },
                              },
                            },
                          },
                        }));
                      if (matchedGroup) {
                        let isIllustrationActive = true;
                        let templates = matchedGroup.pricingTemplates as any;
                        if (typeof templates === 'string') {
                          try {
                            templates = JSON.parse(templates);
                          } catch {}
                        }
                        if (templates && typeof templates === 'object') {
                          if (
                            templates.isIllustrationActive === false ||
                            templates.isSiteplanActive === false
                          ) {
                            isIllustrationActive = false;
                          }
                        }

                        if (!isIllustrationActive) {
                          // ponytail: jika ilustrasi dinonaktifkan, jangan kirim gambar ke WhatsApp (bot arahkan ke marketing)
                          continue;
                        }

                        const freshSiteplan =
                          await this.availabilityService.generateSiteplanImage(
                            matchedGroup.id,
                          );
                        img = {
                          ...img,
                          url: freshSiteplan.url,
                          caption:
                            img.caption ||
                            `Denah Siteplan ${matchedGroup.name}`,
                        };
                      }
                    } catch (e: any) {
                      this.logger.warn(
                        `Failed to generate on-demand siteplan: ${e.message}`,
                      );
                    }
                  }

                  if (sessionName === 'CLI_TEST_SESSION') {
                    this.cliOutputQueue.push({
                      type: 'image',
                      text: `[Waha Bot img] URL: ${img.url}, Caption: ${img.caption}`,
                    });
                  } else {
                    const isDoc =
                      /\.(pdf|doc|docx|xls|xlsx|csv|txt)($|\?)/i.test(img.url);
                    const msgType = isDoc ? 'document' : 'image';
                    const captionText =
                      img.caption ||
                      (isDoc ? 'Mengirim dokumen' : 'Mengirim foto');

                    // Simpan dulu ke monitoring agar langsung muncul di web dashboard
                    const savedImgMsg = await saveBotReply(
                      captionText,
                      msgType,
                      { mediaUrl: img.url, caption: img.caption },
                    );

                    try {
                      const sendRes = await this.wahaService.sendMedia(
                        sessionName,
                        sender,
                        img.url,
                        img.caption || '',
                      );
                      if (savedImgMsg?.id) {
                        await linkSentMessage(savedImgMsg.id, sendRes);
                      }
                    } catch (sendErr: any) {
                      this.logger.warn(
                        `[WahaController] Gagal kirim media ke WAHA (${sendErr.message}), pesan disimpan untuk retry worker.`,
                      );
                      await markReplyPendingRetry(savedImgMsg?.id);
                    }
                  }
                }
              }
              if (reply.videos && reply.videos.length > 0) {
                for (const vid of reply.videos) {
                  if (sessionName === 'CLI_TEST_SESSION') {
                    this.cliOutputQueue.push({
                      type: 'video',
                      text: `[Waha Bot video] URL: ${vid.url}, Caption: ${vid.caption}`,
                    });
                  } else {
                    const captionText = vid.caption || 'Mengirim video';
                    // Simpan dulu ke monitoring agar langsung muncul di web dashboard
                    const savedVidMsg = await saveBotReply(
                      captionText,
                      'video',
                      { mediaUrl: vid.url, caption: vid.caption },
                    );

                    try {
                      const sendRes = await this.wahaService.sendVideo(
                        sessionName,
                        sender,
                        vid.url,
                        vid.caption || '',
                      );
                      if (savedVidMsg?.id) {
                        await linkSentMessage(savedVidMsg.id, sendRes);
                      }
                    } catch (sendErr: any) {
                      this.logger.warn(
                        `[WahaController] Gagal kirim video ke WAHA (${sendErr.message}), pesan disimpan untuk retry worker.`,
                      );
                      await markReplyPendingRetry(savedVidMsg?.id);
                    }
                  }
                }
              }
            },
          };

          // Per-tenant session Asisten HRD (`asisten-<tenantShort>` dibuat oleh UI Bot Asisten)
          // diproses oleh HrisAssistantService di chatbot memakai HRIS per-tenant via SSO Console.
          if (sessionName.startsWith('asisten-') && this.hrisAssistant) {
            if (!sessionTenantId) {
              this.logger.warn(
                `[WahaController] Session asisten "${sessionName}" tidak punya tenantId; pesan diabaikan.`,
              );
            } else {
              const incomingMsgType = isImageMsg
                ? 'image'
                : isAudioMsg
                  ? 'audio'
                  : isVideoMsg
                    ? 'video'
                    : isMediaMsg
                      ? 'document'
                      : 'text';
              const resolveWhitelistedMedia = async (): Promise<
                { messageType?: string; mediaUrl?: string | null } | undefined
              > => {
                let mediaLink =
                  storedMediaUrl ||
                  extractedMediaUrl ||
                  mediaUrls?.[0] ||
                  audioUrl ||
                  null;
                if (
                  isMediaMsg &&
                  extractedMediaUrl &&
                  !storedMediaUrl &&
                  typeof (this.hrisAssistant as any).isSenderWhitelisted ===
                    'function'
                ) {
                  const allowed = await (
                    this.hrisAssistant as any
                  ).isSenderWhitelisted(sessionTenantId, sender);
                  if (!allowed) return undefined;
                  storedMediaUrl =
                    (await this.wahaService.downloadAndStoreMedia(
                      sessionName,
                      msgId,
                      extractedMediaUrl,
                    )) || null;
                  mediaLink = storedMediaUrl || mediaLink;
                }
                return mediaLink
                  ? { messageType: incomingMsgType, mediaUrl: mediaLink }
                  : undefined;
              };

              const canDebounce =
                process.env.NODE_ENV !== 'test' &&
                typeof (this.hrisAssistant as any).recordIncomingMessageIfWhitelisted ===
                  'function';

              this.logger.log(
                `[WahaController] Inbound Asisten HRD session=${sessionName} tenant=${sessionTenantId} sender=${sender} msgType=${incomingMsgType} debounce=${canDebounce}`,
              );

              const supportsDeferredBot =
                typeof (this.hrisAssistant as any)?.recordBotReply === 'function';

              const deliverAssistantReply = async (res: {
                handled?: boolean;
                reply?: string;
                deferredBotPersist?: boolean;
                deferredUserText?: string;
                toolCalls?: any[];
              }) => {
                if (!res.handled || !res.reply) return false;
                try {
                  const sendRes = await this.wahaService.sendText(
                    sessionName,
                    sender,
                    res.reply,
                  );
                  if (sendRes?.devGuarded) {
                    this.logger.warn(
                      `[WahaController] Balasan Asisten HRD diblokir WAHA_DEV_TEST_PHONE (devGuarded) session=${sessionName}`,
                    );
                    return false;
                  }
                  this.logger.log(
                    `[WahaController] Balasan Asisten HRD terkirim session=${sessionName} sender=${sender} replyLen=${res.reply.length}`,
                  );
                  if (res.deferredBotPersist && supportsDeferredBot) {
                    const savedBot = await (
                      this.hrisAssistant as any
                    ).recordBotReply(
                      sessionTenantId,
                      sender,
                      res.reply,
                      'whatsapp',
                      res.toolCalls,
                      res.deferredUserText,
                    );
                    if (savedBot && savedBot.statusPersisted === false) {
                      this.logger.error(
                        `[WahaController] Balasan Asisten HRD terkirim ke WAHA (session=${sessionName} sender=${sender}) tetapi gagal disimpan ke DB (sentViaWaha=true statusPersisted=false).`,
                      );
                    }
                  }
                  return true;
                } catch (err: any) {
                  this.logger.warn(
                    `[WahaController] Gagal kirim balasan Asisten HRD ke WAHA: ${err?.message || err}`,
                  );
                  return false;
                }
              };

              if (!canDebounce) {
                const mediaPayload = await resolveWhitelistedMedia();
                const res = mediaPayload
                  ? await this.hrisAssistant.handleMessage(
                      sessionTenantId,
                      sender,
                      text,
                      'whatsapp',
                      mediaPayload,
                      supportsDeferredBot ? { skipBotPersist: true } : undefined,
                    )
                  : supportsDeferredBot
                    ? await this.hrisAssistant.handleMessage(
                        sessionTenantId,
                        sender,
                        text,
                        'whatsapp',
                        undefined,
                        { skipBotPersist: true },
                      )
                    : await this.hrisAssistant.handleMessage(
                        sessionTenantId,
                        sender,
                        text,
                      );
                this.logger.log(
                  `[WahaController] Hasil Asisten HRD (direct) session=${sessionName} sender=${sender} handled=${res.handled} blocked=${Boolean(res.blockedByWhitelist)} tools=[${res.toolsUsed?.join(',') || '-'}]`,
                );
                await deliverAssistantReply(res);
              } else {
                const mediaPayload = await resolveWhitelistedMedia();
                // 1. Catat pesan masuk ke DB + SSE segera (tanpa sendSeen / centang biru)
                const rec = await this.hrisAssistant.recordIncomingMessageIfWhitelisted(
                  sessionTenantId,
                  sender,
                  text,
                  mediaPayload,
                );
                if (!rec.allowed) {
                  this.logger.log(
                    `[WahaController] Pesan Asisten HRD diabaikan sebelum debounce session=${sessionName} tenant=${sessionTenantId} sender=${sender} (non-whitelist/kosong)`,
                  );
                } else {
                  const canonicalSender =
                    sender
                      .split('@')[0]
                      .split(':')[0]
                      .replace(/\D/g, '')
                      .replace(/^0/, '62') || sender;
                  const bufKey = `${sessionName}:${canonicalSender}`;
                  const existingBuf = this.assistantDebounceMap.get(bufKey);
                  const chunkText = (text || '').trim();
                  if (existingBuf) {
                    clearTimeout(existingBuf.timer);
                    if (chunkText) existingBuf.texts.push(chunkText);
                    if (mediaPayload) existingBuf.media = mediaPayload;
                  }
                  const texts = existingBuf ? existingBuf.texts : chunkText ? [chunkText] : [];
                  const latestMedia = existingBuf?.media || mediaPayload;
                  this.logger.log(
                    `[WahaController] Debounce 15s Asisten HRD session=${sessionName} sender=${sender} chunks=${texts.length}`,
                  );

                  const timer = setTimeout(() => {
                    const entry = this.assistantDebounceMap.get(bufKey);
                    if (entry?.timer === timer) {
                      this.assistantDebounceMap.delete(bufKey);
                    }
                    const combinedText = (entry?.texts || texts).join('\n').trim();
                    const finalMedia = entry?.media || latestMedia;

                    const prev =
                      this.assistantProcessingChain.get(bufKey) ||
                      Promise.resolve();
                    const nextTask = prev
                      .catch(() => {})
                      .then(async () => {
                        const startedAt = Date.now();
                        try {
                          this.hrisAssistant?.emitTyping?.(
                            sessionTenantId,
                            sender,
                            true,
                          );
                          await this.wahaService
                            .sendTypingPresence?.(sessionName, sender)
                            .catch(() => {});

                          const res = await this.hrisAssistant!.handleMessage(
                            sessionTenantId,
                            sender,
                            combinedText,
                            'whatsapp',
                            finalMedia,
                            {
                              skipUserPersist: true,
                              ...(supportsDeferredBot ? { skipBotPersist: true } : {}),
                            },
                          );
                          this.logger.log(
                            `[WahaController] Hasil Asisten HRD session=${sessionName} sender=${sender} handled=${res.handled} blocked=${Boolean(res.blockedByWhitelist)} tools=[${res.toolsUsed?.join(',') || '-'}] (${Date.now() - startedAt}ms)`,
                          );

                          if (res.handled && res.reply) {
                            await deliverAssistantReply(res);
                          } else {
                            await this.wahaService
                              .stopTypingPresence?.(sessionName, sender)
                              .catch(() => {});
                          }
                        } finally {
                          this.hrisAssistant?.emitTyping?.(
                            sessionTenantId,
                            sender,
                            false,
                          );
                        }
                      });

                    this.assistantProcessingChain.set(bufKey, nextTask);
                    nextTask.finally(() => {
                      if (this.assistantProcessingChain.get(bufKey) === nextTask) {
                        this.assistantProcessingChain.delete(bufKey);
                      }
                    });
                  }, 15000);

                  this.assistantDebounceMap.set(bufKey, {
                    texts,
                    media: latestMedia,
                    timer,
                  });
                }
              }
            }
          } else {
            // Fallback legacy: 1 nomor khusus global HRIS_ASSISTANT_WAHA_SESSION -> relay ke Console
            const hrdSession = this.hrisAssistantRelay?.dedicatedSession();
            if (hrdSession && sessionName === hrdSession) {
              await this.hrisAssistantRelay!.relay(sessionName, sender, text);
            } else if (queuedInboundMessage) {
              this.omnichannelQueue.enqueue(incomingMessage);
            } else {
              this.logger.warn(
                `[WahaController] Handler Asisten tidak tersedia untuk sesi ${sessionName}; pesan tidak dialihkan ke antrean CS.`,
              );
            }
          }
        }
      }
    } else if (payload?.event === 'message.ack') {
      const ack = payload.payload;
      const msgId = ack.id?._serialized || ack.id;
      const statuses = [
        'ERROR',
        'PENDING',
        'SENT',
        'DELIVERED',
        'READ',
        'PLAYED',
      ];
      // WAHA ack values: 0=pending, 1=sent, 2=delivered, 3=read, 4=played, -1=error
      const statusStr = statuses[ack.ack + 1] || 'UNKNOWN';

      if (msgId) {
        await this.prisma.message
          .updateMany({
            where: { wahaMessageId: msgId },
            data: { status: statusStr },
          })
          .catch((e) => this.logger.warn(`Failed to update ACK: ${e.message}`));
      }
    } else if (payload?.event === 'session.status') {
      const status = payload.payload?.status;
      if (sessionName && sessionName !== 'unknown' && status) {
        const isDisconnectEvent = status === 'STOPPED' || status === 'FAILED';
        // ponytail: WAHA didaftarkan di 2 webhook URL (eksternal + internal docker), jadi satu
        // event session.status yang sama terkirim dobel. Dedupe pakai id unik event dari WAHA
        // sendiri (payload.id) biar log warning & notifikasi Telegram tidak dobel per insiden.
        const isFirstDelivery =
          !payload.id || this.claimInboundMessage(sessionName, `status-${payload.id}`);
        const reason =
          payload.payload?.reason ||
          payload.payload?.engine?.reason ||
          payload.payload?.error ||
          'tanpa reason';

        if (isFirstDelivery && isDisconnectEvent) {
          // ponytail: sebelumnya cuma print "reason" yang sering kosong dari WAHA.
          // engine/browser/versi/jumlah transisi status ada di payload tapi tidak pernah
          // ditampilkan -- harus digali manual lewat query webhook_logs untuk tahu akar masalah.
          const engine = payload.engine || payload.environment?.engine || 'unknown';
          const browser = payload.environment?.browser || '-';
          const waVersion = payload.environment?.version || '-';
          const transitions = Array.isArray(payload.payload?.statuses)
            ? payload.payload.statuses.length
            : 0;
          this.logger.warn(
            `[WAHA] Sesi ${sessionName} ${status}: ${reason} | engine=${engine} browser=${browser} waVersion=${waVersion} transitions=${transitions}`,
          );
        }
        const updateData: any = { status: status };
        const mePhone = payload.payload?.me?.id
          ? String(payload.payload.me.id).replace(/@(c\.us|s\.whatsapp\.net)$/i, '')
          : null;
        if (mePhone) {
          updateData.phone = mePhone;
        }
        if (payload.payload?.me?.pushName) {
          updateData.profileName = payload.payload.me.pushName;
        }
        if (status === 'STOPPED') {
          updateData.lastConnectedAt = null; // or keep it and use disconnectedAt for WhatsappSession
        } else if (status === 'WORKING') {
          updateData.lastConnectedAt = new Date();
          // ponytail: saat WAHA pulih dan berstatus WORKING, langsung pemicu recovery pesan tertinggal
          setTimeout(() => {
            this.recoverUnrepliedMessages().catch((e) =>
              this.logger.warn(`Failed recovery on status WORKING: ${e.message}`),
            );
          }, 1000);
        }
        await this.prisma.whatsappInstance
          .update({
            where: { instanceName: sessionName },
            data: updateData,
          })
          .catch((e) =>
            this.logger.warn(`Failed to update status for ${sessionName}`),
          );
        if (
          status === 'WORKING' &&
          mePhone &&
          typeof this.wahaService?.reconcileSameTenantHistory === 'function'
        ) {
          await this.wahaService
            .reconcileSameTenantHistory(sessionName, mePhone)
            .catch((e) =>
              this.logger.warn(
                `Failed same-tenant reconcile for ${sessionName}: ${e?.message || e}`,
              ),
            );
        }

        // ponytail: notifikasi telegram jika sesi WA putus (STOPPED/FAILED), cooldown per session agar anti-spam
        if (isFirstDelivery && isDisconnectEvent) {
          this.notifyTelegramSessionDisconnected(sessionName, status, String(reason)).catch(
            () => null,
          );
        }
      }
    }

    return { status: 'success' };
  }

  // ponytail: map last notification timestamp per session untuk cooldown 3 menit
  private sessionAlertCooldown = new Map<string, number>();

  private async notifyTelegramSessionDisconnected(
    sessionName: string,
    status: string,
    reason: string,
  ) {
    const token =
      process.env.TELEGRAM_ALERT_BOT_TOKEN ||
      process.env.TELEGRAM_BOT_TOKEN ||
      process.env.TELEGRAM_BOT_CS_DEV_API;
    const chatId =
      process.env.TELEGRAM_ALERT_CHAT_ID ||
      process.env.TELEGRAM_ADMIN_CHAT_ID;

    if (!token || !chatId) return;

    // Cooldown 3 menit per session agar tidak membanjiri chat saat reconnecting loop
    const now = Date.now();
    const lastSent = this.sessionAlertCooldown.get(sessionName) || 0;
    if (now - lastSent < 180_000) return;
    this.sessionAlertCooldown.set(sessionName, now);

    // Ambil data tenant & nomor instance untuk pesan yang actionable
    const inst = await this.prisma.whatsappInstance
      .findUnique({
        where: { instanceName: sessionName },
        include: { tenant: { select: { name: true } } },
      })
      .catch(() => null);

    const escapeHtml = (val: string) =>
      String(val)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
    const tenantName = escapeHtml(inst?.tenant?.name || 'Tanpa Tenant (Global)');
    const phone = escapeHtml(inst?.phone ? `+${inst.phone}` : '-');
    const safeSession = escapeHtml(sessionName);
    const safeStatus = escapeHtml(status);
    const safeReason = escapeHtml(reason);
    const timestamp = new Date().toLocaleString('id-ID', {
      timeZone: 'Asia/Jakarta',
    });

    const text =
      `🚨 <b>[SESI WHATSAPP TERPUTUS]</b>\n\n` +
      `🏢 <b>Tenant:</b> ${tenantName}\n` +
      `📱 <b>Nomor / Sesi:</b> ${phone} (<code>${safeSession}</code>)\n` +
      `⚠️ <b>Status:</b> ${safeStatus}\n` +
      `🔍 <b>Penyebab:</b> <code>${safeReason}</code>\n` +
      `⏰ <b>Waktu:</b> ${timestamp} WIB\n\n` +
      `👉 <i>Buka Dashboard ZAF SAPA &gt; Pengaturan &gt; Scan QR ulang.</i>`;

    try {
      await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: chatId,
          text,
          parse_mode: 'HTML',
        }),
      });
    } catch (e: any) {
      this.logger.warn(`Failed to send Telegram disconnection alert: ${e.message}`);
    }
  }
}
