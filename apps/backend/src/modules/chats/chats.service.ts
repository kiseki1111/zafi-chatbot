import {
  Injectable,
  NotFoundException,
  BadRequestException,
  BadGatewayException,
  ForbiddenException,
  InternalServerErrorException,
  Logger,
} from '@nestjs/common';
import { PrismaService } from '../../core/prisma/prisma.service';
import { WahaService } from '../waha/waha.service';
import { ChatStreamService } from './chat-stream.service';

const CONFIRMED_OUTGOING_STATUSES = ['SENT', 'DELIVERED', 'READ', 'PLAYED'];

@Injectable()
export class ChatsService {
  private readonly logger = new Logger(ChatsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly wahaService: WahaService,
    private readonly chatStreamService: ChatStreamService,
  ) {}

  private isVisibleChatMessage(m: {
    senderType?: string | null;
    status?: string | null;
  }): boolean {
    if (String(m?.senderType || '').trim().toLowerCase() === 'customer') {
      return true;
    }
    return CONFIRMED_OUTGOING_STATUSES.includes(
      String(m?.status || '').trim().toUpperCase(),
    );
  }

  // ponytail: samakan dengan webhook — hindari row ganda saat message.any ikut menyimpan
  private async confirmSentMessage(message: any, sendRes: any): Promise<any> {
    const rawId = sendRes?.id?._serialized || sendRes?.id;
    const wahaMessageId = typeof rawId === 'string' && rawId ? rawId : undefined;
    if (!message?.id || typeof this.prisma.message?.update !== 'function') {
      return {
        ...message,
        ...(wahaMessageId ? { wahaMessageId } : {}),
        status: 'SENT',
      };
    }
    try {
      return await this.prisma.message.update({
        where: { id: message.id },
        data: {
          status: 'SENT',
          ...(wahaMessageId ? { wahaMessageId } : {}),
        },
        include: {
          sender: { select: { id: true, name: true } },
        },
      });
    } catch (e: any) {
      if (e.code === 'P2002' && wahaMessageId) {
        await this.prisma.message
          .delete?.({ where: { id: message.id } })
          .catch(() => null);
        const existing = await this.prisma.message
          .findUnique?.({
            where: { wahaMessageId },
            include: { sender: { select: { id: true, name: true } } },
          })
          .catch(() => null);
        if (existing) return existing;
      }
      throw e;
    }
  }

