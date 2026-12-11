import {
  Injectable,
  Logger,
  BadRequestException,
  ForbiddenException,
} from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { PrismaService } from '../../../core/prisma/prisma.service';
import { WahaService } from '../waha.service';
import { AgentSharedService } from '../../../core/agent-shared/agent-shared.service';
import { ChatStreamService } from '../../chats/chat-stream.service';
import { isFeatureAllowed } from '../../../features/web-dashboard/tenant/tenant.service';

@Injectable()
export class FollowUpService {
  private readonly logger = new Logger(FollowUpService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly wahaService: WahaService,
    private readonly agentSharedService: AgentSharedService,
  ) {}

  async getConfig(tenantId?: string) {
    // SECURITY: config.followUpPrompt is fed straight into the LLM that messages
    // real customers (see generateFollowUpMessage below) -- a tenant with no
    // config row of their own must NEVER fall back to another tenant's row.
    // findFirst() with no filter is only safe for the tenant-less (superadmin)
    // global-settings path.
    const config = tenantId
      ? await this.prisma.followUpConfig.findUnique({ where: { tenantId } })
      : await this.prisma.followUpConfig.findFirst();

    if (!config) {
      return {
        isEnabled: false,
        scheduleTime: '09:00',
        inactivityHours: 24,
        followUpPrompt: null,
      };
    }
    return config;
  }

  async updateConfig(
    data: Partial<{
      isEnabled: boolean;
      scheduleTime: string;
      inactivityHours: number;
      followUpPrompt: string;
    }>,
    tenantId?: string,
  ) {
    // SECURITY: tidak ada fallback ke tenant pertama
    const targetTenantId = tenantId;
    if (!targetTenantId) {
      throw new BadRequestException('Tenant not found');
    }

    // ponytail: validasi kustom jam kirim follow-up (eksklusif Silver ke atas)
    if (data.scheduleTime && data.scheduleTime !== '10:00') {
      const tenant = await Promise.resolve(
        this.prisma.tenant?.findUnique?.({ where: { id: targetTenantId } }),
      ).catch(() => null);
      if (
        tenant &&
        (tenant.metadata as any)?.plan &&
        !isFeatureAllowed(tenant.metadata, 'customFollowUp')
      ) {
        throw new BadRequestException(
          'Fitur kustom jam kirim follow-up eksklusif untuk paket Silver ke atas.',
        );
      }
    }

    return this.prisma.followUpConfig.upsert({
      where: { tenantId: targetTenantId },
      update: data,
      create: {
        ...data,
        tenantId: targetTenantId,
      },
    });
  }

