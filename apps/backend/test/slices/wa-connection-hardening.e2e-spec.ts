import { INestApplication } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import request from 'supertest';
import axios from 'axios';
import { WahaModule } from '../../src/modules/waha/waha.module';
import { ChatsModule } from '../../src/modules/chats/chats.module';
import { createTestApp, TestAppContext } from '../helpers/create-test-app';
import { JwtAuthGuard } from '../../src/common/guards/jwt-auth.guard';
import { OmnichannelQueueService } from '../../src/core/omnichannel/omnichannel-queue.service';
import { CsService } from '../../src/features/agent-cs/cs.service';

jest.mock('axios');
const mockedAxios = axios as jest.Mocked<typeof axios>;

describe('WA Connection Hardening E2E (History, Disconnect/Delete, Webhook Auth, RBAC, PA Quota, Throttle)', () => {
  let context: TestAppContext;
  let app: INestApplication;

  let currentUser: any = {
    sub: 'mgr-a',
    email: 'manager@tenanta.test',
    roles: ['manager'],
    role: 'manager',
    tenantId: 'tenant-aaaa1111',
  };

  // Stateful in-memory Prisma store to verify real end-to-end history persistence & isolation
  const state = {
    tenants: new Map<string, any>(),
    instances: new Map<string, any>(),
    contacts: new Map<string, any>(),
    conversations: new Map<string, any>(),
    messages: new Map<string, any>(),
    webhookLogs: [] as any[],
    followUps: new Map<string, any>(),
  };

  let seq = 1;
  const nextId = (prefix: string) => `${prefix}-${seq++}`;

  const wireStatefulPrisma = (mockPrisma: any) => {
    mockPrisma.$transaction = jest.fn(async (cbOrArr: any) => {
      if (typeof cbOrArr === 'function') return cbOrArr(mockPrisma);
      return Promise.all(cbOrArr);
    });

    mockPrisma.tenant.findUnique = jest.fn(async ({ where }: any) => {
      return state.tenants.get(where.id) || null;
    });

    mockPrisma.whatsappInstance.findUnique = jest.fn(async ({ where }: any) => {
      if (where?.instanceName) {
        return state.instances.get(where.instanceName) || null;
      }
      if (where?.id) {
        return Array.from(state.instances.values()).find((i) => i.id === where.id) || null;
      }
      return null;
    });

    mockPrisma.whatsappInstance.findFirst = jest.fn(async ({ where }: any) => {
      const list = Array.from(state.instances.values());
      return (
        list.find((inst) => {
          if (where?.tenantId !== undefined && inst.tenantId !== where.tenantId) {
            return false;
          }
          if (where?.status && inst.status !== where.status) {
            return false;
          }
          if (where?.instanceName?.equals) {
            if (where.instanceName.mode === 'insensitive') {
              return inst.instanceName.toLowerCase() === String(where.instanceName.equals).toLowerCase();
            }
            return inst.instanceName === where.instanceName.equals;
          }
          if (where?.instanceName?.startsWith) {
            return inst.instanceName.startsWith(where.instanceName.startsWith);
          }
          return true;
        }) || null
      );
    });

    mockPrisma.whatsappInstance.findMany = jest.fn(async ({ where }: any = {}) => {
      return Array.from(state.instances.values()).filter((inst) => {
        if (where?.tenantId !== undefined && inst.tenantId !== where.tenantId) {
          return false;
        }
        if (where?.instanceName?.not && typeof where.instanceName.not === 'string') {
          if (inst.instanceName === where.instanceName.not) return false;
        }
        if (Array.isArray(where?.AND)) {
          for (const cond of where.AND) {
            if (cond?.instanceName?.not?.startsWith) {
              if (inst.instanceName.startsWith(cond.instanceName.not.startsWith)) return false;
            }
            if (typeof cond?.instanceName?.not === 'string') {
              if (inst.instanceName === cond.instanceName.not) return false;
            }
          }
        }
        return true;
      });
    });

    mockPrisma.whatsappInstance.count = jest.fn(async ({ where }: any = {}) => {
      return Array.from(state.instances.values()).filter((inst) => {
        if (where?.tenantId !== undefined && inst.tenantId !== where.tenantId) return false;
        if (where?.instanceName?.not?.startsWith) {
          if (inst.instanceName.startsWith(where.instanceName.not.startsWith)) return false;
        }
        return true;
      }).length;
    });

    mockPrisma.whatsappInstance.upsert = jest.fn(async ({ where, update, create }: any) => {
      const existing = state.instances.get(where.instanceName);
      if (existing) {
        const updated = { ...existing, ...update, updatedAt: new Date() };
        state.instances.set(where.instanceName, updated);
        return updated;
      }
      const created = {
        id: nextId('inst'),
        phone: null,
        profileName: null,
        qrCode: null,
        status: 'STOPPED',
        tenantId: null,
        createdAt: new Date(),
        updatedAt: new Date(),
        ...create,
      };
      state.instances.set(created.instanceName, created);
      return created;
    });

    mockPrisma.whatsappInstance.update = jest.fn(async ({ where, data }: any) => {
      const existing = state.instances.get(where.instanceName);
      if (!existing) throw Object.assign(new Error('Not found'), { code: 'P2025' });
      const updated = { ...existing, ...data, updatedAt: new Date() };
      state.instances.set(where.instanceName, updated);
      return updated;
    });

    mockPrisma.whatsappInstance.updateMany = jest.fn(async ({ where, data }: any) => {
      let count = 0;
      for (const [k, inst] of state.instances.entries()) {
        if (where?.instanceName && typeof where.instanceName === 'string' && inst.instanceName !== where.instanceName) {
          continue;
        }
        if (where?.tenantId !== undefined && inst.tenantId !== where.tenantId) {
          continue;
        }
        if (where?.phone !== undefined && inst.phone !== where.phone) {
          continue;
        }
        if (where?.instanceName?.notIn && where.instanceName.notIn.includes(inst.instanceName)) {
          continue;
        }
        if (typeof where?.status === 'string' && inst.status !== where.status) continue;
        state.instances.set(k, { ...inst, ...data, updatedAt: new Date() });
        count++;
      }
      return { count };
    });

    mockPrisma.whatsappInstance.delete = jest.fn(async ({ where }: any) => {
      const existing = state.instances.get(where.instanceName);
      if (!existing) throw Object.assign(new Error('Not found'), { code: 'P2025' });
      state.instances.delete(where.instanceName);
      // Simulate Prisma onDelete: Cascade for conversations, messages, webhookLogs
      for (const [cId, conv] of state.conversations.entries()) {
        if (conv.instanceName === where.instanceName) {
          state.conversations.delete(cId);
          for (const [mId, msg] of state.messages.entries()) {
            if (msg.conversationId === cId) state.messages.delete(mId);
          }
        }
      }
      return existing;
    });

    mockPrisma.contact.findFirst = jest.fn(async ({ where }: any) => {
      const list = Array.from(state.contacts.values());
      return (
        list.find((c) => {
          if (where?.tenantId !== undefined && c.tenantId !== where.tenantId) return false;
          if (Array.isArray(where?.AND)) {
            for (const a of where.AND) {
              if (Array.isArray(a?.OR)) {
                const ok = a.OR.some((cond: any) =>
                  cond.tenantId === null ? c.tenantId === null : c.tenantId === cond.tenantId,
                );
                if (!ok) return false;
              }
            }
          }
          if (Array.isArray(where?.OR)) {
            return where.OR.some((cond: any) => cond.phone && c.phone === cond.phone);
          }
          return true;
        }) || null
      );
    });

    mockPrisma.contact.create = jest.fn(async ({ data }: any) => {
      const created = { id: nextId('contact'), status: 'NEW', metadata: {}, ...data };
      state.contacts.set(created.id, created);
      return created;
    });

    mockPrisma.contact.update = jest.fn(async ({ where, data }: any) => {
      const existing = state.contacts.get(where.id);
      if (!existing) throw Object.assign(new Error('Not found'), { code: 'P2025' });
      const updated = { ...existing, ...data };
      state.contacts.set(where.id, updated);
      return updated;
    });

    mockPrisma.conversation.findUnique = jest.fn(async ({ where, include }: any) => {
      let conv: any = null;
      if (where?.id) {
        conv = state.conversations.get(where.id) || null;
      } else if (where?.instanceName_contactId) {
        const { instanceName, contactId } = where.instanceName_contactId;
        conv =
          Array.from(state.conversations.values()).find(
            (c) => c.instanceName === instanceName && c.contactId === contactId,
          ) || null;
      }
      if (!conv) return null;
      return {
        ...conv,
        ...(include?.whatsappInstance
          ? { whatsappInstance: state.instances.get(conv.instanceName) || null }
          : {}),
        ...(include?.contact
          ? { contact: state.contacts.get(conv.contactId) || null }
          : {}),
      };
    });

    mockPrisma.conversation.findFirst = jest.fn(async ({ where }: any) => {
      return (
        Array.from(state.conversations.values()).find((c) => {
          if (where?.instanceName && c.instanceName !== where.instanceName) return false;
          if (where?.contactId && c.contactId !== where.contactId) return false;
          return true;
        }) || null
      );
    });

    mockPrisma.conversation.findMany = jest.fn(async ({ where, include }: any = {}) => {
      return Array.from(state.conversations.values())
        .filter((c) => {
          if (where?.instanceName && c.instanceName !== where.instanceName) return false;
          if (where?.whatsappInstance?.tenantId) {
            const inst = state.instances.get(c.instanceName);
            if (!inst || inst.tenantId !== where.whatsappInstance.tenantId) return false;
          }
          return true;
        })
        .map((c) => ({
          ...c,
          ...(include?.contact ? { contact: state.contacts.get(c.contactId) || null } : {}),
          ...(include?.messages
            ? {
                messages: Array.from(state.messages.values())
                  .filter((m) => m.conversationId === c.id)
                  .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()),
              }
            : {}),
        }));
    });

    mockPrisma.conversation.upsert = jest.fn(async ({ where, update, create }: any) => {
      const { instanceName, contactId } = where.instanceName_contactId;
      const existing = Array.from(state.conversations.values()).find(
        (c) => c.instanceName === instanceName && c.contactId === contactId,
      );
      if (existing) {
        const nextUnread =
          update?.unreadCount?.increment !== undefined
            ? existing.unreadCount + update.unreadCount.increment
            : update?.unreadCount ?? existing.unreadCount;
        const updated = {
          ...existing,
          ...update,
          unreadCount: nextUnread,
        };
        state.conversations.set(existing.id, updated);
        return updated;
      }
      const created = {
        id: nextId('conv'),
        status: 'OPEN',
        mode: 'bot',
        unreadCount: 0,
        lastMessageAt: new Date(),
        createdAt: new Date(),
        ...create,
      };
      state.conversations.set(created.id, created);
      return created;
    });

    mockPrisma.conversation.update = jest.fn(async ({ where, data }: any) => {
      const existing = state.conversations.get(where.id);
      if (!existing) throw Object.assign(new Error('Not found'), { code: 'P2025' });
      const updated = { ...existing, ...data };
      state.conversations.set(where.id, updated);
      return updated;
    });

    mockPrisma.conversation.delete = jest.fn(async ({ where }: any) => {
      const existing = state.conversations.get(where.id);
      state.conversations.delete(where.id);
      return existing;
    });

    mockPrisma.message.upsert = jest.fn(async ({ where, update, create }: any) => {
      const existing = Array.from(state.messages.values()).find(
        (m) => m.wahaMessageId && m.wahaMessageId === where.wahaMessageId,
      );
      if (existing) {
        const updated = { ...existing, ...update };
        state.messages.set(existing.id, updated);
        return updated;
      }
      const created = {
        id: nextId('msg'),
        createdAt: new Date(),
        ...create,
      };
      state.messages.set(created.id, created);
      return created;
    });

    mockPrisma.message.create = jest.fn(async ({ data }: any) => {
      const created = { id: nextId('msg'), createdAt: new Date(), ...data };
      state.messages.set(created.id, created);
      return created;
    });

    mockPrisma.message.findMany = jest.fn(async ({ where }: any = {}) => {
      return Array.from(state.messages.values()).filter((m) => {
        if (where?.conversationId && m.conversationId !== where.conversationId) return false;
        if (where?.senderType && m.senderType !== where.senderType) return false;
        if (where?.conversation?.instanceName) {
          const conv = state.conversations.get(m.conversationId);
          if (!conv || conv.instanceName !== where.conversation.instanceName) return false;
        }
        return true;
      });
    });

    mockPrisma.message.updateMany = jest.fn(async ({ where, data }: any) => {
      let count = 0;
      for (const [id, m] of state.messages.entries()) {
        if (where?.conversationId && m.conversationId !== where.conversationId) continue;
        state.messages.set(id, { ...m, ...data });
        count++;
      }
      return { count };
    });

    mockPrisma.webhookLog.create = jest.fn(async ({ data }: any) => {
      const created = { id: nextId('wh'), createdAt: new Date(), ...data };
      state.webhookLogs.push(created);
      return created;
    });

    mockPrisma.webhookLog.findFirst = jest.fn(async ({ where }: any) => {
      const matching = state.webhookLogs
        .filter((w) => w.instanceName === where.instanceName)
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
      return matching[0] || null;
    });

    mockPrisma.webhookLog.findMany = jest.fn(async ({ where }: any) => {
      return state.webhookLogs.filter((w) => w.instanceName === where.instanceName);
    });

    mockPrisma.followUp = {
      findMany: jest.fn(async () => []),
      findUnique: jest.fn(async () => null),
      update: jest.fn(),
      delete: jest.fn(),
    };
    mockPrisma.conversationAssignment = { updateMany: jest.fn() };
    mockPrisma.aiSession = { updateMany: jest.fn() };
  };

  const mockQueue = { enqueue: jest.fn() };
  const mockCs = { handleMessage: jest.fn() };

  beforeAll(async () => {
    context = await createTestApp(
      {
        imports: [
          ThrottlerModule.forRoot([{ name: 'default', ttl: 60000, limit: 120 }]),
          WahaModule,
          ChatsModule,
        ],
        providers: [
          {
            provide: APP_GUARD,
            useClass: ThrottlerGuard,
          },
        ],
      },
      (b) =>
        b
          .overrideGuard(JwtAuthGuard)
          .useValue({
            canActivate: (ctx: any) => {
              ctx.switchToHttp().getRequest().user = currentUser;
              return true;
            },
          })
          .overrideProvider(OmnichannelQueueService)
          .useValue(mockQueue)
          .overrideProvider(CsService)
          .useValue(mockCs),
    );
    app = context.app;
    wireStatefulPrisma(context.mockPrisma);
  });

  afterAll(async () => {
    if (app) await app.close();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    state.tenants.clear();
    state.instances.clear();
    state.contacts.clear();
    state.conversations.clear();
    state.messages.clear();
    state.webhookLogs = [];
    state.followUps.clear();

    state.tenants.set('tenant-aaaa1111', {
      id: 'tenant-aaaa1111',
      name: 'Tenant A',
      metadata: { plan: 'silver' }, // max 2 CS WA
    });
    state.tenants.set('tenant-bbbb2222', {
      id: 'tenant-bbbb2222',
      name: 'Tenant B',
      metadata: { plan: 'silver' },
    });

    currentUser = {
      sub: 'mgr-a',
      email: 'manager@tenanta.test',
      roles: ['manager'],
      role: 'manager',
      tenantId: 'tenant-aaaa1111',
    };
  });

  it('mempertahankan instanceName & riwayat chat saat disconnect rutin (logout) lalu QR reauth dengan nomor yang sama', async () => {
    mockedAxios.post.mockResolvedValue({ data: { name: 'cs-utama', status: 'STARTING' } });

    // 1. Buat sesi CS & terima pesan customer
    await request(app.getHttpServer())
      .post('/api/v1/waha/instances')
      .send({ name: 'cs-utama', purpose: 'cs' })
      .expect(201);

    await request(app.getHttpServer())
      .post('/api/v1/waha/webhook')
      .set('x-webhook-secret', 'rahasia_waha_webhook_super_aman_789!')
      .send({
        event: 'session.status',
        session: 'cs-utama',
        id: 'evt-conn-1',
        payload: { status: 'WORKING', me: { id: '6281111222233@c.us', pushName: 'CS Utama' } },
      })
      .expect(201);

    await request(app.getHttpServer())
      .post('/api/v1/waha/webhook')
      .set('x-webhook-secret', 'rahasia_waha_webhook_super_aman_789!')
      .send({
        event: 'message',
        session: 'cs-utama',
        id: 'evt-msg-1',
        payload: {
          id: 'wamid-history-1',
          from: '628999000111@c.us',
          fromMe: false,
          type: 'chat',
          body: 'Halo, riwayat chat ini harus tetap ada setelah reauth.',
          timestamp: Math.floor(Date.now() / 1000),
        },
      })
      .expect(201);

    // 2. Disconnect rutin via logout (BUKAN DELETE)
    mockedAxios.post.mockResolvedValueOnce({ data: { name: 'cs-utama', status: 'STOPPED' } });
    await request(app.getHttpServer())
      .post('/api/v1/waha/instances/cs-utama/logout')
      .expect(201);

    // Pastikan row WhatsappInstance & phone tetap bertahan
    const storedAfterLogout = state.instances.get('cs-utama');
    expect(storedAfterLogout).toBeDefined();
    expect(storedAfterLogout.status).toBe('STOPPED');
    expect(storedAfterLogout.phone).toBe('6281111222233');

    // Riwayat chat tetap terlihat saat offline
    const chatsWhileOffline = await request(app.getHttpServer())
      .get('/api/v1/chats?instanceName=cs-utama')
      .expect(200);
    expect(chatsWhileOffline.body).toHaveLength(1);
    const convId = chatsWhileOffline.body[0].id;

    // 3. Reauth via restart + QR + status WORKING dengan nomor yang sama
    mockedAxios.get
      .mockResolvedValueOnce({ data: { name: 'cs-utama', status: 'STOPPED', config: {} } }) // restart get
      .mockResolvedValueOnce({ data: Buffer.from('png-qr-bytes') }) // getQrCode
      .mockResolvedValueOnce({
        data: {
          name: 'cs-utama',
          status: 'WORKING',
          me: { id: '6281111222233@c.us', pushName: 'CS Utama' },
          config: { webhooks: [] },
        },
      }); // getSession
    mockedAxios.put.mockResolvedValueOnce({ data: { name: 'cs-utama', status: 'STOPPED' } });
    mockedAxios.post.mockResolvedValueOnce({ data: { name: 'cs-utama', status: 'STARTING' } });

    await request(app.getHttpServer())
      .post('/api/v1/waha/instances/cs-utama/restart')
      .expect(201);

    const qrRes = await request(app.getHttpServer())
      .get('/api/v1/waha/instances/cs-utama/qr')
      .expect(200);
    expect(qrRes.headers['cache-control']).toContain('no-store');

    await request(app.getHttpServer())
      .get('/api/v1/waha/instances/cs-utama/status')
      .expect(200);

    // Riwayat chat sebelum disconnect tetap utuh di instanceName yang sama
    const msgsAfterReauth = await request(app.getHttpServer())
      .get(`/api/v1/chats/${convId}/messages`)
      .expect(200);
    expect(msgsAfterReauth.body).toHaveLength(1);
    expect(msgsAfterReauth.body[0].content).toBe(
      'Halo, riwayat chat ini harus tetap ada setelah reauth.',
    );
  });

  it('rekonsiliasi riwayat hanya dalam tenant yang sama dan tidak pernah menggabungkan antar-tenant', async () => {
    // Tenant A punya sesi lama terputus dengan nomor 628555666777 + chat
    state.instances.set('cs-lama-a', {
      id: 'inst-lama-a',
      instanceName: 'cs-lama-a',
      tenantId: 'tenant-aaaa1111',
      status: 'STOPPED',
      phone: '628555666777',
    });
    const cA = { id: 'contact-a1', tenantId: 'tenant-aaaa1111', phone: '628987654321', name: 'Customer A' };
    state.contacts.set(cA.id, cA);
    state.conversations.set('conv-a1', {
      id: 'conv-a1',
      instanceName: 'cs-lama-a',
      contactId: cA.id,
      status: 'OPEN',
      mode: 'bot',
      unreadCount: 0,
      lastMessageAt: new Date(),
    });
    state.messages.set('msg-a1', {
      id: 'msg-a1',
      conversationId: 'conv-a1',
      senderType: 'customer',
      content: 'Chat lama Tenant A',
      createdAt: new Date(),
    });

    // Tenant B juga punya sesi dengan nomor WAHA yang kebetulan identik (628555666777)
    state.instances.set('cs-lama-b', {
      id: 'inst-lama-b',
      instanceName: 'cs-lama-b',
      tenantId: 'tenant-bbbb2222',
      status: 'STOPPED',
      phone: '628555666777',
    });
    const cB = { id: 'contact-b1', tenantId: 'tenant-bbbb2222', phone: '628111999888', name: 'Customer B' };
    state.contacts.set(cB.id, cB);
    state.conversations.set('conv-b1', {
      id: 'conv-b1',
      instanceName: 'cs-lama-b',
      contactId: cB.id,
      status: 'OPEN',
      mode: 'bot',
      unreadCount: 0,
      lastMessageAt: new Date(),
    });

    // Tenant A membuat sesi baru cs-baru-a dan scan nomor 628555666777
    mockedAxios.post.mockResolvedValueOnce({ data: { name: 'cs-baru-a', status: 'STARTING' } });
    await request(app.getHttpServer())
      .post('/api/v1/waha/instances')
      .send({ name: 'cs-baru-a', purpose: 'cs' })
      .expect(201);

    await request(app.getHttpServer())
      .post('/api/v1/waha/webhook')
      .set('x-webhook-secret', 'rahasia_waha_webhook_super_aman_789!')
      .send({
        event: 'session.status',
        session: 'cs-baru-a',
        id: 'evt-rec-1',
        payload: { status: 'WORKING', me: { id: '628555666777@c.us', pushName: 'CS Baru A' } },
      })
      .expect(201);

    // Conv milik Tenant A berpindah ke cs-baru-a; conv milik Tenant B tetap di cs-lama-b
    expect(state.conversations.get('conv-a1').instanceName).toBe('cs-baru-a');
    expect(state.conversations.get('conv-b1').instanceName).toBe('cs-lama-b');

    const chatsA = await request(app.getHttpServer())
      .get('/api/v1/chats?instanceName=cs-baru-a')
      .expect(200);
    expect(chatsA.body).toHaveLength(1);
    expect(chatsA.body[0].id).toBe('conv-a1');
  });

  it('tidak melaporkan sukses bila WAHA gagal saat DELETE (mencegah hasil parsial WAHA/DB)', async () => {
    state.instances.set('cs-fail-del', {
      id: 'inst-fd',
      instanceName: 'cs-fail-del',
      tenantId: 'tenant-aaaa1111',
      status: 'WORKING',
      phone: '628123',
    });

    mockedAxios.post.mockResolvedValueOnce({ data: { status: 'STOPPED' } }); // logout succeeds
    mockedAxios.delete.mockRejectedValueOnce({ response: { status: 500 }, message: 'WAHA delete failed' });

    const res = await request(app.getHttpServer())
      .delete('/api/v1/waha/instances/cs-fail-del')
      .expect(502);

    expect(res.body.success).not.toBe(true);
    // DB row tetap aman karena WAHA delete gagal
    expect(state.instances.has('cs-fail-del')).toBe(true);
  });

  it('mencegah sesi CS bebas memakai prefix asisten-, menegakkan identitas & kuota PA, dan mempertahankan sesi asisten lama', async () => {
    // 1. CS purpose tidak boleh pakai asisten-
    await request(app.getHttpServer())
      .post('/api/v1/waha/instances')
      .send({ name: 'asisten-promo', purpose: 'cs' })
      .expect(400);

    // 2. Tanpa purpose, nama asisten bebas yang tidak sesuai identitas tenant ditolak
    await request(app.getHttpServer())
      .post('/api/v1/waha/instances')
      .send({ name: 'asisten-bebas' })
      .expect(400);

    // 3. Nama kanonik tenant (asisten-tenant-a) diizinkan
    mockedAxios.post.mockResolvedValueOnce({ data: { name: 'asisten-tenant-a', status: 'STARTING' } });
    await request(app.getHttpServer())
      .post('/api/v1/waha/instances')
      .send({ name: 'asisten-tenant-a', purpose: 'assistant' })
      .expect(201);

    // 4. Membuat sesi asisten kedua (meski nama tenant penuh) ditolak agar tidak bypass kuota
    await request(app.getHttpServer())
      .post('/api/v1/waha/instances')
      .send({ name: 'asisten-tenant-aaaa1111', purpose: 'assistant' })
      .expect(400);

    // 5. Sesi asisten legacy yang sudah ada di DB tetap dapat disambungkan ulang
    state.instances.clear();
    state.instances.set('asisten-legacy-toko', {
      id: 'inst-leg',
      instanceName: 'asisten-legacy-toko',
      tenantId: 'tenant-aaaa1111',
      status: 'STOPPED',
    });
    mockedAxios.post.mockResolvedValueOnce({ data: { name: 'asisten-legacy-toko', status: 'STARTING' } });
    await request(app.getHttpServer())
      .post('/api/v1/waha/instances')
      .send({ name: 'asisten-legacy-toko', purpose: 'assistant' })
      .expect(201);

    // Dan mencoba menambah asisten baru selain legacy ditolak
    await request(app.getHttpServer())
      .post('/api/v1/waha/instances')
      .send({ name: 'asisten-tenant-a', purpose: 'assistant' })
      .expect(400);
  });

  it('menyembunyikan sesi PA dari operator/marketing di endpoint daftar sesi dan menolak akses endpoint PA (403)', async () => {
    state.instances.set('cs-toko', {
      id: 'inst-cs',
      instanceName: 'cs-toko',
      tenantId: 'tenant-aaaa1111',
      status: 'WORKING',
      phone: '628111',
    });
    state.instances.set('asisten-tenant-a', {
      id: 'inst-pa',
      instanceName: 'asisten-tenant-a',
      tenantId: 'tenant-aaaa1111',
      status: 'WORKING',
      phone: '628222',
    });
    state.webhookLogs.push({
      id: 'wh-1',
      instanceName: 'cs-toko',
      event: 'session.status',
      payload: { status: 'WORKING' },
      createdAt: new Date(),
    });

    mockedAxios.get.mockResolvedValue({
      data: [
        { name: 'cs-toko', status: 'WORKING', me: { id: '628111@c.us' } },
        { name: 'asisten-tenant-a', status: 'WORKING', me: { id: '628222@c.us' } },
      ],
    });

    // Manager melihat keduanya + indikator webhook terakhir
    const mgrDbRes = await request(app.getHttpServer())
      .get('/api/v1/waha/instances/db')
      .expect(200);
    expect(mgrDbRes.body.map((i: any) => i.instanceName)).toEqual(
      expect.arrayContaining(['cs-toko', 'asisten-tenant-a']),
    );
    const csItem = mgrDbRes.body.find((i: any) => i.instanceName === 'cs-toko');
    expect(csItem.lastWebhookEvent).toBe('session.status');
    expect(csItem.lastWebhookAt).toBeTruthy();

    // Operator & Marketing hanya melihat sesi CS
    for (const role of ['operator', 'marketing']) {
      currentUser = {
        sub: `u-${role}`,
        email: `${role}@tenanta.test`,
        roles: [role],
        role,
        tenantId: 'tenant-aaaa1111',
      };

      const dbRes = await request(app.getHttpServer())
        .get('/api/v1/waha/instances/db')
        .expect(200);
      expect(dbRes.body.map((i: any) => i.instanceName)).toEqual(['cs-toko']);

      const liveRes = await request(app.getHttpServer())
        .get('/api/v1/waha/instances')
        .expect(200);
      expect(liveRes.body.map((i: any) => i.instanceName)).toEqual(['cs-toko']);

      await request(app.getHttpServer())
        .get('/api/v1/waha/instances/asisten-tenant-a/status')
        .expect(403);
      await request(app.getHttpServer())
        .get('/api/v1/waha/instances/asisten-tenant-a/qr')
        .expect(403);
    }
  });

  it('membatasi rate limit pada endpoint QR (429 Too Many Requests)', async () => {
    state.instances.set('cs-rate', {
      id: 'inst-rate',
      instanceName: 'cs-rate',
      tenantId: 'tenant-aaaa1111',
      status: 'SCAN_QR_CODE',
    });
    mockedAxios.get.mockResolvedValue({ data: Buffer.from('qr-png') });

    let got429 = false;
    for (let i = 0; i < 35; i++) {
      const res = await request(app.getHttpServer()).get('/api/v1/waha/instances/cs-rate/qr');
      if (res.status === 429) {
        got429 = true;
        break;
      }
      expect(res.status).toBe(200);
    }
    expect(got429).toBe(true);
  });
});
