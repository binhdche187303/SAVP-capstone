import { Injectable, Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { HgvisionCameraService } from './hgvision-camera.service.js';
import { dahuaForceH264 } from './dahua-codec.util.js';
import {
  ImportHgCameraRowDto,
  ImportHgCamerasDto,
} from './dto/import-hg-cameras.dto.js';

/** Khu vực theo bản vẽ Final KTL — tiền tố mã camera (cột "Tên kí hiệu") → zone. */
export interface ImportZoneDef {
  code: string;
  name: string;
  type: string;
  building: string | null;
  floor: string | null;
}

const ZONE_BY_PREFIX: Array<[RegExp, ImportZoneDef]> = [
  [
    /^G-\d+$/i,
    {
      code: 'A1_G',
      name: 'Khối A1 – Tầng trệt',
      type: 'corridor',
      building: 'A1',
      floor: 'G',
    },
  ],
  [
    /^T1-\d+$/i,
    {
      code: 'A1_L1',
      name: 'Khối A1 – Lầu 1',
      type: 'corridor',
      building: 'A1',
      floor: '1',
    },
  ],
  [
    /^T2-\d+$/i,
    {
      code: 'A1_L2',
      name: 'Khối A1 – Lầu 2',
      type: 'corridor',
      building: 'A1',
      floor: '2',
    },
  ],
  [
    /^HT-\d+$/i,
    {
      code: 'A2_L1',
      name: 'Hội trường – Lầu 1',
      type: 'lobby',
      building: 'A2',
      floor: '1',
    },
  ],
  [
    /^B1-\d+$/i,
    {
      code: 'B1_G',
      name: 'Khối B1 – Tầng trệt',
      type: 'corridor',
      building: 'B1',
      floor: 'G',
    },
  ],
  [
    /^Gate1-\d+$/i,
    {
      code: 'GATE_1',
      name: 'Cổng 1',
      type: 'gate',
      building: null,
      floor: null,
    },
  ],
  [
    /^Gate2-\d+$/i,
    {
      code: 'GATE_2',
      name: 'Cổng 2',
      type: 'gate',
      building: null,
      floor: null,
    },
  ],
  [
    /^Gate2A-\d+$/i,
    {
      code: 'GATE_2A',
      name: 'Cổng 2A',
      type: 'gate',
      building: null,
      floor: null,
    },
  ],
  [
    /^Gate3-\d+$/i,
    {
      code: 'GATE_3',
      name: 'Cổng 3',
      type: 'gate',
      building: null,
      floor: null,
    },
  ],
];

// Giữ tên nguồn cũ để dùng lại các ánh xạ kênh khi thêm lại trên HGVision.
const LEGACY_CAMERA_NAMES: Record<string, string> = {
  'HGVISION-IT-ROOM': 'Camera phong IT',
  'HGVISION-SECURITY-LOBBY': 'Camera sanh bao ve',
  'HGVISION-GATE-1-OUT': 'Cong 1 huong ra',
  'HGVISION-GATE-1-IN': 'Cong 1 huong vao',
  'HGVISION-GATE-2-IN': 'Cong 2 huong vao',
  'HGVISION-CAMERA-2': 'Camera 2',
};
const LEGACY_CHANNELS: Record<string, number> = {
  'HGVISION-IT-ROOM': 6,
  'HGVISION-SECURITY-LOBBY': 2,
  'HGVISION-GATE-1-OUT': 3,
  'HGVISION-GATE-1-IN': 4,
  'HGVISION-GATE-2-IN': 5,
  'HGVISION-CAMERA-2': 7,
};

export const zoneForCode = (code: string): ImportZoneDef | null => {
  const trimmed = code.trim();
  const key = trimmed.toUpperCase();
  if (key.startsWith('HGVISION-GATE-') && LEGACY_CAMERA_NAMES[key]) {
    return { code: key === 'HGVISION-GATE-2-IN' ? 'GATE_SIDE' : 'GATE_MAIN',
      name: key === 'HGVISION-GATE-2-IN' ? 'Cổng phụ' : 'Cổng chính',
      type: 'gate', building: null, floor: null };
  }
  const lookup = ['HGVISION-IT-ROOM', 'HGVISION-SECURITY-LOBBY'].includes(key) ? 'T1-1' : trimmed;
  return ZONE_BY_PREFIX.find(([re]) => re.test(lookup))?.[1] ?? null;
};

const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

export interface ImportRowResult {
  row: number;
  code: string;
  ip: string | null;
  zone: string | null;
  action: 'create' | 'update' | 'error';
  hg: 'created' | 'exists' | 'skipped' | 'failed' | null;
  message?: string;
}

/**
 * Import camera từ file Excel bản vẽ Final (CameraAI.xlsx):
 *  - Mỗi dòng → thiết bị SAVP (device_code = mã camera), gán khu vực theo tiền tố mã.
 *  - Trùng mã hoặc IP → cập nhật thiết bị đó (không tạo trùng).
 *  - pushToHg → thêm camera sang HGVision qua ONVIF nếu bên đó chưa có tên này.
 *  - Mật khẩu camera chỉ chuyển sang HGVision, KHÔNG lưu ở SAVP.
 * Lỗi 1 dòng không chặn các dòng khác.
 */
@Injectable()
export class HgvisionCameraImportService {
  private readonly logger = new Logger(HgvisionCameraImportService.name);
  /** Tách ra field để test mock được. */
  forceH264 = dahuaForceH264;
  /** Đổi codec qua CGI làm camera Dahua khởi động lại encoder vài giây → ONVIF lỗi tạm. */
  onvifRetryDelayMs = 5000;
  onvifRetries = 3;

  constructor(
    private readonly dataSource: DataSource,
    private readonly cameras: HgvisionCameraService,
  ) {}

  async import(dto: ImportHgCamerasDto): Promise<{
    dryRun: boolean;
    summary: Record<string, number>;
    rows: ImportRowResult[];
  }> {
    const dryRun = dto.dryRun ?? true;
    const pushToHg = dto.pushToHg ?? false;
    const seen = new Set<string>();
    let hgNames: Set<string> | null = null;
    if (pushToHg && !dryRun) {
      try {
        hgNames = new Set(
          (await this.cameras.listCameras()).map((c) => c.name.toLowerCase()),
        );
      } catch (e) {
        this.logger.warn(
          `Không đọc được danh sách camera HGVision: ${(e as Error).message}`,
        );
      }
    }

    const results: ImportRowResult[] = [];
    for (const [i, r] of dto.rows.entries()) {
      results.push(
        await this.importRow(i + 1, r, seen, dryRun, pushToHg, hgNames),
      );
    }
    const count = (k: keyof ImportRowResult, v: string) =>
      results.filter((x) => x[k] === v).length;
    return {
      dryRun,
      summary: {
        total: results.length,
        create: count('action', 'create'),
        update: count('action', 'update'),
        error: count('action', 'error'),
        hgCreated: count('hg', 'created'),
        hgFailed: count('hg', 'failed'),
      },
      rows: results,
    };
  }

  private async importRow(
    rowNo: number,
    r: ImportHgCameraRowDto,
    seen: Set<string>,
    dryRun: boolean,
    pushToHg: boolean,
    hgNames: Set<string> | null,
  ): Promise<ImportRowResult> {
    const code = (r.code ?? '').trim();
    const sourceName = LEGACY_CAMERA_NAMES[code.toUpperCase()] ?? code;
    const sourceKey = sourceName.toLowerCase();
    const ip = (r.ip ?? '').trim() || null;
    let zone = zoneForCode(code);
    const base = { row: rowNo, code, ip, zone: zone?.name ?? null, hg: null };
    const fail = (message: string): ImportRowResult => ({
      ...base,
      action: 'error',
      message,
    });

    if (!zone && !LEGACY_CAMERA_NAMES[code.toUpperCase()])
      return fail('Mã không thuộc khu vực nào (G-, T1-, T2-, HT-, B1-, Gate…)');
    if (
      !ip ||
      !IPV4.exec(ip)
        ?.slice(1)
        .every((n) => Number(n) <= 255)
    )
      return fail('IP không hợp lệ');
    const key = code.toLowerCase();
    if (seen.has(key) || seen.has(ip))
      return fail('Trùng mã hoặc IP trong file');
    seen.add(key);
    seen.add(ip);

    const existing: Array<{ id: string }> = await this.dataSource.query(
      `SELECT id FROM iot_devices
        WHERE lower(device_code) = $1 OR ip_address = $2
        ORDER BY (lower(device_code) = $1) DESC LIMIT 1`,
      [key, ip],
    );
    // Các camera cổng/thang máy giữ khu vực hiện tại, hoặc lấy từ bản đồ kênh cũ.
    // Hai camera IT/sảnh được chuyển A1 tầng 1 theo yêu cầu riêng trước đó.
    const channel = LEGACY_CHANNELS[code.toUpperCase()];
    if (channel && ![2, 6].includes(channel)) {
      const oldZones: Array<{ zone_code: string; zone_name: string; zone_type: string; building: string | null; floor: string | null }> =
        await this.dataSource.query(`SELECT zone_code, zone_name, zone_type, building, floor FROM zones
          WHERE deleted_at IS NULL AND (
            id = (SELECT zone_id FROM iot_devices WHERE id = $1::uuid)
            OR id::text IN (
              SELECT config_json->>$2 FROM system_configs
              WHERE config_key IN ('ivss.channel_presence_zone_map', 'ivss.channel_zone_map') AND is_active = true
            ))
          ORDER BY (id = (SELECT zone_id FROM iot_devices WHERE id = $1::uuid)) DESC NULLS LAST, zone_code
          LIMIT 1`, [existing[0]?.id ?? null, String(channel)]);
      if (oldZones[0]) zone = { code: oldZones[0].zone_code, name: oldZones[0].zone_name,
        type: oldZones[0].zone_type, building: oldZones[0].building, floor: oldZones[0].floor };
    }
    if (!zone) return fail('Camera thang máy chưa có khu vực; cần kiểm tra ánh xạ kênh 7 trước khi import.');
    base.zone = zone.name;
    const action = existing[0] ? 'update' : 'create';
    if (dryRun) return { ...base, action };

    try {
      const zoneId = await this.ensureZone(zone);
      const isGate = zone.type === 'gate';
      const meta = {
        source: 'hgvision',
        camera_name: sourceName,
        model: r.model?.trim() || null,
        serial: r.serial?.trim() || null,
        cabinet: r.cabinet?.trim() || null,
        drawing_no: r.drawingNo?.trim() || null,
      };
      let deviceId: string;
      if (existing[0]) {
        deviceId = existing[0].id;
        await this.dataSource.query(
          `UPDATE iot_devices
              SET device_code = $2, ip_address = $3, zone_id = $4,
                  metadata_json = COALESCE(metadata_json, '{}'::jsonb) || $5::jsonb,
                  updated_at = now()
            WHERE id = $1`,
          [existing[0].id, code, ip, zoneId, JSON.stringify(meta)],
        );
      } else {
        const ins: Array<{ id: string }> = await this.dataSource.query(
          `INSERT INTO iot_devices (device_code, device_name, device_type, zone_id, ip_address, status, metadata_json)
           VALUES ($1, $2, $3, $4, $5, 'offline', $6::jsonb) RETURNING id`,
          [
            code,
            `${code} ${zone.name}`,
            isGate ? 'door_camera' : 'ip_camera',
            zoneId,
            ip,
            JSON.stringify(meta),
          ],
        );
        deviceId = ins[0].id;
      }
      await this.ensureGroupMember(zone, zoneId, deviceId);
    } catch (e) {
      return fail(`Lỗi lưu thiết bị: ${(e as Error).message}`);
    }

    if (!pushToHg) return { ...base, action, hg: 'skipped' };
    if (!r.username?.trim() || !r.password)
      return {
        ...base,
        action,
        hg: hgNames?.has(sourceKey) ? 'exists' : 'failed',
        message: 'Thiếu tài khoản camera để thêm sang HGVision',
      };
    // CGI này chỉ dành cho Dahua trong danh sách bản vẽ. Camera cũ là
    // HIKVISION/SAMSUNG: bỏ CGI, lấy luồng và đổi codec qua ONVIF chuẩn bên dưới.
    const codec = LEGACY_CAMERA_NAMES[code.toUpperCase()]
      ? { ok: true }
      : await this.forceH264(ip, r.username.trim(), r.password);
    const warn = codec.ok ? undefined : codec.message;
    if (hgNames?.has(sourceKey))
      return {
        ...base,
        action,
        hg: 'exists',
        ...(warn ? { message: warn } : {}),
      };
    try {
      await this.createWithOnvifRetry({
        name: sourceName,
        protocol: 'ONVIF',
        ip,
        port: '80',
        username: r.username.trim(),
        password: r.password,
        forceH264: true,
        group: zone.name,
        usingAi: true,
      });
      hgNames?.add(sourceKey);
      return {
        ...base,
        action,
        hg: 'created',
        ...(warn ? { message: warn } : {}),
      };
    } catch (e) {
      return {
        ...base,
        action,
        hg: 'failed',
        message: `HGVision: ${(e as Error).message}${warn ? ` · ${warn}` : ''}`,
      };
    }
  }

  /** Thử lại khi HGVision chưa đọc được ONVIF (camera đang áp cấu hình codec mới). */
  private async createWithOnvifRetry(
    dto: Parameters<HgvisionCameraService['createCamera']>[0],
  ): Promise<void> {
    for (let i = 1; ; i++) {
      try {
        await this.cameras.createCamera(dto);
        return;
      } catch (e) {
        const code = (
          e as { getResponse?: () => { error?: { code?: string } } }
        ).getResponse?.()?.error?.code;
        if (code !== 'HGVISION_ONVIF_FAILED' || i >= this.onvifRetries) throw e;
        this.logger.warn(`ONVIF ${dto.name} lỗi, thử lại lần ${i + 1}`);
        await new Promise((r) => setTimeout(r, this.onvifRetryDelayMs * i));
      }
    }
  }

  /**
   * Nhóm camera SAVP theo khu vực (group_code = zone_code). Mỗi camera chỉ thuộc 1 nhóm khu vực —
   * gỡ khỏi nhóm khu vực khác; nhóm tự tạo tay (không gắn zone) giữ nguyên.
   */
  private async ensureGroupMember(
    z: ImportZoneDef,
    zoneId: string,
    deviceId: string,
  ): Promise<void> {
    const found: Array<{ id: string }> = await this.dataSource.query(
      `SELECT id FROM camera_groups WHERE lower(group_code) = lower($1) LIMIT 1`,
      [z.code],
    );
    let groupId = found[0]?.id;
    if (!groupId) {
      const ins: Array<{ id: string }> = await this.dataSource.query(
        `INSERT INTO camera_groups (group_code, group_name, zone_id, purpose, description)
         VALUES ($1, $2, $3, 'Giám sát khu vực', 'Tự tạo khi import camera Excel') RETURNING id`,
        [z.code, z.name, zoneId],
      );
      groupId = ins[0].id;
    }
    await this.dataSource.query(
      `DELETE FROM camera_group_members
        WHERE device_id = $1 AND group_id <> $2
          AND group_id IN (SELECT id FROM camera_groups WHERE zone_id IS NOT NULL)`,
      [deviceId, groupId],
    );
    await this.dataSource.query(
      `INSERT INTO camera_group_members (group_id, device_id) VALUES ($1, $2)
       ON CONFLICT DO NOTHING`,
      [groupId, deviceId],
    );
  }

  private async ensureZone(z: ImportZoneDef): Promise<string> {
    const found: Array<{ id: string }> = await this.dataSource.query(
      `SELECT id FROM zones WHERE zone_code = $1 AND deleted_at IS NULL LIMIT 1`,
      [z.code],
    );
    if (found[0]) return found[0].id;
    const ins: Array<{ id: string }> = await this.dataSource.query(
      `INSERT INTO zones (zone_code, zone_name, zone_type, building, floor, description)
       VALUES ($1, $2, $3, $4, $5, 'Theo bản vẽ vị trí camera KTL Final') RETURNING id`,
      [z.code, z.name, z.type, z.building, z.floor],
    );
    return ins[0].id;
  }
}
