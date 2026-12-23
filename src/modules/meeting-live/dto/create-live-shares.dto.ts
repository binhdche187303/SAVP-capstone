import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsNotEmpty,
  IsString,
  IsUUID,
  MaxLength,
  ValidateIf,
} from 'class-validator';
import type { LiveShareKind } from '../meeting-live.types.js';

/** Tên dán từ Word/Excel hay dính ký tự ẩn; ký tự NUL còn làm Postgres báo lỗi. */
export const cleanName = (name: string): string =>
  name
    .replace(/\p{Cc}+/gu, ' ')
    .replace(/[\p{Cf}\p{Cs}]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();

export class CreateLiveSharesDto {
  @ApiProperty({ enum: ['account', 'password'] })
  @IsIn(['account', 'password'])
  kind: LiveShareKind;

  @ApiPropertyOptional({
    description: 'Tài khoản được xem (kind = account), chung một link',
  })
  @ValidateIf((o: CreateLiveSharesDto) => o.kind === 'account')
  @Transform(({ value }: { value: unknown }) =>
    Array.isArray(value) ? [...new Set(value as unknown[])] : value,
  )
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @IsUUID('all', { each: true })
  userIds?: string[];

  @ApiPropertyOptional({
    description:
      'Tên người nhận (kind = password), mỗi người một link và mật khẩu',
  })
  @ValidateIf((o: CreateLiveSharesDto) => o.kind === 'password')
  @Transform(({ value }: { value: unknown }) =>
    Array.isArray(value)
      ? value.map((v: unknown) => (typeof v === 'string' ? cleanName(v) : v))
      : value,
  )
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @IsNotEmpty({ each: true })
  @MaxLength(120, { each: true })
  recipientNames?: string[];
}
