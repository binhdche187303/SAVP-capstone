import { protectIdNumber } from '../../../common/utils/pii-crypto.util.js';
import { randomUUID } from 'crypto';
import { Injectable, Logger } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { UsersService } from '../../accounts/services/users.service.js';
import { normalizeVnPhone } from '../domain/phone.util.js';

export interface VisitorIdentityInput {
  fullName: string;
  idNumber?: string | null;
  phone: string;
  email?: string | null;
  organization?: string | null;
}

interface VisitorRow {
  id: string;
  user_id: string;
}

/**
 * VisitorIdentityService — một con người = một dòng `visitors` + một tài khoản ẩn trong `users`.
 * Định danh: trùng CCCD (nếu có), không thì trùng số điện thoại. Chống tranh chấp bằng unique + đọc lại khi 23505.
 */
@Injectable()
export class VisitorIdentityService {
  private readonly logger = new Logger(VisitorIdentityService.name);
  constructor(
    private readonly dataSource: DataSource,
    private readonly usersService: UsersService,
  ) {}

  async resolve(input: VisitorIdentityInput, manager?: EntityManager): Promise<{ visitorId: string; userId: string; created: boolean }> {
    if (manager) return this.resolveIn(manager, input);
    return this.dataSource.transaction((m) => this.resolveIn(m, input));
  }

  private async resolveIn(manager: EntityManager, input: VisitorIdentityInput) {
    // ISO F13: chỉ lưu bản mã hoá + băm tra cứu + 4 số cuối. Ô đã che (khách cũ gửi lại) → coi như không đổi.
    let id: ReturnType<typeof protectIdNumber> = null;
    try {
      id = protectIdNumber(input.idNumber?.trim() || null);
    } catch (e) {
      // Thiếu PII_ENCRYPTION_KEY: không lưu số giấy tờ (không bao giờ lưu dạng rõ), đăng ký vẫn tiếp tục.
      this.logger.error(`Không mã hoá được số CCCD của khách: ${e instanceof Error ? e.message : String(e)}`);
    }
    const idHash = id?.hash ?? null;
    const phone = normalizeVnPhone(input.phone);

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const existing = await this.find(manager, idHash, phone);
      if (existing) {
        await manager.query(
          `UPDATE visitors SET full_name = $2, phone_number = $3, email = COALESCE($4, email),
                  organization = COALESCE($5, organization),
                  id_number_enc = COALESCE(id_number_enc, $6), id_number_last4 = COALESCE(id_number_last4, $7),
                  id_number_hash = COALESCE(id_number_hash, $8), updated_at = now()
            WHERE id = $1`,
          [existing.id, input.fullName.trim(), phone, input.email?.trim() || null, input.organization?.trim() || null,
            id?.enc ?? null, id?.last4 ?? null, idHash],
        );
        return { visitorId: existing.id, userId: existing.user_id, created: false };
      }
      const visitorId = randomUUID();
      // SAVEPOINT để bắt 23505 mà không làm hỏng transaction của người gọi.
      await manager.query('SAVEPOINT visitor_identity_insert');
      try {
        const { userId } = await this.usersService.createVisitorShadowUser(manager, { visitorId, fullName: input.fullName.trim() });
        await manager.query(
          `INSERT INTO visitors (id, user_id, full_name, id_number_enc, id_number_hash, id_number_last4, phone_number, email, organization)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
          [visitorId, userId, input.fullName.trim(), id?.enc ?? null, idHash, id?.last4 ?? null, phone,
            input.email?.trim() || null, input.organization?.trim() || null],
        );
        await manager.query('RELEASE SAVEPOINT visitor_identity_insert');
        return { visitorId, userId, created: true };
      } catch (e) {
        await manager.query('ROLLBACK TO SAVEPOINT visitor_identity_insert');
        if ((e as { code?: string }).code !== '23505') throw e;
        // Người khác vừa tạo cùng khách: vòng lặp sau sẽ đọc lại.
      }
    }
    throw new Error('Không định danh được khách sau khi thử lại');
  }

  private async find(manager: EntityManager, idHash: string | null, phone: string): Promise<VisitorRow | null> {
    if (idHash) {
      const byId: VisitorRow[] = await manager.query(
        `SELECT id, user_id FROM visitors WHERE id_number_hash = $1 AND deleted_at IS NULL LIMIT 1`,
        [idHash],
      );
      if (byId[0]) return byId[0];
    }
    const byPhone: VisitorRow[] = await manager.query(
      `SELECT id, user_id FROM visitors WHERE phone_number = $1 AND ($2::varchar IS NULL OR id_number_hash IS NULL) AND deleted_at IS NULL LIMIT 1`,
      [phone, idHash],
    );
    return byPhone[0] ?? null;
  }
}
