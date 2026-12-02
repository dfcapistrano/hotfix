// A API de ponta a ponta, contra um servidor de verdade num processo à
// parte, com login de teste e banco temporário.

import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { SIM_VERSION, TICK_RATE } from '../src/sim.js';
import { dayKey } from '../src/daily.js';
import { checkpoints, idle, metronome, sent, typist } from './helpers.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const MS = 1000 / TICK_RATE;
// Com esta seed o digitador de teste sai sem nenhum sinal (ver judge.test.js).
const DAILY_SEED = 11;
const dailyTypist = () => typist({ seed: DAILY_SEED, player: 2 });

const freePort = () =>
  new Promise((resolve) => {
    const s = createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });

// Sobe o servidor e espera ele responder. `env` substitui o ambiente inteiro.
async function boot(env) {
  const port = await freePort();
  const child = spawn(process.execPath, ['server/index.js'], { cwd: ROOT, env: { PORT: String(port), ...env } });
  const log = { err: '' };
  child.stderr.on('data', (d) => (log.err += d));
  child.stdout.resume();
  const call = (method, path, { body, raw, cookie, headers = {} } = {}) =>
    new Promise((resolve, reject) => {
      const data = raw ?? (body === undefined ? null : JSON.stringify(body));
      const req = request(
        { host: '127.0.0.1', port, method, path, headers: { ...(data !== null ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}), ...(cookie ? { Cookie: cookie } : {}), ...headers } },
        (res) => {
          let text = '';
          res.on('data', (c) => (text += c));
          res.on('end', () => {
            let json = null;
            try {
              json = JSON.parse(text);
            } catch {
              // resposta que não é JSON (arquivo estático)
            }
            resolve({ status: res.statusCode, headers: res.headers, text, json });
          });
        },
      );
      req.on('error', reject);
      if (data !== null) req.write(data);
      req.end();
    });
  for (let i = 0; i < 100; i++) {
    try {
      if ((await call('GET', '/api/me')).status === 200) return { child, port, log, call };
    } catch {
      // ainda subindo
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  child.kill();
  throw new Error(`o servidor não subiu: ${log.err}`);
}

const dir = mkdtempSync(join(tmpdir(), 'hotfix-api-'));
const DB_PATH = join(dir, 'teste.db');
let server;
let raw;
let get;
let post;

before(async () => {
  server = await boot({ DB_PATH, HOTFIX_DEV_LOGIN: '1', SESSION_SECRET: 'segredo-de-teste' });
  get = (path, opts) => server.call('GET', path, opts);
  post = (path, body, cookie, opts = {}) => server.call('POST', path, { body, cookie, ...opts });
  raw = new DatabaseSync(DB_PATH);
  // A seed do desafio é sorteada no primeiro pedido do dia: aqui ela já fica escolhida.
  raw.prepare('INSERT OR REPLACE INTO daily (day, seed) VALUES (?, ?)').run(dayKey(), DAILY_SEED);
});
after(() => {
  raw?.close();
  server?.child.kill();
  rmSync(dir, { recursive: true, force: true });
});

async function login(handle) {
  const res = await post('/api/auth/dev', { handle });
  assert.equal(res.status, 200);
  return res.headers['set-cookie'][0].split(';')[0];
}
const row = (id) => raw.prepare('SELECT * FROM runs WHERE id = ?').get(id);

// Emite uma partida e a deixa pronta para o envio: o relógio do servidor é
// adiantado até depois do fim dela e os pontos de controle chegam em ordem.
// `play(seed)` devolve a partida jogada; `tamper` mexe no envio final.
async function playRanked(cookie, mode, play, { withCheckpoints = true, client, tamper = (x) => x } = {}) {
  const issued = await post('/api/runs', { mode }, cookie);
  assert.equal(issued.status, 201);
  const run = issued.json;
  const game = sent(play(run.seed));
  raw.prepare('UPDATE runs SET issued_at = ? WHERE id = ?').run(Math.round(Date.now() - game.ticks * MS - 20000), run.id);
  if (withCheckpoints) {
    for (const c of checkpoints(game)) {
      const res = await post(`/api/runs/${run.id}/checkpoint`, { from: c.from, tick: c.tick, entries: c.entries }, cookie);
      assert.deepEqual([res.status, res.json], [200, { count: c.count }]);
      // o servidor aceita um ponto de controle a cada 3 s: o anterior "envelhece"
      raw.prepare('UPDATE checkpoints SET at = at - 5000 WHERE run_id = ?').run(run.id);
    }
  }
  const res = await post(`/api/runs/${run.id}`, tamper({ log: game.log, ticks: game.ticks, sim: SIM_VERSION, client }), cookie);
  return { run, game, res };
}

// ---------- arquivos ----------

test('página e scripts saem com os cabeçalhos de segurança', async () => {
  const page = await get('/');
  assert.equal(page.status, 200);
  assert.match(page.headers['content-type'], /^text\/html/);
  const csp = page.headers['content-security-policy'];
  for (const rule of ["default-src 'self'", "frame-ancestors 'none'", "base-uri 'none'", "form-action 'none'"]) assert.ok(csp.includes(rule), rule);
  assert.ok(!/unsafe-inline|unsafe-eval/.test(csp));
  assert.equal(page.headers['x-content-type-options'], 'nosniff');
  assert.equal(page.headers['x-frame-options'], 'DENY');
  const js = await get('/src/sim.js');
  assert.equal(js.status, 200);
  assert.match(js.headers['content-type'], /^text\/javascript/);
  assert.equal((await get('/styles.css')).status, 200);
  assert.equal((await get('/index.html')).text, page.text);
});

test('os ícones que o index.html pede existem e saem com o tipo certo', async () => {
  const page = await get('/');
  const icons = [...page.text.matchAll(/<link rel="(?:icon|apple-touch-icon)" href="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(icons.length, 3);
  for (const href of icons) {
    const res = await get(`/${href}`);
    assert.equal(res.status, 200, href);
    assert.equal(res.headers['content-type'], href.endsWith('.svg') ? 'image/svg+xml' : 'image/png', href);
    assert.equal(res.headers['x-content-type-options'], 'nosniff', href);
  }
});

test('só o que o navegador precisa é servido', async () => {
  for (const path of ['/server/judge.js', '/server/index.js', '/.env', '/.env.example', '/package.json', '/README.md', '/data/hotfix.db', '/src/', '/src/../server/judge.js', '/src/%2e%2e/server/judge.js', '/test/helpers.js', '/nada']) {
    assert.equal((await get(path)).status, 404, path);
  }
});

test('método errado e caminho inválido não viram erro interno', async () => {
  assert.equal((await post('/', {})).status, 405);
  assert.equal((await get('//')).status, 400);
  assert.equal((await get('/api/nada')).status, 404);
  assert.equal((await server.call('PUT', '/api/runs', { body: {} })).status, 404);
});

// ---------- conta ----------

test('login de teste, sessão e saída', async () => {
  assert.deepEqual((await get('/api/me')).json, { user: null, login: 'dev' });
  const res = await post('/api/auth/dev', { handle: 'ana' });
  const cookie = res.headers['set-cookie'][0];
  assert.match(cookie, /^hotfix_session=[^;]+; Path=\/; HttpOnly; SameSite=Lax; Max-Age=2592000$/);
  const session = cookie.split(';')[0];
  assert.deepEqual((await get('/api/me', { cookie: session })).json.user, { handle: 'ana', name: 'ana' });
  assert.equal((await get('/api/me', { cookie: 'hotfix_session=inventado.assinatura' })).json.user, null);
  const out = await post('/api/auth/logout', {}, session);
  assert.match(out.headers['set-cookie'][0], /^hotfix_session=; .*Max-Age=0/);
  // nome fora do formato vira "teste"
  assert.equal((await post('/api/auth/dev', { handle: '<script>' })).json.user.handle, 'teste');
  // o login pelo GitHub não está configurado, e a rota antiga do X não existe mais
  assert.equal((await get('/api/auth/github/login')).status, 404);
  assert.equal((await get('/api/auth/github/callback?code=a&state=b')).status, 404);
  assert.equal((await get('/api/auth/x/login')).status, 404);
});

test('rotas de partida pedem login', async () => {
  assert.equal((await post('/api/runs', { mode: 'endless' })).status, 401);
  assert.equal((await post('/api/runs/00000000-0000-0000-0000-000000000000', { log: [], ticks: 1 })).status, 401);
  assert.equal((await post('/api/runs/00000000-0000-0000-0000-000000000000/checkpoint', {})).status, 401);
});

test('pedido que muda estado vindo de outro site é barrado', async () => {
  const cookie = await login('origem');
  const from = (origin) => post('/api/runs', { mode: 'nenhum' }, cookie, { headers: { Origin: origin } });
  assert.equal((await from('https://outro.example')).status, 403);
  assert.equal((await from('null')).status, 403);
  assert.equal((await from(`http://127.0.0.1:${server.port}`)).status, 400); // passou da origem e parou no modo
  // leitura não muda estado: outra origem pode
  assert.equal((await get('/api/leaderboard', { headers: { Origin: 'https://outro.example' } })).status, 200);
});

test('corpo que não é um objeto JSON é recusado com 4xx', async () => {
  const cookie = await login('corpo');
  for (const body of ['null', '[]', '7', '"x"', '{quebrado']) assert.equal((await server.call('POST', '/api/runs', { raw: body, cookie })).status, 400, body);
  assert.equal((await server.call('POST', '/api/runs', { raw: '{}', cookie, headers: { 'Content-Type': 'text/plain' } })).status, 415);
  assert.equal((await post('/api/runs', {}, cookie)).status, 400);
  assert.equal((await post('/api/runs', { mode: 'practice' }, cookie)).status, 400); // treino não vale ranking
  assert.equal((await server.call('POST', '/api/runs', { raw: JSON.stringify({ mode: 'endless', x: 'a'.repeat(2000) }), cookie })).status, 413);
});

test('uma partida nova por conta a cada 1,5 s', async () => {
  const cookie = await login('apressado');
  assert.equal((await post('/api/runs', { mode: 'endless' }, cookie)).status, 201);
  assert.equal((await post('/api/runs', { mode: 'endless' }, cookie)).status, 429);
  // outra conta não é afetada
  assert.equal((await post('/api/runs', { mode: 'endless' }, await login('calmo'))).status, 201);
});

// ---------- partida que vale ----------

test('desafio do dia: partida honesta entra no ranking', async () => {
  const cookie = await login('honesta');
  const day = dayKey();
  assert.equal((await get('/api/daily')).json.seed, DAILY_SEED);
  const { run, game, res } = await playRanked(cookie, 'daily', dailyTypist);
  assert.deepEqual([run.seed, run.day], [DAILY_SEED, day]);
  const score = dailyTypist().summary().score;
  assert.deepEqual(res.json, { status: 'accepted', score, position: 1 });

  const saved = row(run.id);
  assert.equal(saved.status, 'accepted');
  assert.equal(saved.log, JSON.stringify(game.log));
  assert.equal(saved.sim, SIM_VERSION);
  assert.deepEqual(JSON.parse(saved.flags).hard, []);

  const board = (await get('/api/leaderboard?mode=daily', { cookie })).json;
  assert.equal(board.day, day);
  assert.deepEqual(board.rows.map((r) => [r.handle, r.score]), [['honesta', score]]);
  assert.deepEqual(board.you, { position: 1, score });
  const daily = (await get('/api/daily', { cookie })).json;
  assert.equal(daily.players, 1);
  assert.deepEqual(daily.you, { position: 1, score });
  assert.ok(daily.resetsIn > 0 && daily.resetsIn <= 86400000);
  // sem login: mesma lista, sem "você"
  assert.equal((await get('/api/leaderboard?mode=daily')).json.you, null);
});

test('o placar enviado pelo cliente não conta', async () => {
  const cookie = await login('mentiroso');
  const { res } = await playRanked(cookie, 'endless', (seed) => idle({ seed }), { tamper: (body) => ({ ...body, score: 999999999, summary: { score: 999999999 } }) });
  assert.equal(res.json.status, 'accepted');
  assert.ok(res.json.score < 1000);
  assert.deepEqual((await get('/api/leaderboard?mode=endless')).json.rows.map((r) => r.handle), ['mentiroso']);
});

test('o mesmo log do desafio em outra conta vai para revisão', async () => {
  const cookie = await login('copia');
  const { run, res } = await playRanked(cookie, 'daily', dailyTypist);
  assert.equal(res.json.status, 'review');
  assert.equal(res.json.position, null);
  assert.ok(JSON.parse(row(run.id).flags).soft.includes('log idêntico ao de @honesta'));
  assert.deepEqual((await get('/api/leaderboard?mode=daily')).json.rows.map((r) => r.handle), ['honesta']);
});

test('envio repetido, partida de outra conta e partida que não existe', async () => {
  const cookie = await login('repetido');
  const { run, game } = await playRanked(cookie, 'endless', (seed) => idle({ seed }));
  const body = { log: game.log, ticks: game.ticks, sim: SIM_VERSION };
  assert.equal((await post(`/api/runs/${run.id}`, body, cookie)).status, 409);
  assert.equal((await post(`/api/runs/${run.id}/checkpoint`, { from: 0, tick: 600, entries: [] }, cookie)).status, 409);
  assert.equal((await post(`/api/runs/${run.id}`, body, await login('intruso'))).status, 404);
  assert.equal((await post('/api/runs/00000000-0000-0000-0000-000000000000', body, cookie)).status, 404);
  assert.equal((await post('/api/runs/nao-e-um-id', body, cookie)).status, 404);
});

// ---------- partida que não vale ----------

test('metrônomo é recusado e fica fora do ranking', async () => {
  const cookie = await login('robo');
  const { run, res } = await playRanked(cookie, 'campaign', (seed) => metronome({ mode: 'campaign', seed, every: 6 }));
  assert.equal(res.json.status, 'rejected');
  assert.equal(res.json.position, null);
  assert.ok(JSON.parse(row(run.id).flags).hard.includes('ritmo de máquina'));
  assert.deepEqual((await get('/api/leaderboard?mode=campaign')).json.rows, []);
  assert.equal((await get('/api/leaderboard?mode=campaign', { cookie })).json.you, null);
});

test('relatório do navegador: agrava o veredito e é guardado filtrado', async () => {
  const cookie = await login('relatado');
  const client = { verdict: 'bot', review: false, signals: ['eventos\u001b[31m sintéticos<script>', 7, 'x'.repeat(500)], metrics: { teclas: 10, 'chave ruim': 1, texto: 'a\nb', infinito: 1e999, lista: [1] } };
  const { run, res } = await playRanked(cookie, 'endless', (seed) => idle({ seed }), { client });
  assert.equal(res.json.status, 'rejected');
  const flags = JSON.parse(row(run.id).flags);
  assert.ok(flags.hard.includes('o navegador detectou automação'));
  assert.equal(flags.client.veredito, 'bot');
  assert.deepEqual(flags.client.sinais, ['eventos31m sintéticosscript', 'x'.repeat(80)]);
  assert.deepEqual(flags.client.metricas, { teclas: 10, texto: 'ab' });
});

test('aba aberta numa versão antiga da simulação é recusada com aviso', async () => {
  const cookie = await login('antigo');
  const { run, res } = await playRanked(cookie, 'endless', (seed) => idle({ seed }), { tamper: (body) => ({ ...body, sim: SIM_VERSION - 1 }) });
  assert.equal(res.json.status, 'rejected');
  assert.match(res.json.reason, /recarregue a página/);
  assert.equal(row(run.id).log, null);
});

test('envio antes de o relógio permitir é recusado sem guardar o log', async () => {
  const cookie = await login('adiantado');
  const run = (await post('/api/runs', { mode: 'endless' }, cookie)).json;
  const game = sent(idle({ seed: run.seed }));
  const res = await post(`/api/runs/${run.id}`, { log: game.log, ticks: game.ticks, sim: SIM_VERSION }, cookie);
  assert.deepEqual(res.json, { status: 'rejected', reason: 'partida mais rápida que o relógio' });
  assert.equal(row(run.id).status, 'rejected');
  assert.equal(row(run.id).log, null);
  assert.equal(row(run.id).score, null);
});

test('log gigante numa partida curta é recusado sem guardar o log', async () => {
  const cookie = await login('entulho');
  let size = 0;
  const { run, res } = await playRanked(cookie, 'endless', (seed) => idle({ seed }), {
    withCheckpoints: false,
    tamper: (body) => {
      // 100 mil teclas que não acertam nada, espalhadas pela partida
      const log = Array.from({ length: 100000 }, (_, i) => [Math.floor((i / 100000) * (body.ticks - 1)), 'é']);
      size = JSON.stringify(log).length;
      return { ...body, log };
    },
  });
  assert.ok(size > 1000000);
  assert.deepEqual(res.json, { status: 'rejected', reason: 'teclas demais para a duração da partida' });
  assert.equal(row(run.id).log, null);
});

test('envio malformado é recusado como partida, não como erro', async () => {
  for (const [name, tamper] of [
    ['sem-log', (b) => ({ ticks: b.ticks, sim: b.sim })],
    ['log-texto', (b) => ({ ...b, log: 'abc' })],
    ['sem-ticks', (b) => ({ log: b.log, sim: b.sim })],
    ['fora-de-ordem', (b) => ({ ...b, log: [[50, 'a'], [10, 'b']] })],
  ]) {
    const { res } = await playRanked(await login(name.replace('-', '_')), 'endless', (seed) => idle({ seed }), { withCheckpoints: false, tamper });
    assert.equal(res.status, 200, name);
    assert.equal(res.json.status, 'rejected', name);
  }
});

// ---------- pontos de controle ----------

test('ponto de controle: sincronia, intervalo, relógio e formato', async () => {
  const cookie = await login('pontual');
  const run = (await post('/api/runs', { mode: 'endless' }, cookie)).json;
  const cp = (body) => post(`/api/runs/${run.id}/checkpoint`, body, cookie);
  // a partida mal começou: ninguém chegou ao tick 6000 ainda
  assert.equal((await cp({ from: 0, tick: 6000, entries: [] })).status, 400);
  raw.prepare('UPDATE runs SET issued_at = issued_at - 120000 WHERE id = ?').run(run.id);

  for (const bad of [{ from: 0, tick: 0, entries: [] }, { from: 0, tick: 1.5, entries: [] }, { from: 0, tick: 600 }, { from: 0, tick: 600, entries: [[700, 'a']] }, { from: 0, tick: 600, entries: [[5, 'ab']] }, { from: 0, tick: 600, entries: [[9, 'a'], [5, 'b']] }]) {
    assert.equal((await cp(bad)).status, 400, JSON.stringify(bad));
  }
  assert.deepEqual((await cp({ from: 0, tick: 600, entries: [[5, 'a'], [9, 'b']] })).json, { count: 2 });
  // logo em seguida: cedo demais, e a resposta diz quantas teclas o servidor já tem
  assert.deepEqual([(await cp({ from: 2, tick: 1200, entries: [] })).status, (await cp({ from: 2, tick: 1200, entries: [] })).json.count], [429, 2]);
  raw.prepare('UPDATE checkpoints SET at = at - 5000 WHERE run_id = ?').run(run.id);
  // cliente que perdeu uma resposta manda do ponto errado e recebe a conta certa
  const lost = await cp({ from: 0, tick: 1200, entries: [[700, 'c']] });
  assert.deepEqual([lost.status, lost.json.count], [409, 2]);
  // tick que não avança e tecla anterior ao ponto de controle já entregue
  assert.equal((await cp({ from: 2, tick: 600, entries: [] })).status, 400);
  assert.equal((await cp({ from: 2, tick: 1200, entries: [[100, 'c']] })).status, 400);
  assert.deepEqual((await cp({ from: 2, tick: 1200, entries: [[700, 'c']] })).json, { count: 3 });
  assert.equal(raw.prepare('SELECT COUNT(*) AS n FROM checkpoints WHERE run_id = ?').get(run.id).n, 2);
});

// ---------- o servidor por dentro ----------

test('nenhum pedido acima virou erro interno', () => {
  assert.doesNotMatch(server.log.err, /Error|server\/\w+\.js:\d+/, server.log.err);
});

test('em produção: sem segredo de sessão não sobe, e o login de teste fica desligado', async () => {
  const prodDir = mkdtempSync(join(tmpdir(), 'hotfix-prod-'));
  try {
    const env = { NODE_ENV: 'production', DB_PATH: join(prodDir, 'p.db'), HOTFIX_DEV_LOGIN: '1' };
    const dead = spawnSync(process.execPath, ['server/index.js'], { cwd: ROOT, env: { ...env, PORT: String(await freePort()) }, encoding: 'utf8', timeout: 10000 });
    assert.notEqual(dead.status, 0);
    assert.match(dead.stderr, /SESSION_SECRET/);

    const prod = await boot({ ...env, SESSION_SECRET: 'segredo-de-producao' });
    try {
      assert.deepEqual((await prod.call('GET', '/api/me')).json, { user: null, login: 'off' });
      assert.equal((await prod.call('POST', '/api/auth/dev', { body: { handle: 'ana' } })).status, 404);
    } finally {
      prod.child.kill();
    }
  } finally {
    rmSync(prodDir, { recursive: true, force: true });
  }
});
