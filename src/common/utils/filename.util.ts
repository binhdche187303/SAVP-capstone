/**
 * Chuẩn hoá 1 đoạn text (VD: tên cuộc họp) thành phần tên file an toàn để
 * dùng trong Content-Disposition/download: bỏ dấu tiếng Việt, thay ký tự
 * không phải chữ/số bằng "_", cắt độ dài để tránh tên file quá dài trên
 * Windows/macOS.
 */
export function slugifyFileNamePart(input: string, maxLength = 80): string {
  const combiningDiacriticals = new RegExp('[\\u0300-\\u036f]', 'g');
  const noDiacritics = input
    .normalize('NFD')
    .replace(combiningDiacriticals, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D');
  const slug = noDiacritics
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return (slug || 'bien_ban').slice(0, maxLength);
}

/**
 * Header Content-Disposition an toàn với tên file có dấu/ký tự ngoài ASCII (vd ảnh HGVision
 * "Camera thang máy giữa tòa A - 1_….jpg"): Node ném ERR_INVALID_CHAR nếu header chứa ký tự
 * ngoài Latin-1 ⇒ 500. filename= bản ASCII thay thế, filename*= bản UTF-8 gốc (RFC 6266).
 */
export function contentDisposition(
  kind: 'inline' | 'attachment',
  fileName: string,
): string {
  const ascii = fileName.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(fileName)}`;
}
