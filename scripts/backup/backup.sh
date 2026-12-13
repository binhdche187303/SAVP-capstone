#!/bin/sh
# Sao lưu 1 lần: pg_dump + tar uploads/storage(/minio). Giữ BACKUP_KEEP_DAILY bản ngày, BACKUP_KEEP_WEEKLY bản tuần (Chủ nhật).
#
# Thư mục BACKUP_DIR dành cho job NAS của trường kéo về (rsync/copy):
# - Bản đang ghi nằm ở .tmp-<thời điểm> (thư mục ẩn) → job NAS bỏ qua thư mục bắt đầu bằng dấu chấm.
#   Chỉ khi xong hết mới đổi tên sang daily/<thời điểm> ⇒ NAS không bao giờ thấy bản dở dang.
# - Mỗi bản có SHA256SUMS (kiểm tra toàn vẹn sau khi kéo về: sha256sum -c SHA256SUMS) và file DONE.
# - LATEST ghi tên bản mới nhất; last_status ghi kết quả lượt gần nhất (ok/fail + giờ) để giám sát.
# - Lượt lỗi bị xoá sạch, không tính vào số bản giữ lại (không đẩy bản tốt ra ngoài).
set -eu
OUT=${BACKUP_ROOT:-/backups}
SRC=${BACKUP_SRC:-/data}
KEEP_D=${BACKUP_KEEP_DAILY:-7}
KEEP_W=${BACKUP_KEEP_WEEKLY:-4}
TS=$(date +%Y-%m-%d_%H%M)
TMP="$OUT/.tmp-$TS"
DIR="$OUT/daily/$TS"
mkdir -p "$OUT/daily" "$OUT/weekly"
rm -rf "$TMP"
mkdir -p "$TMP"

fail() {
  rm -rf "$TMP"
  printf 'fail %s %s\n' "$TS" "$(date '+%Y-%m-%dT%H:%M:%S%z')" > "$OUT/last_status"
  echo "[backup] LỖI: $TS không hoàn tất, đã xoá bản dở dang"
}
trap 'fail' EXIT

export PGPASSWORD="${DB_PASSWORD:-123456}"
echo "[backup] $TS bắt đầu"
pg_dump -Fc -h "${DB_HOST:-postgres}" -p "${DB_PORT:-5432}" -U "${DB_USERNAME:-postgres}" "${DB_DATABASE:-capstone_db}" > "$TMP/db.dump"
[ -s "$TMP/db.dump" ] || { echo "[backup] db.dump rỗng"; exit 1; }
PARTS=""
for p in uploads storage minio; do
  if [ -d "$SRC/$p" ] && [ -n "$(ls -A "$SRC/$p" 2>/dev/null)" ]; then PARTS="$PARTS $p"; fi
done
if [ -n "$PARTS" ]; then tar czf "$TMP/files.tgz" -C "$SRC" $PARTS; fi
echo "$PARTS" > "$TMP/PARTS"
(cd "$TMP" && sha256sum db.dump PARTS $( [ -f files.tgz ] && echo files.tgz ) > SHA256SUMS)
date '+%Y-%m-%dT%H:%M:%S%z' > "$TMP/DONE"

# Hoàn tất → công bố bản (đổi tên trong cùng ổ = nguyên tử).
rm -rf "$DIR"
mv "$TMP" "$DIR"
trap - EXIT
# Chủ nhật → giữ thêm bản tuần
if [ "$(date +%u)" = "7" ]; then
  rm -rf "$OUT/weekly/.tmp-$TS"
  cp -r "$DIR" "$OUT/weekly/.tmp-$TS" && mv "$OUT/weekly/.tmp-$TS" "$OUT/weekly/$TS"
fi
echo "daily/$TS" > "$OUT/LATEST"
printf 'ok %s %s\n' "$TS" "$(date '+%Y-%m-%dT%H:%M:%S%z')" > "$OUT/last_status"

# Chỉ xoá bản cũ đã hoàn tất (có DONE); bỏ qua thư mục ẩn .tmp-*.
prune() { ls -1 "$1" 2>/dev/null | grep -v '^\.' | sort -r | tail -n +$(($2 + 1)) | while read -r d; do rm -rf "${1:?}/$d"; done; }
prune "$OUT/daily" "$KEEP_D"
prune "$OUT/weekly" "$KEEP_W"
# Dọn bản dở dang sót lại từ lượt bị ngắt đột ngột (mất điện, kill container) quá 1 ngày.
find "$OUT" "$OUT/weekly" -maxdepth 1 -name '.tmp-*' -mmin +1440 -exec rm -rf {} + 2>/dev/null || true
echo "[backup] xong: $DIR ($(du -sh "$DIR" | cut -f1))"
