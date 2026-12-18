# shellcheck shell=bash
# アプリ固有の処理(このファイルはアプリごとに書く)。setup.sh / update.sh が呼ぶ。
# どちらの関数も、/var/www/<app> をカレントに、.env を環境変数として読み込んだ状態で呼ばれる。
# 途中のコマンドが失敗すると、そこで止まる(set -euo pipefail)。
#
#   app_build   : root で実行。依存のインストール・ビルド・静的ファイルの生成など、リポジトリの中に書き込む処理
#   app_migrate : アプリ専用ユーザーで実行。DB のマイグレーションなど。リポジトリには書き込めない(書けるのは WRITABLE_DIRS だけ)
#
# サーバーにあるもの: Python 3.12(python3.12)、Node.js 22(node / npm)。それ以外が必要なら導入を相談する

app_build() {
  # Node.js 22。package-lock.json どおりに本番用の依存だけを入れる(ビルド工程はない。画面は public/index.html 1 ファイル)
  npm ci --omit=dev --no-audit --no-fund
}

app_migrate() {
  # DB_ENGINE=postgresql なら learners テーブルを作る(既にあれば何もしない)。none なら data/learners を用意する
  node server/migrate.js
}
