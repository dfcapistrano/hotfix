// O juiz: o que ele recusa, o que deixa passar e o formato que aceita.
// Os limiares vêm sempre de DEFAULTS, para o resultado não depender do
// JUDGE_TUNING de quem roda os testes.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { DEFAULTS, LIMITS, SIGNALS, chainHash, judgeRun, shapeError, signalFires, tooFast } from '../server/judge.js';
import { calibrate, report } from '../server/calibrate.js';
import { CANARY, DECOYS } from '../src/content.js';
import { CHECKPOINT_TICKS, TICK_RATE } from '../src/sim.js';
import { checkpoints, idle, metronome, paster, sent, typesOnce, typist } from './helpers.js';

const MS = 1000 / TICK_RATE;
// Julga a partida como se tivesse sido enviada 3 s depois de acabar.
const judge = (sim, extra = {}) => judgeRun({ ...sent(sim), elapsedMs: sim.tick * MS + 3000, tuning: DEFAULTS, ...extra });

// ---------- formato ----------

test('formato do envio', () => {
  const ok = { mode: 'endless', ticks: 600, log: [[10, 'a'], [10, 'b'], [20, 'é']] };
  assert.equal(shapeError(ok), null);
  const bad = (over) => shapeError({ ...ok, ...over });
  assert.equal(bad({ mode: 'daily' }), 'modo inválido'); // o juiz só conhece os modos da simulação
  assert.equal(bad({ mode: 'practice' }), 'modo inválido');
  for (const ticks of [0, -1, 1.5, '600', null, LIMITS.maxTicks + 1]) assert.equal(bad({ ticks }), 'duração inválida');
  for (const log of [null, 'abc', {}, [[1]], [[1, 'a', 2]], ['a'], [[1, 'ab']], [[1, '']], [[1, 7]]]) assert.equal(bad({ log }), 'log inválido', JSON.stringify(log));
  assert.equal(bad({ log: [[20, 'a'], [10, 'b']] }), 'log fora de ordem');
  assert.equal(bad({ log: [[601, 'a']] }), 'log fora de ordem');
  assert.equal(bad({ log: [[1.5, 'a']] }), 'log fora de ordem');
});

test('teto de teclas pela duração da partida', () => {
  const keys = (n) => Array.from({ length: n }, () => [1, 'a']);
  const limit = LIMITS.keysBase + 10 * LIMITS.keysPerSecond; // partida de 10 s
  assert.equal(shapeError({ mode: 'endless', ticks: 600, log: keys(limit) }), null);
  assert.equal(shapeError({ mode: 'endless', ticks: 600, log: keys(limit + 1) }), 'teclas demais para a duração da partida');
  // nem uma partida de uma hora chega ao teto absoluto do log
  assert.ok(LIMITS.keysBase + 3600 * LIMITS.keysPerSecond <= LIMITS.maxLog);
});

test('partida mais rápida que o relógio', () => {
  assert.equal(tooFast(6000, 100000), false); // 100 s de jogo em 100 s
  assert.equal(tooFast(6000, 96000), false); // dentro da folga
  assert.equal(tooFast(6000, 90000), true);
  assert.equal(tooFast(6000, 0), true);
  assert.equal(tooFast(60, 0), false); // partida de 1 s cabe na folga da rede
});

// ---------- veredito ----------

test('partida sem nenhuma tecla é aceita', () => {
  const v = judge(idle({ seed: 9 }));
  assert.equal(v.ok, true);
  assert.equal(v.verdict, 'human');
  assert.deepEqual([v.hard, v.soft], [[], []]);
});

test('o placar sai da simulação, não do envio', () => {
  const sim = typist({ seed: 5 });
  const v = judge(sim);
  assert.deepEqual(v.summary, sim.summary());
});

test('digitação irregular, com pausas e erros, não é recusada', () => {
  for (const sim of [typist({ seed: 5 }), typist({ seed: 11, player: 2 }), typist({ mode: 'campaign', seed: 7 })]) {
    const v = judge(sim);
    assert.equal(v.ok, true);
    assert.deepEqual(v.hard, []);
    assert.equal(v.verdict, 'human', v.soft.join('; '));
  }
});

