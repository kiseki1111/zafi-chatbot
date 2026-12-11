import { isCorsOriginAllowed, parseAllowedOrigins } from './cors-origin-policy';

describe('CORS origin policy', () => {
  it('rejects wildcard origins because API cookies are credentialed', () => {
    expect(() => parseAllowedOrigins('*', undefined)).toThrow(/cannot include \*/);
    expect(() => parseAllowedOrigins('https://app.example, *', undefined)).toThrow(/cannot include \*/);
  });

  it('allows only configured origins in production', () => {
    const origins = parseAllowedOrigins('https://app.example', undefined);
    expect(isCorsOriginAllowed('https://app.example', origins, 'production')).toBe(true);
    expect(isCorsOriginAllowed('https://evil.example', origins, 'production')).toBe(false);
    expect(isCorsOriginAllowed('http://localhost:3001', origins, 'production')).toBe(false);
  });

  it('allows localhost development origins outside production', () => {
    expect(isCorsOriginAllowed('http://localhost:3030', [], 'development')).toBe(true);
  });
});
