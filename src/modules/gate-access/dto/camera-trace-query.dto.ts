import type { FilterSelection } from '../../../common/utils/filter-selection.js';
import { Type } from 'class-transformer';
import { IsDateString, IsIn, IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min } from 'class-validator';

/**
 * CameraTraceQueryDto — query cho GET /campus/camera-trace.
 * Phải có ít nhất một trong `groupId` / `deviceId` / `zoneId` (service kiểm); nếu đưa nhiều
 * điều kiện thì lấy giao (camera thuộc nhóm VÀ nằm trong khu vực).
 */
export class CameraTraceQueryDto {
  @IsOptional()
  @IsUUID('all', { each: true })
  groupId?: FilterSelection<string>;

  @IsOptional()
  @IsUUID('all', { each: true })
  deviceId?: FilterSelection<string>;

  @IsOptional()
  @IsUUID('all', { each: true })
  zoneId?: FilterSelection<string>;

  /** Mốc bắt đầu (ISO 8601, có giờ). */
  @IsDateString()
  from!: string;

  /** Mốc kết thúc (ISO 8601, có giờ). */
  @IsDateString()
  to!: string;

  /** Lọc loại sự kiện trên TOÀN BỘ kết quả (không chỉ trang hiện tại). */
  @IsOptional()
  @IsIn(['gate', 'meeting', 'zone'], { each: true })
  kind?: FilterSelection<'gate' | 'meeting' | 'zone'>;

  /** Hướng: in = vào (in/enter), out = ra (out/exit/leave), other = còn lại (xuất hiện/rời đi…). */
  @IsOptional()
  @IsIn(['in', 'out', 'other'], { each: true })
  direction?: FilterSelection<'in' | 'out' | 'other'>;

  /** Đối tượng: person = người đã nhận diện, vehicle = chỉ có biển số, unknown = không nhận diện được. */
  @IsOptional()
  @IsIn(['person', 'vehicle', 'unknown'], { each: true })
  subject?: FilterSelection<'person' | 'vehicle' | 'unknown'>;

  /** Tìm theo tên / mã nhân sự / biển số trên toàn bộ kết quả. */
  @IsOptional()
  @IsString()
  @MaxLength(100)
  q?: string;

  /** Cột sắp xếp (mặc định time). */
  @IsOptional()
  @IsIn(['time', 'person', 'event', 'camera', 'zone'])
  sortBy?: 'time' | 'person' | 'event' | 'camera' | 'zone';

  /** Chiều sắp xếp (mặc định desc = mới nhất trước). */
  @IsOptional()
  @IsIn(['asc', 'desc'])
  sortDir?: 'asc' | 'desc';

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(500)
  limit?: number;
}
