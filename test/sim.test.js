// A simulação: o que o ranking inteiro supõe é que (modo, seed, log) dá
// sempre o mesmo placar, em qualquer máquina.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Sim, SIM_VERSION, TICK_RATE, FIELD, RELEASE, HEAT, CHAIN, gradeFor, replay, runLog } from '../src/sim.js';
import { makeRng } from '../src/rng.js';
import { idle, metronome, sent, typist } from './helpers.js';

// Partidas de referência. Se um destes números mudou, um mesmo log passou a
// dar outro placar: se foi de propósito, suba SIM_VERSION em src/sim.js e
// atualize a tabela (e a versão aqui); se não foi, a mudança quebrou o ranking.
const GOLDEN = {
  version: 3,
  runs: [
    ['ninguém digita, infinito', () => idle({ mode: 'endless', seed: 12345 }), { ticks: 3390, score: 150, kills: 0, stage: 5 }],
    ['ninguém digita, campanha', () => idle({ mode: 'campaign', seed: 7 }), { ticks: 6310, score: 0, kills: 0, stage: 1 }],
    ['metrônomo, infinito', () => metronome({ mode: 'endless', seed: 3, every: 8 }), { ticks: 9229, score: 81993, kills: 30, stage: 9 }],
    ['metrônomo, campanha', () => metronome({ mode: 'campaign', seed: 7, every: 6 }), { ticks: 14015, score: 46357, kills: 19, stage: 2 }],
    ['digitador, infinito', () => typist({ mode: 'endless', seed: 5 }), { ticks: 8386, score: 11019, kills: 25, stage: 9 }],
  ],
};

test('partidas de referência dão o placar de sempre', () => {
  assert.equal(SIM_VERSION, GOLDEN.version, 'SIM_VERSION mudou: refaça a tabela GOLDEN deste arquivo');
  for (const [name, play, want] of GOLDEN.runs) {
    const s = play().summary();
    assert.deepEqual({ ticks: s.ticks, score: s.score, kills: s.kills, stage: s.stage }, want, name);
  }
});

test('refazer a partida pelo log chega ao mesmo resumo', () => {
  for (const sim of [idle({ seed: 9 }), metronome({ seed: 4 }), typist({ seed: 21 }), typist({ mode: 'campaign', seed: 8 })]) {
    const again = runLog(sent(sim));
    assert.equal(again.consumed, true);
    assert.equal(again.sim.done, true);
    assert.deepEqual(again.sim.summary(), sim.summary());
    assert.deepEqual(replay(sent(sim)), sim.summary());
  }
});

test('seeds diferentes dão partidas diferentes', () => {
  assert.notDeepEqual(idle({ seed: 1 }).summary(), idle({ seed: 2 }).summary());
});

test('tecla depois do fim da partida não cabe no log', () => {
  const sim = typist({ seed: 21 });
  const run = sent(sim);
  assert.equal(runLog({ ...run, log: [...run.log, [run.ticks, 'a']] }).consumed, false);
});

test('com menos ticks do que a partida durou ela fica incompleta', () => {
  const run = sent(idle({ seed: 9 }));
  assert.equal(runLog({ ...run, ticks: run.ticks - 60 }).sim.done, false);
});

test('a simulação não usa relógio, acaso do sistema nem DOM', () => {
  for (const file of ['src/sim.js', 'src/rng.js']) {
    const code = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8').replace(/\/\/.*$/gm, '');
    const found = code.match(/\b(Math\.random|Date|performance|document|window|globalThis|setTimeout|setInterval|crypto|fetch)\b/);
    assert.equal(found, null, `${file} usa ${found?.[0]}`);
  }
});

test('o gerador de acaso é determinístico e fica entre 0 e 1', () => {
  const a = makeRng(42);
  const b = makeRng(42);
  const values = Array.from({ length: 1000 }, () => a.next());
  assert.deepEqual(values, Array.from({ length: 1000 }, () => b.next()));
  assert.ok(values.every((x) => x >= 0 && x < 1));
  assert.notEqual(makeRng(1).next(), makeRng(2).next());
  const r = makeRng(7);
  for (let i = 0; i < 100; i++) {
    const x = r.range(3, 5);
    assert.ok(x >= 3 && x < 5);
    assert.ok(['a', 'b', 'c'].includes(r.pick(['a', 'b', 'c'])));
  }
});

