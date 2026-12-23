'use strict';
// 新入社員研修アプリのサーバー（Node.js 22、外部フレームワークなし）。
// nginx が /<app> を剥がして転送する strip 方式で動く。設定はすべて環境変数（/var/www/<app>/.env）から読む。
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {open} = require('./store');

/* ---------- 設定 ---------- */
const HOST = process.env.HOST || '127.0.0.1';
const PORT = Number(process.env.PORT || 8007);
const BASE_PATH = (process.env.BASE_PATH || '').replace(/\/+$/, '');      // 例: /jimu
const APP = BASE_PATH.replace(/^\//, '') || 'app';
const SESSION_SECRET = process.env.SESSION_SECRET || '';
const TEACHER_PASSWORD = process.env.TEACHER_PASSWORD || '';
const ENROLL_CODE = (process.env.ENROLL_CODE || '').trim();
const COOKIE_L = APP + '_sid';
const COOKIE_T = APP + '_teacher';
const COOKIE_PATH = (BASE_PATH || '') + '/';
const LEARNER_DAYS = 180, TEACHER_HOURS = 12;
const MAX_BODY = 512 * 1024;

function fatal(msg) { console.error('[config] ' + msg); process.exit(1); }
if (SESSION_SECRET.length < 32) fatal('SESSION_SECRET は32文字以上にしてください（openssl rand -hex 32 で作る）');
if (TEACHER_PASSWORD.length < 10) fatal('TEACHER_PASSWORD は10文字以上にしてください');
if (BASE_PATH && !/^\/[a-z][a-z0-9]{1,30}$/.test(BASE_PATH)) fatal('BASE_PATH は /<アプリ名> の形にしてください: ' + BASE_PATH);

const INDEX = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8')
  .replace('<head>', `<head>\n<meta name="app-server" content="1" data-enroll="${ENROLL_CODE ? '1' : '0'}">`);

/* ---------- 署名付きトークン（Cookie） ---------- */
const b64 = b => Buffer.from(b).toString('base64url');
const sign = s => crypto.createHmac('sha256', SESSION_SECRET).update(s).digest('base64url');
function makeToken(obj) { const p = b64(JSON.stringify(obj)); return p + '.' + sign(p); }
function readToken(t) {
  if (!t || typeof t !== 'string') return null;
  const [p, s] = t.split('.');
  if (!p || !s) return null;
  const want = Buffer.from(sign(p)), got = Buffer.from(s);
  if (want.length !== got.length || !crypto.timingSafeEqual(want, got)) return null;
  try { const o = JSON.parse(Buffer.from(p, 'base64url').toString()); return o.exp > Date.now() ? o : null; } catch (e) { return null; }
}
function safeEqual(a, b) {
  const x = crypto.createHash('sha256').update(String(a)).digest(), y = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(x, y);
}

/* ---------- ログインコード（紛らわしい文字を除いた10文字） ---------- */
const ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function newCode() { const b = crypto.randomBytes(10); let s = ''; for (const x of b) s += ALPHA[x % 32]; return s.slice(0, 5) + '-' + s.slice(5); }
const normCode = c => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/^(.{5})(.{5})$/, '$1-$2');

/* ---------- 試行回数の制限（ログイン総当たり対策。プロセス内のみ） ---------- */
const tries = new Map();
function limited(key, max, ms) {
  const now = Date.now(), t = (tries.get(key) || []).filter(x => now - x < ms);
  t.push(now); tries.set(key, t);
  if (tries.size > 5000) for (const [k, v] of tries) if (!v.some(x => now - x < ms)) tries.delete(k);
  return t.length > max;
}

/* ---------- HTTP の道具 ---------- */
function cookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('='); if (i < 0) continue;
    out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}
