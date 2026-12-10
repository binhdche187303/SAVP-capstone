import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min, ValidateNested } from 'class-validator';

export class VisitorScanSampleDto {
  @IsIn(['front', 'left', 'right', 'up', 'down']) pose!: string;
  @IsString() @MaxLength(3_200_000) photo!: string;
}

/** Dữ liệu khách: mọi trường tùy chọn ở tầng cấu trúc; nghiệp vụ kiểm ở `validateVisitPayload` (thông điệp trùng FE). */
export class VisitorInfoDto {
  @IsOptional() @IsString() @MaxLength(150) fullName?: string;
  @IsOptional() @IsString() @MaxLength(30) idNumber?: string;
  @IsOptional() @IsString() @MaxLength(30) phone?: string;
  @IsOptional() @IsString() @MaxLength(255) email?: string;
  @IsOptional() @IsString() @MaxLength(200) organization?: string;
  @IsOptional() @IsString() @MaxLength(16) plateNumber?: string;
  /** Data URL ảnh khuôn mặt; ≤ 2 MB sau giải mã, chỉ JPEG/PNG. */
  @IsOptional() @IsString() @MaxLength(3_200_000) photo?: string | null;
  /** Bộ ảnh quét đầy đủ; mỗi tư thế xuất hiện đúng một lần. */
  @IsOptional() @IsArray() @ArrayMinSize(5) @ArrayMaxSize(5)
  @ValidateNested({ each: true }) @Type(() => VisitorScanSampleDto)
  faceScan?: VisitorScanSampleDto[];
  /** Khách đã xác thực và muốn dùng lại Face ID đã lưu. */
  @IsOptional() @IsBoolean() reuseFaceProfile?: boolean;
}

export class PublicRegistrationDto {
  @IsOptional() @ValidateNested() @Type(() => VisitorInfoDto) visitor?: VisitorInfoDto;
  @IsOptional() @IsString() hostId?: string;
  @IsOptional() @IsString() @MaxLength(120) purpose?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(50) companions?: number;
  @IsOptional() @IsString() scheduledFrom?: string;
  @IsOptional() @IsString() scheduledTo?: string;
  @IsOptional() @IsBoolean() consent?: boolean;
}

/** Tạo lượt nội bộ: lễ tân (walk_in, chọn người được gặp) hoặc người được gặp mời khách (host_invite). */
export class CreateVisitDto extends PublicRegistrationDto {
  @IsIn(['walk_in', 'host_invite']) channel!: 'walk_in' | 'host_invite';
  /** Khu được phép; bỏ trống = khu mặc định (mọi khu `open`). */
  @IsOptional() @IsArray() @IsString({ each: true }) zoneIds?: string[];
}
