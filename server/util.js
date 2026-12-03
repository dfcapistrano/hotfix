import { createHmac, timingSafeEqual, randomBytes } from 'node:crypto';

const env = process.env;
export const PORT = Number(env.PORT) || 5173;
export const PROD = env.NODE_ENV === 'production';
export const PUBLIC_URL = (env.PUBLIC_URL || `http://localhost:${PORT}`).replace(/\/$/, '');
const SECURE = PUBLIC_URL.startsWith('https://');
// Quantas partidas (as mais novas) ficam com o log de teclas guardado; 0 guarda todos.
const keep = Number(env.LOG_KEEP ?? 20000);
export const LOG_KEEP = Number.isInteger(keep) && keep >= 0 ? keep : 20000;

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

// Valor assinado com validade, para cookies de sessão e do fluxo OAuth. `typ`
// diz para que o valor serve ('session', 'oauth'): os dois saem do mesmo
// segredo, e um não pode ser aceito no lugar do outro.
export function sign(typ, payload, maxAgeSec) {
  const body = Buffer.from(JSON.stringify({ ...payload, typ, exp: Date.now() + maxAgeSec * 1000 })).toString('base64url');
  return `${body}.${mac(body)}`;
}
export function unsign(typ, token) {
  if (typeof token !== 'string') return null;
  const [body, sig] = token.split('.');
  if (!body || !sig) return null;
  const a = Buffer.from(sig);
  const b = Buffer.from(mac(body));
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString());
    if (!payload || typeof payload !== 'object') return null;
    // Sessão aberta antes de existir `typ` vale até expirar (no máximo 30
    // dias depois desta mudança); a partir daí este desvio pode sair.
    const legacy = typ === 'session' && payload.typ === undefined;
    return (payload.typ === typ || legacy) && payload.exp > Date.now() ? payload : null;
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
  // O tamanho declarado só serve para recusar cedo: reservar memória por ele
  // deixaria quem declara 1,5 MB e não manda nada segurar 1,5 MB de graça.
  if (Number(req.headers['content-length']) > limit) throw new HttpError(413, 'corpo grande demais');
  // Os pedaços são copiados para um buffer só, que dobra quando enche: a
  // memória acompanha os bytes recebidos. Guardar cada pedaço custava um
  // objeto por pedaço, e um corpo mandado de 1 em 1 byte ocupava muitas vezes
  // o próprio tamanho.
  let buf = Buffer.allocUnsafe(Math.min(limit, 16384));
  let size = 0;
  try {
    for await (const chunk of req) {
      if (size + chunk.length > limit) throw new HttpError(413, 'corpo grande demais');
      if (size + chunk.length > buf.length) {
        const next = Buffer.allocUnsafe(Math.min(limit, Math.max(buf.length * 2, size + chunk.length)));
        buf.copy(next, 0, 0, size);
        buf = next;
      }
      chunk.copy(buf, size);
      size += chunk.length;
    }
  } catch (err) {
    // Conexão que caiu ou estourou o prazo no meio do corpo: é o pedido que
    // está incompleto, não um erro do servidor para ir ao log.
    if (err instanceof HttpError) throw err;
    throw new HttpError(400, 'pedido interrompido');
  }
  let data;
  try {
    data = JSON.parse(buf.toString('utf8', 0, size) || '{}');
  } catch {
    throw new HttpError(400, 'JSON inválido');
  }
  // Toda rota espera um objeto: null, número ou lista viravam erro interno.
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new HttpError(400, 'JSON inválido');
  return data;
}
