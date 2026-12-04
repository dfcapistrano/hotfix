// Partidas do ranking global. O servidor entrega a seed, o jogador joga, e o
// cliente devolve só o log de teclas. O placar é o que o servidor calcular ao
// refazer a partida: o cliente nunca informa a própria pontuação.

import { createHash, randomInt, randomUUID } from 'node:crypto';
import { db } from './db.js';
import { currentUser } from './auth.js';
import { HttpError, json, readJson } from './util.js';
import { LIMITS, chainHash, judgeRun, tooFast } from './judge.js';
import { dayKey, msToReset, simMode } from '../src/daily.js';
import { SIM_VERSION, TICK_RATE } from '../src/sim.js';

const STATUS = { human: 'accepted', suspect: 'review', bot: 'rejected' };
const MODES = ['campaign', 'endless', 'daily'];
// O juiz não separa um script que imita o ritmo de gente em tempo real, nem a
// partida do desafio ensaiada antes (a seed do dia é a mesma em toda partida
// do dia, e qualquer conta logada a recebe ao começar uma). O que segura o
// topo do ranking contra isso é olho humano, em duas regras:
// - partida que levaria a conta ao pódio (as PODIUM primeiras posições) de
//   qualquer ranking vai para revisão, seja a conta nova ou antiga;
// - partida que a levaria às WATCHED_TOP primeiras, vinda de conta com menos
//   de NEW_ACCOUNT_RUNS partidas aceitas, também vai.
// Quem joga sempre só passa por aqui quando chega ao pódio, e conta criada
// para trapacear não chega ao topo sozinha.
const PODIUM = 3;
const WATCHED_TOP = 10;
const NEW_ACCOUNT_RUNS = 10;
// Pontos de controle: no máximo um a cada 3 s, e o bastante para uma hora de jogo.
const CHECKPOINT = { minGapMs: 3000, max: 600, maxEntries: 5000 };

// O relatório do navegador. No julgamento entram só o veredito e a marca de
// revisão, e só para agravar. Os sinais e as métricas ficam guardados para
// quem revisa e para a calibração; como vêm do cliente, passam por um filtro
// antes: texto curto e sem caractere de controle, número finito.
const VERDICTS = ['human', 'suspect', 'bot'];
const plain = (x) => x.replace(/[^\p{L}\p{N} ,.:()/-]/gu, '').slice(0, 80);
function clientReport(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const sinais = Array.isArray(raw.signals) ? raw.signals.slice(0, 20).filter((x) => typeof x === 'string').map(plain) : [];
  const metricas = {};
  if (raw.metrics && typeof raw.metrics === 'object') {
    for (const [key, value] of Object.entries(raw.metrics).slice(0, 30)) {
      if (!/^[A-Za-z]{1,30}$/.test(key)) continue;
      if (typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) metricas[key] = value;
      else if (typeof value === 'string') metricas[key] = plain(value);
    }
  }
  return { verdict: VERDICTS.includes(raw.verdict) ? raw.verdict : null, review: raw.review === true, sinais, metricas };
}

// A seed do dia não muda depois de sorteada: só o primeiro pedido vai ao banco.
let today = { day: null, seed: 0 };
function dailySeed(day) {
  if (today.day !== day) today = { day, seed: db.dailySeed(day, randomInt(0, 2 ** 32)) };
  return today.seed;
}

// O que é igual para todo mundo (as linhas do ranking, quantos jogaram hoje)
// fica uns segundos na memória. Estas rotas não pedem login: sem isto, cada
// visita ao menu ou ao ranking vira uma agregação no banco.
const CACHE_MS = 5000;
const cache = new Map();
function cached(key, load) {
  const now = Date.now();
  const hit = cache.get(key);
  if (hit && hit.until > now) return hit.value;
  for (const [k, v] of cache) if (v.until <= now) cache.delete(k);
  const value = load();
  cache.set(key, { value, until: now + CACHE_MS });
  return value;
}

// Posição de quem está logado, nas rotas de leitura. Contar quem está à
// frente agrupa todas as partidas aceitas do modo, e o SQLite roda na mesma
// thread que atende todo mundo: feito a cada pedido, o custo cresce com o
// banco e com quem repete o pedido. Os melhores placares saem do banco uma vez
// por janela do cache, para todo mundo, e a posição é procurada na lista em
// memória. Mesma conta de db.standing: empate não fica à frente.
function standing(userId, mode, day) {
  const board = cached(`bests:${mode}:${day}`, () => {
    const rows = db.bests(mode, day);
    return { best: new Map(rows.map((r) => [r.user_id, r.score])), scores: rows.map((r) => r.score).sort((a, b) => b - a) };
  });
  const score = board.best.get(userId);
  if (score === undefined) return null;
  // primeiro placar da lista (decrescente) que não passa o dele
  let lo = 0;
  let hi = board.scores.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (board.scores[mid] > score) lo = mid + 1;
    else hi = mid;
  }
  return { position: lo + 1, score };
}

