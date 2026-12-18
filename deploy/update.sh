#!/bin/bash
# 更新(規格 deploy-standard の一部。アプリごとに書き換えない)。
#   実行: sudo bash /var/www/<app>/deploy/update.sh
#         sudo bash /var/www/<app>/deploy/update.sh --no-pull   (git pull せずにビルド以降だけ。ロールバック時など)
# git pull → ビルド → 権限 → マイグレーション → サービス定義の反映 → 再起動・起動確認 → nginx の location の反映
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

require_root
check_app_name
load_env

AFTER="$(git -C "$APP_DIR" rev-parse --short HEAD)"
if [ "${1:-}" = "--no-pull" ]; then
  step "1. git pull(省略。今のコミット $AFTER のまま)"
else
  step "1. git pull($APP)"
  BEFORE="$AFTER"
  git -C "$APP_DIR" pull --ff-only
  AFTER="$(git -C "$APP_DIR" rev-parse --short HEAD)"
  echo "  $BEFORE → $AFTER"
  # git pull で deploy/ のスクリプト自体が変わった場合に備え、以降は新しい update.sh で実行し直す
  if [ "$BEFORE" != "$AFTER" ]; then
    exec bash "$DEPLOY_DIR/update.sh" --no-pull
  fi
fi

step "2. ビルド(app_build を root で実行)"
run_hook app_build root
fix_perms

step "3. マイグレーション(app_migrate を $APP ユーザーで実行)"
run_hook app_migrate app

step "4. systemd($APP.service)"
install_unit
systemctl restart "$APP"
health_check

step "5. nginx($LOC_DST)"
install_locations

step "完了($AFTER)"
echo "  ブラウザで https://<VPS_IP>$BASE_PATH/ を確認してください"
