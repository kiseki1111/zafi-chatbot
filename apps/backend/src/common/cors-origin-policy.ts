import { ForbiddenException } from '@nestjs/common';

export function parseAllowedOrigins(corsOrigin?: string, frontendUrl?: string): string[] {
  const origins = (corsOrigin || frontendUrl ||
    'http://localhost:3000,http://localhost:3001,https://app.zafii.tech,https://zafii.tech')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);

  if (origins.includes('*')) {
    throw new Error('CORS_ORIGIN cannot include * while credentialed cookies are enabled.');
  }
  return origins;
}

export function isCorsOriginAllowed(origin: string | undefined, allowedOrigins: string[], nodeEnv: string | undefined) {
  if (!origin || allowedOrigins.includes(origin)) return true;
  return nodeEnv !== 'production' && /^https?:\/\/localhost(:\d+)?$/.test(origin);
}

export function rejectCorsOrigin(origin: string): ForbiddenException {
  return new ForbiddenException(`CORS origin not allowed: ${origin}`);
}
