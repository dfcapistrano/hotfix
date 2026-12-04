// A API de ponta a ponta, contra um servidor de verdade num processo à
// parte, com login de teste e banco temporário.

import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHmac, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import { connect, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { RELEASE, SIM_VERSION, TICK_RATE } from '../src/sim.js';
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
// Conta com partidas aceitas antigas, de um modo que nenhum ranking lê: ela
// não é conta nova, e placar alto dela entra direto no ranking (runs.js).
async function veteran(handle) {
  const cookie = await login(handle);
  const { id } = raw.prepare('SELECT id FROM users WHERE handle = ?').get(handle);
  const insert = raw.prepare(`INSERT INTO runs (id, user_id, mode, seed, issued_at, status, score, submitted_at, flags) VALUES (?, ?, 'antiga', 1, 0, 'accepted', 0, 0, '{"metrics":{"teclas":300}}')`);
  for (let i = 0; i < 10; i++) insert.run(randomUUID(), id);
  return cookie;
}
// Três contas com placar bem alto no ranking: o pódio fica ocupado, e a
// partida de teste que vem depois entra em quarto, sem passar por revisão.
const PODIUM = ['podio-1', 'podio-2', 'podio-3'];
async function podium(mode, day = null) {
  for (const [i, handle] of PODIUM.entries()) {
    await login(handle);
    const { id } = raw.prepare('SELECT id FROM users WHERE handle = ?').get(handle);
    raw.prepare("INSERT INTO runs (id, user_id, mode, day, seed, issued_at, status, score, submitted_at) VALUES (?, ?, ?, ?, 1, ?, 'accepted', ?, ?)").run(randomUUID(), id, mode, day, Date.now(), 50_000_000 - i, Date.now());
  }
}
// Um valor assinado com o segredo do servidor de teste, como util.js assina.
function sign(payload) {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${body}.${createHmac('sha256', 'segredo-de-teste').update(body).digest('base64url')}`;
}

// Emite uma partida e a deixa pronta para o envio: o relógio do servidor é
// adiantado até depois do fim dela e os pontos de controle chegam em ordem.
// A hora em que cada um chegou é reescrita como a de um jogo em tempo real:
// 300 ms depois do tick dele, e o envio 2,5 s depois do fim.
// `play(seed)` devolve a partida jogada; `tamper` mexe no envio final.
async function playRanked(cookie, mode, play, { withCheckpoints = true, client, tamper = (x) => x } = {}) {
  const issued = await post('/api/runs', { mode }, cookie);
  assert.equal(issued.status, 201);
  const run = issued.json;
  const game = sent(play(run.seed));
  const issuedAt = Math.round(Date.now() - game.ticks * MS - 2500);
  raw.prepare('UPDATE runs SET issued_at = ? WHERE id = ?').run(issuedAt, run.id);
  if (withCheckpoints) {
    for (const c of checkpoints(game)) {
      const res = await post(`/api/runs/${run.id}/checkpoint`, { from: c.from, tick: c.tick, entries: c.entries }, cookie);
      assert.deepEqual([res.status, res.json], [200, { count: c.count }]);
      raw.prepare('UPDATE checkpoints SET at = ? WHERE run_id = ? AND tick = ?').run(Math.round(issuedAt + c.tick * MS + 300), run.id, c.tick);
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

test('sair encerra as sessões da conta, não só o cookie deste navegador', async () => {
  // dois aparelhos da mesma conta, e uma cópia do cookie do primeiro
  const phone = await login('bia');
  const laptop = await login('bia');
  const copy = phone;
  assert.equal((await get('/api/me', { cookie: copy })).json.user.handle, 'bia');
  // sair no laptop derruba as sessões abertas antes, inclusive a cópia
  assert.equal((await post('/api/auth/logout', {}, laptop)).status, 200);
  for (const cookie of [phone, laptop, copy]) {
    assert.equal((await get('/api/me', { cookie })).json.user, null);
    assert.equal((await post('/api/runs', { mode: 'endless' }, cookie)).status, 401);
  }
  // entrar de novo abre uma sessão nova, que vale
  const again = await login('bia');
  assert.equal((await get('/api/me', { cookie: again })).json.user.handle, 'bia');
  // e sair sem sessão válida não derruba a de ninguém
  assert.equal((await post('/api/auth/logout', {}, copy)).status, 200);
  assert.equal((await get('/api/me', { cookie: again })).json.user.handle, 'bia');
});

test('cookie sem geração ou sem tipo não vale mais', async () => {
  await login('caio');
  const uid = raw.prepare("SELECT id FROM users WHERE x_id = 'dev:caio'").get().id;
  const exp = Date.now() + 60000;
  // assinados como o servidor assinava antes: sem gen, e antes disso sem typ
  for (const payload of [{ uid, typ: 'session', exp }, { uid, exp }, { uid, gen: 0, exp }, { uid, typ: 'session', gen: '0', exp }]) {
    assert.equal((await get('/api/me', { cookie: `hotfix_session=${sign(payload)}` })).json.user, null, JSON.stringify(payload));
  }
  // o mesmo conteúdo com gen e typ certos ainda vale: o que recusa é a falta deles
  assert.equal((await get('/api/me', { cookie: `hotfix_session=${sign({ uid, typ: 'session', gen: 0, exp })}` })).json.user.handle, 'caio');
});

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

test('desafio do dia: partida honesta entra no ranking; no pódio, só depois de revisada', async () => {
  const cookie = await veteran('honesta');
  const day = dayKey();
  assert.equal((await get('/api/daily')).json.seed, DAILY_SEED);
  const score = dailyTypist().summary().score;
  // conta antiga que chegaria ao pódio do desafio passa por revisão
  const top = await playRanked(cookie, 'daily', dailyTypist);
  assert.deepEqual(top.res.json, { status: 'review', score, position: null });
  assert.deepEqual(JSON.parse(row(top.run.id).flags).soft, ['entrando no top 3']);
  // com o pódio ocupado, a mesma partida entra direto em quarto
  await podium('daily', day);
  const { run, game, res } = await playRanked(cookie, 'daily', dailyTypist);
  assert.deepEqual([run.seed, run.day], [DAILY_SEED, day]);
  assert.deepEqual(res.json, { status: 'accepted', score, position: 4 });

  const saved = row(run.id);
  assert.equal(saved.status, 'accepted');
  assert.equal(saved.log, JSON.stringify(game.log));
  assert.equal(saved.sim, SIM_VERSION);
  assert.deepEqual(JSON.parse(saved.flags).hard, []);

  const board = (await get('/api/leaderboard?mode=daily', { cookie })).json;
  assert.equal(board.day, day);
  assert.deepEqual(board.rows.map((r) => r.handle), [...PODIUM, 'honesta']);
  assert.equal(board.rows[3].score, score);
  assert.deepEqual(board.you, { position: 4, score });
  const daily = (await get('/api/daily', { cookie })).json;
  assert.equal(daily.players, 4);
  assert.deepEqual(daily.you, { position: 4, score });
  assert.ok(daily.resetsIn > 0 && daily.resetsIn <= 86400000);
  // sem login: mesma lista, sem "você"
  assert.equal((await get('/api/leaderboard?mode=daily')).json.you, null);
});

test('o placar enviado pelo cliente não conta', async () => {
  const cookie = await veteran('mentiroso');
  await podium('endless');
  const { res } = await playRanked(cookie, 'endless', (seed) => idle({ seed }), { tamper: (body) => ({ ...body, score: 999999999, summary: { score: 999999999 } }) });
  assert.equal(res.json.status, 'accepted');
  assert.ok(res.json.score < 1000);
  assert.deepEqual((await get('/api/leaderboard?mode=endless')).json.rows.map((r) => r.handle), [...PODIUM, 'mentiroso']);
});

test('o mesmo log do desafio em outra conta vai para revisão', async () => {
  const cookie = await veteran('copia');
  const { run, res } = await playRanked(cookie, 'daily', dailyTypist);
  assert.equal(res.json.status, 'review');
  assert.equal(res.json.position, null);
  assert.ok(JSON.parse(row(run.id).flags).soft.includes('partida idêntica à de @honesta'));
  assert.deepEqual((await get('/api/leaderboard?mode=daily')).json.rows.map((r) => r.handle), [...PODIUM, 'honesta']);
});

test('cópia do desafio com uma tecla que o jogo ignora também vai para revisão', async () => {
  // soltar a mira durante a abertura: o log muda, a partida não
  const padded = () => {
    const sim = dailyTypist();
    sim.log.unshift([0, RELEASE]);
    return sim;
  };
  const { run, res } = await playRanked(await veteran('copia-disfarcada'), 'daily', padded);
  assert.equal(res.json.status, 'review');
  assert.equal(res.json.score, dailyTypist().summary().score);
  assert.ok(JSON.parse(row(run.id).flags).soft.includes('partida idêntica à de @honesta'));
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

test('posição de quem está logado: só placar aceito maior fica à frente', async () => {
  const cookies = {};
  for (const handle of ['lider', 'empate', 'terceiro', 'quarto']) cookies[handle] = await login(handle);
  const put = (handle, score, status = 'accepted') => {
    const { id } = raw.prepare('SELECT id FROM users WHERE handle = ?').get(handle);
    raw.prepare("INSERT INTO runs (id, user_id, mode, seed, issued_at, status, score, submitted_at) VALUES (?, ?, 'endless', 1, ?, ?, ?, ?)").run(randomUUID(), id, Date.now(), status, score, Date.now());
  };
  put('lider', 900000);
  put('empate', 900000);
  put('terceiro', 850000);
  put('terceiro', 990000, 'review'); // em revisão não conta
  put('quarto', 800000);
  put('quarto', 100);
  put('quarto', 999999, 'rejected');
  // partida aceita esvazia o cache: as linhas acima já valem no pedido seguinte
  assert.equal((await playRanked(await veteran('gatilho'), 'endless', (seed) => idle({ seed }))).res.json.status, 'accepted');
  const you = async (handle) => (await get('/api/leaderboard?mode=endless', { cookie: cookies[handle] })).json.you;
  // as três primeiras posições são do pódio do teste do placar
  assert.deepEqual(await you('lider'), { position: 4, score: 900000 });
  assert.deepEqual(await you('empate'), { position: 4, score: 900000 });
  assert.deepEqual(await you('terceiro'), { position: 6, score: 850000 });
  assert.deepEqual(await you('quarto'), { position: 7, score: 800000 });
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

test('corpo para partida que não existe é recusado antes de ser lido', async () => {
  const cookie = await login('sem-partida');
  const res = await post(`/api/runs/${randomUUID()}`, { log: Array.from({ length: 50000 }, () => [1, 'a']), ticks: 600, sim: SIM_VERSION }, cookie);
  assert.deepEqual([res.status, res.json], [404, { error: 'partida não encontrada' }]);
});

test('cada conta lê no máximo dois corpos ao mesmo tempo', async () => {
  const cookie = await login('fila');
  const { id } = (await post('/api/runs', { mode: 'endless' }, cookie)).json;
  // dois pedidos que mandam só o começo do corpo e ficam esperando
  const hold = () => {
    const req = request({ host: '127.0.0.1', port: server.port, method: 'POST', path: `/api/runs/${id}/checkpoint`, headers: { 'Content-Type': 'application/json', 'Content-Length': 1000, Cookie: cookie } });
    req.on('error', () => {});
    req.write('{"from":0');
    return req;
  };
  const held = [hold(), hold()];
  await new Promise((r) => setTimeout(r, 150));
  const third = await post(`/api/runs/${id}/checkpoint`, { from: 0, tick: 1, entries: [] }, cookie);
  assert.deepEqual([third.status, third.json], [429, { error: 'há outro envio desta conta em andamento' }]);
  // outra conta não espera pela primeira
  const other = await login('fora-da-fila');
  assert.equal((await post('/api/runs', { mode: 'endless' }, other)).status, 201);
  for (const req of held) req.destroy();
  await new Promise((r) => setTimeout(r, 150));
  const again = await post(`/api/runs/${id}/checkpoint`, { from: 0, tick: 1, entries: [] }, cookie);
  assert.deepEqual([again.status, again.json], [200, { count: 0 }]);
});

test('emitir partida também entra no limite de dois corpos por conta', async () => {
  const cookie = await login('fila-emissao');
  const hold = () => {
    const req = request({ host: '127.0.0.1', port: server.port, method: 'POST', path: '/api/runs', headers: { 'Content-Type': 'application/json', 'Content-Length': 500, Cookie: cookie } });
    req.on('error', () => {});
    req.write('{"mode"');
    return req;
  };
  const held = [hold(), hold()];
  await new Promise((r) => setTimeout(r, 150));
  const third = await post('/api/runs', { mode: 'endless' }, cookie);
  assert.deepEqual([third.status, third.json], [429, { error: 'há outro envio desta conta em andamento' }]);
  for (const req of held) req.destroy();
  await new Promise((r) => setTimeout(r, 150));
  assert.equal((await post('/api/runs', { mode: 'endless' }, cookie)).status, 201);
});

// Sem isto o Node lia e descartava o resto do corpo até o prazo de 30 s, com
// a conexão ocupando uma das vagas de maxConnections o tempo todo.
test('pedido respondido antes de o corpo chegar não segura a conexão', async () => {
  const socket = connect(server.port, '127.0.0.1');
  socket.on('error', () => {});
  let reply = '';
  socket.on('data', (d) => (reply += d));
  const closed = new Promise((resolve) => socket.on('close', resolve));
  socket.write(`POST /api/runs/${randomUUID()} HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\nContent-Length: 100000\r\n\r\n{`);
  // o cliente continua mandando o corpo devagar, como quem quer segurar a vaga
  const drip = setInterval(() => socket.writable && socket.write(' '), 200);
  const started = Date.now();
  const timeout = new Promise((resolve) => setTimeout(() => resolve('aberta'), 5000));
  const outcome = await Promise.race([closed.then(() => 'fechada'), timeout]);
  clearInterval(drip);
  socket.destroy();
  assert.equal(outcome, 'fechada');
  assert.ok(Date.now() - started < 3000);
  assert.match(reply, /^HTTP\/1\.1 401 /);
});

// Pedido com corpo inteiro e conexão reaproveitada continua funcionando.
test('corpo lido inteiro mantém a conexão para o próximo pedido', async () => {
  const cookie = await login('mesma-conexao');
  const socket = connect(server.port, '127.0.0.1');
  socket.on('error', () => {});
  let reply = '';
  socket.on('data', (d) => (reply += d));
  const body = JSON.stringify({ mode: 'endless' });
  socket.write(`POST /api/runs HTTP/1.1\r\nHost: 127.0.0.1\r\nCookie: ${cookie}\r\nContent-Type: application/json\r\nContent-Length: ${body.length}\r\n\r\n${body}`);
  await new Promise((r) => setTimeout(r, 1500));
  socket.write('GET /api/me HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n');
  await new Promise((r) => setTimeout(r, 300));
  socket.destroy();
  assert.match(reply, /^HTTP\/1\.1 201 /);
  assert.match(reply, /HTTP\/1\.1 200 /);
});

// O teto do corpo acompanha o tempo desde a emissão: o log que não cabe na
// partida nem chega a ser lido inteiro.
test('log gigante numa partida curta é recusado antes de ser lido', async () => {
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
  assert.deepEqual([res.status, res.json], [413, { error: 'corpo grande demais' }]);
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

test('conta nova entrando no top 10 vai para revisão; fora do top 10, ou veterana fora do pódio, entra', async () => {
  const fresh = await login('estreante');
  const first = await playRanked(fresh, 'endless', (seed) => idle({ seed }));
  assert.deepEqual([first.res.json.status, first.res.json.position], ['review', null]);
  assert.deepEqual(JSON.parse(row(first.run.id).flags).soft, ['conta nova entrando no top 10']);
  // com dez contas bem à frente, a mesma partida de conta nova não mexe no topo
  for (let i = 0; i < 10; i++) {
    await login(`topo${i}`);
    const { id } = raw.prepare('SELECT id FROM users WHERE handle = ?').get(`topo${i}`);
    raw.prepare("INSERT INTO runs (id, user_id, mode, seed, issued_at, status, score, submitted_at) VALUES (?, ?, 'endless', 1, ?, 'accepted', ?, ?)").run(randomUUID(), id, Date.now(), 2_000_000 + i, Date.now());
  }
  // partidas aceitas sem digitar não envelhecem a conta
  const idler = await login('estreante-2');
  const { id: idlerId } = raw.prepare("SELECT id FROM users WHERE handle = 'estreante-2'").get();
  for (let i = 0; i < 10; i++) raw.prepare(`INSERT INTO runs (id, user_id, mode, seed, issued_at, status, score, submitted_at, flags) VALUES (?, ?, 'antiga', 1, 0, 'accepted', 0, 0, '{"metrics":{"teclas":0}}')`).run(randomUUID(), idlerId);
  const parked = await playRanked(idler, 'campaign', (seed) => idle({ mode: 'campaign', seed }));
  assert.equal(parked.res.json.status, 'review');
  const later = await playRanked(idler, 'endless', (seed) => idle({ seed }));
  assert.equal(later.res.json.status, 'accepted');
  assert.ok(later.res.json.position > 10);
  // conta com dez partidas aceitas que chegaria ao pódio também vai para revisão
  const veterana = await veteran('veterana');
  const known = await playRanked(veterana, 'campaign', (seed) => idle({ mode: 'campaign', seed }));
  assert.deepEqual([known.res.json.status, known.res.json.position], ['review', null]);
  assert.deepEqual(JSON.parse(row(known.run.id).flags).soft, ['entrando no top 3']);
  // e fora do pódio entra direto, mesmo no top 10
  await podium('campaign');
  const fourth = await playRanked(veterana, 'campaign', (seed) => idle({ mode: 'campaign', seed }));
  assert.deepEqual([fourth.res.json.status, fourth.res.json.position], ['accepted', 4]);
});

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
