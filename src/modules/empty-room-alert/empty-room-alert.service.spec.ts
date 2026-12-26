/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument, @typescript-eslint/require-await */
import { DataSource } from 'typeorm';
import { EmptyRoomAlertService } from './empty-room-alert.service.js';
import { EmptyRoomAlertConfigService } from './empty-room-alert-config.service.js';

const ROOM = '00000000-0000-4000-8000-0000000000a1';
const ROOM2 = '00000000-0000-4000-8000-0000000000a2';
const U = (n: number) =>
  `00000000-0000-4000-8000-0000000001${String(n).padStart(2, '0')}`;
const M = '00000000-0000-4000-8000-0000000000b1';
const DEV = '00000000-0000-4000-8000-0000000000c1';

// Thử trên PostgreSQL thật; có TRUNCATE nên chỉ chạy khi TMP_DB_URL trỏ vào DB tên kết thúc bằng "_tmp":
//   CREATE DATABASE x_tmp; pg_dump -s <db> | psql x_tmp; TMP_DB_URL=... npx jest empty-room-alert
const describeDb = process.env.TMP_DB_URL?.endsWith('_tmp')
  ? describe
  : describe.skip;

describeDb('EmptyRoomAlert trên PostgreSQL thật', () => {
  let ds: DataSource;
  let svc: EmptyRoomAlertService;
  let cfg: EmptyRoomAlertConfigService;
  const q = (s: string, p?: unknown[]) => ds.query(s, p);
  const sent: any[] = [];
  const events = () =>
    q(`SELECT metadata_json AS j FROM meeting_events ORDER BY event_time`);
  beforeAll(async () => {
    ds = await new DataSource({
      type: 'postgres',
      url: process.env.TMP_DB_URL,
    }).initialize();
    await q(
      `CREATE TABLE IF NOT EXISTS attendance_kiosks (id uuid PRIMARY KEY DEFAULT uuid_generate_v4(), room_id uuid, device_hash text, last_seen_at timestamptz, revoked_at timestamptz)`,
    );
    await q(`SET session_replication_role = replica`);
  });
  afterAll(() => ds.destroy());
  beforeEach(async () => {
    sent.length = 0;
    await q(
      `TRUNCATE meeting_events, notifications, attendance_records, iot_device_events, iot_devices, system_configs, meeting_participants, meetings, rooms, user_roles, roles, users, attendance_kiosks CASCADE`,
    );
    await ins('rooms', {
      id: ROOM,
      room_code: 'A102',
      room_name: 'Phòng A102',
    });
    await ins('rooms', {
      id: ROOM2,
      room_code: 'A114',
      room_name: 'Phòng A114',
    });
    for (const n of [1, 2, 3, 4])
      await ins('users', {
        id: U(n),
        full_name: `U${n}`,
        email: `u${n}@x.vn`,
        username: `u${n}`,
        employee_code: n === 4 ? 'SYS.VPDT' : `0${n}`,
        account_status: 'active',
        password_hash: 'x',
      });
    await ins('roles', {
      id: U(90),
      role_code: 'SYSTEM_ADMIN',
      role_name: 'SA',
    });
    await ins('user_roles', { user_id: U(3), role_id: U(90) });
    await ins('meetings', {
      id: M,
      meeting_code: 'VPDT-1',
      title: 'Giao ban',
      organizer_id: U(1),
      room_id: ROOM,
      meeting_mode: 'offline',
      status: 'in_progress',
      start_time: ago(20),
      end_time: ago(-60),
      external_source: 'VPDT',
      external_event_id: 1,
      attendance_enabled: true,
    });
    await ins('meeting_participants', {
      meeting_id: M,
      user_id: U(1),
      participant_role: 'attendee',
    });
    await ins('meeting_participants', {
      meeting_id: M,
      user_id: U(2),
      participant_role: 'note_taker',
    });
    await ins('system_configs', {
      config_key: 'ivss.channel_room_map',
      config_group: 'ivss',
      config_json: JSON.stringify({ 7: ROOM }),
    });
    await ins('iot_devices', {
      id: DEV,
      device_code: 'C1',
      device_name: 'C1',
      device_type: 'ip_camera',
      room_id: ROOM,
      status: 'online',
      metadata_json: JSON.stringify({ served_room_ids: [ROOM2] }),
    });
    await face(99, U(3), 5); // nơi khác trong trường: chứng tỏ hệ nhận diện đang chạy
    cfg = new EmptyRoomAlertConfigService(ds, { logAction: jest.fn() } as any);
    await cfg.update({ enabled: true, thresholdMinutes: 15 }, null);
    svc = new EmptyRoomAlertService(ds, cfg, {
      createNotification: async (d: any) => {
        sent.push(d);
        const [r] = await q(
          `INSERT INTO notifications (notification_type, channel, content) VALUES ($1,'in_app',$2) RETURNING id`,
          [d.notificationType, d.content],
        );
        return r;
      },
    } as any);
  });
  const ago = (min: number) => new Date(Date.now() - min * 60000);
  // Điền giá trị cho cột NOT NULL không có mặc định nếu thiếu.
  async function ins(t: string, v: Record<string, unknown>) {
    const k = Object.keys(v);
    await q(
      `INSERT INTO ${t} (${k.join(',')}) VALUES (${k.map((_, i) => '$' + (i + 1)).join(',')})`,
      Object.values(v),
    );
  }
  const face = (ch: number, user: string | null, min: number) =>
    ins('iot_device_events', {
      device_id: DEV,
      event_type: 'ivss_face_event',
      event_time: ago(min),
      payload_json: JSON.stringify({ channelId: ch, userId: user }),
    });

  it('mặc định tắt', async () => {
    await q(`DELETE FROM system_configs WHERE config_key LIKE 'empty_room%'`);
    expect(await cfg.get()).toEqual({ enabled: false, thresholdMinutes: 15 });
    expect(await svc.scan()).toBeNull();
  });
  it('báo một lần cho chủ trì + thư ký, rồi đóng khi có người', async () => {
    expect(await svc.scan()).toMatchObject({ alerted: 1 });
    expect(sent[0].recipientUserIds.sort()).toEqual([U(1), U(2)]);
    expect(await svc.scan()).toMatchObject({ alerted: 0, closed: 0 });
    expect(sent).toHaveLength(1);
    await face(7, U(2), 0);
    expect(await svc.scan()).toMatchObject({ closed: 1, alerted: 0 });
    expect((await events())[0].j.closeReason).toBe('occupied');
    expect((await q(`SELECT content FROM notifications`))[0].content).toContain(
      'Đã đóng: Đã ghi nhận người dự.',
    );
  });
  it('người ngoài danh sách đi ngang không tính; điểm danh thì tính, trừ bản ghi đã hủy', async () => {
    await face(7, U(3), 1);
    await face(7, null, 1);
    await ins('attendance_records', {
      meeting_id: M,
      user_id: U(2),
      is_present: true,
      attendance_status: 'invalidated',
    });
    expect(await svc.scan()).toMatchObject({ alerted: 1 });
    await q(`UPDATE attendance_records SET attendance_status='present'`);
    expect(await svc.scan()).toMatchObject({ closed: 1 });
  });
  it('chưa tới ngưỡng, phòng không thiết bị, họp không có danh sách: không xét', async () => {
    await q(`UPDATE meetings SET start_time = now() - interval '10 minutes'`);
    expect((await svc.scan())!.scanned).toBe(0);
    await q(
      `UPDATE meetings SET start_time = now() - interval '20 minutes', attendance_enabled=false`,
    );
    expect((await svc.scan())!.scanned).toBe(0);
    await q(`UPDATE meetings SET attendance_enabled=true`);
    await q(
      `DELETE FROM system_configs WHERE config_key='ivss.channel_room_map'`,
    );
    expect((await svc.scan())!.scanned).toBe(0);
  });
  it('camera mất kết nối hoặc hệ nhận diện ngừng: không đủ dữ liệu, có lại thì báo', async () => {
    await q(`UPDATE iot_devices SET status='offline'`);
    expect(await svc.scan()).toMatchObject({ insufficient: 1, alerted: 0 });
    expect(await svc.scan()).toMatchObject({ insufficient: 0 });
    expect(sent).toHaveLength(0);
    await q(`UPDATE iot_devices SET status='online'`);
    await q(
      `UPDATE iot_device_events SET event_time = now() - interval '2 hours'`,
    );
    expect(await svc.scan()).toMatchObject({ alerted: 0 });
    await ins('attendance_kiosks', {
      room_id: ROOM,
      device_hash: 'x',
      last_seen_at: new Date(),
    });
    expect(await svc.scan()).toMatchObject({ alerted: 1 });
  });
  it('phòng được camera phục vụ thêm cũng được xét', async () => {
    await q(`UPDATE meetings SET room_id=$1`, [ROOM2]);
    expect(await svc.scan()).toMatchObject({ alerted: 1 });
  });
  it('chủ trì không khớp tài khoản: gửi thêm quản trị', async () => {
    await q(`UPDATE meetings SET organizer_id=$1`, [U(4)]);
    await svc.scan();
    expect(sent[0].recipientUserIds.sort()).toEqual([U(2), U(3)]);
  });
  it('VPĐT đổi phòng: đóng cái cũ, xét lại phòng mới; hết giờ thì đóng ended_empty', async () => {
    await svc.scan();
    await q(`UPDATE meetings SET room_id=$1`, [ROOM2]);
    expect(await svc.scan()).toMatchObject({ closed: 1, alerted: 1 });
    await q(
      `UPDATE meetings SET end_time = now() - interval '1 minute', status='completed'`,
    );
    expect(await svc.scan()).toMatchObject({ closed: 1, alerted: 0 });
    expect((await events()).map((e: any) => e.j.closeReason).sort()).toEqual([
      'ended_empty',
      'schedule_changed',
    ]);
    expect((await q(`SELECT status FROM meetings`))[0].status).toBe(
      'completed',
    );
  });
  it('gửi thông báo lỗi thì phút sau thử lại', async () => {
    const ok = (svc as any).notifications;
    (svc as any).notifications = {
      createNotification: async () => {
        throw new Error('x');
      },
    };
    expect(await svc.scan()).toMatchObject({ alerted: 0 });
    expect(await events()).toHaveLength(0);
    (svc as any).notifications = ok;
    expect(await svc.scan()).toMatchObject({ alerted: 1 });
  });
});