  private async executeOutgoingSend(
    conversationId: string,
    agentId: string | undefined,
    tenantId: string | undefined,
    messageData: {
      messageType: 'text' | 'image';
      content: string;
      metadata?: Record<string, any>;
    },
    sendFn: (instanceName: string, chatId: string) => Promise<any>,
    errorLogPrefix: string,
  ) {
    const conversation = await this.prisma.conversation.findUnique({
      where: { id: conversationId },
      include: { contact: true, whatsappInstance: true },
    });
    if (!conversation) throw new NotFoundException('Conversation not found');
    this.assertConversationTenant(conversation, tenantId);

    const chatId = conversation.contact.phone;
    const instanceName = conversation.instanceName;

    let validAgentId: string | null = null;
    if (agentId) {
      const user = await this.prisma.user.findUnique({
        where: { id: agentId },
      });
      if (user) validAgentId = user.id;
    }

    const pendingMessage = await this.prisma.message.create({
      data: {
        conversationId,
        senderType: 'agent',
        ...(validAgentId ? { senderId: validAgentId } : {}),
        messageType: messageData.messageType,
        content: messageData.content,
        ...(messageData.metadata ? { metadata: messageData.metadata } : {}),
        status: 'PENDING',
      },
    });

    let sendRes: any;
    try {
      sendRes = await sendFn(instanceName, chatId);
    } catch (e: any) {
      this.logger.warn(`${errorLogPrefix}: ${e?.message || e}`);
      if (typeof this.prisma.message?.update === 'function') {
        await this.prisma.message
          .update({
            where: { id: pendingMessage.id },
            data: { status: 'ERROR' },
          })
          .catch(() => null);
      }
      throw new BadGatewayException({
        message: 'Gagal mengirim pesan ke WhatsApp. Pastikan sesi WhatsApp aktif dan terhubung.',
        messageId: pendingMessage.id,
      });
    }

    if (sendRes?.devGuarded) {
      this.logger.warn(
        `${errorLogPrefix}: pengiriman diblokir oleh WAHA_DEV_TEST_PHONE (devGuarded)`,
      );
      if (typeof this.prisma.message?.update === 'function') {
        await this.prisma.message
          .update({
            where: { id: pendingMessage.id },
            data: { status: 'ERROR' },
          })
          .catch(() => null);
      }
      throw new BadGatewayException({
        message:
          'Pengiriman diblokir oleh WAHA_DEV_TEST_PHONE (mode simulasi dev, pesan tidak dikirim ke WhatsApp).',
        devGuarded: true,
        messageId: pendingMessage.id,
      });
    }

    let confirmedMessage: any;
    try {
      confirmedMessage = await this.confirmSentMessage(pendingMessage, sendRes);
    } catch (persistErr: any) {
      const rawId = sendRes?.id?._serialized || sendRes?.id;
      this.logger.error(
        `Pesan ${pendingMessage.id} sudah dikirim ke WAHA (wahaMessageId=${typeof rawId === 'string' ? rawId : '-'}) tetapi gagal menyimpan status SENT ke DB: ${persistErr?.message || persistErr}`,
      );
      throw new InternalServerErrorException({
        message:
          'Pesan sudah terkirim ke WhatsApp, tetapi gagal menyimpan status terkirim ke database. Jangan kirim ulang sebelum memeriksa riwayat.',
        messageId: pendingMessage.id,
        sentViaWaha: true,
        statusPersisted: false,
      });
    }

    await this.prisma.conversation.update({
      where: { id: conversationId },
      data: { lastMessageAt: new Date() },
    });

    // SECURITY: tenantId wajib diisi — tanpa ini, filter isolasi tenant di ChatStreamService
    // memperlakukan event sebagai "lolos ke semua subscriber" (bocor lintas-tenant).
    this.chatStreamService.emit({
      type: 'message',
      data: {
        conversationId,
        instanceName,
        tenantId: conversation.whatsappInstance?.tenantId || null,
        message: confirmedMessage,
      },
    });

    return confirmedMessage;
  }

  // ponytail: fail-closed — instance tanpa tenant tidak boleh diakses tenant mana pun
  private assertConversationTenant(
    conversation: { whatsappInstance?: { tenantId: string | null } | null },
    tenantId?: string,
  ) {
    if (!tenantId) return;
    if (conversation.whatsappInstance?.tenantId !== tenantId) {
      throw new ForbiddenException(
        'Akses ditolak: Percakapan bukan milik tenant Anda',
      );
    }
  }

