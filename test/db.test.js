// O banco: ranking, partidas repetidas e a faxina. Roda num arquivo
// temporário, nunca no banco de desenvolvimento.

import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

// db.js abre o arquivo de DB_PATH ao carregar.
const dir = mkdtempSync(join(tmpdir(), 'hotfix-db-'));
process.env.DB_PATH = join(dir, 'teste.db');
const { db } = await import('../server/db.js');
// Segunda conexão, para acertar datas e olhar o que a API do banco não mostra.
const raw = new DatabaseSync(process.env.DB_PATH);
after(() => {
  raw.close();
  rmSync(dir, { recursive: true, force: true });
});

let n = 0;
const user = (handle = `jogador${++n}`) => db.upsertUser({ externalId: `github:${handle}`, handle, name: handle });
function issue(u, { mode = 'endless', day = null, at = Date.now() } = {}) {
  const run = { id: randomUUID(), userId: u.id, mode, seed: 1, issuedAt: at, day };
  db.issueRun(run);
  return run.id;
}
const summary = (score) => ({ score, wpm: 40, accuracy: 97, stageName: 'CSS', won: false, ticks: 6000 });
// Uma partida já julgada. `at` fixa a hora de envio (a ordem importa nos testes).
function played(u, score, { mode = 'endless', day = null, status = 'accepted', log = '[]', hash = null, at = null, flags = { hard: [], soft: [], metrics: {} } } = {}) {
  const id = issue(u, { mode, day });
  assert.equal(db.finishRun(id, status, summary(score), flags, log, hash, 2, hash), true);
  if (at !== null) raw.prepare('UPDATE runs SET submitted_at = ? WHERE id = ?').run(at, id);
  return id;
}
const row = (id) => raw.prepare('SELECT * FROM runs WHERE id = ?').get(id);
const cpCount = (id) => raw.prepare('SELECT COUNT(*) AS n FROM checkpoints WHERE run_id = ?').get(id).n;
const checkpoint = (id, seq = 1) => db.addCheckpoint(id, { seq, tick: seq * 600, count: 0, hash: 'h', at: Date.now() });

test('usuário: o mesmo id externo atualiza @ e nome', () => {
  const a = db.upsertUser({ externalId: 'github:1', handle: 'ana', name: 'Ana' });
  const b = db.upsertUser({ externalId: 'github:1', handle: 'ana-dev', name: 'Ana Dev' });
  assert.equal(b.id, a.id);
  assert.deepEqual({ ...db.userById(a.id) }, { id: a.id, handle: 'ana-dev', name: 'Ana Dev', session_gen: 0 });
  assert.equal(db.userById(999999), null);
});

test('usuário: sair incrementa a geração das sessões, e entrar de novo não volta atrás', () => {
  const a = db.upsertUser({ externalId: 'github:2', handle: 'bia', name: 'Bia' });
  assert.equal(a.session_gen, 0);
  assert.equal(db.endSessions(a.id), true);
  assert.equal(db.userById(a.id).session_gen, 1);
  assert.equal(db.upsertUser({ externalId: 'github:2', handle: 'bia', name: 'Bia' }).session_gen, 1);
  assert.equal(db.endSessions(999999), false);
});

test('emitir partida abandona a anterior da mesma conta, e só dela', () => {
  const a = user();
  const b = user();
  const first = issue(a);
  const other = issue(b);
  const second = issue(a);
  assert.equal(db.run(first).status, 'abandoned');
  assert.equal(db.run(second).status, 'issued');
  assert.equal(db.run(other).status, 'issued');
  assert.ok(db.lastIssuedAt(a.id) > 0);
  assert.equal(db.lastIssuedAt(999999), 0);
});

test('espera entre partidas: a última emissão sai do índice, sem varrer as partidas da conta', () => {
  const a = user();
  issue(a, { at: 5000 });
  issue(a, { at: 9000 });
  issue(a, { at: 7000 });
  assert.equal(db.lastIssuedAt(a.id), 9000);
  const plan = raw.prepare('EXPLAIN QUERY PLAN SELECT MAX(issued_at) AS at FROM runs WHERE user_id = ?').all(a.id).map((r) => r.detail).join(' ');
  assert.match(plan, /runs_user_issued/);
});

