/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-return */
import { DataSource } from 'typeorm';
import { VehicleUnknownService } from './vehicle-unknown.service.js';

const row = (over: any = {}) => ({
  id: 'evt-1',
  plate_number: '30A12345',
  channel_id: 5,
  direction: 'enter',
  event_time: new Date('2026-06-25T09:00:00.000Z'),
  utc: '2026-06-25T09:00:00.000Z',
  plate_color: 'white',
  vehicle_type: 'car',
  is_blacklisted: false,
  list_type: null,
  ...over,
});

describe('VehicleUnknownService (VUN-001 / UC6)', () => {
  let service: VehicleUnknownService;
  let dsMock: any;
  let captured: Array<{ sql: string; params: any[] }>;

  // total = COUNT, rows = SELECT ... event_time DESC.
  const wire = (rows: any[] = [row()], total = 1) => {
    captured = [];
    dsMock.manager.query.mockImplementation((sql: string, params: any[]) => {
      captured.push({ sql, params });
      if (sql.includes('AS stat_total')) return Promise.resolve([{ total }]);
      return Promise.resolve(rows);
    });
  };

  const countCall = () => captured.find((c) => c.sql.includes('AS stat_total'));
  const rowsCall = () =>
    captured.find((c) =>
      c.sql.includes('ORDER BY iot_device_events.event_time DESC'),
    );

  const q = (over: any = {}) => ({ page: 1, limit: 20, ...over });

  beforeEach(() => {
    dsMock = { manager: { query: jest.fn() } };
    service = new VehicleUnknownService(dsMock as DataSource);
  });

  it('list: map đúng 10 field + meta (total=25 limit=20 → totalPages=2)', async () => {
    wire([row()], 25);
    const r = await service.listUnknown(q());
    expect(r.items[0]).toEqual({
      id: 'evt-1',
      plateNumber: '30A12345',
      channelId: 5,
      direction: 'enter',
      eventTime: new Date('2026-06-25T09:00:00.000Z'),
      utc: '2026-06-25T09:00:00.000Z',
      plateColor: 'white',
      vehicleType: 'car',
      isBlacklisted: false,
      listType: null,
    });
    expect(r.meta).toEqual({ page: 1, limit: 20, total: 25, totalPages: 2 });
  });

  // ── B4 (FIX 2026-08-11): UI đọc gateDirection (ưu tiên) thay vì direction thô ──
  describe('B4: direction ưu tiên gateDirection, fallback direction (COALESCE)', () => {
    it("channel CÓ channel_direction_map ghi đè → SQL ưu tiên payload_json->>'gateDirection' TRƯỚC payload_json->>'direction' trong COALESCE", async () => {
      wire();
      await service.listUnknown(q());
      const sql = rowsCall()!.sql;
      expect(sql).toContain('COALESCE(');
      const gateIdx = sql.indexOf("payload_json->>'gateDirection'");
      const dirIdx = sql.indexOf("payload_json->>'direction'");
      expect(gateIdx).toBeGreaterThan(-1);
      expect(dirIdx).toBeGreaterThan(-1);
      expect(gateIdx).toBeLessThan(dirIdx); // gateDirection đứng TRƯỚC trong COALESCE → ưu tiên
    });

    it('channel KHÔNG có channel_direction_map → hiện đúng như cũ, không đổi', async () => {
      wire([row({ direction: 'enter' })]);
      const r = await service.listUnknown(q());
      expect(r.items[0].direction).toBe('enter');
    });

    it('dữ liệu CŨ (event ghi TRƯỚC fix này, payload KHÔNG có key gateDirection) → COALESCE fallback về direction gốc, không lỗi/không hiện trống', async () => {
      wire([row({ direction: 'leave' })]);
      const r = await service.listUnknown(q());
      expect(r.items[0].direction).toBe('leave');
    });
  });

  // ── id (F-F fix): FE dùng để gọi GET ivss/device-events/:id/snapshot ──
  it('id: SELECT có cột id + output item.id khớp đúng iot_device_events.id', async () => {
    wire([row({ id: 'a1b2c3d4-1111-2222-3333-444455556666' })]);
    const r = await service.listUnknown(q());
    expect(rowsCall()!.sql).toMatch(/SELECT iot_device_events\.id,/);
    expect(r.items[0].id).toBe('a1b2c3d4-1111-2222-3333-444455556666');
  });

  it('C1-isolation: SQL chứa event_type IN (ivss/camera_vehicle_event) + matchState=unmatched (KHÔNG face)', async () => {
    wire();
    await service.listUnknown(q());
    const { sql, params } = rowsCall()!;
    expect(sql).toContain('iot_device_events.event_type = $1');
    expect(sql).toContain('iot_device_events.event_type = $2');
    expect(params.slice(0, 2)).toEqual([
      'ivss_vehicle_event',
      'camera_vehicle_event',
    ]);
    expect(sql).toContain(
      "iot_device_events.payload_json->>'matchState' = 'unmatched'",
    );
    expect(sql).not.toContain('face_verify');
    expect(sql).not.toContain('face_stranger');
  });

  it("JSON path TOP-LEVEL: payload_json->>'plateNumber' (1 mũi tên, KHÔNG nest)", async () => {
    wire();
    await service.listUnknown(q());
    const sql = rowsCall()!.sql;
    expect(sql).toContain("iot_device_events.payload_json->>'plateNumber'");
    expect(sql).not.toContain('extracted_fields');
  });

  it('channelId cast ::int', async () => {
    wire();
    await service.listUnknown(q());
    expect(rowsCall()!.sql).toContain(
      "(iot_device_events.payload_json->>'channelId')::int",
    );
  });

  // ── isBlacklisted/listType (recon 2026-08-08, R1-R3): LEFT JOIN security_alerts
  // qua FK source_event_id → iot_device_events.id (mirror VehicleHistoryService) ──
  describe('isBlacklisted/listType (LATERAL vehicle_control_list theo biển + thời điểm)', () => {
    it('STT 19: SQL lấy cờ từ vehicle_control_list theo biển + thời điểm (KHÔNG còn JOIN security_alerts)', async () => {
      wire();
      await service.listUnknown(q());
      const sql = rowsCall()!.sql;
      expect(sql).not.toContain('security_alerts');
      expect(sql).toContain('LEFT JOIN LATERAL');
      expect(sql).toContain('FROM vehicle_control_list vcl');
      expect(sql).toContain(
        "vcl.plate_number = iot_device_events.payload_json->>'plateNumber'",
      );
      expect(sql).toContain('vcl.active = true');
      // Dòng phải TỒN TẠI tại thời điểm xe qua (không gắn cờ ngược cho lượt cũ).
      expect(sql).toContain('vcl.created_at <= iot_device_events.event_time');
      expect(sql).toContain(
        'vcl.deleted_at IS NULL OR vcl.deleted_at > iot_device_events.event_time',
      );
      // DATA-02: blocklist ưu tiên hơn watchlist (alphabet ASC, mirror checkControlList).
      expect(sql).toContain('ORDER BY vcl.list_type ASC');
      expect(sql).toContain('vcl.list_type IS NOT NULL');
    });

    it('DONE: biển nằm trong control-list tại thời điểm xe qua → isBlacklisted=true, listType từ DB', async () => {
      wire([row({ is_blacklisted: true, list_type: 'blocklist' })]);
      const r = await service.listUnknown(q());
      expect(r.items[0].isBlacklisted).toBe(true);
      expect(r.items[0].listType).toBe('blocklist');
    });

    it('DONE: biển KHÔNG trong control-list → isBlacklisted=false, listType=null', async () => {
      wire([row({ is_blacklisted: false, list_type: null })]);
      const r = await service.listUnknown(q());
      expect(r.items[0].isBlacklisted).toBe(false);
      expect(r.items[0].listType).toBeNull();
    });
  });

  // $1, $2 luôn là 2 event_type xe (ivss_vehicle_event, camera_vehicle_event).
  describe('time-range build động + bind index đúng (4 tổ hợp)', () => {
    it('không-from-không-to → KHÔNG event_time, params=[types,limit,offset]', async () => {
      wire();
      await service.listUnknown(q({ page: 1, limit: 20 }));
      const c = rowsCall()!;
      expect(c.sql).not.toContain('event_time >=');
      expect(c.sql).not.toContain('event_time <=');
      expect(c.sql).toContain('LIMIT $3 OFFSET $4');
      expect(c.params).toEqual([
        'ivss_vehicle_event',
        'camera_vehicle_event',
        20,
        0,
      ]);
    });

    it('chỉ-from → event_time >= $3, LIMIT $4 OFFSET $5', async () => {
      wire();
      await service.listUnknown(q({ from: '2026-06-01T00:00:00.000Z' }));
      const c = rowsCall()!;
      expect(c.sql).toContain('iot_device_events.event_time >= $3');
      expect(c.sql).toContain('LIMIT $4 OFFSET $5');
      expect(c.params).toEqual([
        'ivss_vehicle_event',
        'camera_vehicle_event',
        '2026-06-01T00:00:00.000Z',
        20,
        0,
      ]);
    });

    it('chỉ-to → event_time <= $3, LIMIT $4 OFFSET $5', async () => {
      wire();
      await service.listUnknown(q({ to: '2026-06-30T00:00:00.000Z' }));
      const c = rowsCall()!;
      expect(c.sql).toContain('iot_device_events.event_time <= $3');
      expect(c.sql).toContain('LIMIT $4 OFFSET $5');
      expect(c.params).toEqual([
        'ivss_vehicle_event',
        'camera_vehicle_event',
        '2026-06-30T00:00:00.000Z',
        20,
        0,
      ]);
    });

    it('cả-hai → >= $3 AND <= $4, LIMIT $5 OFFSET $6 (bind index không lệch)', async () => {
      wire();
      await service.listUnknown(
        q({ from: '2026-06-01T00:00:00.000Z', to: '2026-06-30T00:00:00.000Z' }),
      );
      const c = rowsCall()!;
      expect(c.sql).toContain('iot_device_events.event_time >= $3');
      expect(c.sql).toContain('iot_device_events.event_time <= $4');
      expect(c.sql).toContain('LIMIT $5 OFFSET $6');
      expect(c.params).toEqual([
        'ivss_vehicle_event',
        'camera_vehicle_event',
        '2026-06-01T00:00:00.000Z',
        '2026-06-30T00:00:00.000Z',
        20,
        0,
      ]);
      // Câu đếm dùng CÙNG WHERE params (KHÔNG limit/offset).
      expect(countCall()!.params).toEqual([
        'ivss_vehicle_event',
        'camera_vehicle_event',
        '2026-06-01T00:00:00.000Z',
        '2026-06-30T00:00:00.000Z',
      ]);
    });
  });

  it('list rỗng: COUNT 0 + rows [] → data:[], meta.total=0, totalPages=0', async () => {
    wire([], 0);
    const r = await service.listUnknown(q());
    expect(r.items).toEqual([]);
    expect(r.meta.total).toBe(0);
    expect(r.meta.totalPages).toBe(0);
  });

  it('pagination: page=2 limit=20 → LIMIT 20 OFFSET 20', async () => {
    wire();
    await service.listUnknown(q({ page: 2, limit: 20 }));
    expect(rowsCall()!.params.slice(-2)).toEqual([20, 20]);
  });

  it('query rỗng (KHÔNG page/limit) → default 1/20; COUNT [] → total 0', async () => {
    dsMock.manager.query.mockImplementation((sql: string) => {
      if (sql.includes('AS stat_total')) return Promise.resolve([]); // empty → ?? 0
      return Promise.resolve([]);
    });
    const r = await service.listUnknown({} as any);
    expect(r.meta.page).toBe(1);
    expect(r.meta.limit).toBe(20);
    expect(r.meta.total).toBe(0);
  });

  it('SEC-03/read-only: chỉ SELECT/COUNT (KHÔNG INSERT/UPDATE/DELETE)', async () => {
    wire();
    await service.listUnknown(q({ from: '2026-06-01T00:00:00.000Z' }));
    for (const c of captured) {
      expect(c.sql).toMatch(/^\s*(SELECT|WITH)/);
      expect(c.sql).not.toMatch(/\b(INSERT|UPDATE|DELETE)\b/i);
      // giá trị from qua bind param, KHÔNG nối chuỗi vào SQL.
      expect(c.sql).not.toContain('2026-06-01');
    }
  });

  // ── Bộ lọc + thẻ số liệu của tab "Biển số lạ" ──
  describe('bộ lọc biển số / hướng / danh sách kiểm soát + stats', () => {
    it('q: chuẩn hoá biển số (bỏ dấu gạch/chấm, viết hoa) và bind qua tham số', async () => {
      wire();
      await service.listUnknown(q({ q: '59m-323.27' }));
      const c = rowsCall()!;
      expect(c.sql).toContain("REGEXP_REPLACE(UPPER(COALESCE(iot_device_events.payload_json->>'plateNumber', '')), '[^A-Z0-9]', '', 'g') LIKE $3");
      expect(c.params[2]).toBe('%59M32327%');
      expect(c.sql).not.toContain('59M32327');
    });

    it('direction=in: khớp cả in/enter/entry (gateDirection ưu tiên)', async () => {
      wire();
      await service.listUnknown(q({ direction: 'in' }));
      const c = rowsCall()!;
      expect(c.sql).toContain('= ANY($3::text[])');
      expect(c.params[2]).toEqual(['in', 'enter', 'entry']);
    });

    it('flag=controlled: câu đếm và câu trang cùng lọc theo danh sách kiểm soát', async () => {
      wire();
      await service.listUnknown(q({ flag: 'controlled' }));
      expect(countCall()!.sql).toContain('vehicle_control_list');
      expect(countCall()!.sql).toContain('vcl.list_type IS NOT NULL');
      expect(rowsCall()!.sql).toContain('vcl.list_type IS NOT NULL');
    });

    const counts = {
      total: 5,
      stat_total: 8,
      stat_controlled: 1,
      distinct_plates: 7,
      repeat_plates: 1,
      dir_all: 9,
      dir_in: 6,
      dir_out: 3,
      view_distinct: 4,
      view_repeat: 2,
      plate_groups: 4,
      plate_groups_repeat: 2,
    };
    const wireCounts = () => {
      captured = [];
      dsMock.manager.query.mockImplementation((sql: string, params: any[]) => {
        captured.push({ sql, params });
        return Promise.resolve(
          sql.includes('AS stat_total') ? [counts] : [row({ sighting_count: 2 })],
        );
      });
    };

    it('một câu đếm trả đủ tổng, thẻ số liệu và số cạnh các ô lọc', async () => {
      wireCounts();
      const r = await service.listUnknown(q({ direction: 'in', flag: 'controlled' }));
      expect(captured).toHaveLength(2);
      expect(r.meta.total).toBe(5);
      expect(r.stats).toEqual({ total: 8, controlled: 1, distinctPlates: 7, repeatPlates: 1 });
      expect(r.facets).toEqual({
        direction: { all: 9, in: 6, out: 3 },
        flag: { all: 8, controlled: 1, normal: 7 },
        view: { all: 5, distinct: 4, repeat: 2 },
      });
    });

    it('lật trang → không đếm lại', async () => {
      wireCounts();
      await service.listUnknown(q());
      await service.listUnknown(q({ page: 2 }));
      expect(captured.filter((c) => c.sql.includes('AS stat_total'))).toHaveLength(1);
    });

    it.each([['distinct', 4], ['repeat', 2]])('view=%s: mỗi biển một dòng, tổng là số biển', async (view, total) => {
      wireCounts();
      const r = await service.listUnknown(q({ view }));
      expect(rowsCall()!.sql).toContain('DISTINCT ON (scoped.plate)');
      expect(rowsCall()!.sql.includes('WHERE scoped.sighting_count > 1')).toBe(view === 'repeat');
      expect(r.meta.total).toBe(total);
      expect(r.items[0].sightingCount).toBe(2);
    });

    it('cắt trang TRƯỚC khi dò tên cổng, camera', async () => {
      wire();
      await service.listUnknown(q());
      const sql = rowsCall()!.sql;
      const inner = sql.slice(sql.indexOf('FROM ('), sql.indexOf('LIMIT $3 OFFSET $4'));
      expect(inner).toContain('iot_device_events.event_type = $1');
      expect(inner).not.toMatch(/zones|system_configs|vehicle_control_list/);
    });

    it('không có view → không gom theo biển, item không có sightingCount', async () => {
      wire();
      const r = await service.listUnknown(q());
      expect(rowsCall()!.sql).not.toContain('DISTINCT ON');
      expect(r.items[0]).not.toHaveProperty('sightingCount');
    });
  });
});
