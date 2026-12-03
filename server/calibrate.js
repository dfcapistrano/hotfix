// Calibração dos limiares com partidas reais. Os padrões de judge.js saíram
// de modelos sintéticos; aqui cada partida guardada é julgada de novo, a
// partir do próprio log, e o que se mede em gente de verdade vira sugestão.
//
// "Gente" são as partidas aceitas, pelo juiz ou na revisão manual. Isso tem
// um viés que a conta não desfaz: quem foi recusado por um limiar que recusa
// sozinho nunca entra na amostra, então ela não mostra se esse limiar está
// apertado demais. Por isso a sugestão para eles só afrouxa, e só quando
// gente aceita chega perto.
//
// Os outros limiares vão em direção à borda do que gente faz. Afrouxar vai
// até o fim, porque ali há gente sendo marcada. Apertar anda só metade do
// caminho por vez: a amostra diz até onde gente chega, não onde os bots
// estão, e uma amostra pequena ou parecida demais apertaria além da conta.
//
// A amostra também não é de confiança: bot que o juiz aceitou está nela, e
// quem quisesse empurrar um limiar jogaria no limite dele até a calibração
// ceder. Três travas: cada conta entra com poucas partidas, a borda só vale
// onde várias contas chegam, e afrouxar tem teto por calibração. Não fecham
// a porta; fazem o empurrão custar várias contas e várias rodadas, e o
// relatório diz quais contas estão na borda para quem aplica olhar antes.

import { judgeRun, signalFires, DEFAULTS, SIGNALS, TUNING } from './judge.js';

// A janela que review.js lê do banco: as partidas mais novas de cada conta,
// até WINDOW_PER_ACCOUNT (o dobro do que entra na amostra, para refazer o
// ritmo habitual), e só de contas com MIN_ACCOUNT_DAYS dias ou mais. Conta
// criada para empurrar a calibração precisa esperar antes de contar.
export const WINDOW_PER_ACCOUNT = 20;
export const MIN_ACCOUNT_DAYS = 7;
const MIN_SAMPLE = 30; // partidas com a medida para valer uma sugestão
const MIN_PLAYERS = 5; // e de quantas contas diferentes elas têm de vir
const EDGE = 0.01; // fatia de gente que pode ficar do lado errado do limiar
const HISTORY = 10; // quantas partidas aceitas formam o ritmo habitual
const PER_ACCOUNT = 10; // partidas mais recentes de cada conta que entram na amostra
const BACKING = 3; // contas diferentes que precisam chegar à borda para ela valer
// Num limiar que recusa, quem está na borda pode estar empurrando: afrouxar
// pede bem mais contas lá. Com menos, ele fica onde está.
const BACKING_HARD = 10;
// Partida quase sem tecla (deixar a prod cair sem digitar) não diz nada sobre
// como gente digita, e um monte delas puxava a borda dos sinais sem amostra
// mínima, como o pico de velocidade, para zero.
const MIN_KEYS = 50;
const MAX_LOOSEN = 0.2; // fatia do valor atual que um limiar pode afrouxar por calibração
// [mais sensível, mais duro] da mesma medida: o primeiro não pode passar do segundo
const PAIRS = [['cvSoft', 'cvHard'], ['modeSoft', 'modeHard'], ['peakSoft', 'peakHard'], ['fastLockSoft', 'fastLockHard'], ['cpLateSoft', 'cpLateHard'], ['cpDriftSoft', 'cpDriftReview']];

// Valor abaixo do qual fica a fatia q de uma lista já ordenada.
function quantile(sorted, q) {
  if (!sorted.length) return null;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}
const sortNum = (a) => [...a].sort((x, y) => x - y);
const tidy = (x) => +x.toPrecision(3);
// Afasta o valor da amostra: para baixo num limiar que dispara abaixo, para cima nos outros.
const away = (value, side, share) => value + (side === 'below' ? -1 : 1) * Math.abs(value) * share;
const stricter = (a, b, side) => (side === 'below' ? a > b : a < b);

