// Cookies assinados e leitura do corpo dos pedidos.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { Readable } from 'node:stream';

// util.js lê o ambiente ao carregar: o segredo tem de estar lá antes.
const SECRET = 'segredo-de-teste';
process.env.SESSION_SECRET = SECRET;
delete process.env.NODE_ENV;
delete process.env.PUBLIC_URL;
const { HttpError, cookies, readJson, setCookie, sign, unsign } = await import('../server/util.js');

// Um valor assinado à mão, como o servidor assinaria.
function forge(payload, secret = SECRET) {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${body}.${createHmac('sha256', secret).update(body).digest('base64url')}`;
}
const later = () => Date.now() + 60000;

test('valor assinado volta inteiro', () => {
  const payload = unsign('session', sign('session', { uid: 7 }, 60));
  assert.equal(payload.uid, 7);
  assert.equal(payload.typ, 'session');
  assert.ok(payload.exp > Date.now());
});

test('assinatura errada, valor mexido ou lixo não valem', () => {
  const token = sign('session', { uid: 7 }, 60);
  const [body, sig] = token.split('.');
  const other = Buffer.from(JSON.stringify({ uid: 8, typ: 'session', exp: later() })).toString('base64url');
  assert.equal(unsign('session', `${other}.${sig}`), null);
  assert.equal(unsign('session', `${body}.${sig.slice(0, -1)}x`), null);
  assert.equal(unsign('session', forge({ uid: 7, typ: 'session', exp: later() }, 'outro-segredo')), null);
  for (const junk of [undefined, null, 7, '', 'abc', '.', 'a.b.c', `${body}.`]) assert.equal(unsign('session', junk), null);
  // assinado de verdade, mas o conteúdo não é um objeto
  const nul = Buffer.from('null').toString('base64url');
  assert.equal(unsign('session', `${nul}.${createHmac('sha256', SECRET).update(nul).digest('base64url')}`), null);
});

test('valor vencido não vale', () => {
  assert.equal(unsign('session', sign('session', { uid: 7 }, -1)), null);
  assert.equal(unsign('session', forge({ uid: 7, typ: 'session' })), null); // sem validade
});

test('um cookie não vale no lugar de outro', () => {
  assert.equal(unsign('session', sign('oauth', { uid: 7 }, 60)), null);
  assert.equal(unsign('oauth', sign('session', { state: 'x' }, 60)), null);
  assert.ok(unsign('oauth', sign('oauth', { state: 'x' }, 60)));
});

test('sessão de antes do campo typ ainda vale; OAuth sem typ não', () => {
  const legacy = forge({ uid: 7, exp: later() });
  assert.equal(unsign('session', legacy).uid, 7);
  assert.equal(unsign('oauth', legacy), null);
});

test('leitura dos cookies do pedido', () => {
  assert.deepEqual(cookies({ headers: {} }), {});
  assert.deepEqual(cookies({ headers: { cookie: 'a=1; b = x=y ;sem_valor' } }), { a: '1', b: 'x=y' });
});

test('cookie sai HttpOnly e SameSite=Lax; Secure só com endereço https', () => {
  const set = [];
  setCookie({ appendHeader: (name, value) => set.push([name, value]) }, 'hotfix_session', 'abc', 60);
  assert.deepEqual(set, [['Set-Cookie', 'hotfix_session=abc; Path=/; HttpOnly; SameSite=Lax; Max-Age=60']]);
});

// Um pedido de mentira: os cabeçalhos e o corpo em pedaços.
function request(body, type = 'application/json') {
  const req = Readable.from(body === undefined ? [] : [Buffer.from(body)]);
  req.headers = type ? { 'content-type': type } : {};
  return req;
}
const rejects = (promise, status) => assert.rejects(promise, (err) => err instanceof HttpError && err.status === status);

test('corpo JSON: só objeto', async () => {
  assert.deepEqual(await readJson(request('{"mode":"daily"}')), { mode: 'daily' });
  assert.deepEqual(await readJson(request('{"a":1}', 'application/json; charset=utf-8')), { a: 1 });
  assert.deepEqual(await readJson(request(undefined)), {}); // corpo vazio
  for (const body of ['null', '[]', '[1,2]', '7', '"texto"', 'true', '{quebrado']) await rejects(readJson(request(body)), 400);
});

test('corpo JSON: tipo errado e tamanho', async () => {
  await rejects(readJson(request('{}', 'text/plain')), 415);
  await rejects(readJson(request('{}', null)), 415);
  await rejects(readJson(request(JSON.stringify({ x: 'a'.repeat(200) })), 100), 413);
  assert.ok(await readJson(request(JSON.stringify({ x: 'a'.repeat(50) })), 100));
  // o tamanho declarado acima do teto já é recusado, antes de ler qualquer byte
  const declared = request('{}');
  declared.headers['content-length'] = '101';
  await rejects(readJson(declared, 100), 413);
});

test('corpo JSON em pedaços de 1 byte chega inteiro', async () => {
  const text = JSON.stringify({ log: Array.from({ length: 3000 }, (_, i) => [i, 'é']) });
  const req = Readable.from([...Buffer.from(text)].map((b) => Buffer.from([b])));
  req.headers = { 'content-type': 'application/json' };
  assert.equal((await readJson(req)).log.length, 3000);
});

test('corpo interrompido no meio é pedido inválido, não erro interno', async () => {
  const req = new Readable({ read() {} });
  req.headers = { 'content-type': 'application/json' };
  req.push('{"a":');
  setImmediate(() => req.destroy(new Error('aborted')));
  await rejects(readJson(req), 400);
});
