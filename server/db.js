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
  -- a espera entre partidas lê a última emissão da conta a cada pedido, até
  -- nos recusados: sem este índice o custo cresce com as partidas da conta
  CREATE INDEX IF NOT EXISTS runs_user_issued ON runs (user_id, issued_at);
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
//   play_hash - impressão da partida refeita (judge.js); é ela que acha a
//               mesma partida em duas contas, e não log_hash: tecla que o
//               jogo ignora muda o log sem mudar a partida
const columns = sql.prepare('PRAGMA table_info(runs)').all().map((c) => c.name);
for (const [name, type] of [['day', 'TEXT'], ['log_hash', 'TEXT'], ['sim', 'INTEGER'], ['reviewed_at', 'INTEGER'], ['play_hash', 'TEXT']]) if (!columns.includes(name)) sql.exec(`ALTER TABLE runs ADD COLUMN ${name} ${type}`);
// E estas de users:
//   session_gen - geração das sessões da conta. Vai dentro do cookie, e sair
//                 a incrementa: todo cookie anterior da conta deixa de valer,
//                 inclusive uma cópia feita em outro aparelho.
const userColumns = sql.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
for (const [name, type] of [['session_gen', 'INTEGER NOT NULL DEFAULT 0']]) if (!userColumns.includes(name)) sql.exec(`ALTER TABLE users ADD COLUMN ${name} ${type}`);
sql.exec(`
  CREATE INDEX IF NOT EXISTS runs_day ON runs (day, status, score DESC);
  CREATE INDEX IF NOT EXISTS runs_twin ON runs (day, log_hash);
  CREATE INDEX IF NOT EXISTS runs_play ON runs (day, play_hash);
  CREATE INDEX IF NOT EXISTS runs_submitted ON runs (submitted_at);
  -- Ranking com 10⁶ partidas. runs_best acha a melhor partida de uma conta
  -- sem ler as outras (subconsulta de top, bests, standing, players); sem ele,
  -- poucas contas com muitas partidas no topo travavam o servidor por
  -- segundos. runs_board entrega as partidas já na ordem do ranking, e top
  -- para ao achar o último jogador; sem ele, e sem ANALYZE no banco, o
  -- planejador lia o ranking inteiro por runs_best e ordenava tudo.
  CREATE INDEX IF NOT EXISTS runs_best ON runs (mode, day, status, user_id, score DESC, submitted_at);
  CREATE INDEX IF NOT EXISTS runs_board ON runs (mode, day, status, score DESC, submitted_at);
`);

// Partida sem placar: emitida e nunca enviada, ou recusada antes de ser
// refeita (versão antiga, mais rápida que o relógio, envio que o juiz não
// aceita). Não tem placar nem log, nada que o ranking, a revisão ou a
// calibração leiam; recusada assim custa uma emissão, então sem a faxina cada
// conta deixaria uma linha para sempre a cada espera entre partidas.
const DEAD = "(status IN ('issued', 'abandoned') OR (status = 'rejected' AND score IS NULL))";
// A faxina procura essas partidas de hora em hora, numa tabela que só cresce:
// sem índice ela lia todas as partidas, na mesma thread que atende o jogo. O
// índice só tem as partidas sem placar, que a própria faxina mantém poucas.
sql.exec(`CREATE INDEX IF NOT EXISTS runs_dead ON runs (issued_at) WHERE ${DEAD}`);

