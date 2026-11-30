// Julgamento de uma partida a partir do log de teclas. Só existe no servidor:
// nada daqui é servido ao navegador. Tudo sai do próprio log, que é o que
// produz o placar: não dá para mandar um ritmo "humano" separado de uma
// partida feita por máquina. O relatório do cliente (teclas sintéticas, texto
// colado) entra só como agravante, nunca como atenuante.
//
// O repositório é público, então os números abaixo são só o padrão. Em
// produção, JUDGE_TUNING (um JSON no .env) troca qualquer limiar sem que o
// valor apareça no código: quem calibra um bot por este arquivo erra o alvo.

import { runLog, RELEASE, TICK_RATE } from '../src/sim.js';
import { DECOYS, CANARY } from '../src/content.js';

export const LIMITS = { maxTicks: TICK_RATE * 3600, maxLog: 120000 };
const MS = 1000 / TICK_RATE;

const DEFAULTS = {
  cvHard: 0.12, // variação do ritmo abaixo disto é metrônomo
  cvSoft: 0.2,
  modeHard: 0.5, // fatia dos intervalos no valor mais comum
  modeSoft: 0.38,
  peakHard: 18, // caracteres por segundo sustentados por 5 s
  peakSoft: 13,
  fastLockMs: 120, // ninguém mira num bug antes disto
  fastLockHard: 0.35,
  fastLockSoft: 0.12,
  skewMin: 0.25, // assimetria mínima dos intervalos
  shiftRatioMin: 1.05, // caractere com Shift precisa ser pelo menos isto mais lento que letra
  switchRatioMin: 1.1, // trocar de alvo precisa custar pelo menos isto de uma tecla comum
  paceJump: 1.5, // ritmo desta partida sobre o ritmo habitual da conta
};

function loadTuning(raw) {
  const tuning = { ...DEFAULTS };
  if (!raw) return tuning;
  try {
    let n = 0;
    for (const [key, value] of Object.entries(JSON.parse(raw))) {
      if (key in DEFAULTS && Number.isFinite(value)) {
        tuning[key] = value;
        n++;
      }
    }
    console.log(`JUDGE_TUNING: ${n} limiar(es) ajustado(s).`);
  } catch {
    console.warn('JUDGE_TUNING não é um JSON válido: usando os limiares padrão.');
  }
  return tuning;
}
const T = loadTuning(process.env.JUDGE_TUNING);

const mean = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : 0);
const std = (a) => {
  if (a.length < 2) return 0;
  const m = mean(a);
  return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1));
};
const median = (a) => {
  if (!a.length) return 0;
  const s = [...a].sort((x, y) => x - y);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};
// Assimetria: 0 numa distribuição simétrica, positiva quando há cauda de pausas.
const skewness = (a) => {
  const m = mean(a);
  const m2 = mean(a.map((x) => (x - m) ** 2));
  return m2 ? mean(a.map((x) => (x - m) ** 3)) / m2 ** 1.5 : 0;
};
const round = (x, digits) => (Number.isFinite(x) ? +x.toFixed(digits) : null);

