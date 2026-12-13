#!/bin/bash
# SoB 백업 풀기 — 맥에서 돈다. 열쇠는 키체인(sources-of-bumang-backup)에서 꺼내고 파일로 쓰지 않는다.
#   bash deploy/restore.sh <백업.dump.cms> > sob.dump     푼 덤프(개인 기록이니 쓰고 지운다)
#   그다음: pg_restore --no-owner -d <빈 데이터베이스> sob.dump
# 맥을 바꿨으면 비밀번호 관리자에 둔 열쇠를 먼저 넣는다(붙여 넣으라고 물어봄):
#   security add-generic-password -s sources-of-bumang-backup -a backup-key -w
set -euo pipefail
KEY=$(security find-generic-password -s sources-of-bumang-backup -a backup-key -w)
OPENSSL="${OPENSSL:-/opt/homebrew/bin/openssl}" # 맥에 딸린 LibreSSL이 아니라 OpenSSL 3 이상
"$OPENSSL" cms -decrypt -binary -inform DER -in "$1" \
  -inkey <(printf -- '-----BEGIN PRIVATE KEY-----\n%s\n-----END PRIVATE KEY-----\n' "$(fold -w 64 <<<"$KEY")")
