// O conteúdo das fases e as iscas. Texto novo que quebre uma destas regras
// vira bug impossível de digitar ou jogador honesto marcado como bot.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { STAGES, TRAPS, BOONS, DECOYS, CANARY } from '../src/content.js';
import { RELEASE } from '../src/sim.js';
import { ACHIEVEMENTS, earned } from '../src/achievements.js';
import { createXray } from '../src/xray.js';
import { DAILY_TZ, dayKey, dayLabel, localSeed, msToReset, simMode } from '../src/daily.js';

const stageTexts = STAGES.flatMap((s) => [...s.words, ...s.exprs, ...s.snippets, ...s.boss.lines]);
const gameTexts = [...stageTexts, ...TRAPS, ...BOONS.map((b) => b.text)];

test('toda fase tem os três níveis de alvo e um chefe', () => {
  assert.equal(new Set(STAGES.map((s) => s.id)).size, STAGES.length);
  for (const s of STAGES) {
    assert.ok(s.name && /^#[0-9a-f]{6}$/i.test(s.color), s.id);
    assert.ok(s.cps > 0 && s.seconds > 0, s.id);
    for (const pool of [s.words, s.exprs, s.snippets, s.boss.lines]) assert.ok(pool.length > 0, s.id);
    assert.ok(s.boss.name, s.id);
    for (const pool of [s.words, s.exprs, s.snippets]) assert.equal(new Set(pool).size, pool.length, `texto repetido em ${s.id}`);
  }
});

test('todo texto do jogo é uma linha de ASCII que qualquer teclado digita', () => {
  for (const text of gameTexts) {
    assert.match(text, /^[\x20-\x7e]+$/, JSON.stringify(text));
    assert.equal(text, text.trim(), JSON.stringify(text));
    assert.ok(!text.includes(RELEASE));
  }
});

test('função tem tamanho para valer combo', () => {
  // gradeFor dá nota C para menos de 10 caracteres
  for (const s of STAGES) for (const text of s.snippets) assert.ok(text.length >= 10, text);
});

test('armadilha e comando do bem não se confundem com alvo comum', () => {
  const pool = new Set(stageTexts);
  for (const text of [...TRAPS, ...BOONS.map((b) => b.text)]) assert.ok(!pool.has(text), text);
  assert.equal(new Set(TRAPS).size, TRAPS.length);
  for (const b of BOONS) assert.ok(['heal', 'freeze'].includes(b.effect), b.text);
});

test('nenhuma isca aparece dentro de um texto do jogo', () => {
  // Quem digita uma isca é recusado: ela não pode sair de uma partida honesta.
  assert.equal(new Set(DECOYS).size, DECOYS.length);
  for (const bait of [...DECOYS, CANARY]) for (const text of gameTexts) assert.ok(!text.includes(bait), `${bait} em ${text}`);
});

test('a isca para agentes está na página', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.ok(html.includes(`<code>${CANARY}</code>`));
  assert.ok(html.includes('id="lanes"'));
});

// ---------- desafio do dia ----------

test('o dia do desafio vira à meia-noite de Brasília', () => {
  assert.equal(DAILY_TZ, 'America/Sao_Paulo');
  assert.equal(dayKey(Date.UTC(2026, 10, 30, 2, 59, 59)), '2026-11-29');
  assert.equal(dayKey(Date.UTC(2026, 10, 30, 3, 0, 0)), '2026-11-30');
  assert.equal(msToReset(Date.UTC(2026, 10, 30, 2, 59, 59)), 1000);
  assert.equal(msToReset(Date.UTC(2026, 10, 30, 3, 0, 0)), 86400000);
  assert.equal(msToReset(Date.UTC(2026, 10, 30, 15, 0, 0, 250)), 12 * 3600000 - 250);
});

