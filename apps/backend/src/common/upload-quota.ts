import { PayloadTooLargeException } from '@nestjs/common';
import { dirname } from 'path';
import * as fs from 'fs';

const DEFAULT_MONTHLY_TENANT_UPLOAD_BYTES = 5 * 1024 * 1024 * 1024;
const DEFAULT_MIN_FREE_DISK_BYTES = 1024 * 1024 * 1024;

export type UploadReservation = {
  tenantId: string;
  periodStart: Date;
  bytes: bigint;
};

function configuredByteLimit(name: string, fallback: number) {
  const value = process.env[name];
  if (!value) return BigInt(fallback);
  if (!/^\d+$/.test(value)) {
    throw new Error(`${name} must be a positive integer byte count`);
  }
  const parsed = BigInt(value);
  if (parsed <= 0n) throw new Error(`${name} must be greater than zero`);
  return parsed;
}

export function assertUploadDiskReserve(filePath: string) {
  const reserve = configuredByteLimit(
    'UPLOAD_MIN_FREE_DISK_BYTES',
    DEFAULT_MIN_FREE_DISK_BYTES,
  );
  try {
    const stats = fs.statfsSync(dirname(filePath));
    const available = BigInt(stats.bavail) * BigInt(stats.bsize);
    if (available < reserve) {
      throw new PayloadTooLargeException(
        'Penyimpanan server hampir penuh; unggahan ditolak untuk melindungi layanan.',
      );
    }
  } catch (error: any) {
    if (error instanceof PayloadTooLargeException) throw error;
    // Some filesystems do not implement statfs; tenant monthly quotas still apply.
  }
}

export async function reserveTenantUploadBytes(
  prisma: any,
  tenantId: string | undefined,
  fileSize: number,
): Promise<UploadReservation | null> {
  if (!tenantId || !Number.isSafeInteger(fileSize) || fileSize <= 0) return null;

  const now = new Date();
  const periodStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const bytes = BigInt(fileSize);
  const maxBytes = configuredByteLimit(
    'TENANT_MONTHLY_UPLOAD_QUOTA_BYTES',
    DEFAULT_MONTHLY_TENANT_UPLOAD_BYTES,
  );
  if (bytes > maxBytes) {
    throw new PayloadTooLargeException(
      'Ukuran file melampaui kuota unggahan bulanan tenant.',
    );
  }

  await prisma.uploadUsage.upsert({
    where: { tenantId_periodStart: { tenantId, periodStart } },
    create: { tenantId, periodStart, bytesUsed: 0n },
    update: {},
  });
  const updated = await prisma.uploadUsage.updateMany({
    where: {
      tenantId,
      periodStart,
      bytesUsed: { lte: maxBytes - bytes },
    },
    data: { bytesUsed: { increment: bytes } },
  });
  if (updated.count !== 1) {
    throw new PayloadTooLargeException(
      'Kuota unggahan tenant untuk bulan ini sudah tercapai.',
    );
  }
  return { tenantId, periodStart, bytes };
}

export async function releaseTenantUploadBytes(
  prisma: any,
  reservation: UploadReservation | null,
) {
  if (!reservation) return;
  await prisma.uploadUsage.updateMany({
    where: {
      tenantId: reservation.tenantId,
      periodStart: reservation.periodStart,
      bytesUsed: { gte: reservation.bytes },
    },
    data: { bytesUsed: { decrement: reservation.bytes } },
  });
}
