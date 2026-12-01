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
  assert.equal(db.finishRun(id, status, summary(score), flags, log, hash, 2), true);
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
  assert.deepEqual({ ...db.userById(a.id) }, { id: a.id, handle: 'ana-dev', name: 'Ana Dev' });
  assert.equal(db.userById(999999), null);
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
});

test('ranking: no empate fica na frente quem enviou primeiro', () => {
  const mode = 'campaign';
  const [late, early] = [user('tarde'), user('cedo')];
  played(late, 123456, { mode, at: 2000 });
  played(early, 123456, { mode, at: 1000 });
  assert.deepEqual(db.top(mode, null, 2).map((r) => r.handle), ['cedo', 'tarde']);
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

test('log repetido: só conta o de outra conta, no mesmo dia', () => {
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

test('faxina: só as partidas mais novas ficam com o log', () => {
  const u = user();
  const far = Date.now() + 1000000; // mais novas que tudo o que os outros testes criaram
  const oldest = played(u, 1, { at: far + 1, log: '[[1,"a"]]' });
  const review = played(u, 2, { at: far + 2, status: 'review', log: '[[1,"b"]]' });
  const second = played(u, 3, { at: far + 3 });
  const newest = played(u, 4, { at: far + 4 });
  for (const id of [oldest, review, second, newest]) {
    raw.prepare('INSERT INTO checkpoints (run_id, seq, tick, count, hash, at) VALUES (?, 1, 600, 0, ?, 0)').run(id, 'h');
  }

  assert.equal(db.purge({ keepLogs: 0 }).logs, 0); // 0 guarda todos
  assert.notEqual(row(oldest).log, null);

  const r = db.purge({ keepLogs: 2 });
  assert.ok(r.logs >= 1);
  assert.equal(row(oldest).log, null);
  assert.equal(cpCount(oldest), 0);
  assert.equal(row(oldest).score, 1); // o placar e os sinais continuam
  assert.notEqual(row(oldest).flags, null);
  assert.equal(row(review).log, '[[1,"b"]]'); // aguardando revisão nunca perde o log
  assert.equal(cpCount(review), 1);
  assert.notEqual(row(second).log, null);
  assert.notEqual(row(newest).log, null);
  assert.equal(cpCount(newest), 1);
  // a calibração só enxerga quem ainda tem log
  assert.ok(db.judged(100000).every((j) => j.id !== oldest));
  assert.equal(db.purge({ keepLogs: 2 }).logs, 0); // rodar de novo não apaga mais nada
});
