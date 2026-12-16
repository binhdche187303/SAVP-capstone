import { swaggerBasicAuth } from './swagger-basic-auth.middleware';

const run = (authorization?: string) => {
  const res = { setHeader: jest.fn(), status: jest.fn().mockReturnThis(), send: jest.fn() };
  const next = jest.fn();
  swaggerBasicAuth('docs', 's3cret')({ headers: { authorization } } as never, res as never, next);
  return { res, next };
};
const basic = (s: string) => `Basic ${Buffer.from(s).toString('base64')}`;

describe('swaggerBasicAuth', () => {
  it('cho qua khi đúng tài khoản', () => {
    expect(run(basic('docs:s3cret')).next).toHaveBeenCalled();
  });

  it.each([undefined, basic('docs:wrong'), basic('x:s3cret'), 'Bearer abc'])('chặn 401 khi thiếu/sai (%s)', (h) => {
    const { res, next } = run(h);
    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(401);
    expect(res.setHeader).toHaveBeenCalledWith('WWW-Authenticate', expect.stringContaining('Basic'));
  });
});