const q = {
  userById: sql.prepare('SELECT id, handle, name, session_gen FROM users WHERE id = ?'),
  upsertUser: sql.prepare(`
    INSERT INTO users (x_id, handle, name, created_at) VALUES (?, ?, ?, ?)
    ON CONFLICT (x_id) DO UPDATE SET handle = excluded.handle, name = excluded.name
    RETURNING id, handle, name, session_gen`),
  endSessions: sql.prepare('UPDATE users SET session_gen = session_gen + 1 WHERE id = ?'),
  lastIssued: sql.prepare('SELECT MAX(issued_at) AS at FROM runs WHERE user_id = ?'),
  abandon: sql.prepare("UPDATE runs SET status = 'abandoned' WHERE user_id = ? AND status = 'issued'"),
  issue: sql.prepare('INSERT INTO runs (id, user_id, mode, seed, issued_at, day) VALUES (?, ?, ?, ?, ?, ?)'),
  addDaily: sql.prepare('INSERT OR IGNORE INTO daily (day, seed) VALUES (?, ?)'),
  dailySeed: sql.prepare('SELECT seed FROM daily WHERE day = ?'),
  run: sql.prepare('SELECT * FROM runs WHERE id = ?'),
  finish: sql.prepare(`
    UPDATE runs SET status = ?, score = ?, wpm = ?, accuracy = ?, stage = ?, won = ?, ticks = ?, flags = ?, log = ?, log_hash = ?, sim = ?, play_hash = ?, submitted_at = ?
    WHERE id = ? AND status = 'issued'`),
  // outro jogador que já jogou exatamente esta partida no mesmo dia
  twin: sql.prepare(`
    SELECT u.handle FROM runs r JOIN users u ON u.id = r.user_id
    WHERE r.day = ? AND r.play_hash = ? AND r.user_id != ? AND r.status IN ('accepted', 'review')
    ORDER BY r.submitted_at ASC LIMIT 1`),
  // partidas aceitas em que a conta digitou de verdade: deixar a prod cair sem
  // tocar no teclado também é aceito, e não pode servir para envelhecer a conta
  acceptedCount: sql.prepare("SELECT COUNT(*) AS n FROM runs WHERE user_id = ? AND status = 'accepted' AND json_extract(flags, '$.metrics.teclas') >= ?"),
  setStatus: sql.prepare('UPDATE runs SET status = ?, reviewed_at = ? WHERE id = ?'),
  // Melhor partida aceita de cada jogador. O dia é NULL fora do desafio, e
  // "day IS ?" compara certo nos dois casos. Modo e dia entram duas vezes na
  // lista de valores: parâmetro numerado repetido (?1 ... ?1) dá "column
  // index out of range" no node:sqlite do Node 22.13. A subconsulta compara
  // rowid, e não id, para sair inteira do índice runs_best sem ler a tabela.
  top: sql.prepare(`
    SELECT u.handle, u.name, r.score, r.wpm, r.accuracy, r.stage, r.won
    FROM runs r JOIN users u ON u.id = r.user_id
    WHERE r.mode = ? AND r.day IS ? AND r.status = 'accepted' AND r.rowid = (
      SELECT b.rowid FROM runs b WHERE b.user_id = r.user_id AND b.mode = ? AND b.day IS ? AND b.status = 'accepted'
      ORDER BY b.score DESC, b.submitted_at ASC LIMIT 1)
    ORDER BY r.score DESC, r.submitted_at ASC LIMIT ?`),
  best: sql.prepare("SELECT MAX(score) AS score FROM runs WHERE user_id = ? AND mode = ? AND day IS ? AND status = 'accepted'"),
  ahead: sql.prepare(`
    SELECT COUNT(*) AS n FROM (
      SELECT user_id FROM runs WHERE mode = ? AND day IS ? AND status = 'accepted' GROUP BY user_id HAVING MAX(score) > ?)`),
  players: sql.prepare("SELECT COUNT(DISTINCT user_id) AS n FROM runs WHERE mode = ? AND day IS ? AND status = 'accepted'"),
  bests: sql.prepare("SELECT user_id, MAX(score) AS score FROM runs WHERE mode = ? AND day IS ? AND status = 'accepted' AND score IS NOT NULL GROUP BY user_id"),
  checkpoints: sql.prepare('SELECT seq, tick, count, hash, at FROM checkpoints WHERE run_id = ? ORDER BY seq'),
  lastCheckpoint: sql.prepare('SELECT seq, tick, count, hash, at FROM checkpoints WHERE run_id = ? ORDER BY seq DESC LIMIT 1'),
  addCheckpoint: sql.prepare('INSERT INTO checkpoints (run_id, seq, tick, count, hash, at) VALUES (?, ?, ?, ?, ?, ?)'),
  dropCheckpoints: sql.prepare('DELETE FROM checkpoints WHERE run_id = ?'),
  // faxina: partidas sem placar (DEAD, acima)
  deadCheckpoints: sql.prepare(`DELETE FROM checkpoints WHERE run_id IN (SELECT id FROM runs WHERE ${DEAD} AND issued_at < ?)`),
  deadRuns: sql.prepare(`DELETE FROM runs WHERE ${DEAD} AND issued_at < ?`),
  // faxina: hora de envio da partida a partir da qual os logs ficam (a
  // n-ésima mais nova com log); sem linha, há menos logs que o limite
  logCutoff: sql.prepare('SELECT submitted_at AS at FROM runs WHERE log IS NOT NULL ORDER BY submitted_at DESC LIMIT 1 OFFSET ?'),
  oldCheckpoints: sql.prepare('DELETE FROM checkpoints WHERE run_id IN (SELECT id FROM runs WHERE log IS NOT NULL AND submitted_at < ?)'),
  // O relatório do navegador (flags.client) sai junto com o log: só a
  // calibração o lê, e só de partida com log. Fica nas que aguardam revisão,
  // para quem revisa. Sem isto, cada partida curta deixava até uns 10 KB
  // escolhidos pelo cliente numa linha que nunca é apagada.
  oldLogs: sql.prepare("UPDATE runs SET log = NULL, flags = CASE WHEN status = 'review' THEN flags ELSE json_remove(flags, '$.client') END WHERE log IS NOT NULL AND submitted_at < ?"),
  // sinais guardados das últimas partidas aceitas de uma conta
  recentFlags: sql.prepare("SELECT flags FROM runs WHERE user_id = ? AND status = 'accepted' AND flags IS NOT NULL ORDER BY submitted_at DESC LIMIT ?"),
  recent: sql.prepare(`
    SELECT r.id, u.handle, r.mode, r.day, r.status, r.score, r.wpm, r.flags
    FROM runs r JOIN users u ON u.id = r.user_id WHERE r.flags IS NOT NULL AND r.score IS NOT NULL ORDER BY r.submitted_at DESC LIMIT ?`),
  // as últimas partidas julgadas que ainda têm o log, da mais antiga para a
  // mais nova: no máximo `perAccount` por conta, e só de contas criadas até
  // `createdBefore`. O corte por conta vem antes do limite da janela; depois
  // dele, contas que enviam muito empurravam as outras para fora. O log fica
  // de fora: cada um pode ter mais de 1 MB, e a janela inteira de uma vez não
  // cabe na memória. Ele é lido à parte, um por vez.
  judged: sql.prepare(`
    SELECT * FROM (
      SELECT * FROM (
        SELECT r.id, r.user_id, u.handle, r.mode, r.seed, r.issued_at, r.submitted_at, r.status, r.ticks, r.sim, r.flags, r.reviewed_at,
          ROW_NUMBER() OVER (PARTITION BY r.user_id ORDER BY r.submitted_at DESC) AS k
        FROM runs r JOIN users u ON u.id = r.user_id
        WHERE r.log IS NOT NULL AND r.score IS NOT NULL AND r.status IN ('accepted', 'review', 'rejected') AND u.created_at <= ?)
      WHERE k <= ? ORDER BY submitted_at DESC LIMIT ?)
    ORDER BY submitted_at ASC`),
  log: sql.prepare('SELECT log FROM runs WHERE id = ?'),
  // place = posição da partida entre as pendentes da conta; waiting = quantas a conta tem
  pending: sql.prepare(`
    SELECT * FROM (
      SELECT r.id, u.handle, r.mode, r.day, r.score, r.wpm, r.accuracy, r.flags, r.submitted_at,
        ROW_NUMBER() OVER (PARTITION BY r.user_id ORDER BY r.score DESC, r.submitted_at ASC, r.id) AS place,
        COUNT(*) OVER (PARTITION BY r.user_id) AS waiting
      FROM runs r JOIN users u ON u.id = r.user_id WHERE r.status = 'review')
    WHERE place <= ? ORDER BY score DESC, submitted_at ASC, id`),
};