// As últimas PER_ACCOUNT partidas de cada conta (a lista vem em ordem de envio).
function trimmed(entries) {
  const seen = new Map();
  const out = [];
  for (let i = entries.length - 1; i >= 0; i--) {
    const n = seen.get(entries[i].run.userId) || 0;
    if (n < PER_ACCOUNT) out.push(entries[i]);
    seen.set(entries[i].run.userId, n + 1);
  }
  return out.reverse();
}

// Até onde gente chega do lado em que o limiar dispara: a fatia EDGE da
// amostra, mas nunca além do ponto que BACKING contas diferentes alcançam.
// points: [{ value, userId }]. Devolve { value, accounts } com as contas que
// estão nessa borda ou além dela.
function edgeOf(points, side, backing = BACKING) {
  const sign = side === 'below' ? 1 : -1; // ordena do mais extremo para o menos
  const sorted = [...points].sort((a, b) => sign * (a.value - b.value));
  const q = quantile(sortNum(points.map((p) => p.value)), side === 'below' ? EDGE : 1 - EDGE);
  const accounts = new Set();
  let backed = null;
  for (const p of sorted) {
    accounts.add(p.userId);
    if (accounts.size >= backing) {
      backed = p.value;
      break;
    }
  }
  if (backed === null) return null;
  const value = sign * (q - backed) > 0 ? q : backed; // o menos extremo dos dois
  return { value, accounts: [...new Set(sorted.filter((p) => sign * (p.value - value) <= 0).map((p) => p.userId))] };
}

// Julga todas as partidas com os limiares dados. As partidas vêm em ordem de
// envio, e o ritmo habitual de cada conta é refeito como era na hora.
function judgeAll(runs, tuning) {
  const paces = new Map();
  const out = [];
  for (const run of runs) {
    const history = (paces.get(run.userId) || []).slice(-HISTORY);
    const verdict = judgeRun({ mode: run.mode, seed: run.seed, log: run.log, ticks: run.ticks, elapsedMs: run.elapsedMs, history, checkpoints: run.checkpoints, issuedAt: run.issuedAt, tuning });
    out.push(verdict);
    if (verdict.ok && run.status === 'accepted' && Number.isFinite(verdict.metrics.ritmoCps)) paces.set(run.userId, [...history, verdict.metrics.ritmoCps]);
  }
  return out;
}

