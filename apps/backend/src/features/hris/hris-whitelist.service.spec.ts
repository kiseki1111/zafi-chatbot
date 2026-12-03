import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { PrismaService } from '../../core/prisma/prisma.service';
import { HrisWhitelistService } from './hris-whitelist.service';
import { HrisService } from './hris.service';

describe('HrisWhitelistService', () => {
  let service: HrisWhitelistService;
  let mockPrisma: {
    hrisAssistantContact: {
      findMany: jest.Mock;
      findFirst: jest.Mock;
      upsert: jest.Mock;
      update: jest.Mock;
      updateMany: jest.Mock;
      delete: jest.Mock;
    };
  };
  let mockHrisService: {
    getEmployeesList: jest.Mock;
  };

  beforeEach(async () => {
    mockPrisma = {
      hrisAssistantContact: {
        findMany: jest.fn(),
        findFirst: jest.fn(),
        upsert: jest.fn(),
        update: jest.fn(),
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
        delete: jest.fn(),
      },
    };
    mockHrisService = {
      getEmployeesList: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        HrisWhitelistService,
        { provide: PrismaService, useValue: mockPrisma },
        { provide: HrisService, useValue: mockHrisService },
      ],
    }).compile();

    service = module.get<HrisWhitelistService>(HrisWhitelistService);
  });

  it('normalizePhone mengubah awalan 0 menjadi 62 dan menghapus suffix WA', () => {
    expect(service.normalizePhone('081649433281')).toBe('6281649433281');
    expect(service.normalizePhone('+62 816-4943-3281@c.us')).toBe('6281649433281');
  });

  it('list() mengembalikan daftar whitelist + summary yang akurat dan mendeteksi Human Resources sebagai HR/Manager', async () => {
    mockPrisma.hrisAssistantContact.findMany.mockResolvedValueOnce([
      {
        id: 'wl-1',
        tenantId: 'tenant-a',
        phone: '6281649433281',
        name: 'Alam Pratama',
        nik: '261100001',
        department: 'Human Resources',
        position: 'HRD Manager',
        isRegisteredOnWa: true,
        enabled: true,
        lastActiveAt: null,
        createdAt: new Date('2026-11-30T00:00:00Z'),
      },
      {
        id: 'wl-2',
        tenantId: 'tenant-a',
        phone: '6281234567890',
        name: 'Budi Santoso',
        nik: '261100002',
        department: 'Operasional',
        position: 'Staf Gudang',
        isRegisteredOnWa: false,
        enabled: false,
        lastActiveAt: new Date('2026-11-30T05:00:00Z'),
        createdAt: new Date('2026-11-30T00:00:00Z'),
      },
    ]);

    const res = await service.list('tenant-a');
    expect(mockPrisma.hrisAssistantContact.findMany).toHaveBeenCalledWith({
      where: { tenantId: 'tenant-a' },
      orderBy: { createdAt: 'desc' },
    });
    expect(res.summary).toEqual({
      total: 2,
      activeCount: 1,
      waVerifiedCount: 1,
      departmentsCount: 2,
    });
    expect(res.items[0].isHrOrManager).toBe(true);
    expect(res.items[1].isHrOrManager).toBe(false);
  });

  it('add() memvalidasi input dan melakukan upsert per tenantId + phone', async () => {
    await expect(service.add('tenant-a', { phone: '123', name: '' })).rejects.toThrow(
      BadRequestException,
    );

    mockPrisma.hrisAssistantContact.upsert.mockResolvedValueOnce({
      id: 'wl-new',
      tenantId: 'tenant-a',
      phone: '628111222333',
      name: 'Sari',
      nik: 'NIK-9',
      department: 'Keuangan',
      position: 'Finance Staff',
      isRegisteredOnWa: true,
      enabled: true,
      lastActiveAt: null,
      createdAt: new Date('2026-11-30T00:00:00Z'),
    });

    const saved = await service.add('tenant-a', {
      phone: '08111222333',
      name: 'Sari',
      nik: 'NIK-9',
      department: 'Keuangan',
      position: 'Finance Staff',
    });

    expect(mockPrisma.hrisAssistantContact.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { tenantId_phone: { tenantId: 'tenant-a', phone: '628111222333' } },
      }),
    );
    expect(saved.phone).toBe('628111222333');
    expect(saved.employeeName).toBe('Sari');
  });

  it('syncFromHris() menyinkronkan karyawan HRIS yang memiliki nomor WA tanpa menimpa status enabled', async () => {
    mockHrisService.getEmployeesList.mockResolvedValueOnce({
      success: true,
      data: [
        { nik: '1', name: 'Alam', phone: '081649433281', department: 'Human Resources', position: 'Manager' },
        { nik: '2', name: 'Tanpa HP', phone: '', department: 'IT', position: 'Dev' },
      ],
    });
    mockPrisma.hrisAssistantContact.upsert.mockResolvedValue({});
    mockPrisma.hrisAssistantContact.findMany.mockResolvedValueOnce([
      {
        id: 'wl-1',
        tenantId: 'tenant-a',
        phone: '6281649433281',
        name: 'Alam',
        nik: '1',
        department: 'Human Resources',
        position: 'Manager',
        isRegisteredOnWa: true,
        enabled: true,
        lastActiveAt: null,
        createdAt: new Date(),
      },
    ]);

    const res = await service.syncFromHris('tenant-a');
    expect(res.syncedCount).toBe(1);
    expect(res.items).toHaveLength(1);
    const upsertCall = mockPrisma.hrisAssistantContact.upsert.mock.calls[0][0];
    expect(upsertCall.update).not.toHaveProperty('enabled');
    expect(mockPrisma.hrisAssistantContact.updateMany).toHaveBeenCalledWith({
      where: { tenantId: 'tenant-a', enabled: true, phone: { notIn: ['6281649433281'] } },
      data: { enabled: false },
    });
  });

  it('syncFromHris() menonaktifkan nomor karyawan yang sudah tidak ada di daftar aktif HRIS (resign)', async () => {
    mockHrisService.getEmployeesList.mockResolvedValueOnce({
      success: true,
      data: [{ nik: '1', name: 'Alam', phone: '081649433281', department: 'HR', position: 'Manager' }],
    });
    mockPrisma.hrisAssistantContact.upsert.mockResolvedValue({});
    mockPrisma.hrisAssistantContact.findMany.mockResolvedValueOnce([]);

    await service.syncFromHris('tenant-a');
    expect(mockPrisma.hrisAssistantContact.updateMany).toHaveBeenCalledWith({
      where: { tenantId: 'tenant-a', enabled: true, phone: { notIn: ['6281649433281'] } },
      data: { enabled: false },
    });
  });

  it('syncFromHris() TIDAK menonaktifkan siapa pun kalau HRIS balas daftar kosong (jaga-jaga glitch upstream)', async () => {
    mockHrisService.getEmployeesList.mockResolvedValueOnce({ success: true, data: [] });
    mockPrisma.hrisAssistantContact.findMany.mockResolvedValueOnce([]);

    await service.syncFromHris('tenant-a');
    expect(mockPrisma.hrisAssistantContact.updateMany).not.toHaveBeenCalled();
  });

  it('toggle() dan remove() menolak akses lintas tenant (NotFoundException)', async () => {
    mockPrisma.hrisAssistantContact.findFirst.mockResolvedValueOnce(null);
    await expect(service.toggle('tenant-b', 'wl-1')).rejects.toThrow(NotFoundException);

    mockPrisma.hrisAssistantContact.findFirst.mockResolvedValueOnce(null);
    await expect(service.remove('tenant-b', 'wl-1')).rejects.toThrow(NotFoundException);
  });

  it('staf non-manajer di departemen HRD tidak otomatis diberi isHrOrManager=true', async () => {
    mockPrisma.hrisAssistantContact.findMany.mockResolvedValueOnce([
      {
        id: 'wl-hr-staff',
        tenantId: 'tenant-a',
        phone: '6281234500001',
        name: 'Staf Admin HR',
        nik: 'HRSTF01',
        department: 'HRD',
        position: 'Staf Administrasi',
        isRegisteredOnWa: true,
        enabled: true,
        lastActiveAt: null,
        createdAt: new Date('2026-11-30T00:00:00Z'),
      },
    ]);

    const res = await service.list('tenant-a');
    expect(res.items[0].isHrOrManager).toBe(false);
  });

  it('syncFromHris() mengambil seluruh halaman pagination agar karyawan halaman > 1 tidak ikut ter-nonaktifkan', async () => {
    mockHrisService.getEmployeesList
      .mockResolvedValueOnce({
        success: true,
        data: [{ nik: '1', name: 'Page 1 Emp', phone: '081111111111', department: 'IT', position: 'Staf' }],
        pagination: { page: 1, per_page: 1, total: 2, last_page: 2 },
      })
      .mockResolvedValueOnce({
        success: true,
        data: [{ nik: '2', name: 'Page 2 Emp', phone: '082222222222', department: 'IT', position: 'Staf' }],
        pagination: { page: 2, per_page: 1, total: 2, last_page: 2 },
      });
    mockPrisma.hrisAssistantContact.upsert.mockResolvedValue({});
    mockPrisma.hrisAssistantContact.findMany.mockResolvedValueOnce([]);

    const res = await service.syncFromHris('tenant-a');
    expect(mockHrisService.getEmployeesList).toHaveBeenCalledTimes(2);
    expect(mockHrisService.getEmployeesList).toHaveBeenNthCalledWith(1, 'tenant-a');
    expect(mockHrisService.getEmployeesList).toHaveBeenNthCalledWith(2, 'tenant-a', 2, 1);
    expect(res.syncedCount).toBe(2);
    expect(mockPrisma.hrisAssistantContact.updateMany).toHaveBeenCalledWith({
      where: {
        tenantId: 'tenant-a',
        enabled: true,
        phone: { notIn: ['6281111111111', '6282222222222'] },
      },
      data: { enabled: false },
    });
  });
});
