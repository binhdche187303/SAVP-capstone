import { currentAuditIp } from '../../../common/utils/audit-request-context.js';
import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { BIOMETRIC_TERMS_VERSION } from '../../../common/constants/biometric-consent.constants';
import { isBiometricExemptRole } from '../../../common/utils/biometric-exempt-roles.util';
import { FaceEnrollmentHook } from './face-enrollment.hook.js';
import { BiometricPurgeService } from './biometric-purge.service.js';

export interface ConsentContext {
  ipAddress?: string | null;
  userAgent?: string | null;
}

export interface BiometricConsentStatus {
  termsVersion: string;
  /** Có dữ liệu khuôn mặt đang lưu (hồ sơ chưa xoá). */
  hasBiometricData: boolean;
  /** Quyết định gần nhất của chính người dùng. */
  status: 'granted' | 'withdrawn' | 'none';
  decidedVersion: string | null;
  decidedAt: string | null;
  /** Phải hiện hộp xác nhận: đang có dữ liệu khuôn mặt nhưng chưa tự đồng ý phiên bản hiện hành. */
  confirmationRequired: boolean;
}

/**
 * ISO F14 — đồng ý xử lý sinh trắc do CHÍNH chủ thể dữ liệu xác nhận (kèm phiên bản điều khoản),
 * rút lại đồng ý (xoá thật dữ liệu khuôn mặt qua luồng F06) và xuất dữ liệu cá nhân của tôi.
 */
@Injectable()
export class BiometricConsentService {
  private readonly logger = new Logger(BiometricConsentService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly purgeService: BiometricPurgeService,
    private readonly faceEnrollmentHook: FaceEnrollmentHook,
  ) {}

  async getStatus(userId: string): Promise<BiometricConsentStatus> {
    const [[fp], [last], roles] = await Promise.all([
      this.dataSource.query(
        `SELECT count(*)::int AS n FROM face_profiles WHERE user_id = $1 AND deleted_at IS NULL`,
        [userId],
      ),
      this.dataSource.query(
        `SELECT action, terms_version, created_at FROM biometric_consents
          WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1`,
        [userId],
      ),
      this.roleCodes(userId),
    ]);
    const hasBiometricData = Number(fp?.n ?? 0) > 0;
    const status = (last?.action as 'granted' | 'withdrawn' | undefined) ?? 'none';
    const decidedVersion = (last?.terms_version as string | undefined) ?? null;
    const confirmationRequired =
      hasBiometricData &&
      !isBiometricExemptRole(roles) &&
      !(status === 'granted' && decidedVersion === BIOMETRIC_TERMS_VERSION);
    return {
      termsVersion: BIOMETRIC_TERMS_VERSION,
      hasBiometricData,
      status,
      decidedVersion,
      decidedAt: last?.created_at ? new Date(last.created_at).toISOString() : null,
      confirmationRequired,
    };
  }

  /** Người dùng tự đồng ý (hộp xác nhận sau đăng nhập, hoặc lúc tự nộp ảnh). */
  async grant(userId: string, termsVersion: string | undefined, ctx: ConsentContext, source = 'self_confirm') {
    if (termsVersion !== BIOMETRIC_TERMS_VERSION) {
      throw new BadRequestException({
        code: 'BIOMETRIC_TERMS_OUTDATED',
        message: 'Điều khoản đã được cập nhật. Vui lòng tải lại trang và đọc phiên bản mới.',
        details: { termsVersion: BIOMETRIC_TERMS_VERSION },
      });
    }
    await this.dataSource.transaction(async (m) => {
      await m.query(
        `INSERT INTO biometric_consents (user_id, action, terms_version, source, ip_address, user_agent)
         VALUES ($1, 'granted', $2, $3, $4, $5)`,
        [userId, BIOMETRIC_TERMS_VERSION, source, ctx.ipAddress ?? null, ctx.userAgent?.slice(0, 500) ?? null],
      );
      await m.query(
        `UPDATE face_profiles SET consent_at = now() WHERE user_id = $1 AND deleted_at IS NULL`,
        [userId],
      );
      await this.audit(m, userId, 'biometric.consent.granted', { termsVersion: BIOMETRIC_TERMS_VERSION, source });
    });
    return this.getStatus(userId);
  }

