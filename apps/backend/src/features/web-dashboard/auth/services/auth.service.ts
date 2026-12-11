import {
  Injectable,
  Logger,
  UnauthorizedException,
  BadRequestException,
  ForbiddenException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../../../core/prisma/prisma.service';
import { AuthSource, Tenant, User } from '@prisma/client';
import { ConsoleEntitlementService } from '../../../../core/omnichannel/console-entitlement.service';
import { isTrialExpired } from '../../tenant/tenant.service';
import { defaultEnabledMenus } from '../../tenant/tenant-menus';
import { LoginDto } from '../dto/login.dto';
import { RegisterDto } from '../dto/register.dto';
import * as bcrypt from 'bcrypt';
import * as crypto from 'crypto';
import axios from 'axios';

type UserWithTenant = User & { tenant: Tenant | null };

/** Bentuk respons POST /api/integration/v1/sso/verify di ZAF Console (source of truth). */
interface ConsoleSsoVerifyResult {
  valid: boolean;
  entitled: boolean;
  accountExists?: boolean;
  customerId: string | null;
  customerName: string | null;
  chatbotTenantId: string | null;
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
    @Optional() private readonly consoleEntitlement?: ConsoleEntitlementService,
  ) {}

  //Fungsi Login Utama: LOCAL_BYPASS otoritatif lokal; lainnya diverifikasi Console sebagai source of truth
  async login(dto: LoginDto, ipAddress: string, userAgent: string) {
    const email = (dto.email || '').trim().toLowerCase();

    let existingUser: UserWithTenant | null = null;
    let userLookupError: unknown = null;
    try {
      existingUser = await this.prisma.user.findUnique({
        where: { email },
        include: { tenant: true },
      });
    } catch (err: any) {
      // Gagal-aman: kalau skema DB belum tersinkron, jangan langsung 500 sebelum Console check
      userLookupError = err;
      this.logger.error(`[AuthService] Lookup user gagal: ${err?.message || err}`);
    }

    // LOCAL_BYPASS adalah pengecualian eksplisit yang otoritatif di DB chatbot:
    // cek lokal sebelum verifyWithConsole tanpa memanggil Console atau upsert user.
    if (
      !userLookupError &&
      existingUser &&
      this.resolveAuthSource(existingUser) === AuthSource.LOCAL_BYPASS
    ) {
      return this.authenticateLocalBypass(
        existingUser,
        email,
        dto.passwordPlain,
        ipAddress,
        userAgent,
      );
    }

    const consoleResult = await this.verifyWithConsole(
      email,
      dto.passwordPlain,
      ipAddress,
    );

    const hasConsoleAccount = consoleResult?.valid === true;
    const isEntitled = hasConsoleAccount && consoleResult?.entitled === true;

    if (!hasConsoleAccount) {
      const fallbackSession = userLookupError
        ? null
        : await this.tryLocalPasswordFallback(
            existingUser,
            dto.passwordPlain,
            consoleResult,
            ipAddress,
            userAgent,
          );
      if (fallbackSession) return fallbackSession;

      // Console: kredensial salah atau tidak terjangkau dan tidak cocok lokal
      await this.recordLoginFailure(
        email,
        ipAddress,
        userAgent,
        'Kredensial tidak valid di ZAF Console maupun database lokal',
      );
      throw new UnauthorizedException('Alamat email atau password keliru.');
    }

    if (userLookupError) {
      throw userLookupError;
    }

    if (!consoleResult.customerId) {
      throw new ForbiddenException(
        'Data pelanggan ZAF Console tidak lengkap untuk menautkan tenant.',
      );
    }
    const customerId = consoleResult.customerId;

    // Anti-hijack: existingUser sudah di-resolve SEBELUM membuat efek samping apapun (auto-provisioning tenant
    // baru + lapor ke Console) -- supaya percobaan yang akhirnya ditolak tidak sempat mengubah state
    // Console/chatbot sama sekali.

    if (
      existingUser &&
      (existingUser.isActive === false || Boolean(existingUser.deletedAt))
    ) {
      throw new UnauthorizedException(
        'Akun Anda sedang dinonaktifkan. Hubungi administrator.',
      );
    }

    let tenantId = consoleResult.chatbotTenantId;
    if (!tenantId) {
      const sameConsoleCustomer =
        existingUser?.tenant?.consoleCustomerId === customerId;

      if (existingUser && !sameConsoleCustomer) {
        // Console belum pernah menautkan customer ini KE tenant chatbot apapun, TAPI email ini
        // sudah dipakai user lokal (tenant lain, atau tenant lama pra-SSO) -- auto-provisioning
        // tenant baru di sini pasti akan bertentangan dengan tenant yang sudah ada. Staf harus
        // menautkan manual lewat Console (linkTenant) ke tenant yang benar; jangan pernah membuat
        // tenant baru lalu melaporkannya ke Console di sini, baru menolak login setelahnya.
        await this.prisma.auditLog.create({
          data: {
            action: 'AUTH_LOGIN_FAILED',
            module: 'AUTHENTICATION',
            endpoint: 'POST /auth/login',
            ipAddress,
            userAgent,
            status: 'FAILED',
            details: {
              emailAttempt: email,
              reason: 'Email sudah dipakai user lokal di tenant lain; perlu tautan manual staf',
            },
          },
        });
        throw new UnauthorizedException('Email ini sudah dipakai akun chatbot lain. Hubungi tim ZAF.');
      }
      // Ala Google: begitu Console bilang entitled (atau sudah punya tenant untuk customerId yang sama
      // saat mode preview unsubscribed), pakai/buat tenant untuk customerId ini.
      if (sameConsoleCustomer && existingUser?.tenantId) {
        tenantId = existingUser.tenantId;
        if (isEntitled) {
          await this.notifyConsoleTenantLinked(
            customerId,
            tenantId,
          ).catch((err) => {
            this.logger.warn(
              `[SSO] notifyConsoleTenantLinked gagal customerId=${customerId} tenantId=${tenantId}: ${err?.code || err?.message || err}`,
            );
            return null;
          });
        }
      } else {
        tenantId = await this.autoProvisionTenant(
          customerId,
          consoleResult.customerName,
        );
      }
    }

    const tenant = await this.prisma.tenant.findUnique({ where: { id: tenantId } });
    if (!tenant) {
      throw new ForbiddenException(
        'Tenant chatbot untuk pelanggan ini belum disiapkan. Hubungi administrator.',
      );
    }

    // Anti-hijack (jalur chatbotTenantId sudah tertaut): email ini tidak boleh dipakai user lokal
    // di tenant LAIN dari yang ditautkan Console -- jangan pernah dipindah diam-diam.
    if (existingUser && existingUser.tenantId !== tenantId) {
      throw new UnauthorizedException('Email ini sudah dipakai akun chatbot lain. Hubungi tim ZAF.');
    }

    if (tenant.consoleCustomerId && tenant.consoleCustomerId !== customerId) {
      throw new ForbiddenException(
        'Tenant Chatbot sudah tertaut ke pelanggan Console lain.',
      );
    }
    if (!tenant.consoleCustomerId) {
      const linked = await this.prisma.tenant.updateMany({
        where: { id: tenant.id, consoleCustomerId: null },
        data: { consoleCustomerId: customerId },
      });
      if (linked.count !== 1) {
        const currentTenant = await this.prisma.tenant.findUnique({
          where: { id: tenant.id },
        });
        if (!currentTenant || currentTenant.consoleCustomerId !== customerId) {
          throw new ForbiddenException(
            'Tenant Chatbot berubah atau sudah tertaut ke pelanggan Console lain.',
          );
        }
      }
    }

    const user = await this.prisma.user.upsert({
      where: { email },
      update: {
        tenantId,
        password: '',
        authSource: AuthSource.CONSOLE,
      },
      create: {
        email,
        name: email.split('@')[0],
        password: '', // ponytail: password tidak disimpan, verifikasi via Console saja
        authSource: AuthSource.CONSOLE,
        role: 'manager',
        tenantId,
      },
      include: { tenant: true },
    });

    // ponytail: validasi kedaluwarsa akun trial 14 hari (paket berbayar/developer bebas dari blokir trial)
    if (user.role !== 'superadmin' && user.tenant && isTrialExpired(user.tenant.metadata)) {
      throw new ForbiddenException(
        'Masa trial 14 hari akun Anda telah berakhir. Silakan hubungi tim kami untuk memperpanjang atau upgrade ke paket berbayar.',
      );
    }

    return this.issueSession(user, ipAddress, userAgent, 'POST /auth/login', isEntitled);
  }

  /** Tentukan authSource efektif (fallback aman jika field belum terisi di fixture lama). */
  private resolveAuthSource(user: {
    authSource?: AuthSource | string | null;
    password?: string | null;
  }): AuthSource {
    if (
      user.authSource === AuthSource.CONSOLE ||
      user.authSource === AuthSource.LOCAL_BYPASS ||
      user.authSource === AuthSource.LEGACY_LOCAL
    ) {
      return user.authSource;
    }
    return user.password ? AuthSource.LEGACY_LOCAL : AuthSource.CONSOLE;
  }

  private async recordLoginFailure(
    emailAttempt: string,
    ipAddress: string,
    userAgent: string,
    reason: string,
  ) {
    await this.prisma.auditLog.create({
      data: {
        action: 'AUTH_LOGIN_FAILED',
        module: 'AUTHENTICATION',
        endpoint: 'POST /auth/login',
        ipAddress,
        userAgent,
        status: 'FAILED',
        details: {
          emailAttempt,
          reason,
        },
      },
    });
  }

  /**
   * Autentikasi lokal otoritatif untuk akun LOCAL_BYPASS (tanpa memanggil Console atau upsert user).
   */
  private async authenticateLocalBypass(
    localUser: UserWithTenant,
    email: string,
    passwordPlain: string,
    ipAddress: string,
    userAgent: string,
  ) {
    if (localUser.isActive === false || Boolean(localUser.deletedAt)) {
      await this.recordLoginFailure(
        email,
        ipAddress,
        userAgent,
        'Akun LOCAL_BYPASS dinonaktifkan atau dihapus',
      );
      throw new UnauthorizedException(
        'Akun Anda sedang dinonaktifkan. Hubungi administrator.',
      );
    }

    if (!localUser.password || !(await bcrypt.compare(passwordPlain, localUser.password))) {
      await this.recordLoginFailure(
        email,
        ipAddress,
        userAgent,
        'Password lokal LOCAL_BYPASS keliru',
      );
      throw new UnauthorizedException('Alamat email atau password keliru.');
    }

    if (localUser.role !== 'superadmin' && localUser.tenant && isTrialExpired(localUser.tenant.metadata)) {
      throw new ForbiddenException(
        'Masa trial 14 hari akun Anda telah berakhir. Silakan hubungi tim kami untuk memperpanjang atau upgrade ke paket berbayar.',
      );
    }

    return this.issueSession(localUser, ipAddress, userAgent, 'POST /auth/login', true);
  }

  /**
   * Fallback lokal khusus akun LEGACY_LOCAL saat Console eksplisit mengembalikan accountExists=false.
   * Akun CONSOLE tidak pernah memakai fallback lokal. Tidak pernah mengubah state user/tenant.
   */
  private async tryLocalPasswordFallback(
    localUser: UserWithTenant | null,
    passwordPlain: string,
    consoleResult: ConsoleSsoVerifyResult | null,
    ipAddress: string,
    userAgent: string,
  ) {
    if (!localUser || localUser.isActive === false || localUser.deletedAt) {
      return null;
    }

    const authSource = this.resolveAuthSource(localUser);
    if (authSource !== AuthSource.LEGACY_LOCAL || !localUser.password) {
      return null;
    }

    if (consoleResult === null || consoleResult.accountExists !== false) {
      return null;
    }

    const matches = await bcrypt.compare(passwordPlain, localUser.password);
    if (!matches) return null;

    if (localUser.role !== 'superadmin' && localUser.tenant && isTrialExpired(localUser.tenant.metadata)) {
      throw new ForbiddenException(
        'Masa trial 14 hari akun Anda telah berakhir. Silakan hubungi tim kami untuk memperpanjang atau upgrade ke paket berbayar.',
      );
    }

    return this.issueSession(localUser, ipAddress, userAgent, 'POST /auth/login', true);
  }

  // Verifikasi kredensial ke Console: source of truth untuk semua login. Null = fitur federasi
  // mati (CONSOLE_SSO_KEY belum diset) atau Console tidak terjangkau -- tidak ada fallback lokal.
  private async verifyWithConsole(
    email: string,
    passwordPlain: string,
    ipAddress: string,
  ): Promise<ConsoleSsoVerifyResult | null> {
    const ssoKey = this.configService.get<string>('CONSOLE_SSO_KEY');
    if (!ssoKey) return null;

    const consoleApiUrl =
      this.configService.get<string>('CONSOLE_API_URL') ||
      'http://localhost:17342';

    const startedAt = Date.now();
    try {
      const res = await axios.post<ConsoleSsoVerifyResult>(
        `${consoleApiUrl}/api/integration/v1/sso/verify`,
        { email, password: passwordPlain },
        {
          timeout: 3000,
          headers: { Authorization: `Bearer ${ssoKey}`, 'X-Forwarded-For': ipAddress },
        },
      );
      if (!res?.data || typeof res.data !== 'object') {
        this.logger.warn(
          `[SSO] verifyWithConsole mengembalikan payload tidak valid (${consoleApiUrl}) (${Date.now() - startedAt}ms)`,
        );
        return null;
      }
      this.logger.log(
        `[SSO] verifyWithConsole OK (${consoleApiUrl}) valid=${res.data?.valid} entitled=${res.data?.entitled} accountExists=${res.data?.accountExists ?? 'missing'} customerId=${res.data?.customerId ?? 'null'} chatbotTenantId=${res.data?.chatbotTenantId ?? 'null'} (${Date.now() - startedAt}ms)`,
      );
      return res.data;
    } catch (error: any) {
      const status = error?.response?.status;
      const code = error?.code || error?.message || 'UNKNOWN';
      this.logger.warn(
        `[SSO] verifyWithConsole gagal (${consoleApiUrl}): status=${status ?? 'none'} err=${code} (${Date.now() - startedAt}ms)`,
      );
      return null;
    }
  }

  /**
   * Auto-provisioning ala Google: produk lain (Chatbot) membuat "ruang" sendiri begitu identitas
   * dikenal + entitled, tanpa staf harus menautkan manual. Idempotent lewat consoleCustomerId --
   * kalau tenant sudah pernah dibuat (mis. laporan ke Console sebelumnya gagal karena network),
   * dipakai ulang, bukan dibuat dobel.
   */
  private async autoProvisionTenant(
    customerId: string,
    customerName: string | null,
  ): Promise<string> {
    if (!customerId) {
      throw new ForbiddenException(
        'Data pelanggan ZAF Console tidak lengkap untuk provisioning tenant.',
      );
    }
    let tenant = await this.prisma.tenant.findUnique({
      where: { consoleCustomerId: customerId },
    });
    const created = !tenant;
    if (!tenant) {
      try {
        tenant = await this.prisma.tenant.create({
          data: {
            name: customerName || 'Toko Baru',
            consoleCustomerId: customerId,
            metadata: { enabledMenus: defaultEnabledMenus() },
          },
        });
      } catch (err: any) {
        if (err?.code === 'P2002') {
          tenant = await this.prisma.tenant.findUnique({
            where: { consoleCustomerId: customerId },
          });
        } else {
          throw err;
        }
      }
    }
    if (!tenant?.id) {
      throw new ForbiddenException(
        'Gagal menyiapkan tenant untuk pelanggan ini.',
      );
    }
    this.logger.log(
      `[SSO] autoProvisionTenant customerId=${customerId} tenantId=${tenant.id} created=${created}`,
    );
    // Lapor ke Console supaya login berikutnya langsung dapat chatbotTenantId (tanpa auto-provision
    // ulang). Gagal lapor tidak boleh membatalkan login yang sudah berhasil -- percobaan berikutnya
    // akan retry otomatis lewat idempotency di atas.
    await this.notifyConsoleTenantLinked(customerId, tenant.id).catch((err) => {
      this.logger.warn(
        `[SSO] notifyConsoleTenantLinked gagal customerId=${customerId} tenantId=${tenant.id}: ${err?.code || err?.message || err}`,
      );
      return null;
    });
    return tenant.id;
  }

  /** Dikabarkan ke Console setiap kali tenant baru dibuat (idempotent di sisi Console). */
  private async notifyConsoleTenantLinked(customerId: string, tenantId: string): Promise<void> {
    const ssoKey = this.configService.get<string>('CONSOLE_SSO_KEY');
    if (!ssoKey) return;
    const consoleApiUrl =
      this.configService.get<string>('CONSOLE_API_URL') || 'http://localhost:17342';
    await axios.post(
      `${consoleApiUrl}/api/integration/v1/sso/link-tenant`,
      { customerId, chatbotTenantId: tenantId },
      { timeout: 3000, headers: { Authorization: `Bearer ${ssoKey}` } },
    );
  }


  /** Terbitkan pasangan token + simpan refresh token + catat audit log sukses (dipakai login & SSO). */
  private async issueSession(
    user: { id: string; email: string; name: string | null; role: string; tenantId: string | null },
    ipAddress: string,
    userAgent: string,
    endpoint: string,
    hasSubscription: boolean = true,
  ) {
    const userRolesArray = [user.role];
    const jwtPayload = {
      sub: user.id,
      email: user.email,
      roles: userRolesArray,
      tenantId: user.tenantId,
      hasSubscription,
    };

    const accessToken = await this.jwtService.signAsync(jwtPayload, {
      secret: this.configService.get<string>('JWT_ACCESS_SECRET'),
      expiresIn: (this.configService.get<string>('JWT_ACCESS_EXPIRES') ||
        '15m') as any,
    });

    const refreshTokenPlain = await this.jwtService.signAsync(
      { jti: crypto.randomUUID(), sub: user.id, hasSubscription },
      {
        secret: this.configService.get<string>('JWT_REFRESH_SECRET'),
        expiresIn: (this.configService.get<string>('JWT_REFRESH_EXPIRES') ||
          '30d') as any,
      },
    );

    const hashedRefreshToken = await bcrypt.hash(refreshTokenPlain, 10);

    await this.prisma.refreshToken.create({
      data: {
        userId: user.id,
        tokenHash: hashedRefreshToken,
        expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      },
    });

    await this.prisma.auditLog.create({
      data: {
        userId: user.id,
        action: 'AUTH_LOGIN_SUCCESS',
        module: 'AUTHENTICATION',
        endpoint,
        ipAddress,
        userAgent,
        status: 'SUCCESS',
      },
    });

    return {
      accessToken,
      refreshToken: refreshTokenPlain,
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        roles: userRolesArray,
        division: null,
        tenantId: user.tenantId,
        hasSubscription,
      },
    };
  }

  // Fungsi Pendaftaran (Dev)
  async register(dto: RegisterDto, ipAddress: string, userAgent: string) {
    const email = (dto.email || '').trim().toLowerCase();
    const existingUser = await this.prisma.user.findUnique({
      where: { email },
    });
    if (existingUser) {
      throw new BadRequestException('Email sudah terdaftar.');
    }

    const hashedPassword = await bcrypt.hash(dto.passwordPlain, 10);

    // ponytail: atomic transaction untuk pembuatan tenant & user awal
    const { tenant, user } = await this.prisma.$transaction(async (tx) => {
      const newTenant = await tx.tenant.create({
        data: {
          name: dto.name ? `Toko ${dto.name}` : 'Toko Baru',
          phone: dto.phone,
        },
      });

      const newUser = await tx.user.create({
        data: {
          email,
          name: dto.name,
          password: hashedPassword,
          authSource: AuthSource.LEGACY_LOCAL,
          role: 'manager',
          tenantId: newTenant.id,
        },
      });

      return { tenant: newTenant, user: newUser };
    });

    const userRolesArray = [user.role];
    const jwtPayload = {
      sub: user.id,
      email: user.email,
      roles: userRolesArray,
      tenantId: user.tenantId,
      hasSubscription: true,
    };

    const accessToken = await this.jwtService.signAsync(jwtPayload, {
      secret: this.configService.get<string>('JWT_ACCESS_SECRET'),
      expiresIn: (this.configService.get<string>('JWT_ACCESS_EXPIRES') ||
        '15m') as any,
    });

    const refreshTokenPlain = await this.jwtService.signAsync(
      { jti: crypto.randomUUID(), sub: user.id, hasSubscription: true },
      {
        secret: this.configService.get<string>('JWT_REFRESH_SECRET'),
        expiresIn: (this.configService.get<string>('JWT_REFRESH_EXPIRES') ||
          '30d') as any,
      },
    );

    const hashedRefreshToken = await bcrypt.hash(refreshTokenPlain, 10);

    await this.prisma.refreshToken.create({
      data: {
        userId: user.id,
        tokenHash: hashedRefreshToken,
        expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      },
    });

    await this.prisma.auditLog.create({
      data: {
        userId: user.id,
        action: 'AUTH_REGISTER_SUCCESS',
        module: 'AUTHENTICATION',
        endpoint: 'POST /auth/register',
        ipAddress,
        userAgent,
        status: 'SUCCESS',
      },
    });

    return {
      accessToken,
      refreshToken: refreshTokenPlain,
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        roles: userRolesArray,
        division: null,
        tenantId: user.tenantId,
        hasSubscription: true,
      },
    };
  }

  /** Verifikasi tanda tangan + masa berlaku JWT refresh token sebelum lookup DB. */
  async verifyRefreshToken(
    refreshTokenPlain: string,
  ): Promise<{ sub: string }> {
    try {
      const payload = await this.jwtService.verifyAsync<any>(
        refreshTokenPlain,
        {
          secret: this.configService.get<string>('JWT_REFRESH_SECRET'),
        },
      );
      if (!payload?.sub) {
        throw new UnauthorizedException('Refresh token tidak valid.');
      }
      return {
        sub: String(payload.sub),
      };
    } catch {
      throw new UnauthorizedException('Refresh token tidak valid.');
    }
  }

  //Fungsi Rotasi Token (Refresh Tokens)
  async refreshTokens(
    userId: string,
    refreshTokenPlain: string,
  ) {
    // SECURITY: multi-login/multi-device berarti satu user bisa punya beberapa baris refresh token
    // sekaligus (satu per sesi). findFirst(orderBy createdAt desc) dulu cuma mengambil baris TERBARU,
    // jadi refresh dari sesi lain (device lain) selalu ditolak "Sesi tidak valid" walau tokennya sah.
    // Buang juga baris yang sudah lewat masa berlaku sambil di sini (bukan lookup tujuannya).
    await this.prisma.refreshToken
      .deleteMany({ where: { userId, expiresAt: { lt: new Date() } } })
      .catch(() => null);
    const candidates = await this.prisma.refreshToken.findMany({
      where: { userId, expiresAt: { gt: new Date() } },
      orderBy: { createdAt: 'desc' },
    });

    let refreshTokenRecord: (typeof candidates)[number] | undefined;
    for (const candidate of candidates) {
      if (await bcrypt.compare(refreshTokenPlain, candidate.tokenHash)) {
        refreshTokenRecord = candidate;
        break;
      }
    }

    if (!refreshTokenRecord) {
      throw new UnauthorizedException('Sesi tidak valid.');
    }

    //Ambil data user
    const user = await this.prisma.user.findUnique({
      where: { id: userId, deletedAt: null },
      include: { tenant: true },
    });

    if (!user || user.isActive === false) {
      throw new UnauthorizedException('Pengguna tidak ditemukan.');
    }

    if (user.role !== 'superadmin' && user.tenant && isTrialExpired(user.tenant.metadata)) {
      throw new ForbiddenException(
        'Masa trial 14 hari akun Anda telah berakhir. Silakan hubungi tim kami untuk memperpanjang atau upgrade ke paket berbayar.',
      );
    }

    const userRolesArray = [user.role];
    let hasSubscription = true;
    if (this.resolveAuthSource(user) === AuthSource.CONSOLE) {
      const customerId = user.tenant?.consoleCustomerId;
      if (!customerId) {
        throw new ServiceUnavailableException(
          'Akun Console belum memiliki tautan tenant yang dapat diverifikasi.',
        );
      }
      const accountActive = await this.consoleEntitlement?.chatbotAccountActive(
        customerId,
        user.email,
      );
      if (accountActive === null || accountActive === undefined) {
        throw new ServiceUnavailableException(
          'Status akun Console belum dapat diverifikasi. Coba lagi beberapa saat.',
        );
      }
      if (!accountActive) {
        await this.prisma.refreshToken.deleteMany({ where: { userId } });
        throw new UnauthorizedException('Akun Console Anda dinonaktifkan.');
      }
      const entitlement = await this.consoleEntitlement?.chatbotEntitlement(customerId);
      if (!entitlement) {
        throw new ServiceUnavailableException(
          'Status langganan belum dapat diverifikasi. Coba lagi beberapa saat.',
        );
      }
      hasSubscription = entitlement.allowed;
    }

    // Hapus token lama hanya setelah validasi user dan entitlement berhasil.
    await this.prisma.refreshToken.delete({
      where: { id: refreshTokenRecord.id },
    });

    const jwtPayload = {
      sub: user.id,
      email: user.email,
      roles: userRolesArray,
      tenantId: user.tenantId ?? null,
      hasSubscription,
    };

    //Terbitkan token baru
    const newAccessToken = await this.jwtService.signAsync(jwtPayload, {
      secret: this.configService.get<string>('JWT_ACCESS_SECRET'),
      expiresIn: (this.configService.get<string>('JWT_ACCESS_EXPIRES') ||
        '15m') as any,
    });

    const newRefreshTokenPlain = await this.jwtService.signAsync(
      { jti: crypto.randomUUID(), sub: user.id },
      {
        secret: this.configService.get<string>('JWT_REFRESH_SECRET'),
        expiresIn: (this.configService.get<string>('JWT_REFRESH_EXPIRES') ||
          '30d') as any,
      },
    );

    const hashedRefreshToken = await bcrypt.hash(newRefreshTokenPlain, 10);

    await this.prisma.refreshToken.create({
      data: {
        userId: user.id,
        tokenHash: hashedRefreshToken,
        expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      },
    });

    return {
      accessToken: newAccessToken,
      refreshToken: newRefreshTokenPlain,
    };
  }

  //Fungsi Keluar Sistem mematuhi Siklus Rotasi Token Tunggal
  async logout(userId: string) {
    // Membersihkan sesi aktif di database agar token tidak bisa disalahgunakan
    await this.prisma.refreshToken.deleteMany({
      where: { userId },
    });

    return {
      success: true,
      message: 'Anda telah berhasil keluar dari sistem.',
    };
  }
}
