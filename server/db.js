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
  -- x_id: id da conta no serviço de login, com prefixo ('github:123',
  -- 'dev:ana'). O nome ficou do tempo do login pelo X; o banco só cresce por
  -- colunas, então ele não é renomeado. Contas do X guardaram só o número.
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
  -- seed do desafio de cada dia, sorteada no primeiro pedido do dia
  -- pontos de controle: o log chega aos poucos durante a partida
  --   tick = até que tick da simulação o log vai; count = quantas entradas;
  --   hash = hash encadeado do log até ali; at = quando chegou ao servidor
  CREATE TABLE IF NOT EXISTS checkpoints (
    run_id TEXT NOT NULL REFERENCES runs(id),
    seq INTEGER NOT NULL,
    tick INTEGER NOT NULL,
    count INTEGER NOT NULL,
    hash TEXT NOT NULL,
    at INTEGER NOT NULL,
    PRIMARY KEY (run_id, seq)
  );
  CREATE TABLE IF NOT EXISTS daily (
    day TEXT PRIMARY KEY,
    seed INTEGER NOT NULL
  );
`);
// Bancos antigos não têm estas colunas de runs:
//   day      - 'AAAA-MM-DD' nas partidas do desafio, NULL nas outras
//   log_hash - SHA-256 do log, para achar a mesma partida enviada por duas contas
//   sim      - versão da simulação que refez a partida; só ela reproduz o log
//   reviewed_at - quando a revisão manual decidiu a partida; NULL se foi o juiz
const columns = sql.prepare('PRAGMA table_info(runs)').all().map((c) => c.name);
for (const [name, type] of [['day', 'TEXT'], ['log_hash', 'TEXT'], ['sim', 'INTEGER'], ['reviewed_at', 'INTEGER']]) if (!columns.includes(name)) sql.exec(`ALTER TABLE runs ADD COLUMN ${name} ${type}`);
sql.exec(`
  CREATE INDEX IF NOT EXISTS runs_day ON runs (day, status, score DESC);
  CREATE INDEX IF NOT EXISTS runs_twin ON runs (day, log_hash);
  CREATE INDEX IF NOT EXISTS runs_submitted ON runs (submitted_at);