const isHttps = req => (req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https';
function setCookie(req, res, name, value, maxAgeSec) {
  const parts = [`${name}=${encodeURIComponent(value)}`, `Path=${COOKIE_PATH}`, 'HttpOnly', 'SameSite=Lax', `Max-Age=${maxAgeSec}`];
  if (isHttps(req)) parts.push('Secure');
  const prev = res.getHeader('Set-Cookie') || [];
  res.setHeader('Set-Cookie', [...[].concat(prev), parts.join('; ')]);
}
const SEC_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin',
  'X-Frame-Options': 'SAMEORIGIN',
  'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; frame-ancestors 'self'; base-uri 'none'; form-action 'self'"
};
function send(res, status, body, type = 'application/json; charset=utf-8') {
  const buf = Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
  res.writeHead(status, {...SEC_HEADERS, 'Content-Type': type, 'Content-Length': buf.length, 'Cache-Control': 'no-store'});
  res.end(buf);
}
const fail = (res, status, error) => send(res, status, {ok: false, error});
function readJson(req) {
  return new Promise((resolve, reject) => {
    const ct = (req.headers['content-type'] || '').split(';')[0].trim();
    if (ct !== 'application/json') return reject(Object.assign(new Error('Content-Type は application/json にしてください'), {status: 415}));
    let size = 0, over = false; const chunks = [];
    // 上限を超えたら、残りは読み捨てて 413 を返す(接続を切ると応答が届かないため)
    req.on('data', c => { size += c.length; if (over) return; if (size > MAX_BODY) { over = true; chunks.length = 0; reject(Object.assign(new Error('データが大きすぎます'), {status: 413})); } else chunks.push(c); });
    req.on('end', () => { if (over) return; try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch (e) { reject(Object.assign(new Error('JSON の形式が正しくありません'), {status: 400})); } });
    req.on('error', reject);
  });
}
// 書き込み系のリクエストは、同じサイトの画面からだけ受け付ける(CSRF 対策)。
// nginx は Host に $host(ポート番号なし)を渡すので、8443 などの番号付きで公開していても通るよう、ホスト名と https かどうかで比べる
const hostOnly = h => String(h || '').split(',')[0].trim().toLowerCase().replace(/:\d+$/, '');
function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;               // Origin を付けないのは古いブラウザだけ。SameSite=Lax と Content-Type 検査で守る
  let o; try { o = new URL(origin); } catch (e) { return false; }
  const host = hostOnly(req.headers['x-forwarded-host'] || req.headers.host);
  return o.hostname.toLowerCase() === host && o.protocol === (isHttps(req) ? 'https:' : 'http:');
}
const ip = req => (req.headers['x-real-ip'] || req.socket.remoteAddress || '').toString();

/* ---------- 受講者データの整え方 ---------- */
const cleanName = n => String(n || '').replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, 20);
function publicRecord(l) {
  // 画面側の受講者データ（data）に、サーバーが管理する id・code・name・updated を上書きして返す
  return {...(l.data || {}), id: l.id, code: l.code, name: l.name, feedback: l.feedback || {}, created: l.created, updated: l.updated};
}
function cleanData(d) {
  if (!d || typeof d !== 'object' || Array.isArray(d)) return null;
  const {id, code, name, created, updated, feedback, ...rest} = d;   // サーバー管理の項目（講師コメント含む）は受け取らない
  return rest;
}

