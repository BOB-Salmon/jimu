'use strict';
// deploy/hooks.sh の app_migrate から、アプリ専用ユーザーで実行される。何度実行してもよい。
const {open} = require('./store');
(async () => {
  const store = open();
  await store.migrate();
  console.log(`  migrate: OK（DB_ENGINE=${store.engine}）`);
  await store.close();
})().catch(e => { console.error('  migrate: 失敗', e.message); process.exit(1); });