  async getConversations(instanceName?: string, tenantId?: string) {
    const where: any = {};
    if (instanceName && instanceName !== 'all') {
      where.instanceName = instanceName;
    }
    if (tenantId) {
      where.whatsappInstance = { tenantId };
    }
    const conversations = await this.prisma.conversation.findMany({
      where: {
        ...where,
        contact: {
          phone: { not: { contains: 'broadcast' } },
        },
      },
      orderBy: { lastMessageAt: 'desc' },
      include: {
        assignedTo: {
          select: { id: true, name: true, email: true },
        },
        contact: true,
        messages: {
          where: {
            OR: [
              { senderType: 'customer' },
              { status: { in: CONFIRMED_OUTGOING_STATUSES } },
            ],
          },
          orderBy: { createdAt: 'desc' },
          take: 10,
        },
      },
    });

    const mapped = conversations.map((c) => {
      const visibleConvMessages = (c.messages || []).filter((m: any) =>
        this.isVisibleChatMessage(m),
      );
      let realPhone = c.contact?.phone || '';
      for (const msg of visibleConvMessages) {
        const meta = msg.metadata as any;
        const alt =
          meta?._data?.key?.remoteJidAlt ||
          meta?._data?.remoteJidAlt ||
          meta?._data?.senderAlt ||
          meta?._data?.key?.participant;
        if (alt && !alt.includes('@lid')) {
          realPhone = alt;
          break;
        }
      }

      const cleanPhone = (realPhone || '')
        .replace(/@(c\.us|s\.whatsapp\.net|lid|broadcast)$/i, '')
        .replace(/^\+/, '');

      const contactMeta = (c.contact?.metadata as Record<string, any>) || {};

      // Settingan nama di nomornya (WhatsApp profile pushname / notifyName)
      let profileName = contactMeta.profileName || contactMeta.pushName || null;
      if (!profileName) {
        for (const msg of c.messages || []) {
          const meta = msg.metadata as any;
          const notify = meta?._data?.notifyName || meta?.sender?.pushname;
          if (
            notify &&
            typeof notify === 'string' &&
            notify.trim() &&
            notify.trim().toLowerCase() !== 'anonim' &&
            !notify.startsWith('+') &&
            notify !== cleanPhone
          ) {
            profileName = notify.trim();
            break;
          }
        }
      }

      const selfDeclared = contactMeta.selfDeclaredName;
      const contactName = c.contact?.name;

      const isUnidentified = (name?: string | null): boolean => {
        if (!name) return true;
        const trimmed = name.trim();
        return (
          trimmed === '' ||
          trimmed.toLowerCase() === 'anonim' ||
          trimmed.toLowerCase() === 'pelanggan baru' ||
          trimmed.toLowerCase() === 'pelanggan simulator' ||
          trimmed === cleanPhone ||
          trimmed === `+${cleanPhone}` ||
          trimmed === c.contact?.phone ||
          /^\+?\d{8,16}$/.test(trimmed)
        );
      };

      let displayName: string;

      // 1. Prioritas Tertinggi: Nama yang dinyatakan sendiri oleh pelanggan (Self-declared)
      if (selfDeclared && !isUnidentified(selfDeclared)) {
        displayName = selfDeclared;
      }
      // 2. Prioritas Kedua: Nama kontak teridentifikasi yang tersimpan di database CRM
      else if (contactName && !isUnidentified(contactName)) {
        displayName = contactName;
      }
      // 3. Prioritas Ketiga: Settingan nama di nomornya (WhatsApp profile pushname / notifyName)
      else if (profileName && !isUnidentified(profileName)) {
        displayName = profileName;
      }
      // 4. Paling bawah: Jika tidak teridentifikasi atau Anonim -> tetap tampilkan nomor telepon
      else {
        displayName = cleanPhone
          ? `+${cleanPhone}`
          : c.contact?.phone
            ? `+${c.contact.phone.replace(/^\+/, '')}`
            : 'Pelanggan';
      }

      return {
        ...c,
        messages: visibleConvMessages,
        contactName: displayName,
        contactNumber: cleanPhone,
        contactMetadata: contactMeta,
      };
    });

    // ponytail: deduplicate conversation list by instance:contactNumber, keep one with more messages
    const seen = new Map<string, (typeof mapped)[0]>();
    for (const conv of mapped) {
      const key = `${conv.instanceName}:${conv.contactNumber}`;
      const existing = seen.get(key);
      if (!existing) {
        seen.set(key, conv);
      } else if (
        (conv.messages?.length || 0) > (existing.messages?.length || 0)
      ) {
        seen.set(key, conv);
      }
    }
    return Array.from(seen.values());
  }

