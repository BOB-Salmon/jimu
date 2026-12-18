# shellcheck shell=bash
# setup.sh / update.sh / run.sh が読み込む共通処理(規格 deploy-standard の一部。アプリごとに書き換えない)。
set -euo pipefail

DEPLOY_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="$(dirname "$DEPLOY_DIR")"
APP="$(basename "$APP_DIR")"
ENV_FILE="$APP_DIR/.env"
UNIT_DST="/etc/systemd/system/$APP.service"
LOC_DST="/etc/nginx/conf.d/$APP.locations"

step() { printf '\n==== %s\n' "$*"; }
ok()   { printf '  OK   %s\n' "$*"; }
warn() { printf '  注意 %s\n' "$*"; }
die()  { printf '\n  中止 %s\n' "$*" >&2; exit 1; }

require_root() {
  [ "$(id -u)" -eq 0 ] || die "root で実行してください(sudo bash $0)"
}

check_app_name() {
  [ "$APP_DIR" = "/var/www/$APP" ] || die "リポジトリは /var/www/<アプリ名> に置いてください(今は $APP_DIR)"
  [[ "$APP" =~ ^[a-z][a-z0-9]{1,30}$ ]] || die "アプリ名(ディレクトリ名)は英小文字で始まる英小文字・数字 2〜31 文字にしてください: $APP"
}

# .env から値を 1 つ読む(.env をシェルとして実行しない。systemd の EnvironmentFile と同じく 1 行 1 項目)
envval() {
  [ -f "$ENV_FILE" ] || return 0
  { grep -E "^$1=" "$ENV_FILE" || true; } | tail -n1 | cut -d= -f2- \
    | sed -E 's/^"(.*)"$/\1/; s/^'"'"'(.*)'"'"'$/\1/'
}

load_env() {
  [ -f "$ENV_FILE" ] || die "$ENV_FILE がありません(先に setup.sh を実行してください)"
  if grep -q 'CHANGE_ME' "$ENV_FILE"; then
    die "$ENV_FILE に CHANGE_ME が残っています。値を書き換えてください(DB を使わない場合は DB_ENGINE=none にして DB_* の行を消す)"
  fi
  HOST="$(envval HOST)"
  PORT="$(envval PORT)"
  BASE_PATH="$(envval BASE_PATH)"
  HEALTH_PATH="$(envval HEALTH_PATH)"; HEALTH_PATH="${HEALTH_PATH:-/}"
  WRITABLE_DIRS="$(envval WRITABLE_DIRS)"
  DB_ENGINE="$(envval DB_ENGINE)"; DB_ENGINE="${DB_ENGINE:-none}"
  DB_HOST="$(envval DB_HOST)"; DB_HOST="${DB_HOST:-127.0.0.1}"
  DB_PORT="$(envval DB_PORT)"
  DB_NAME="$(envval DB_NAME)"
  DB_USER="$(envval DB_USER)"
  DB_PASSWORD="$(envval DB_PASSWORD)"

  [ "$HOST" = "127.0.0.1" ] || die ".env の HOST は 127.0.0.1 にしてください(nginx を通さずに外からつながらないように)"
  [[ "$PORT" =~ ^[0-9]+$ ]] || die ".env の PORT が数字ではありません: $PORT"
  [ "$BASE_PATH" = "/$APP" ] || die ".env の BASE_PATH は /$APP にしてください(今は $BASE_PATH)"
  case "$DB_ENGINE" in
    postgresql) DB_PORT="${DB_PORT:-5432}" ;;
    mysql)      DB_PORT="${DB_PORT:-3306}" ;;
    none)       return 0 ;;
    *) die ".env の DB_ENGINE は postgresql / mysql / none のどれかにしてください: $DB_ENGINE" ;;
  esac
  [[ "$DB_NAME" =~ ^[a-z][a-z0-9_]{0,30}$ ]] || die ".env の DB_NAME は英小文字・数字・_ にしてください: $DB_NAME"
  [[ "$DB_USER" =~ ^[a-z][a-z0-9_]{0,30}$ ]] || die ".env の DB_USER は英小文字・数字・_ にしてください: $DB_USER"
  [[ "$DB_PASSWORD" =~ ^[A-Za-z0-9_-]{16,}$ ]] || die ".env の DB_PASSWORD は英数字 16 文字以上にしてください(openssl rand -hex 24 で作る)"
}

# アプリの .env を環境変数として読み込み、/var/www/<app> をカレントにしてコマンドを実行する。
#   run_in_app_env <root|app> <pipe|pty> コマンド...
# 実行の仕方は systemd(<app>.service)と同じなので、.env の値に空白や記号があっても崩れない。
run_in_app_env() {
  local who="$1" mode="$2"; shift 2
  local uid=0 gid=0
  [ "$who" = app ] && { uid="$APP"; gid="$APP"; }
  systemd-run --quiet --wait --collect "--$mode" \
    --uid="$uid" --gid="$gid" \
    -p EnvironmentFile="$ENV_FILE" -p WorkingDirectory="$APP_DIR" \
    -E PATH="$PATH" \
    /bin/bash -c 'exec "$@"' bash "$@"
}