function requireUser(req) {
  const user = currentUser(req);
  if (!user) throw new HttpError(401, 'entre com o GitHub para disputar o ranking global');
  return user;
}

// A partida da conta, ainda aberta. Vem antes de ler o corpo: sem isso
// qualquer id servia para mandar 1,5 MB, e o servidor guardava tudo antes de
// descobrir que a partida não existia.
function openRun(user, id) {
  const run = db.run(id);
  if (!run || run.user_id !== user.id) throw new HttpError(404, 'partida não encontrada');
  if (run.status !== 'issued') throw new HttpError(409, 'partida já encerrada');
  return run;
}

// Corpos sendo lidos por conta. O cliente oficial tem no máximo dois ao mesmo
// tempo (um ponto de controle e o envio final); mais que isso é alguém
// segurando conexões para encher a memória do servidor.
const READING_PER_USER = 2;
const reading = new Map();
async function readBody(req, user, limit) {
  const n = reading.get(user.id) || 0;
  if (n >= READING_PER_USER) throw new HttpError(429, 'há outro envio desta conta em andamento');
  reading.set(user.id, n + 1);
  try {
    return await readJson(req, limit);
  } finally {
    const left = reading.get(user.id) - 1;
    if (left > 0) reading.set(user.id, left);
    else reading.delete(user.id);
  }
}

// Teto do corpo do envio final: o maior log que cabe no tempo de relógio
// desde a emissão (o teto de teclas por duração de judge.js, com a folga de
// tooFast), a ENTRY_BYTES por entrada, mais o relatório do navegador. Como
// cada conta tem uma partida aberta por vez (emitir outra abandona a
// anterior), o que uma conta consegue pôr na memória depende do tempo que
// ela passou jogando.
const ENTRY_BYTES = 24; // [216000,"\u001b"], tem 18
const REPORT_BYTES = 32_000;
function submitLimit(run, now) {
  const seconds = ((now - run.issued_at) / 1000) * 1.05 + 5;
  const entries = Math.min(LIMITS.maxLog, LIMITS.keysBase + seconds * LIMITS.keysPerSecond);
  return Math.min(1_500_000, Math.ceil(entries * ENTRY_BYTES + REPORT_BYTES));
}

export async function issueRun(req, res) {
  const user = requireUser(req);
  // Pelo readBody, como os outros envios: com readJson direto, uma conta
  // segurava quantas conexões quisesse mandando este corpo devagar.
  const { mode } = await readBody(req, user, 1000);
  if (!MODES.includes(mode)) throw new HttpError(400, 'modo inválido');
  const now = Date.now();
  if (now - db.lastIssuedAt(user.id) < 1500) throw new HttpError(429, 'espere um instante antes de começar outra partida');
  // A partida do desafio vale para o dia em que começou, mesmo que termine depois da virada.
  const day = mode === 'daily' ? dayKey(now) : null;
  const run = { id: randomUUID(), userId: user.id, mode, day, seed: day ? dailySeed(day) : randomInt(0, 2 ** 32), issuedAt: now };
  db.issueRun(run);
  json(res, 201, { id: run.id, seed: run.seed, day });
}

// Ponto de controle: o cliente manda o trecho do log desde o anterior e o
// servidor guarda só o hash encadeado e a hora em que chegou. Nada é refeito
// aqui; a conferência é no envio final, contra o log inteiro.
export async function checkpointRun(req, res, id) {
  const user = requireUser(req);
  const run = openRun(user, id);
  const body = await readBody(req, user, CHECKPOINT.maxEntries * ENTRY_BYTES + 1000);

  const now = Date.now();
  const last = db.lastCheckpoint(id);
  const count = last ? last.count : 0;
  // O cliente diz a partir de que entrada está mandando. Se não bate (uma
  // resposta se perdeu no caminho), ele recebe a conta certa e reenvia dali.
  if (body.from !== count) return json(res, 409, { error: 'fora de sincronia', count });
  if (last && (last.seq >= CHECKPOINT.max || now - last.at < CHECKPOINT.minGapMs)) return json(res, 429, { error: 'cedo demais', count });

  const { tick, entries } = body;
  if (!Number.isInteger(tick) || tick <= (last ? last.tick : 0) || tick > LIMITS.maxTicks) throw new HttpError(400, 'ponto de controle inválido');
  // Ninguém chega a um tick antes de o relógio chegar lá.
  if ((tick * 1000) / TICK_RATE > now - run.issued_at + 2000) throw new HttpError(400, 'ponto de controle adiantado');
  if (!Array.isArray(entries) || entries.length > CHECKPOINT.maxEntries) throw new HttpError(400, 'ponto de controle inválido');
  let prev = last ? last.tick : 0;
  for (const entry of entries) {
    if (!Array.isArray(entry) || entry.length !== 2 || !Number.isInteger(entry[0]) || entry[0] < prev || entry[0] > tick || typeof entry[1] !== 'string' || [...entry[1]].length !== 1) throw new HttpError(400, 'ponto de controle inválido');
    prev = entry[0];
  }

  const next = { seq: (last ? last.seq : 0) + 1, tick, count: count + entries.length, hash: chainHash(last ? last.hash : '', entries), at: now };
  db.addCheckpoint(id, next);
  json(res, 200, { count: next.count });
}

