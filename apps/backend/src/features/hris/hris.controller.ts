import { BadGatewayException, BadRequestException, Body, Controller, Delete, ForbiddenException, Get, Header, InternalServerErrorException, Optional, Param, Patch, Post, Query, Req, Sse, UseGuards } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { EMPTY, Observable } from 'rxjs';
import { PrismaService } from '../../core/prisma/prisma.service';
import { WahaService } from '../../modules/waha/waha.service';
import { HrisService } from './hris.service';
import { HrisAssistantService } from './hris-assistant.service';
import { HrisWhitelistService, normalizeAssistantPhone } from './hris-whitelist.service';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';

/** Staf tenant (dikelola lewat halaman HRIS di dashboard chatbot) yang boleh memakai integrasi ini. */
const HRIS_STAFF_ROLES = ['superadmin', 'manager', 'administrator'];

// Proxy ke instance presensi-app milik tenant yang sedang login (resolusi per-tenant lewat SSO
// Console, lihat HrisService.resolveTenantConfig) -- bukan config global, supaya tenant lain tidak
// bisa melihat data karyawan/gaji/cuti tenant ini.
@UseGuards(JwtAuthGuard)
@Controller('api/v1/hris')
export class HrisController {
  constructor(
    private readonly hrisService: HrisService,
    @Optional() private readonly hrisAssistant?: HrisAssistantService,
    @Optional() private readonly hrisWhitelist?: HrisWhitelistService,
    @Optional() private readonly prisma?: PrismaService,
    @Optional() private readonly moduleRef?: ModuleRef,
  ) {}

  private requireStaff(req: any): string | null {
    const user = req?.user;
    if (user?.hasSubscription === false) {
      throw new ForbiddenException(
        'Langganan aktif diperlukan untuk mengakses fitur Asisten HRIS.',
      );
    }
    const roles: string[] = user?.roles ?? (user?.role ? [user.role] : []);
    const isStaff = roles.some((r) => HRIS_STAFF_ROLES.includes(r?.toLowerCase()));
    if (!isStaff) {
      throw new ForbiddenException(
        'Akses ditolak: integrasi HRIS hanya untuk manager/administrator perusahaan ini.',
      );
    }
    const isSuper = roles.some((r) => r?.toLowerCase() === 'superadmin');
    if (!isSuper && !user?.tenantId) {
      throw new ForbiddenException(
        'Akses ditolak: Akun Anda belum terhubung ke perusahaan/tenant manapun.',
      );
    }
    return user?.tenantId ?? null;
  }

  private ensureSuperadmin(req: any) {
    const user = req?.user;
    const roles: string[] = user?.roles ?? (user?.role ? [user.role] : []);
    const isSuper = roles.some((r) => r?.toLowerCase() === 'superadmin');
    if (!isSuper) {
      throw new ForbiddenException('Akses ditolak: hanya untuk Superadmin.');
    }
  }

  @Get('health')
  async health(@Req() req: any) {
    const tenantId = this.requireStaff(req);
    return this.hrisService.getHealth(tenantId);
  }

  @Get('karyawan/list')
  async getEmployeesList(@Req() req: any) {
    const tenantId = this.requireStaff(req);
    return this.hrisService.getEmployeesList(tenantId);
  }

  @Get('karyawan/lookup')
  async lookup(
    @Req() req: any,
    @Query('phone') phone?: string,
    @Query('nik') nik?: string,
  ) {
    const tenantId = this.requireStaff(req);
    return this.hrisService.lookupKaryawan(tenantId, phone, nik);
  }

  @Get('karyawan/:nik/cuti')
  async getCuti(@Req() req: any, @Param('nik') nik: string) {
    const tenantId = this.requireStaff(req);
    return this.hrisService.getCutiBalance(tenantId, nik);
  }

  @Get('karyawan/:nik/presensi')
  async getPresensi(@Req() req: any, @Param('nik') nik: string) {
    const tenantId = this.requireStaff(req);
    return this.hrisService.getPresensiSummary(tenantId, nik);
  }

  @Get('karyawan/:nik/slip-gaji')
  async getSlipGaji(@Req() req: any, @Param('nik') nik: string) {
    const tenantId = this.requireStaff(req);
    return this.hrisService.getSlipGaji(tenantId, nik);
  }