  async getMessages(
    conversationId: string,
    skip: number = 0,
    take: number = 20,
    tenantId?: string,
  ) {
    const conversation = await this.prisma.conversation.findUnique({
      where: { id: conversationId },
      include: { whatsappInstance: true },
    });
    if (!conversation) throw new NotFoundException('Conversation not found');

    this.assertConversationTenant(conversation, tenantId);

    const safeTake = Math.min(Math.max(1, Number(take) || 20), 100);

    const messages = await this.prisma.message.findMany({
      where: {
        conversationId,
        OR: [
          { senderType: 'customer' },
          { status: { in: CONFIRMED_OUTGOING_STATUSES } },
        ],
      },
      orderBy: { createdAt: 'desc' },
      skip,
      take: safeTake,
      include: {
        sender: {
          select: { id: true, name: true },
        },
      },
    });

    const visibleMessages = messages.filter((m: any) =>
      this.isVisibleChatMessage(m),
    );

    return visibleMessages.reverse(); // Return oldest first for chat UI
  }

  // Admin membuka percakapan -- nol-kan badge unread di monitoring
  async markAsRead(conversationId: string, tenantId?: string) {
    const conversation = await this.prisma.conversation.findUnique({
      where: { id: conversationId },
      include: { whatsappInstance: true },
    });
    if (!conversation) throw new NotFoundException('Conversation not found');
    this.assertConversationTenant(conversation, tenantId);

    if (conversation.unreadCount === 0) return conversation;

    return this.prisma.conversation.update({
      where: { id: conversationId },
      data: { unreadCount: 0 },
    });
  }

  async getContactProfile(conversationId: string, tenantId?: string) {
    const conversation = await this.prisma.conversation.findUnique({
      where: { id: conversationId },
      include: { contact: true, whatsappInstance: true },
    });
    if (!conversation) throw new NotFoundException('Conversation not found');

    this.assertConversationTenant(conversation, tenantId);

    let phone = conversation.contact?.phone || '';
    const instanceName = conversation.instanceName;

    let pfpUrl: string | null = null;
    let bio: string | null = null;

    if (instanceName && phone) {
      // Jika nomor tersimpan masih berakhiran LID atau format LID, resolve ke nomor telepon asli (@c.us)
      if (phone.includes('@lid') || phone.length > 13) {
        try {
          const lidId = phone.includes('@') ? phone : `${phone}@lid`;
          const wahaContact = await this.wahaService.getContact(
            instanceName,
            lidId,
          );
          if (wahaContact?.id && !wahaContact.id.includes('@lid')) {
            const realPhone = wahaContact.id.replace(
              /@(c\.us|s\.whatsapp\.net)$/i,
              '',
            );
            // Update juga ke DB agar permanen benar
            await this.prisma.contact
              .update({
                where: { id: conversation.contactId },
                data: { phone: realPhone },
              })
              .catch(() => null);
            phone = realPhone;
          }
        } catch {}
      }

      [pfpUrl, bio] = await Promise.all([
        this.wahaService
          .getContactProfilePicture(instanceName, phone)
          .catch(() => null),
        this.wahaService.getContactAbout(instanceName, phone).catch(() => null),
      ]);
    }

    return {
      contactId: conversation.contact?.id,
      name: conversation.contact?.name,
      phone: phone,
      profilePicture: pfpUrl,
      about: bio,
      instanceName,
    };
  }

  // Admin takeover: set mode=human, assign agent
  async takeoverConversation(
    conversationId: string,
    agentId?: string,
    tenantId?: string,
  ) {
    const conversation = await this.prisma.conversation.findUnique({
      where: { id: conversationId },
      include: { whatsappInstance: true },
    });
    if (!conversation) throw new NotFoundException('Conversation not found');
    this.assertConversationTenant(conversation, tenantId);

    let validAgentId: string | null = null;
    if (agentId) {
      const user = await this.prisma.user.findUnique({
        where: { id: agentId },
      });
      if (user) validAgentId = user.id;
    }
    if (!validAgentId) {
      const defaultAdmin = await this.prisma.user.findFirst({
        where: { role: { in: ['administrator', 'manager', 'owner', 'ADMIN'] } },
      });
      validAgentId = defaultAdmin?.id || null;
    }

    const updated = await this.prisma.conversation.update({
      where: { id: conversationId },
      data: {
        mode: 'human',
        ...(validAgentId ? { assignedToId: validAgentId } : {}),
      },
      include: { assignedTo: { select: { id: true, name: true } } },
    });

    if (validAgentId) {
      await this.prisma.conversationAssignment
        .create({
          data: { conversationId, agentId: validAgentId },
        })
        .catch((e) =>
          this.logger.debug(`Assignment already exists or error: ${e.message}`),
        );
    }

    return updated;
  }

