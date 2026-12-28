# jimu — 新入社員研修(事務職コース)

入社後の事務職向け研修eラーニング(研修時間 24 時間がゴール)。教材は入社前研修(nyusha)と同じで、デザインと進め方を入社後向けにした版。社内 VPS の同居アプリ規格(deploy-standard)に沿って載せる。配置は GitHub(`BOB-Salmon/jimu`)から `/var/www/jimu` に git clone し、更新は `deploy/update.sh`(git pull から再起動まで)。

- 受講者: `https://manabee.eightbit.co.jp/jimu/`
- 講師画面: `https://manabee.eightbit.co.jp/jimu/#teacher`
- 設置・更新の手順: [deploy/RUNBOOK.md](deploy/RUNBOOK.md)

## できること

- 応用編15単元（2日目：会社のお金と帳票・郵便・文書管理・給与と勤怠・会議・出張・ビジネス計算／3日目：社内の書類・コミュニケーション・ミス防止・個人情報・お客様対応・年間業務・デジタルと生成AI・自己管理）
- 応対シミュレーション21場面（相手のセリフに声で答え、音声認識で必要な言葉・NGな言葉を判定。マイクがなければ文字入力）
- 文書作成演習10課題（メール・送付状・議事録・稟議書・週報など。必須項目を自動チェック、講師画面で全文を確認）
- 総合演習「事務の1日」（12場面の判断）と修了テスト（全範囲から30問、80点で合格・修了証）

- ホームの「今日のタスク」(1日 8 時間ぶん、3つ): 教材を17項目読む・テストか復習で30問解く・タイピング5回。その日の数を自動で数える(全部クリアで +50 XP)。研修日は `CONFIG.DAYS` に日付を入れると固定、空なら受講者ごとに学習した日を1日目から数える
- 研修時間 24 時間のゴールと分野ごとの目安時間(24 マスのリング、目安と実績のバー)。操作がある間だけ 30 秒ごとに数え、3 分操作がなければ止まる
- 日報: その日の研修時間・読んだ教材・テスト結果を自動で集計し、「学んだこと」「わからなかったこと・質問」「明日やること」を書いて提出。講師は講師画面で日付ごとに一覧し、確認済みにしてコメントを返せる(受講者の日報画面とホームに届く)

- 9 分野の教材と確認テスト(80 点で修了)、やってみよう(Excel ミニシート・優先順位・あやしいメール)
- タイピング練習(ビジネスフレーズ/数字・英字・記号、1 分間、苦手キー分析)
- 道のりマップ(進むほど桜が咲く)、レベルと XP、バッジ 17 種、今日のミッション、修了証
- 講師画面: 進捗、分野別の定着度、よく間違える問題と多い誤答、学習時間帯、タイピング記録、個別の詳細と指導メモ案、CSV ダウンロード、受講者の削除

## 構成

| パス | 内容 |
|---|---|
| `public/index.html` | 画面(HTML・CSS・JS を 1 ファイルに収めたもの)。サーバーから配信されたときだけ、保存先がサーバーになる |
| `server/server.js` | Node.js 22 の HTTP サーバー(フレームワークなし)。`HOST`/`PORT` で待ち受け、strip 方式で `/` から受ける |
| `server/store.js` | 保存先。`DB_ENGINE=postgresql`(推奨)または `none`(`data/learners/*.json`) |
| `server/migrate.js` | テーブル作成と列の追加(講師コメント用の `feedback` 列)。何度実行してもよい(`deploy/hooks.sh` の `app_migrate` から実行) |
| `deploy/` | deploy-standard のひな形。`lib.sh`・`setup.sh`・`update.sh`・`run.sh` は規格のまま変更していない |
| `test/` | `npm test`(API の自動テスト。DB_ENGINE=none で一時ディレクトリに保存) |

依存は `pg`(PostgreSQL クライアント)だけ。`package-lock.json` で固定している。

## 規格の「アプリ側への要件」への対応

| 要件 | 対応 |
|---|---|
| 待ち受け | `HOST`・`PORT` を読む(既定 127.0.0.1:8007) |
| サブパス | **strip** で動く。画面からの API 呼び出しは相対 URL(`api/...`)なので `/jimu/` 配下で解決される。keep で届いても `BASE_PATH` を剥がして処理する |
| HTTPS の後ろ | `X-Forwarded-Proto: https` のときだけ Cookie に `Secure` を付ける。書き込み系 API は Origin を `X-Forwarded-Proto`+`Host` と照合(CSRF 対策) |
| Cookie | 名前は `jimu_sid`(受講者)・`jimu_teacher`(講師)、`Path=/jimu/`、`HttpOnly`、`SameSite=Lax` |
| 設定 | 秘密の値は `.env`(`TEACHER_PASSWORD`・`SESSION_SECRET`・`ENROLL_CODE`・`DB_*`)。リポジトリには書かない |
| 書き込み先 | postgresql のときは無し。none のときは `data/` だけ(`WRITABLE_DIRS=data`) |
| ビルド | `npm ci --omit=dev`(Node.js 22)。ビルド工程は無い |
| メモリ | 通常 50MB 前後 |
| ログ | 標準出力・標準エラーのみ |

## ログインの仕組み

- 受講者: 初回は名前(と参加コード `ENROLL_CODE`)で登録。サーバーが 10 文字の**ログインコード**(例 `ABCDE-23456`)を発行し、ホーム画面の一番上に表示する。別の端末やログアウト後はこのコードで続きから学習する。セッションは署名付き Cookie(180 日)
- 講師: `#teacher` を開き `TEACHER_PASSWORD` を入力(12 時間有効)
- 総当たり対策として、ログインは IP ごとに 10 分あたり受講者 20 回・講師 10 回まで

## 手元で動かす

```bash
npm ci
DB_ENGINE=none BASE_PATH=/jimu TEACHER_PASSWORD=teacher-pass-1 SESSION_SECRET=$(openssl rand -hex 32) npm start
# → http://127.0.0.1:8007/  (nginx の strip と同じく / で受ける)
npm test
```

## 画面を直すとき

`public/index.html` を直接編集してよい。冒頭の `CONFIG` で入社日(`START`)・タイピング目標(`GOAL`)・合格点(`PASS`)を変えられる。