`);

const q = {
  userById: sql.prepare('SELECT id, handle, name FROM users WHERE id = ?'),
  upsertUser: sql.prepare(`
    INSERT INTO users (x_id, handle, name, created_at) VALUES (?, ?, ?, ?)
    ON CONFLICT (x_id) DO UPDATE SET handle = excluded.handle, name = excluded.name
    RETURNING id, handle, name`),
  lastIssued: sql.prepare('SELECT MAX(issued_at) AS at FROM runs WHERE user_id = ?'),
  abandon: sql.prepare("UPDATE runs SET status = 'abandoned' WHERE user_id = ? AND status = 'issued'"),
  issue: sql.prepare('INSERT INTO runs (id, user_id, mode, seed, issued_at, day) VALUES (?, ?, ?, ?, ?, ?)'),
  addDaily: sql.prepare('INSERT OR IGNORE INTO daily (day, seed) VALUES (?, ?)'),
  dailySeed: sql.prepare('SELECT seed FROM daily WHERE day = ?'),
  run: sql.prepare('SELECT * FROM runs WHERE id = ?'),
  finish: sql.prepare(`
    UPDATE runs SET status = ?, score = ?, wpm = ?, accuracy = ?, stage = ?, won = ?, ticks = ?, flags = ?, log = ?, log_hash = ?, sim = ?, submitted_at = ?
    WHERE id = ? AND status = 'issued'`),
  // outro jogador que já enviou exatamente este log no mesmo dia
  twin: sql.prepare(`
    SELECT u.handle FROM runs r JOIN users u ON u.id = r.user_id
    WHERE r.day = ? AND r.log_hash = ? AND r.user_id != ? AND r.status IN ('accepted', 'review')
    ORDER BY r.submitted_at ASC LIMIT 1`),
  setStatus: sql.prepare('UPDATE runs SET status = ?, reviewed_at = ? WHERE id = ?'),
  // Melhor partida aceita de cada jogador. O dia é NULL fora do desafio, e
  // "day IS ?" compara certo nos dois casos. Modo e dia entram duas vezes na
  // lista de valores: parâmetro numerado repetido (?1 ... ?1) dá "column
  // index out of range" no node:sqlite do Node 22.13.
  top: sql.prepare(`
    SELECT u.handle, u.name, r.score, r.wpm, r.accuracy, r.stage, r.won
    FROM runs r JOIN users u ON u.id = r.user_id
    WHERE r.mode = ? AND r.day IS ? AND r.status = 'accepted' AND r.id = (
      SELECT b.id FROM runs b WHERE b.user_id = r.user_id AND b.mode = ? AND b.day IS ? AND b.status = 'accepted'
      ORDER BY b.score DESC, b.submitted_at ASC LIMIT 1)
    ORDER BY r.score DESC, r.submitted_at ASC LIMIT ?`),
  best: sql.prepare("SELECT MAX(score) AS score FROM runs WHERE user_id = ? AND mode = ? AND day IS ? AND status = 'accepted'"),
  ahead: sql.prepare(`
    SELECT COUNT(*) AS n FROM (
      SELECT user_id FROM runs WHERE mode = ? AND day IS ? AND status = 'accepted' GROUP BY user_id HAVING MAX(score) > ?)`),
  players: sql.prepare("SELECT COUNT(DISTINCT user_id) AS n FROM runs WHERE mode = ? AND day IS ? AND status = 'accepted'"),
  checkpoints: sql.prepare('SELECT seq, tick, count, hash, at FROM checkpoints WHERE run_id = ? ORDER BY seq'),
  lastCheckpoint: sql.prepare('SELECT seq, tick, count, hash, at FROM checkpoints WHERE run_id = ? ORDER BY seq DESC LIMIT 1'),
  addCheckpoint: sql.prepare('INSERT INTO checkpoints (run_id, seq, tick, count, hash, at) VALUES (?, ?, ?, ?, ?, ?)'),
  dropCheckpoints: sql.prepare('DELETE FROM checkpoints WHERE run_id = ?'),
  // faxina: partidas que nunca foram enviadas (não têm placar nem log)
  deadCheckpoints: sql.prepare("DELETE FROM checkpoints WHERE run_id IN (SELECT id FROM runs WHERE status IN ('issued', 'abandoned') AND issued_at < ?)"),
  deadRuns: sql.prepare("DELETE FROM runs WHERE status IN ('issued', 'abandoned') AND issued_at < ?"),
  // faxina: hora de envio da partida a partir da qual os logs ficam (a
  // n-ésima mais nova com log); sem linha, há menos logs que o limite
  logCutoff: sql.prepare('SELECT submitted_at AS at FROM runs WHERE log IS NOT NULL ORDER BY submitted_at DESC LIMIT 1 OFFSET ?'),
  oldCheckpoints: sql.prepare("DELETE FROM checkpoints WHERE run_id IN (SELECT id FROM runs WHERE log IS NOT NULL AND status != 'review' AND submitted_at < ?)"),
  oldLogs: sql.prepare("UPDATE runs SET log = NULL WHERE log IS NOT NULL AND status != 'review' AND submitted_at < ?"),
  // sinais guardados das últimas partidas aceitas de uma conta
  recentFlags: sql.prepare("SELECT flags FROM runs WHERE user_id = ? AND status = 'accepted' AND flags IS NOT NULL ORDER BY submitted_at DESC LIMIT ?"),
  recent: sql.prepare(`
    SELECT r.id, u.handle, r.mode, r.day, r.status, r.score, r.wpm, r.flags
    FROM runs r JOIN users u ON u.id = r.user_id WHERE r.flags IS NOT NULL AND r.score IS NOT NULL ORDER BY r.submitted_at DESC LIMIT ?`),
  // as últimas partidas julgadas que ainda têm o log, da mais antiga para a mais nova
  judged: sql.prepare(`
    SELECT * FROM (
      SELECT r.id, r.user_id, u.handle, r.mode, r.seed, r.issued_at, r.submitted_at, r.status, r.ticks, r.log, r.sim, r.flags, r.reviewed_at
      FROM runs r JOIN users u ON u.id = r.user_id
      WHERE r.log IS NOT NULL AND r.score IS NOT NULL AND r.status IN ('accepted', 'review', 'rejected')
      ORDER BY r.submitted_at DESC LIMIT ?)
    ORDER BY submitted_at ASC`),
  pending: sql.prepare(`
    SELECT r.id, u.handle, r.mode, r.day, r.score, r.wpm, r.accuracy, r.flags, r.submitted_at
    FROM runs r JOIN users u ON u.id = r.user_id WHERE r.status = 'review' ORDER BY r.score DESC`),
};

export const db = {
  userById: (id) => q.userById.get(id) || null,
  upsertUser: ({ externalId, handle, name }) => q.upsertUser.get(externalId, handle, name, Date.now()),
  lastIssuedAt: (userId) => q.lastIssued.get(userId).at || 0,
  issueRun(run) {
    q.abandon.run(run.userId);
    q.issue.run(run.id, run.userId, run.mode, run.seed, run.issuedAt, run.day ?? null);
  },
  // Seed do desafio do dia. O primeiro pedido sorteia; os outros leem a mesma.
  dailySeed(day, fresh) {
    q.addDaily.run(day, fresh);
    return q.dailySeed.get(day).seed;
  },
  run: (id) => q.run.get(id) || null,
  // Devolve false se a partida já tinha sido fechada (envio repetido).
  finishRun(id, status, s, flags, log, logHash = null, sim = null) {
    const r = q.finish.run(status, s?.score ?? null, s?.wpm ?? null, s?.accuracy ?? null, s?.stageName ?? null, s ? Number(s.won) : null, s?.ticks ?? null, JSON.stringify(flags), log, logHash, sim, Date.now(), id);
    // Sem log não há o que conferir depois: os pontos de controle saem junto.
    if (r.changes === 1 && log === null) q.dropCheckpoints.run(id);
    return r.changes === 1;
  },
  // Faxina periódica, para o banco não crescer sem fim.
  //   - partidas emitidas e nunca enviadas há mais de `deadMs` somem: não
  //     têm placar nem log, só a linha e os pontos de controle;
  //   - só as `keepLogs` partidas mais novas ficam com o log de teclas (0
  //     guarda todos). O placar e os sinais continuam; quem perde o log sai
  //     da calibração, que só lê as mais recentes. Partida aguardando revisão
  //     nunca perde o log.
  // Devolve quantas partidas e quantos logs saíram.
  purge({ keepLogs = 0, deadMs = 86400000, now = Date.now() } = {}) {
    sql.exec('BEGIN');
    try {
      q.deadCheckpoints.run(now - deadMs);
      const runs = q.deadRuns.run(now - deadMs).changes;
      let logs = 0;
      const cut = keepLogs > 0 ? q.logCutoff.get(keepLogs - 1)?.at : null;
      if (cut) {
        q.oldCheckpoints.run(cut);
        logs = q.oldLogs.run(cut).changes;
      }
      sql.exec('COMMIT');
      return { runs: Number(runs), logs: Number(logs) };
    } catch (err) {
      sql.exec('ROLLBACK');
      throw err;
    }
  },
  // @ de outro jogador com o mesmo log no mesmo dia do desafio, ou null.
  twin: (day, logHash, userId) => q.twin.get(day, logHash, userId)?.handle || null,
  setStatus: (id, status) => q.setStatus.run(status, Date.now(), id).changes === 1,
  top: (mode, day = null, limit = 50) => q.top.all(mode, day, mode, day, limit),
  // { position, score } da melhor partida do jogador, ou null se não tem.
  standing(userId, mode, day = null) {
    const score = q.best.get(userId, mode, day).score;
    return score === null ? null : { position: q.ahead.get(mode, day, score).n + 1, score };
  },
  players: (mode, day = null) => q.players.get(mode, day).n,
  pending: () => q.pending.all(),
  checkpoints: (runId) => q.checkpoints.all(runId),
  lastCheckpoint: (runId) => q.lastCheckpoint.get(runId) || null,
  addCheckpoint: (runId, c) => q.addCheckpoint.run(runId, c.seq, c.tick, c.count, c.hash, c.at),
  recent: (limit = 30) => q.recent.all(limit),
  judged: (limit) => q.judged.all(limit),
  // Ritmo (caracteres por segundo) das últimas partidas aceitas da conta.
  paceHistory(userId, limit = 10) {
    return q.recentFlags
      .all(userId, limit)
      .map((r) => JSON.parse(r.flags).metrics?.ritmoCps)
      .filter((x) => Number.isFinite(x));
  },
};