  // Release conversation back to bot
  async releaseConversation(conversationId: string, tenantId?: string) {
    const conversation = await this.prisma.conversation.findUnique({
      where: { id: conversationId },
      include: { whatsappInstance: true },
    });
    if (!conversation) throw new NotFoundException('Conversation not found');
    this.assertConversationTenant(conversation, tenantId);

    return this.prisma.conversation.update({
      where: { id: conversationId },
      data: { mode: 'bot', assignedToId: null },
    });
  }

  // Admin send text message
  async sendMessage(
    conversationId: string,
    agentId: string | undefined,
    text: string,
    tenantId?: string,
  ) {
    return this.executeOutgoingSend(
      conversationId,
      agentId,
      tenantId,
      { messageType: 'text', content: text },
      (instanceName, chatId) =>
        this.wahaService.sendMessage(instanceName, chatId, text),
      'WAHA kirim gagal',
    );
  }

  // Admin send image from URL (already hosted image)
  async sendImageUrl(
    conversationId: string,
    agentId: string | undefined,
    imageUrl: string,
    caption?: string,
    tenantId?: string,
  ) {
    return this.executeOutgoingSend(
      conversationId,
      agentId,
      tenantId,
      {
        messageType: 'image',
        content: caption || '',
        metadata: { mediaUrl: imageUrl },
      },
      (instanceName, chatId) =>
        this.wahaService.sendImage(instanceName, chatId, imageUrl, caption),
      'WAHA sendImage gagal',
    );
  }

  // Admin send image from base64 upload
  async sendImageBase64(
    conversationId: string,
    agentId: string | undefined,
    base64: string,
    mimeType: string,
    caption?: string,
    tenantId?: string,
  ) {
    const dataUrl = `data:${mimeType};base64,${base64}`;
    return this.executeOutgoingSend(
      conversationId,
      agentId,
      tenantId,
      {
        messageType: 'image',
        content: caption || '',
        metadata: { mediaUrl: dataUrl },
      },
      (instanceName, chatId) =>
        this.wahaService.sendImageBase64(
          instanceName,
          chatId,
          base64,
          mimeType,
          caption,
        ),
      'WAHA sendImage base64 gagal',
    );
  }

  // Simulation: Mock incoming customer message (text or image)
  async mockIncomingMessage(dto: {
    phone: string;
    name?: string;
    text?: string;
    imageUrl?: string;
    instanceName?: string;
  }) {
    const instanceName = dto.instanceName || 'dev-session';
    const phone = dto.phone;
    const name = dto.name || `Pelanggan ${phone.slice(-4)}`;

    // 1. Pastikan instance ada di DB
    await this.prisma.whatsappInstance.upsert({
      where: { instanceName },
      update: { status: 'WORKING' },
      create: {
        instanceName,
        status: 'WORKING',
        profileName: 'Simulasi Bot WA',
      },
    });

    // 2. Upsert Contact
    let contact = await this.prisma.contact.findFirst({ where: { phone } });
    if (!contact) {
      contact = await this.prisma.contact.create({
        data: { phone, name, status: 'NEW', source: 'WHATSAPP' },
      });
    } else {
      contact = await this.prisma.contact.update({
        where: { id: contact.id },
        data: { name },
      });
    }

    // 3. Upsert Conversation
    const conversation = await this.prisma.conversation.upsert({
      where: {
        instanceName_contactId: {
          instanceName,
          contactId: contact.id,
        },
      },
      update: {
        lastMessageAt: new Date(),
        unreadCount: { increment: 1 },
      },
      create: {
        instanceName,
        contactId: contact.id,
        status: 'OPEN',
        mode: 'bot',
        unreadCount: 1,
      },
    });

    // 4. Create Incoming Message
    const isImage = !!dto.imageUrl;
    const message = await this.prisma.message.create({
      data: {
        conversationId: conversation.id,
        senderType: 'customer',
        messageType: isImage ? 'image' : 'text',
        content: dto.text || (isImage ? 'Mengirim foto' : ''),
        metadata: isImage ? { mediaUrl: dto.imageUrl } : undefined,
        status: 'RECEIVED',
      },
    });

    return { success: true, conversation, message };
  }