test('nota do combo pelo ritmo', () => {
  assert.equal(gradeFor(9, 1).grade, 'C'); // curto demais, por mais rápido que seja
  assert.equal(gradeFor(20, 60).grade, 'S'); // 19 cps
  assert.equal(gradeFor(20, 200).grade, 'A'); // 5,7 cps
  assert.equal(gradeFor(20, 240).grade, 'B'); // 4,75 cps
  assert.equal(gradeFor(20, 600).grade, 'C'); // 1,9 cps
});

// ---------- regras, com inimigos postos à mão ----------

// Uma partida já fora da introdução e sem inimigo nenhum.
function arena(mode = 'endless') {
  const sim = new Sim({ mode, seed: 1 });
  while (sim.phase === 'intro') sim.step();
  sim.enemies = [];
  return sim;
}
function foe(sim, props) {
  const e = { id: sim.nextId++, kind: 'word', text: 'ab', lang: 'html', lane: 0, x: 600, width: 100, speed: 0, progress: 0, floor: 0, alive: true, seen: false, lockableTick: 1, lockTick: 0, lockProgress: 0, ...props };
  sim.enemies.push(e);
  return e;
}
const type = (sim, text) => [...text].forEach((ch) => sim.input(ch));

test('tecla na introdução entra no log e não faz nada', () => {
  const sim = new Sim({ mode: 'endless', seed: 1 });
  sim.input('a');
  assert.deepEqual(sim.log, [[0, 'a']]);
  assert.equal(sim.stats.errors, 0);
});

test('acertar uma palavra: 10 por tecla e 5 por caractere ao destruir', () => {
  const sim = arena();
  foe(sim, { text: 'ab' });
  type(sim, 'ab');
  assert.equal(sim.score, 30);
  assert.equal(sim.stats.kills, 1);
  assert.equal(sim.enemies.length, 0);
  assert.equal(sim.target, null);
});

test('errar zera a sequência e conta o erro', () => {
  const sim = arena();
  foe(sim, { text: 'abc' });
  type(sim, 'ab');
  assert.equal(sim.streak, 2);
  sim.input('x');
  assert.equal(sim.streak, 0);
  assert.equal(sim.stats.errors, 1);
  assert.equal(sim.target.progress, 2); // o erro não desfaz o que já foi digitado
});

test('soltar o alvo devolve o progresso', () => {
  const sim = arena();
  const e = foe(sim, { text: 'abc' });
  type(sim, 'ab');
  sim.input(RELEASE);
  assert.equal(sim.target, null);
  assert.equal(e.progress, 0);
});

test('armadilha digitada até o fim tira 15 da prod', () => {
  const sim = arena();
  foe(sim, { kind: 'trap', text: 'rm' });
  type(sim, 'rm');
  assert.equal(sim.integrity, 85);
  assert.equal(sim.stats.trapsTyped, 1);
});

test('armadilha só vira alvo se nada mais começar com o caractere', () => {
  const sim = arena();
  foe(sim, { kind: 'trap', text: 'rm', x: 300 }); // mais adiantada
  const word = foe(sim, { text: 'run', x: 900 });
  sim.input('r');
  assert.equal(sim.target, word);
});

test('entre dois bugs com o mesmo caractere, mira o mais adiantado', () => {
  const sim = arena();
  foe(sim, { text: 'ab', x: 900 });
  const near = foe(sim, { text: 'ac', x: 300 });
  sim.input('a');
  assert.equal(sim.target, near);
});

test('bug que ainda não entrou na tela não pode ser mirado', () => {
  const sim = arena();
  foe(sim, { text: 'ab', lockableTick: -1 });
  sim.input('a');
  assert.equal(sim.target, null);
  assert.equal(sim.stats.errors, 1);
});

test('comando do bem cura sem passar de 100', () => {
  const sim = arena();
  sim.integrity = 50;
  foe(sim, { kind: 'boon', text: 'ok', effect: 'heal' });
  type(sim, 'ok');
  assert.equal(sim.integrity, 64);
  sim.integrity = 95;
  foe(sim, { kind: 'boon', text: 'ok', effect: 'heal' });
  type(sim, 'ok');
  assert.equal(sim.integrity, 100);
});

