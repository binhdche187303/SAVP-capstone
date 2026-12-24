/**
 * Điều kiện xem ghi chú cuộc họp (BR-008, FR-014) cho QueryBuilder có alias `mn`.
 * Tác giả luôn thấy ghi chú của mình; ghi chú `private` chỉ tác giả thấy.
 * Tham số: currentUserId, participantIds, departmentId (NULL ⇒ nhánh phòng ban không khớp ai).
 */
export const NOTE_VISIBILITY_SQL = `(
  mn.authorId = :currentUserId
  OR mn.visibilityLevel = 'public_internal'
  OR (mn.visibilityLevel = 'participants' AND mn.authorId = ANY(:participantIds))
  OR (mn.visibilityLevel = 'department' AND EXISTS (
    SELECT 1 FROM users u WHERE u.id = mn.authorId AND u.department_id = :departmentId))
)`;
