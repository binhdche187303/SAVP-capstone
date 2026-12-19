import { ApiProperty } from '@nestjs/swagger';
import { IsString, MaxLength } from 'class-validator';

export class GrantBiometricConsentDto {
  @ApiProperty({ description: 'Phiên bản điều khoản người dùng đã đọc (phải trùng phiên bản hiện hành)' })
  @IsString()
  @MaxLength(32)
  termsVersion!: string;
}
