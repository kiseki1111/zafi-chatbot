jest.mock('@nestjs/schedule', () => ({
  Cron: () => () => {},
  CronExpression: {
    EVERY_DAY_AT_9AM: '0 9 * * *',
    EVERY_MINUTE: '* * * * *',
  },
}));

import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException } from '@nestjs/common';
import { FollowUpService } from './follow-up.service';
import { PrismaService } from '../../../core/prisma/prisma.service';
import { WahaService } from '../waha.service';
import { AgentSharedService } from '../../../core/agent-shared/agent-shared.service';

describe('FollowUpService', () => {
  let service: FollowUpService;

  const mockPrisma = {
    followUpConfig: {
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      findMany: jest.fn(),
      upsert: jest.fn(),
    },
    followUp: {
      count: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
      upsert: jest.fn(),
    },
    whatsappInstance: {
      findUnique: jest.fn(),
      findMany: jest.fn(),
    },
    contact: {
      findFirst: jest.fn(),
      findUnique: jest.fn(),
      update: jest.fn(),
    },
    conversation: {
      findMany: jest.fn(),
      findFirst: jest.fn(),
      findUnique: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
    },
    message: {
      create: jest.fn(),
    },
    tenant: {
      findFirst: jest.fn(),
      findUnique: jest.fn(),
    },
  };

  const mockWaha = {
    sendMessage: jest.fn().mockResolvedValue({ id: 'waha-msg-123' }),
    sendTextMessage: jest.fn(),
  };

  const mockAgentShared = {
    getRecentContext: jest.fn().mockResolvedValue([]),
    callLLM: jest
      .fn()
      .mockResolvedValue('Halo Kak, ada yang bisa dibantu kembali?'),
    generateFollowUpText: jest.fn(),
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    mockPrisma.tenant.findUnique.mockResolvedValue(null);
    mockPrisma.tenant.findFirst.mockResolvedValue(null);
    mockPrisma.followUpConfig.findUnique.mockResolvedValue(null);
    mockPrisma.followUpConfig.findFirst.mockResolvedValue(null);

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        FollowUpService,
        { provide: PrismaService, useValue: mockPrisma },
        { provide: WahaService, useValue: mockWaha },
        { provide: AgentSharedService, useValue: mockAgentShared },
      ],
    }).compile();

    service = module.get<FollowUpService>(FollowUpService);
  });

  it('harus terdefinisi', () => {
    expect(service).toBeDefined();
  });

  describe('getConfig', () => {
    it('harus mengembalikan konfigurasi default jika belum ada di database', async () => {
      mockPrisma.followUpConfig.findUnique.mockResolvedValue(null);
      mockPrisma.followUpConfig.findFirst.mockResolvedValue(null);

      const config = await service.getConfig('tenant-1');
      expect(config.isEnabled).toBe(false);
      expect(config.scheduleTime).toBe('09:00');
      expect(config.inactivityHours).toBe(24);
    });

    it('harus mengembalikan konfigurasi yang tersimpan jika ada', async () => {
      const saved = {
        id: 'cfg-1',
        tenantId: 'tenant-1',
        isEnabled: true,
        scheduleTime: '11:00',
        inactivityHours: 48,
      };
      mockPrisma.followUpConfig.findUnique.mockResolvedValue(saved);

      const config = await service.getConfig('tenant-1');
      expect(config.isEnabled).toBe(true);
      expect(config.scheduleTime).toBe('11:00');
    });

    it('SECURITY: tidak boleh bocor ke config tenant lain jika tenant ini belum punya config sendiri', async () => {
      // tenant-1 belum punya FollowUpConfig sendiri...
      mockPrisma.followUpConfig.findUnique.mockResolvedValue(null);
      // ...tapi tenant lain (misal tenant demo) sudah, dan findFirst() tanpa
      // filter akan mengembalikannya jika tidak di-guard dengan benar.
      mockPrisma.followUpConfig.findFirst.mockResolvedValue({
        id: 'cfg-other-tenant',
        tenantId: 'tenant-ZAFI-DEMO',
        isEnabled: true,
        scheduleTime: '03:00',
        inactivityHours: 1,
        followUpPrompt: 'Prompt rahasia bisnis tenant lain',
      });

      const config = await service.getConfig('tenant-1');

      // Harus default aman, BUKAN config tenant-ZAFI-DEMO
      expect(config.followUpPrompt).not.toBe('Prompt rahasia bisnis tenant lain');
      expect(config.isEnabled).toBe(false);
      expect(config.inactivityHours).toBe(24);
      // findFirst() tanpa filter tidak boleh dipanggil sama sekali saat tenantId ada
      expect(mockPrisma.followUpConfig.findFirst).not.toHaveBeenCalled();
    });
  });

  describe('updateConfig', () => {
    it('harus melakukan upsert konfigurasi follow up tenant', async () => {
      const updateData = { isEnabled: true, scheduleTime: '08:30' };
      mockPrisma.followUpConfig.upsert.mockResolvedValue({
        id: 'cfg-1',
        tenantId: 'tenant-1',
        ...updateData,
      });

      const result = await service.updateConfig(updateData, 'tenant-1');
      expect(mockPrisma.followUpConfig.upsert).toHaveBeenCalledWith({
        where: { tenantId: 'tenant-1' },
        update: updateData,
        create: { ...updateData, tenantId: 'tenant-1' },
      });
      expect(result.scheduleTime).toBe('08:30');
    });

    it('harus menolak kustom scheduleTime jika tenant berada di paket Lite (400)', async () => {
      mockPrisma.tenant.findUnique.mockResolvedValue({
        id: 't-lite',
        metadata: { plan: 'lite' },
      });

      let error: any = null;
      try {
        await service.updateConfig({ scheduleTime: '14:00' }, 't-lite');
      } catch (e) {
        error = e;
      }
      expect(error).toBeInstanceOf(BadRequestException);
    });

    it('harus mengizinkan kustom scheduleTime jika tenant berada di paket Silver', async () => {
      mockPrisma.tenant.findUnique.mockResolvedValue({
        id: 't-silver',
        metadata: { plan: 'silver' },
      });
      mockPrisma.followUpConfig.upsert.mockResolvedValue({
        id: 'cfg-silver',
        tenantId: 't-silver',
        scheduleTime: '14:00',
      });

      const res = await service.updateConfig(
        { scheduleTime: '14:00' },
        't-silver',
      );
      expect(res.scheduleTime).toBe('14:00');
    });
  });

  describe('manualTrigger - Feature Gating', () => {
    it('harus menolak manual trigger jika tenant berada di paket Lite (400)', async () => {
      mockPrisma.tenant.findUnique.mockResolvedValue({
        id: 't-lite',
        metadata: { plan: 'lite' },
      });

      let error: any = null;
      try {
        await service.manualTrigger(undefined, 't-lite');
      } catch (e) {
        error = e;
      }
      expect(error).toBeInstanceOf(BadRequestException);
    });

    it('harus mengizinkan manual trigger jika tenant berada di paket Developer / Silver', async () => {
      mockPrisma.tenant.findUnique.mockResolvedValue({
        id: 't-dev',
        metadata: { plan: 'developer' },
      });
      mockPrisma.followUpConfig.findUnique.mockResolvedValue({
        isEnabled: false,
      });

      const res = await service.manualTrigger(undefined, 't-dev');
      expect(res).toBeDefined();
    });

    it('resolves the tenant from the selected instance for an unscoped admin trigger', async () => {
      mockPrisma.whatsappInstance.findUnique.mockResolvedValueOnce({ tenantId: 'tenant-selected' });
      mockPrisma.tenant.findUnique.mockResolvedValueOnce({ metadata: { plan: 'silver' } });
      const batches = jest.spyOn(service, 'processFollowUps')
        .mockResolvedValue({ processed: 0, sent: 0, errors: 0 });

      await service.manualTrigger('session-wa');

      expect(mockPrisma.tenant.findUnique).toHaveBeenCalledWith({
        where: { id: 'tenant-selected' },
        select: { metadata: true },
      });
      expect(batches).toHaveBeenCalledWith('session-wa', 'tenant-selected');
    });

    it('menolak manual trigger tanpa tenant dan tidak memproses antrean global', async () => {
      const batches = jest.spyOn(service, 'processFollowUps');

      await expect(service.manualTrigger()).rejects.toBeInstanceOf(
        BadRequestException,
      );

      expect(mockPrisma.followUpConfig.findMany).not.toHaveBeenCalled();
      expect(batches).not.toHaveBeenCalled();
      expect(mockWaha.sendMessage).not.toHaveBeenCalled();
    });
  });

  describe('getInactiveContacts', () => {
    it('harus mengembalikan array kosong jika follow up tidak aktif (isEnabled=false)', async () => {
      mockPrisma.followUpConfig.findUnique.mockResolvedValue({
        isEnabled: false,
      });

      const result = await service.getInactiveContacts(undefined, 'tenant-1');
      expect(result).toEqual([]);
    });

    it('harus memfilter kontak inaktif dan memblokir nomor yang belum merespons follow-up sebelumnya', async () => {
      mockPrisma.followUpConfig.findUnique.mockResolvedValue({
        isEnabled: true,
        inactivityHours: 24,
      });

      const pastDate = new Date(Date.now() - 30 * 3600 * 1000);
      mockPrisma.conversation.findMany.mockResolvedValue([
        {
          instanceName: 'session-wa',
          contactId: 'contact-1',
          contact: { id: 'contact-1', phone: '62811111111', name: 'Budi' },
          lastMessageAt: pastDate,
          messages: [{ content: 'Halo kak', createdAt: pastDate }],
        },
      ]);

      // Kontak sudah difollow-up dan belum ada chat balasan setelahnya
      mockPrisma.followUp.findMany.mockResolvedValue([
        {
          contactId: 'contact-1',
          instanceName: 'session-wa',
          followedUpAt: new Date(Date.now() - 10 * 3600 * 1000),
        },
      ]);

      const result = await service.getInactiveContacts(undefined, 'tenant-1');
      expect(result.length).toBe(0);
    });

    it('requires a strictly newer inbound message even if bot activity advanced lastMessageAt', async () => {
      mockPrisma.followUpConfig.findUnique.mockResolvedValue({
        isEnabled: true,
        inactivityHours: 24,
      });
      const followUpAt = new Date('2026-01-01T01:00:00Z');
      const outboundAt = new Date('2026-01-01T01:01:00Z');
      const records = [
        ['no-inbound', []],
        ['before', [{ createdAt: new Date('2026-01-01T00:59:00Z') }]],
        ['same-time', [{ createdAt: followUpAt }]],
        ['replied', [{ createdAt: new Date('2026-01-01T01:02:00Z') }]],
      ] as const;
      mockPrisma.conversation.findMany.mockResolvedValue(records.map(([contactId, messages]) => ({
        contactId,
        instanceName: 'session-wa',
        lastMessageAt: outboundAt,
        messages,
      })));
      mockPrisma.followUp.findMany.mockResolvedValue(records.map(([contactId]) => ({
        contactId,
        instanceName: 'session-wa',
        followedUpAt: followUpAt,
      })));

      const result = await service.getInactiveContacts(undefined, 'tenant-1');

      expect(result.map((entry) => entry.contactId)).toEqual(['replied']);
      expect(mockPrisma.conversation.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          include: expect.objectContaining({
            messages: {
              where: { senderType: 'customer' },
              orderBy: { createdAt: 'desc' },
              take: 1,
              select: { createdAt: true },
            },
          }),
        }),
      );
    });

    it('harus mengizinkan re-follow-up jika pelanggan merespons chat setelah follow-up sebelumnya', async () => {
      mockPrisma.followUpConfig.findUnique.mockResolvedValue({
        isEnabled: true,
        inactivityHours: 24,
      });

      const customerReplyDate = new Date(Date.now() - 26 * 3600 * 1000);
      const followUpOldDate = new Date(Date.now() - 50 * 3600 * 1000);

      mockPrisma.conversation.findMany.mockResolvedValue([
        {
          instanceName: 'session-wa',
          contactId: 'contact-rechat',
          contact: { id: 'contact-rechat', phone: '62899999999', name: 'Andi' },
          lastMessageAt: customerReplyDate, // Chat baru customer lebih baru daripada follow-up lama
          messages: [
            { content: 'Mau tanya lagi min', createdAt: customerReplyDate },
          ],
        },
      ]);

      mockPrisma.followUp.findMany.mockResolvedValue([
        {
          contactId: 'contact-rechat',
          instanceName: 'session-wa',
          followedUpAt: followUpOldDate,
        },
      ]);

      const result = await service.getInactiveContacts(undefined, 'tenant-1');
      expect(result.length).toBe(1);
      expect(result[0].contactPhone).toBe('62899999999');
    });

    it('does not schedule a contact while another replica holds a live SENDING lease', async () => {
      mockPrisma.followUpConfig.findUnique.mockResolvedValue({
        isEnabled: true,
        inactivityHours: 24,
      });
      mockPrisma.conversation.findMany.mockResolvedValue([
        {
          instanceName: 'session-wa',
          contactId: 'contact-lease',
          contact: { id: 'contact-lease', phone: '628123456789' },
          lastMessageAt: new Date(Date.now() - 30 * 3600 * 1000),
          messages: [{ createdAt: new Date(Date.now() - 30 * 3600 * 1000) }],
        },
      ]);
      mockPrisma.followUp.findMany.mockResolvedValue([
        {
          contactId: 'contact-lease',
          instanceName: 'session-wa',
          followedUpAt: new Date(0),
          status: 'SENDING',
          leaseExpiresAt: new Date(Date.now() + 5 * 60 * 1000),
        },
      ]);

      await expect(service.getInactiveContacts(undefined, 'tenant-1')).resolves.toEqual([]);
    });

    it('does not automatically resend expired or ambiguous follow-up attempts', async () => {
      mockPrisma.followUpConfig.findUnique.mockResolvedValue({
        isEnabled: true,
        inactivityHours: 24,
      });
      const inactiveAt = new Date(Date.now() - 30 * 3600 * 1000);
      mockPrisma.conversation.findMany.mockResolvedValue([
        {
          instanceName: 'session-sending',
          contactId: 'contact-expired-lease',
          contact: { id: 'contact-expired-lease', phone: '628111' },
          lastMessageAt: inactiveAt,
          messages: [{ createdAt: inactiveAt }],
        },
        {
          instanceName: 'session-ambiguous',
          contactId: 'contact-ambiguous',
          contact: { id: 'contact-ambiguous', phone: '628222' },
          lastMessageAt: inactiveAt,
          messages: [{ createdAt: inactiveAt }],
        },
      ]);
      mockPrisma.followUp.findMany.mockResolvedValue([
        {
          contactId: 'contact-expired-lease',
          instanceName: 'session-sending',
          status: 'SENDING',
          followedUpAt: new Date(0),
          leaseExpiresAt: new Date(Date.now() - 60_000),
        },
        {
          contactId: 'contact-ambiguous',
          instanceName: 'session-ambiguous',
          status: 'AMBIGUOUS',
          followedUpAt: new Date(0),
          leaseExpiresAt: null,
        },
      ]);

      await expect(service.getInactiveContacts(undefined, 'tenant-1')).resolves.toEqual([]);
    });
  });

  describe('sendFollowUp', () => {
    it('harus mengirim pesan ke WAHA, mencatat ke tabel messages, conversation, dan riwayat follow-up', async () => {
      const mockContact = { id: 'c-100', phone: '628123456789', name: 'Rina' };
      const mockConv = {
        id: 'conv-100',
        instanceName: 'zafi-property',
        contactId: 'c-100',
      };

      mockPrisma.contact.findUnique.mockResolvedValue(mockContact);
      mockPrisma.contact.findFirst.mockResolvedValue(mockContact);
      mockPrisma.conversation.findFirst.mockResolvedValue(mockConv);
      mockPrisma.conversation.update.mockResolvedValue(mockConv);
      mockPrisma.message.create.mockResolvedValue({ id: 'msg-rec-1' });
      mockPrisma.followUp.create.mockResolvedValue({ id: 'flw-1' });

      const res = await service.sendFollowUp(
        '628123456789',
        'zafi-property',
        'Halo Rina, ada promo baru nih!',
        'c-100',
      );

      expect(res.success).toBe(true);
      expect(mockWaha.sendMessage).toHaveBeenCalledWith(
        'zafi-property',
        '628123456789',
        'Halo Rina, ada promo baru nih!',
      );
      expect(mockPrisma.message.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            conversationId: 'conv-100',
            senderType: 'bot',
            content: 'Halo Rina, ada promo baru nih!',
            metadata: expect.objectContaining({ isFollowUp: true }),
          }),
        }),
      );
      expect(mockPrisma.conversation.update).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: 'conv-100' } }),
      );
      expect(mockPrisma.followUp.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          contactId: 'c-100',
          instanceName: 'zafi-property',
          status: 'SENDING',
          leaseExpiresAt: expect.any(Date),
        }),
      });
    });

    it('uses the database claim so a second replica cannot send the same follow-up concurrently', async () => {
      const contact = { id: 'c-race', phone: '628123456789' };
      mockPrisma.contact.findUnique.mockResolvedValue(contact);
      let claimed!: () => void;
      const claimReady = new Promise<void>((resolve) => { claimed = resolve; });
      mockPrisma.followUp.create
        .mockImplementationOnce(async () => {
          claimed();
          return { id: 'follow-up-claim' };
        })
        .mockRejectedValueOnce(Object.assign(new Error('unique'), { code: 'P2002' }));
      mockPrisma.followUp.updateMany.mockResolvedValue({ count: 0 });
      let finishSend!: (value: any) => void;
      mockWaha.sendMessage.mockImplementationOnce(
        () => new Promise((resolve) => { finishSend = resolve; }),
      );

      const first = service.sendFollowUp('628123456789', 'session-wa', 'Hello', 'c-race');
      await claimReady;
      const second = await service.sendFollowUp('628123456789', 'session-wa', 'Hello', 'c-race');

      expect(second).toMatchObject({ success: false, skipped: true });
      expect(mockWaha.sendMessage).toHaveBeenCalledTimes(1);
      finishSend({ id: 'wa-msg-race' });
      await expect(first).resolves.toMatchObject({ success: true });
    });

    it('marks a post-send persistence failure ambiguous and excludes it from automatic retry', async () => {
      const contact = { id: 'c-ambiguous', phone: '628123456789' };
      mockPrisma.contact.findUnique.mockResolvedValue(contact);
      mockPrisma.followUp.create.mockResolvedValue({ id: 'follow-up-claim' });
      mockPrisma.followUp.update.mockRejectedValueOnce(new Error('DB unavailable'));
      mockPrisma.followUp.updateMany.mockResolvedValue({ count: 1 });

      await expect(
        service.sendFollowUp('628123456789', 'session-wa', 'Hello', 'c-ambiguous'),
      ).resolves.toMatchObject({ success: false });

      expect(mockWaha.sendMessage).toHaveBeenCalledTimes(1);
      expect(mockPrisma.followUp.updateMany).toHaveBeenCalledWith({
        where: {
          contactId: 'c-ambiguous',
          instanceName: 'session-wa',
          status: 'SENDING',
        },
        data: { status: 'AMBIGUOUS', leaseExpiresAt: null },
      });
    });

    it('does not reclaim an ambiguous row from another replica', async () => {
      const contact = { id: 'c-existing-ambiguous', phone: '628123456789' };
      mockPrisma.contact.findUnique.mockResolvedValue(contact);
      mockPrisma.followUp.create.mockRejectedValueOnce(
        Object.assign(new Error('unique'), { code: 'P2002' }),
      );
      mockPrisma.followUp.updateMany.mockResolvedValue({ count: 0 });

      await expect(
        service.sendFollowUp('628123456789', 'session-wa', 'Hello', 'c-existing-ambiguous'),
      ).resolves.toMatchObject({ success: false, skipped: true });

      expect(mockPrisma.followUp.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            status: { in: ['SENT', 'FAILED'] },
          }),
        }),
      );
      expect(mockWaha.sendMessage).not.toHaveBeenCalled();
    });
  });

  describe('processFollowUps & anti-spam delay 2 menit', () => {
    it('harus memproses semua kontak inaktif dan memanggil sleep 120000 (2 menit) antar kontak', async () => {
      mockPrisma.followUpConfig.findUnique.mockResolvedValue({
        isEnabled: true,
        inactivityHours: 24,
      });

      mockPrisma.conversation.findMany.mockResolvedValue([
        {
          instanceName: 'session-wa',
          contactId: 'c-1',
          contact: { id: 'c-1', phone: '628111', name: 'User 1' },
          lastMessageAt: new Date(Date.now() - 30 * 3600 * 1000),
          messages: [],
        },
        {
          instanceName: 'session-wa',
          contactId: 'c-2',
          contact: { id: 'c-2', phone: '628222', name: 'User 2' },
          lastMessageAt: new Date(Date.now() - 30 * 3600 * 1000),
          messages: [],
        },
      ]);
      mockPrisma.followUp.findMany.mockResolvedValue([]);
      mockPrisma.contact.findUnique.mockResolvedValue({
        id: 'c-1',
        phone: '628111',
      });
      mockPrisma.conversation.findFirst.mockResolvedValue({ id: 'conv-1' });

      // Spy sleep method
      const sleepSpy = jest
        .spyOn(service as any, 'sleep')
        .mockResolvedValue(undefined);

      const result = await service.processFollowUps('session-wa', 'tenant-1');

      expect(result.sent).toBe(2);
      expect(sleepSpy).toHaveBeenCalledWith(120000); // delay 2 menit antar kontak
    });
  });

  describe('scheduledFollowUp', () => {
    afterEach(() => jest.useRealTimers());

    it('harus mengecek kecocokan waktu WIB Asia/Jakarta dengan scheduleTime tenant', async () => {
      const nowWib = new Intl.DateTimeFormat('id-ID', {
        timeZone: 'Asia/Jakarta',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      })
        .format(new Date())
        .replace('.', ':');

      mockPrisma.followUpConfig.findMany.mockResolvedValue([
        {
          id: 'cfg-wib',
          tenantId: 'tenant-wib',
          isEnabled: true,
          scheduleTime: nowWib,
        },
      ]);

      const processSpy = jest
        .spyOn(service, 'processFollowUps')
        .mockResolvedValue({ processed: 0, sent: 0, errors: 0 });

      await service.scheduledFollowUp();

      expect(mockPrisma.followUpConfig.findMany).toHaveBeenCalledWith({
        where: { isEnabled: true, scheduleTime: nowWib },
      });
      expect(processSpy).toHaveBeenCalledWith(undefined, 'tenant-wib');
    });

    it('lets other tenants run while a manual batch is active and runs a pending schedule for that tenant after its manual batch', async () => {
      jest.useFakeTimers({ now: new Date('2026-01-01T02:00:00Z') });
      let finishFirstBatch!: (contacts: []) => void;
      const firstBatch = new Promise<[]>((resolve) => { finishFirstBatch = resolve; });
      const batches = jest.spyOn(service, 'getInactiveContacts')
        .mockImplementationOnce(() => firstBatch)
        .mockResolvedValue([]);
      mockPrisma.followUpConfig.findMany.mockResolvedValueOnce([
        { tenantId: 'tenant-1' },
        { tenantId: 'tenant-2' },
      ]);

      const manual = service.processFollowUps('session-wa', 'tenant-1');
      await expect(service.processFollowUps(undefined, 'tenant-1')).resolves.toMatchObject({
        busy: true,
      });
      const scheduled = service.scheduledFollowUp();
      await Promise.resolve();
      await service.scheduledFollowUp(); // Same minute must not enqueue another run.
      expect(batches.mock.calls).toEqual([
        ['session-wa', 'tenant-1'],
        [undefined, 'tenant-2'],
      ]);
      expect(mockPrisma.followUpConfig.findMany).toHaveBeenCalledTimes(1);

      finishFirstBatch([]);
      await Promise.all([manual, scheduled]);

      expect(batches.mock.calls).toEqual([
        ['session-wa', 'tenant-1'],
        [undefined, 'tenant-2'],
        [undefined, 'tenant-1'],
      ]);
    });
  });

  describe('getStats', () => {
    it('harus mengembalikan metrik total follow up dan status aktif', async () => {
      mockPrisma.whatsappInstance.findMany.mockResolvedValue([
        { instanceName: 'inst-1' },
      ]);
      mockPrisma.followUp.count.mockResolvedValue(15);
      mockPrisma.followUpConfig.findUnique.mockResolvedValue({
        isEnabled: true,
      });
      mockPrisma.conversation.findMany.mockResolvedValue([]);

      const stats = await service.getStats('tenant-1');
      expect(stats.totalFollowedUp).toBe(15);
      expect(stats.isEnabled).toBe(true);
    });
  });
});