test('metrônomo é recusado', () => {
  for (const sim of [metronome({ seed: 3, every: 8 }), metronome({ mode: 'campaign', seed: 7, every: 6 })]) {
    const v = judge(sim);
    assert.equal(v.verdict, 'bot');
    assert.ok(v.hard.includes('ritmo de máquina'), v.hard.join('; '));
    assert.equal(v.metrics.variacaoRitmo, 0);
  }
});

test('texto colado em bloco é recusado', () => {
  const v = judge(paster({ seed: 3 }));
  assert.equal(v.verdict, 'bot');
  assert.ok(v.hard.includes('texto inserido em bloco'), v.hard.join('; '));
});

test('quem digita uma isca é recusado', () => {
  const canary = judge(typesOnce({ seed: 9, text: CANARY }));
  assert.ok(canary.hard.includes('digitou a isca para agentes'));
  const decoy = judge(typesOnce({ seed: 9, text: DECOYS[0] }));
  assert.ok(decoy.hard.includes('digitou uma isca que não aparece na tela'));
});

test('partida enviada antes de o relógio permitir é recusada', () => {
  const sim = typist({ seed: 5 });
  const v = judge(sim, { elapsedMs: (sim.tick * MS) / 2 });
  assert.equal(v.verdict, 'bot');
  assert.ok(v.hard.includes('partida mais rápida que o relógio'));
});

test('pausa muito longa pesa, mas sozinha não tira do ranking', () => {
  const sim = typist({ seed: 11, player: 2 });
  const v = judge(sim, { elapsedMs: sim.tick * MS * 1.25 + 181000 });
  assert.deepEqual(v.soft, ['pausas longas']);
  assert.equal(v.verdict, 'human');
});

test('o relatório do navegador só agrava', () => {
  const sim = typist({ seed: 11, player: 2 });
  assert.equal(judge(sim, { client: { verdict: 'human', review: false } }).verdict, 'human');
  assert.equal(judge(sim, { client: { verdict: 'bot', review: false } }).verdict, 'bot');
  assert.equal(judge(sim, { client: { verdict: 'human', review: true } }).verdict, 'suspect');
  // e não salva uma partida que o log condena
  assert.equal(judge(metronome({ seed: 3 }), { client: { verdict: 'human', review: false } }).verdict, 'bot');
});

test('ritmo muito acima do habitual da conta pesa', () => {
  const sim = typist({ seed: 5 });
  const pace = judge(sim).metrics.ritmoCps;
  assert.ok(judge(sim, { history: [pace / 2, pace / 2, pace / 2] }).soft.includes('ritmo muito acima do habitual da conta'));
  assert.ok(!judge(sim, { history: [pace, pace, pace] }).soft.includes('ritmo muito acima do habitual da conta'));
  assert.ok(!judge(sim, { history: [pace / 2, pace / 2] }).soft.includes('ritmo muito acima do habitual da conta')); // histórico curto não vale
});

// ---------- log que não é desta partida ----------

test('log de outra seed não é aceito', () => {
  const run = sent(typist({ seed: 5 }));
  assert.equal(judge({ ...run, seed: 6, tick: run.ticks, mode: 'endless' }).ok, false);
});

test('partida cortada antes do fim não é aceita', () => {
  const sim = idle({ seed: 9 });
  const v = judgeRun({ ...sent(sim), ticks: sim.tick - 60, elapsedMs: sim.tick * MS, tuning: DEFAULTS });
  assert.deepEqual(v, { ok: false, error: 'partida incompleta' });
});

test('tecla depois do fim não é aceita', () => {
  const run = sent(idle({ seed: 9 }));
  const v = judgeRun({ ...run, log: [[run.ticks, 'a']], elapsedMs: run.ticks * MS, tuning: DEFAULTS });
  assert.deepEqual(v, { ok: false, error: 'o log não corresponde a esta partida' });
});

// ---------- pontos de controle ----------

test('pontos de controle em dia não mudam o veredito', () => {
  const sim = typist({ seed: 11, player: 2 });
  const cps = checkpoints(sent(sim), 1000);
  assert.ok(cps.length >= 6);
  const v = judge(sim, { checkpoints: cps, issuedAt: 1000 });
  assert.equal(v.verdict, 'human', [...v.hard, ...v.soft].join('; '));
  assert.equal(v.metrics.pontosDeControle, `${cps.length}/${cps.length}`);
});

