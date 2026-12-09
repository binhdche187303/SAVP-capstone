import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import type { Observable } from 'rxjs';
import { CcuService } from './ccu.service.js';

/**
 * Ghi nhận "nhân viên X vừa gọi API" cho số đo activeUsers của CcuService.
 *
 * Interceptor chạy SAU mọi guard (kể cả JwtAuthGuard gắn ở controller), nên
 * `request.user` đã có với route cần đăng nhập. Route công khai không có user,
 * bị bỏ qua.
 */
@Injectable()
export class CcuActivityInterceptor implements NestInterceptor {
  constructor(private readonly ccuService: CcuService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() === 'http') {
      const req = context
        .switchToHttp()
        .getRequest<{ user?: { userId?: string } }>();
      const userId = req.user?.userId;
      if (userId) this.ccuService.recordHttpActivity(userId);
    }
    return next.handle();
  }
}