// runs: [{ userId, mode, seed, log, ticks, elapsedMs, checkpoints, issuedAt,
// status, reviewed, client }] em ordem de envio; status é accepted, review ou
// rejected, e client são as métricas que o navegador mandou (ou null).
// log e checkpoints podem vir do banco a cada leitura (review.js): só
// judgeAll os lê, e nada os guarda depois de julgar a partida.
export function calibrate(runs, tuning = TUNING) {
  const now = judgeAll(runs, tuning);
  const valid = runs.map((run, i) => ({ run, verdict: now[i] })).filter((e) => e.verdict.ok);
  const people = valid.filter((e) => e.run.status === 'accepted');
  const rejected = valid.filter((e) => e.run.status === 'rejected');

  const rows = [];
  const suggested = {};
  for (const [key, signal] of Object.entries(SIGNALS)) {
    const having = (set) => set.filter((e) => signal.enough(e.verdict.counts) && Number.isFinite(e.verdict.measures[signal.measure]));
    const values = (set) => sortNum(having(set).map((e) => e.verdict.measures[signal.measure]));
    const kept = trimmed(having(people).filter((e) => e.verdict.metrics.teclas >= MIN_KEYS));
    const sample = sortNum(kept.map((e) => e.verdict.measures[signal.measure]));
    const row = {
      key,
      ...signal,
      current: tuning[key],
      n: sample.length,
      players: new Set(kept.map((e) => e.run.userId)).size,
      low: quantile(sample, EDGE),
      median: quantile(sample, 0.5),
      high: quantile(sample, 1 - EDGE),
      fired: people.filter((e) => signalFires(key, e.verdict.measures, e.verdict.counts, tuning)).length,
      rejectedMedian: quantile(values(rejected), 0.5),
      suggestion: null,
      loosens: false,
      edgeAccounts: [],
    };
    const enoughSample = row.n >= MIN_SAMPLE && row.players >= MIN_PLAYERS;
    const edge = enoughSample ? edgeOf(kept.map((e) => ({ value: e.verdict.measures[signal.measure], userId: e.run.userId })), signal.side, signal.level === 'hard' ? BACKING_HARD : BACKING) : null;
    if (enoughSample && !edge && signal.level === 'hard') row.suggestion = row.current;
    if (edge) {
      // folga além da borda: 10% num limiar que recusa, 5% nos outros
      const safe = away(edge.value, signal.side, signal.level === 'hard' ? 0.1 : 0.05);
      if (stricter(row.current, safe, signal.side)) {
        // afrouxar: no máximo MAX_LOOSEN do valor atual de cada vez
        const floor = away(row.current, signal.side, MAX_LOOSEN);
        row.suggestion = tidy(stricter(floor, safe, signal.side) ? floor : safe);
        row.loosens = row.suggestion !== row.current;
        row.edgeAccounts = edge.accounts;
      } else row.suggestion = signal.level === 'hard' || signal.loosenOnly ? row.current : tidy((row.current + safe) / 2);
    }
    rows.push(row);
  }
  const byKey = Object.fromEntries(rows.map((r) => [r.key, r]));
  for (const [softKey, hardKey] of PAIRS) {
    const softRow = byKey[softKey];
    const limit = byKey[hardKey].suggestion ?? byKey[hardKey].current;
    if (softRow.suggestion !== null && stricter(limit, softRow.suggestion, softRow.side)) softRow.suggestion = limit;
  }
  for (const r of rows) if (r.suggestion !== null && r.suggestion !== r.current) suggested[r.key] = r.suggestion;

  // O que mudaria com a sugestão, partida por partida.
  const changes = { toReview: 0, toRejected: 0, toAccepted: 0 };
  if (Object.keys(suggested).length) {
    const next = judgeAll(runs, { ...tuning, ...suggested });
    runs.forEach((run, i) => {
      if (!now[i].ok || !next[i].ok || now[i].verdict === next[i].verdict) return;
      if (next[i].verdict === 'human') changes.toAccepted++;
      else if (next[i].verdict === 'suspect') changes.toReview++;
      else changes.toRejected++;
    });
  }

  // Medido sem virar sinal (no servidor) e o que o navegador mediu.
  const measured = [];
  const add = (name, list) => {
    const sample = sortNum(list.filter(Number.isFinite));
    if (sample.length) measured.push({ name, n: sample.length, low: quantile(sample, EDGE), median: quantile(sample, 0.5), high: quantile(sample, 1 - EDGE) });
  };
  add('errosDeDedo (fatia)', people.filter((e) => e.verdict.counts.slips >= 10).map((e) => e.verdict.measures.slipShare));
  const clientKeys = new Set(people.flatMap((e) => Object.keys(e.run.client || {})));
  for (const key of [...clientKeys].sort()) add(`navegador: ${key}`, people.map((e) => e.run.client?.[key]));

  return {
    total: runs.length,
    accounts: new Set(runs.map((r) => r.userId)).size,
    unreadable: runs.length - valid.length,
    people: people.length,
    reviewed: people.filter((e) => e.run.reviewed).length,
    rejected: rejected.length,
    pending: valid.filter((e) => e.run.status === 'review').length,
    minSample: MIN_SAMPLE,
    minPlayers: MIN_PLAYERS,
    perAccount: PER_ACCOUNT,
    backing: BACKING,
    backingHard: BACKING_HARD,
    minKeys: MIN_KEYS,
    rows,
    suggested,
    // o JUDGE_TUNING inteiro: o que já estava trocado no ambiente mais a sugestão
    env: Object.fromEntries(Object.entries({ ...tuning, ...suggested }).filter(([key, value]) => value !== DEFAULTS[key])),
    changes,
    measured,
  };
}

