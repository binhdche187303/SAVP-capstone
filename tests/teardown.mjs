// Dọn cứng dữ liệu test (chỉ biển 99A9999x và bản ghi [AUTOTEST]) sau khi chạy.
import { execFileSync } from 'node:child_process';
export default async () => {
  const sql = `
    DELETE FROM vehicle_registrations WHERE plate_number IN ('99A99999','99A99998','99A99997','99A99996');
    DELETE FROM vehicle_control_list  WHERE plate_number IN ('99A99999','99A99998','99A99997','99A99996');
    DELETE FROM report_templates WHERE name LIKE '[AUTOTEST]%';
    UPDATE meeting_requests SET approval_status='rejected', rejection_reason='[AUTOTEST] dọn dữ liệu'
      WHERE approval_status='pending' AND meeting_id IN (SELECT id FROM meetings WHERE title LIKE '[AUTOTEST]%');
    UPDATE room_bookings SET status='cancelled' WHERE status<>'cancelled' AND meeting_id IN (SELECT id FROM meetings WHERE title LIKE '[AUTOTEST]%');
    UPDATE meetings SET status='cancelled' WHERE title LIKE '[AUTOTEST]%' AND status<>'cancelled';`;
  try {
    execFileSync('docker', ['exec', 'capstone-postgres', 'psql', '-U', 'postgres', '-d', 'capstone_db', '-q', '-c', sql], { stdio: 'inherit' });
  } catch (e) { console.warn('teardown lỗi:', e.message); }
};
