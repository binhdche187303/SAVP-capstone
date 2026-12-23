import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Trang live cuộc họp và link chia sẻ (docs/superpowers/specs/2026-12-23-live-meeting-share-design.md).
 * - meeting_live_shares: link xem. Chỉ lưu SHA-256 của chuỗi link và bcrypt của mật khẩu.
 * - meeting_live_share_users: tài khoản được xem qua link loại `account`.
 * - meeting_live_views: nhật ký ai xem, lúc nào.
 * - Quyền meeting.live.manage: xem live mọi cuộc họp + tạo cả hai loại link (chỉ BUSINESS_ADMIN).
 *   Chủ trì được xét theo từng cuộc họp, không cần quyền này.
 */
const PERMISSION = 'meeting.live.manage';

export class CreateMeetingLiveShares20261223000002 implements MigrationInterface {
  name = 'CreateMeetingLiveShares20261223000002';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE meeting_live_shares (
        id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
        meeting_id uuid NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
        kind varchar(20) NOT NULL,
        token_hash char(64) NOT NULL,
        password_hash varchar(100) NULL,
        recipient_name varchar(120) NULL,
        created_by uuid NULL REFERENCES users(id) ON DELETE SET NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        revoked_at timestamptz NULL,
        revoked_by uuid NULL REFERENCES users(id) ON DELETE SET NULL,
        CONSTRAINT uq_meeting_live_shares_token UNIQUE (token_hash),
        CONSTRAINT ck_meeting_live_shares_kind CHECK (
          kind = 'account'
          OR (kind = 'password' AND password_hash IS NOT NULL AND recipient_name IS NOT NULL)
        )
      )`);
    await q.query(
      `CREATE INDEX idx_meeting_live_shares_meeting ON meeting_live_shares (meeting_id)`,
    );
    await q.query(`
      CREATE TABLE meeting_live_share_users (
        share_id uuid NOT NULL REFERENCES meeting_live_shares(id) ON DELETE CASCADE,
        user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        PRIMARY KEY (share_id, user_id)
      )`);
    await q.query(
      `CREATE INDEX idx_meeting_live_share_users_user ON meeting_live_share_users (user_id)`,
    );
    await q.query(`
      CREATE TABLE meeting_live_views (
        id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
        meeting_id uuid NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
        share_id uuid NULL REFERENCES meeting_live_shares(id) ON DELETE CASCADE,
        user_id uuid NULL REFERENCES users(id) ON DELETE SET NULL,
        viewer_name varchar(150) NULL,
        ip_address varchar(64) NULL,
        user_agent varchar(300) NULL,
        started_at timestamptz NOT NULL DEFAULT now(),
        last_seen_at timestamptz NOT NULL DEFAULT now()
      )`);
    await q.query(
      `CREATE INDEX idx_meeting_live_views_meeting ON meeting_live_views (meeting_id, last_seen_at)`,
    );

    await q.query(
      `INSERT INTO permissions (permission_code, permission_name, module_code, action_code, description, is_active)
       SELECT $1::varchar, $2::varchar, 'live-meeting', 'manage', $2::varchar, true
        WHERE NOT EXISTS (SELECT 1 FROM permissions WHERE permission_code = $1::varchar)`,
      [PERMISSION, 'Xem live và chia sẻ link mọi cuộc họp'],
    );
    await q.query(
      `INSERT INTO role_permissions (role_id, permission_id, granted_at)
       SELECT r.id, p.id, NOW() FROM roles r CROSS JOIN permissions p
        WHERE p.permission_code = $1::varchar AND r.role_code = $2::varchar
          AND NOT EXISTS (SELECT 1 FROM role_permissions rp WHERE rp.role_id = r.id AND rp.permission_id = p.id)`,
      [PERMISSION, 'BUSINESS_ADMIN'],
    );
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(
      `DELETE FROM role_permissions WHERE permission_id IN (SELECT id FROM permissions WHERE permission_code = $1)`,
      [PERMISSION],
    );
    await q.query(`DELETE FROM permissions WHERE permission_code = $1`, [
      PERMISSION,
    ]);
    await q.query(`DROP TABLE IF EXISTS meeting_live_views`);
    await q.query(`DROP TABLE IF EXISTS meeting_live_share_users`);
    await q.query(`DROP TABLE IF EXISTS meeting_live_shares`);
  }
}