test('log diferente do que foi entregue durante a partida é recusado', () => {
  const sim = typist({ seed: 11, player: 2 });
  const run = sent(sim);
  const cps = checkpoints(run, 0);
  // o primeiro trecho já estava comprometido por hash: trocar uma tecla dele aparece
  const log = run.log.map((e) => [...e]);
  log[0][1] = log[0][1] === 'q' ? 'w' : 'q';
  const v = judgeRun({ ...run, log, elapsedMs: run.ticks * MS + 3000, checkpoints: cps, tuning: DEFAULTS });
  assert.ok(!v.ok || v.hard.includes('log diferente do enviado durante a partida'));
  // hash certo, mas contando teclas que o log final não tem
  const longer = cps.map((c, i) => (i === cps.length - 1 ? { ...c, count: run.log.length + 1 } : c));
  assert.ok(judge(sim, { checkpoints: longer }).hard.includes('log diferente do enviado durante a partida'));
});

test('partida em câmera lenta é recusada', () => {
  const sim = typist({ seed: 11, player: 2 });
  // cada trecho de 10 s de jogo levou 14 s de relógio
  const slow = checkpoints(sent(sim), 0, (k) => 50 + k * 4000);
  const v = judge(sim, { checkpoints: slow, elapsedMs: sim.tick * MS * 1.4 + 3000 });
  assert.ok(v.hard.includes('partida em câmera lenta'), [...v.hard, ...v.soft].join('; '));
});

test('ponto de controle adiantado em relação ao relógio é recusado', () => {
  const sim = typist({ seed: 11, player: 2 });
  const early = checkpoints(sent(sim), 0, () => -5000);
  assert.ok(judge(sim, { checkpoints: early }).hard.includes('ponto de controle adiantado em relação ao relógio'));
});

test('partida longa quase sem pontos de controle vai para revisão', () => {
  const sim = typist({ seed: 11, player: 2 });
  const v = judge(sim, { checkpoints: checkpoints(sent(sim), 0).slice(0, 2) });
  assert.equal(v.verdict, 'suspect');
  assert.ok(v.soft.includes('partida quase sem pontos de controle'));
});

test('metade final da partida sem pontos de controle vai para revisão', () => {
  const sim = typist({ seed: 11, player: 2 });
  const cps = checkpoints(sent(sim), 0);
  // exatamente metade dos esperados: a cobertura por contagem ainda passa
  const half = cps.slice(0, Math.ceil(cps.length / 2));
  const v = judge(sim, { checkpoints: half });
  assert.ok(!v.soft.includes('partida quase sem pontos de controle'));
  assert.ok(v.soft.includes('trecho longo sem ponto de controle'), v.soft.join('; '));
  assert.equal(v.verdict, 'suspect');
});

// Os pontos de controle de um cliente que só mandou os de índice `keep(i)`:
// o hash encadeado é refeito, como o servidor o teria calculado.
function only(run, keep) {
  let hash = '';
  let pos = 0;
  return checkpoints(run, 0)
    .filter((_, i) => keep(i))
    .map((c) => {
      hash = chainHash(hash, run.log.slice(pos, c.count));
      pos = c.count;
      return { ...c, hash };
    });
}

test('trecho longo sem ponto de controle no meio vai para revisão', () => {
  const sim = typist({ seed: 11, player: 2 });
  const v = judge(sim, { checkpoints: only(sent(sim), (i) => i < 2 || i >= 5) });
  assert.ok(v.soft.includes('trecho longo sem ponto de controle'), v.soft.join('; '));
  assert.equal(v.verdict, 'suspect');
  // um ponto de controle perdido na rede (trecho de 20 s) não basta
  const lost = judge(sim, { checkpoints: only(sent(sim), (i) => i !== 3) });
  assert.equal(lost.verdict, 'human', [...lost.hard, ...lost.soft].join('; '));
});

test('partida jogada antes de começar no relógio vai para revisão', () => {
  const sim = typist({ seed: 11, player: 2 });
  // a seed chegou e o log só começou a ser transmitido 10 min depois, em ritmo de jogo
  const late = checkpoints(sent(sim), 0, () => 600000);
  const v = judge(sim, { checkpoints: late, elapsedMs: sim.tick * MS + 603000 });
  assert.ok(v.soft.includes('partida começou bem depois de emitida'), v.soft.join('; '));
  assert.equal(v.verdict, 'suspect');
});

