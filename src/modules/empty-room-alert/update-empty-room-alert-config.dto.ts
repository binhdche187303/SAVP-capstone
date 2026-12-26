import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsBoolean, IsInt, IsOptional, Max, Min } from 'class-validator';

export class UpdateEmptyRoomAlertConfigDto {
  @ApiPropertyOptional({ description: 'Bật/tắt cảnh báo phòng chưa có người' })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional({
    description:
      'Số phút sau giờ bắt đầu mà chưa ghi nhận người dự nào thì cảnh báo',
    minimum: 1,
    maximum: 240,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(240)
  thresholdMinutes?: number;
}
