import { createHash, timingSafeEqual } from 'crypto';
import type { NextFunction, Request, Response } from 'express';

const digest = (s: string): Buffer => createHash('sha256').update(s, 'utf8').digest();

/**
 * Basic Auth cho trang Swagger (/api/docs, /api/docs-json…): bật SWAGGER_ENABLED mà quên tắt trên
 * production thì người ngoài vẫn không xem được toàn bộ danh sách API.
 */
export function swaggerBasicAuth(user: string, password: string) {
  const expected = digest(`${user}:${password}`);
  return (req: Request, res: Response, next: NextFunction): void => {
    const header = req.headers.authorization ?? '';
    const [scheme, encoded] = header.split(' ');
    if (scheme === 'Basic' && encoded) {
      const given = digest(Buffer.from(encoded, 'base64').toString('utf8'));
      if (timingSafeEqual(given, expected)) {
        next();
        return;
      }
    }
    res.setHeader('WWW-Authenticate', 'Basic realm="API docs", charset="UTF-8"');
    res.status(401).send('Unauthorized');
  };
}