test('comando do bem de congelar para os bugs por 4 segundos', () => {
  const sim = arena();
  foe(sim, { kind: 'boon', text: 'ok', effect: 'freeze' });
  type(sim, 'ok');
  const e = foe(sim, { text: 'ab', speed: 100 });
  for (let i = 0; i < 240; i++) sim.step();
  assert.equal(e.x, 600);
  sim.step();
  assert.ok(e.x < 600);
});

test('bug que chega à prod tira integridade; armadilha que passa não', () => {
  const sim = arena();
  foe(sim, { text: 'ab', x: FIELD.baseX + 0.5, speed: 60 });
  sim.step();
  assert.equal(sim.integrity, 92);
  assert.equal(sim.stats.breaches, 1);
  foe(sim, { kind: 'trap', text: 'rm', x: FIELD.baseX + 0.5, speed: 60 });
  sim.step();
  assert.equal(sim.integrity, 92);
  assert.equal(sim.stats.trapsDodged, 1);
});

test('a partida acaba quando a integridade chega a zero', () => {
  const sim = arena();
  sim.integrity = 8;
  foe(sim, { text: 'ab', x: FIELD.baseX + 0.5, speed: 60 });
  sim.step();
  assert.equal(sim.done, true);
  assert.equal(sim.won, false);
  const tick = sim.tick;
  sim.step();
  sim.input('a');
  assert.equal(sim.tick, tick); // depois do fim nada anda
  assert.equal(sim.log.length, 0);
});

test('o multiplicador sobe a cada 25 acertos e para em 8', () => {
  const sim = arena();
  foe(sim, { text: 'a'.repeat(300), kind: 'expr' });
  type(sim, 'a'.repeat(24));
  assert.equal(sim.mult, 1);
  sim.input('a');
  assert.equal(sim.mult, 2);
  type(sim, 'a'.repeat(200));
  assert.equal(sim.mult, 8);
});

// ---------- combo: multiplicador, nota da função e corrente ----------

// Digita `text` uma tecla a cada `every` ticks.
function typeSlowly(sim, text, every) {
  for (const ch of text) {
    sim.input(ch);
    for (let i = 0; i < every; i++) sim.step();
  }
}
const drops = (sim) => sim.events.filter((e) => e.type === 'drop');

test('um erro derruba o multiplicador um nível só', () => {
  const sim = arena();
  foe(sim, { text: 'a'.repeat(300), kind: 'expr' });
  type(sim, 'a'.repeat(60)); // ×3
  assert.equal(sim.mult, 3);
  sim.input('x');
  assert.equal(sim.mult, 2);
  assert.equal(sim.streak, 0); // a sequência zera; o multiplicador, não
  assert.deepEqual(drops(sim).at(-1), { type: 'drop', cause: 'miss', lost: 60, from: 3, mult: 2 });
  type(sim, 'a'.repeat(200)); // ×8, onde o calor para de subir
  assert.equal(sim.mult, 8);
  sim.input('x');
  assert.equal(sim.mult, 7);
  sim.input('x');
  sim.input('x');
  assert.equal(sim.mult, 5);
  assert.equal(sim.maxMult, 8);
});

test('no ×1 o erro só zera a sequência', () => {
  const sim = arena();
  foe(sim, { text: 'abc' });
  sim.input('a');
  sim.input('x');
  assert.equal(sim.mult, 1);
  assert.equal(sim.heat, 0);
});

test('bug na prod e armadilha digitada derrubam até ×1', () => {
  const sim = arena();
  foe(sim, { text: 'a'.repeat(300), kind: 'expr' });
  type(sim, 'a'.repeat(80));
  foe(sim, { text: 'zz', x: FIELD.baseX + 0.5, speed: 60, lane: 3 });
  sim.step();
  assert.equal(sim.mult, 1);
  assert.equal(drops(sim).at(-1).from, 4);

  const trap = arena();
  foe(trap, { text: 'a'.repeat(300), kind: 'expr' });
  type(trap, 'a'.repeat(80));
  trap.input(RELEASE);
  foe(trap, { kind: 'trap', text: 'rm' });
  type(trap, 'rm');
  assert.equal(trap.mult, 1);
});