  @Get('attendance/daily')
  async getDailyAttendance(@Req() req: any, @Query('date') date?: string) {
    const tenantId = this.requireStaff(req);
    return this.hrisService.getDailyAttendance(tenantId, date);
  }

  @Get('requests/pending')
  async getPendingRequests(@Req() req: any) {
    const tenantId = this.requireStaff(req);
    return this.hrisService.getPendingRequests(tenantId);
  }

  // Log audit platform ZAF lintas tenant -- tetap superadmin-only, berbeda dari data HRIS di atas.
  @Get('audit-logs')
  async getAuditLogs(@Req() req: any) {
    this.ensureSuperadmin(req);
    return this.hrisService.getRecentAuditLogs();
  }

  @Get('employees/summary')
  async getEmployeesSummary(@Req() req: any) {
    const tenantId = this.requireStaff(req);
    return this.hrisService.getEmployeesSummary(tenantId);
  }

  @Sse('assistant/stream')
  @Header('X-Accel-Buffering', 'no')
  @Header('Cache-Control', 'no-cache, no-transform')
  assistantStream(@Req() req: any, @Query('phone') phone?: string): Observable<MessageEvent> {
    const tenantId = this.requireStaff(req);
    if (!this.hrisAssistant) {
      return EMPTY;
    }
    return this.hrisAssistant.subscribeStream(tenantId, phone);
  }

  @Get('assistant/messages')
  async assistantMessages(
    @Req() req: any,
    @Query('phone') phone: string,
    @Query('take') take?: string,
  ) {
    const tenantId = this.requireStaff(req);
    if (!this.hrisAssistant || !phone) {
      return [];
    }
    return this.hrisAssistant.getMessages(tenantId, phone, Number(take) || 50);
  }

  @Post('assistant/chat')
  async assistantChat(
    @Req() req: any,
    @Body() body: { phone: string; text: string },
  ) {
    const tenantId = this.requireStaff(req);
    if (!this.hrisAssistant) {
      return { handled: false, reply: 'Layanan Asisten HRD tidak tersedia.' };
    }
    const phone = normalizeAssistantPhone(body?.phone || '');
    const text = String(body?.text || '').trim();
    if (!tenantId || !phone || !text) {
      throw new BadRequestException('Tenant, nomor tujuan, dan teks pesan wajib diisi.');
    }
    await (this.prisma as any)?.auditLog
      ?.create?.({
        data: {
          userId: req?.user?.sub || null,
          action: 'ASSISTANT_ADMIN_CHAT',
          module: 'HRIS_ASSISTANT',
          endpoint: 'POST /api/v1/hris/assistant/chat',
          status: 'SUCCESS',
          details: { tenantId, targetPhone: phone },
        },
      })
      ?.catch?.(() => {});
    return this.hrisAssistant.handleMessage(
      tenantId,
      phone,
      text,
      'dashboard',
    );
  }

