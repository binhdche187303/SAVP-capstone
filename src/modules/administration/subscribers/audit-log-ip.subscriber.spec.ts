import * as fs from 'node:fs';
import * as path from 'node:path';
import { auditRequestContext } from '../../../common/utils/audit-request-context';
import { AuditLogEntity } from '../entities/audit-log.entity';
import { AuditLogIpSubscriber } from './audit-log-ip.subscriber';

// Nhiều dịch vụ tự lưu AuditLogEntity trong giao dịch của mình và quên địa chỉ IP
// (tải ảnh khuôn mặt, xem truy vết camera…). Điền tại một chỗ, trước khi lưu.
describe('AuditLogIpSubscriber', () => {
  const subscriber = new AuditLogIpSubscriber();
  const insert = (entity: Partial<AuditLogEntity>, ipAddress: string | null) => {
    auditRequestContext.run({ ipAddress }, () =>
      subscriber.beforeInsert({ entity } as any),
    );
    return entity.ipAddress;
  };

  it('nhật ký thiếu IP lấy IP của yêu cầu đang chạy', () => {
    expect(subscriber.listenTo()).toBe(AuditLogEntity);
    expect(insert({}, '27.66.90.237')).toBe('27.66.90.237');
    expect(insert({ ipAddress: null } as any, '27.66.90.237')).toBe('27.66.90.237');
  });

  it('không ghi đè IP đã có; tác vụ nền không có yêu cầu thì để trống', () => {
    expect(insert({ ipAddress: '10.0.0.1' }, '27.66.90.237')).toBe('10.0.0.1');
    const entity: Partial<AuditLogEntity> = {};
    subscriber.beforeInsert({ entity } as any);
    expect(entity.ipAddress).toBeNull();
  });

  it('ghi thiết bị của yêu cầu, không ghi đè giá trị đã có', () => {
    const run = (entity: Partial<AuditLogEntity>) => {
      auditRequestContext.run({ ipAddress: null, userAgent: 'Mozilla/5.0 X' }, () =>
        subscriber.beforeInsert({ entity } as any),
      );
      return entity.userAgent;
    };
    expect(run({})).toBe('Mozilla/5.0 X');
    expect(run({ userAgent: 'app' })).toBe('app');
  });

  it('câu lệnh ghi nhật ký trực tiếp nào cũng có cột ip_address', () => {
    const src = path.resolve(__dirname, '../../..');
    const missing: string[] = [];
    for (const file of fs.readdirSync(src, { recursive: true }) as string[]) {
      if (!file.endsWith('.ts') || /spec|migrations/.test(file)) continue;
      const text = fs.readFileSync(path.join(src, file), 'utf8');
      for (const [, columns] of text.matchAll(/INTO audit_logs\s*\(([^)]*)\)/g)) {
        if (!columns.includes('ip_address')) missing.push(file);
      }
    }
    // Dọn dữ liệu quá hạn chỉ chạy nền ban đêm, không có người gọi.
    expect(missing.filter((f) => !f.includes('data-retention'))).toEqual([]);
  });
});
