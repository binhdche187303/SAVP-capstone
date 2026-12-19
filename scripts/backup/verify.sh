#!/bin/sh
# ISO F10 — thử khôi phục định kỳ (mỗi tháng), chạy trên MÁY GIỮ KHOÁ BÍ MẬT, không cần DB:
#   sh verify.sh <thư mục bản sao lưu> <file khoá bí mật age>
# Kiểm tra: SHA256SUMS khớp, giải mã được, file dump đọc được (pg_restore --list), file tar đọc được.
set -eu
DIR="$1"; KEY="$2"
cd "$DIR"
sha256sum -c SHA256SUMS
if [ -f db.dump.age ]; then
  n=$(age -d -i "$KEY" db.dump.age | pg_restore --list | wc -l)
else
  n=$(pg_restore --list db.dump | wc -l)
fi
echo "[verify] db.dump: $n mục"
if [ -f files.tgz.age ]; then
  f=$(age -d -i "$KEY" files.tgz.age | tar tzf - | wc -l); echo "[verify] files: $f file"
elif [ -f files.tgz ]; then
  f=$(tar tzf files.tgz | wc -l); echo "[verify] files: $f file"
fi
echo "[verify] OK $(cat DONE 2>/dev/null)"