  /** Kirim pesan manual dari Dashboard langsung ke WhatsApp karyawan via sesi asisten-* */
  @Post('assistant/send')
  async assistantSend(
    @Req() req: any,
    @Body() body: { phone: string; text: string },
  ) {
    const tenantId = this.requireStaff(req);
    const text = String(body?.text || '').trim();
    const rawPhone = String(body?.phone || '').trim();
    if (!tenantId || !rawPhone || !text) {
      throw new BadRequestException('Nomor tujuan dan teks pesan wajib diisi.');
    }
    const cleanPhone = normalizeAssistantPhone(rawPhone);
    if (!cleanPhone || cleanPhone.length < 9 || cleanPhone.length > 20) {
      throw new BadRequestException('Format nomor tujuan tidak valid (9-20 digit).');
    }
    if (this.prisma?.hrisAssistantContact) {
      const candidates = [
        cleanPhone,
        cleanPhone.startsWith('62') ? '0' + cleanPhone.slice(2) : cleanPhone,
      ];
      const whitelisted = await this.prisma.hrisAssistantContact.findFirst({
        where: { tenantId, phone: { in: candidates }, enabled: true },
        select: { id: true },
      });
      if (!whitelisted) {
        throw new ForbiddenException(
          'Nomor tujuan belum terdaftar atau dinonaktifkan di whitelist Asisten.',
        );
      }
    }
    const session = this.prisma
      ? await this.prisma.whatsappInstance.findFirst({
          where: {
            tenantId,
            instanceName: { startsWith: 'asisten-' },
          },
        })
      : null;

    if (!session) {
      throw new BadRequestException(
        'Sesi WhatsApp Asisten belum terhubung. Scan QR Asisten di Pengaturan terlebih dahulu.',
      );
    }

    const wahaService = this.moduleRef?.get(WahaService, { strict: false });
    if (!wahaService) {
      throw new BadRequestException('Layanan WAHA tidak tersedia.');
    }

    const liveSession =
      typeof wahaService.getLiveStatus === 'function'
        ? await wahaService.getLiveStatus(session.instanceName)
        : await wahaService.getSession(session.instanceName);
    if (String(liveSession?.status || '').toUpperCase() !== 'WORKING') {
      throw new BadGatewayException(
        'Sesi WhatsApp Asisten sedang Offline. Hubungkan ulang di Pengaturan sebelum mengirim pesan.',
      );
    }

    let sendRes: any;
    try {
      sendRes = await wahaService.sendText(
        session.instanceName,
        `${cleanPhone}@c.us`,
        text,
      );
    } catch {
      throw new BadGatewayException(
        'Gagal mengirim pesan ke WhatsApp melalui WAHA. Pastikan sesi Asisten terhubung.',
      );
    }
    if (sendRes?.devGuarded) {
      throw new BadGatewayException(
        'Pengiriman diblokir oleh WAHA_DEV_TEST_PHONE (mode simulasi dev, pesan tidak dikirim ke WhatsApp).',
      );
    }
    if (!this.hrisAssistant) {
      return {
        sent: true,
        sentViaWaha: true,
        statusPersisted: false,
        phone: cleanPhone,
        content: text,
      };
    }

    const saved = await this.hrisAssistant.recordAdminMessage(
      tenantId,
      cleanPhone,
      text,
    );
    if (!saved.statusPersisted) {
      throw new InternalServerErrorException({
        message:
          'Pesan sudah terkirim ke WhatsApp, tetapi gagal menyimpan riwayat ke database. Jangan kirim ulang sebelum memeriksa WhatsApp/riwayat.',
        sentViaWaha: true,
        statusPersisted: false,
        phone: saved.phone,
      });
    }

    return {
      sent: true,
      sentViaWaha: true,
      ...saved,
      statusPersisted: true,
    };
  }

  // --- Whitelist Nomor WA Asisten HR & Finance (per-tenant) ---

  @Get('whitelist')
  async listWhitelist(@Req() req: any) {
    const tenantId = this.requireStaff(req);
    if (!this.hrisWhitelist) {
      return { items: [], summary: { total: 0, activeCount: 0, waVerifiedCount: 0, departmentsCount: 0 } };
    }
    return this.hrisWhitelist.list(tenantId);
  }

  @Post('whitelist')
  async addWhitelist(
    @Req() req: any,
    @Body()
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
  ) {
    const tenantId = this.requireStaff(req);
    if (!this.hrisWhitelist) {
      throw new ForbiddenException('Layanan whitelist tidak tersedia.');
    }
    return this.hrisWhitelist.add(tenantId, body);
  }

  @Post('whitelist/sync')
  async syncWhitelist(@Req() req: any) {
    const tenantId = this.requireStaff(req);
    if (!this.hrisWhitelist) {
      throw new ForbiddenException('Layanan whitelist tidak tersedia.');
    }
    return this.hrisWhitelist.syncFromHris(tenantId);
  }

  @Patch('whitelist/:id')
  async toggleWhitelist(
    @Req() req: any,
    @Param('id') id: string,
    @Body() body: { enabled?: boolean; note?: string },
  ) {
    const tenantId = this.requireStaff(req);
    if (!this.hrisWhitelist) {
      throw new ForbiddenException('Layanan whitelist tidak tersedia.');
    }
    return this.hrisWhitelist.toggle(tenantId, id, body?.enabled, body?.note);
  }

  @Delete('whitelist/:id')
  async deleteWhitelist(@Req() req: any, @Param('id') id: string) {
    const tenantId = this.requireStaff(req);
    if (!this.hrisWhitelist) {
      throw new ForbiddenException('Layanan whitelist tidak tersedia.');
    }
    return this.hrisWhitelist.remove(tenantId, id);
  }
}