test('uma partida só fecha uma vez', () => {
  const id = issue(user());
  assert.equal(db.finishRun(id, 'accepted', summary(100), {}, '[]', 'h', 2), true);
  assert.equal(db.finishRun(id, 'accepted', summary(999999), {}, '[]', 'h', 2), false);
  assert.equal(db.run(id).score, 100);
  // partida abandonada também não fecha
  const a = user();
  const old = issue(a);
  issue(a);
  assert.equal(db.finishRun(old, 'accepted', summary(100), {}, '[]', 'h', 2), false);
});

test('ranking: a melhor partida aceita de cada jogador', () => {
  const mode = 'campaign';
  const [a, b, c] = [user('ra'), user('rb'), user('rc')];
  played(a, 500, { mode });
  played(a, 900, { mode });
  played(a, 700, { mode });
  played(b, 800, { mode });
  played(b, 5000, { mode, status: 'review' }); // em revisão não entra
  played(c, 9000, { mode, status: 'rejected' }); // recusada também não
  played(c, 100, { mode: 'endless' }); // outro modo
  assert.deepEqual(db.top(mode).map((r) => [r.handle, r.score]), [['ra', 900], ['rb', 800]]);
  assert.deepEqual(db.top(mode, null, 1).map((r) => r.handle), ['ra']);
  assert.deepEqual(db.standing(a.id, mode), { position: 1, score: 900 });
  assert.deepEqual(db.standing(b.id, mode), { position: 2, score: 800 });
  assert.equal(db.standing(c.id, mode), null);
  assert.equal(db.players(mode), 2);
  assert.deepEqual(db.bests(mode).map((r) => [r.user_id, r.score]).sort((x, y) => y[1] - x[1]), [[a.id, 900], [b.id, 800]]);
});

test('ranking: no empate fica na frente quem enviou primeiro', () => {
  const mode = 'campaign';
  const [late, early] = [user('tarde'), user('cedo')];
  played(late, 123456, { mode, at: 2000 });
  played(early, 123456, { mode, at: 1000 });
  assert.deepEqual(db.top(mode, null, 2).map((r) => r.handle), ['cedo', 'tarde']);
});

test('ranking: placar repetido da mesma conta aparece uma vez, com o primeiro envio', () => {
  const mode = 'repeat';
  const [a, b] = [user('rep-a'), user('rep-b')];
  // rep-a só fica na frente se valer o envio de 1000, antes do 1500 de rep-b
  played(a, 700, { mode, at: 3000 });
  played(a, 700, { mode, at: 1000 });
  played(a, 700, { mode, at: 2000 });
  played(b, 700, { mode, at: 1500 });
  played(b, 600, { mode, at: 500 });
  assert.deepEqual(db.top(mode).map((r) => [r.handle, r.score]), [['rep-a', 700], ['rep-b', 700]]);
  assert.deepEqual(db.standing(b.id, mode), { position: 1, score: 700 }); // empate não fica à frente
  assert.equal(db.players(mode), 2);
});

