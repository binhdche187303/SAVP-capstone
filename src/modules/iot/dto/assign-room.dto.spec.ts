import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { AssignRoomDto } from './assign-room.dto';

describe('AssignRoomDto', () => {
  it.each([null, '7bf83c3a-8389-4abf-98b9-e0eaef95479f'])('accepts an explicit nullable room_id: %s', async (room_id) => {
    const dto = plainToInstance(AssignRoomDto, { room_id });
    expect(dto.roomId).toBe(room_id);
    expect(await validate(dto)).toHaveLength(0);
  });
  it.each([{}, { room_id: '' }, { room_id: 'invalid' }])('rejects missing/invalid room_id: %j', async (body) => {
    expect((await validate(plainToInstance(AssignRoomDto, body))).length).toBeGreaterThan(0);
  });
});
