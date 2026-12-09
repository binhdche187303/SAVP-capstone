import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { AdminCreateVehicleRegistrationDto } from './admin-create-vehicle-registration.dto.js';

describe('Chủ sở hữu phương tiện', () => {
  it('xe nhà trường không cần user_id', async () => {
    const dto = plainToInstance(AdminCreateVehicleRegistrationDto, {
      owner_type: 'school',
      plate_raw: '30A12345',
    });
    expect(await validate(dto)).toHaveLength(0);
    expect(dto.ownerType).toBe('school');
  });
  it('xe cá nhân thiếu user_id bị từ chối', async () => {
    const dto = plainToInstance(AdminCreateVehicleRegistrationDto, {
      plate_raw: '30A12345',
    });
    expect(
      (await validate(dto)).some((error) => error.property === 'userId'),
    ).toBe(true);
  });
  it('không chấp nhận loại chủ sở hữu lạ', async () => {
    const dto = plainToInstance(AdminCreateVehicleRegistrationDto, {
      owner_type: 'other',
      plate_raw: '30A12345',
    });
    expect(
      (await validate(dto)).some((error) => error.property === 'ownerType'),
    ).toBe(true);
  });
});
