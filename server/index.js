// Servidor do Hotfix: entrega os arquivos do jogo e a API do ranking global.
// Sem dependências; precisa de Node 22.13 ou mais novo (node:sqlite).
//   node --env-file-if-exists=.env server/index.js

import { createServer } from 'node:http';
import { readFile, readdir } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { currentUser, devLogin, finishLogin, loginMode, logout, startLogin } from './auth.js';
import { checkpointRun, daily, issueRun, leaderboard, submitRun } from './runs.js';
import { db } from './db.js';
import { HttpError, LOG_KEEP, PORT, PUBLIC_URL, json } from './util.js';

const ROOT = resolve(fileURLToPath(import.meta.url), '../..');
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png' };
// frame-ancestors: o jogo não abre dentro de página de terceiros.
const CSP = "default-src 'self'; style-src 'self' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

// Só o que o navegador precisa é público. Nada de server/, .env ou data/.
const PUBLIC = new Map([
  ['/', 'index.html'],
  ['/index.html', 'index.html'],
  ['/styles.css', 'styles.css'],
  // Os ícones ficam no mesmo caminho do arquivo: o index.html aponta para eles com caminho relativo, que também vale no modo estático.
  ['/brand/favicon.svg', 'brand/favicon.svg'],
  ['/brand/favicon.png', 'brand/favicon.png'],
  ['/brand/apple-touch-icon.png', 'brand/apple-touch-icon.png'],
]);
for (const file of await readdir(join(ROOT, 'src'))) if (file.endsWith('.js')) PUBLIC.set(`/src/${file}`, join('src', file));

async function serveFile(res, path) {
  const file = PUBLIC.get(path);
  if (!file) throw new HttpError(404, 'não encontrado');
  const body = await readFile(join(ROOT, file));
  res.writeHead(200, {
    'Content-Type': MIME[extname(file)],
    'Cache-Control': 'no-cache',
    'Content-Security-Policy': CSP,
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
  });
  res.end(body);
}

// Pedidos que mudam estado só valem vindos do próprio site.
function checkOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return;
  let host;
  try {
    host = new URL(origin).host;
  } catch {
    host = null;
  }
  if (host !== req.headers.host && origin !== PUBLIC_URL) throw new HttpError(403, 'origem não permitida');
}

async function route(req, res) {
  // Um caminho como "//" não forma URL: é pedido inválido, não erro interno.
  const url = URL.parse(req.url, 'http://localhost');
  if (!url) throw new HttpError(400, 'pedido inválido');
  const path = url.pathname;
  const is = (method, p) => req.method === method && path === p;

  if (!path.startsWith('/api/')) {
    if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'método não permitido');
    return serveFile(res, path);
  }
  if (req.method !== 'GET') checkOrigin(req);

  if (is('GET', '/api/me')) {
    const user = currentUser(req);
    return json(res, 200, { user: user && { handle: user.handle, name: user.name }, login: loginMode });
  }
  if (is('GET', '/api/auth/github/login')) return startLogin(req, res);
  if (is('GET', '/api/auth/github/callback')) return finishLogin(req, res, url.searchParams);
  if (is('POST', '/api/auth/dev')) return devLogin(req, res);
  if (is('POST', '/api/auth/logout')) return logout(req, res);
  if (is('GET', '/api/leaderboard')) return leaderboard(req, res, url.searchParams);
  if (is('GET', '/api/daily')) return daily(req, res);
  if (is('POST', '/api/runs')) return issueRun(req, res);
  const submit = req.method === 'POST' && path.match(/^\/api\/runs\/([0-9a-f-]{36})$/);
  if (submit) return submitRun(req, res, submit[1]);
  const checkpoint = req.method === 'POST' && path.match(/^\/api\/runs\/([0-9a-f-]{36})\/checkpoint$/);
  if (checkpoint) return checkpointRun(req, res, checkpoint[1]);
  throw new HttpError(404, 'não encontrado');
}

// Pedido respondido antes de o corpo chegar inteiro (sem login, partida que
// não existe, corpo grande demais): o Node continuaria lendo e descartando o
// resto, e a conexão ficava presa até o prazo de 30 s. Mandando corpos devagar
// sem login, um só cliente segurava assim todas as vagas de maxConnections.
// Agora a conexão fecha logo depois da resposta. A folga deixa o Caddy ler a
// resposta antes do fechamento, que sem ela pode chegar como erro de conexão.
const UNREAD_BODY_GRACE_MS = 1000;
function dropUnreadBody(req) {
  if (req.complete) return;
  setTimeout(() => {
    if (!req.complete) req.socket.destroy();
  }, UNREAD_BODY_GRACE_MS).unref();
}

const server = createServer((req, res) => {
  res.on('finish', () => dropUnreadBody(req));
  route(req, res).catch((err) => {
    if (!(err instanceof HttpError)) console.error(err);
    if (res.headersSent) return res.end();
    json(res, err instanceof HttpError ? err.status : 500, { error: err instanceof HttpError ? err.message : 'erro interno' });
  });
});
// Pedido que não chega inteiro em 30 s é cortado. O padrão do Node é 300 s, e
// um corpo mandado devagar ficava esse tempo todo ocupando memória. O maior
// envio de verdade (o log de uma partida de uma hora) cabe nisso com folga
// mesmo numa conexão lenta.
server.headersTimeout = 10_000;
server.requestTimeout = 30_000;
// Teto de conexões abertas ao mesmo tempo: segunda camada para os limites por
// conta, contra muitas contas segurando corpos parados juntas. O Caddy fala
// com o Node por um punhado de conexões reaproveitadas; 512 só é atingido
// sob abuso. Uma conta segura no máximo 2 (readBody em runs.js), e quem não
// tem login, nenhuma depois da resposta (dropUnreadBody acima).
server.maxConnections = 512;
server.listen(PORT, () => {
  console.log(`Hotfix em ${PUBLIC_URL} (login: ${loginMode})`);
});

// Faxina do banco ao subir e de hora em hora (db.purge diz o que sai).
function sweep() {
  try {
    const { runs, logs } = db.purge({ keepLogs: LOG_KEEP });
    if (runs || logs) console.log(`Faxina: ${runs} partida(s) sem placar e ${logs} log(s) antigo(s) removidos.`);
  } catch (err) {
    console.error('A faxina do banco falhou:', err);
  }
}
sweep();
setInterval(sweep, 3600000).unref();
