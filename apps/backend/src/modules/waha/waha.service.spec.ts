import { Logger } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { WahaService } from './waha.service';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../core/prisma/prisma.service';
import axios from 'axios';

jest.mock('axios');
const mockedAxios = axios as jest.Mocked<typeof axios>;

describe('WahaService - Unit Tests (Features 1, 2, 6)', () => {
  let service: WahaService;

  const mockConfigService = {
    get: jest.fn(
      (key: string, defaultValue?: string) =>
        defaultValue ?? 'http://localhost:3000',
    ),
  };

  const mockPrismaService: any = {
    whatsappInstance: {
      findUnique: jest.fn(),
      upsert: jest.fn(),
      findMany: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
      delete: jest.fn(),
    },
    tenant: {
      findFirst: jest.fn(),
      findUnique: jest.fn(),
    },
    conversation: {
      findMany: jest.fn().mockResolvedValue([]),
      findUnique: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
    },
    message: {
      findMany: jest.fn().mockResolvedValue([]),
      updateMany: jest.fn(),
    },
    webhookLog: {
      findFirst: jest.fn().mockResolvedValue(null),
    },
    followUp: {
      findMany: jest.fn().mockResolvedValue([]),
    },
    $transaction: jest.fn(async (cb: any) => cb(mockPrismaService)),
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    mockPrismaService.whatsappInstance.update.mockResolvedValue({});
    mockPrismaService.whatsappInstance.updateMany.mockResolvedValue({ count: 0 });

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        WahaService,
        { provide: ConfigService, useValue: mockConfigService },
        { provide: PrismaService, useValue: mockPrismaService },
      ],
    }).compile();

    service = module.get<WahaService>(WahaService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('server-managed session webhooks', () => {
    beforeEach(() => {
      jest.replaceProperty(process, 'env', {
        ...process.env,
        WEBHOOK_URL: 'https://chat.example.invalid/api/waha/webhook/',
        WAHA_WEBHOOK_SECRET: 'fixture-webhook-secret',
      });
    });

    afterEach(() => jest.restoreAllMocks());

    const trustedWebhooks = [
      'http://backend:3030/api/v1/waha/webhook',
      'https://chat.example.invalid/api/v1/waha/webhook',
    ].map((url) => expect.objectContaining({
      url,
      customHeaders: [{ name: 'X-Webhook-Secret', value: 'fixture-webhook-secret' }],
      events: expect.arrayContaining(['message', 'session.status']),
    }));

    it('uses only trusted callbacks and omits session configuration from the start response', async () => {
      mockedAxios.post.mockResolvedValueOnce({
        data: { name: 'tenant-session', status: 'STARTING', config: { webhooks: trustedWebhooks } },
      });

      const result = await service.startSession('tenant-session', 'channel-1');

      expect(mockedAxios.post).toHaveBeenCalledWith(
        expect.stringContaining('/api/sessions/start'),
        expect.objectContaining({
          name: 'tenant-session',
          config: expect.objectContaining({ webhooks: trustedWebhooks }),
        }),
        expect.anything(),
      );
      expect(result).toEqual({ name: 'tenant-session', status: 'STARTING' });
    });

    it('replaces previous callbacks on restart while keeping non-webhook settings', async () => {
      mockedAxios.get.mockResolvedValueOnce({
        data: {
          status: 'WORKING',
          config: {
            ignore: { status: true },
            webhooks: [{ url: 'https://previous-callback.example.invalid' }],
          },
        },
      });
      mockedAxios.put.mockResolvedValueOnce({
        data: { name: 'tenant-session', status: 'STARTING', config: {} },
      });

      const result = await service.restartSession('tenant-session');

      expect(mockedAxios.put).toHaveBeenCalledWith(
        expect.stringContaining('/api/sessions/tenant-session'),
        {
          name: 'tenant-session',
          config: { ignore: { status: true }, webhooks: trustedWebhooks },
        },
        expect.anything(),
      );
      expect(mockedAxios.post).not.toHaveBeenCalled();
      expect(result).toEqual({ name: 'tenant-session', status: 'STARTING' });
    });

    it('starts a stopped session only after saving the trusted callbacks', async () => {
      mockedAxios.get.mockResolvedValueOnce({ data: { status: 'STOPPED' } });
      mockedAxios.put.mockResolvedValueOnce({ data: { status: 'STOPPED' } });
      mockedAxios.post.mockResolvedValueOnce({ data: { status: 'STARTING' } });

      await expect(service.restartSession('tenant-session')).resolves.toEqual({
        status: 'STARTING',
      });
      expect(mockedAxios.post).toHaveBeenCalledWith(
        expect.stringContaining('/api/sessions/tenant-session/start'),
        {},
        expect.anything(),
      );
      expect(mockedAxios.put.mock.invocationCallOrder[0]).toBeLessThan(
        mockedAxios.post.mock.invocationCallOrder[0],
      );
    });

    it('does not restart a stopped session if its callback configuration could not be replaced', async () => {
      mockedAxios.get.mockResolvedValueOnce({ data: { status: 'STOPPED' } });
      mockedAxios.put.mockRejectedValueOnce(new Error('WAHA unavailable'));

      await expect(service.restartSession('tenant-session')).rejects.toThrow('WAHA unavailable');
      expect(mockedAxios.post).not.toHaveBeenCalled();
    });

    it('omits configuration from the status response', async () => {
      mockedAxios.get.mockResolvedValueOnce({
        data: { status: 'WORKING', config: { webhooks: trustedWebhooks } },
      });

      await expect(service.getSession('tenant-session')).resolves.toEqual({
        status: 'WORKING',
      });
    });
  });

  describe('Feature 2: Tanda Baca (sendSeen) & Typing Presence', () => {
    it('harus memanggil /api/startTyping dengan format chatId yang benar', async () => {
      mockedAxios.post.mockResolvedValueOnce({ data: { success: true } });

      await service.sendTypingPresence('test-session', '628123456789');

      expect(mockedAxios.post).toHaveBeenCalledWith(
        expect.stringContaining('/api/startTyping'),
        expect.objectContaining({
          session: 'test-session',
          chatId: '628123456789@c.us',
        }),
        expect.any(Object),
      );
    });

    it('harus memanggil /api/sendSeen untuk memicu blue ticks', async () => {
      mockedAxios.post.mockResolvedValueOnce({ data: { success: true } });

      await service.sendSeen('test-session', '628123456789', 'msg-12345');

      expect(mockedAxios.post).toHaveBeenCalledWith(
        expect.stringContaining('/api/sendSeen'),
        expect.objectContaining({
          session: 'test-session',
          chatId: '628123456789@c.us',
          messageId: 'msg-12345',
        }),
        expect.any(Object),
      );
    });
  });

  describe('Feature 6: Auto-Reject Call', () => {
    it('harus memanggil endpoint reject call WAHA dengan callId', async () => {
      mockedAxios.post.mockResolvedValueOnce({ data: { status: 'rejected' } });

      const res = await service.rejectCall('test-session', 'call-999');

      expect(mockedAxios.post).toHaveBeenCalledWith(
        expect.stringContaining('/api/test-session/calls/reject'),
        { callId: 'call-999' },
        expect.any(Object),
      );
      expect(res).toEqual({ status: 'rejected' });
    });
  });

  describe('Feature 1: Foto Profil (PFP) & Status Bio (About)', () => {
    it('harus mengambil URL foto profil dari /api/contacts/profile-picture', async () => {
      mockedAxios.get.mockResolvedValueOnce({
        data: { url: 'https://cdn.whatsapp.net/pfp/user1.jpg' },
      });

      const pfpUrl = await service.getContactProfilePicture(
        'test-session',
        '628123456789',
      );

      expect(mockedAxios.get).toHaveBeenCalledWith(
        expect.stringContaining('/api/contacts/profile-picture'),
        expect.objectContaining({
          params: { session: 'test-session', contactId: '628123456789@c.us' },
        }),
      );
      expect(pfpUrl).toBe('https://cdn.whatsapp.net/pfp/user1.jpg');
    });

    it('harus mengambil status bio kontak dari /api/contacts/about', async () => {
      mockedAxios.get.mockResolvedValueOnce({
        data: { about: 'Available for property consultation' },
      });

      const about = await service.getContactAbout(
        'test-session',
        '628123456789',
      );

      expect(mockedAxios.get).toHaveBeenCalledWith(
        expect.stringContaining('/api/contacts/about'),
        expect.objectContaining({
          params: { session: 'test-session', contactId: '628123456789@c.us' },
        }),
      );
      expect(about).toBe('Available for property consultation');
    });
  });

  describe('Feature 7: Media & Video Guard (Mencegah pengiriman file HTML rusak)', () => {
    it('harus mengalihkan sendVideo ke sendText jika URL adalah tautan media sosial (Instagram)', async () => {
      mockedAxios.post.mockResolvedValue({
        data: { success: true, id: 'msg-text-1' },
      });

      await service.sendVideo(
        'test-session',
        '628123456789',
        'https://www.instagram.com/reel/DVkx0HGjnEi/?utm_source=ig_web_copy_link',
        'Video Arah Lokasi',
      );

      // Tidak boleh memanggil /api/sendVideo atau /api/sendFile
      expect(mockedAxios.post).not.toHaveBeenCalledWith(
        expect.stringContaining('/api/sendVideo'),
        expect.anything(),
        expect.anything(),
      );
      expect(mockedAxios.post).not.toHaveBeenCalledWith(
        expect.stringContaining('/api/sendFile'),
        expect.anything(),
        expect.anything(),
      );
      // Harus memanggil /api/sendText dengan teks berisi tautan
      expect(mockedAxios.post).toHaveBeenCalledWith(
        expect.stringContaining('/api/sendText'),
        expect.objectContaining({
          session: 'test-session',
          chatId: '628123456789',
          text: expect.stringContaining(
            'https://www.instagram.com/reel/DVkx0HGjnEi/',
          ),
        }),
        expect.any(Object),
      );
    });

    it('harus mengalihkan sendVideo ke sendText jika hasil unduhan URL adalah text/html', async () => {
      mockedAxios.post.mockResolvedValue({
        data: { success: true, id: 'msg-text-2' },
      });
      mockedAxios.get.mockResolvedValueOnce({
        data: Buffer.from(
          '<!DOCTYPE html><html><body>Halaman Login</body></html>',
        ),
        headers: { 'content-type': 'text/html; charset=utf-8' },
      }); // axios.get videoUrl

      await service.sendVideo(
        'test-session',
        '628123456789',
        'https://example-property.com/video-page',
        'Video Lokasi',
      );

      // Tidak boleh mengirim ke /api/sendVideo
      expect(mockedAxios.post).not.toHaveBeenCalledWith(
        expect.stringContaining('/api/sendVideo'),
        expect.anything(),
        expect.anything(),
      );
      // Harus dialihkan ke sendText
      expect(mockedAxios.post).toHaveBeenCalledWith(
        expect.stringContaining('/api/sendText'),
        expect.objectContaining({
          session: 'test-session',
          chatId: '628123456789',
          text: expect.stringContaining(
            'https://example-property.com/video-page',
          ),
        }),
        expect.any(Object),
      );
    });

    it('harus mengirim ke /api/sendVideo jika URL mengembalikan video/mp4 biner', async () => {
      mockedAxios.post.mockResolvedValue({
        data: { success: true, id: 'msg-video-1' },
      });
      mockedAxios.get.mockResolvedValueOnce({
        data: Buffer.from('fake-mp4-binary-content'),
        headers: { 'content-type': 'video/mp4' },
      }); // axios.get videoUrl

      await service.sendVideo(
        'test-session',
        '628123456789',
        'https://storage.example.com/tour.mp4',
        'Video Unit',
      );

      expect(mockedAxios.post).toHaveBeenCalledWith(
        expect.stringContaining('/api/sendVideo'),
        expect.objectContaining({
          session: 'test-session',
          chatId: '628123456789',
          file: expect.objectContaining({
            mimetype: 'video/mp4',
            data: Buffer.from('fake-mp4-binary-content').toString('base64'),
          }),
        }),
        expect.any(Object),
      );
    });
  });

  describe('Feature 8: Voice Note / Audio Media Download (downloadAndStoreMedia)', () => {
    it('harus mengunduh voice note dari WAHA dan menyimpan sebagai file lokal .ogg', async () => {
      mockedAxios.get.mockResolvedValueOnce({
        data: Buffer.from('fake-audio-binary'),
        headers: { 'content-type': 'audio/ogg; codecs=opus' },
      });

      const res = await service.downloadAndStoreMedia(
        'zafi-property',
        'msg-ptt-123',
        'http://localhost:3000/api/files/zafi-property/voice.oga',
      );

      expect(mockedAxios.get).toHaveBeenCalledWith(
        expect.stringContaining('/api/files/zafi-property/voice.oga'),
        expect.objectContaining({
          responseType: 'arraybuffer',
        }),
      );
      expect(res).toMatch(/^\/uploads\/incoming\/\d+-\d+\.ogg$/);
    });

    it('harus mengembalikan URL yang sama jika mediaUrl sudah merupakan path lokal (/uploads/)', async () => {
      const res = await service.downloadAndStoreMedia(
        'zafi-property',
        'msg-local-123',
        '/uploads/incoming/existing-voice.ogg',
      );

      expect(res).toBe('/uploads/incoming/existing-voice.ogg');
      expect(mockedAxios.get).not.toHaveBeenCalled();
    });

    it('Security #6: harus memblokir fetch ke alamat internal / SSRF (169.254.169.254, localhost)', async () => {
      const cloudMetadataUrl = 'http://169.254.169.254/latest/meta-data/';
      const res = await service.downloadAndStoreMedia(
        'zafi-property',
        'msg-ssrf-1',
        cloudMetadataUrl,
      );

      expect(res).toBeNull();
      expect(mockedAxios.get).not.toHaveBeenCalled();
    });

    it('Security #5: getMediaStreamOrBuffer harus menolak path traversal (../)', async () => {
      const res = await service.getMediaStreamOrBuffer('../../../etc/passwd');
      expect(res).toBeNull();
      expect(mockedAxios.get).not.toHaveBeenCalled();
    });
  });

  describe('Connection Hardening: Disconnect, Delete, Privacy Logs & Same-Tenant Reconciliation', () => {
    it('logoutSession mempertahankan row WhatsappInstance dan hanya mengubah status ke STOPPED', async () => {
      mockedAxios.post.mockResolvedValueOnce({ data: { name: 'cs-1', status: 'STOPPED' } });
      mockPrismaService.whatsappInstance.updateMany.mockResolvedValueOnce({ count: 1 });

      const res = await service.logoutSession('cs-1');

      expect(res).toEqual({ name: 'cs-1', status: 'STOPPED' });
      expect(mockPrismaService.whatsappInstance.delete).not.toHaveBeenCalled();
      expect(mockPrismaService.whatsappInstance.updateMany).toHaveBeenCalledWith({
        where: { instanceName: 'cs-1' },
        data: { status: 'STOPPED', qrCode: null },
      });
    });

    it('deleteSession mengabaikan 404 WAHA namun melempar error saat WAHA gagal (500/ECONNREFUSED)', async () => {
      mockedAxios.delete.mockRejectedValueOnce({ response: { status: 404 }, message: 'Not Found' });
      const res404 = await service.deleteSession('cs-gone');
      expect(res404).toEqual({ deleted: true, notFoundInWaha: true });

      mockedAxios.delete.mockRejectedValueOnce({ response: { status: 500 }, message: 'WAHA Internal Error' });
      await expect(service.deleteSession('cs-1')).rejects.toMatchObject({
        message: 'WAHA Internal Error',
      });
    });

    it('getSessions mempertahankan nomor telepon saat sesi STOPPED dan menyertakan ringkasan webhook terakhir', async () => {
      const webhookTs = new Date('2026-12-09T10:00:00.000Z');
      mockedAxios.get.mockResolvedValueOnce({
        data: [{ name: 'cs-1', status: 'STOPPED' }],
      });
      mockPrismaService.whatsappInstance.findUnique.mockResolvedValueOnce({
        id: 'inst-1',
        instanceName: 'cs-1',
        tenantId: 'tenant-1',
        phone: '628111222333',
        profileName: 'Toko Satu',
        status: 'WORKING',
      });
      mockPrismaService.whatsappInstance.update.mockImplementationOnce(async ({ data }: any) => ({
        id: 'inst-1',
        instanceName: 'cs-1',
        tenantId: 'tenant-1',
        phone: '628111222333',
        profileName: 'Toko Satu',
        ...data,
      }));
      mockPrismaService.whatsappInstance.updateMany.mockResolvedValueOnce({ count: 0 });
      mockPrismaService.webhookLog.findFirst.mockResolvedValueOnce({
        event: 'session.status',
        createdAt: webhookTs,
      });

      const list = await service.getSessions('tenant-1');

      expect(mockPrismaService.whatsappInstance.update).toHaveBeenCalledWith({
        where: { instanceName: 'cs-1' },
        data: { status: 'STOPPED' },
      });
      expect(list[0]).toMatchObject({
        instanceName: 'cs-1',
        phone: '628111222333',
        lastWebhookEvent: 'session.status',
        lastWebhookAt: webhookTs,
      });
    });

    it('sendMessage tidak menulis isi pesan ke log aplikasi', async () => {
      const logSpy = jest.spyOn(Logger.prototype, 'log');
      const secretMsg = 'KODE_OTP_RAHASIA_445566';
      mockedAxios.post.mockResolvedValue({
        data: { id: 'wamid-10', body: secretMsg },
      });

      await service.sendMessage('cs-1', '628123456789@c.us', secretMsg);

      const logs = logSpy.mock.calls.map((c) => String(c[0])).join('\n');
      expect(logs).not.toContain(secretMsg);
      logSpy.mockRestore();
    });

    it('reconcileSameTenantHistory memindahkan percakapan ke sesi baru di tenant sama dan mengisolasi tenant lain', async () => {
      const targetRow = {
        instanceName: 'cs-baru',
        tenantId: 'tenant-A',
        phone: '628111000999',
        status: 'WORKING',
      };
      const sourceRow = {
        instanceName: 'cs-lama',
        tenantId: 'tenant-A',
        phone: '628111000999',
        status: 'STOPPED',
      };
      mockPrismaService.whatsappInstance.findUnique.mockImplementation(async ({ where }: any) => {
        if (where?.instanceName === 'cs-baru') return targetRow;
        if (where?.instanceName === 'cs-lama') return sourceRow;
        return null;
      });
      mockPrismaService.whatsappInstance.updateMany.mockResolvedValue({ count: 1 });
      mockPrismaService.whatsappInstance.findMany.mockResolvedValueOnce([
        sourceRow,
        {
          instanceName: 'asisten-tenanta',
          tenantId: 'tenant-A',
          phone: '628111000999',
          status: 'STOPPED',
        },
        {
          instanceName: 'cs-tenant-b',
          tenantId: 'tenant-B',
          phone: '628111000999',
          status: 'STOPPED',
        },
      ]);
      mockPrismaService.conversation.findMany.mockResolvedValueOnce([
        { id: 'conv-old-1', instanceName: 'cs-lama', contactId: 'c-1', lastMessageAt: new Date() },
      ]);
      mockPrismaService.conversation.findUnique.mockResolvedValueOnce(null);
      mockPrismaService.conversation.update.mockResolvedValueOnce({});

      const result = await service.reconcileSameTenantHistory('cs-baru', '628111000999@c.us');

      expect(mockPrismaService.$transaction).toHaveBeenCalledWith(
        expect.any(Function),
        { isolationLevel: 'Serializable' },
      );
      expect(result).toEqual({ reconciled: 1, sourceInstances: ['cs-lama'] });
      expect(mockPrismaService.conversation.update).toHaveBeenCalledWith({
        where: { id: 'conv-old-1' },
        data: { instanceName: 'cs-baru' },
      });
    });

    it('reconcileSameTenantHistory tidak pernah menghapus row dirinya sendiri saat dua pemanggilan overlap atau source sudah menjadi target', async () => {
      const convStore = new Map<string, any>([
        ['conv-only-1', { id: 'conv-only-1', instanceName: 'cs-lama', contactId: 'c-1', lastMessageAt: new Date() }],
      ]);
      const targetRow = {
        instanceName: 'cs-baru',
        tenantId: 'tenant-A',
        phone: '628111000999',
        status: 'WORKING',
      };
      const sourceRow = {
        instanceName: 'cs-lama',
        tenantId: 'tenant-A',
        phone: '628111000999',
        status: 'STOPPED',
      };

      mockPrismaService.whatsappInstance.findUnique.mockImplementation(async ({ where }: any) => {
        if (where?.instanceName === 'cs-baru') return targetRow;
        if (where?.instanceName === 'cs-lama') return sourceRow;
        return null;
      });
      mockPrismaService.whatsappInstance.updateMany.mockResolvedValue({ count: 1 });
      mockPrismaService.whatsappInstance.findMany.mockResolvedValue([sourceRow]);

      // Simulasikan pembacaan stale pada panggilan ke-2: findMany masih mengembalikan conv-only-1
      // padahal findUnique untuk targetInstance sudah menemukan row yang sama (existingTarget.id === conv.id).
      mockPrismaService.conversation.findMany.mockImplementation(async () =>
        Array.from(convStore.values()),
      );
      mockPrismaService.conversation.findUnique.mockImplementation(async ({ where }: any) => {
        const { instanceName, contactId } = where.instanceName_contactId;
        return (
          Array.from(convStore.values()).find(
            (c) => c.instanceName === instanceName && c.contactId === contactId,
          ) || null
        );
      });
      mockPrismaService.conversation.update.mockImplementation(async ({ where, data }: any) => {
        const existing = convStore.get(where.id);
        const updated = { ...existing, ...data };
        convStore.set(where.id, updated);
        return updated;
      });

      const [r1, r2] = await Promise.all([
        service.reconcileSameTenantHistory('cs-baru', '628111000999@c.us'),
        service.reconcileSameTenantHistory('cs-baru', '628111000999@c.us'),
      ]);

      expect(r1).toEqual({ reconciled: 1, sourceInstances: ['cs-lama'] });
      expect(r2).toEqual({ reconciled: 0, sourceInstances: ['cs-lama'] });
      expect(mockPrismaService.conversation.delete).not.toHaveBeenCalled();
      expect(convStore.get('conv-only-1')?.instanceName).toBe('cs-baru');

      // Kasus langsung ketika existingTarget.id === conv.id (mis. snapshot lintas-proses)
      mockPrismaService.conversation.findMany.mockResolvedValueOnce([
        { id: 'conv-only-1', instanceName: 'cs-lama', contactId: 'c-1', lastMessageAt: new Date() },
      ]);
      await service.reconcileSameTenantHistory('cs-baru', '628111000999@c.us');
      expect(mockPrismaService.conversation.delete).not.toHaveBeenCalled();
      expect(convStore.has('conv-only-1')).toBe(true);
    });

    it('reconcileSameTenantHistory melakukan abort bila tenantId target berubah bersamaan oleh startSession sebelum/saat transaksi', async () => {
      // Skenario 1: tenantId target berubah sebelum lock row (conditional updateMany tenantId mengembalikan count=0)
      mockPrismaService.whatsappInstance.findUnique.mockResolvedValueOnce({
        instanceName: 'cs-transfer',
        tenantId: 'tenant-A',
        phone: '628111000999',
        status: 'WORKING',
      });
      mockPrismaService.whatsappInstance.updateMany.mockResolvedValueOnce({ count: 0 });

      await expect(
        service.reconcileSameTenantHistory('cs-transfer', '628111000999@c.us'),
      ).rejects.toThrow('Abort reconcile: target tenantId or phone changed');
      expect(mockPrismaService.conversation.update).not.toHaveBeenCalled();
      expect(mockPrismaService.conversation.delete).not.toHaveBeenCalled();

      // Skenario 2: tenantId target berubah setelah pemilihan sumber tepat sebelum pemindahan percakapan
      mockPrismaService.whatsappInstance.findUnique
        .mockResolvedValueOnce({
          instanceName: 'cs-transfer',
          tenantId: 'tenant-A',
          phone: '628111000999',
          status: 'WORKING',
        })
        .mockResolvedValueOnce({
          instanceName: 'cs-transfer',
          tenantId: 'tenant-B',
          phone: '628111000999',
          status: 'WORKING',
        });
      mockPrismaService.whatsappInstance.updateMany.mockResolvedValue({ count: 1 });
      mockPrismaService.whatsappInstance.findMany.mockResolvedValueOnce([
        {
          instanceName: 'cs-lama-a',
          tenantId: 'tenant-A',
          phone: '628111000999',
          status: 'STOPPED',
        },
      ]);

      await expect(
        service.reconcileSameTenantHistory('cs-transfer', '628111000999@c.us'),
      ).rejects.toThrow('Abort reconcile: target state changed before move');
      expect(mockPrismaService.conversation.update).not.toHaveBeenCalled();
      expect(mockPrismaService.conversation.delete).not.toHaveBeenCalled();
    });

    it('reconcileSameTenantHistory menolak/abort bila phone target berbeda atau phone/status source berubah sebelum lock', async () => {
      // 1. Target memiliki phone berbeda dari rawPhone pemanggil -> tidak melakukan rekonsiliasi
      mockPrismaService.whatsappInstance.findUnique.mockResolvedValueOnce({
        instanceName: 'cs-baru',
        tenantId: 'tenant-A',
        phone: '628999888777',
        status: 'WORKING',
      });
      const mismatchRes = await service.reconcileSameTenantHistory('cs-baru', '628111000999@c.us');
      expect(mismatchRes).toEqual({ reconciled: 0, sourceInstances: [] });
      expect(mockPrismaService.whatsappInstance.updateMany).not.toHaveBeenCalled();
      expect(mockPrismaService.conversation.update).not.toHaveBeenCalled();

      // 2. Target phone berubah antara pembacaan dan row lock (conditional updateMany phone mengembalikan count=0)
      mockPrismaService.whatsappInstance.findUnique.mockResolvedValueOnce({
        instanceName: 'cs-baru',
        tenantId: 'tenant-A',
        phone: '628111000999',
        status: 'WORKING',
      });
      mockPrismaService.whatsappInstance.updateMany.mockResolvedValueOnce({ count: 0 });
      await expect(
        service.reconcileSameTenantHistory('cs-baru', '628111000999@c.us'),
      ).rejects.toThrow('Abort reconcile: target tenantId or phone changed');
      expect(mockPrismaService.conversation.update).not.toHaveBeenCalled();

      // 3. Source phone/status berubah antara pemilihan sumber dan row lock sumber (lockedSource.count=0)
      mockPrismaService.whatsappInstance.findUnique.mockResolvedValueOnce({
        instanceName: 'cs-baru',
        tenantId: 'tenant-A',
        phone: '628111000999',
        status: 'WORKING',
      });
      mockPrismaService.whatsappInstance.updateMany
        .mockResolvedValueOnce({ count: 1 }) // lockedTarget ok
        .mockResolvedValueOnce({ count: 0 }); // lockedSource gagal karena phone/status berubah
      mockPrismaService.whatsappInstance.findMany.mockResolvedValueOnce([
        {
          instanceName: 'cs-lama',
          tenantId: 'tenant-A',
          phone: '628111000999',
          status: 'STOPPED',
        },
      ]);
      await expect(
        service.reconcileSameTenantHistory('cs-baru', '628111000999@c.us'),
      ).rejects.toThrow('Abort reconcile: source state changed');
      expect(mockPrismaService.whatsappInstance.updateMany).toHaveBeenLastCalledWith({
        where: {
          instanceName: 'cs-lama',
          tenantId: 'tenant-A',
          phone: '628111000999',
          status: 'STOPPED',
        },
        data: { updatedAt: expect.any(Date) },
      });
      expect(mockPrismaService.conversation.update).not.toHaveBeenCalled();

      // 4. Reread source mendeteksi phone berubah menjadi nomor lain sebelum pemindahan
      mockPrismaService.whatsappInstance.findUnique
        .mockResolvedValueOnce({
          instanceName: 'cs-baru',
          tenantId: 'tenant-A',
          phone: '628111000999',
          status: 'WORKING',
        })
        .mockResolvedValueOnce({
          instanceName: 'cs-baru',
          tenantId: 'tenant-A',
          phone: '628111000999',
          status: 'WORKING',
        })
        .mockResolvedValueOnce({
          instanceName: 'cs-lama',
          tenantId: 'tenant-A',
          phone: '628777666555',
          status: 'STOPPED',
        });
      mockPrismaService.whatsappInstance.updateMany.mockResolvedValue({ count: 1 });
      mockPrismaService.whatsappInstance.findMany.mockResolvedValueOnce([
        {
          instanceName: 'cs-lama',
          tenantId: 'tenant-A',
          phone: '628111000999',
          status: 'STOPPED',
        },
      ]);
      await expect(
        service.reconcileSameTenantHistory('cs-baru', '628111000999@c.us'),
      ).rejects.toThrow('Abort reconcile: source state changed before move');
      expect(mockPrismaService.conversation.update).not.toHaveBeenCalled();
    });

    it('sendMessage failure tidak menulis response.data.error, error.message, atau raw payload ke log', async () => {
      const errorSpy = jest.spyOn(Logger.prototype, 'error');
      const secretChatText = 'RAHASIA_CHAT_PELANGGAN_778899';
      const secretRespErr = 'SECRET_UPSTREAM_DATA_ERROR_1122';
      const secretErrMsg = 'SECRET_ERROR_MESSAGE_3344';

      mockedAxios.post.mockImplementation(async (url: string) => {
        if (String(url).includes('/api/sendText')) {
          throw {
            message: secretErrMsg,
            code: 'ERR_BAD_RESPONSE',
            response: {
              status: 502,
              data: {
                error: secretRespErr,
                echoPayload: { text: secretChatText },
              },
            },
          };
        }
        return { data: { success: true } };
      });

      await expect(
        service.sendMessage('cs-1', '628123456789@c.us', secretChatText),
      ).rejects.toBeDefined();

      // Uji juga error jaringan tanpa HTTP status dan tanpa error.code
      mockedAxios.post.mockImplementation(async (url: string) => {
        if (String(url).includes('/api/sendText')) {
          throw {
            message: secretErrMsg,
          };
        }
        return { data: { success: true } };
      });

      await expect(
        service.sendMessage('cs-1', '628123456789@c.us', secretChatText),
      ).rejects.toBeDefined();

      const errorLogs = errorSpy.mock.calls.map((c) => String(c[0])).join('\n');
      expect(errorLogs).toContain('status=502');
      expect(errorLogs).toContain('code=ERR_BAD_RESPONSE');
      expect(errorLogs).toContain('responseLen=');
      expect(errorLogs).toContain('unknown error');
      expect(errorLogs).not.toContain(secretChatText);
      expect(errorLogs).not.toContain(secretRespErr);
      expect(errorLogs).not.toContain(secretErrMsg);
      expect(errorLogs).not.toContain('echoPayload');
      errorSpy.mockRestore();
    });
  });
});