export async function submitRun(req, res, id) {
  const user = requireUser(req);
  const run = openRun(user, id);
  // A hora do envio é a do pedido, não a do fim da leitura: o tempo de subir
  // um log grande numa conexão lenta não conta como tempo de jogo nem de pausa.
  const sentAt = Date.now();
  const body = await readBody(req, user, submitLimit(run, sentAt));

  // Aba aberta desde antes de uma atualização: o log foi jogado com outras
  // regras e não bate com a simulação daqui.
  if (body.sim !== SIM_VERSION) {
    db.finishRun(id, 'rejected', null, { error: 'versão antiga' }, null);
    return json(res, 200, { status: 'rejected', reason: 'o jogo foi atualizado; recarregue a página e jogue de novo' });
  }

  // Antes de refazer a partida: quem diz ter jogado mais tempo do que passou
  // no relógio é recusado sem simulação e sem log guardado. Junto com o teto
  // de teclas por duração (judge.js), isso amarra o que cada conta consegue
  // gravar no banco ao tempo de relógio que ela gasta.
  const elapsedMs = sentAt - run.issued_at;
  if (Number.isInteger(body.ticks) && tooFast(body.ticks, elapsedMs)) {
    db.finishRun(id, 'rejected', null, { error: 'partida mais rápida que o relógio' }, null);
    return json(res, 200, { status: 'rejected', reason: 'partida mais rápida que o relógio' });
  }

  const client = clientReport(body.client);
  const verdict = judgeRun({ mode: simMode(run.mode), seed: run.seed, log: body.log, ticks: body.ticks, elapsedMs, client, history: db.paceHistory(user.id), checkpoints: db.checkpoints(id), issuedAt: run.issued_at });
  if (!verdict.ok) {
    db.finishRun(id, 'rejected', null, { error: verdict.error }, null);
    return json(res, 200, { status: 'rejected', reason: verdict.error });
  }

  let status = STATUS[verdict.verdict];
  const flags = { hard: verdict.hard, soft: verdict.soft, metrics: verdict.metrics };
  if (client) flags.client = { veredito: client.verdict, sinais: client.sinais, metricas: client.metricas };
  const log = JSON.stringify(body.log);
  const logHash = createHash('sha256').update(log).digest('hex');
  // No desafio a seed é a mesma para todos, então o log de um jogador serve
  // na conta de outro. Partida repetida não é recusada na hora: vai para revisão.
  const twin = run.day && verdict.playHash ? db.twin(run.day, verdict.playHash, user.id) : null;
  if (twin) {
    flags.soft = [...flags.soft, `partida idêntica à de @${twin}`];
    if (status === 'accepted') status = 'review';
  }
  if (status === 'accepted') {
    const position = db.wouldRank(user.id, run.mode, run.day, verdict.summary.score);
    const watched = [];
    if (position !== null && position <= WATCHED_TOP && db.acceptedCount(user.id) < NEW_ACCOUNT_RUNS) watched.push(`conta nova entrando no top ${WATCHED_TOP}`);
    if (position !== null && position <= PODIUM) watched.push(`entrando no top ${PODIUM}`);
    if (watched.length) {
      flags.soft = [...flags.soft, ...watched];
      status = 'review';
    }
  }
  if (!db.finishRun(id, status, verdict.summary, flags, log, logHash, SIM_VERSION, verdict.playHash, sentAt)) throw new HttpError(409, 'partida já encerrada');
  // Quem acabou de entrar no ranking tem de se ver nele no pedido seguinte.
  if (status === 'accepted') cache.clear();
  json(res, 200, {
    status,
    score: verdict.summary.score,
    position: status === 'accepted' ? db.standing(user.id, run.mode, run.day).position : null,
  });
}

// Desafio de hoje: a seed é a mesma para todo mundo e chega a qualquer conta
// que comece uma partida do desafio, então não é segredo.
// Quem joga sem login usa esta seed e fica só no ranking do navegador.
export function daily(req, res) {
  const now = Date.now();
  const day = dayKey(now);
  const user = currentUser(req);
  json(res, 200, {
    day,
    seed: dailySeed(day),
    resetsIn: msToReset(now),
    players: cached(`players:${day}`, () => db.players('daily', day)),
    you: user ? standing(user.id, 'daily', day) : null,
  });
}

export function leaderboard(req, res, query) {
  const mode = MODES.includes(query.get('mode')) ? query.get('mode') : 'campaign';
  const day = mode === 'daily' ? dayKey() : null;
  const user = currentUser(req);
  json(res, 200, {
    mode,
    day,
    rows: cached(`top:${mode}:${day}`, () => db.top(mode, day).map((r) => ({ handle: r.handle, name: r.name, score: r.score, wpm: r.wpm, stage: r.stage, won: !!r.won }))),
    you: user ? standing(user.id, mode, day) : null,
  });
}
