// Partidas do ranking global. O servidor entrega a seed, o jogador joga, e o
// cliente devolve só o log de teclas. O placar é o que o servidor calcular ao
// refazer a partida: o cliente nunca informa a própria pontuação.

import { createHash, randomInt, randomUUID } from 'node:crypto';
import { db } from './db.js';
import { currentUser } from './auth.js';
import { HttpError, json, readJson } from './util.js';
import { judgeRun } from './judge.js';
import { dayKey, msToReset, simMode } from '../src/daily.js';
import { SIM_VERSION } from '../src/sim.js';

const STATUS = { human: 'accepted', suspect: 'review', bot: 'rejected' };
const MODES = ['campaign', 'endless', 'daily'];
// Logs curtos podem coincidir sem cópia (quem não digita nada manda o mesmo
// log vazio); a partir daqui, duas pessoas baterem tecla por tecla no mesmo
// tick só acontece copiando.
const TWIN_MIN_KEYS = 20;

const dailySeed = (day) => db.dailySeed(day, randomInt(0, 2 ** 32));

function requireUser(req) {
  const user = currentUser(req);
  if (!user) throw new HttpError(401, 'entre com o X para disputar o ranking global');
  return user;
}

export async function issueRun(req, res) {
  const user = requireUser(req);
  const { mode } = await readJson(req, 1000);
  if (!MODES.includes(mode)) throw new HttpError(400, 'modo inválido');
  const now = Date.now();
  if (now - db.lastIssuedAt(user.id) < 1500) throw new HttpError(429, 'espere um instante antes de começar outra partida');
  // A partida do desafio vale para o dia em que começou, mesmo que termine depois da virada.
  const day = mode === 'daily' ? dayKey(now) : null;
  const run = { id: randomUUID(), userId: user.id, mode, day, seed: day ? dailySeed(day) : randomInt(0, 2 ** 32), issuedAt: now };
  db.issueRun(run);
  json(res, 201, { id: run.id, seed: run.seed, day });
}

export async function submitRun(req, res, id) {
  const user = requireUser(req);
  const body = await readJson(req);
  const run = db.run(id);
  if (!run || run.user_id !== user.id) throw new HttpError(404, 'partida não encontrada');
  if (run.status !== 'issued') throw new HttpError(409, 'partida já encerrada');

  // Aba aberta desde antes de uma atualização: o log foi jogado com outras
  // regras e não bate com a simulação daqui.
  if (body.sim !== SIM_VERSION) {
    db.finishRun(id, 'rejected', null, { error: 'versão antiga' }, null);
    return json(res, 200, { status: 'rejected', reason: 'o jogo foi atualizado; recarregue a página e jogue de novo' });
  }

  const client = body.client && typeof body.client === 'object' ? { verdict: body.client.verdict } : null;
  const verdict = judgeRun({ mode: simMode(run.mode), seed: run.seed, log: body.log, ticks: body.ticks, elapsedMs: Date.now() - run.issued_at, client, history: db.paceHistory(user.id) });
  if (!verdict.ok) {
    db.finishRun(id, 'rejected', null, { error: verdict.error }, null);
    return json(res, 200, { status: 'rejected', reason: verdict.error });
  }

  let status = STATUS[verdict.verdict];
  const flags = { hard: verdict.hard, soft: verdict.soft, metrics: verdict.metrics };
  const log = JSON.stringify(body.log);
  const logHash = createHash('sha256').update(log).digest('hex');
  // No desafio a seed é a mesma para todos, então o log de um jogador serve
  // na conta de outro. Log repetido não é recusado na hora: vai para revisão.
  const twin = run.day && body.log.length >= TWIN_MIN_KEYS ? db.twin(run.day, logHash, user.id) : null;
  if (twin) {
    flags.soft = [...flags.soft, `log idêntico ao de @${twin}`];
    if (status === 'accepted') status = 'review';
  }
  if (!db.finishRun(id, status, verdict.summary, flags, log, logHash, SIM_VERSION)) throw new HttpError(409, 'partida já encerrada');
  json(res, 200, {
    status,
    score: verdict.summary.score,
    position: status === 'accepted' ? db.standing(user.id, run.mode, run.day).position : null,
  });
}

// Desafio de hoje: a seed é a mesma para todo mundo, então não é segredo.
// Quem joga sem login usa esta seed e fica só no ranking do navegador.
export function daily(req, res) {
  const now = Date.now();
  const day = dayKey(now);
  const user = currentUser(req);
  json(res, 200, {
    day,
    seed: dailySeed(day),
    resetsIn: msToReset(now),
    players: db.players('daily', day),
    you: user ? db.standing(user.id, 'daily', day) : null,
  });
}

export function leaderboard(req, res, query) {
  const mode = MODES.includes(query.get('mode')) ? query.get('mode') : 'campaign';
  const day = mode === 'daily' ? dayKey() : null;
  const user = currentUser(req);
  json(res, 200, {
    mode,
    day,
    rows: db.top(mode, day).map((r) => ({ handle: r.handle, name: r.name, score: r.score, wpm: r.wpm, stage: r.stage, won: !!r.won })),
    you: user ? db.standing(user.id, mode, day) : null,
  });
}
