# nyusha(入社前研修 2027 事務職コース)設置・更新の手順書

VPS(AlmaLinux 10、CCNAVI ほかと同居)に `nyusha` を設置する手順。規格は deploy-standard の README を参照。

| 項目 | 値 |
|---|---|
| 公開URL | `https://<VPS_IP>/nyusha/`(講師画面は末尾に `#teacher`。サーバー内では nginx が https を 8443 番でまとめて受け、パスごとに振り分ける) |
| 配置先 | `/var/www/nyusha`(root 所有。書き込めるのは `.env` の `WRITABLE_DIRS` だけ) |
| 実行ユーザー / サービス | `nyusha`(ログイン不可)/ `nyusha.service` |
| 内部ポート | `127.0.0.1:8006` |
| 設定 | `/var/www/nyusha/.env`(root:nyusha 0640) |
| nginx | `/etc/nginx/conf.d/nyusha.locations`(setup.sh / update.sh が置く) |

## 1. 事前確認

```bash
free -m                                   # 空きメモリ(MemoryMax は 512M)
ss -ltnp | grep :8006                   # 何も出ない
nginx -T 2>/dev/null | grep 'conf.d/\*.locations'   # include がある
```

- [ ] deploy-standard のポート台帳に `nyusha` と `8006` を記入した

## 2. リポジトリを置く(直接配置)

GitHub からの clone ではなく、配布ファイル `nyusha.tar.gz`(変更履歴 `.git` 入り。`node_modules`・`.env` は含まない)を直接置く。
`.git` が入っているので、update.sh(`--no-pull`)とロールバックの手順はそのまま使える。

```bash
# 手元の PC から(WinSCP などで /root/ に置いてもよい)
scp nyusha.tar.gz root@<VPS_IP>:/root/

# サーバーで
sudo mkdir -p /var/www/nyusha
sudo tar -xzf /root/nyusha.tar.gz -C /var/www/nyusha
ls -a /var/www/nyusha                     # .git deploy package.json public server … が並ぶ
sudo git -C /var/www/nyusha log --oneline -1
```

## 3. 初回セットアップ

```bash
sudo bash /var/www/nyusha/deploy/setup.sh     # 1 回目は .env を作って止まる
openssl rand -hex 24                         # DB_PASSWORD 用(ほかの秘密の値もこれで作る)
openssl rand -hex 32                         # SESSION_SECRET 用
sudo vi /var/www/nyusha/.env                  # CHANGE_ME をすべて書き換える(下の「.env に書く値」を参照)
sudo bash /var/www/nyusha/deploy/setup.sh     # 2 回目で最後まで進む
```

### .env に書く値

| 項目 | 値 |
|---|---|
| `PORT` | `8006` |
| `DB_ENGINE` | `postgresql`(推奨)。DB を使わない場合は `none` にして DB_* の行を消し、`WRITABLE_DIRS=data` にする。**mysql には対応していない** |
| `DB_PASSWORD` | `openssl rand -hex 24` の結果 |
| `TEACHER_PASSWORD` | 講師画面のパスワード(10 文字以上)。講師にだけ伝える |
| `SESSION_SECRET` | `openssl rand -hex 32` の結果(32 文字以上) |
| `ENROLL_CODE` | 受講者が最初の登録で入力する参加コード(例: `sakura2027`)。空にすると URL を知っている人は誰でも登録できるので、**設定を推奨** |

`HOST=127.0.0.1`・`BASE_PATH=/nyusha`・`HEALTH_PATH=/` はひな形のまま。

- [ ] 最後に「完了」と表示された(起動確認・nginx の反映まで自動で行う)

## 4. 動作確認

```bash
systemctl status nyusha --no-pager
curl -kI https://localhost:8443/nyusha/       # 200
curl -kI https://localhost:8443/             # CCNAVI が従来どおり
```

- [ ] ブラウザで `https://<VPS_IP>/nyusha/` が崩れずに表示され、ログイン・保存ができる
- [ ] ほかのアプリ(CCNAVI・Manabee・sg)が従来どおり開ける

## 5. アプリ固有

### 使い方を伝える

| 誰に | 伝えること |
|---|---|
| 受講者 | URL `https://<VPS_IP>/nyusha/` と参加コード(`ENROLL_CODE`)。初回は名前と参加コードで登録する。登録後にホーム画面の一番上に出る**ログインコード**で、別の端末やログアウト後も続きから学習できる |
| 講師 | URL `https://<VPS_IP>/nyusha/#teacher` と `TEACHER_PASSWORD`。ログインは 12 時間有効 |

