import {
  Controller,
  Post,
  Body,
  Ip,
  Headers,
  HttpCode,
  HttpStatus,
  UseGuards,
  Req,
  Res,
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import { AuthService } from '../services/auth.service';
import { LoginDto } from '../dto/login.dto';
import { JwtAuthGuard } from '../../../../common/guards/jwt-auth.guard';

//mengatur api endpoint untuk otentikasi dan otorisasi
@Controller('api/v1/auth')
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  // Batasi percobaan login maksimal 10x per menit per IP (Anti Brute-Force)
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @Post('login')
  @HttpCode(HttpStatus.OK)
  async login(
    @Body() loginDto: LoginDto,
    @Ip() ip: string,
    @Headers('user-agent') userAgent: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.authService.login(loginDto, ip, userAgent);
    this.setAuthCookies(res, result.accessToken, result.refreshToken);
    const { refreshToken: _refreshToken, ...response } = result;
    return response;
  }

  // Batasi percobaan pendaftaran & login maksimal 10x per menit per IP (Anti-Spam & Anti-Brute-Force)
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @Post('register')
  @HttpCode(HttpStatus.FORBIDDEN)
  async register() {
    throw new ForbiddenException(
      'Pendaftaran publik dinonaktifkan. Akun hanya dapat dibuat oleh Superadmin.',
    );
  }

  //mengatur request logout
  @Post('logout')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  async logout(@Req() req: any, @Res({ passthrough: true }) res: Response) {
    res.clearCookie('access_token', { path: '/' });
    res.clearCookie('refresh_token', { path: '/' });
    return this.authService.logout(req.user.sub);
  }

  //mengatur request refresh token untuk mendapatkan token akses baru
  //SECURITY: refresh token dibaca dari httpOnly cookie, bukan dari body -- frontend tidak perlu
  //(dan tidak boleh) menyimpan refresh token di JS/localStorage. Body tetap didukung untuk kompatibilitas.
  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  async refresh(
    @Req() req: any,
    @Body() body: { refreshTokenPlain?: string },
    @Res({ passthrough: true }) res: Response,
  ) {
    const tokenPlain = this.extractRefreshToken(req, body);
    if (!tokenPlain) {
      throw new UnauthorizedException('Refresh token tidak valid.');
    }
    const verified = await this.authService.verifyRefreshToken(tokenPlain);
    const result = await this.authService.refreshTokens(
      verified.sub,
      tokenPlain,
    );
    this.setAuthCookies(res, result.accessToken, result.refreshToken);
    const { refreshToken: _refreshToken, ...response } = result;
    return response;
  }

  private extractRefreshToken(
    req: any,
    body: { refreshTokenPlain?: string },
  ): string {
    if (req?.cookies?.refresh_token) {
      return String(req.cookies.refresh_token).trim();
    }
    const cookieHeader = req?.headers?.cookie;
    if (typeof cookieHeader === 'string') {
      const match = cookieHeader.match(/(?:^|;\s*)refresh_token=([^;]+)/);
      if (match) return decodeURIComponent(match[1]).trim();
    }
    return typeof body?.refreshTokenPlain === 'string'
      ? body.refreshTokenPlain.trim()
      : '';
  }

  private setAuthCookies(
    res: Response,
    accessToken: string,
    refreshToken: string,
  ): void {
    const secure = process.env.NODE_ENV === 'production';
    res.cookie('access_token', accessToken, {
      httpOnly: true,
      secure,
      sameSite: 'lax',
      path: '/',
      maxAge: 15 * 60 * 1000,
    });
    res.cookie('refresh_token', refreshToken, {
      httpOnly: true,
      secure,
      sameSite: 'lax',
      path: '/',
      maxAge: 30 * 24 * 60 * 60 * 1000,
    });
  }
}
