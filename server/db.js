// Banco SQLite embutido no Node (node:sqlite): um arquivo, sem serviço externo.
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const path = resolve(process.env.DB_PATH || 'data/hotfix.db');
mkdirSync(dirname(path), { recursive: true });
const sql = new DatabaseSync(path);
sql.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY,
    x_id TEXT UNIQUE NOT NULL,
    handle TEXT NOT NULL,
    name TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  -- status: issued (seed entregue) | abandoned | accepted | review | rejected
  CREATE TABLE IF NOT EXISTS runs (
    id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    mode TEXT NOT NULL,
    seed INTEGER NOT NULL,
    issued_at INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'issued',
    score INTEGER, wpm INTEGER, accuracy INTEGER, stage TEXT, won INTEGER, ticks INTEGER,
    flags TEXT, log TEXT, submitted_at INTEGER
  );
  CREATE INDEX IF NOT EXISTS runs_rank ON runs (mode, status, score DESC);
  CREATE INDEX IF NOT EXISTS runs_user ON runs (user_id, status);
`);

const q = {
  userById: sql.prepare('SELECT id, handle, name FROM users WHERE id = ?'),
  upsertUser: sql.prepare(`
    INSERT INTO users (x_id, handle, name, created_at) VALUES (?, ?, ?, ?)
    ON CONFLICT (x_id) DO UPDATE SET handle = excluded.handle, name = excluded.name
    RETURNING id, handle, name`),
  lastIssued: sql.prepare('SELECT MAX(issued_at) AS at FROM runs WHERE user_id = ?'),
  abandon: sql.prepare("UPDATE runs SET status = 'abandoned' WHERE user_id = ? AND status = 'issued'"),
  issue: sql.prepare('INSERT INTO runs (id, user_id, mode, seed, issued_at) VALUES (?, ?, ?, ?, ?)'),
  run: sql.prepare('SELECT * FROM runs WHERE id = ?'),
  finish: sql.prepare(`
    UPDATE runs SET status = ?, score = ?, wpm = ?, accuracy = ?, stage = ?, won = ?, ticks = ?, flags = ?, log = ?, submitted_at = ?
    WHERE id = ? AND status = 'issued'`),
  setStatus: sql.prepare('UPDATE runs SET status = ? WHERE id = ?'),
  // melhor partida aceita de cada jogador
  top: sql.prepare(`
    SELECT u.handle, u.name, r.score, r.wpm, r.accuracy, r.stage, r.won
    FROM runs r JOIN users u ON u.id = r.user_id
    WHERE r.mode = ?1 AND r.status = 'accepted' AND r.id = (
      SELECT b.id FROM runs b WHERE b.user_id = r.user_id AND b.mode = ?1 AND b.status = 'accepted'
      ORDER BY b.score DESC, b.submitted_at ASC LIMIT 1)
    ORDER BY r.score DESC, r.submitted_at ASC LIMIT ?2`),
  best: sql.prepare("SELECT MAX(score) AS score FROM runs WHERE user_id = ? AND mode = ? AND status = 'accepted'"),
  ahead: sql.prepare(`
    SELECT COUNT(*) AS n FROM (
      SELECT user_id FROM runs WHERE mode = ? AND status = 'accepted' GROUP BY user_id HAVING MAX(score) > ?)`),
  pending: sql.prepare(`
    SELECT r.id, u.handle, r.mode, r.score, r.wpm, r.accuracy, r.flags, r.submitted_at
    FROM runs r JOIN users u ON u.id = r.user_id WHERE r.status = 'review' ORDER BY r.score DESC`),
};

export const db = {
  userById: (id) => q.userById.get(id) || null,
  upsertUser: ({ xId, handle, name }) => q.upsertUser.get(xId, handle, name, Date.now()),
  lastIssuedAt: (userId) => q.lastIssued.get(userId).at || 0,
  issueRun(run) {
    q.abandon.run(run.userId);
    q.issue.run(run.id, run.userId, run.mode, run.seed, run.issuedAt);
  },
  run: (id) => q.run.get(id) || null,
  // Devolve false se a partida já tinha sido fechada (envio repetido).
  finishRun(id, status, s, flags, log) {
    const r = q.finish.run(status, s?.score ?? null, s?.wpm ?? null, s?.accuracy ?? null, s?.stageName ?? null, s ? Number(s.won) : null, s?.ticks ?? null, JSON.stringify(flags), log, Date.now(), id);
    return r.changes === 1;
  },
  setStatus: (id, status) => q.setStatus.run(status, id).changes === 1,
  top: (mode, limit = 50) => q.top.all(mode, limit),
  position(userId, mode) {
    const best = q.best.get(userId, mode).score;
    return best === null ? null : q.ahead.get(mode, best).n + 1;
  },
  pending: () => q.pending.all(),
};
