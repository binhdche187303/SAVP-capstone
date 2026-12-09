import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsUUID, IsIn, IsOptional, ValidateIf } from 'class-validator';
import { Expose } from 'class-transformer';
import { CreateVehicleRegistrationDto } from './create-vehicle-registration.dto.js';

/**
 * AdminCreateVehicleRegistrationDto (VPR-001 / UC1) — body route ADMIN đăng ký hộ user bất kỳ.
 *
 * Chủ sở hữu cá nhân cần user_id; xe nhà trường không gắn tài khoản. Route admin gate THẬT
 * (PermissionsGuard + @RequirePermissions('anpr.vehicle.admin_register')) — SEC-01.
 */
export class AdminCreateVehicleRegistrationDto extends CreateVehicleRegistrationDto {
  @ApiPropertyOptional({
    name: 'user_id',
    description: 'Tài khoản chủ xe, bắt buộc với xe cá nhân',
  })
  @Expose({ name: 'user_id' })
  @ValidateIf(
    (o: AdminCreateVehicleRegistrationDto) =>
      o.ownerType !== 'school' || o.userId != null,
  )
  @IsUUID()
  userId?: string;

  @ApiPropertyOptional({
    name: 'owner_type',
    enum: ['personal', 'school'],
    default: 'personal',
  })
  @Expose({ name: 'owner_type' })
  @IsOptional()
  @IsIn(['personal', 'school'])
  ownerType?: 'personal' | 'school';
}
