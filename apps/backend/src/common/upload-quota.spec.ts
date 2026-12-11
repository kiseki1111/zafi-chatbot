import { PayloadTooLargeException } from '@nestjs/common';
import { assertUploadDiskReserve, reserveTenantUploadBytes, releaseTenantUploadBytes } from './upload-quota';

describe('upload quota', () => {
  const prisma = {
    uploadUsage: {
      upsert: jest.fn(),
      updateMany: jest.fn(),
    },
  };

  beforeEach(() => {
    jest.clearAllMocks();
    delete process.env.TENANT_MONTHLY_UPLOAD_QUOTA_BYTES;
    delete process.env.UPLOAD_MIN_FREE_DISK_BYTES;
    prisma.uploadUsage.upsert.mockResolvedValue({});
    prisma.uploadUsage.updateMany.mockResolvedValue({ count: 1 });
  });

  it('atomically reserves bytes against the tenant month bucket', async () => {
    const reservation = await reserveTenantUploadBytes(prisma, 'tenant-1', 1234);

    expect(reservation).toMatchObject({ tenantId: 'tenant-1', bytes: 1234n });
    expect(prisma.uploadUsage.upsert).toHaveBeenCalledWith({
      where: {
        tenantId_periodStart: {
          tenantId: 'tenant-1',
          periodStart: expect.any(Date),
        },
      },
      create: {
        tenantId: 'tenant-1',
        periodStart: expect.any(Date),
        bytesUsed: 0n,
      },
      update: {},
    });
    expect(prisma.uploadUsage.updateMany).toHaveBeenCalledWith({
      where: {
        tenantId: 'tenant-1',
        periodStart: expect.any(Date),
        bytesUsed: { lte: 5n * 1024n * 1024n * 1024n - 1234n },
      },
      data: { bytesUsed: { increment: 1234n } },
    });
  });

  it('rejects when the conditional database reservation has no remaining quota', async () => {
    prisma.uploadUsage.updateMany.mockResolvedValue({ count: 0 });
    await expect(
      reserveTenantUploadBytes(prisma, 'tenant-1', 1234),
    ).rejects.toBeInstanceOf(PayloadTooLargeException);
  });

  it('rejects uploads when the configured free-disk reserve cannot be maintained', () => {
    process.env.UPLOAD_MIN_FREE_DISK_BYTES = '999999999999999999999999999';
    expect(() => assertUploadDiskReserve(`${process.cwd()}\\disk-reserve-check.tmp`)).toThrow(
      PayloadTooLargeException,
    );
  });

  it('does not reserve or meter an upload without tenant context', async () => {
    await expect(reserveTenantUploadBytes(prisma, undefined, 1234)).resolves.toBeNull();
    expect(prisma.uploadUsage.upsert).not.toHaveBeenCalled();
  });

  it('releases reserved bytes when persistence fails after upload', async () => {
    const reservation = {
      tenantId: 'tenant-1',
      periodStart: new Date('2026-12-01T00:00:00Z'),
      bytes: 1234n,
    };
    await releaseTenantUploadBytes(prisma, reservation);
    expect(prisma.uploadUsage.updateMany).toHaveBeenCalledWith({
      where: {
        tenantId: 'tenant-1',
        periodStart: reservation.periodStart,
        bytesUsed: { gte: 1234n },
      },
      data: { bytesUsed: { decrement: 1234n } },
    });
  });
});
