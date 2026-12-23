import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreateLiveSharesDto } from './create-live-shares.dto.js';

const U1 = '7f0c6f0e-5a55-4d3b-9a63-2d1c7d2f0a01';
const U2 = '7f0c6f0e-5a55-4d3b-9a63-2d1c7d2f0a02';
const check = async (body: object) => {
  const dto = plainToInstance(CreateLiveSharesDto, body);
  return { dto, ok: (await validate(dto)).length === 0 };
};

describe('CreateLiveSharesDto', () => {
  it('gộp người bị chọn trùng', async () => {
    const { dto, ok } = await check({
      kind: 'account',
      userIds: [U1, U1, U2],
    });
    expect(ok).toBe(true);
    expect(dto.userIds).toEqual([U1, U2]);
  });

  it('cắt khoảng trắng quanh tên người nhận', async () => {
    const { dto, ok } = await check({
      kind: 'password',
      recipientNames: ['  An ', 'Bình'],
    });
    expect(ok).toBe(true);
    expect(dto.recipientNames).toEqual(['An', 'Bình']);
  });

  it.each([
    ['tên chỉ có khoảng trắng', { kind: 'password', recipientNames: ['   '] }],
    ['không có tên', { kind: 'password', recipientNames: [] }],
    ['thiếu danh sách tên', { kind: 'password' }],
    [
      '21 tên',
      {
        kind: 'password',
        recipientNames: Array.from({ length: 21 }, (_, i) => `N${i}`),
      },
    ],
    ['tên quá dài', { kind: 'password', recipientNames: ['x'.repeat(121)] }],
    ['tên không phải chữ', { kind: 'password', recipientNames: [{ a: 1 }] }],
    ['không chọn ai', { kind: 'account', userIds: [] }],
    ['id sai dạng', { kind: 'account', userIds: ['abc'] }],
    ['loại lạ', { kind: 'public', userIds: [U1] }],
  ])('từ chối: %s', async (_name, body) =>
    expect((await check(body)).ok).toBe(false),
  );
});
