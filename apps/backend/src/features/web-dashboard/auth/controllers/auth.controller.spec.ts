import { AuthController } from './auth.controller';

describe('AuthController token response', () => {
  const authService = {
    login: jest.fn(),
    verifyRefreshToken: jest.fn(),
    refreshTokens: jest.fn(),
  };
  const response = { cookie: jest.fn() };
  let controller: AuthController;

  beforeEach(() => {
    jest.clearAllMocks();
    controller = new AuthController(authService as any);
  });

  it('sets the refresh token as HttpOnly cookie and omits it from login JSON', async () => {
    authService.login.mockResolvedValue({
      accessToken: 'access-token',
      refreshToken: 'refresh-token',
      user: { id: 'u1' },
    });

    const body = await controller.login({} as any, '127.0.0.1', 'test', response as any);

    expect(body).toEqual({ accessToken: 'access-token', user: { id: 'u1' } });
    expect(response.cookie).toHaveBeenCalledWith(
      'refresh_token',
      'refresh-token',
      expect.objectContaining({ httpOnly: true }),
    );
  });

  it('sets the rotated refresh token as HttpOnly cookie and omits it from refresh JSON', async () => {
    authService.verifyRefreshToken.mockResolvedValue({ sub: 'u1' });
    authService.refreshTokens.mockResolvedValue({
      accessToken: 'new-access-token',
      refreshToken: 'new-refresh-token',
    });

    const body = await controller.refresh(
      { cookies: { refresh_token: 'old-refresh-token' } },
      {},
      response as any,
    );

    expect(body).toEqual({ accessToken: 'new-access-token' });
    expect(authService.refreshTokens).toHaveBeenCalledWith('u1', 'old-refresh-token');
    expect(response.cookie).toHaveBeenCalledWith(
      'refresh_token',
      'new-refresh-token',
      expect.objectContaining({ httpOnly: true }),
    );
  });
});