/* ---------- ルーティング ---------- */
let store;
async function handle(req, res) {
  const url = new URL(req.url, 'http://x');
  let p = url.pathname;
  // keep 方式（/<app>/ を付けたまま届く）でも動くようにしておく
  if (BASE_PATH && (p === BASE_PATH || p.startsWith(BASE_PATH + '/'))) p = p.slice(BASE_PATH.length) || '/';
  const m = req.method;

  // HEAD は GET と同じに扱う(curl -I などの確認用。本文は Node が送らない)
  if ((m === 'GET' || m === 'HEAD') && (p === '/' || p === '/index.html')) {
    return send(res, 200, INDEX, 'text/html; charset=utf-8');
  }
  if ((m === 'GET' || m === 'HEAD') && p === '/healthz') {
    try { await store.ping(); return send(res, 200, {ok: true}); } catch (e) { return fail(res, 503, 'storage'); }
  }
  if (!p.startsWith('/api/')) return send(res, 404, 'Not Found', 'text/plain; charset=utf-8');
  if (m !== 'GET' && !sameOrigin(req)) return fail(res, 403, '別のサイトからの操作は受け付けません');

  const ck = cookies(req);
  const learner = readToken(ck[COOKIE_L]);
  const teacher = readToken(ck[COOKIE_T]);

  /* 受講者 */
  if (p === '/api/register' && m === 'POST') {
    if (limited('reg:' + ip(req), 30, 60 * 60e3)) return fail(res, 429, '登録が多すぎます。しばらくしてから試してください');
    const b = await readJson(req);
    const name = cleanName(b.name);
    if (!name) return fail(res, 400, '名前を入力してください');
    if (ENROLL_CODE && !safeEqual(String(b.enroll || '').trim(), ENROLL_CODE)) return fail(res, 403, '参加コードが違います');
    let code; for (let i = 0; i < 5 && (!code || await store.byCode(code)); i++) code = newCode();
    const l = await store.create({id: crypto.randomUUID(), code, name, data: cleanData(b.data) || {}});
    setCookie(req, res, COOKIE_L, makeToken({t: 'l', id: l.id, exp: Date.now() + LEARNER_DAYS * 864e5}), LEARNER_DAYS * 86400);
    console.log(`[learner] registered ${l.id}`);
    return send(res, 201, {ok: true, record: publicRecord(l)});
  }
  if (p === '/api/login' && m === 'POST') {
    if (limited('login:' + ip(req), 20, 10 * 60e3)) return fail(res, 429, '試行が多すぎます。10分ほど待ってから試してください');
    const b = await readJson(req);
    const l = await store.byCode(normCode(b.code));
    if (!l) return fail(res, 404, 'ログインコードが見つかりません');
    setCookie(req, res, COOKIE_L, makeToken({t: 'l', id: l.id, exp: Date.now() + LEARNER_DAYS * 864e5}), LEARNER_DAYS * 86400);
    return send(res, 200, {ok: true, record: publicRecord(l)});
  }
  if (p === '/api/logout' && m === 'POST') {
    setCookie(req, res, COOKIE_L, '', 0);
    return send(res, 200, {ok: true});
  }
  if (p === '/api/me') {
    if (!learner || learner.t !== 'l') return fail(res, 401, 'ログインしていません');
    if (m === 'GET') {
      const l = await store.get(learner.id);
      return l ? send(res, 200, {ok: true, record: publicRecord(l)}) : fail(res, 401, '受講者が見つかりません');
    }
    if (m === 'PUT') {
      const b = await readJson(req);
      const data = cleanData(b.data);
      if (!data) return fail(res, 400, 'データの形式が正しくありません');
      const cur = await store.get(learner.id);
      if (!cur) return fail(res, 401, '受講者が見つかりません');
      const l = await store.save(learner.id, cleanName(b.data.name) || cur.name, data);
      return send(res, 200, {ok: true, updated: l.updated});
    }
  }

  /* 講師 */
  if (p === '/api/teacher/login' && m === 'POST') {
    if (limited('tlogin:' + ip(req), 10, 10 * 60e3)) return fail(res, 429, '試行が多すぎます。10分ほど待ってから試してください');
    const b = await readJson(req);
    if (!safeEqual(String(b.password || ''), TEACHER_PASSWORD)) { console.log(`[teacher] login failed from ${ip(req)}`); return fail(res, 403, 'パスワードが違います'); }
    setCookie(req, res, COOKIE_T, makeToken({t: 't', exp: Date.now() + TEACHER_HOURS * 3600e3}), TEACHER_HOURS * 3600);
    console.log(`[teacher] login from ${ip(req)}`);
    return send(res, 200, {ok: true});
  }
  if (p === '/api/teacher/logout' && m === 'POST') {
    setCookie(req, res, COOKIE_T, '', 0);
    return send(res, 200, {ok: true});
  }
  if (p.startsWith('/api/teacher/')) {
    if (!teacher || teacher.t !== 't') return fail(res, 401, '講師としてログインしてください');
    if (p === '/api/teacher/learners' && m === 'GET') {
      return send(res, 200, {ok: true, list: (await store.list()).map(publicRecord)});
    }
    const mm = p.match(/^\/api\/teacher\/learners\/([0-9a-f-]{36})$/);
    if (mm && m === 'DELETE') {
      const done = await store.remove(mm[1]);
      if (done) console.log(`[teacher] deleted learner ${mm[1]}`);
      return done ? send(res, 200, {ok: true}) : fail(res, 404, '見つかりません');
    }
    // 日報への講師の確認・コメント
    const fm = p.match(/^\/api\/teacher\/learners\/([0-9a-f-]{36})\/feedback$/);
    if (fm && m === 'PUT') {
      const b = await readJson(req);
      const date = String(b.date || '');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return fail(res, 400, '日付の形式が正しくありません');
      const text = String(b.text || '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim().slice(0, 1000);
      const l = await store.setFeedback(fm[1], date, {text, ok: b.ok !== false, at: Date.now()});
      return l ? send(res, 200, {ok: true, feedback: l.feedback}) : fail(res, 404, '見つかりません');
    }
  }
  return fail(res, 404, 'Not Found');
}

const server = http.createServer((req, res) => {
  handle(req, res).catch(e => {
    if (e.status) return fail(res, e.status, e.message);
    console.error('[error]', req.method, req.url, e);
    if (!res.headersSent) fail(res, 500, 'サーバーでエラーが起きました');
  });
});

(async () => {
  store = open();
  await store.ping().catch(e => { console.error('[db] 接続できません:', e.message); process.exit(1); });
  server.listen(PORT, HOST, () => console.log(`[start] ${APP} listening on http://${HOST}:${PORT} (BASE_PATH=${BASE_PATH || '/'}, DB_ENGINE=${store.engine}, enroll=${ENROLL_CODE ? 'on' : 'off'})`));
})();

function shutdown(sig) {
  console.log(`[stop] ${sig}`);
  server.close(() => store.close().finally(() => process.exit(0)));
  setTimeout(() => process.exit(0), 5000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
