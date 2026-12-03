// Login pelo GitHub: OAuth app, fluxo web com PKCE e cliente confidencial.
// Não pedimos escopo nenhum: sem escopo o token só lê o perfil público, que é
// o que basta para GET /user (id, @ e nome). O token não é guardado: serve
// uma vez, para essa leitura. A API do GitHub não cobra por chamada.

import { createHash, randomBytes } from 'node:crypto';
import { db } from './db.js';
import { HttpError, PROD, PUBLIC_URL, cookies, json, readJson, redirect, setCookie, sign, unsign } from './util.js';

const CLIENT_ID = process.env.GITHUB_CLIENT_ID;
const CLIENT_SECRET = process.env.GITHUB_CLIENT_SECRET;
const REDIRECT_URI = `${PUBLIC_URL}/api/auth/github/callback`;
const SESSION_DAYS = 30;
// Formato do @ no GitHub: letras, números e hífen, até 39 caracteres.
const GITHUB_LOGIN = /^[A-Za-z0-9-]{1,39}$/;
// O login de teste aceita também "_", para nomes como "jogador_1".
const DEV_LOGIN = /^[A-Za-z0-9_-]{1,39}$/;

// 'github' = login real; 'dev' = login de teste, só fora de produção e pedido
// por HOTFIX_DEV_LOGIN=1; 'off' = sem login (o jogo segue com ranking local).
export const loginMode = CLIENT_ID && CLIENT_SECRET ? 'github' : !PROD && process.env.HOTFIX_DEV_LOGIN === '1' ? 'dev' : 'off';

// O cookie é assinado e não fica guardado no servidor; o que o servidor
// guarda é a geração das sessões de cada conta (users.session_gen). Cookie de
// geração antiga não vale mais: é assim que sair encerra as sessões de verdade,
// e não só apaga o cookie deste navegador. Cookie sem geração (de antes dela
// existir) é recusado: aceitá-lo como geração 0 deixaria um cookie antigo
// vazado valendo até o dono sair, e o preço é entrar de novo uma vez.
export function currentUser(req) {
  const session = unsign('session', cookies(req).hotfix_session);
  if (!Number.isInteger(session?.uid) || !Number.isInteger(session.gen)) return null;
  const user = db.userById(session.uid);
  return user && session.gen === user.session_gen ? user : null;
}

function openSession(res, user) {
  const age = SESSION_DAYS * 86400;
  setCookie(res, 'hotfix_session', sign('session', { uid: user.id, gen: user.session_gen }, age), age);
}

export function startLogin(req, res) {
  if (loginMode !== 'github') throw new HttpError(404, 'login pelo GitHub não configurado');
  const state = randomBytes(16).toString('base64url');
  const verifier = randomBytes(48).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  setCookie(res, 'hotfix_oauth', sign('oauth', { state, verifier }, 600), 600);
  const params = new URLSearchParams({ client_id: CLIENT_ID, redirect_uri: REDIRECT_URI, state, code_challenge: challenge, code_challenge_method: 'S256' });
  redirect(res, `https://github.com/login/oauth/authorize?${params}`);
}

export async function finishLogin(req, res, query) {
  if (loginMode !== 'github') throw new HttpError(404, 'login pelo GitHub não configurado');
  const saved = unsign('oauth', cookies(req).hotfix_oauth);
  // Sem o state deste navegador o pedido não é a volta do GitHub: o fluxo em
  // andamento fica intacto, cookie incluído. Senão um link de terceiro para
  // esta rota (com ?error=access_denied, por exemplo) cancelaria o login de
  // quem está no meio dele, e a volta verdadeira do GitHub daria erro.
  if (!saved || query.get('state') !== saved.state) return redirect(res, '/?login=erro');
  setCookie(res, 'hotfix_oauth', '', 0);
  // Quem clicou em "Cancel" na tela do GitHub volta ao menu sem aviso de erro.
  if (query.get('error') === 'access_denied') return redirect(res, '/');
  const code = query.get('code');
  if (!code) return redirect(res, '/?login=erro');
  try {
    const tokenRes = await fetch('https://github.com/login/oauth/access_token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: new URLSearchParams({ client_id: CLIENT_ID, client_secret: CLIENT_SECRET, code, redirect_uri: REDIRECT_URI, code_verifier: saved.verifier }),
      signal: AbortSignal.timeout(10000),
    });
    if (!tokenRes.ok) throw new Error(`token: HTTP ${tokenRes.status}`);
    // Código vencido ou já usado também volta com 200, mas com "error" no lugar do token.
    const granted = await tokenRes.json();
    if (typeof granted.access_token !== 'string') throw new Error(`token: ${granted.error || 'resposta sem token'}`);
    const meRes = await fetch('https://api.github.com/user', {
      headers: {
        Authorization: `Bearer ${granted.access_token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        // A API do GitHub recusa pedido sem User-Agent.
        'User-Agent': 'hotfix',
      },
      signal: AbortSignal.timeout(10000),
    });
    if (!meRes.ok) throw new Error(`user: HTTP ${meRes.status}`);
    const me = await meRes.json();
    if (!Number.isInteger(me?.id) || !GITHUB_LOGIN.test(me.login || '')) throw new Error('user: resposta sem id ou @');
    const name = typeof me.name === 'string' && me.name.trim() ? me.name.trim().slice(0, 80) : me.login;
    // O id do GitHub não muda quando a pessoa troca de @; o @ e o nome são atualizados a cada login.
    openSession(res, db.upsertUser({ externalId: `github:${me.id}`, handle: me.login, name }));
    redirect(res, '/');
  } catch (err) {
    console.error('login pelo GitHub falhou:', err.message);
    redirect(res, '/?login=erro');
  }
}

export async function devLogin(req, res) {
  if (loginMode !== 'dev') throw new HttpError(404, 'login de teste desligado');
  const body = await readJson(req, 1000);
  const handle = DEV_LOGIN.test(body.handle || '') ? body.handle : 'teste';
  const user = db.upsertUser({ externalId: `dev:${handle.toLowerCase()}`, handle, name: handle });
  openSession(res, user);
  json(res, 200, { user: { handle: user.handle, name: user.name } });
}

// Sair encerra as sessões da conta em todos os aparelhos. Só apagar o cookie
// deixava uma cópia dele (de um computador compartilhado, por exemplo)
// valendo pelos 30 dias inteiros.
export function logout(req, res) {
  const user = currentUser(req);
  if (user) db.endSessions(user.id);
  setCookie(res, 'hotfix_session', '', 0);
  json(res, 200, { ok: true });
}
