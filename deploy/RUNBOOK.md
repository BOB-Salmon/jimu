# jimu(新入社員研修 事務職コース)設置・更新の手順書

VPS(AlmaLinux 10、CCNAVI ほかと同居)に `jimu` を設置する手順。規格は deploy-standard の README を参照。

| 項目 | 値 |
|---|---|
| 公開URL | `https://manabee.eightbit.co.jp/jimu/`(講師画面は末尾に `#teacher`。IP アドレスの `https://160.251.252.27/jimu/` でも開ける。ドメイン用の server ブロックが `conf.d/*.locations` を読み込むので、nginx の追加設定は不要) |
| 配置先 | `/var/www/jimu`(root 所有。書き込めるのは `.env` の `WRITABLE_DIRS` だけ) |
| 実行ユーザー / サービス | `jimu`(ログイン不可)/ `jimu.service` |
| 内部ポート | `127.0.0.1:8007` |
| 設定 | `/var/www/jimu/.env`(root:jimu 0640) |
| nginx | `/etc/nginx/conf.d/jimu.locations`(setup.sh / update.sh が置く) |

## 1. 事前確認

```bash
free -m                                   # 空きメモリ(MemoryMax は 512M)
ss -ltnp | grep :8007                   # 何も出ない
nginx -T 2>/dev/null | grep 'conf.d/\*.locations'   # include がある
```

- [ ] deploy-standard のポート台帳に `jimu` と `8007` を記入した(8007 が使われていたら、空いている番号に読み替えて `.env` の `PORT` に書く)

## 2. リポジトリを置く(GitHub から clone)

リポジトリ: `https://github.com/BOB-Salmon/jimu`。`.env`・`node_modules` は入っていない(`.gitignore`)。

```bash
sudo git clone https://github.com/BOB-Salmon/jimu.git /var/www/jimu
sudo git -C /var/www/jimu log --oneline -1
```

リポジトリを非公開にした場合は、サーバー用の読み取り専用の鍵(Deploy key)で clone する:

```bash
sudo ssh-keygen -t ed25519 -N "" -C "jimu-deploy" -f /root/.ssh/jimu_deploy
sudo cat /root/.ssh/jimu_deploy.pub     # GitHub のリポジトリ → Settings → Deploy keys → Add(Allow write access は付けない)
sudo tee -a /root/.ssh/config >/dev/null <<'CFG'
Host github-jimu
  HostName github.com
  User git
  IdentityFile /root/.ssh/jimu_deploy
  IdentitiesOnly yes
CFG
sudo git clone git@github-jimu:BOB-Salmon/jimu.git /var/www/jimu
```

## 3. 初回セットアップ

```bash
sudo bash /var/www/jimu/deploy/setup.sh     # 1 回目は .env を作って止まる
openssl rand -hex 24                         # DB_PASSWORD 用(ほかの秘密の値もこれで作る)
openssl rand -hex 32                         # SESSION_SECRET 用
sudo vi /var/www/jimu/.env                  # CHANGE_ME をすべて書き換える(下の「.env に書く値」を参照)
sudo bash /var/www/jimu/deploy/setup.sh     # 2 回目で最後まで進む
```

### .env に書く値

| 項目 | 値 |
|---|---|
| `PORT` | `8007` |
| `DB_ENGINE` | `postgresql`(推奨)。DB を使わない場合は `none` にして DB_* の行を消し、`WRITABLE_DIRS=data` にする。**mysql には対応していない** |
| `DB_PASSWORD` | `openssl rand -hex 24` の結果 |
| `TEACHER_PASSWORD` | 講師画面のパスワード(10 文字以上)。講師にだけ伝える |
| `SESSION_SECRET` | `openssl rand -hex 32` の結果(32 文字以上) |
| `ENROLL_CODE` | 受講者が最初の登録で入力する参加コード(例: `jimu2027`)。空にすると URL を知っている人は誰でも登録できるので、**設定を推奨** |

`HOST=127.0.0.1`・`BASE_PATH=/jimu`・`HEALTH_PATH=/` はひな形のまま。

- [ ] 最後に「完了」と表示された(起動確認・nginx の反映まで自動で行う)

## 4. 動作確認

```bash
systemctl status jimu --no-pager
curl -kI https://localhost/jimu/            # 200
curl -kI https://localhost/                  # CCNAVI が従来どおり
```

- [ ] ブラウザで `https://manabee.eightbit.co.jp/jimu/` が崩れずに表示され、ログイン・保存ができる
- [ ] ほかのアプリ(CCNAVI・Manabee・sg)が従来どおり開ける

## 5. アプリ固有

### 使い方を伝える