const SIDE = { below: '<', above: '>', from: '>=' };
const LEVEL = { hard: 'recusa', soft: 'pesa', review: 'revisão' };
const num = (x) => (x === null ? '-' : String(tidy(x)));

// O resultado de calibrate() em linhas de texto, para o terminal.
export function report(c) {
  const lines = [];
  lines.push(`${c.total} partidas com log, de ${c.accounts} contas com ${MIN_ACCOUNT_DAYS} dias ou mais (até ${WINDOW_PER_ACCOUNT} por conta): ${c.people} aceitas (${c.reviewed} na revisão manual), ${c.rejected} recusadas, ${c.pending} aguardando revisão${c.unreadable ? `, ${c.unreadable} que esta versão não refaz` : ''}.`);
  if (!c.people) return [...lines, 'Sem partidas aceitas não há o que calibrar.'];
  lines.push(`Medidas das partidas aceitas com ${c.minKeys} teclas ou mais, até ${c.perAccount} por conta. Sugestão só com ${c.minSample} ou mais partidas que tenham a medida, de ${c.minPlayers} ou mais contas.`, '');
  const table = [['limiar', 'efeito', 'dispara se', 'atual', 'n', '1%', 'mediana', '99%', 'disparou', 'recusadas', 'sugerido']];
  for (const r of c.rows) {
    table.push([r.key, LEVEL[r.level], `${r.measure} ${SIDE[r.side]}`, num(r.current), String(r.n), num(r.low), num(r.median), num(r.high), `${r.fired}/${c.people}`, num(r.rejectedMedian), r.suggestion === null ? 'amostra pequena' : r.suggestion === r.current ? 'manter' : `${num(r.suggestion)}${r.loosens ? ' (afrouxa)' : ''}`]);
  }
  const width = table[0].map((_, col) => Math.max(...table.map((row) => row[col].length)));
  for (const row of table) lines.push(row.map((cell, col) => cell.padEnd(width[col])).join('  ').trimEnd());
  lines.push('', '"recusadas" é a mediana da mesma medida nas partidas recusadas, para ver se o limiar separa os dois grupos.');
  lines.push('Limiar que recusa só é afrouxado: quem ele recusou não está entre as aceitas. Os outros apertam metade do caminho por vez.');

  const loosened = c.rows.filter((r) => r.loosens);
  if (loosened.length) {
    lines.push('', `Afrouxar pede cuidado: bot que o juiz aceitou também está na amostra. A borda só conta onde ${c.backing} contas chegam (${c.backingHard} num limiar que recusa); confira as partidas delas antes de aplicar.`);
    for (const r of loosened) lines.push(`  ${r.key}: contas ${r.edgeAccounts.map((id) => c.names?.[id] ?? id).join(', ')}`);
  }

  if (c.measured.length) {
    lines.push('', 'Medido sem limiar no servidor (1%, mediana, 99% das aceitas):');
    for (const x of c.measured) lines.push(`  ${x.name}: ${num(x.low)}, ${num(x.median)}, ${num(x.high)} em ${x.n} partidas`);
  }

  lines.push('');
  if (!Object.keys(c.suggested).length) lines.push('Nada a trocar com a amostra de hoje.');
  else {
    lines.push(`Com a sugestão, mudam de veredito: ${c.changes.toReview} para revisão, ${c.changes.toRejected} para recusada, ${c.changes.toAccepted} para aceita.`);
    lines.push('Para aplicar, ponha no .env do servidor e reinicie:');
    lines.push(`JUDGE_TUNING=${JSON.stringify(c.env)}`);
  }
  return lines;
}
