// Julgamento de uma partida a partir do log de teclas. Só existe no servidor:
// nada daqui é servido ao navegador. Tudo sai do próprio log, que é o que
// produz o placar: não dá para mandar um ritmo "humano" separado de uma
// partida feita por máquina. O relatório do cliente (teclas sintéticas, texto
// colado) entra só como agravante, nunca como atenuante.
//
// O repositório é público, então os números abaixo são só o padrão. Em
// produção, JUDGE_TUNING (um JSON no .env) troca qualquer limiar sem que o
// valor apareça no código: quem calibra um bot por este arquivo erra o alvo.

import { createHash } from 'node:crypto';
import { runLog, RELEASE, TICK_RATE, CHECKPOINT_TICKS } from '../src/sim.js';
import { DECOYS, CANARY } from '../src/content.js';

// keysBase + keysPerSecond por segundo de partida é o teto de teclas do log.
// Fica bem acima do que qualquer pessoa digita (o juiz recusa 18 por segundo
// sustentados) e existe para o tamanho do log guardado depender da duração
// da partida: sem ele, uma partida de meio minuto carregava 120 mil teclas.
export const LIMITS = { maxTicks: TICK_RATE * 3600, maxLog: 120000, keysBase: 200, keysPerSecond: 30 };
const MS = 1000 / TICK_RATE;

// A simulação anda a 60 ticks/s: `ticks` de partida não cabem em menos tempo
// de relógio que isso (com folga para a rede e para o arredondamento).
export const tooFast = (ticks, elapsedMs) => elapsedMs < ticks * MS * 0.97 - 2000;