test('envio atrasado de partida sem ponto de controle não conta como começo atrasado', () => {
  // envio saindo 40 s depois do fim, sem nenhum ponto de controle
  const sim = typist({ seed: 11, player: 2 });
  const v = judge(sim, { checkpoints: [], elapsedMs: sim.tick * MS + 40000 });
  assert.equal(v.measures.startLagMs, null);
  assert.ok(!v.soft.includes('partida começou bem depois de emitida'), v.soft.join('; '));
  // segurar os pontos de controle não escapa: a partida mais curta passa de
  // três trechos, e o trecho sem ponto de controle já manda para revisão
  assert.ok(idle().tick >= 3 * CHECKPOINT_TICKS);
  assert.ok(v.soft.includes('trecho longo sem ponto de controle'), v.soft.join('; '));
});

test('duas pausas longas somando mais de 2 min vão para revisão', () => {
  const sim = typist({ seed: 11, player: 2 });
  // duas pausas de 70 s: só dois trechos atrasados, abaixo do mínimo dos sinais por contagem
  const lag = (k) => 50 + (k >= 3 ? 70000 : 0) + (k >= 6 ? 70000 : 0);
  const v = judge(sim, { checkpoints: checkpoints(sent(sim), 0, lag), elapsedMs: sim.tick * MS + 143000 });
  assert.ok(v.soft.includes('pausas somam muito tempo'), v.soft.join('; '));
  assert.equal(v.verdict, 'suspect');
  // uma pausa de 30 s continua livre
  const short = (k) => 50 + (k >= 3 ? 30000 : 0);
  const ok = judge(sim, { checkpoints: checkpoints(sent(sim), 0, short), elapsedMs: sim.tick * MS + 33000 });
  assert.equal(ok.verdict, 'human', [...ok.hard, ...ok.soft].join('; '));
});

test('pausa depois do último ponto de controle também conta', () => {
  const sim = typist({ seed: 11, player: 2 });
  const v = judge(sim, { checkpoints: checkpoints(sent(sim), 0), elapsedMs: sim.tick * MS + 180000 });
  assert.ok(v.soft.includes('pausas somam muito tempo'), v.soft.join('; '));
});

test('acelerar um trecho não apaga a câmera lenta de outro', () => {
  const sim = typist({ seed: 11, player: 2 });
  // trechos alternando 1,4 s mais lentos e 1,4 s mais rápidos: a soma dá zero
  const v = judge(sim, { checkpoints: checkpoints(sent(sim), 0, (k) => 50 + (k % 2) * 1400) });
  assert.ok(v.soft.includes('jogo mais lento que o relógio'), v.soft.join('; '));
});

test('hash encadeado: depende da ordem e do que veio antes', () => {
  const a = [[1, 'a']];
  const b = [[2, 'b']];
  assert.equal(chainHash('', a), chainHash('', a));
  assert.notEqual(chainHash('', a), chainHash('', b));
  assert.notEqual(chainHash(chainHash('', a), b), chainHash(chainHash('', b), a));
  assert.match(chainHash('', []), /^[0-9a-f]{64}$/);
});

// ---------- limiares ----------

test('todo sinal tem limiar padrão e um nível conhecido', () => {
  for (const [key, s] of Object.entries(SIGNALS)) {
    assert.ok(key in DEFAULTS, key);
    assert.ok(['below', 'above', 'from'].includes(s.side), key);
    assert.ok(['hard', 'soft', 'review'].includes(s.level), key);
  }
  for (const value of Object.values(DEFAULTS)) assert.ok(Number.isFinite(value));
});

