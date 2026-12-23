import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsISO8601,
  IsNotEmpty,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
} from 'class-validator';
import { cleanName } from '../../meeting-live/dto/create-live-shares.dto.js';

export class MoveKioskDto {
  @ApiProperty({ description: 'Phòng đặt máy' })
  @IsUUID('all')
  roomId: string;
}

export class CreateKioskDto extends MoveKioskDto {
  @ApiProperty({ example: 'Máy sảnh A' })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? cleanName(value) : value,
  )
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  name: string;
}

export class KioskScansQueryDto {
  @ApiProperty({ example: '2026-12-24' })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  @IsISO8601({ strict: true })
  date: string;
}
