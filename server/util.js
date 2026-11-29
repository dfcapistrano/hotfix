import { createHmac, timingSafeEqual, randomBytes } from 'node:crypto';

const env = process.env;
export const PORT = Number(env.PORT) || 5173;
export const PROD = env.NODE_ENV === 'production';
export const PUBLIC_URL = (env.PUBLIC_URL || `http://localhost:${PORT}`).replace(/\/$/, '');
const SECURE = PUBLIC_URL.startsWith('https://');

let secret = env.SESSION_SECRET;
if (!secret) {
  if (PROD) throw new Error('Defina SESSION_SECRET em produção.');
  secret = randomBytes(32).toString('hex');
  console.warn('SESSION_SECRET ausente: usando um segredo temporário; os logins caem quando o servidor reinicia.');
}

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const mac = (body) => createHmac('sha256', secret).update(body).digest('base64url');

// Valor assinado com validade, para cookies de sessão e do fluxo OAuth.
export function sign(payload, maxAgeSec) {
  const body = Buffer.from(JSON.stringify({ ...payload, exp: Date.now() + maxAgeSec * 1000 })).toString('base64url');
  return `${body}.${mac(body)}`;
}
export function unsign(token) {
  if (typeof token !== 'string') return null;
  const [body, sig] = token.split('.');
  if (!body || !sig) return null;
  const a = Buffer.from(sig);
  const b = Buffer.from(mac(body));
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString());
    return payload.exp > Date.now() ? payload : null;
  } catch {
    return null;
  }
}

export function cookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}
export function setCookie(res, name, value, maxAgeSec) {
  res.appendHeader('Set-Cookie', `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${SECURE ? '; Secure' : ''}`);
}

export function json(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}
export function redirect(res, url) {
  res.writeHead(302, { Location: url, 'Cache-Control': 'no-store' });
  res.end();
}

export async function readJson(req, limit = 1_500_000) {
  if (!/^application\/json/i.test(req.headers['content-type'] || '')) throw new HttpError(415, 'envie JSON');
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new HttpError(413, 'corpo grande demais');
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString() || '{}');
  } catch {
    throw new HttpError(400, 'JSON inválido');
  }
}