test('nota S na função sobe o multiplicador um nível; nota A, meio', () => {
  const s = arena();
  foe(s, { kind: 'snippet', text: 'a'.repeat(20) });
  type(s, 'a'.repeat(20)); // tudo no mesmo tick: S
  assert.equal(s.stats.grades.S, 1);
  assert.equal(s.heat, 20 + HEAT.tier);
  assert.equal(s.mult, 2);

  const a = arena();
  foe(a, { kind: 'snippet', text: 'a'.repeat(20) });
  typeSlowly(a, 'a'.repeat(20), 9); // 19 teclas em 171 ticks: 6,7 cps
  assert.equal(a.stats.grades.A, 1);
  assert.equal(a.heat, 20 + 13);
  assert.ok(a.events.some((e) => e.type === 'tier' && e.mult === 2));
});

test('o combo arranca caracteres dos outros bugs e avisa quais', () => {
  const sim = arena();
  const other = foe(sim, { text: 'abcdefghijklmnop', lane: 2 });
  foe(sim, { kind: 'snippet', text: 'z'.repeat(20) });
  typeSlowly(sim, 'z'.repeat(20), 9); // nota A: 8 caracteres
  assert.equal(other.progress, 8);
  const strip = sim.events.find((e) => e.type === 'strip');
  assert.equal(strip.text, 'abcdefgh');
  assert.equal(strip.at, 0);
});

test('corrente: cada abate seguido vale 10% a mais, até 50%', () => {
  const sim = arena();
  for (const text of ['ab', 'cd', 'ef', 'gh', 'ij', 'kl', 'mn']) foe(sim, { text });
  const gains = [];
  for (const text of ['ab', 'cd', 'ef', 'gh', 'ij', 'kl', 'mn']) {
    type(sim, text);
    gains.push(sim.events.filter((e) => e.type === 'kill').at(-1).gain);
  }
  assert.deepEqual(gains, [10, 11, 12, 13, 14, 15, 15]);
  assert.equal(sim.chain, 7);
  assert.equal(sim.maxChain, 7);
});

test('corrente: acaba sem mira em 2 s, mas espera o abate de quem mirou a tempo', () => {
  const sim = arena();
  foe(sim, { text: 'ab' });
  foe(sim, { text: 'cd' });
  foe(sim, { text: 'ef' });
  type(sim, 'ab');
  for (let i = 0; i < CHAIN.gap - 1; i++) sim.step();
  sim.input('c'); // mirou dentro da janela
  for (let i = 0; i < 600; i++) sim.step(); // demora a terminar
  sim.input('d');
  assert.equal(sim.chain, 2);
  for (let i = 0; i <= CHAIN.gap; i++) sim.step();
  assert.equal(sim.chain, 0);
  assert.deepEqual(sim.events.filter((e) => e.type === 'chainEnd'), [{ type: 'chainEnd', chain: 2 }]);
  type(sim, 'ef');
  assert.equal(sim.chain, 1);
});

test('corrente: um erro quebra', () => {
  const sim = arena();
  foe(sim, { text: 'ab' });
  foe(sim, { text: 'cd' });
  type(sim, 'ab');
  sim.input('x');
  assert.equal(sim.chain, 0);
  type(sim, 'cd');
  assert.equal(sim.chain, 1);
});

test('fora da campanha entra uma função a cada 60 caracteres sorteados', () => {
  const sim = new Sim({ mode: 'endless', seed: 3 });
  sim.integrity = 1e9; // ninguém digita, mas a partida não pode acabar
  const snippets = new Set();
  while (sim.activeTicks < TICK_RATE * 180) {
    sim.step();
    for (const e of sim.enemies) if (e.kind === 'snippet') snippets.add(e.id);
  }
  const perSnippet = sim.spawnedChars / snippets.size;
  assert.ok(perSnippet >= 60 && perSnippet < 80, `uma função a cada ${perSnippet.toFixed(1)} caracteres`);
});
