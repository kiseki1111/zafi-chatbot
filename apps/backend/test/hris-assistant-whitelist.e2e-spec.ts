import { CanActivate, ExecutionContext, INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { JwtAuthGuard } from '../src/common/guards/jwt-auth.guard';
import { OPENAI_CLIENT, OPENAI_MODEL } from '../src/core/openai/openai.module';
import { PrismaService } from '../src/core/prisma/prisma.service';
import { HrisAssistantService } from '../src/features/hris/hris-assistant.service';
import { HrisController } from '../src/features/hris/hris.controller';
import { HrisService } from '../src/features/hris/hris.service';
import { HrisWhitelistService } from '../src/features/hris/hris-whitelist.service';

class MockJwtGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest();
    req.user = {
      id: 'user-1',
      tenantId: req.headers['x-test-tenant'] || 'tenant-a',
      roles: [req.headers['x-test-role'] || 'manager'],
    };
    return true;
  }
}

describe('HRIS Assistant & Whitelist (E2E)', () => {
  let app: INestApplication;
  const rows: any[] = [];
  let seq = 1;

  const mockPrisma = {
    hrisAssistantContact: {
      findMany: jest.fn(async ({ where }: any) =>
        rows.filter((r) => r.tenantId === where.tenantId).reverse(),
      ),
      findFirst: jest.fn(async ({ where }: any) => {
        if (where.id) {
          return rows.find((r) => r.id === where.id && r.tenantId === where.tenantId) || null;
        }
        const candidates: string[] = where.phone?.in || [where.phone];
        return (
          rows.find((r) => r.tenantId === where.tenantId && candidates.includes(r.phone)) || null
        );
      }),
      upsert: jest.fn(async ({ where, create, update }: any) => {
        const { tenantId, phone } = where.tenantId_phone;
        const existing = rows.find((r) => r.tenantId === tenantId && r.phone === phone);
        if (existing) {
          Object.assign(existing, update, { updatedAt: new Date() });
          return existing;
        }
        const created = {
          id: `wl-${seq++}`,
          ...create,
          lastActiveAt: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        rows.push(created);
        return created;
      }),
      update: jest.fn(async ({ where, data }: any) => {
        const target = rows.find((r) => r.id === where.id);
        if (target) Object.assign(target, data);
        return target;
      }),
      updateMany: jest.fn(async ({ where, data }: any) => {
        let count = 0;
        for (const r of rows) {
          if (
            r.tenantId === where.tenantId &&
            (where.enabled === undefined || r.enabled === where.enabled) &&
            (!where.phone?.notIn || !where.phone.notIn.includes(r.phone))
          ) {
            Object.assign(r, data);
            count++;
          }
        }
        return { count };
      }),
      delete: jest.fn(async ({ where }: any) => {
        const idx = rows.findIndex((r) => r.id === where.id);
        if (idx >= 0) rows.splice(idx, 1);
      }),
    },
  };

  const mockHrisService = {
    getHealth: jest.fn(async () => ({ success: true })),
    getEmployeesList: jest.fn(async () => ({
      success: true,
      data: [
        {
          nik: '261100001',
          name: 'Alam Pratama',
          phone: '081649433281',
          department: 'Human Resources',
          position: 'HRD Manager',
        },
        {
          nik: '261100002',
          name: 'Rina Sari',
          phone: '6281222333444',
          department: 'Operasional',
          position: 'Staf Operasional',
        },
      ],
    })),
    lookupKaryawan: jest.fn(async (_tenantId: string, phone?: string) => {
      if (phone?.includes('81649433281')) {
        return {
          success: true,
          data: {
            nik: '261100001',
            name: 'Alam Pratama',
            department: 'Human Resources',
            position: 'HRD Manager',
          },
        };
      }
      if (phone?.includes('81222333444')) {
        return {
          success: true,
          data: {
            nik: '261100002',
            name: 'Rina Sari',
            department: 'Operasional',
            position: 'Staf Operasional',
          },
        };
      }
      return { success: false, message: 'Karyawan tidak ditemukan' };
    }),
    getCutiBalance: jest.fn(async (_t: string, nik: string) => ({
      success: true,
      data: { nik, sisa_cuti: 10 },
    })),
  };

  const mockOpenAI = {
    chat: {
      completions: {
        create: jest.fn(async ({ messages }: any) => {
          const hasToolMsg = messages.some((m: any) => m.role === 'tool');
          if (!hasToolMsg) {
            return {
              choices: [
                {
                  message: {
                    role: 'assistant',
                    content: null,
                    tool_calls: [
                      {
                        id: 'call-1',
                        type: 'function',
                        function: { name: 'cek_sisa_cuti', arguments: '{}' },
                      },
                    ],
                  },
                },
              ],
            };
          }
          return {
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: 'Sisa cuti tahunan Anda adalah 10 hari kerja.',
                },
              },
            ],
          };
        }),
      },
    },
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [HrisController],
      providers: [
        HrisWhitelistService,
        HrisAssistantService,
        { provide: HrisService, useValue: mockHrisService },
        { provide: PrismaService, useValue: mockPrisma },
        { provide: OPENAI_CLIENT, useValue: mockOpenAI },
        { provide: OPENAI_MODEL, useValue: 'gpt-4o-mini' },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useClass(MockJwtGuard)
      .compile();

    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    rows.length = 0;
    seq = 1;
    jest.clearAllMocks();
  });

  it('full lifecycle: sync whitelist -> chat allowed -> toggle disable blocks chat -> delete removes', async () => {
    // 1. Sebelum sync, chat harus diblokir karena whitelist kosong
    const blockedBefore = await request(app.getHttpServer())
      .post('/api/v1/hris/assistant/chat')
      .send({ phone: '6281649433281', text: 'Berapa sisa cuti saya?' })
      .expect(201);
    expect(blockedBefore.body.handled).toBe(false);
    expect(blockedBefore.body.blockedByWhitelist).toBe(true);

    // 2. Sinkron dari HRIS mengisi 2 nomor whitelist
    const syncRes = await request(app.getHttpServer())
      .post('/api/v1/hris/whitelist/sync')
      .expect(201);
    expect(syncRes.body.syncedCount).toBe(2);
    expect(syncRes.body.summary).toEqual({
      total: 2,
      activeCount: 2,
      waVerifiedCount: 2,
      departmentsCount: 2,
    });

    // 3. GET whitelist mengembalikan jumlah yang sama + isHrOrManager akurat
    const listRes = await request(app.getHttpServer())
      .get('/api/v1/hris/whitelist')
      .expect(200);
    expect(listRes.body.items).toHaveLength(2);
    const alam = listRes.body.items.find((i: any) => i.phone === '6281649433281');
    const rina = listRes.body.items.find((i: any) => i.phone === '6281222333444');
    expect(alam.isHrOrManager).toBe(true);
    expect(rina.isHrOrManager).toBe(false);

    // 4. Chat sebagai Alam (aktif di whitelist) berhasil memanggil tool & membalas
    const chatOk = await request(app.getHttpServer())
      .post('/api/v1/hris/assistant/chat')
      .send({ phone: '6281649433281', text: 'Berapa sisa cuti saya?' })
      .expect(201);
    expect(chatOk.body.handled).toBe(true);
    expect(chatOk.body.reply).toContain('10 hari');
    expect(chatOk.body.toolsUsed).toEqual(['cek_sisa_cuti']);
    expect(chatOk.body.toolCalls[0].status).toBe('SUCCESS');

    // 5. Toggle disable Alam -> chat sebagai Alam langsung diblokir oleh whitelist!
    await request(app.getHttpServer())
      .patch(`/api/v1/hris/whitelist/${alam.id}`)
      .send({ enabled: false })
      .expect(200);

    const chatBlocked = await request(app.getHttpServer())
      .post('/api/v1/hris/assistant/chat')
      .send({ phone: '6281649433281', text: 'Berapa sisa cuti saya?' })
      .expect(201);
    expect(chatBlocked.body.handled).toBe(false);
    expect(chatBlocked.body.blockedByWhitelist).toBe(true);
    expect(chatBlocked.body.reason).toContain('dinonaktifkan');

    // 6. Isolasi tenant: Tenant B tidak melihat whitelist Tenant A
    const tenantBList = await request(app.getHttpServer())
      .get('/api/v1/hris/whitelist')
      .set('x-test-tenant', 'tenant-b')
      .expect(200);
    expect(tenantBList.body.items).toHaveLength(0);

    // 7. Tenant B tidak bisa menghapus whitelist milik Tenant A
    await request(app.getHttpServer())
      .delete(`/api/v1/hris/whitelist/${alam.id}`)
      .set('x-test-tenant', 'tenant-b')
      .expect(404);

    // 8. Tenant A menghapus Rina -> total menjadi 1
    await request(app.getHttpServer())
      .delete(`/api/v1/hris/whitelist/${rina.id}`)
      .expect(200);
    const afterDelete = await request(app.getHttpServer())
      .get('/api/v1/hris/whitelist')
      .expect(200);
    expect(afterDelete.body.items).toHaveLength(1);
  });

  it('menolak role operator (non-staff) mengakses whitelist dan assistant chat', async () => {
    await request(app.getHttpServer())
      .get('/api/v1/hris/whitelist')
      .set('x-test-role', 'operator')
      .expect(403);

    await request(app.getHttpServer())
      .post('/api/v1/hris/assistant/chat')
      .set('x-test-role', 'operator')
      .send({ phone: '6281649433281', text: 'halo' })
      .expect(403);
  });
});
