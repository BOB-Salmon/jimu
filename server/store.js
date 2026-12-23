'use strict';
// 受講者データの保存先。DB_ENGINE=postgresql なら PostgreSQL、none なら WRITABLE_DIRS の data/ に JSON ファイルで保存する。
const fs = require('node:fs');
const path = require('node:path');

const ENGINE = (process.env.DB_ENGINE || 'none').trim();

/* ---------- PostgreSQL ---------- */
function pgStore() {
  const {Pool} = require('pg');
  const pool = new Pool({
    host: process.env.DB_HOST || '127.0.0.1',
    port: Number(process.env.DB_PORT || 5432),
    database: process.env.DB_NAME,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    max: 5
  });
  pool.on('error', e => console.error('[db] pool error:', e.message));
  const row = r => r && {id: r.id, code: r.code, name: r.name, data: r.data, feedback: r.feedback || {}, created: r.created_at.getTime(), updated: r.updated_at.getTime()};
  return {
    engine: 'postgresql',
    async migrate() {
      await pool.query(`CREATE TABLE IF NOT EXISTS learners (
        id         text PRIMARY KEY,
        code       text NOT NULL UNIQUE,
        name       text NOT NULL,
        data       jsonb NOT NULL DEFAULT '{}'::jsonb,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      )`);
      // 日報への講師コメント（日付 → {text, ok, at}）。受講者の data とは別に持ち、受講者の保存で上書きされないようにする
      await pool.query(`ALTER TABLE learners ADD COLUMN IF NOT EXISTS feedback jsonb NOT NULL DEFAULT '{}'::jsonb`);
    },
    async create(l) {
      await pool.query('INSERT INTO learners (id, code, name, data) VALUES ($1, $2, $3, $4)', [l.id, l.code, l.name, l.data]);
      return this.get(l.id);
    },
    async get(id) { return row((await pool.query('SELECT * FROM learners WHERE id = $1', [id])).rows[0]); },
    async byCode(code) { return row((await pool.query('SELECT * FROM learners WHERE code = $1', [code])).rows[0]); },
    async save(id, name, data) {
      const r = await pool.query('UPDATE learners SET name = $2, data = $3, updated_at = now() WHERE id = $1 RETURNING *', [id, name, data]);
      return row(r.rows[0]);
    },
    async list() { return (await pool.query('SELECT * FROM learners ORDER BY created_at')).rows.map(row); },
    async setFeedback(id, date, v) {
      const r = await pool.query('UPDATE learners SET feedback = feedback || jsonb_build_object($2::text, $3::jsonb) WHERE id = $1 RETURNING *', [id, date, JSON.stringify(v)]);
      return row(r.rows[0]);
    },
    async remove(id) { return (await pool.query('DELETE FROM learners WHERE id = $1', [id])).rowCount > 0; },
    async ping() { await pool.query('SELECT 1'); },
    async close() { await pool.end(); }
  };
}

/* ---------- ファイル（DB_ENGINE=none） ---------- */
function fileStore() {
  // 通常は <リポジトリ>/data/learners(WRITABLE_DIRS=data)。DATA_DIR はテスト用
  const dir = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR, 'learners') : path.resolve(__dirname, '..', 'data', 'learners');
  const file = id => path.join(dir, id + '.json');
  const read = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return null; } };
  const write = (l) => {
    const tmp = file(l.id) + '.' + process.pid + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(l));
    fs.renameSync(tmp, file(l.id));            // 書きかけのファイルが残らないよう、名前の付け替えで置き換える
  };
  const all = () => fs.readdirSync(dir).filter(f => f.endsWith('.json')).map(f => read(path.join(dir, f))).filter(Boolean);
  return {
    engine: 'none',
    async migrate() { fs.mkdirSync(dir, {recursive: true}); fs.accessSync(dir, fs.constants.W_OK); },
    async create(l) { const now = Date.now(); const r = {...l, created: now, updated: now}; write(r); return r; },
    async get(id) { return /^[0-9a-f-]{36}$/.test(id) ? read(file(id)) : null; },
    async byCode(code) { return all().find(l => l.code === code) || null; },
    async save(id, name, data) { const l = await this.get(id); if (!l) return null; const r = {...l, name, data, updated: Date.now()}; write(r); return r; },
    async list() { return all().sort((a, b) => a.created - b.created); },
    async setFeedback(id, date, v) { const l = await this.get(id); if (!l) return null; const r = {...l, feedback: {...(l.feedback || {}), [date]: v}}; write(r); return r; },
    async remove(id) { const l = await this.get(id); if (!l) return false; fs.unlinkSync(file(id)); return true; },
    async ping() { fs.mkdirSync(dir, {recursive: true}); fs.accessSync(dir, fs.constants.W_OK); },
    async close() {}
  };
}

function open() {
  if (ENGINE === 'postgresql') return pgStore();
  if (ENGINE === 'none') return fileStore();
  throw new Error(`DB_ENGINE は postgresql か none にしてください（今は ${ENGINE}）`);
}

module.exports = {open};