test('ranking: as consultas da melhor partida por conta saem do índice, sem ler as partidas da conta', () => {
  const explain = (q, ...args) => raw.prepare('EXPLAIN QUERY PLAN ' + q).all(...args).map((r) => r.detail).join(' | ');
  // top lê as partidas já na ordem do ranking e para no último jogador
  const top = explain(`SELECT r.score FROM runs r JOIN users u ON u.id = r.user_id
    WHERE r.mode = ? AND r.day IS ? AND r.status = 'accepted' AND r.rowid = (
      SELECT b.rowid FROM runs b WHERE b.user_id = r.user_id AND b.mode = ? AND b.day IS ? AND b.status = 'accepted'
      ORDER BY b.score DESC, b.submitted_at ASC LIMIT 1)
    ORDER BY r.score DESC, r.submitted_at ASC LIMIT ?`, 'daily', '2026-12-01', 'daily', '2026-12-01', 50);
  assert.match(top, /SEARCH r USING INDEX runs_board/);
  assert.doesNotMatch(top, /TEMP B-TREE/);
  // a subconsulta correlacionada de top, que roda uma vez por linha do ranking
  const sub = explain("SELECT b.rowid FROM runs b WHERE b.user_id = ? AND b.mode = ? AND b.day IS ? AND b.status = 'accepted' ORDER BY b.score DESC, b.submitted_at ASC LIMIT 1", 1, 'endless', null);
  assert.match(sub, /COVERING INDEX runs_best/);
  assert.doesNotMatch(sub, /TEMP B-TREE/);
  assert.match(explain("SELECT user_id, MAX(score) FROM runs WHERE mode = ? AND day IS ? AND status = 'accepted' GROUP BY user_id", 'daily', '2026-12-01'), /COVERING INDEX runs_best/);
});

test('desafio do dia: cada dia tem seu ranking', () => {
  const [a, b] = [user(), user()];
  played(a, 300, { mode: 'daily', day: '2026-11-29' });
  played(a, 100, { mode: 'daily', day: '2026-11-30' });
  played(b, 200, { mode: 'daily', day: '2026-11-30' });
  assert.deepEqual(db.top('daily', '2026-11-30').map((r) => r.score), [200, 100]);
  assert.deepEqual(db.top('daily', '2026-11-29').map((r) => r.score), [300]);
  assert.equal(db.players('daily', '2026-11-30'), 2);
  assert.deepEqual(db.standing(a.id, 'daily', '2026-11-30'), { position: 2, score: 100 });
  assert.deepEqual(db.top('daily', '2026-12-01'), []);
});

test('seed do dia: a primeira sorteada fica', () => {
  assert.equal(db.dailySeed('2030-01-01', 111), 111);
  assert.equal(db.dailySeed('2030-01-01', 222), 111);
  assert.equal(db.dailySeed('2030-01-02', 333), 333);
});

test('partida repetida: só conta a de outra conta, no mesmo dia', () => {
  const [a, b] = [user('gemeo_a'), user('gemeo_b')];
  const day = '2026-10-10';
  played(a, 100, { mode: 'daily', day, hash: 'igual' });
  assert.equal(db.twin(day, 'igual', b.id), 'gemeo_a');
  assert.equal(db.twin(day, 'igual', a.id), null); // o próprio jogador repetir não é cópia
  assert.equal(db.twin('2026-10-11', 'igual', b.id), null);
  assert.equal(db.twin(day, 'outro', b.id), null);
  played(b, 100, { mode: 'daily', day, hash: 'recusado', status: 'rejected' });
  assert.equal(db.twin(day, 'recusado', a.id), null); // partida recusada não acusa ninguém
});

test('ritmo habitual: só das partidas aceitas, da mais nova para a mais antiga', () => {
  const a = user();
  const flags = (ritmoCps) => ({ hard: [], soft: [], metrics: { ritmoCps } });
  played(a, 1, { flags: flags(4.1), at: 1000 });
  played(a, 1, { flags: flags(4.5), at: 2000 });
  played(a, 1, { flags: flags(9.9), at: 3000, status: 'rejected' });
  played(a, 1, { flags: flags(null), at: 4000 }); // partida sem ritmo medido
  assert.deepEqual(db.paceHistory(a.id), [4.5, 4.1]);
  assert.deepEqual(db.paceHistory(a.id, 2), [4.5]);
});

test('revisão manual: lista as pendentes e muda o status', () => {
  const a = user('revisado');
  const id = played(a, 4242, { status: 'review' });
  assert.ok(db.pending().some((r) => r.id === id && r.handle === 'revisado'));
  assert.equal(db.setStatus(id, 'accepted'), true);
  assert.ok(!db.pending().some((r) => r.id === id));
  assert.ok(row(id).reviewed_at > 0);
  assert.equal(db.setStatus('nao-existe', 'accepted'), false);
});

