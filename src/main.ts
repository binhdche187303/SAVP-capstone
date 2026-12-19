import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { ConfigService } from '@nestjs/config';
import { Logger } from '@nestjs/common';
import { SwaggerModule } from '@nestjs/swagger';
import { json, urlencoded } from 'express';
import { join } from 'path';
import { AppModule } from './app.module';
import { useContainer } from 'class-validator';
import { buildSwaggerConfig, SWAGGER_DOCS_PATH } from './config/swagger.config';
import { deviceCallbackTimeout } from './config/device-callback-timeout.middleware';
import { swaggerBasicAuth } from './config/swagger-basic-auth.middleware';
import { auditRequestContextMiddleware } from './common/utils/audit-request-context';
import { DataSource } from 'typeorm';
import { biometricStaticGuard } from './config/biometric-static-guard.middleware';

// Nest mac dinh dung body-parser cua express voi limit 100kb — qua nho cho
// payload device callback kem anh base64 (vd /internal/ivss/events: JPEG
// snapshot ~100-500KB -> base64 ~150-700KB). Tat bodyParser tu dong cua Nest
// (bodyParser: false) va tu dang ky json/urlencoded voi limit 15mb — du an
// toan cho snapshot, van co tran de tranh DoS qua payload khong lo.
// [FIX 2026-08-17] 5mb (dat tu commit 8b7b6b2) van khong du: log that ghi
// nhan 413 tren chinh event face_recognition co anh - ung dung/camera gui
// anh lon hon uoc luong ban dau. Nang len 15mb (~11MB anh goc sau base64)
// de du bien do, van giu tran cung chong DoS qua payload khong lo.
const BODY_LIMIT = '15mb';

// [FIX 2026-08-15] Timeout rieng cho 3 route callback thiet bi (/vf, /hb, /sf) — LAN noi
// bo nen 15s la du du, khong qua dai gay cho vo ich khi that su treo.
const DEVICE_CALLBACK_TIMEOUT_MS = 15000;

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bodyParser: false,
  });
  // Dang ky TRUOC json()/urlencoded() — phai boc ca giai doan doc body, vi day chinh
  // la noi request treo im lang neu thiet bi gui thieu byte so voi Content-Length.
  app.use(
    ['/api/v1/vf', '/api/v1/hb', '/api/v1/sf'],
    deviceCallbackTimeout(DEVICE_CALLBACK_TIMEOUT_MS),
  );
  app.use(json({ limit: BODY_LIMIT }));
  app.use(urlencoded({ limit: BODY_LIMIT, extended: true }));

  // Không quảng cáo framework/phiên bản qua header X-Powered-By.
  app.disable('x-powered-by');

  // Header bảo mật cho mọi phản hồi API (không thêm thư viện). CSP chỉ cấm nhúng/plugin/đổi <base>
  // nên không ảnh hưởng trang HTML tĩnh "Tôi vẫn đến" hay Swagger (nếu bật).
  app.use(
    (
      _req: unknown,
      res: { setHeader(name: string, value: string): void },
      next: () => void,
    ) => {
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('X-Frame-Options', 'DENY');
      res.setHeader('Referrer-Policy', 'no-referrer');
      res.setHeader(
        'Content-Security-Policy',
        "frame-ancestors 'none'; object-src 'none'; base-uri 'none'",
      );
      next();
    },
  );

  useContainer(app.select(AppModule), { fallbackOnErrors: true });

  // Avatar lưu local (STORAGE_DRIVER=local) có URL `<STORAGE_PUBLIC_BASE_URL>/avatars/...` nhưng
  // trước đây không route nào serve ⇒ ảnh luôn 404. CHỈ mở thư mục avatars — ảnh sinh trắc vẫn kín.
  if (
    app.get(ConfigService).get<string>('STORAGE_DRIVER', 'local') === 'local'
  ) {
    const root = app
      .get(ConfigService)
      .get<string>('STORAGE_LOCAL_PATH', './uploads');
    app.use('/uploads/avatars', biometricStaticGuard(app.get(DataSource)));
    app.useStaticAssets(join(process.cwd(), root, 'avatars'), {
      prefix: '/uploads/avatars',
    });
  }
  app.setGlobalPrefix('api/v1');

  const configService = app.get(ConfigService);
  const port = configService.get<number>('APP_PORT', 3000);

  // TRUST_PROXY = danh sách IP proxy tin cậy (vd container nginx của FE trong docker-compose).
  // Chỉ request ĐẾN TỪ các IP này mới được đọc X-Forwarded-For để lấy IP thật của người dùng
  // (lịch sử đăng nhập, giới hạn đăng nhập sai). Thiết bị/camera gọi thẳng cổng 3000 không nằm
  // trong danh sách nên không giả mạo được IP (allowed_source_ip vẫn kiểm tra IP thật).
  // Để trống = như cũ (không tin header nào).
  const trustProxy = (configService.get<string>('TRUST_PROXY', '') ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (trustProxy.length > 0) {
    app.set('trust proxy', trustProxy);
  }
  app.use(auditRequestContextMiddleware);

  app.enableCors({
    origin: configService
      .get<string>('CORS_ORIGIN', 'http://localhost:5173,http://localhost:3000')
      .split(',')
      .map((o) => o.trim()),
    credentials: true,
  });

  // Swagger/OpenAPI docs phơi toàn bộ bề mặt API ⇒ mặc định TẮT; chỉ bật ở môi trường dev/nội bộ (SWAGGER_ENABLED=true).
  // Bật thì BẮT BUỘC có SWAGGER_USER/SWAGGER_PASSWORD (Basic Auth) — thiếu thì không mount, tránh lộ công khai.
  const swaggerEnabled = configService.get<boolean>('SWAGGER_ENABLED', false);
  const swaggerUser = configService.get<string>('SWAGGER_USER', '') ?? '';
  const swaggerPassword = configService.get<string>('SWAGGER_PASSWORD', '') ?? '';
  if (swaggerEnabled && !(swaggerUser && swaggerPassword)) {
    Logger.warn(
      'SWAGGER_ENABLED=true nhưng thiếu SWAGGER_USER/SWAGGER_PASSWORD ⇒ KHÔNG bật /api/docs.',
      'Bootstrap',
    );
  } else if (swaggerEnabled) {
    app.use(
      [`/${SWAGGER_DOCS_PATH}`, `/${SWAGGER_DOCS_PATH}-json`, `/${SWAGGER_DOCS_PATH}-yaml`],
      swaggerBasicAuth(swaggerUser, swaggerPassword),
    );
    const document = SwaggerModule.createDocument(app, buildSwaggerConfig());
    SwaggerModule.setup(SWAGGER_DOCS_PATH, app, document, {
      // Không lưu token Bearer vào localStorage của trình duyệt.
      swaggerOptions: { persistAuthorization: false },
    });
  }

  await app.listen(port);
}
bootstrap();
