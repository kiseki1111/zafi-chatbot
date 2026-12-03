import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../core/prisma/prisma.service';
import { HrisService } from './hris.service';

// ponytail: kecualikan kata generik "admin" & "executive" agar Staf Admin Gudang / Sales Executive
// tidak otomatis mendapat akses penuh data HR & slip gaji seluruh karyawan.
export const HR_MANAGER_PATTERN =
  /\b(hr|hrd|human\s*resource|manager|manajer|direktur|director|owner|ceo|cfo|cto|coo)\b/i;

/**
 * Penentuan hak akses HR/Manajemen: utamakan flag eksplisit `is_hr`/`is_admin` dari HRIS bila
 * diberikan; jika tidak ada, cocokkan HANYA terhadap jabatan (`position`), jangan nama departemen
 * (staf/magang di departemen HRD tidak boleh otomatis mendapat data perusahaan).
 */
export function isHrOrManagerRole(data: {
  is_hr?: unknown;
  is_admin?: unknown;
  position?: unknown;
}): boolean {
  if (typeof data?.is_hr === 'boolean') {
    return Boolean(data.is_hr || data.is_admin === true);
  }
  if (data?.is_admin === true) {
    return true;
  }
  return HR_MANAGER_PATTERN.test(String(data?.position || '').trim());
}

export function normalizeAssistantPhone(raw: string): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed || /@lid$/i.test(trimmed)) return '';
  let clean = trimmed.split('@')[0].split(':')[0].replace(/\D/g, '');
  if (clean.startsWith('0062')) {
    clean = '62' + clean.slice(4);
  } else if (clean.startsWith('0')) {
    clean = '62' + clean.slice(1);
  } else if (clean.startsWith('8')) {
    clean = '62' + clean;
  }
  return clean;
}

export interface WhitelistItemDto {
  id: string;
  phone: string;
  employeeName: string;
  nik: string;
  department: string;
  position: string;
  isRegisteredOnWa: boolean;
  enabled: boolean;
  note: string | null;
  isHrOrManager: boolean;
  lastActive: string;
  lastActiveAt: string | null;
  lastMessage?: string | null;
  lastMessageAt?: string | null;
  createdAt: string;
}

export interface WhitelistListResponse {
  items: WhitelistItemDto[];
  summary: {
    total: number;
    activeCount: number;
    waVerifiedCount: number;
    departmentsCount: number;
  };
}

@Injectable()
export class HrisWhitelistService {
  private readonly logger = new Logger(HrisWhitelistService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly hrisService: HrisService,
  ) {}

  normalizePhone(raw: string): string {
    return normalizeAssistantPhone(raw);
  }

  private toDto(row: any): WhitelistItemDto {
    const department = row.department || 'Operasional';
    const position = row.position || 'Staf';
    const isHrOrManager = isHrOrManagerRole({ position });
    const lastActive = row.lastActiveAt
      ? new Date(row.lastActiveAt).toLocaleString('id-ID', {
          day: '2-digit',
          month: 'short',
          hour: '2-digit',
          minute: '2-digit',
        })
      : 'Terverifikasi Sistem';

    return {
      id: row.id,
      phone: row.phone,
      employeeName: row.name,
      nik: row.nik || '-',
      department,
      position,
      isRegisteredOnWa: Boolean(row.isRegisteredOnWa),
      enabled: Boolean(row.enabled),
      note: row.note ?? null,
      isHrOrManager,
      lastActive,
      lastActiveAt: row.lastActiveAt ? new Date(row.lastActiveAt).toISOString() : null,
      createdAt: row.createdAt ? new Date(row.createdAt).toISOString() : new Date().toISOString(),
    };
  }