  /**
   * Rút lại đồng ý: ghi nhận, xoá mềm mọi hồ sơ khuôn mặt rồi xoá thật ảnh (F06),
   * gỡ khuôn mặt khỏi thiết bị nhận diện. Ảnh đại diện (avatar) không bị xoá.
   */
  async withdraw(userId: string, ctx: ConsentContext) {
    const profileIds: string[] = await this.dataSource.transaction(async (m) => {
      await m.query(
        `INSERT INTO biometric_consents (user_id, action, terms_version, source, ip_address, user_agent)
         VALUES ($1, 'withdrawn', $2, 'self_withdraw', $3, $4)`,
        [userId, BIOMETRIC_TERMS_VERSION, ctx.ipAddress ?? null, ctx.userAgent?.slice(0, 500) ?? null],
      );
      const res = (await m.query(
        `UPDATE face_profiles SET deleted_at = now(), last_updated_at = now()
          WHERE user_id = $1 AND deleted_at IS NULL RETURNING id`,
        [userId],
      )) as unknown;
      // TypeORM (postgres) trả UPDATE ... RETURNING dạng [rows, affectedCount]
      const rows = (Array.isArray(res) && Array.isArray(res[0]) ? res[0] : res) as Array<{ id: string }>;
      const ids = rows.map((r) => r.id).filter(Boolean);
      await this.audit(m, userId, 'biometric.consent.withdrawn', { termsVersion: BIOMETRIC_TERMS_VERSION, faceProfileIds: ids });
      return ids;
    });

    let purgedProfiles = 0;
    let deletedFiles = 0;
    for (const id of profileIds) {
      try {
        const r = await this.purgeService.purgeFaceProfile(id);
        if (r.status === 'done') purgedProfiles += 1;
        deletedFiles += r.deletedFiles;
      } catch (e) {
        // cron biometric-purge sẽ thử lại hồ sơ đã xoá mềm nhưng chưa purge xong
        this.logger.warn(`Rút đồng ý: xoá ảnh hồ sơ ${id} lỗi: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    try {
      await this.faceEnrollmentHook.notifyChanged(userId);
    } catch (e) {
      this.logger.warn(`Rút đồng ý: đồng bộ thiết bị lỗi (reconcile sẽ gỡ sau): ${e instanceof Error ? e.message : String(e)}`);
    }
    return {
      ...(await this.getStatus(userId)),
      removedProfiles: profileIds.length,
      purgedProfiles,
      deletedFiles,
    };
  }

  /** Xuất dữ liệu cá nhân của chính người dùng (JSON). Không kèm mật khẩu/khoá; ảnh chỉ ghi siêu dữ liệu. */
  async exportMyData(userId: string) {
    const q = <T = Record<string, unknown>>(sql: string) => this.dataSource.query(sql, [userId]) as Promise<T[]>;
    const since = `now() - interval '1 year'`;
    const [profile] = await q(
      `SELECT u.id, u.employee_code, u.username, u.email, u.full_name, u.phone_number, u.avatar_url,
              d.department_name AS department, u.position_title, u.leadership_title, u.employment_status, u.account_status,
              u.last_login_at, u.account_expires_at, u.created_at, u.updated_at, u.source
         FROM users u LEFT JOIN departments d ON d.id = u.department_id
        WHERE u.id = $1`,
    );
    const [roles, consents, faceProfiles, vehicles, gateLogs, presence, attendance] = await Promise.all([
      q(`SELECT r.role_code, r.role_name, ur.assigned_at, ur.expired_at, ur.is_active
           FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = $1 ORDER BY ur.assigned_at`),
      q(`SELECT action, terms_version, source, created_at FROM biometric_consents WHERE user_id = $1 ORDER BY created_at`),
      q(`SELECT fp.profile_code, fp.status, fp.sample_count, fp.consent_at, fp.enrolled_at, fp.last_updated_at,
                fp.deleted_at, (fp.enrolled_by IS DISTINCT FROM fp.user_id) AS enrolled_by_admin
           FROM face_profiles fp WHERE fp.user_id = $1 ORDER BY fp.enrolled_at`),
      q(`SELECT plate_number, vehicle_type, status, created_at, deleted_at FROM vehicle_registrations WHERE user_id = $1 ORDER BY created_at`),
      q(`SELECT g.access_time, g.direction, g.plate_number, z.zone_name AS zone
           FROM gate_access_logs g LEFT JOIN zones z ON z.id = g.zone_id
          WHERE g.user_id = $1 AND g.access_time >= ${since} ORDER BY g.access_time DESC LIMIT 5000`),
      q(`SELECT p.event_time, p.event_type, z.zone_name AS zone
           FROM zone_presence_events p LEFT JOIN zones z ON z.id = p.zone_id
          WHERE p.user_id = $1 AND p.event_time >= ${since} ORDER BY p.event_time DESC LIMIT 5000`),
      q(`SELECT m.title AS meeting, m.start_time, a.attendance_status, a.check_in_time, a.check_out_time,
                a.is_late, a.late_minutes, a.penalty_points
           FROM attendance_records a JOIN meetings m ON m.id = a.meeting_id
          WHERE a.user_id = $1 AND a.created_at >= ${since} ORDER BY m.start_time DESC LIMIT 5000`),
    ]);
    await this.audit(this.dataSource.manager, userId, 'privacy.data_export', {});
    return {
      exportedAt: new Date().toISOString(),
      termsVersion: BIOMETRIC_TERMS_VERSION,
      note:
        'Dữ liệu cá nhân hệ thống đang lưu về bạn. Ảnh khuôn mặt không kèm trong file (chỉ có thông tin hồ sơ); ' +
        'lịch sử ra vào / hiện diện / điểm danh lấy trong 1 năm gần nhất.',
      profile: profile ?? null,
      roles,
      biometricConsents: consents,
      faceProfiles,
      vehicles,
      gateAccessLogs: gateLogs,
      zonePresence: presence,
      meetingAttendance: attendance,
    };
  }

  private async roleCodes(userId: string): Promise<string[]> {
    const rows: Array<{ role_code: string }> = await this.dataSource.query(
      `SELECT r.role_code FROM user_roles ur JOIN roles r ON r.id = ur.role_id
        WHERE ur.user_id = $1 AND ur.is_active = true AND (ur.expired_at IS NULL OR ur.expired_at > now())`,
      [userId],
    );
    return rows.map((r) => r.role_code);
  }

  private async audit(
    m: { query: (sql: string, params?: unknown[]) => Promise<unknown> },
    userId: string,
    action: string,
    data: Record<string, unknown>,
  ) {
    await m.query(
      `INSERT INTO audit_logs (user_id, action_type, entity_type, entity_id, new_value_json, severity, ip_address)
       VALUES ($1, $2, 'user', $1, $3::jsonb, 'info', $4)`,
      [userId, action, JSON.stringify(data), currentAuditIp()],
    );
  }
}
