// Login pelo GitHub, com o GitHub de mentira: o fetch global é trocado por
// um que responde como a API deles. Roda no próprio processo, com banco
// temporário e as chaves de um app de teste.

import { after, beforeEach, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// auth.js, util.js e db.js leem o ambiente ao carregar.
const dir = mkdtempSync(join(tmpdir(), 'hotfix-auth-'));
Object.assign(process.env, {
  DB_PATH: join(dir, 'teste.db'),
  SESSION_SECRET: 'segredo-de-teste',
  PUBLIC_URL: 'https://hotfix.test',
  GITHUB_CLIENT_ID: 'cliente-de-teste',
  GITHUB_CLIENT_SECRET: 'segredo-do-app',
});
delete process.env.NODE_ENV;
delete process.env.HOTFIX_DEV_LOGIN;
const { currentUser, devLogin, finishLogin, loginMode, startLogin } = await import('../server/auth.js');
const { sign, unsign } = await import('../server/util.js');
const { db } = await import('../server/db.js');
after(() => rmSync(dir, { recursive: true, force: true }));

// Falhas de login vão para o console.error de propósito; aqui não poluem a saída.
mock.method(console, 'error', () => {});

// Resposta de mentira: guarda status, Location e os cookies gravados.
function response() {
  const res = { status: 0, location: null, cookies: {}, body: null };
  res.appendHeader = (name, value) => {
    assert.equal(name, 'Set-Cookie');
    const [pair] = value.split(';');
    const i = pair.indexOf('=');
    res.cookies[pair.slice(0, i)] = { value: pair.slice(i + 1), raw: value };
  };
  res.writeHead = (status, headers) => {
    res.status = status;
    res.location = headers.Location ?? null;
  };
  res.end = (body) => (res.body = body ?? null);
  return res;
}
const request = (cookies = {}) => ({ headers: { cookie: Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join('; ') } });

// O GitHub de mentira. `user` e `token` dizem o que cada rota devolve.
let calls;
let github;
beforeEach(() => {
  calls = [];
  github = {
    token: () => ({ status: 200, body: { access_token: 'gho_teste', token_type: 'bearer', scope: '' } }),
    user: () => ({ status: 200, body: { id: 583231, login: 'octocat', name: 'Mona Lisa' } }),
  };
  mock.method(globalThis, 'fetch', async (url, init = {}) => {
    calls.push({ url: String(url), init });
    const route = String(url) === 'https://github.com/login/oauth/access_token' ? github.token : String(url) === 'https://api.github.com/user' ? github.user : null;
    if (!route) throw new Error(`endereço inesperado: ${url}`);
    const { status, body } = route(init);
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  });
});

// Começa o login e devolve o que o navegador levaria de volta ao callback.
function begin() {
  const res = response();
  startLogin(request(), res);
  const url = new URL(res.location);
  return { res, url, state: url.searchParams.get('state'), cookie: res.cookies.hotfix_oauth.value };
}
async function callback(query, cookies) {
  const res = response();
  await finishLogin(request(cookies), res, new URLSearchParams(query));
  return res;
}
async function login() {
  const { state, cookie } = begin();
  return callback({ code: 'codigo', state }, { hotfix_oauth: cookie });
}

test('com as chaves do app, o login é pelo GitHub e o de teste fica desligado', async () => {
  assert.equal(loginMode, 'github');
  await assert.rejects(devLogin({ headers: { 'content-type': 'application/json' } }, response()), { status: 404 });
});

test('o começo do login manda ao GitHub com PKCE e sem escopo', () => {
  const { res, url, state, cookie } = begin();
  assert.equal(res.status, 302);
  assert.equal(url.origin + url.pathname, 'https://github.com/login/oauth/authorize');
  assert.equal(url.searchParams.get('client_id'), 'cliente-de-teste');
  assert.equal(url.searchParams.get('redirect_uri'), 'https://hotfix.test/api/auth/github/callback');
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(url.searchParams.get('scope'), null);
  assert.ok(!res.location.includes('segredo-do-app'));
  // o cookie guarda state e verifier, assinados, por 10 minutos
  const saved = unsign('oauth', cookie);
  assert.equal(saved.state, state);
  assert.equal(url.searchParams.get('code_challenge'), createHash('sha256').update(saved.verifier).digest('base64url'));
  assert.match(res.cookies.hotfix_oauth.raw, /HttpOnly; SameSite=Lax; Max-Age=600; Secure$/);
  // cada começo de login sorteia state e verifier novos
  assert.notEqual(begin().state, state);
});

test('login completo: troca o código, lê o perfil e abre a sessão', async () => {
  const { state, cookie } = begin();
  const verifier = unsign('oauth', cookie).verifier;
  const res = await callback({ code: 'codigo', state }, { hotfix_oauth: cookie });
  assert.deepEqual([res.status, res.location], [302, '/']);

  const [token, user] = calls;
  assert.equal(token.init.method, 'POST');
  assert.equal(token.init.headers.Accept, 'application/json');
  const sent = Object.fromEntries(token.init.body);
  assert.deepEqual(sent, { client_id: 'cliente-de-teste', client_secret: 'segredo-do-app', code: 'codigo', redirect_uri: 'https://hotfix.test/api/auth/github/callback', code_verifier: verifier });
  assert.equal(user.init.headers.Authorization, 'Bearer gho_teste');
  assert.ok(user.init.headers['User-Agent']);
  assert.equal(calls.length, 2);

  // o cookie do fluxo é apagado e o de sessão aponta para a conta do GitHub
  assert.match(res.cookies.hotfix_oauth.raw, /Max-Age=0/);
  const me = currentUser(request({ hotfix_session: res.cookies.hotfix_session.value }));
  assert.deepEqual({ handle: me.handle, name: me.name }, { handle: 'octocat', name: 'Mona Lisa' });
  // o token do GitHub não vai para o cookie
  assert.ok(!Buffer.from(res.cookies.hotfix_session.value.split('.')[0], 'base64url').toString().includes('gho_'));
});

test('trocar de @ no GitHub mantém a mesma conta no jogo', async () => {
  const first = currentUser(request({ hotfix_session: (await login()).cookies.hotfix_session.value }));
  github.user = () => ({ status: 200, body: { id: 583231, login: 'octocat-novo', name: null } });
  const second = currentUser(request({ hotfix_session: (await login()).cookies.hotfix_session.value }));
  assert.equal(second.id, first.id);
  assert.equal(second.handle, 'octocat-novo');
  assert.equal(second.name, 'octocat-novo'); // sem nome no perfil, vale o @
});

test('nome do perfil é aparado e cortado em 80 caracteres', async () => {
  github.user = () => ({ status: 200, body: { id: 77, login: 'longo', name: `  ${'a'.repeat(200)}  ` } });
  const me = currentUser(request({ hotfix_session: (await login()).cookies.hotfix_session.value }));
  assert.equal(me.name, 'a'.repeat(80));
});

test('state diferente, sem cookie ou sem código: volta com erro e nem chama o GitHub', async () => {
  const { state, cookie } = begin();
  for (const [query, cookies] of [
    [{ code: 'codigo', state: 'outro' }, { hotfix_oauth: cookie }],
    [{ code: 'codigo', state }, {}],
    [{ state }, { hotfix_oauth: cookie }],
    [{ code: 'codigo', state }, { hotfix_oauth: sign('session', unsign('oauth', cookie), 600) }], // cookie de outro tipo
    [{ code: 'codigo', state }, { hotfix_oauth: sign('oauth', unsign('oauth', cookie), -1) }], // vencido
  ]) {
    const res = await callback(query, cookies);
    assert.deepEqual([res.status, res.location], [302, '/?login=erro'], JSON.stringify(query));
    assert.equal(res.cookies.hotfix_session, undefined);
  }
  assert.equal(calls.length, 0);
});

test('quem cancela no GitHub volta ao menu sem aviso de erro', async () => {
  const { state, cookie } = begin();
  const res = await callback({ error: 'access_denied', state }, { hotfix_oauth: cookie });
  assert.equal(res.location, '/');
  assert.match(res.cookies.hotfix_oauth.raw, /Max-Age=0/);
  assert.equal(res.cookies.hotfix_session, undefined);
  assert.equal(calls.length, 0);
});

test('pedido de terceiro ao callback não cancela o login em andamento', async () => {
  const { state, cookie } = begin();
  // Um link para o callback sem o state certo, aberto no meio do fluxo.
  for (const query of [{ error: 'access_denied' }, { error: 'access_denied', state: 'outro' }, { code: 'roubado', state: 'outro' }, {}]) {
    const res = await callback(query, { hotfix_oauth: cookie });
    assert.equal(res.location, '/?login=erro', JSON.stringify(query));
    assert.equal(res.cookies.hotfix_oauth, undefined, `apagou o cookie do fluxo: ${JSON.stringify(query)}`);
    assert.equal(res.cookies.hotfix_session, undefined);
  }
  assert.equal(calls.length, 0);
  // A volta verdadeira do GitHub, depois, ainda entra.
  const res = await callback({ code: 'codigo', state }, { hotfix_oauth: cookie });
  assert.equal(res.location, '/');
  assert.ok(currentUser(request({ hotfix_session: res.cookies.hotfix_session.value })));
});

test('falha do lado do GitHub não abre sessão', async () => {
  const cases = {
    'código vencido (200 com erro)': () => (github.token = () => ({ status: 200, body: { error: 'bad_verification_code' } })),
    'token fora do ar': () => (github.token = () => ({ status: 503, body: {} })),
    'perfil recusado': () => (github.user = () => ({ status: 401, body: { message: 'Bad credentials' } })),
    'perfil sem id': () => (github.user = () => ({ status: 200, body: { login: 'octocat' } })),
    '@ fora do formato': () => (github.user = () => ({ status: 200, body: { id: 1, login: '<script>' } })),
  };
  for (const [name, setup] of Object.entries(cases)) {
    github.token = () => ({ status: 200, body: { access_token: 'gho_teste' } });
    github.user = () => ({ status: 200, body: { id: 583231, login: 'octocat', name: 'Mona' } });
    setup();
    const res = await login();
    assert.equal(res.location, '/?login=erro', name);
    assert.equal(res.cookies.hotfix_session, undefined, name);
  }
  // rede caída
  globalThis.fetch.mock.mockImplementation(async () => {
    throw new TypeError('fetch failed');
  });
  assert.equal((await login()).location, '/?login=erro');
});

test('a conta do GitHub não se confunde com a do login de teste', () => {
  // o login de teste grava "dev:<nome>"; o GitHub grava "github:<id>"
  const dev = db.upsertUser({ externalId: 'dev:octocat', handle: 'octocat', name: 'octocat' });
  const gh = db.upsertUser({ externalId: 'github:583231', handle: 'octocat', name: 'Mona Lisa' });
  assert.notEqual(dev.id, gh.id);
});
