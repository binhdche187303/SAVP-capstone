import { IsIn, IsInt, IsNotEmpty, IsOptional, IsString, Matches, Max, MaxLength, Min } from 'class-validator';
import { ZONE_TYPES } from '../constants/zone-type.constant.js';

/** Thêm loại khu vực tự định nghĩa (vd Thư viện) — chọn loại hệ thống mà nó hoạt động như. */
export class CreateZoneTypeDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(30)
  @Matches(/^[a-z0-9_-]+$/i, { message: 'Mã loại chỉ gồm chữ không dấu, số, "-" hoặc "_"' })
  type_code: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  type_name: string;

  @IsIn([...ZONE_TYPES])
  behavior: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(9999)
  sort_order?: number;
}

/** Sửa loại khu vực. Loại hệ thống chỉ đổi được tên và thứ tự. */
export class UpdateZoneTypeDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  type_name?: string;

  @IsOptional()
  @IsIn([...ZONE_TYPES])
  behavior?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(9999)
  sort_order?: number;
}
