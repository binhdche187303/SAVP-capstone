import { CHANNEL_ZONE_SQL } from './channel-zone.sql';

// Một kênh chỉ mang một vai nên có thể chỉ nằm ở một trong các nguồn; thiếu nguồn nào thì camera vai đó
// mất khu vực (tháng 12/2026: camera phòng tầng 1; camera cổng đặt vai qua màn cấu hình).
it('tìm khu vực của kênh ở bản đồ hiện diện, bản đồ cổng rồi tới chính camera', () => {
  const order = [
    "'ivss.channel_presence_zone_map'",
    "'ivss.channel_zone_map'",
    "'hgvision.camera_channel_map'",
  ].map((key) => CHANNEL_ZONE_SQL.indexOf(key));
  expect(order.every((i) => i > 0)).toBe(true);
  expect([...order].sort((a, b) => a - b)).toEqual(order);
  expect(CHANNEL_ZONE_SQL).toContain('z.deleted_at IS NULL');
});
