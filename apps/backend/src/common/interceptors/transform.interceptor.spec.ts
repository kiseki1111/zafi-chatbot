import { lastValueFrom, of } from 'rxjs';
import { SSE_METADATA } from '@nestjs/common/constants';
import { TransformInterceptor } from './transform.interceptor';

describe('TransformInterceptor', () => {
  const makeContext = (isSse: boolean, statusCode = 200) => {
    const handler = () => {};
    if (isSse) {
      Reflect.defineMetadata(SSE_METADATA, true, handler);
    }
    return {
      getHandler: () => handler,
      switchToHttp: () => ({
        getResponse: () => ({ statusCode }),
      }),
    } as any;
  };

  it('membungkus endpoint REST biasa dengan { statusCode, data }', async () => {
    const interceptor = new TransformInterceptor();
    const res = await lastValueFrom(
      interceptor.intercept(makeContext(false, 200), {
        handle: () => of({ ok: true }),
      }),
    );
    expect(res).toEqual({ statusCode: 200, data: { ok: true } });
  });

  it('tidak membungkus stream @Sse() agar payload SSE tidak dobel .data', async () => {
    const interceptor = new TransformInterceptor();
    const sseEvent = { data: { type: 'message', data: { phone: '628123' } } };
    const res = await lastValueFrom(
      interceptor.intercept(makeContext(true, 200), {
        handle: () => of(sseEvent),
      }),
    );
    expect(res).toEqual(sseEvent);
  });
});
