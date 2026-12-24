// Biên ngày theo giờ Việt Nam cho tham số 'YYYY-MM-DD'. Để trần `$1::date` thì ranh giới
// phụ thuộc múi giờ của phiên CSDL (chạy UTC là lệch 7 giờ).
const TZ = `'Asia/Ho_Chi_Minh'`;

/** 00:00 của ngày `param`. */
export const vnDayStart = (param: string) =>
  `(${param}::date)::timestamp AT TIME ZONE ${TZ}`;

/** 00:00 của ngày liền sau `param` (cận trên, không bao gồm). */
export const vnNextDayStart = (param: string) =>
  `(${param}::date + 1)::timestamp AT TIME ZONE ${TZ}`;
