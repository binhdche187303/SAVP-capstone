import { MigrationInterface, QueryRunner } from 'typeorm';

export class VehicleApprovalWorkflow20261211000002 implements MigrationInterface {
  async up(q: QueryRunner): Promise<void> {
    await q.query(`CREATE TABLE vehicle_change_requests (
      id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
      vehicle_id uuid NOT NULL REFERENCES vehicle_registrations(id),
      user_id uuid REFERENCES users(id),
      action varchar(10) NOT NULL CHECK (action IN ('update','delete','status')),
      proposed_plate_raw varchar(20),
      proposed_vehicle_type varchar(50),
      proposed_note varchar(255),
      proposed_status varchar(10),
      reason varchar(500) NOT NULL,
      status varchar(10) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
      reviewed_by uuid REFERENCES users(id),
      review_comment varchar(500),
      reviewed_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now()
    )`);
    await q.query(
      `CREATE UNIQUE INDEX uq_vehicle_pending_change ON vehicle_change_requests(vehicle_id) WHERE status = 'pending'`,
    );
    await q.query(
      `CREATE INDEX idx_vehicle_change_user ON vehicle_change_requests(user_id, created_at DESC)`,
    );
    await q.query(`CREATE TABLE vehicle_review_history (
      id uuid PRIMARY KEY DEFAULT uuid_generate_v4(), vehicle_id uuid NOT NULL REFERENCES vehicle_registrations(id),
      action varchar(10) NOT NULL, decision varchar(10) NOT NULL, reviewed_by uuid NOT NULL REFERENCES users(id),
      review_comment varchar(500), reviewed_at timestamptz NOT NULL DEFAULT now()
    )`);
    await q.query(`CREATE TABLE vehicle_edit_windows (
      id integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
      enabled boolean NOT NULL DEFAULT false,
      starts_at timestamptz,
      ends_at timestamptz,
      updated_by uuid REFERENCES users(id),
      updated_at timestamptz NOT NULL DEFAULT now(),
      CHECK (starts_at IS NULL OR ends_at IS NULL OR starts_at < ends_at)
    )`);
    await q.query(`INSERT INTO vehicle_edit_windows(id) VALUES (1)`);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query('DROP TABLE vehicle_change_requests');
    await q.query('DROP TABLE vehicle_review_history');
    await q.query('DROP TABLE vehicle_edit_windows');
  }
}