test('revisão manual: uma conta não enche a lista das pendentes', () => {
  const flood = user();
  const other = user();
  const ids = [10, 70, 30, 60, 20, 50, 40].map((score) => played(flood, score, { status: 'review' }));
  const real = played(other, 1, { status: 'review' });
  const mine = (rows) => rows.filter((p) => p.handle === flood.handle);
  let rows = db.pending();
  // só as 5 de maior placar da conta, e a última diz quantas ficaram de fora
  assert.deepEqual(mine(rows).map((p) => p.score), [70, 60, 50, 40, 30]);
  assert.deepEqual(mine(rows).map((p) => p.more), [0, 0, 0, 0, 2]);
  // a partida de outra conta não fica escondida atrás delas
  assert.ok(rows.some((p) => p.id === real && p.more === 0));
  // decidida uma, a próxima da mesma conta aparece
  db.setStatus(ids[1], 'rejected');
  rows = db.pending();
  assert.deepEqual(mine(rows).map((p) => p.score), [60, 50, 40, 30, 20]);
  assert.deepEqual(mine(rows).map((p) => p.more), [0, 0, 0, 0, 1]);
  assert.equal(mine(db.pending(10)).length, 6);
  for (const id of [...ids, real]) db.setStatus(id, 'rejected');
});

test('pontos de controle: guardados em ordem e apagados com a partida sem log', () => {
  const id = issue(user());
  checkpoint(id, 1);
  checkpoint(id, 2);
  assert.deepEqual(db.checkpoints(id).map((c) => c.seq), [1, 2]);
  assert.equal(db.lastCheckpoint(id).seq, 2);
  assert.equal(db.lastCheckpoint('nao-existe'), null);
  // recusada sem log: não há o que conferir depois
  db.finishRun(id, 'rejected', null, { error: 'x' }, null);
  assert.equal(cpCount(id), 0);
  // julgada com log: os pontos de controle ficam para a calibração
  const kept = issue(user());
  checkpoint(kept);
  db.finishRun(kept, 'accepted', summary(1), {}, '[]', 'h', 2);
  assert.equal(cpCount(kept), 1);
});

test('calibração: a lista de julgadas não traz o log, lido um por vez', () => {
  const id = played(user(), 7, { log: '[[1,"a"]]' });
  const listed = db.judged(100000).find((j) => j.id === id);
  assert.ok(listed);
  assert.equal('log' in listed, false); // a janela inteira não carrega todos os logs
  assert.equal(db.log(id), '[[1,"a"]]');
  assert.equal(db.log('nao-existe'), null);
});

test('calibração: a janela corta por conta antes do limite e deixa conta nova de fora', () => {
  const [busy, calm, young] = [user(), user(), user()];
  const at = Date.now() + 500000; // mais novas que as dos outros testes, mais velhas que as da faxina
  for (let i = 0; i < 5; i++) played(busy, 1, { at: at + 10 + i });
  const calmRun = played(calm, 1, { at: at + 1 });
  played(young, 1, { at: at + 20 });
  raw.prepare('UPDATE users SET created_at = 0 WHERE id IN (?, ?)').run(busy.id, calm.id);
  const window = db.judged(3, { perAccount: 2, createdBefore: 1 });
  // a conta que mais enviou entra só com as duas mais novas, e não tira a outra da janela
  assert.deepEqual(window.map((r) => [r.user_id, r.submitted_at]), [[calm.id, at + 1], [busy.id, at + 13], [busy.id, at + 14]]);
  assert.equal(window[0].id, calmRun);
});