// O navegador consegue mandar qualquer partida para a revisão (client.review),
// então uma conta sozinha encheria a lista e esconderia os suspeitos de
// verdade. A lista mostra só as de maior placar de cada conta; as outras
// continuam aguardando e aparecem quando estas forem decididas.
const PENDING_PER_USER = 5;

export const db = {
  userById: (id) => q.userById.get(id) || null,
  upsertUser: ({ externalId, handle, name }) => q.upsertUser.get(externalId, handle, name, Date.now()),
  // Derruba todas as sessões abertas da conta, em qualquer aparelho.
  endSessions: (userId) => q.endSessions.run(userId).changes === 1,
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
  // submittedAt: quando o envio começou. A calibração refaz elapsedMs com
  // ele, e precisa ser a mesma hora que o juiz usou (não a do fim do julgamento).
  finishRun(id, status, s, flags, log, logHash = null, sim = null, playHash = null, submittedAt = Date.now()) {
    const r = q.finish.run(status, s?.score ?? null, s?.wpm ?? null, s?.accuracy ?? null, s?.stageName ?? null, s ? Number(s.won) : null, s?.ticks ?? null, JSON.stringify(flags), log, logHash, sim, playHash, submittedAt, id);
    // Sem log não há o que conferir depois: os pontos de controle saem junto.
    if (r.changes === 1 && log === null) q.dropCheckpoints.run(id);
    return r.changes === 1;
  },
  // Faxina periódica, para o banco não crescer sem fim.
  //   - partidas sem placar emitidas há mais de `deadMs` somem (nunca
  //     enviadas ou recusadas antes de ser refeitas): não têm placar nem
  //     log, só a linha e os pontos de controle;
  //   - só as `keepLogs` partidas mais novas ficam com o log de teclas (0
  //     guarda todos). O placar e os sinais continuam; quem perde o log sai
  //     da calibração, que só lê as mais recentes. Partida aguardando revisão
  //     entra na mesma conta: o cliente consegue mandar qualquer partida para
  //     a revisão, e um log que ela guardasse para sempre tiraria o teto do
  //     banco. Quem revisa decide pelos sinais e métricas, que ficam.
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
  // @ de outro jogador com a mesma partida no mesmo dia do desafio, ou null.
  twin: (day, playHash, userId) => q.twin.get(day, playHash, userId)?.handle || null,
  acceptedCount: (userId, minKeys = 50) => q.acceptedCount.get(userId, minKeys).n,
  // Posição que `score` daria à conta neste ranking, ou null se não muda nada
  // (a conta já tem placar igual ou maior). Empate não fica à frente.
  wouldRank(userId, mode, day, score) {
    const best = q.best.get(userId, mode, day).score;
    if (best !== null && best >= score) return null;
    return q.ahead.get(mode, day, score).n + 1;
  },
  setStatus: (id, status) => q.setStatus.run(status, Date.now(), id).changes === 1,
  top: (mode, day = null, limit = 50) => q.top.all(mode, day, mode, day, limit),
  // { position, score } da melhor partida do jogador, ou null se não tem.
  standing(userId, mode, day = null) {
    const score = q.best.get(userId, mode, day).score;
    return score === null ? null : { position: q.ahead.get(mode, day, score).n + 1, score };
  },
  players: (mode, day = null) => q.players.get(mode, day).n,
  // [{ user_id, score }] com o melhor placar de cada jogador. Lê todas as
  // partidas aceitas do modo: quem chama guarda o resultado (cache de runs.js).
  bests: (mode, day = null) => q.bests.all(mode, day),
  // Partidas aguardando revisão, no máximo `perUser` por conta. A última de
  // cada conta na lista traz em `more` quantas da mesma conta ficaram de fora.
  pending: (perUser = PENDING_PER_USER) => q.pending.all(perUser).map((r) => ({ ...r, more: r.place === perUser ? r.waiting - perUser : 0 })),
  checkpoints: (runId) => q.checkpoints.all(runId),
  lastCheckpoint: (runId) => q.lastCheckpoint.get(runId) || null,
  addCheckpoint: (runId, c) => q.addCheckpoint.run(runId, c.seq, c.tick, c.count, c.hash, c.at),
  recent: (limit = 30) => q.recent.all(limit),
  judged: (limit, { perAccount = limit, createdBefore = Number.MAX_SAFE_INTEGER } = {}) => q.judged.all(createdBefore, perAccount, limit),
  // Log de teclas guardado da partida (o texto JSON), ou null se já saiu na faxina.
  log: (id) => q.log.get(id)?.log ?? null,
  // Ritmo (caracteres por segundo) das últimas partidas aceitas da conta.
  paceHistory(userId, limit = 10) {
    return q.recentFlags
      .all(userId, limit)
      .map((r) => JSON.parse(r.flags).metrics?.ritmoCps)
      .filter((x) => Number.isFinite(x));
  },
};