  // Real WAHA Test: Kirim text/image langsung ke WAHA API dan verifikasi responnya
  async testRealWahaSend(dto: {
    sessionName: string;
    chatId: string;
    text?: string;
    imageUrl?: string;
    base64?: string;
    mimeType?: string;
  }) {
    const { default: axios } = await import('axios');
    const wahaUrl = process.env.WAHA_API_URL || 'http://127.0.0.1:3000';
    const apiKey = (
      process.env.WAHA_API_KEY ||
      process.env.WHATSAPP_API_KEY ||
      ''
    ).replace(/"/g, '');
    const headers = {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      'X-Api-Key': apiKey,
    };

    let targetChatId = dto.chatId;
    if (!targetChatId.includes('@')) {
      targetChatId = `${targetChatId}@c.us`;
    }

    const testResult: any = {
      wahaUrl,
      sessionName: dto.sessionName,
      targetChatId,
      timestamp: new Date().toISOString(),
      wahaSessionStatus: 'unknown',
      sendSuccess: false,
      response: null,
      error: null,
    };

    // 1. Cek status sesi di WAHA
    try {
      const sessionRes = await axios.get(
        `${wahaUrl}/api/sessions/${dto.sessionName}`,
        { headers },
      );
      testResult.wahaSessionStatus = sessionRes.data?.status || 'OK';
    } catch (e: any) {
      testResult.wahaSessionStatus = e.response?.data?.message || e.message;
    }

    // 2. Kirim pesan / gambar
    try {
      if (dto.base64 && dto.mimeType) {
        // Kirim Image Base64
        const res = await axios.post(
          `${wahaUrl}/api/sendImage`,
          {
            session: dto.sessionName,
            chatId: targetChatId,
            file: {
              mimetype: dto.mimeType,
              filename: 'test-image.jpg',
              data: dto.base64,
            },
            caption: dto.text || undefined,
          },
          { headers },
        );
        testResult.sendSuccess = true;
        testResult.response = res.data;
      } else if (dto.imageUrl) {
        // Download image lalu kirim Base64
        const imgRes = await axios.get(dto.imageUrl, {
          responseType: 'arraybuffer',
        });
        const base64Data = Buffer.from(imgRes.data).toString('base64');
        const mime = String(imgRes.headers['content-type'] || 'image/jpeg');

        const res = await axios.post(
          `${wahaUrl}/api/sendImage`,
          {
            session: dto.sessionName,
            chatId: targetChatId,
            file: {
              mimetype: mime.includes('text/html') ? 'image/jpeg' : mime,
              filename: 'test-image.jpg',
              data: base64Data,
            },
            caption: dto.text || undefined,
          },
          { headers },
        );
        testResult.sendSuccess = true;
        testResult.response = res.data;
      } else if (dto.text) {
        // Kirim Text
        const res = await axios.post(
          `${wahaUrl}/api/sendText`,
          {
            session: dto.sessionName,
            chatId: targetChatId,
            text: dto.text,
          },
          { headers },
        );
        testResult.sendSuccess = true;
        testResult.response = res.data;
      } else {
        throw new BadRequestException('Harus menyertakan text atau gambar');
      }
    } catch (e: any) {
      testResult.sendSuccess = false;
      testResult.error = e.response?.data || e.message;
    }

    return testResult;
  }
}
