// Login pelo X: OAuth 2.0 Authorization Code com PKCE, cliente confidencial.
// Pedimos só tweet.read e users.read (o mínimo para GET /2/users/me) e não
// guardamos o token de acesso: ele serve uma vez, para ler id, @ e nome.

import { createHash, randomBytes } from 'node:crypto';
import { db } from './db.js';
import { HttpError, PROD, PUBLIC_URL, cookies, json, readJson, redirect, setCookie, sign, unsign } from './util.js';

const CLIENT_ID = process.env.X_CLIENT_ID;
const CLIENT_SECRET = process.env.X_CLIENT_SECRET;
const REDIRECT_URI = `${PUBLIC_URL}/api/auth/x/callback`;
const SESSION_DAYS = 30;

// 'x' = login real; 'dev' = login de teste, só fora de produção e pedido por
// HOTFIX_DEV_LOGIN=1; 'off' = sem login (o jogo segue com ranking local).
export const loginMode = CLIENT_ID && CLIENT_SECRET ? 'x' : !PROD && process.env.HOTFIX_DEV_LOGIN === '1' ? 'dev' : 'off';

export function currentUser(req) {
  const session = unsign('session', cookies(req).hotfix_session);
  return Number.isInteger(session?.uid) ? db.userById(session.uid) : null;
}

function openSession(res, user) {
  const age = SESSION_DAYS * 86400;
  setCookie(res, 'hotfix_session', sign('session', { uid: user.id }, age), age);
}

export function startLogin(req, res) {
  if (loginMode !== 'x') throw new HttpError(404, 'login pelo X não configurado');
  const state = randomBytes(16).toString('base64url');
  const verifier = randomBytes(48).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  setCookie(res, 'hotfix_oauth', sign('oauth', { state, verifier }, 600), 600);
  const params = { response_type: 'code', client_id: CLIENT_ID, redirect_uri: REDIRECT_URI, scope: 'tweet.read users.read', state, code_challenge: challenge, code_challenge_method: 'S256' };
  const query = Object.entries(params).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
  redirect(res, `https://x.com/i/oauth2/authorize?${query}`);
}

export async function finishLogin(req, res, query) {
  if (loginMode !== 'x') throw new HttpError(404, 'login pelo X não configurado');
  const saved = unsign('oauth', cookies(req).hotfix_oauth);
  setCookie(res, 'hotfix_oauth', '', 0);
  const code = query.get('code');
  if (!saved || !code || query.get('state') !== saved.state) return redirect(res, '/?login=erro');
  try {
    const tokenRes = await fetch('https://api.x.com/2/oauth2/token', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Authorization: `Basic ${Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString('base64')}`,
      },
      body: new URLSearchParams({ code, grant_type: 'authorization_code', redirect_uri: REDIRECT_URI, code_verifier: saved.verifier }),
      signal: AbortSignal.timeout(10000),
    });
    if (!tokenRes.ok) throw new Error(`token: HTTP ${tokenRes.status}`);
    const { access_token: token } = await tokenRes.json();
    const meRes = await fetch('https://api.x.com/2/users/me', { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10000) });
    if (!meRes.ok) throw new Error(`users/me: HTTP ${meRes.status}`);
    const { data } = await meRes.json();
    if (!data?.id || !data?.username) throw new Error('users/me: resposta sem id');
    openSession(res, db.upsertUser({ xId: String(data.id), handle: data.username, name: data.name || data.username }));
    redirect(res, '/');
  } catch (err) {
    console.error('login pelo X falhou:', err.message);
    redirect(res, '/?login=erro');
  }
}

export async function devLogin(req, res) {
  if (loginMode !== 'dev') throw new HttpError(404, 'login de teste desligado');
  const body = await readJson(req);
  const handle = /^[A-Za-z0-9_]{1,15}$/.test(body.handle || '') ? body.handle : 'teste';
  const user = db.upsertUser({ xId: `dev:${handle.toLowerCase()}`, handle, name: handle });
  openSession(res, user);
  json(res, 200, { user: { handle: user.handle, name: user.name } });
}

export function logout(req, res) {
  setCookie(res, 'hotfix_session', '', 0);
  json(res, 200, { ok: true });
}
