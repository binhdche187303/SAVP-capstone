import { IsDateString } from 'class-validator';

/** GET /campus/presence?from=YYYY-MM-DD&to=YYYY-MM-DD (ngày theo giờ Việt Nam, gồm cả 2 đầu). */
export class CampusPresenceQueryDto {
  @IsDateString({}, { message: 'Từ ngày không hợp lệ' })
  from!: string;

  @IsDateString({}, { message: 'Đến ngày không hợp lệ' })
  to!: string;
}
