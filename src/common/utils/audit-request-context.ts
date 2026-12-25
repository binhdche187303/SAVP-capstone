import { AsyncLocalStorage } from 'node:async_hooks';
import type { Request, Response, NextFunction } from 'express';

/** Request-local metadata; background jobs have no client IP. */
export const auditRequestContext = new AsyncLocalStorage<{
  ipAddress: string | null;
  userAgent?: string | null;
}>();

export const normalizeAuditIp = (ip?: string | null): string | null =>
  ip?.replace(/^::ffff:/i, '') || null;

/** IP của yêu cầu đang chạy; tác vụ nền ⇒ null. */
export const currentAuditIp = (): string | null =>
  normalizeAuditIp(auditRequestContext.getStore()?.ipAddress);

/** Trình duyệt / thiết bị của yêu cầu đang chạy; tác vụ nền ⇒ null. */
export const currentAuditUserAgent = (): string | null =>
  auditRequestContext.getStore()?.userAgent?.slice(0, 500) || null;

export function auditRequestContextMiddleware(
  req: Request,
  _res: Response,
  next: NextFunction,
): void {
  // Express only honours forwarded addresses from the configured TRUST_PROXY list.
  auditRequestContext.run(
    {
      ipAddress: normalizeAuditIp(req.ip ?? req.socket.remoteAddress),
      userAgent: req.headers?.['user-agent'] ?? null,
    },
    next,
  );
}