| 誰に | 伝えること |
|---|---|
| 受講者 | URL `https://manabee.eightbit.co.jp/jimu/` と参加コード(`ENROLL_CODE`)。初回は名前と参加コードで登録する。登録後にホーム画面の一番上に出る**ログインコード**で、別の端末やログアウト後も続きから学習できる |
| 講師 | URL `https://manabee.eightbit.co.jp/jimu/#teacher` と `TEACHER_PASSWORD`。ログインは 12 時間有効 |

- 受講者がログインコードを忘れたら、講師画面で受講者を選ぶと「個別の詳細」に表示される。
- 講師画面の「CSVをダウンロード」で、全員の進捗を Excel で開ける CSV(UTF-8 BOM 付き)で保存できる。
- テスト登録などの不要な受講者は、講師画面の「個別の詳細」→「この受講者を削除」で消せる(元に戻せない)。

### 設定を変える

`TEACHER_PASSWORD`・`ENROLL_CODE` などを変えたら、再起動で反映する(`SESSION_SECRET` を変えると全員がログアウトされる。受講者はログインコードで入り直せる):

```bash
sudo vi /var/www/jimu/.env
sudo systemctl restart jimu
journalctl -u jimu -n 20 --no-pager      # [start] ... listening が出ていれば OK
```

入社日・タイピング目標・合格点は `public/index.html` 冒頭の `CONFIG` で変える(リポジトリを直して push → 6. 更新)。

### データの確認・バックアップ(規格外。必要に応じて)

```bash
# 受講者数と最終更新(DB_ENGINE=postgresql)
sudo -u postgres psql -d jimu -c "SELECT count(*), max(updated_at) FROM learners;"
# バックアップ(研修期間中は定期的に取ると安心)
sudo -u postgres pg_dump -Fc jimu > /root/jimu_$(date +%Y%m%d).dump
# 戻すとき
sudo -u postgres pg_restore --clean -d jimu /root/jimu_YYYYMMDD.dump
```

DB_ENGINE=none のときは `/var/www/jimu/data/learners/` の JSON ファイルが受講者 1 人ずつのデータ。

### 動作の目安

- メモリ: 通常 50MB 前後(MemoryMax=512M に十分収まる)。
- ログ: `journalctl -u jimu -f`。登録・講師ログイン・削除・エラーが 1 行ずつ出る。

## 6. 更新

GitHub に新しい版が入ったら、サーバーで update.sh を実行する(git pull から再起動・起動確認まで自動)。`.env` は git の管理外なので上書きされない。

```bash
sudo bash /var/www/jimu/deploy/update.sh
```

git pull → app_build → 権限 → app_migrate → サービス定義の反映 → 再起動・起動確認 → nginx の location の反映。

## 7. つまずきやすい点

| 症状 | 確認すること |
|---|---|
| 502 Bad Gateway | `systemctl status jimu`、`journalctl -u jimu -n 100 --no-pager`。`.env` の PORT と待ち受けポートが合っているか |
| 404(nginx) | `app.locations` の strip / keep がアプリと合っているか。strip は `proxy_pass` 末尾の `/` が必須 |
| ログインできない・ループする | HTTPS 前提の Cookie(Secure)・CSRF の設定。アプリが `X-Forwarded-Proto` を信頼しているか |
| Permission denied | 書き込み先が `.env` の `WRITABLE_DIRS` に入っているか(入れたら update.sh を再実行) |
| 再起動を繰り返す / OOM | `journalctl -u jimu` に `memory` の記録。`app.service` の MemoryMax を見直す(`free -m` で余裕を確認) |
| CSS・JS が出ない | URL に `/jimu/` が付いているか(アプリの BASE_PATH 対応) |

## 8. ロールバック

1 つ前の版に戻す(DB は戻らない):

```bash
sudo git -C /var/www/jimu log --oneline -5
sudo git -C /var/www/jimu checkout <戻したいコミット> -- .     # ファイルだけその版に戻す
sudo bash /var/www/jimu/deploy/update.sh --no-pull
```

更新前に控えたフォルダ(`/root/jimu_prev_日付`)から戻してもよい。

止める(ほかのアプリには影響しない):

```bash
sudo rm /etc/nginx/conf.d/jimu.locations && sudo nginx -t && sudo systemctl reload nginx
sudo systemctl disable --now jimu
```

完全に消す(元に戻せない):

```bash
sudo rm -rf /var/www/jimu /etc/systemd/system/jimu.service
sudo systemctl daemon-reload
sudo userdel jimu
# PostgreSQL: sudo -u postgres psql -c "DROP DATABASE jimu;" -c "DROP ROLE jimu;"
# MySQL:      mysql -u root -p -e "DROP DATABASE jimu; DROP USER 'jimu'@'localhost', 'jimu'@'127.0.0.1';"
```
