import {
  IsString,
  IsEnum,
  IsNotEmpty,
  MaxLength,
  IsOptional,
  IsIP,
  IsMACAddress,
  ValidateIf,
  IsArray,
  ArrayMaxSize,
  IsUUID,
} from 'class-validator';
import { Expose, Transform } from 'class-transformer';
import { IoTDeviceType } from '../entities/iot-device.entity.js';
import { normalizeMacAddress } from '../../../common/utils/mac.util.js';

/**
 * UpdateIotDeviceDto (IOT-011)
 *
 * Allowlist thông tin định danh, loại, tag và kết nối: device_name, ip_address, mac_address,
 * network_identifier. Map snake_case (API) <-> camelCase (class) bằng @Expose.
 *
 * - 3 trường kết nối (ip/mac/network): @IsOptional + @ValidateIf(v !== null) ->
 *   vắng mặt hoặc null đều hợp lệ; null = xóa giá trị (set NULL).
 * - device_name (cột NOT NULL): KHÔNG @IsOptional. @ValidateIf(undefined-only) ->
 *   vắng mặt thì bỏ qua, nhưng nếu gửi null -> rơi vào @IsString/@IsNotEmpty -> 400.
 */
export class UpdateIotDeviceDto {
  @Expose({ name: 'reason' })
  @IsOptional()
  @Transform(({ value }) => typeof value === 'string' ? value.trim() : value)
  @IsString()
  @IsNotEmpty()
  @MaxLength(1000)
  reason?: string;

  @Expose({ name: 'device_code' })
  @ValidateIf((_o, value) => value !== undefined)
  @Transform(({ value }) => typeof value === 'string' ? value.trim() : value)
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  deviceCode?: string;

  @Expose({ name: 'device_type' })
  @ValidateIf((_o, value) => value !== undefined)
  @IsEnum(IoTDeviceType)
  deviceType?: IoTDeviceType;

  @Expose({ name: 'device_name' })
  @ValidateIf((o: UpdateIotDeviceDto) => o.deviceName !== undefined)
  @IsString()
  @IsNotEmpty()
  @MaxLength(150)
  deviceName?: string;

  @Expose({ name: 'ip_address' })
  @IsOptional()
  @ValidateIf((_o, value) => value !== null)
  @IsIP()
  ipAddress?: string | null;

  @Expose({ name: 'mac_address' })
  @IsOptional()
  @Transform(({ value }) =>
    // Giữ nguyên undefined (field vắng mặt) để KHÔNG biến thành null;
    // chỉ normalize khi có chuỗi. null = xóa MAC.
    value === undefined
      ? undefined
      : value === null
        ? null
        : normalizeMacAddress(value),
  )
  @ValidateIf((_o, value) => value !== null)
  @IsMACAddress()
  macAddress?: string | null;

  @Expose({ name: 'network_identifier' })
  @IsOptional()
  @ValidateIf((_o, value) => value !== null)
  @IsString()
  @MaxLength(150)
  networkIdentifier?: string | null;

  @Expose({ name: 'tags' })
  @IsOptional()
  @Transform(({ value }) =>
    Array.isArray(value)
      ? [
          ...new Set(
            value.map((v: unknown) => String(v ?? '').trim()).filter(Boolean),
          ),
        ]
      : value,
  )
  @IsArray()
  @ArrayMaxSize(10)
  @IsString({ each: true })
  @MaxLength(60, { each: true })
  tags?: string[];

  /**
   * Phòng phụ camera quét được (camera góc nhìn nhiều phòng): lưu metadata_json.served_room_ids,
   * điểm danh cuộc họp ở các phòng này cũng nhận sự kiện của camera. Phòng chính vẫn là room_id.
   */
  @Expose({ name: 'served_room_ids' })
  @IsOptional()
  @Transform(({ value }) =>
    Array.isArray(value)
      ? [...new Set(value.map((v: unknown) => String(v ?? '').trim()).filter(Boolean))]
      : value,
  )
  @IsArray()
  @ArrayMaxSize(10)
  @IsUUID('all', { each: true })
  servedRoomIds?: string[];
}
