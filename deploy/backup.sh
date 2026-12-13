#!/bin/bash
# SoB DB 백업 — 서버의 ~/sob에서 주 1회 돈다. 덤프 → 공개키로 암호화 → S3.
# 푸는 열쇠는 맥 키체인에만 있다. 서버나 S3가 털려도 내용은 못 읽는다(푸는 법: deploy/restore.sh).
# 암호화 안 된 덤프는 디스크에 남기지 않는다.
set -euo pipefail
umask 077
cd "$(dirname "$0")"

BUCKET="${SOB_BACKUP_BUCKET:-bumang-blog-s3-storage}"
REGION="${SOB_BACKUP_REGION:-ap-northeast-2}"
PREFIX=sob-backups
KEEP_LOCAL=4  # 서버에 남길 개수
KEEP_S3=26    # S3에 남길 개수(주 1회면 반년)
NAME="sob_$(date -u +%Y%m%dT%H%M%SZ).dump.cms"

log() { echo "[$(date -u '+%F %T')Z] $*"; }
trap 'log "실패 — ${BASH_SOURCE[0]}:$LINENO"; rm -f backups/*.part' ERR

mkdir -p backups
docker exec bumang_blog_db pg_dump -U sob -Fc sob |
  openssl cms -encrypt -binary -stream -aes-256-gcm -outform DER -out "backups/$NAME.part" backup.crt
[ "$(stat -c%s "backups/$NAME.part")" -gt 4096 ]
mv "backups/$NAME.part" "backups/$NAME"
log "암호화한 덤프 $(stat -c%s "backups/$NAME")바이트 — backups/$NAME"
ls -1 backups/sob_*.dump.cms | head -n -"$KEEP_LOCAL" | xargs -r rm -f

# 올리기 전에 그 자리가 밖에서 열리는지 빈 파일로 본다. 열려 있으면 백업은 올리지 않는다.
echo "public access check" | aws s3 cp --only-show-errors - "s3://$BUCKET/$PREFIX/access-check.txt"
CODE=$(curl -s -o /dev/null -m 20 -w '%{http_code}' "https://$BUCKET.s3.$REGION.amazonaws.com/$PREFIX/access-check.txt")
if [ "$CODE" != 403 ]; then
  log "S3에 올리지 않음 — 로그인 없이 열리는 자리다(응답 $CODE). 버킷 정책을 먼저 고칠 것. 서버에는 남아 있다."
  exit 1
fi

aws s3 cp --only-show-errors "backups/$NAME" "s3://$BUCKET/$PREFIX/$NAME"
log "S3 업로드 끝 — s3://$BUCKET/$PREFIX/$NAME"
aws s3 ls "s3://$BUCKET/$PREFIX/sob_" | awk '{print $4}' | sort | head -n -"$KEEP_S3" |
  while read -r old; do aws s3 rm --only-show-errors "s3://$BUCKET/$PREFIX/$old"; done
