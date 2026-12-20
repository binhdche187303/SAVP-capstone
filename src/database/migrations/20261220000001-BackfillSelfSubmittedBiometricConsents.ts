import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * ISO F14 — chép đồng ý cũ sang biometric_consents. Trước 19/12 người dùng TỰ nộp ảnh và tick đồng ý
 * chỉ được lưu ở face_profiles.consent_at, nên sau khi lên F14 họ bị hỏi xác nhận lại.
 * Chỉ lấy hồ sơ chưa xoá do chính người dùng nộp (enrolled_by = user_id) và có consent_at;
 * hồ sơ do quản trị nhập hộ vẫn phải tự xác nhận. Bỏ qua người đã có bất kỳ dòng nào trong
 * biometric_consents (không đè lên quyết định mới hơn, kể cả rút đồng ý).
 * Phiên bản ghi cứng '2026-12-19' (phiên bản điều khoản đầu tiên), không import hằng số.
 */
export class BackfillSelfSubmittedBiometricConsents20261220000001 implements MigrationInterface {
  name = 'BackfillSelfSubmittedBiometricConsents20261220000001';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`
      INSERT INTO biometric_consents (user_id, action, terms_version, source, created_at)
      SELECT DISTINCT ON (fp.user_id) fp.user_id, 'granted', '2026-12-19', 'backfill_self_submit', fp.consent_at
        FROM face_profiles fp
       WHERE fp.deleted_at IS NULL
         AND fp.consent_at IS NOT NULL
         AND fp.enrolled_by = fp.user_id
         AND NOT EXISTS (SELECT 1 FROM biometric_consents bc WHERE bc.user_id = fp.user_id)
       ORDER BY fp.user_id, fp.consent_at DESC`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DELETE FROM biometric_consents WHERE source = 'backfill_self_submit'`);
  }
}