test('seed local do dia, rótulo e modo da simulação', () => {
  const seed = localSeed('2026-11-30');
  assert.equal(seed, localSeed('2026-11-30'));
  assert.notEqual(seed, localSeed('2026-12-01'));
  assert.ok(Number.isInteger(seed) && seed >= 0 && seed < 2 ** 32);
  assert.equal(dayLabel('2026-11-30'), '30/11');
  assert.equal(simMode('daily'), 'endless');
  assert.equal(simMode('campaign'), 'campaign');
});

// ---------- conquistas e raio-x ----------

const summary = (over = {}) => ({ bosses: 0, boons: 0, maxStreak: 0, maxMult: 1, maxChain: 0, grades: { S: 0, A: 0, B: 0, C: 0 }, wpm: 0, seconds: 0, won: false, trapsTyped: 0, ...over });
const ids = (c, have = {}) => earned({ mode: 'endless', r: summary(), x: { perfectStages: 0 }, dailyStreak: 0, ...c }, have).map((a) => a.id);

test('conquistas: cada uma sai uma vez só', () => {
  assert.equal(new Set(ACHIEVEMENTS.map((a) => a.id)).size, ACHIEVEMENTS.length);
  assert.deepEqual(ids({}), ['first']);
  assert.deepEqual(ids({}, { first: 1 }), []);
});

test('conquistas: condições', () => {
  assert.ok(ids({ r: summary({ maxMult: 8 }) }).includes('x8'));
  assert.ok(!ids({ r: summary({ maxMult: 7, maxStreak: 300 }) }).includes('x8'));
  assert.ok(ids({ r: summary({ maxChain: 10 }) }).includes('chain-10'));
  assert.ok(!ids({ r: summary({ maxChain: 9 }) }).includes('chain-10'));
  assert.ok(ids({ r: summary({ grades: { S: 3, A: 0, B: 0, C: 0 } }) }).includes('all-s'));
  assert.ok(!ids({ r: summary({ grades: { S: 3, A: 1, B: 0, C: 0 } }) }).includes('all-s'));
  assert.ok(ids({ r: summary({ seconds: 300 }) }).includes('endless-5'));
  assert.ok(!ids({ mode: 'campaign', r: summary({ seconds: 300 }) }).includes('endless-5'));
  const won = ids({ mode: 'campaign', r: summary({ won: true, bosses: STAGES.length }) });
  for (const id of ['won', 'clean', 'all-bosses']) assert.ok(won.includes(id), id);
  assert.ok(!ids({ mode: 'campaign', r: summary({ won: true, trapsTyped: 1 }) }).includes('clean'));
  assert.deepEqual(ids({ mode: 'daily', dailyStreak: 3 }, { first: 1 }), ['daily', 'daily-3']);
});

test('raio-x: ponto fraco, ritmo por linguagem e fase sem erro', () => {
  const x = createXray();
  x.feed({ type: 'stage' });
  for (let i = 0; i < 4; i++) x.feed({ type: 'hit', ch: '{' });
  x.feed({ type: 'miss', expected: '{', got: '[' });
  x.feed({ type: 'miss', expected: '{', got: '[' });
  x.feed({ type: 'miss', expected: ';', got: ':' }); // um erro só não é ponto fraco
  x.feed({ type: 'kill', lang: 'html', chars: 30, ticks: 360 }); // 30 caracteres em 6 s = 60 WPM
  x.feed({ type: 'kill', lang: 'css', chars: 10, ticks: 60 }); // amostra pequena demais
  x.feed({ type: 'kill', lang: 'html', chars: 50, ticks: 60, blasted: true }); // combo não conta
  x.feed({ type: 'stageClear' });
  x.feed({ type: 'stage' });
  x.feed({ type: 'stageClear' });
  const r = x.report();
  assert.deepEqual(r.weak, [{ ch: '{', misses: 2, total: 6, rate: 2 / 6 }]);
  assert.deepEqual(r.langs, [{ id: 'html', name: 'HTML', chars: 30, wpm: 60 }]);
  assert.equal(r.perfectStages, 1);
});
