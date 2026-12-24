import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayUnique, IsArray, IsIn, IsUUID, ValidateNested } from 'class-validator';
import { LEADERSHIP_TITLES } from '../../meetings/dto/update-calendar-roles.dto.js';

/** Loại vi phạm miễn được; OTHER = các hình thức ghi nhận thủ công. */
export const EXEMPTION_CODES = ['LATE', 'LEFT_EARLY', 'ABSENT', 'OTHER'] as const;
export type ExemptionCode = (typeof EXEMPTION_CODES)[number];

class ExemptionCodesDto {
  @IsArray()
  @ArrayUnique()
  @IsIn(EXEMPTION_CODES, { each: true, message: 'Loại vi phạm miễn trừ không hợp lệ' })
  ruleCodes!: ExemptionCode[];
}

export class TitleExemptionDto extends ExemptionCodesDto {
  @IsIn(LEADERSHIP_TITLES, { message: 'Chức danh lãnh đạo không hợp lệ' })
  leadershipTitle!: (typeof LEADERSHIP_TITLES)[number];
}

export class UserExemptionDto extends ExemptionCodesDto {
  @IsUUID('all', { message: 'Tài khoản không hợp lệ' })
  userId!: string;
}

/** Gửi toàn bộ cấu hình: chức danh / người không có trong danh sách là không được miễn. */
export class UpdatePenaltyExemptionsDto {
  @IsArray()
  @ArrayMaxSize(LEADERSHIP_TITLES.length)
  @ArrayUnique((t: TitleExemptionDto) => t.leadershipTitle)
  @ValidateNested({ each: true })
  @Type(() => TitleExemptionDto)
  titles!: TitleExemptionDto[];

  @IsArray()
  @ArrayMaxSize(500)
  @ArrayUnique((u: UserExemptionDto) => u.userId, { message: 'Mỗi người chỉ có một dòng miễn trừ' })
  @ValidateNested({ each: true })
  @Type(() => UserExemptionDto)
  users!: UserExemptionDto[];
}
