import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsISO8601,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
} from 'class-validator';
import { cleanName } from '../../meeting-live/dto/create-live-shares.dto.js';

/** Bỏ ký tự điều khiển, giữ xuống dòng; để trống thì là null. */
const cleanNote = (note: string): string | null =>
  note
    .replace(/\r\n?/g, '\n')
    .replace(/[^\P{Cc}\n]/gu, '')
    .trim() || null;

/** Thêm máy và sửa máy dùng chung. */
export class SaveKioskDto {
  @ApiProperty({ description: 'Phòng đặt máy' })
  @IsUUID('all')
  roomId: string;

  @ApiProperty({ example: 'C43AT phòng họp A107' })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? cleanName(value) : value,
  )
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  name: string;

  @ApiProperty({ required: false, nullable: true, maxLength: 300 })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? cleanNote(value) : value,
  )
  @IsOptional()
  @IsString()
  @MaxLength(300)
  note?: string | null;
}

export class KioskScansQueryDto {
  @ApiProperty({ example: '2026-12-24' })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  @IsISO8601({ strict: true })
  date: string;
}
