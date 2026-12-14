import { IsUUID, IsNotEmpty, ValidateIf } from 'class-validator';
import { Expose } from 'class-transformer';

export class AssignRoomDto {
  @Expose({ name: 'room_id' })
  @ValidateIf((_object, value) => value !== null)
  @IsNotEmpty()
  @IsUUID()
  roomId: string | null;
}
