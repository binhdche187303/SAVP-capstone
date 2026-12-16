import { DataSource } from 'typeorm';
import { UiAppearanceConfigService } from './ui-appearance-config.service.js';
import { DEFAULT_UI_APPEARANCE_CONFIG } from '../dto/ui-appearance-config.dto.js';

describe('UiAppearanceConfigService', () => {
  let dataSource: { query: jest.Mock };
  let service: UiAppearanceConfigService;

  beforeEach(() => {
    dataSource = { query: jest.fn() };
    service = new UiAppearanceConfigService(dataSource as unknown as DataSource);
  });

  it('trả cấu hình mặc định khi chưa có bản ghi trong system_configs', async () => {
    dataSource.query.mockResolvedValueOnce([]);
    const cfg = await service.get();
    expect(cfg).toEqual(DEFAULT_UI_APPEARANCE_CONFIG);
  });

  it('cập nhật từng phần và tự INSERT khi chưa có dòng cấu hình', async () => {
    dataSource.query
      .mockResolvedValueOnce([]) // get()
      .mockResolvedValueOnce([]) // UPDATE returning empty
      .mockResolvedValueOnce([]); // INSERT

    const updated = await service.update(
      {
        branding: { systemName: 'UEL Smart', tagline: 'Cổng quản trị' },
        header: { showLanguageSwitcher: false },
        footer: { enabled: true, supportEmail: 'cntt@uel.edu.vn' },
      },
      'admin-1',
    );

    expect(updated.branding.systemName).toBe('UEL Smart');
    expect(updated.branding.tagline).toBe('Cổng quản trị');
    expect(updated.header.showLanguageSwitcher).toBe(false);
    expect(updated.header.showNotifications).toBe(true);
    expect(updated.footer.supportEmail).toBe('cntt@uel.edu.vn');
    expect(dataSource.query).toHaveBeenCalledTimes(3);
  });

  it('UPDATE ... RETURNING trả [rows, rowCount] (driver postgres) mà 0 dòng ⇒ vẫn INSERT', async () => {
    dataSource.query
      .mockResolvedValueOnce([]) // get()
      .mockResolvedValueOnce([[], 0]) // UPDATE: dạng thật của TypeORM
      .mockResolvedValueOnce([]); // INSERT
    await service.update({ branding: { systemName: 'UEL' } }, 'admin-1');
    expect(dataSource.query).toHaveBeenCalledTimes(3);
    expect(dataSource.query.mock.calls[2][0]).toContain('INSERT INTO system_configs');
  });

  it('UPDATE trúng 1 dòng ⇒ không INSERT', async () => {
    dataSource.query
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([[{ id: 'cfg-1' }], 1]);
    await service.update({ branding: { systemName: 'UEL' } }, 'admin-1');
    expect(dataSource.query).toHaveBeenCalledTimes(2);
  });

  it('chặn đường dẫn javascript: không an toàn ở logo/link', async () => {
    await expect(
      service.update(
        { branding: { logoUrl: 'javascript:alert(1)' } },
        'admin-1',
      ),
    ).rejects.toThrow();
  });

  it('reset khôi phục đúng giá trị mặc định', async () => {
    dataSource.query.mockResolvedValueOnce([{ id: 'cfg-1' }]);
    const res = await service.reset('admin-1');
    expect(res).toEqual(DEFAULT_UI_APPEARANCE_CONFIG);
  });
});
