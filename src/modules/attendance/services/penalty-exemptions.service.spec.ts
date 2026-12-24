/* eslint-disable @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access */
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { UpdatePenaltyExemptionsDto } from '../dto/update-penalty-exemptions.dto.js';
import { PenaltyExemptionsService } from './penalty-exemptions.service.js';

const ALL = ['LATE', 'LEFT_EARLY', 'ABSENT', 'OTHER'];
const U1 = '11111111-1111-4111-8111-111111111111';
const U2 = '22222222-2222-4222-8222-222222222222';

describe('PenaltyExemptionsService', () => {
  const setup = (rows: any[], knownUsers = [U1, U2]) => {
    const recalc: any[][] = [];
    const query = jest.fn((sql: string, params: any[] = []) => {
      if (sql.includes('fn_recalc_attendance_penalty')) {
        recalc.push(params);
        return Promise.resolve([]);
      }
      if (sql.includes('FOR UPDATE')) return Promise.resolve(rows);
      if (sql.includes('SELECT id FROM users')) {
        return Promise.resolve((params[0] as string[]).filter((id) => knownUsers.includes(id)).map((id) => ({ id })));
      }
      return Promise.resolve([]);
    });
    const db: any = { query, transaction: (f: any) => f({ query }) };
    return { service: new PenaltyExemptionsService(db), recalc, query };
  };
  const titles = (over: Record<string, string[]> = {}) =>
    ['HIEU_TRUONG', 'PHO_HIEU_TRUONG', 'BI_THU', 'PHO_BI_THU'].map((t: any) => ({ leadershipTitle: t, ruleCodes: (over[t] ?? ALL) as any }));
  const saved = () => titles().map((t) => ({ leadership_title: t.leadershipTitle, user_id: null, rule_codes: t.ruleCodes }));

  it('không đổi gì ⇒ không tính lại điểm của ai', async () => {
    const { service, recalc } = setup(saved());
    await service.updateConfig({ titles: titles(), users: [] }, U1);
    expect(recalc).toEqual([]);
  });

  it('tắt miễn "Vắng mặt" của một chức danh ⇒ chỉ tính lại loại đó, chức danh đó', async () => {
    const { service, recalc } = setup(saved());
    await service.updateConfig({ titles: titles({ BI_THU: ['LATE', 'LEFT_EARLY', 'OTHER'] }), users: [] }, U1);
    expect(recalc).toEqual([['BI_THU', null, ['ABSENT']]]);
  });

  it('thêm, bớt người được miễn ⇒ tính lại cho cả hai', async () => {
    const { service, recalc } = setup([...saved(), { leadership_title: null, user_id: U1, rule_codes: ['LATE'] }]);
    await service.updateConfig({ titles: titles(), users: [{ userId: U2, ruleCodes: ['ABSENT'] as any }] }, U1);
    expect(recalc).toEqual(expect.arrayContaining([[null, U1, ['LATE']], [null, U2, ['ABSENT']]]));
    expect(recalc).toHaveLength(2);
  });

  it('tài khoản không tồn tại ⇒ báo lỗi, không ghi gì', async () => {
    const { service, query } = setup(saved(), []);
    await expect(service.updateConfig({ titles: titles(), users: [{ userId: U2, ruleCodes: ['ABSENT'] as any }] }, U1)).rejects.toThrow('Tài khoản không tồn tại');
    expect(query.mock.calls.some(([sql]) => /INSERT|DELETE/.test(sql))).toBe(false);
  });

  it('DTO chặn chức danh, loại vi phạm lạ và người trùng', () => {
    const errors = (body: unknown) => validateSync(plainToInstance(UpdatePenaltyExemptionsDto, body)).length;
    expect(errors({ titles: titles(), users: [{ userId: U1, ruleCodes: ['LATE'] }] })).toBe(0);
    expect(errors({ titles: [{ leadershipTitle: 'TRUONG_PHONG', ruleCodes: [] }], users: [] })).toBeGreaterThan(0);
    expect(errors({ titles: [], users: [{ userId: U1, ruleCodes: ['PRESENT'] }] })).toBeGreaterThan(0);
    expect(errors({ titles: [], users: [{ userId: U1, ruleCodes: [] }, { userId: U1, ruleCodes: [] }] })).toBeGreaterThan(0);
  });
});
