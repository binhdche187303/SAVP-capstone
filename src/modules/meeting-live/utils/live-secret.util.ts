import { createHash, randomBytes, randomInt } from 'crypto';

/** 32 byte ngẫu nhiên viết dạng base64url. */
export const LINK_TOKEN_REGEX = /^[A-Za-z0-9_-]{43}$/;

/** Bỏ các ký tự dễ đọc nhầm khi đọc qua điện thoại: 0 O 1 l I. */
const PASSWORD_CHARS =
  'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';

export const generateLinkToken = (): string =>
  randomBytes(32).toString('base64url');

/** DB chỉ lưu giá trị này: lộ DB cũng không dựng lại được link. */
export const hashLinkToken = (token: string): string =>
  createHash('sha256').update(token, 'utf8').digest('hex');

const randomGroup = (): string =>
  Array.from({ length: 4 }, () =>
    PASSWORD_CHARS.charAt(randomInt(PASSWORD_CHARS.length)),
  ).join('');

export const generateLinkPassword = (): string =>
  `${randomGroup()}-${randomGroup()}`;
