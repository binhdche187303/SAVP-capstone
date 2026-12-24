import { AttendanceExcuseService } from './attendance-excuse.service';

const HOUR = 3600_000;

describe('AttendanceExcuseService: ai được duyệt lý do', () => {
  const setup = (
    meeting: { host_id: string | null; secretary_ids: string[] },
    endedHoursAgo = 1,
    excuseStatus: string | null = 'pending',
  ) => {
    const query = jest.fn((sql: string, _params?: unknown[]) => {
      if (sql.includes('FROM meetings'))
        return Promise.resolve([
          {
            id: 'm',
            title: 'Họp',
            status: 'completed',
            end_time: new Date(Date.now() - endedHoursAgo * HOUR),
            attendance_enabled: true,
            ...meeting,
          },
        ]);
      if (sql.includes('JOIN user_roles'))
        return Promise.resolve([{ id: 'admin' }]);
      if (sql.includes('FROM meeting_participants'))
        return Promise.resolve([{ id: 'p', excuse_status: excuseStatus }]);
      return Promise.resolve([]);
    });
    const createNotification = jest.fn((_n: { recipientUserIds: string[] }) =>
      Promise.resolve(),
    );
    const service = new AttendanceExcuseService(
      {
        query,
        transaction: (f: (m: unknown) => unknown) => f({ query }),
      } as never,
      {
        getEffectiveRolesAndPermissions: () =>
          Promise.resolve({ roles: ['EMPLOYEE'], permissions: [] }),
      } as never,
      { createNotification } as never,
    );
    const notified = () =>
      createNotification.mock.calls.flatMap(([n]) => n.recipientUserIds);
    return { service, query, notified };
  };

  it('thư ký duyệt được trong 24 giờ sau khi họp xong', async () => {
    const { service, notified } = setup({ host_id: null, secretary_ids: ['tk', 'tk2'] }, 23);
    await service.review('m', 'u', true, undefined, 'tk');
    expect(notified()).toEqual(['u']);
  });

  it('cuộc họp có hai thư ký: người thứ hai cũng duyệt được', async () => {
    const { service, query, notified } = setup({ host_id: 'ct', secretary_ids: ['tk', 'tk2'] });
    await service.review('m', 'u', true, undefined, 'tk2');
    expect(notified()).toEqual(['u']);
    const sql = query.mock.calls.find(([q]) => q.includes('FROM meetings'))![0];
    expect(sql).toMatch(/participant_role = 'note_taker'/);
  });

  it('quá 24 giờ thì thư ký không duyệt được nữa', async () => {
    const { service } = setup({ host_id: null, secretary_ids: ['tk', 'tk2'] }, 25);
    await expect(
      service.review('m', 'u', true, undefined, 'tk'),
    ).rejects.toMatchObject({ response: { error: 'ATTENDANCE_LOCKED' } });
  });

  it('người không phải chủ trì / thư ký bị từ chối', async () => {
    const { service } = setup({ host_id: 'ct', secretary_ids: ['tk', 'tk2'] });
    await expect(
      service.review('m', 'u', true, undefined, 'x'),
    ).rejects.toMatchObject({ response: { error: 'PERMISSION_DENIED' } });
  });

  it('có người gửi lý do: báo cho chủ trì và mọi thư ký', async () => {
    const { service, notified } = setup(
      { host_id: 'ct', secretary_ids: ['tk', 'tk2'] },
      1,
      null,
    );
    await service.submit('m', 'u', 'Bận công tác');
    expect(notified()).toEqual(['ct', 'tk', 'tk2']);
  });

  it('cuộc họp VPĐT không ghi host_id: chủ trì là người đứng tên, trừ tài khoản hệ thống', async () => {
    const { service, query } = setup({ host_id: 'ct', secretary_ids: [] });
    await service.review('m', 'u', true, undefined, 'ct');
    const sql = query.mock.calls.find(([q]) => q.includes('FROM meetings'))![0];
    expect(sql).toMatch(/COALESCE\(m\.host_id, o\.id\) AS host_id/);
    expect(sql).toMatch(
      /o\.id = m\.organizer_id AND o\.employee_code IS DISTINCT FROM 'SYS\.VPDT'/,
    );
  });
});
