import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString, Matches, MaxLength } from 'class-validator';

export class VerifyMfaDto {
  @ApiProperty({ description: 'mfaToken nhận được từ /auth/login (hoặc /auth/sso/exchange)' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  mfaToken!: string;

  @ApiProperty({ description: 'Mã 6 số từ app Authenticator', example: '123456' })
  @IsString()
  @Matches(/^\s*\d{3}\s?\d{3}\s*$/, { message: 'Mã xác thực gồm 6 chữ số' })
  code!: string;
}