  async list(tenantId: string | null): Promise<WhitelistListResponse> {
    if (!tenantId) {
      return {
        items: [],
        summary: { total: 0, activeCount: 0, waVerifiedCount: 0, departmentsCount: 0 },
      };
    }

    const rows = await this.prisma.hrisAssistantContact.findMany({
      where: { tenantId },
      orderBy: { createdAt: 'desc' },
    });

    const lastMsgMap = new Map<string, { content: string; createdAt: string }>();
    if ((this.prisma as any).hrisAssistantMessage && rows.length > 0) {
      const recentMsgs = await (this.prisma as any).hrisAssistantMessage
        .findMany({
          where: { tenantId, phone: { in: rows.map((r) => r.phone) } },
          orderBy: { createdAt: 'desc' },
          take: rows.length * 5,
        })
        .catch(() => []);
      for (const m of recentMsgs) {
        if (!lastMsgMap.has(m.phone)) {
          lastMsgMap.set(m.phone, {
            content: m.content,
            createdAt: m.createdAt ? new Date(m.createdAt).toISOString() : new Date().toISOString(),
          });
        }
      }
    }

    const items = rows.map((r) => {
      const dto = this.toDto(r);
      const last = lastMsgMap.get(r.phone);
      return {
        ...dto,
        lastMessage: last?.content ?? null,
        lastMessageAt: last?.createdAt ?? null,
      };
    });
    const departments = new Set(items.map((i) => i.department).filter(Boolean));

    return {
      items,
      summary: {
        total: items.length,
        activeCount: items.filter((i) => i.enabled).length,
        waVerifiedCount: items.filter((i) => i.isRegisteredOnWa).length,
        departmentsCount: departments.size,
      },
    };
  }

  async add(
    tenantId: string | null,
    body: {
      phone: string;
      name: string;
      nik?: string;
      department?: string;
      position?: string;
      isRegisteredOnWa?: boolean;
      enabled?: boolean;
      note?: string;
    },
  ): Promise<WhitelistItemDto> {
    if (!tenantId) {
      throw new BadRequestException('Tenant ID tidak ditemukan.');
    }
    const phone = this.normalizePhone(body?.phone);
    const name = String(body?.name || '').trim();
    if (!phone || phone.length < 9 || phone.length > 20 || !name) {
      throw new BadRequestException(
        'Nomor WhatsApp (9-20 digit) dan nama wajib diisi.',
      );
    }

    const noteVal = body?.note !== undefined ? body.note.trim() || null : undefined;

    const saved = await this.prisma.hrisAssistantContact.upsert({
      where: { tenantId_phone: { tenantId, phone } },
      create: {
        tenantId,
        phone,
        name,
        nik: body?.nik?.trim() || null,
        department: body?.department?.trim() || 'Operasional',
        position: body?.position?.trim() || 'Staf',
        isRegisteredOnWa: body?.isRegisteredOnWa ?? true,
        enabled: body?.enabled ?? true,
        note: noteVal ?? null,
      },
      update: {
        name,
        ...(body?.nik !== undefined ? { nik: body.nik?.trim() || null } : {}),
        ...(body?.department !== undefined ? { department: body.department?.trim() || 'Operasional' } : {}),
        ...(body?.position !== undefined ? { position: body.position?.trim() || 'Staf' } : {}),
        ...(body?.isRegisteredOnWa !== undefined ? { isRegisteredOnWa: Boolean(body.isRegisteredOnWa) } : {}),
        ...(body?.enabled !== undefined ? { enabled: Boolean(body.enabled) } : {}),
        ...(noteVal !== undefined ? { note: noteVal } : {}),
      },
    });

    this.logger.log(
      `[HrisWhitelist] Upsert kontak tenant=${tenantId} phone=${saved.phone} nik=${saved.nik || '-'} enabled=${saved.enabled}`,
    );
    return this.toDto(saved);
  }

