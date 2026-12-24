/** Tài khoản hệ thống đứng tên lịch VPĐT khi không khớp được chủ trì với một cán bộ. */
export const VPDT_SYSTEM_USER_CODE = 'SYS.VPDT';
const VPDT_SYSTEM_USER_NAME = 'VPĐT Sync';

/** Dòng đầu của attendee_composition mà phần đồng bộ ghi lại nguyên văn chủ trì trên VPĐT. */
export const VPDT_HOST_PREFIX = 'Chủ trì: ';

/**
 * Tên chủ trì để hiển thị (SQL). Người thật: lấy cột của bảng users; tài khoản hệ thống VPĐT:
 * lấy tên chủ trì ghi trên VPĐT, để trống thì NULL. Chỉ để hiển thị, không dùng để xét quyền.
 */
export function hostNameSql(
  user: string,
  meeting: string,
  column: 'full_name' | 'email' = 'full_name',
): string {
  return `CASE WHEN ${user}.employee_code = '${VPDT_SYSTEM_USER_CODE}' THEN NULLIF(btrim(substring(${meeting}.attendee_composition FROM '^${VPDT_HOST_PREFIX}([^\\n]*)')), '') ELSE ${user}.${column} END`;
}

export function isVpdtSystemUser(
  user: { employeeCode?: string | null } | null | undefined,
): boolean {
  return user?.employeeCode === VPDT_SYSTEM_USER_CODE;
}

/** Như hostNameSql, cho entity đã nạp sẵn. */
export function hostNameOf(
  user:
    | { employeeCode?: string | null; fullName?: string | null }
    | null
    | undefined,
  attendeeComposition: string | null | undefined,
): string | null {
  if (!isVpdtSystemUser(user)) return user?.fullName ?? null;
  const first = (attendeeComposition ?? '').split('\n', 1)[0];
  return first.startsWith(VPDT_HOST_PREFIX)
    ? first.slice(VPDT_HOST_PREFIX.length).trim() || null
    : null;
}

/** Lịch sử đổi lịch ghi trước 24/12/2026 còn lưu tên tài khoản hệ thống: coi như chưa rõ chủ trì. */
export function withoutSystemHost(
  change: Record<string, unknown> | null | undefined,
): Record<string, unknown> {
  return change?.organizer === VPDT_SYSTEM_USER_NAME
    ? { ...change, organizer: null }
    : (change ?? {});
}