// A faxina mexe no banco inteiro: fica por último.
test('faxina: partida nunca enviada some depois de um dia', () => {
  const now = Date.now();
  const [a, b, c] = [user(), user(), user()];
  const dead = issue(a, { at: now - 25 * 3600000 });
  checkpoint(dead);
  const abandoned = issue(b, { at: now - 25 * 3600000 });
  issue(b, { at: now - 60000 }); // esta abandona a anterior e é recente
  const fresh = issue(c, { at: now - 23 * 3600000 });
  const done = played(user(), 10, { at: now - 30 * 86400000 });
  raw.prepare('UPDATE runs SET issued_at = ? WHERE id = ?').run(now - 30 * 86400000, done);

  const r = db.purge({ now });
  assert.ok(r.runs >= 2);
  assert.equal(db.run(dead), null);
  assert.equal(db.run(abandoned), null);
  assert.equal(cpCount(dead), 0);
  assert.equal(db.run(fresh).status, 'issued');
  assert.equal(db.run(done).status, 'accepted'); // partida julgada nunca some
  assert.notEqual(row(done).log, null); // e sem keepLogs o log fica
});

test('faxina: partida recusada antes de ser refeita some depois de um dia; recusada pelo juiz fica', () => {
  const now = Date.now();
  const old = issue(user(), { at: now - 25 * 3600000 });
  assert.equal(db.finishRun(old, 'rejected', null, { error: 'versão antiga' }, null), true);
  const fresh = issue(user(), { at: now - 23 * 3600000 });
  assert.equal(db.finishRun(fresh, 'rejected', null, { error: 'partida incompleta' }, null), true);
  const judged = played(user(), 10, { status: 'rejected' });
  raw.prepare('UPDATE runs SET issued_at = ? WHERE id = ?').run(now - 30 * 86400000, judged);

  assert.ok(db.purge({ now }).runs >= 1);
  assert.equal(db.run(old), null);
  assert.equal(db.run(fresh).status, 'rejected');
  assert.equal(db.run(judged).status, 'rejected'); // julgada tem placar e sinais: nunca some
  assert.equal(row(judged).score, 10);
});

test('faxina: só as partidas mais novas ficam com o log', () => {
  const u = user();
  const far = Date.now() + 1000000; // mais novas que tudo o que os outros testes criaram
  const reported = { hard: [], soft: [], metrics: { ritmoCps: 4 }, client: { veredito: 'human', sinais: [], metricas: { x: 1 } } };
  const oldest = played(u, 1, { at: far + 1, log: '[[1,"a"]]', flags: reported });
  const review = played(u, 2, { at: far + 2, status: 'review', log: '[[1,"b"]]', flags: reported });
  const second = played(u, 3, { at: far + 3 });
  const newest = played(u, 4, { at: far + 4 });
  for (const id of [oldest, review, second, newest]) {
    raw.prepare('INSERT INTO checkpoints (run_id, seq, tick, count, hash, at) VALUES (?, 1, 600, 0, ?, 0)').run(id, 'h');
  }

  assert.equal(db.purge({ keepLogs: 0 }).logs, 0); // 0 guarda todos
  assert.notEqual(row(oldest).log, null);

  const r = db.purge({ keepLogs: 2 });
  assert.ok(r.logs >= 2);
  assert.equal(row(oldest).log, null);
  assert.equal(cpCount(oldest), 0);
  assert.equal(row(oldest).score, 1); // o placar e os sinais continuam
  assert.deepEqual(JSON.parse(row(oldest).flags), { hard: [], soft: [], metrics: { ritmoCps: 4 } }); // o relatório do navegador sai com o log
  assert.deepEqual(JSON.parse(row(review).flags).client, reported.client); // menos na que aguarda revisão
  // aguardando revisão entra na mesma conta: perde o log, mas segue na lista
  assert.equal(row(review).log, null);
  assert.equal(cpCount(review), 0);
  assert.ok(db.pending().some((p) => p.id === review));
  assert.equal(raw.prepare('SELECT COUNT(*) AS n FROM runs WHERE log IS NOT NULL').get().n, 2);
  assert.notEqual(row(second).log, null);
  assert.notEqual(row(newest).log, null);
  assert.equal(cpCount(newest), 1);
  // a calibração só enxerga quem ainda tem log
  assert.ok(db.judged(100000).every((j) => j.id !== oldest));
  assert.equal(db.purge({ keepLogs: 2 }).logs, 0); // rodar de novo não apaga mais nada
});
