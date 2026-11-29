// Julgamento de uma partida a partir do log de teclas. Roda no servidor.
// Tudo aqui sai do próprio log, que é o que produz o placar: não dá para
// mandar um ritmo "humano" separado de uma partida feita por máquina.
// O relatório do cliente (teclas sintéticas, texto colado) entra só como
// agravante, nunca como atenuante.

import { runLog, RELEASE, TICK_RATE } from './sim.js';
import { DECOYS, CANARY } from './content.js';

export const LIMITS = { maxTicks: TICK_RATE * 3600, maxLog: 120000 };
const MS = 1000 / TICK_RATE;

const mean = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : 0);
const std = (a) => {
  if (a.length < 2) return 0;
  const m = mean(a);
  return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1));
};

// Formato do envio. Devolve a mensagem de erro ou null.
export function shapeError({ mode, log, ticks }) {
  if (mode !== 'campaign' && mode !== 'endless') return 'modo inválido';
  if (!Number.isInteger(ticks) || ticks < 1 || ticks > LIMITS.maxTicks) return 'duração inválida';
  if (!Array.isArray(log) || log.length > LIMITS.maxLog) return 'log inválido';
  let prev = 0;
  for (const entry of log) {
    if (!Array.isArray(entry) || entry.length !== 2) return 'log inválido';
    const [tick, ch] = entry;
    if (!Number.isInteger(tick) || tick < prev || tick > ticks) return 'log fora de ordem';
    if (typeof ch !== 'string' || [...ch].length !== 1) return 'log inválido';
    prev = tick;
  }
  return null;
}

// elapsedMs: tempo real entre o servidor entregar a seed e receber o log.
export function judgeRun({ mode, seed, log, ticks, elapsedMs, client }) {
  const bad = shapeError({ mode, log, ticks });
  if (bad) return { ok: false, error: bad };

  const locks = [];
  const hits = [];
  const { sim, consumed } = runLog({ mode, seed, log, ticks }, (ev) => {
    if (ev.type === 'lock') locks.push(ev.latencyMs);
    else if (ev.type === 'hit') hits.push(ev);
  });
  if (!consumed) return { ok: false, error: 'o log não corresponde a esta partida' };
  if (!sim.done) return { ok: false, error: 'partida incompleta' };
  const summary = sim.summary();

  const hard = [];
  const soft = [];

  // 1. relógio: a simulação anda a 60 ticks/s, então a partida não pode ter
  //    durado menos que o tempo real desde a entrega da seed.
  const needMs = summary.ticks * MS;
  if (elapsedMs < needMs * 0.97 - 2000) hard.push('partida mais rápida que o relógio');
  if (elapsedMs > needMs * 1.25 + 180000) soft.push('pausas longas');

  // 2. ritmo de digitação. Só contam os intervalos dentro de um mesmo alvo:
  //    as pausas entre um alvo e outro variam para qualquer um, inclusive
  //    para um bot que espera o próximo inimigo, e esconderiam um metrônomo.
  const keys = log.filter(([, ch]) => ch !== RELEASE);
  let burst = 1;
  let bursts = 0;
  for (let i = 1; i < keys.length; i++) {
    if (keys[i][0] !== keys[i - 1][0]) burst = 1;
    else if (++burst === 4) bursts++;
  }
  const gaps = [];
  const counts = new Map();
  for (let i = 1; i < hits.length; i++) {
    const gap = hits[i].tick - hits[i - 1].tick;
    if (hits[i].id !== hits[i - 1].id || gap < 1 || gap > TICK_RATE) continue;
    gaps.push(gap);
    counts.set(gap, (counts.get(gap) || 0) + 1);
  }
  const gapMean = mean(gaps);
  const cv = gapMean ? std(gaps) / gapMean : null;
  // fatia dos intervalos que caem exatamente no valor mais comum
  const modeShare = gaps.length ? Math.max(...counts.values()) / gaps.length : 0;
  let peak = 0;
  for (let i = 0, j = 0; i < keys.length; i++) {
    while (keys[i][0] - keys[j][0] > TICK_RATE * 5) j++;
    peak = Math.max(peak, i - j + 1);
  }
  const peakCps = peak / 5;
  const fastLocks = locks.filter((l) => l < 120).length;

  const fastShare = locks.length ? fastLocks / locks.length : 0;

  if (gaps.length >= 120 && (cv < 0.12 || modeShare > 0.5)) hard.push('ritmo de máquina');
  else if (gaps.length >= 80 && (cv < 0.2 || modeShare > 0.38)) soft.push('ritmo regular demais');
  if (peakCps > 18) hard.push('velocidade além do humano');
  else if (peakCps > 13) soft.push('velocidade muito alta');
  if (bursts > 5) hard.push('texto inserido em bloco');
  else if (bursts > 0) soft.push('texto inserido em bloco');
  // ninguém mira num inimigo menos de 120 ms depois de ele entrar na tela
  if (locks.length >= 15 && fastShare > 0.35) hard.push('reação instantânea');
  else if (locks.length >= 15 && fastShare > 0.12) soft.push('reação instantânea');
  if (keys.length >= 600 && summary.accuracy === 100 && keys.length / (summary.seconds || 1) > 8) soft.push('nenhum erro em alta velocidade');

  // 3. armadilhas e iscas
  if (summary.trapsTyped >= 3) hard.push('digitou armadilhas repetidamente');
  else if (summary.trapsTyped === 2) soft.push('digitou armadilhas');
  const typed = keys.map(([, ch]) => ch).join('');
  if (typed.includes(CANARY)) hard.push('digitou a isca para agentes');
  if (DECOYS.some((d) => typed.includes(d))) hard.push('digitou texto que só existe no DOM');

  // 4. o que o navegador viu
  if (client?.verdict === 'bot') hard.push('o navegador detectou automação');
  else if (client?.verdict === 'suspect') soft.push('o navegador marcou a digitação');

  return {
    ok: true,
    summary,
    verdict: hard.length ? 'bot' : soft.length >= 2 ? 'suspect' : 'human',
    hard,
    soft,
    metrics: { teclas: keys.length, intervalos: gaps.length, variacaoRitmo: cv === null ? null : +cv.toFixed(3), intervaloMaisComum: +modeShare.toFixed(3), picoCps: +peakCps.toFixed(1), mirasRapidas: `${fastLocks}/${locks.length}`, blocos: bursts },
  };
}