  async syncFromHris(tenantId: string | null): Promise<WhitelistListResponse & { syncedCount: number }> {
    if (!tenantId) {
      throw new BadRequestException('Tenant ID tidak ditemukan.');
    }

    const startedAt = Date.now();
    const firstRes = await this.hrisService.getEmployeesList(tenantId);
    if (firstRes?.success === false) {
      throw new BadRequestException(
        firstRes.message || 'Gagal mengambil daftar karyawan dari server HRIS.',
      );
    }

    const employees: any[] = [];
    const extractList = (res: any) => {
      const raw = res?.data?.data || res?.data || [];
      if (Array.isArray(raw)) employees.push(...raw);
    };
    extractList(firstRes);

    const lastPage = Math.min(Math.max(Number(firstRes?.pagination?.last_page || 1), 1), 100);
    const perPage = Number(firstRes?.pagination?.per_page || 0) || undefined;
    for (let page = 2; page <= lastPage; page++) {
      const pageRes = await this.hrisService.getEmployeesList(tenantId, page, perPage);
      if (pageRes?.success === false) {
        throw new BadRequestException(
          pageRes.message || `Gagal mengambil daftar karyawan halaman ${page} dari server HRIS.`,
        );
      }
      extractList(pageRes);
    }

    let syncedCount = 0;
    const seenPhones = new Set<string>();
    const activePhones: string[] = [];
    for (const emp of employees) {
      const phone = this.normalizePhone(emp?.phone || emp?.no_hp || '');
      const name = String(emp?.name || emp?.nama_karyawan || '').trim();
      if (!phone || phone.length < 9 || phone.length > 20 || !name) continue;
      if (seenPhones.has(phone)) {
        this.logger.warn(
          `[HrisWhitelist] Nomor HP duplikat di daftar HRIS tenant=${tenantId} phone=${phone} nik=${emp?.nik || '-'}`,
        );
      }
      seenPhones.add(phone);

      const nik = emp?.nik ? String(emp.nik).trim() : null;
      const department = String(emp?.department || emp?.departemen || 'Operasional').trim();
      const position = String(emp?.position || emp?.jabatan || 'Staf').trim();

      await this.prisma.hrisAssistantContact.upsert({
        where: { tenantId_phone: { tenantId, phone } },
        create: {
          tenantId,
          phone,
          name,
          nik,
          department,
          position,
          isRegisteredOnWa: true,
          enabled: true,
        },
        update: {
          name,
          nik,
          department,
          position,
        },
      });
      activePhones.push(phone);
      syncedCount++;
    }

    // ponytail: karyawan yang sudah keluar (tidak lagi muncul di daftar aktif HRIS) wajib dinonaktifkan
    // di sini juga -- kalau tidak, nomor WA-nya tetap bisa pakai Asisten HRD (lihat data pribadinya
    // sendiri, atau data perusahaan kalau sempat berperan HR/manajer) selamanya setelah resign.
    // SECURITY/SAFETY: kalau HRIS balas daftar KOSONG (kemungkinan glitch upstream, bukan benar-benar
    // nol karyawan), jangan nonaktifkan semua whitelist tenant ini sekaligus.
    const deactivated =
      activePhones.length > 0
        ? await this.prisma.hrisAssistantContact.updateMany({
            where: { tenantId, enabled: true, phone: { notIn: activePhones } },
            data: { enabled: false },
          })
        : { count: 0 };

    this.logger.log(
      `[HrisWhitelist] Sync HRIS tenant=${tenantId} hrisOk=${firstRes?.success !== false} pages=${lastPage} fetched=${employees.length} synced=${syncedCount} deactivated=${deactivated.count} (${Date.now() - startedAt}ms)`,
    );
    const listData = await this.list(tenantId);
    return { ...listData, syncedCount };
  }

  async toggle(
    tenantId: string | null,
    id: string,
    enabled?: boolean,
    note?: string,
  ): Promise<WhitelistItemDto> {
    if (!tenantId) {
      throw new BadRequestException('Tenant ID tidak ditemukan.');
    }
    const existing = await this.prisma.hrisAssistantContact.findFirst({
      where: { id, tenantId },
    });
    if (!existing) {
      throw new NotFoundException('Kontak whitelist tidak ditemukan.');
    }

    const data: Record<string, any> = {};
    if (enabled !== undefined) {
      data.enabled = Boolean(enabled);
    } else if (note === undefined) {
      data.enabled = !existing.enabled;
    }
    if (note !== undefined) {
      data.note = note.trim() || null;
    }

    const updated = await this.prisma.hrisAssistantContact.update({
      where: { id: existing.id },
      data,
    });
    this.logger.log(
      `[HrisWhitelist] Toggle kontak tenant=${tenantId} phone=${updated.phone} enabled=${updated.enabled}`,
    );
    return this.toDto(updated);
  }

  async remove(tenantId: string | null, id: string): Promise<{ deleted: true; id: string }> {
    if (!tenantId) {
      throw new BadRequestException('Tenant ID tidak ditemukan.');
    }
    const existing = await this.prisma.hrisAssistantContact.findFirst({
      where: { id, tenantId },
    });
    if (!existing) {
      throw new NotFoundException('Kontak whitelist tidak ditemukan.');
    }

    await this.prisma.hrisAssistantContact.delete({ where: { id: existing.id } });
    this.logger.log(`[HrisWhitelist] Hapus kontak tenant=${tenantId} phone=${existing.phone}`);
    return { deleted: true, id: existing.id };
  }
}
