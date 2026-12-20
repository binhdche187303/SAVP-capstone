#!/bin/sh
# Sao lưu 1 lần: pg_dump + tar uploads/storage(/minio). Giữ BACKUP_KEEP_DAILY bản ngày, BACKUP_KEEP_WEEKLY bản tuần (Chủ nhật).
#
# Thư mục BACKUP_DIR dành cho job NAS của trường kéo về (rsync/copy):
# - Bản đang ghi nằm ở .tmp-<thời điểm> (thư mục ẩn) → job NAS bỏ qua thư mục bắt đầu bằng dấu chấm.
#   Chỉ khi xong hết mới đổi tên sang daily/<thời điểm> ⇒ NAS không bao giờ thấy bản dở dang.
# - Mỗi bản có SHA256SUMS (kiểm tra toàn vẹn sau khi kéo về: sha256sum -c SHA256SUMS) và file DONE.
# - LATEST ghi tên bản mới nhất; last_status ghi kết quả lượt gần nhất (ok/fail + giờ) để giám sát.
# - Lượt lỗi bị xoá sạch, không tính vào số bản giữ lại (không đẩy bản tốt ra ngoài).
#
# ISO F10 — mã hoá: đặt BACKUP_AGE_RECIPIENT = khoá CÔNG KHAI age (age1...). DB và file được mã hoá NGAY khi ghi
# (pg_dump | age, tar | age) ⇒ không lúc nào có bản rõ trên đĩa. Khoá BÍ MẬT để giải mã giữ ngoài server.
# BACKUP_REQUIRE_ENCRYPTION=true ⇒ thiếu khoá công khai thì KHÔNG sao lưu (báo lỗi) thay vì ghi bản rõ.
set -eu
umask 077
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

# Chống đầy ổ: cần trống >= kích thước bản gần nhất + BACKUP_MIN_FREE_GB (mặc định 100) — thiếu thì bỏ lượt, ghi fail.
MIN_FREE_KB=$(( ${BACKUP_MIN_FREE_GB:-100} * 1024 * 1024 ))
LAST_KB=0
LAST=$(ls -1 "$OUT/daily" 2>/dev/null | grep -v '^\.' | sort | tail -1 || true)
[ -z "$LAST" ] || LAST_KB=$(du -sk "$OUT/daily/$LAST" | cut -f1)
FREE_KB=$(df -Pk "$OUT" | awk 'NR==2 {print $4}')
if [ "$FREE_KB" -lt $(( LAST_KB + MIN_FREE_KB )) ]; then
  echo "[backup] ổ còn $(( FREE_KB / 1048576 )) GB, cần $(( (LAST_KB + MIN_FREE_KB) / 1048576 )) GB — bỏ lượt này"; exit 1
fi

RECIPIENT=${BACKUP_AGE_RECIPIENT:-}
if [ -n "$RECIPIENT" ]; then
  command -v age >/dev/null 2>&1 || { echo "[backup] thiếu lệnh age (cài: apk add age / apt install age)"; exit 1; }
  EXT=".age"
  enc() { age -r "$RECIPIENT"; }
else
  if [ "${BACKUP_REQUIRE_ENCRYPTION:-false}" = "true" ]; then
    echo "[backup] BACKUP_REQUIRE_ENCRYPTION=true nhưng chưa có BACKUP_AGE_RECIPIENT — không sao lưu bản rõ"; exit 1
  fi
  echo "[backup] CẢNH BÁO: chưa đặt BACKUP_AGE_RECIPIENT — bản sao lưu KHÔNG mã hoá"
  EXT=""
  enc() { cat; }
fi

export PGPASSWORD="${DB_PASSWORD:-123456}"
echo "[backup] $TS bắt đầu${EXT:+ (mã hoá age)}"
# pipefail không có trong sh → kiểm tra pg_dump qua file trạng thái.
( pg_dump -Fc -h "${DB_HOST:-postgres}" -p "${DB_PORT:-5432}" -U "${DB_USERNAME:-postgres}" "${DB_DATABASE:-capstone_db}" \
    || echo fail > "$TMP/.dump_failed" ) | enc > "$TMP/db.dump$EXT"
[ ! -f "$TMP/.dump_failed" ] || { echo "[backup] pg_dump lỗi"; exit 1; }
[ -s "$TMP/db.dump$EXT" ] || { echo "[backup] db.dump rỗng"; exit 1; }
PARTS=""
for p in uploads storage minio; do
  if [ -d "$SRC/$p" ] && [ -n "$(ls -A "$SRC/$p" 2>/dev/null)" ]; then PARTS="$PARTS $p"; fi
done
if [ -n "$PARTS" ]; then
  # GNU tar trả mã 1 khi có file đổi trong lúc đọc (camera ghi snapshot liên tục): bản vẫn dùng được, chỉ cảnh báo.
  # Mã >= 2 là lỗi thật. BusyBox tar (Alpine) trả 1 cho mọi lỗi nên vẫn coi là lỗi.
  GNU_TAR=0; tar --version 2>/dev/null | grep -q 'GNU tar' && GNU_TAR=1
  ( rc=0; tar czf - -C "$SRC" $PARTS || rc=$?
    if [ "$rc" -eq 1 ] && [ "$GNU_TAR" = 1 ]; then echo warn > "$TMP/.tar_changed"
    elif [ "$rc" -ne 0 ]; then echo fail > "$TMP/.tar_failed"; fi ) | enc > "$TMP/files.tgz$EXT"
  [ ! -f "$TMP/.tar_failed" ] || { echo "[backup] tar lỗi"; exit 1; }
  if [ -f "$TMP/.tar_changed" ]; then rm -f "$TMP/.tar_changed"; echo "[backup] cảnh báo: vài file thay đổi trong lúc nén (bỏ qua)"; fi
fi
echo "$PARTS" > "$TMP/PARTS"
echo "${EXT:-none}" > "$TMP/ENCRYPTION"
(cd "$TMP" && sha256sum "db.dump$EXT" PARTS ENCRYPTION $( [ -f "files.tgz$EXT" ] && echo "files.tgz$EXT" ) > SHA256SUMS)
date '+%Y-%m-%dT%H:%M:%S%z' > "$TMP/DONE"

# Hoàn tất → công bố bản (đổi tên trong cùng ổ = nguyên tử).
rm -rf "$DIR"
mv "$TMP" "$DIR"
trap - EXIT
# Chủ nhật → giữ thêm bản tuần
if [ "$(date +%u)" = "7" ]; then
  rm -rf "$OUT/weekly/.tmp-$TS"
  # Hard link: bản tuần dùng chung dữ liệu với bản ngày (file sao lưu không bao giờ bị sửa), không tốn thêm dung lượng.
  cp -al "$DIR" "$OUT/weekly/.tmp-$TS" 2>/dev/null || { rm -rf "$OUT/weekly/.tmp-$TS"; cp -r "$DIR" "$OUT/weekly/.tmp-$TS"; }
  mv "$OUT/weekly/.tmp-$TS" "$OUT/weekly/$TS"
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
