#!/bin/bash
# アプリのコマンドを、アプリ専用ユーザーで .env を読み込んで実行する(規格 deploy-standard の一部。書き換えない)。
# カレントは /var/www/<app>。<app>.service と同じ環境で動くので、.env の値が崩れない。
#
#   sudo bash /var/www/<app>/deploy/run.sh venv/bin/python manage.py createsuperuser
#   sudo bash /var/www/<app>/deploy/run.sh npm run admin:create -- <ID>
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

require_root
check_app_name
[ $# -ge 1 ] || die "使い方: sudo bash $0 <コマンド> [引数...]"
[ -f "$ENV_FILE" ] || die "$ENV_FILE がありません"

if [ -t 0 ] && [ -t 1 ]; then mode=pty; else mode=pipe; fi
run_in_app_env app "$mode" "$@"
