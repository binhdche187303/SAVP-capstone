import {
  hostNameSql,
  hostNameOf,
  VPDT_SYSTEM_USER_CODE,
} from './vpdt-host.util.js';
import { mapVpdtEvent } from '../../modules/vpdt-sync/vpdt-sync.mapper.js';

const sys = { employeeCode: VPDT_SYSTEM_USER_CODE, fullName: 'VPĐT Sync' };

describe('tên chủ trì hiển thị', () => {
  it('người thật: giữ họ tên, không đọc thành phần tham dự', () => {
    expect(
      hostNameOf(
        { employeeCode: '01.001', fullName: 'Nguyễn Văn A' },
        'Chủ trì: Người khác',
      ),
    ).toBe('Nguyễn Văn A');
  });

  it('tài khoản VPĐT Sync: lấy đúng dòng chủ trì mà phần đồng bộ đã ghi', () => {
    const m = mapVpdtEvent({
      EventId: 1,
      Title: 'Họp',
      StartDate: '2026-12-24T08:00:00',
      Organizer: 'Chủ tịch Hội đồng',
      Participant: 'Phòng A',
    } as unknown as Parameters<typeof mapVpdtEvent>[0]);
    expect(m?.attendeeComposition).toContain('\n');
    expect(hostNameOf(sys, m?.attendeeComposition)).toBe('Chủ tịch Hội đồng');
  });

  it.each([
    null,
    undefined,
    '',
    'Thành phần: Phòng A',
    'Thành phần: Chủ trì: B',
  ])(
    'VPĐT để trống chủ trì (%s): không trả tên tài khoản hệ thống',
    (composition) => {
      expect(hostNameOf(sys, composition)).toBeNull();
    },
  );

  it('không có người: null', () => {
    expect(hostNameOf(null, 'Chủ trì: A')).toBeNull();
  });

  it('SQL dùng đúng bí danh truyền vào', () => {
    const sql = hostNameSql('ou', 'mt');
    expect(sql).toContain(`ou.employee_code = '${VPDT_SYSTEM_USER_CODE}'`);
    expect(sql).toContain('mt.attendee_composition');
    expect(sql).toContain('ELSE ou.full_name END');
    expect(hostNameSql('u', 'm', 'email')).toContain('ELSE u.email END');
  });
});