  private sleep(ms: number) {
    if (process.env.NODE_ENV === 'test') return Promise.resolve();
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  async getInactiveContacts(instanceName?: string, tenantId?: string) {
    // ponytail: sesi Personal Assistant (`asisten-*`) tidak boleh masuk antrean follow-up CRM
    if (instanceName?.startsWith('asisten-')) return [];
    const config = await this.getConfig(tenantId);
    if (!config.isEnabled) {
      return [];
    }

    // Jika inactivityHours === 0, ambang batas inaktivitas adalah 1 menit (mode testing cepat)
    const minutes =
      config.inactivityHours === 0 ? 1 : config.inactivityHours * 60;
    const inactivityMs = minutes * 60 * 1000;
    const cutoffTime = new Date(Date.now() - inactivityMs);

    const where: any = {
      ...(instanceName
        ? { instanceName }
        : { instanceName: { not: { startsWith: 'asisten-' } } }),
      lastMessageAt: { lt: cutoffTime },
      status: { not: 'CLOSED' },
      mode: { not: 'human' }, // ponytail: do not follow up conversations currently taken over by human admin
      contact: {
        phone: { not: { contains: 'broadcast' } },
      },
    };

    if (tenantId) {
      where.whatsappInstance = {
        tenantId,
        instanceName: { not: { startsWith: 'asisten-' } },
      };
    }

    const conversations = await this.prisma.conversation.findMany({
      where,
      include: {
        contact: true,
        messages: {
          where: { senderType: 'customer' },
          orderBy: { createdAt: 'desc' },
          take: 1,
          select: { createdAt: true },
        },
      },
    });

    const contactIds = conversations.map((c) => c.contactId);
    if (contactIds.length === 0) return [];

    const followedUp = await this.prisma.followUp.findMany({
      where: {
        contactId: { in: contactIds },
        ...(instanceName ? { instanceName } : {}),
      },
      select: {
        contactId: true,
        instanceName: true,
        followedUpAt: true,
        status: true,
        leaseExpiresAt: true,
      },
    });

    const followedUpMap = new Map<string, (typeof followedUp)[number]>();
    for (const f of followedUp) {
      followedUpMap.set(`${f.contactId}:${f.instanceName}`, f);
    }

    return conversations
      .filter((c) => {
        const followUp = followedUpMap.get(
          `${c.contactId}:${c.instanceName}`,
        );
        if (!followUp) return true;
        // A process can die after WAHA accepts a send but before its ACK is
        // persisted. Never automatically resend an expired SENDING lease or an
        // AMBIGUOUS attempt; these need reconciliation to avoid customer spam.
        if (followUp.status === 'SENDING' || followUp.status === 'AMBIGUOUS') {
          return false;
        }
        if (followUp.status && followUp.status !== 'SENT') return true;
        const lastCustomerMessage = c.messages?.[0];
        return (
          !!lastCustomerMessage &&
          lastCustomerMessage.createdAt > followUp.followedUpAt
        );
      })
      .map((c) => ({
        contactId: c.contactId,
        contactName: c.contact?.name,
        contactPhone: c.contact?.phone,
        instanceName: c.instanceName,
        lastMessageAt: c.lastMessageAt,
      }));
  }

  async generateFollowUpMessage(
    contactPhone: string,
    instanceName: string,
    limit: number = 10,
    tenantId?: string,
  ): Promise<string | null> {
    const config = await this.getConfig(tenantId);
    const defaultPrompt = `Anda adalah Customer Service yang ramah dan profesional. 
Tugas Anda: Buat pesan follow-up singkat (maks 2 kalimat) untuk pelanggan yang tidak merespons selama 24+ jam.
Konteks: Pelanggan terakhir berbicara tentang topik yang terlihat di 10 pesan terakhir di bawah.
Tujuan: Ingatkan pelanggan dengan natural, tanyakan apakah masih butuh bantuan, jangan pushy.
Bahasa: Indonesia. Maksimal 2 emoji. Tanpa markdown.`;

    const systemPrompt = config.followUpPrompt || defaultPrompt;

    const recentMessages = await this.agentSharedService.getRecentContext(
      contactPhone,
      instanceName,
      limit,
    );

    if (recentMessages.length === 0) {
      return 'Halo! Apakah masih ada yang bisa kami bantu? 😊';
    }

    const chatHistory = recentMessages
      .map((m) => `${m.senderType === 'bot' ? 'CS' : 'Customer'}: ${m.content}`)
      .join('\n');

    const userPrompt = `Riwayat chat 10 pesan terakhir:\n${chatHistory}\n\nBuat pesan follow-up singkat dan natural.`;

    try {
      const response = await this.agentSharedService.callLLM(
        userPrompt,
        systemPrompt,
        false,
      );
      return response.trim();
    } catch (e) {
      this.logger.error(
        `Failed to generate follow-up for ${contactPhone}: ${e.message}`,
      );
      return 'Halo! Apakah masih ada yang bisa kami bantu? 😊';
    }
  }

  async sendFollowUp(
    contactPhone: string,
    instanceName: string,
    text: string,
    contactId?: string,
  ) {
    let contact: any = null;
    let claimed = false;
    try {
      const cleanPhone = (contactPhone || '').replace(/[^0-9]/g, '');
      if (contactId) {
        try {
          contact = await this.prisma.contact.findUnique({
            where: { id: contactId },
          });
        } catch {}
      }
      if (!contact) {
        try {
          contact = await this.prisma.contact.findFirst({
            where: {
              OR: [
                { phone: contactPhone },
                { phone: cleanPhone },
                { phone: `+${cleanPhone}` },
                { phone: `${cleanPhone}@c.us` },
              ],
            },
          });
        } catch {}
      }
      if (!contact) {
        try {
          contact = await (this.prisma.contact as any).findUnique?.({
            where: { phone: contactPhone } as any,
          });
        } catch {}
      }
      if (!contact) {
        throw new Error(`Contact not found for phone: ${contactPhone}`);
      }

      // Claim the unique contact/session row before calling WAHA. The database
      // conditional update is the cross-replica lock; the in-memory map only
      // prevents duplicate batches in this process.
      const claimTime = new Date();
      const leaseExpiresAt = new Date(claimTime.getTime() + 15 * 60 * 1000);
      try {
        await this.prisma.followUp.create({
          data: {
            contactId: contact.id,
            instanceName,
            status: 'SENDING',
            followedUpAt: new Date(0),
            leaseExpiresAt,
          },
        });
        claimed = true;
      } catch (error: any) {
        if (error?.code !== 'P2002') throw error;
        const result = await this.prisma.followUp.updateMany({
          where: {
            contactId: contact.id,
            instanceName,
            status: { in: ['SENT', 'FAILED'] },
          },
          data: {
            status: 'SENDING',
            followedUpAt: new Date(0),
            leaseExpiresAt,
          },
        });
        claimed = result.count === 1;
      }
      if (!claimed) return { success: false, skipped: true, reason: 'already_claimed' };

      const sendResult = await this.wahaService.sendMessage(
        instanceName,
        contactPhone,
        text,
      );
      if (sendResult?.devGuarded) {
        await this.prisma.followUp.update({
          where: {
            contactId_instanceName: {
              contactId: contact.id,
              instanceName,
            },
          },
          data: { status: 'FAILED', leaseExpiresAt: null },
        });
        return { success: false, error: 'WhatsApp message was not sent' };
      }
      const sentAt = new Date();
      await this.prisma.followUp.update({
        where: {
          contactId_instanceName: {
            contactId: contact.id,
            instanceName,
          },
        },
        data: { status: 'SENT', followedUpAt: sentAt, leaseExpiresAt: null },
      });

      // 2. Sinkronkan ke percakapan (conversation) agar terupdate di panel monitoring chatbot
      let conversation: any = null;
      try {
        conversation = await this.prisma.conversation.findFirst({
          where: {
            instanceName,
            contactId: contact.id,
          },
        });
      } catch {}

      if (!conversation) {
        try {
          conversation = await this.prisma.conversation.findUnique({
            where: {
              instanceName_contactId: {
                instanceName,
                contactId: contact.id,
              },
            },
          });
        } catch {}
      }

      if (!conversation) {
        try {
          conversation = await this.prisma.conversation.create({
            data: {
              instanceName,
              contactId: contact.id,
              lastMessageAt: sentAt,
              status: 'OPEN',
            },
          });
        } catch {}
      } else {
        try {
          await this.prisma.conversation.update({
            where: { id: conversation.id },
            data: { lastMessageAt: sentAt },
          });
        } catch {}
      }

      // 3. Simpan riwayat pesan follow-up ke tabel messages
      const wahaMsgId =
        sendResult?.id?._serialized ||
        (typeof sendResult?.id === 'string' ? sendResult.id : undefined) ||
        sendResult?.messageId ||
        undefined;

      const conversationId = conversation?.id;
      if (conversationId) {
        let messageRecord: any = null;
        try {
          messageRecord = await this.prisma.message.create({
            data: {
              conversationId,
              senderType: 'bot',
              messageType: 'text',
              content: text,
              status: 'SENT',
              ...(wahaMsgId ? { wahaMessageId: String(wahaMsgId) } : {}),
              metadata: {
                isFollowUp: true,
                source: 'automated_follow_up',
                followUpAt: sentAt.toISOString(),
              },
            },
          });
        } catch (e) {
          this.logger.warn(
            `Failed to save follow-up message to messages table: ${e.message}`,
          );
        }

        // 4. Emit SSE realtime update ke monitoring chatbot
        if (messageRecord) {
          ChatStreamService.getInstance()?.emit({
            type: 'message',
            data: {
              conversationId,
              instanceName,
              tenantId: contact?.tenantId || null,
              message: messageRecord,
            },
          });
        }
      }

      this.logger.log(`Follow-up sent to ${contactPhone} on ${instanceName}`);
      return { success: true };
    } catch (e) {
      if (claimed && contact?.id) {
        // A timeout or persistence error can mean WAHA accepted the send but
        // the response never reached this process. Require reconciliation.
        await this.prisma.followUp.updateMany({
          where: {
            contactId: contact.id,
            instanceName,
            status: 'SENDING',
          },
          data: { status: 'AMBIGUOUS', leaseExpiresAt: null },
        }).catch(() => null);
      }
      this.logger.error(
        `Failed to send follow-up to ${contactPhone}: ${e.message}`,
      );
      return { success: false, error: e.message };
    }
  }

  private readonly processing = new Map<
    string,
    Promise<{ processed: number; sent: number; errors: number }>
  >();

  private async getInstanceTenantId(instanceName: string) {
    const instance = await this.prisma.whatsappInstance.findUnique({
      where: { instanceName },
      select: { tenantId: true },
    });
    return instance?.tenantId;
  }

  async processFollowUps(instanceName?: string, tenantId?: string) {
    const targetTenantId = tenantId ?? (instanceName
      ? await this.getInstanceTenantId(instanceName)
      : undefined);
    if (!targetTenantId) return { processed: 0, sent: 0, errors: 0 };
    if (this.processing.has(targetTenantId)) {
      this.logger.warn(
        'Follow-up batch is already in progress, skipping duplicate concurrent run.',
      );
      return { processed: 0, sent: 0, errors: 0, busy: true };
    }
    const batch = this.runFollowUps(instanceName, targetTenantId);
    this.processing.set(targetTenantId, batch);
    try {
      return await batch;
    } finally {
      this.processing.delete(targetTenantId);
    }
  }

  private async runFollowUps(instanceName: string | undefined, tenantId: string) {
      const inactiveContacts = await this.getInactiveContacts(
        instanceName,
        tenantId,
      );
      this.logger.log(
        `Found ${inactiveContacts.length} inactive contacts for follow-up`,
      );
      this.logger.debug(
        `Inactive contacts: ${JSON.stringify(inactiveContacts.map((c) => c.contactPhone))}`,
      );

      let sent = 0;
      let errors = 0;

      for (let i = 0; i < inactiveContacts.length; i++) {
        const contact = inactiveContacts[i];
        this.logger.log(
          `Processing follow-up for ${contact.contactPhone} on ${contact.instanceName}`,
        );
        const message = await this.generateFollowUpMessage(
          contact.contactPhone,
          contact.instanceName,
          10,
          tenantId,
        );

        if (message) {
          this.logger.log(
            `Generated follow-up for ${contact.contactPhone}: "${message.substring(0, 50)}..."`,
          );
          const result = await this.sendFollowUp(
            contact.contactPhone,
            contact.instanceName,
            message,
            contact.contactId,
          );
          if (result.success) {
            sent++;
          } else {
            errors++;
          }
        } else {
          this.logger.warn(`No message generated for ${contact.contactPhone}`);
          errors++;
        }

        // Jeda 2 menit antar nomor untuk keamanan anti-spam WhatsApp (kecuali kontak terakhir)
        if (i < inactiveContacts.length - 1) {
          this.logger.log(
            `[Follow-Up Anti-Spam] Menunggu jeda 2 menit sebelum berpindah ke nomor berikutnya...`,
          );
          await this.sleep(120000);
        }
      }

      return { processed: inactiveContacts.length, sent, errors };
  }

  private lastExecutedMinute?: number;

  // ponytail: runs every minute to match tenant's configured scheduleTime in Asia/Jakarta timezone
  @Cron('* * * * *')
  async scheduledFollowUp() {
    const now = new Date();
    const minute = Math.floor(now.getTime() / 60000);
    const nowWib = new Intl.DateTimeFormat('id-ID', {
      timeZone: 'Asia/Jakarta',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    })
      .format(now)
      .replace('.', ':');

    if (this.lastExecutedMinute === minute) return;
    this.lastExecutedMinute = minute;

    const activeConfigs = await this.prisma.followUpConfig.findMany({
      where: {
        isEnabled: true,
        scheduleTime: nowWib,
      },
    });

    await Promise.all(activeConfigs.map(async ({ tenantId }) => {
      try {
        for (let batch = this.processing.get(tenantId); batch; batch = this.processing.get(tenantId)) {
          await batch.catch(() => undefined);
        }
        this.logger.log(`[Scheduled Follow-Up WIB ${nowWib}] Menjalankan untuk tenant: ${tenantId}`);
        await this.processFollowUps(undefined, tenantId);
      } catch (error) {
        this.logger.error(`Scheduled follow-up failed for tenant ${tenantId}: ${error.message}`);
      }
    }));
  }

  private async buildCsInstanceWhere(tenantId?: string): Promise<any> {
    if (!tenantId) {
      return { instanceName: { not: { startsWith: 'asisten-' } } };
    }
    const instances = await this.prisma.whatsappInstance.findMany({
      where: {
        tenantId,
        instanceName: { not: { startsWith: 'asisten-' } },
      },
      select: { instanceName: true },
    });
    return { instanceName: { in: instances.map((i) => i.instanceName) } };
  }

  async getStats(tenantId?: string) {
    const where = { ...(await this.buildCsInstanceWhere(tenantId)), status: 'SENT' };

    const totalFollowUps = await this.prisma.followUp.count({ where });
    const inactiveContacts = await this.getInactiveContacts(
      undefined,
      tenantId,
    );
    return {
      totalFollowedUp: totalFollowUps,
      pendingCount: inactiveContacts.length,
      isEnabled: (await this.getConfig(tenantId)).isEnabled,
    };
  }

  async getHistory(skip = 0, take = 50, tenantId?: string) {
    const where = { ...(await this.buildCsInstanceWhere(tenantId)), status: 'SENT' };

    const [followUps, total] = await Promise.all([
      this.prisma.followUp.findMany({
        where,
        skip,
        take,
        orderBy: { followedUpAt: 'desc' },
        include: {
          contact: { select: { phone: true, name: true } },
        },
      }),
      this.prisma.followUp.count({ where }),
    ]);

    return {
      data: followUps.map((f) => ({
        id: f.id,
        contactPhone: f.contact?.phone,
        contactName: f.contact?.name,
        instanceName: f.instanceName,
        followedUpAt: f.followedUpAt,
      })),
      total,
    };
  }

  async manualTrigger(instanceName?: string, tenantId?: string) {
    this.logger.log('Manual follow-up triggered');
    if (!tenantId && !instanceName) {
      throw new BadRequestException('Tenant follow-up wajib ditentukan.');
    }

    const targetTenantId = tenantId ?? await this.getInstanceTenantId(instanceName!);
    if (!targetTenantId) {
      throw new BadRequestException('Tenant untuk instance follow-up tidak ditemukan.');
    }
    if (!(await this.canTriggerManually(targetTenantId))) {
      throw new BadRequestException(
        'Fitur antrean follow-up manual & trigger sekarang eksklusif untuk paket Silver ke atas.',
      );
    }
    return this.processFollowUps(instanceName, targetTenantId);
  }

  private async canTriggerManually(tenantId: string) {
    const tenant = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { metadata: true },
    });
    return !!tenant && (!(tenant.metadata as any)?.plan ||
      isFeatureAllowed(tenant.metadata, 'manualFollowUp'));
  }

  // Tambah kontak baru ke antrean follow-up
  async addToQueue(
    data: { phone: string; name?: string; instanceName?: string },
    tenantId?: string,
  ) {
    const cleanPhone = (data.phone || '').replace(/[^0-9]/g, '');
    if (!cleanPhone) {
      throw new Error('Nomor WhatsApp wajib diisi');
    }
    const name = data.name || `Pelanggan (+${cleanPhone})`;

    let instanceName = data.instanceName;
    if (!instanceName) {
      // ponytail: pilih instance milik tenant ini, bukan instance tenant lain
      const firstInst = await this.prisma.whatsappInstance.findFirst({
        where: tenantId ? { tenantId } : {},
      });
      instanceName = firstInst?.instanceName || 'default';
    } else if (tenantId) {
      const owned = await this.prisma.whatsappInstance.findFirst({
        where: { instanceName, tenantId },
      });
      if (!owned) {
        throw new ForbiddenException(
          'Akses ditolak: Instance ini bukan milik tenant Anda',
        );
      }
    }

    await this.prisma.whatsappInstance.upsert({
      where: { instanceName },
      update: {},
      create: { instanceName, status: 'WORKING', tenantId: tenantId || null },
    });

    const phoneWhere: any = {
      OR: [
        { phone: cleanPhone },
        { phone: `+${cleanPhone}` },
        { phone: `${cleanPhone}@c.us` },
      ],
    };
    const contactWhere: any = tenantId
      ? {
          AND: [
            phoneWhere,
            { OR: [{ tenantId }, { tenantId: null }] },
          ],
        }
      : phoneWhere;
    let contact = await this.prisma.contact.findFirst({ where: contactWhere });
    if (!contact) {
      contact = await this.prisma.contact.create({
        data: { phone: cleanPhone, name, tenantId },
      });
    } else if (data.name) {
      contact = await this.prisma.contact.update({
        where: { id: contact.id },
        data: {
          name: data.name,
          ...(tenantId && !contact.tenantId ? { tenantId } : {}),
        },
      });
    }

    // Set lastMessageAt ke waktu lampau agar langsung masuk daftar inaktif
    const config = await this.getConfig(tenantId);
    const minutes =
      config.inactivityHours === 0 ? 1 : config.inactivityHours * 60;
    const pastTime = new Date(Date.now() - (minutes + 1) * 60 * 1000);

    const conversation = await this.prisma.conversation.upsert({
      where: {
        instanceName_contactId: {
          instanceName,
          contactId: contact.id,
        },
      },
      update: {
        lastMessageAt: pastTime,
        status: 'OPEN',
      },
      create: {
        instanceName,
        contactId: contact.id,
        lastMessageAt: pastTime,
        status: 'OPEN',
      },
    });

    // Buat pesan dummy agar AI punya konteks obrolan
    await this.prisma.message.create({
      data: {
        conversationId: conversation.id,
        senderType: 'customer',
        content: 'Halo kak, saya tertarik dengan informasinya...',
        status: 'RECEIVED',
        createdAt: pastTime,
      },
    });

    // Hapus dari riwayat FollowUp jika ada agar statusnya pending
    await this.prisma.followUp.deleteMany({
      where: {
        contactId: contact.id,
        instanceName,
      },
    });

    return {
      success: true,
      message: `Kontak +${cleanPhone} berhasil ditambahkan ke antrean follow-up!`,
      contactId: contact.id,
      instanceName,
    };
  }

  // Hapus satu kontak dari antrean follow-up
  async removeFromQueue(contactId: string, instanceName: string) {
    await this.prisma.followUp.upsert({
      where: {
        contactId_instanceName: {
          contactId,
          instanceName,
        },
      },
      update: {},
      create: {
        contactId,
        instanceName,
      },
    });
    return {
      success: true,
      message: 'Kontak berhasil dihapus dari antrean follow-up',
    };
  }

  // Bersihkan antrean follow-up (abort nomor lain agar tersisa hanya nomor yang ditest)
  async clearPendingFollowUps(exceptPhone?: string) {
    const cleanExcept = exceptPhone ? exceptPhone.replace(/[^0-9]/g, '') : null;
    const inactive = await this.getInactiveContacts();
    for (const item of inactive) {
      if (
        cleanExcept &&
        item.contactPhone?.replace(/[^0-9]/g, '') === cleanExcept
      ) {
        continue;
      }
      await this.prisma.followUp.upsert({
        where: {
          contactId_instanceName: {
            contactId: item.contactId,
            instanceName: item.instanceName,
          },
        },
        update: {},
        create: {
          contactId: item.contactId,
          instanceName: item.instanceName,
        },
      });
    }
    return { success: true, message: 'Antrean lain berhasil dibersihkan' };
  }

  // Uji Coba & Testing Simulator: Menjadikan nomor tertentu siap difollow-up
  async simulateFollowUpContact(data: {
    phone: string;
    name?: string;
    instanceName?: string;
    inactivityMinutes?: number;
    inactivityHours?: number;
    clearOthers?: boolean;
    autoTriggerInSeconds?: number;
    activateFollowUp?: boolean;
  }) {
    const cleanPhone = (data.phone || '').replace(/[^0-9]/g, '');
    if (!cleanPhone) {
      throw new Error('Nomor telepon wajib diisi');
    }
    const name = data.name || `Pelanggan Test (+${cleanPhone})`;

    // Hitung delay menit: default 1 menit jika diminta
    const delayMinutes =
      data.inactivityMinutes !== undefined
        ? data.inactivityMinutes
        : data.inactivityHours !== undefined
          ? data.inactivityHours * 60
          : 1;

    // 1. Dapatkan instanceName (ambil dari param, atau instance pertama yang ada)
    let instanceName = data.instanceName;
    if (!instanceName) {
      const firstInst = await this.prisma.whatsappInstance.findFirst();
      instanceName = firstInst?.instanceName || 'default';
    }

    // 2. Pastikan instance tercatat di DB
    await this.prisma.whatsappInstance.upsert({
      where: { instanceName },
      update: {},
      create: { instanceName, status: 'WORKING' },
    });

    // 3. Pastikan contact ada
    let contact = await this.prisma.contact.findFirst({
      where: { phone: cleanPhone },
    });
    if (!contact) {
      contact = await this.prisma.contact.create({
        data: { phone: cleanPhone, name },
      });
    } else {
      contact = await this.prisma.contact.update({
        where: { id: contact.id },
        data: { name },
      });
    }

    // 4. Hitung waktu mundur: disetel lebih lama dari delayMinutes agar terdeteksi inaktif
    const pastTime = new Date(Date.now() - (delayMinutes + 1) * 60 * 1000);

    // 5. Buat / update conversation dengan lastMessageAt di masa lalu
    const conversation = await this.prisma.conversation.upsert({
      where: {
        instanceName_contactId: {
          instanceName,
          contactId: contact.id,
        },
      },
      update: {
        lastMessageAt: pastTime,
        status: 'OPEN',
      },
      create: {
        instanceName,
        contactId: contact.id,
        lastMessageAt: pastTime,
        status: 'OPEN',
      },
    });

    // Buat 1 pesan dummy terakhir dari customer di conversation tersebut agar AI punya konteks riwayat
    await this.prisma.message.create({
      data: {
        conversationId: conversation.id,
        senderType: 'customer',
        content: 'Halo kak, saya mau tanya info lebih lanjut dong...',
        status: 'RECEIVED',
        createdAt: pastTime,
      },
    });

    // 6. Hapus dari riwayat followUp jika nomor ini sudah pernah difollow-up, agar masuk antrean lagi
    await this.prisma.followUp.deleteMany({
      where: {
        contactId: contact.id,
        instanceName,
      },
    });

    // 7. Bersihkan antrean nomor lain jika clearOthers: true (agar HANYA 1 nomor ini di list)
    if (data.clearOthers) {
      await this.clearPendingFollowUps(cleanPhone);
    }

    // 8. Jika diminta aktifkan follow-up, aktifkan config (jika delay 1 menit, set inactivityHours = 0)
    if (data.activateFollowUp !== false) {
      await this.updateConfig({
        isEnabled: true,
        inactivityHours: delayMinutes <= 5 ? 0 : Math.floor(delayMinutes / 60),
      });
    }

    // 9. Jika autoTriggerInSeconds disetel, jalankan timeout
    if (data.autoTriggerInSeconds && data.autoTriggerInSeconds > 0) {
      setTimeout(() => {
        this.logger.log(
          `[AUTO-TRIGGER] Menjalankan follow-up otomatis untuk ${cleanPhone} setelah ${data.autoTriggerInSeconds} detik`,
        );
        this.processFollowUps(instanceName);
      }, data.autoTriggerInSeconds * 1000);
    }

    return {
      success: true,
      message: `Nomor +${cleanPhone} berhasil diset sebagai satu-satunya antrean follow-up (delay ${delayMinutes} menit)!`,
      contactId: contact.id,
      instanceName,
      lastMessageAt: pastTime,
    };
  }
}