test('um sinal só dispara do lado certo e com amostra suficiente', () => {
  const t = { ...DEFAULTS, cvHard: 0.12, peakHard: 18, cpLateHard: 0.3 };
  assert.equal(signalFires('cvHard', { cv: 0.1 }, { gaps: 120 }, t), true);
  assert.equal(signalFires('cvHard', { cv: 0.12 }, { gaps: 120 }, t), false); // abaixo, não igual
  assert.equal(signalFires('cvHard', { cv: 0.1 }, { gaps: 119 }, t), false); // amostra pequena
  assert.equal(signalFires('cvHard', { cv: null }, { gaps: 500 }, t), false); // sem medida
  assert.equal(signalFires('peakHard', { peakCps: 18.2 }, {}, t), true);
  assert.equal(signalFires('peakHard', { peakCps: 18 }, {}, t), false);
  assert.equal(signalFires('cpLateHard', { lateShare: 0.3 }, { checkpoints: 6, late: 4 }, t), true); // a partir de
});

test('JUDGE_TUNING troca só limiares conhecidos e ignora JSON quebrado', () => {
  // Os limiares são lidos do ambiente quando o módulo carrega: só outro
  // processo mostra o efeito. O juiz avisa no console; o JSON é a última linha.
  const tuning = (value) => {
    const out = execFileSync(process.execPath, ['--input-type=module', '-e', "const m = await import('./server/judge.js'); console.log(JSON.stringify(m.TUNING));"], {
      cwd: new URL('..', import.meta.url),
      env: { ...process.env, JUDGE_TUNING: value },
      stdio: ['ignore', 'pipe', 'ignore'],
      encoding: 'utf8',
    });
    return JSON.parse(out.trim().split('\n').pop());
  };
  assert.deepEqual(tuning('{"cvHard":0.14,"inventado":1,"cvSoft":"0.3"}'), { ...DEFAULTS, cvHard: 0.14 });
  assert.deepEqual(tuning('{quebrado'), DEFAULTS);
});

// ---------- calibração ----------

const asRun = (sim, userId, status = 'accepted') => ({ userId, ...sent(sim), elapsedMs: sim.tick * MS + 3000, checkpoints: null, issuedAt: 0, status, reviewed: false, client: null });

test('calibração: com pouca partida não sugere nada', () => {
  const c = calibrate([asRun(typist({ seed: 5 }), 1), asRun(metronome({ seed: 3 }), 2, 'rejected')], DEFAULTS);
  assert.equal(c.total, 2);
  assert.equal(c.people, 1);
  assert.equal(c.rejected, 1);
  assert.equal(c.rows.length, Object.keys(SIGNALS).length);
  assert.ok(c.rows.every((r) => r.suggestion === null));
  assert.deepEqual(c.suggested, {});
  assert.ok(report(c).includes('Nada a trocar com a amostra de hoje.'));
});

test('calibração: partida quase sem tecla fica fora da amostra', () => {
  // 6 contas deixando a prod cair sem digitar: pico de velocidade 0 em todas
  const runs = [];
  for (let user = 1; user <= 6; user++) for (let g = 0; g < 6; g++) runs.push(asRun(idle({ seed: user * 100 + g }), user));
  const c = calibrate(runs, DEFAULTS);
  assert.equal(c.people, 36);
  assert.equal(c.rows.find((r) => r.key === 'peakSoft').n, 0);
  assert.deepEqual(c.suggested, {});
});

test('calibração: limiar que recusa nunca é apertado', () => {
  // 6 contas, 6 partidas cada, todas aceitas
  const runs = [];
  for (let user = 1; user <= 6; user++) for (let g = 0; g < 6; g++) runs.push(asRun(typist({ seed: user * 100 + g, player: user, playTicks: TICK_RATE * 60 }), user));
  const c = calibrate(runs, DEFAULTS);
  assert.equal(c.people, 36);
  const side = (row, value) => (row.side === 'below' ? value <= row.current : value >= row.current); // igual ou mais frouxo
  let withSuggestion = 0;
  for (const row of c.rows) {
    if (row.suggestion === null) continue;
    withSuggestion++;
    if (row.level === 'hard') assert.ok(side(row, row.suggestion), `${row.key}: ${row.current} -> ${row.suggestion}`);
    // com só 6 contas, nenhuma borda de limiar que recusa tem as 10 que ele pede
    if (row.level === 'hard') assert.equal(row.suggestion, row.current, row.key);
    if (row.loosens) assert.ok(row.edgeAccounts.length >= 3, row.key);
  }
  assert.ok(withSuggestion > 0, 'a amostra tinha de bastar para alguma sugestão');
  assert.ok(Array.isArray(report({ ...c, names: {} })));
});