# deploy/hooks.sh の関数を呼ぶ(app_build は root、app_migrate はアプリ専用ユーザー)
run_hook() {
  local name="$1" who="$2"
  run_in_app_env "$who" pipe /bin/bash -euo pipefail -c '
    source deploy/hooks.sh
    if declare -F "$1" >/dev/null; then "$1"; else echo "  ($1 は hooks.sh に無いのでスキップ)"; fi
  ' bash "$name"
}

# 権限: リポジトリは root 所有(アプリからは読むだけ)。書き込めるのは WRITABLE_DIRS と .env の読み取りだけ。
# アプリが乗っ取られても、root が実行する deploy/*.sh や他アプリの .env を書き換え・読み取りできないようにする。
fix_perms() {
  local d prune=()
  for d in $WRITABLE_DIRS; do
    case "$d" in /*|*..*|.|./) die "WRITABLE_DIRS はリポジトリの中の相対パスで書いてください: $d" ;; esac
    d="${d%/}"
    mkdir -p "$APP_DIR/$d"
    prune+=( -path "$APP_DIR/$d" -prune -o )
  done
  # WRITABLE_DIRS 以外: root 所有・他ユーザーは読むだけ
  find "$APP_DIR" "${prune[@]}" -print0 | xargs -0 -r chown -h root:root
  find "$APP_DIR" "${prune[@]}" ! -type l -print0 | xargs -0 -r chmod u+rwX,go+rX,go-w
  # WRITABLE_DIRS: アプリ専用ユーザーの所有(中のファイルの読み取り権限はアプリが作ったときのまま)
  for d in $WRITABLE_DIRS; do
    d="${d%/}"
    chown -R "$APP:$APP" "$APP_DIR/$d"
    chmod 0755 "$APP_DIR/$d"
  done
  chown "root:$APP" "$ENV_FILE"
  chmod 0640 "$ENV_FILE"
}

render() {  # テンプレートの __APP__ / __PORT__ を置き換えて標準出力へ
  sed -e "s#__APP__#$APP#g" -e "s#__PORT__#${PORT:-}#g" "$1"
}

# systemd のサービス定義を置く。変わったときだけ daemon-reload する
install_unit() {
  local tmp; tmp="$(mktemp)"
  render "$DEPLOY_DIR/app.service" > "$tmp"
  grep -qE '^ExecStart=CHANGE_ME' "$tmp" && { rm -f "$tmp"; die "deploy/app.service の ExecStart を書いてください"; }
  if cmp -s "$tmp" "$UNIT_DST"; then
    ok "$UNIT_DST(変更なし)"
  else
    install -m 0644 "$tmp" "$UNIT_DST"
    systemctl daemon-reload
    ok "$UNIT_DST を更新"
  fi
  rm -f "$tmp"
}

# nginx の location を /etc/nginx/conf.d/<app>.locations に置く。
# 他のアプリのパスを横取りしないよう、location はすべて /<app> で始まることを確かめる。nginx -t に失敗したら元に戻す
install_locations() {
  local tmp bak="" bad
  tmp="$(mktemp)"
  render "$DEPLOY_DIR/app.locations" > "$tmp"
  bad="$(grep -nE '^\s*location\s' "$tmp" | grep -vE "location\s+(=\s*|\^~\s*)?/$APP([/ {]|$)" || true)"
  if [ -n "$bad" ]; then rm -f "$tmp"; die "deploy/app.locations に /$APP 以外の location があります:
$bad"; fi
  if cmp -s "$tmp" "$LOC_DST"; then ok "$LOC_DST(変更なし)"; rm -f "$tmp"; return 0; fi
  if [ -f "$LOC_DST" ]; then bak="$(mktemp)"; cp -p "$LOC_DST" "$bak"; fi
  install -m 0644 "$tmp" "$LOC_DST"; rm -f "$tmp"
  if nginx -t 2>/tmp/nginx-test.$$; then
    systemctl reload nginx
    ok "$LOC_DST を反映(nginx reload)"
    rm -f "$bak" /tmp/nginx-test.$$
  else
    cat /tmp/nginx-test.$$ >&2; rm -f /tmp/nginx-test.$$
    if [ -n "$bak" ]; then mv "$bak" "$LOC_DST"; else rm -f "$LOC_DST"; fi
    die "nginx -t に失敗したので $LOC_DST を元に戻しました(nginx は reload していないので、動作中の設定はそのまま)"
  fi
}

# 起動確認: PORT に HTTP でつながり、500 未満が返ること(400 や 404 でも「動いている」とみなす)
health_check() {
  local i code=000
  for i in $(seq 1 30); do
    code="$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$PORT$HEALTH_PATH" || true)"
    if [ "$code" != 000 ] && [ "$code" -lt 500 ]; then ok "起動確認 http://127.0.0.1:$PORT$HEALTH_PATH → $code"; return 0; fi
    sleep 1
  done
  die "起動確認に失敗しました(最後の応答: $code)。journalctl -u $APP -n 100 --no-pager を確認してください"
}