- 受講者がログインコードを忘れたら、講師画面で受講者を選ぶと「個別の詳細」に表示される。
- 講師画面の「CSVをダウンロード」で、全員の進捗を Excel で開ける CSV(UTF-8 BOM 付き)で保存できる。
- テスト登録などの不要な受講者は、講師画面の「個別の詳細」→「この受講者を削除」で消せる(元に戻せない)。

### 設定を変える

`TEACHER_PASSWORD`・`ENROLL_CODE` などを変えたら、再起動で反映する(`SESSION_SECRET` を変えると全員がログアウトされる。受講者はログインコードで入り直せる):

```bash
sudo vi /var/www/nyusha/.env
sudo systemctl restart nyusha
journalctl -u nyusha -n 20 --no-pager      # [start] ... listening が出ていれば OK
```

入社日・タイピング目標・合格点は `public/index.html` 冒頭の `CONFIG` で変える(リポジトリを直して push → 6. 更新)。

### データの確認・バックアップ(規格外。必要に応じて)

```bash
# 受講者数と最終更新(DB_ENGINE=postgresql)
sudo -u postgres psql -d nyusha -c "SELECT count(*), max(updated_at) FROM learners;"
# バックアップ(研修期間中は定期的に取ると安心)
sudo -u postgres pg_dump -Fc nyusha > /root/nyusha_$(date +%Y%m%d).dump
# 戻すとき
sudo -u postgres pg_restore --clean -d nyusha /root/nyusha_YYYYMMDD.dump
```

DB_ENGINE=none のときは `/var/www/nyusha/data/learners/` の JSON ファイルが受講者 1 人ずつのデータ。

### 動作の目安

- メモリ: 通常 50MB 前後(MemoryMax=512M に十分収まる)。
- ログ: `journalctl -u nyusha -f`。登録・講師ログイン・削除・エラーが 1 行ずつ出る。

## 6. 更新

新しい `nyusha.tar.gz` を受け取ったら、上書きで展開してから `--no-pull` で更新する(GitHub から pull しないため)。`.env` は配布ファイルに入っていないので上書きされない。

```bash
sudo cp -a /var/www/nyusha /root/nyusha_prev_$(date +%Y%m%d)      # 念のため今の版を控える(.env も入る)
sudo tar -xzf /root/nyusha.tar.gz -C /var/www/nyusha
sudo bash /var/www/nyusha/deploy/update.sh --no-pull
```

app_build → 権限 → app_migrate → サービス定義の反映 → 再起動・起動確認 → nginx の location の反映。

## 7. つまずきやすい点

| 症状 | 確認すること |
|---|---|
| 502 Bad Gateway | `systemctl status nyusha`、`journalctl -u nyusha -n 100 --no-pager`。`.env` の PORT と待ち受けポートが合っているか |
| 404(nginx) | `app.locations` の strip / keep がアプリと合っているか。strip は `proxy_pass` 末尾の `/` が必須 |
| ログインできない・ループする | HTTPS 前提の Cookie(Secure)・CSRF の設定。アプリが `X-Forwarded-Proto` を信頼しているか |
| Permission denied | 書き込み先が `.env` の `WRITABLE_DIRS` に入っているか(入れたら update.sh を再実行) |
| 再起動を繰り返す / OOM | `journalctl -u nyusha` に `memory` の記録。`app.service` の MemoryMax を見直す(`free -m` で余裕を確認) |
| CSS・JS が出ない | URL に `/nyusha/` が付いているか(アプリの BASE_PATH 対応) |

## 8. ロールバック

1 つ前の版に戻す(DB は戻らない):

```bash
sudo git -C /var/www/nyusha log --oneline -5
sudo git -C /var/www/nyusha checkout <戻したいコミット> -- .     # ファイルだけその版に戻す
sudo bash /var/www/nyusha/deploy/update.sh --no-pull
```

更新前に控えたフォルダ(`/root/nyusha_prev_日付`)から戻してもよい。

止める(ほかのアプリには影響しない):

```bash
sudo rm /etc/nginx/conf.d/nyusha.locations && sudo nginx -t && sudo systemctl reload nginx
sudo systemctl disable --now nyusha
```

完全に消す(元に戻せない):

```bash
sudo rm -rf /var/www/nyusha /etc/systemd/system/nyusha.service
sudo systemctl daemon-reload
sudo userdel nyusha
# PostgreSQL: sudo -u postgres psql -c "DROP DATABASE nyusha;" -c "DROP ROLE nyusha;"
# MySQL:      mysql -u root -p -e "DROP DATABASE nyusha; DROP USER 'nyusha'@'localhost', 'nyusha'@'127.0.0.1';"
```
