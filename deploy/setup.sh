#!/bin/bash
# 初回セットアップ(規格 deploy-standard の一部。アプリごとに書き換えない。アプリ固有の処理は hooks.sh に書く)。
#   前提: /var/www/<app> にリポジトリを git clone 済み(deploy/RUNBOOK.md の 1〜2)
#   実行: sudo bash /var/www/<app>/deploy/setup.sh
# 何度実行してもよい(ユーザー・DB が既にあれば飛ばす)。
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

require_root
check_app_name

# ---------------------------------------------------------------------------
step "1. 前提の確認($APP)"
for c in git curl nginx systemd-run runuser ss; do
  command -v "$c" >/dev/null 2>&1 || die "$c が見つかりません"
done
nginx -T 2>/dev/null | grep -qE 'include\s+/etc/nginx/conf\.d/\*\.locations' \
  || die "nginx の 443 の server {} に include /etc/nginx/conf.d/*.locations; がありません(CCNAVI リポジトリの deploy/nginx.conf を反映してください)"
ok "nginx の *.locations の読み込み"

# ---------------------------------------------------------------------------
step "2. アプリ専用ユーザー $APP"
if id "$APP" >/dev/null 2>&1; then ok "作成済み"; else
  useradd --system --home-dir "$APP_DIR" --no-create-home --shell /sbin/nologin "$APP"
  ok "作成しました(ログイン不可)"
fi

# ---------------------------------------------------------------------------
step "3. 設定ファイル $ENV_FILE"
if [ ! -f "$ENV_FILE" ]; then
  render "$DEPLOY_DIR/.env.example" > "$ENV_FILE"
  chown "root:$APP" "$ENV_FILE"; chmod 0640 "$ENV_FILE"
  die "$ENV_FILE を作りました。CHANGE_ME の項目を書き換えてから、もう一度実行してください"
fi
load_env
ok "HOST=$HOST PORT=$PORT BASE_PATH=$BASE_PATH DB_ENGINE=$DB_ENGINE"
if ! systemctl is-active --quiet "$APP" && [ -n "$(ss -ltnH "sport = :$PORT")" ]; then
  die "ポート $PORT はほかのプロセスが使っています(ss -ltnp | grep :$PORT)。ポート台帳を確認してください"
fi
ok "ポート $PORT"

# ---------------------------------------------------------------------------
step "4. データベース($DB_ENGINE)"
case "$DB_ENGINE" in
  postgresql)
    command -v psql >/dev/null || die "psql が見つかりません"
    if PGPASSWORD="$DB_PASSWORD" psql -h "$DB_HOST" -p "$DB_PORT" -U "$DB_USER" -d "$DB_NAME" -XAtqc 'select 1' >/dev/null 2>&1; then
      ok "$DB_NAME に $DB_USER で接続できます(作成済み)"
    else
      # 値は psql の変数(:'名前')で渡し、SQL の中で正しく引用する
      (cd /tmp && runuser -u postgres -- psql -X -q -v ON_ERROR_STOP=1 -d postgres \
        -v u="$DB_USER" -v pw="$DB_PASSWORD" -v d="$DB_NAME" <<'SQL'
SELECT format('CREATE ROLE %I LOGIN PASSWORD %L', :'u', :'pw') WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'u') \gexec
SELECT format('CREATE DATABASE %I OWNER %I ENCODING ''UTF8'' TEMPLATE template0', :'d', :'u') WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = :'d') \gexec
SQL
      )
      PGPASSWORD="$DB_PASSWORD" psql -h "$DB_HOST" -p "$DB_PORT" -U "$DB_USER" -d "$DB_NAME" -XAtqc 'select 1' >/dev/null \
        || die "作成後に接続できません。ロールが既にあってパスワードが違う場合: sudo -u postgres psql -c \"ALTER ROLE $DB_USER PASSWORD '...'\""
      ok "ロール $DB_USER と DB $DB_NAME を作成しました"
    fi
    ;;
  mysql)
    command -v mysql >/dev/null || die "mysql が見つかりません"
    if MYSQL_PWD="$DB_PASSWORD" mysql -h "$DB_HOST" -P "$DB_PORT" -u "$DB_USER" -e 'select 1' "$DB_NAME" >/dev/null 2>&1; then
      ok "$DB_NAME に $DB_USER で接続できます(作成済み)"
    else
      echo "  MySQL の root のパスワードを入力してください(DB とユーザーを作るため。どこにも保存しません)"
      mysql -u root -p <<SQL
CREATE DATABASE IF NOT EXISTS \`$DB_NAME\` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;
CREATE USER IF NOT EXISTS '$DB_USER'@'localhost' IDENTIFIED BY '$DB_PASSWORD';
CREATE USER IF NOT EXISTS '$DB_USER'@'127.0.0.1' IDENTIFIED BY '$DB_PASSWORD';
GRANT ALL PRIVILEGES ON \`$DB_NAME\`.* TO '$DB_USER'@'localhost', '$DB_USER'@'127.0.0.1';
SQL
      MYSQL_PWD="$DB_PASSWORD" mysql -h "$DB_HOST" -P "$DB_PORT" -u "$DB_USER" -e 'select 1' "$DB_NAME" >/dev/null \
        || die "作成後に接続できません。ユーザーが既にあってパスワードが違う場合: ALTER USER '$DB_USER'@'localhost' IDENTIFIED BY '...'(127.0.0.1 も同様)"
      ok "ユーザー $DB_USER と DB $DB_NAME を作成しました"
    fi
    ;;
  none) ok "DB は使わない" ;;
esac

# ---------------------------------------------------------------------------
step "5. ビルド(hooks.sh の app_build を root で実行)"
run_hook app_build root
fix_perms
ok "権限: リポジトリは root 所有、書き込み可は [${WRITABLE_DIRS:-なし}]、.env は root:$APP 0640"

# ---------------------------------------------------------------------------
step "6. マイグレーション(hooks.sh の app_migrate を $APP ユーザーで実行)"
run_hook app_migrate app

# ---------------------------------------------------------------------------
step "7. systemd($APP.service)"
install_unit
systemctl enable "$APP" >/dev/null 2>&1
systemctl restart "$APP"
health_check

# ---------------------------------------------------------------------------
step "8. nginx($LOC_DST)"
install_locations

step "完了"
cat <<EOF
  ブラウザで https://<VPS_IP>$BASE_PATH/ を開いて確認してください。
  アプリのコマンド(管理ユーザーの作成など)は: sudo bash $DEPLOY_DIR/run.sh <コマンド...>
  ログ: journalctl -u $APP -f
EOF
