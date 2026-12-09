import { EquipmentService } from '../services/equipment.service.js';
import { DataSource, Repository } from 'typeorm';
import { EquipmentEntity } from '../entities/equipment.entity.js';
import { NotificationsService } from '../../notifications/notifications.service.js';

describe('EquipmentService.getReportRooms', () => {
  it.each([true, false])('uses server-side guard scope: %s', async (guard) => {
    const rooms = [{ id: 'room-1', roomName: 'A101' }];
    const query = jest
      .fn()
      .mockResolvedValueOnce([{ allowed: guard }])
      .mockResolvedValueOnce(rooms);
    const service = new EquipmentService(
      {} as Repository<EquipmentEntity>,
      { query } as unknown as DataSource,
      {} as NotificationsService,
    );
    expect(await service.getReportRooms('user-1')).toEqual({
      rooms,
      scope: guard ? 'all' : 'personal',
    });
    expect(query.mock.calls[0][1]).toEqual(['user-1']);
    expect(query.mock.calls[0][0]).toContain("r.role_code = 'GUARD'");
    expect(query.mock.calls[1][1]).toEqual(['user-1', guard]);
    const sql = query.mock.calls[1][0];
    expect(sql).toContain("m.status = 'completed'");
    expect(sql).toContain('m.end_time <= NOW()');
    expect(sql).toContain('m.organizer_id = $1 OR m.host_id = $1');
    expect(sql).toContain('mp.user_id = $1');
    expect(sql).toContain('cs.lecturer_user_id = $1');
    expect(sql).toContain('cs.default_room_id = r.id');
    expect(sql).toContain('sess.room_id = r.id');
  });
});