const LOWER = /^[a-z]$/;
const SHIFTED = /^[A-Z~!@#$%^&*()_+{}|:"<>?]$/;

// Teclas vizinhas no QWERTY, para saber se um erro parece escorregão de dedo.
const KEY_POS = new Map();
['1234567890', 'qwertyuiop', 'asdfghjkl', 'zxcvbnm'].forEach((row, r) => [...row].forEach((ch, c) => KEY_POS.set(ch, [r, c + [0, 0.5, 0.75, 1.25][r]])));
function fingerSlip(expected, got) {
  const a = KEY_POS.get(expected.toLowerCase());
  const b = KEY_POS.get(got.toLowerCase());
  if (!a || !b) return null; // símbolo: depende do layout do teclado, não dá para dizer
  return expected.toLowerCase() === got.toLowerCase() || Math.hypot(a[0] - b[0], a[1] - b[1]) < 1.6;
}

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
// history: ritmo (caracteres por segundo) das últimas partidas aceitas da conta.
export function judgeRun({ mode, seed, log, ticks, elapsedMs, client, history = [] }) {
  const bad = shapeError({ mode, log, ticks });
  if (bad) return { ok: false, error: bad };

  const locks = [];
  const hits = [];
  const misses = [];
  const switches = []; // ticks entre a última tecla de um alvo e a primeira do seguinte
  let pendingLock = null;
  let missed = false; // houve erro desde a última tecla certa
  const { sim, consumed } = runLog({ mode, seed, log, ticks }, (ev) => {
    if (ev.type === 'lock') {
      locks.push(ev.latencyMs);
      pendingLock = ev.latencyMs;
    } else if (ev.type === 'hit') {
      const prev = hits[hits.length - 1];
      if (pendingLock !== null && prev) {
        const gap = ev.tick - prev.tick;
        // Só vale a troca para um bug que já estava na tela fazia meio segundo
        // quando a tecla anterior saiu: aí a demora é do jogador, não do jogo.
        if (gap >= 1 && gap <= 2 * TICK_RATE && pendingLock / MS >= gap + TICK_RATE / 2) switches.push(gap);
      }
      pendingLock = null;
      ev.afterMiss = missed;
      missed = false;
      hits.push(ev);
    } else if (ev.type === 'miss') {
      missed = true;
      if (ev.expected) misses.push(ev);
    }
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
  const lower = []; // intervalos que terminam numa letra minúscula
  const shifted = []; // intervalos que terminam num caractere que pede Shift
  const counts = new Map();
  for (let i = 1; i < hits.length; i++) {
    const gap = hits[i].tick - hits[i - 1].tick;
    // Intervalo com um erro no meio fica de fora: é a soma de duas teclas, e um
    // bot que erra de propósito ganharia de graça a cauda que gente tem.
    if (hits[i].id !== hits[i - 1].id || hits[i].afterMiss || gap < 1 || gap > TICK_RATE) continue;
    gaps.push(gap);
    counts.set(gap, (counts.get(gap) || 0) + 1);
    if (LOWER.test(hits[i].ch)) lower.push(gap);
    else if (SHIFTED.test(hits[i].ch)) shifted.push(gap);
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
  const fastLocks = locks.filter((l) => l < T.fastLockMs).length;
  const fastShare = locks.length ? fastLocks / locks.length : 0;

  if (gaps.length >= 120 && (cv < T.cvHard || modeShare > T.modeHard)) hard.push('ritmo de máquina');
  else if (gaps.length >= 80 && (cv < T.cvSoft || modeShare > T.modeSoft)) soft.push('ritmo regular demais');
  if (peakCps > T.peakHard) hard.push('velocidade além do humano');
  else if (peakCps > T.peakSoft) soft.push('velocidade muito alta');
  if (bursts > 5) hard.push('texto inserido em bloco');
  else if (bursts > 0) soft.push('texto inserido em bloco');
  if (locks.length >= 15 && fastShare > T.fastLockHard) hard.push('reação instantânea');
  else if (locks.length >= 15 && fastShare > T.fastLockSoft) soft.push('reação instantânea');
  if (keys.length >= 600 && summary.accuracy === 100 && keys.length / (summary.seconds || 1) > 8) soft.push('nenhum erro em alta velocidade');

  // 3. o que um atraso sorteado não imita. Gente tem pausas (a distribuição
  //    dos intervalos tem cauda), demora mais num caractere com Shift do que
  //    numa letra e gasta um tempo para achar o próximo alvo. Um bot que só
  //    sorteia o intervalo trata todas as teclas do mesmo jeito.
  const skew = gaps.length >= 3 ? skewness(gaps) : null;
  const shiftRatio = lower.length && shifted.length ? mean(shifted) / mean(lower) : null;
  const switchRatio = switches.length && gapMean ? mean(switches) / gapMean : null;
  if (gaps.length >= 150 && skew < T.skewMin) soft.push('intervalos simétricos demais');
  if (lower.length >= 80 && shifted.length >= 30 && shiftRatio < T.shiftRatioMin) soft.push('símbolos tão rápidos quanto letras');
  if (switches.length >= 25 && gaps.length >= 80 && switchRatio < T.switchRatioMin) soft.push('troca de alvo sem pausa');

  // 4. a conta: ninguém passa a digitar muito mais rápido de uma partida para outra.
  const pace = gapMean ? TICK_RATE / gapMean : null;
  const usual = history.length >= 3 ? median(history) : null;
  if (usual && gaps.length >= 80 && pace > usual * T.paceJump) soft.push('ritmo muito acima do habitual da conta');

  // 5. armadilhas e iscas
  if (summary.trapsTyped >= 3) hard.push('digitou armadilhas repetidamente');
  else if (summary.trapsTyped === 2) soft.push('digitou armadilhas');
  const typed = keys.map(([, ch]) => ch).join('');
  if (typed.includes(CANARY)) hard.push('digitou a isca para agentes');
  if (DECOYS.some((d) => typed.includes(d))) hard.push('digitou texto que só existe no DOM');

  // 6. o que o navegador viu
  if (client?.verdict === 'bot') hard.push('o navegador detectou automação');
  else if (client?.verdict === 'suspect') soft.push('o navegador marcou a digitação');

  // Só medido, sem punir: o erro de gente costuma cair numa tecla vizinha, mas
  // neste jogo muito erro vem de mirar no bug errado. Fica registrado para
  // calibrar com partidas reais antes de virar sinal.
  const slips = misses.map((m) => fingerSlip(m.expected, m.got)).filter((s) => s !== null);

  return {
    ok: true,
    summary,
    verdict: hard.length ? 'bot' : soft.length >= 2 ? 'suspect' : 'human',
    hard,
    soft,
    metrics: {
      teclas: keys.length,
      intervalos: gaps.length,
      variacaoRitmo: round(cv, 3),
      intervaloMaisComum: round(modeShare, 3),
      picoCps: round(peakCps, 1),
      mirasRapidas: `${fastLocks}/${locks.length}`,
      blocos: bursts,
      assimetria: round(skew, 2),
      shiftSobreLetra: round(shiftRatio, 2),
      trocaSobreTecla: round(switchRatio, 2),
      trocas: switches.length,
      ritmoCps: round(pace, 2),
      ritmoHabitual: round(usual, 2),
      errosDeDedo: `${slips.filter(Boolean).length}/${slips.length}`,
    },
  };
}
