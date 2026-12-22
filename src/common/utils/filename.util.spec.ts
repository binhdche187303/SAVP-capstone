import { contentDisposition } from './filename.util.js';

describe('contentDisposition', () => {
  it('tên file có dấu/khoảng trắng (ảnh HGVision) → header chỉ còn ký tự hợp lệ + bản UTF-8', () => {
    const v = contentDisposition('inline', 'Camera thang máy giữa tòa A - 1_179.jpg');
    // eslint-disable-next-line no-control-regex
    expect(/^[\x20-\x7e]*$/.test(v)).toBe(true);
    expect(v).toBe(
      "inline; filename=\"Camera thang m_y gi_a t_a A - 1_179.jpg\"; filename*=UTF-8''Camera%20thang%20m%C3%A1y%20gi%E1%BB%AFa%20t%C3%B2a%20A%20-%201_179.jpg",
    );
  });

  it('chặn dấu nháy/backslash trong filename=', () => {
    expect(contentDisposition('attachment', 'a"b\\c.mp4')).toContain('filename="a_b_c.mp4"');
  });
});
