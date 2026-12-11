import {
  IsArray,
  ArrayMaxSize,
  IsBoolean,
  IsDateString,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
} from 'class-validator';
import { Expose } from 'class-transformer';

export class VehicleChangeRequestDto {
  @IsIn(['update', 'delete', 'status'])
  action: 'update' | 'delete' | 'status';

  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  reason: string;

  @Expose({ name: 'plate_raw' })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  plateRaw?: string;

  @Expose({ name: 'vehicle_type' })
  @IsOptional()
  @IsString()
  @MaxLength(50)
  vehicleType?: string;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  note?: string;

  @Expose({ name: 'new_status' })
  @IsOptional()
  @IsIn(['active', 'disabled'])
  newStatus?: 'active' | 'disabled';
}

export class VehicleReviewDto {
  @IsIn(['approved', 'rejected'])
  decision: 'approved' | 'rejected';

  @Expose({ name: 'comment' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  comment?: string;
}

export class VehicleBulkReviewDto extends VehicleReviewDto {
  @IsArray()
  @ArrayMaxSize(100)
  @IsUUID('4', { each: true })
  ids: string[];
}

export class VehicleEditWindowDto {
  @IsBoolean()
  enabled: boolean;

  @Expose({ name: 'starts_at' })
  @IsOptional()
  @IsDateString()
  startsAt?: string;

  @Expose({ name: 'ends_at' })
  @IsOptional()
  @IsDateString()
  endsAt?: string;
}
