// Partidas do ranking global. O servidor entrega a seed, o jogador joga, e o
// cliente devolve só o log de teclas. O placar é o que o servidor calcular ao
// refazer a partida: o cliente nunca informa a própria pontuação.

import { randomInt, randomUUID } from 'node:crypto';
import { db } from './db.js';
import { currentUser } from './auth.js';
import { HttpError, json, readJson } from './util.js';
import { judgeRun } from '../src/logcheck.js';

const STATUS = { human: 'accepted', suspect: 'review', bot: 'rejected' };

function requireUser(req) {
  const user = currentUser(req);
  if (!user) throw new HttpError(401, 'entre com o X para disputar o ranking global');
  return user;
}

export async function issueRun(req, res) {
  const user = requireUser(req);
  const { mode } = await readJson(req, 1000);
  if (mode !== 'campaign' && mode !== 'endless') throw new HttpError(400, 'modo inválido');
  const now = Date.now();
  if (now - db.lastIssuedAt(user.id) < 1500) throw new HttpError(429, 'espere um instante antes de começar outra partida');
  const run = { id: randomUUID(), userId: user.id, mode, seed: randomInt(0, 2 ** 32), issuedAt: now };
  db.issueRun(run);
  json(res, 201, { id: run.id, seed: run.seed });
}

export async function submitRun(req, res, id) {
  const user = requireUser(req);
  const body = await readJson(req);
  const run = db.run(id);
  if (!run || run.user_id !== user.id) throw new HttpError(404, 'partida não encontrada');
  if (run.status !== 'issued') throw new HttpError(409, 'partida já encerrada');

  const client = body.client && typeof body.client === 'object' ? { verdict: body.client.verdict } : null;
  const verdict = judgeRun({ mode: run.mode, seed: run.seed, log: body.log, ticks: body.ticks, elapsedMs: Date.now() - run.issued_at, client });
  if (!verdict.ok) {
    db.finishRun(id, 'rejected', null, { error: verdict.error }, null);
    return json(res, 200, { status: 'rejected', reason: verdict.error });
  }

  const status = STATUS[verdict.verdict];
  const flags = { hard: verdict.hard, soft: verdict.soft, metrics: verdict.metrics };
  if (!db.finishRun(id, status, verdict.summary, flags, JSON.stringify(body.log))) throw new HttpError(409, 'partida já encerrada');
  json(res, 200, {
    status,
    score: verdict.summary.score,
    position: status === 'accepted' ? db.position(user.id, run.mode) : null,
  });
}

export function leaderboard(req, res, query) {
  const mode = query.get('mode') === 'endless' ? 'endless' : 'campaign';
  const user = currentUser(req);
  json(res, 200, {
    mode,
    rows: db.top(mode).map((r) => ({ handle: r.handle, name: r.name, score: r.score, wpm: r.wpm, stage: r.stage, won: !!r.won })),
    you: user ? db.position(user.id, mode) : null,
  });
}