export const DEFAULTS = {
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
  cpLateMs: 1500, // trecho que demorou isto a mais que o relógio conta como pausa
  cpLateHard: 0.3, // fatia de trechos com pausa que já é câmera lenta
  cpLateSoft: 0.15,
  cpDriftSoft: 0.04, // atraso acumulado fora das pausas, sobre o tempo de jogo
  cpDriftReview: 0.08,
  cpCoverageMin: 0.5, // fatia mínima dos pontos de controle esperados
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
export const TUNING = loadTuning(process.env.JUDGE_TUNING);

// De que medida cada limiar depende, para que lado dispara e com quanta
// amostra passa a valer. O julgamento e a calibração (calibrate.js) leem a
// mesma tabela: o que a calibração mede é exatamente o que o juiz compara.
//   side:  'below' dispara com a medida abaixo do limiar, 'above' acima dele
//          e 'from' a partir dele
//   level: 'hard' recusa, 'soft' pesa (dois mandam para revisão) e 'review'
//          manda para revisão sozinho
export const SIGNALS = {
  cvHard: { measure: 'cv', side: 'below', level: 'hard', enough: (n) => n.gaps >= 120 },
  cvSoft: { measure: 'cv', side: 'below', level: 'soft', enough: (n) => n.gaps >= 80 },
  modeHard: { measure: 'modeShare', side: 'above', level: 'hard', enough: (n) => n.gaps >= 120 },
  modeSoft: { measure: 'modeShare', side: 'above', level: 'soft', enough: (n) => n.gaps >= 80 },
  peakHard: { measure: 'peakCps', side: 'above', level: 'hard', enough: () => true },
  peakSoft: { measure: 'peakCps', side: 'above', level: 'soft', enough: () => true },
  fastLockHard: { measure: 'fastShare', side: 'above', level: 'hard', enough: (n) => n.locks >= 15 },
  fastLockSoft: { measure: 'fastShare', side: 'above', level: 'soft', enough: (n) => n.locks >= 15 },
  skewMin: { measure: 'skew', side: 'below', level: 'soft', enough: (n) => n.gaps >= 150 },
  shiftRatioMin: { measure: 'shiftRatio', side: 'below', level: 'soft', enough: (n) => n.lower >= 80 && n.shifted >= 30 },
  switchRatioMin: { measure: 'switchRatio', side: 'below', level: 'soft', enough: (n) => n.switches >= 25 && n.gaps >= 80 },
  paceJump: { measure: 'paceRatio', side: 'above', level: 'soft', enough: (n) => n.history >= 3 && n.gaps >= 80 },
  cpLateHard: { measure: 'lateShare', side: 'from', level: 'hard', enough: (n) => n.checkpoints >= 6 && n.late >= 4 },
  cpLateSoft: { measure: 'lateShare', side: 'from', level: 'soft', enough: (n) => n.checkpoints >= 6 && n.late >= 3 },
  cpDriftReview: { measure: 'driftShare', side: 'above', level: 'review', enough: (n) => n.spanMs >= 60000 },
  cpDriftSoft: { measure: 'driftShare', side: 'above', level: 'soft', enough: (n) => n.spanMs >= 60000 },
  cpCoverageMin: { measure: 'coverage', side: 'below', level: 'review', enough: (n) => n.expected >= 6 },
};

// O limiar `key` dispara com estas medidas (measures) e amostras (counts)?
export function signalFires(key, measures, counts, tuning = TUNING) {
  const s = SIGNALS[key];
  const v = measures[s.measure];
  if (v === null || v === undefined || !s.enough(counts)) return false;
  return s.side === 'below' ? v < tuning[key] : s.side === 'above' ? v > tuning[key] : v >= tuning[key];
}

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

// Hash encadeado do log: cada ponto de controle compromete o jogador com tudo
// o que ele digitou até ali.
export const chainHash = (prev, entries) => createHash('sha256').update(prev).update(JSON.stringify(entries)).digest('hex');

// O que os pontos de controle dizem. Durante a partida o cliente manda o log
// aos poucos e o servidor anota quando cada trecho chegou. Isso amarra a
// partida ao relógio de verdade: jogar em câmera lenta atrasa todos os
// trechos, e voltar atrás para refazer um pedaço muda um log já entregue.
// Aqui só se mede; os limiares são comparados no julgamento.
function checkpointMeasures({ log, ticks, checkpoints, issuedAt, lateMs }) {
  const hard = [];
  const n = checkpoints.length;
  const expected = Math.floor(ticks / CHECKPOINT_TICKS);

  // 1. o log final tem de começar exatamente pelo que foi entregue antes
  let hash = '';
  let pos = 0;
  let rewritten = false;
  for (const c of checkpoints) {
    if (c.count < pos || c.count > log.length) rewritten = true;
    else {
      hash = chainHash(hash, log.slice(pos, c.count));
      // e nada pode aparecer depois num tick anterior ao do ponto de controle
      if (hash !== c.hash || (c.count < log.length && log[c.count][0] < c.tick) || c.tick > ticks) rewritten = true;
      pos = c.count;
    }
    if (rewritten) break;
  }
  if (rewritten) hard.push('log diferente do enviado durante a partida');

  // 2. relógio: quanto cada ponto de controle chegou depois da hora em que
  //    aquele tick deveria ter acontecido. Numa partida normal o atraso é
  //    quase constante e só dá um salto quando o jogador pausa.
  const lags = checkpoints.map((c) => c.at - issuedAt - c.tick * MS);
  if (lags.some((l) => l < -2000)) hard.push('ponto de controle adiantado em relação ao relógio');
  let late = 0;
  let drift = 0;
  for (let i = 1; i < n; i++) {
    const d = lags[i] - lags[i - 1];
    if (d > lateMs) late++;
    else drift += d;
  }
  const spanMs = n >= 2 ? (checkpoints[n - 1].tick - checkpoints[0].tick) * MS : 0;
  const driftShare = spanMs >= 60000 ? drift / spanMs : 0;

  return {
    hard,
    // fatia de trechos com pausa, atraso acumulado fora das pausas e fatia
    // dos pontos de controle esperados que chegou
    measures: { lateShare: n > 1 ? late / (n - 1) : 0, driftShare, coverage: expected ? n / expected : null },
    counts: { checkpoints: n, late, spanMs, expected },
    metrics: { pontosDeControle: `${n}/${expected}`, trechosComPausa: late, atrasoSemPausa: round(driftShare, 3) },
  };
}

// Formato do envio. Devolve a mensagem de erro ou null.
export function shapeError({ mode, log, ticks }) {
  if (mode !== 'campaign' && mode !== 'endless') return 'modo inválido';
  if (!Number.isInteger(ticks) || ticks < 1 || ticks > LIMITS.maxTicks) return 'duração inválida';
  if (!Array.isArray(log) || log.length > LIMITS.maxLog) return 'log inválido';
  if (log.length > LIMITS.keysBase + (ticks / TICK_RATE) * LIMITS.keysPerSecond) return 'teclas demais para a duração da partida';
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
// checkpoints: [{ tick, count, hash, at }] recebidos durante a partida, com
// issuedAt = quando a seed foi entregue. Sem eles a parte do relógio por
// trecho é pulada (testes e ferramentas).
// client: { verdict, review } do relatório do navegador.
// tuning: os limiares; fora da calibração são sempre os do ambiente.
export function judgeRun({ mode, seed, log, ticks, elapsedMs, client, history = [], checkpoints = null, issuedAt = 0, tuning = TUNING }) {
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
  const review = []; // sozinho já manda a partida para revisão manual

  // ---------- medidas ----------

  // Ritmo de digitação. Só contam os intervalos dentro de um mesmo alvo: as
  // pausas entre um alvo e outro variam para qualquer um, inclusive para um
  // bot que espera o próximo inimigo, e esconderiam um metrônomo.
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
  let peak = 0;
  for (let i = 0, j = 0; i < keys.length; i++) {
    while (keys[i][0] - keys[j][0] > TICK_RATE * 5) j++;
    peak = Math.max(peak, i - j + 1);
  }
  const fastLocks = locks.filter((l) => l < tuning.fastLockMs).length;
  // A conta: ritmo desta partida e o habitual das últimas aceitas.
  const pace = gapMean ? TICK_RATE / gapMean : null;
  const usual = history.length >= 3 ? median(history) : null;
  // Só medido, sem punir: o erro de gente costuma cair numa tecla vizinha, mas
  // neste jogo muito erro vem de mirar no bug errado. Fica registrado para
  // calibrar com partidas reais antes de virar sinal.
  const slips = misses.map((e) => fingerSlip(e.expected, e.got)).filter((s) => s !== null);

  const m = {
    cv: gapMean ? std(gaps) / gapMean : null, // variação do ritmo
    modeShare: gaps.length ? Math.max(...counts.values()) / gaps.length : 0, // fatia dos intervalos no valor mais comum
    peakCps: peak / 5, // pico sustentado por 5 s
    fastShare: locks.length ? fastLocks / locks.length : 0,
    // O que um atraso sorteado não imita. Gente tem pausas (a distribuição
    // dos intervalos tem cauda), demora mais num caractere com Shift do que
    // numa letra e gasta um tempo para achar o próximo alvo. Um bot que só
    // sorteia o intervalo trata todas as teclas do mesmo jeito.
    skew: gaps.length >= 3 ? skewness(gaps) : null,
    shiftRatio: lower.length && shifted.length ? mean(shifted) / mean(lower) : null,
    switchRatio: switches.length && gapMean ? mean(switches) / gapMean : null,
    paceRatio: pace && usual ? pace / usual : null,
    slipShare: slips.length ? slips.filter(Boolean).length / slips.length : null,
  };
  const n = { gaps: gaps.length, locks: locks.length, lower: lower.length, shifted: shifted.length, switches: switches.length, history: history.length, slips: slips.length };

  // Pontos de controle: o relógio de cada trecho e o log entregue aos poucos.
  let cpMetrics = {};
  if (checkpoints) {
    const cp = checkpointMeasures({ log, ticks: summary.ticks, checkpoints, issuedAt, lateMs: tuning.cpLateMs });
    hard.push(...cp.hard);
    Object.assign(m, cp.measures);
    Object.assign(n, cp.counts);
    cpMetrics = cp.metrics;
  }
  const fires = (key) => signalFires(key, m, n, tuning);

  // ---------- sinais ----------

  // 1. relógio: a simulação anda a 60 ticks/s, então a partida não pode ter
  //    durado menos que o tempo real desde a entrega da seed.
  const needMs = summary.ticks * MS;
  if (tooFast(summary.ticks, elapsedMs)) hard.push('partida mais rápida que o relógio');
  if (elapsedMs > needMs * 1.25 + 180000) soft.push('pausas longas');

  // 2. ritmo de digitação
  if (fires('cvHard') || fires('modeHard')) hard.push('ritmo de máquina');
  else if (fires('cvSoft') || fires('modeSoft')) soft.push('ritmo regular demais');
  if (fires('peakHard')) hard.push('velocidade além do humano');
  else if (fires('peakSoft')) soft.push('velocidade muito alta');
  if (bursts > 5) hard.push('texto inserido em bloco');
  else if (bursts > 0) soft.push('texto inserido em bloco');
  if (fires('fastLockHard')) hard.push('reação instantânea');
  else if (fires('fastLockSoft')) soft.push('reação instantânea');
  if (keys.length >= 600 && summary.accuracy === 100 && keys.length / (summary.seconds || 1) > 8) soft.push('nenhum erro em alta velocidade');

  // 3. o que um atraso sorteado não imita
  if (fires('skewMin')) soft.push('intervalos simétricos demais');
  if (fires('shiftRatioMin')) soft.push('símbolos tão rápidos quanto letras');
  if (fires('switchRatioMin')) soft.push('troca de alvo sem pausa');

  // 4. a conta: ninguém passa a digitar muito mais rápido de uma partida para outra.
  if (fires('paceJump')) soft.push('ritmo muito acima do habitual da conta');

  // 5. armadilhas e iscas
  if (summary.trapsTyped >= 3) hard.push('digitou armadilhas repetidamente');
  else if (summary.trapsTyped === 2) soft.push('digitou armadilhas');
  const typed = keys.map(([, ch]) => ch).join('');
  if (typed.includes(CANARY)) hard.push('digitou a isca para agentes');
  if (DECOYS.some((d) => typed.includes(d))) hard.push('digitou uma isca que não aparece na tela');

  // 6. o que o navegador viu. Quem controla o navegador apaga este relatório;
  //    um bot que lê a tela e digita pelo sistema operacional não alcança a
  //    página, e as teclas dele chegam aqui como o navegador as recebeu.
  if (client?.verdict === 'bot') hard.push('o navegador detectou automação');
  else if (client?.verdict === 'suspect') soft.push('o navegador marcou a digitação');
  if (client?.review) review.push('teclas que não parecem vir de um teclado');

  // 7. pontos de controle
  if (fires('cpLateHard')) hard.push('partida em câmera lenta');
  else if (fires('cpLateSoft')) soft.push('pausas em muitos trechos');
  if (fires('cpDriftReview')) review.push('jogo bem mais lento que o relógio');
  else if (fires('cpDriftSoft')) soft.push('jogo mais lento que o relógio');
  // partida longa quase sem pontos de controle não tem como ser conferida
  if (fires('cpCoverageMin')) review.push('partida quase sem pontos de controle');

  return {
    ok: true,
    summary,
    verdict: hard.length ? 'bot' : soft.length >= 2 || review.length ? 'suspect' : 'human',
    hard,
    soft: [...soft, ...review],
    // medidas cruas e tamanho das amostras, para a calibração (não vão para o banco)
    measures: m,
    counts: n,
    metrics: {
      teclas: keys.length,
      intervalos: gaps.length,
      variacaoRitmo: round(m.cv, 3),
      intervaloMaisComum: round(m.modeShare, 3),
      picoCps: round(m.peakCps, 1),
      mirasRapidas: `${fastLocks}/${locks.length}`,
      blocos: bursts,
      assimetria: round(m.skew, 2),
      shiftSobreLetra: round(m.shiftRatio, 2),
      trocaSobreTecla: round(m.switchRatio, 2),
      trocas: switches.length,
      ritmoCps: round(pace, 2),
      ritmoHabitual: round(usual, 2),
      errosDeDedo: `${slips.filter(Boolean).length}/${slips.length}`,
      ...cpMetrics,
    },
  };
}
