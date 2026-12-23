'use strict';
// API の自動テスト: npm test。DB_ENGINE=none・一時ディレクトリで実サーバーを起動して確かめる。
const {test, before, after} = require('node:test');
const assert = require('node:assert/strict');
const {spawn} = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PORT = 18000 + Math.floor(Math.random() * 1000);
const BASE = `http://127.0.0.1:${PORT}`;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jimu-test-'));
let proc;

function req(p, {method = 'GET', body, cookie, origin, proto} = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (cookie) headers.Cookie = cookie;
  if (origin) headers.Origin = origin;
  if (proto) headers['X-Forwarded-Proto'] = proto;
  return fetch(BASE + p, {method, headers, body: body === undefined ? undefined : JSON.stringify(body)});
}
const cookieOf = r => (r.headers.getSetCookie() || []).map(c => c.split(';')[0]).join('; ');

before(async () => {
  proc = spawn(process.execPath, [path.join(__dirname, '..', 'server', 'server.js')], {
    env: {...process.env, HOST: '127.0.0.1', PORT: String(PORT), BASE_PATH: '/jimu', DB_ENGINE: 'none', DATA_DIR: dataDir,
      TEACHER_PASSWORD: 'teacher-pass-1', SESSION_SECRET: 'x'.repeat(40), ENROLL_CODE: 'jimu2027'},
    stdio: ['ignore', 'pipe', 'pipe']
  });
  for (let i = 0; i < 50; i++) { try { if ((await fetch(BASE + '/healthz')).ok) return; } catch (e) {} await new Promise(r => setTimeout(r, 100)); }
  throw new Error('server did not start');
});
after(() => { proc.kill('SIGTERM'); fs.rmSync(dataDir, {recursive: true, force: true}); });

test('画面を返し、サーバー用の印が付く', async () => {
  const r = await req('/');
  assert.equal(r.status, 200);
  const html = await r.text();
  assert.match(html, /<meta name="app-server" content="1" data-enroll="1">/);
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  assert.equal((await req('/jimu/')).status, 200, 'keep で届いても動く');
  assert.equal((await req('/', {method: 'HEAD'})).status, 200, 'curl -I(HEAD)でも 200');
});

test('参加コードが違うと登録できない', async () => {
  const r = await req('/api/register', {method: 'POST', body: {name: '山田 葵', enroll: 'wrong'}});
  assert.equal(r.status, 403);
});

