#!/bin/sh
# Chạy TRONG container backup: khôi phục DB + file từ 1 thư mục bản sao lưu.
# Bản mã hoá (db.dump.age): cần khoá BÍ MẬT age — BACKUP_AGE_IDENTITY = đường dẫn file khoá (chỉ mount lúc khôi phục).
set -eu
DIR="$1"; SRC=${BACKUP_SRC:-/data}
export PGPASSWORD="${DB_PASSWORD:-123456}"
PGR="pg_restore --clean --if-exists --no-owner -h ${DB_HOST:-postgres} -p ${DB_PORT:-5432} -U ${DB_USERNAME:-postgres} -d ${DB_DATABASE:-capstone_db}"
if [ -f "$DIR/db.dump.age" ]; then
  KEY=${BACKUP_AGE_IDENTITY:?Cần BACKUP_AGE_IDENTITY = file khoá bí mật age để giải mã}
  age -d -i "$KEY" "$DIR/db.dump.age" > "$DIR/.db.dump.tmp"
  trap 'rm -f "$DIR/.db.dump.tmp"' EXIT
  $PGR "$DIR/.db.dump.tmp"
elif [ -f "$DIR/db.dump" ]; then
  $PGR "$DIR/db.dump"
else
  echo "Không thấy $DIR/db.dump(.age)"; exit 1
fi
if [ -f "$DIR/files.tgz.age" ] || [ -f "$DIR/files.tgz" ]; then
  for p in $(cat "$DIR/PARTS"); do find "$SRC/$p" -mindepth 1 -delete 2>/dev/null || true; done
  if [ -f "$DIR/files.tgz.age" ]; then age -d -i "$BACKUP_AGE_IDENTITY" "$DIR/files.tgz.age" | tar xzf - -C "$SRC"
  else tar xzf "$DIR/files.tgz" -C "$SRC"; fi
fi
echo "[restore] xong từ $DIR"