test('登録 → 保存 → 読み出し → ログインコードで再ログイン', async () => {
  const r = await req('/api/register', {method: 'POST', body: {name: '<b>山田 葵</b>', enroll: 'jimu2027', data: {read: {'basic-0': 1}}}, proto: 'https'});
  assert.equal(r.status, 201);
  const sc = r.headers.getSetCookie().join('\n');
  assert.match(sc, /jimu_sid=/); assert.match(sc, /Path=\/jimu\//); assert.match(sc, /HttpOnly/); assert.match(sc, /Secure/); assert.match(sc, /SameSite=Lax/);
  const {record} = await r.json();
  assert.doesNotMatch(record.name, /[<>]/);
  assert.match(record.code, /^[A-Z2-9]{5}-[A-Z2-9]{5}$/);
  const ck = cookieOf(r);

  const put = await req('/api/me', {method: 'PUT', cookie: ck, body: {data: {...record, id: 'hack', code: 'HACK', quiz: {basic: {best: 100, tries: 1}}}}});
  assert.equal(put.status, 200);
  const me = await (await req('/api/me', {cookie: ck})).json();
  assert.equal(me.record.id, record.id, 'id は書き換えられない');
  assert.equal(me.record.code, record.code, 'code は書き換えられない');
  assert.equal(me.record.quiz.basic.best, 100);

  assert.equal((await req('/api/me')).status, 401, 'Cookie が無ければ読めない');
  const li = await req('/api/login', {method: 'POST', body: {code: record.code.toLowerCase().replace('-', ' ')}});
  assert.equal(li.status, 200, '小文字・区切り違いでも通る');
  assert.equal((await li.json()).record.id, record.id);
  assert.equal((await req('/api/login', {method: 'POST', body: {code: 'ZZZZZ-ZZZZZ'}})).status, 404);
});

test('改ざんした Cookie は通らない', async () => {
  const r = await req('/api/register', {method: 'POST', body: {name: '鈴木 陽菜', enroll: 'jimu2027'}});
  const ck = cookieOf(r).replace(/.$/, c => c === 'A' ? 'B' : 'A');
  assert.equal((await req('/api/me', {cookie: ck})).status, 401);
});

// nginx と同じく Host をポート番号なしで送る(fetch は Host を変えられないので http.request を使う)
function rawPost(p, headers, body) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const r = require('node:http').request({host: '127.0.0.1', port: PORT, path: p, method: 'POST',
      headers: {'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data), ...headers}}, res => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
    r.on('error', reject); r.end(data);
  });
}
test('ポート番号付き(:8443)の公開でも登録できる', async () => {
  const h = {Host: '203.0.113.5', 'X-Forwarded-Proto': 'https'};
  assert.equal(await rawPost('/api/register', {...h, Origin: 'https://203.0.113.5:8443'}, {name: '伊藤 葵', enroll: 'jimu2027'}), 201);
  assert.equal(await rawPost('/api/register', {...h, Origin: 'https://evil.example:8443'}, {name: 'x', enroll: 'jimu2027'}), 403);
  assert.equal(await rawPost('/api/register', {...h, Origin: 'http://203.0.113.5:8443'}, {name: 'x', enroll: 'jimu2027'}), 403, 'https で届いたのに http の画面からは受け付けない');
});

test('別サイトからの書き込みと、JSON 以外は拒否', async () => {
  assert.equal((await req('/api/register', {method: 'POST', body: {name: 'x', enroll: 'jimu2027'}, origin: 'https://evil.example'})).status, 403);
  const r = await fetch(BASE + '/api/register', {method: 'POST', headers: {'Content-Type': 'text/plain'}, body: '{"name":"x"}'});
  assert.equal(r.status, 415);
});

test('講師: パスワードなしでは一覧を見られず、ログイン後は一覧・削除ができる', async () => {
  assert.equal((await req('/api/teacher/learners')).status, 401);
  assert.equal((await req('/api/teacher/login', {method: 'POST', body: {password: 'nope'}})).status, 403);
  const li = await req('/api/teacher/login', {method: 'POST', body: {password: 'teacher-pass-1'}});
  assert.equal(li.status, 200);
  const ck = cookieOf(li);
  const list = (await (await req('/api/teacher/learners', {cookie: ck})).json()).list;
  assert.ok(list.length >= 2);
  assert.ok(list.every(l => l.code && l.name));
  const del = await req('/api/teacher/learners/' + list[0].id, {method: 'DELETE', cookie: ck});
  assert.equal(del.status, 200);
  assert.equal((await (await req('/api/teacher/learners', {cookie: ck})).json()).list.length, list.length - 1);
  // 受講者の Cookie では講師 API を使えない
  const r = await req('/api/register', {method: 'POST', body: {name: '高橋 結衣', enroll: 'jimu2027'}});
  assert.equal((await req('/api/teacher/learners', {cookie: cookieOf(r)})).status, 401);
});

test('大きすぎるデータは拒否', async () => {
  const r = await req('/api/register', {method: 'POST', body: {name: '大', enroll: 'jimu2027'}});
  const big = await req('/api/me', {method: 'PUT', cookie: cookieOf(r), body: {data: {x: 'a'.repeat(600 * 1024)}}});
  assert.equal(big.status, 413);
});

test('日報: 受講者が提出し、講師が確認・コメントすると受講者に届く(受講者の保存では消えない)', async () => {
  const r = await req('/api/register', {method: 'POST', body: {name: '中村 千尋', enroll: 'jimu2027'}});
  const lck = cookieOf(r); const {record} = await r.json();
  const rep = {reports: {'2027-04-02': {at: 1, mins: 300, learned: '電話の取り次ぎ', hard: '', next: ''}}};
  assert.equal((await req('/api/me', {method: 'PUT', cookie: lck, body: {data: {...rep, feedback: {'2027-04-02': {text: '自作自演', ok: true}}}}})).status, 200);
  const me0 = (await (await req('/api/me', {cookie: lck})).json()).record;
  assert.deepEqual(me0.feedback, {}, '受講者は講師コメントを書けない');
  assert.equal(me0.reports['2027-04-02'].learned, '電話の取り次ぎ');

  const fbUrl = '/api/teacher/learners/' + record.id + '/feedback';
  assert.equal((await req(fbUrl, {method: 'PUT', cookie: lck, body: {date: '2027-04-02', text: 'x'}})).status, 401, '受講者の Cookie では返信できない');
  const tck = cookieOf(await req('/api/teacher/login', {method: 'POST', body: {password: 'teacher-pass-1'}}));
  assert.equal((await req(fbUrl, {method: 'PUT', cookie: tck, body: {date: '4/2', text: 'x'}})).status, 400);
  const put = await req(fbUrl, {method: 'PUT', cookie: tck, body: {date: '2027-04-02', text: 'よくできました', ok: true}});
  assert.equal(put.status, 200);
  assert.equal((await put.json()).feedback['2027-04-02'].text, 'よくできました');
  assert.equal((await req(fbUrl, {method: 'PUT', cookie: tck, body: {date: '2027-04-03', text: '', ok: true}})).status, 200);

  // 受講者がそのあと保存しても、コメントは残る
  assert.equal((await req('/api/me', {method: 'PUT', cookie: lck, body: {data: rep}})).status, 200);
  const me1 = (await (await req('/api/me', {cookie: lck})).json()).record;
  assert.equal(me1.feedback['2027-04-02'].text, 'よくできました');
  assert.equal(me1.feedback['2027-04-02'].ok, true);
  assert.equal(me1.feedback['2027-04-03'].ok, true);
  const list = (await (await req('/api/teacher/learners', {cookie: tck})).json()).list;
  assert.equal(list.find(l => l.id === record.id).feedback['2027-04-02'].text, 'よくできました');
  assert.equal((await req('/api/teacher/learners/00000000-0000-0000-0000-000000000000/feedback', {method: 'PUT', cookie: tck, body: {date: '2027-04-02', text: 'x'}})).status, 404);
});
