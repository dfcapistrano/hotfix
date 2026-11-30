// Jogadores de teste. Todos jogam a simulação de verdade e devolvem a partida
// pronta, com o log que ela mesma registrou: é o que o servidor recebe.

import { Sim, TICK_RATE, CHECKPOINT_TICKS } from '../src/sim.js';
import { makeRng } from '../src/rng.js';
import { chainHash } from '../server/judge.js';

// O bug mais adiantado que dá para mirar, sem contar armadilhas.
const nextTarget = (sim) =>
  sim.target ||
  sim.enemies
    .filter((e) => e.alive && e.kind !== 'trap' && e.lockableTick >= 0)
    .sort((a, b) => a.x - b.x || a.id - b.id)[0];

// O que mandar ao servidor (ou ao juiz) no fim de uma partida.
export const sent = (sim) => ({ mode: sim.mode, seed: sim.seed, log: sim.log, ticks: sim.tick });

// Ninguém digita: os bugs chegam à prod e a partida acaba sozinha.
export function idle({ mode = 'endless', seed = 1 } = {}) {
  const sim = new Sim({ mode, seed });
  while (!sim.done) sim.step();
  return sim;
}

// Os dois jogadores abaixo digitam por `playTicks` e depois largam o teclado:
// a prod cai e a partida termina, que é a única que o servidor aceita julgar.

// Metrônomo: uma tecla certa a cada `every` ticks, sem errar nunca. É o bot
// mais simples que existe e o juiz tem de recusar.
export function metronome({ mode = 'endless', seed = 1, every = 8, playTicks = TICK_RATE * 120 } = {}) {
  const sim = new Sim({ mode, seed });
  while (!sim.done) {
    if (sim.tick < playTicks && sim.tick % every === 0) {
      const t = nextTarget(sim);
      if (t) sim.input(t.text[t.progress]);
    }
    sim.step();
  }
  return sim;
}

// Gente, mais ou menos: intervalo irregular com cauda de pausas, caractere
// com Shift mais lento que letra, um tempo para achar o próximo alvo e um
// erro de vez em quando. O acaso vem de uma seed, então a partida é sempre a
// mesma.
export function typist({ mode = 'endless', seed = 1, player = 99, playTicks = TICK_RATE * 120 } = {}) {
  const sim = new Sim({ mode, seed });
  const rng = makeRng(player);
  let wait = 30;
  let lastId = 0;
  while (!sim.done) {
    if (sim.tick < playTicks && --wait <= 0) {
      const t = nextTarget(sim);
      if (t) {
        const ch = t.text[t.progress];
        const slip = rng.next() < 0.03;
        sim.input(slip ? (ch === 'x' ? 'z' : 'x') : ch);
        // base de 8 a 14 ticks, e de vez em quando uma pausa de pensar
        wait = Math.round(rng.range(8, 14) + (rng.next() < 0.12 ? rng.range(10, 40) : 0));
        const next = sim.target ? sim.target.text[sim.target.progress] : null;
        if (next && /[A-Z~!@#$%^&*()_+{}|:"<>?]/.test(next)) wait += Math.round(rng.range(4, 9));
        if (!sim.target || sim.target.id !== lastId) wait += Math.round(rng.range(10, 22));
        lastId = sim.target ? sim.target.id : 0;
      } else wait = 5;
    }
    sim.step();
  }
  return sim;
}

// Cola o alvo inteiro de uma vez, a cada segundo e meio: várias teclas no
// mesmo tick, que nenhum teclado produz.
export function paster({ mode = 'endless', seed = 1, playTicks = TICK_RATE * 60 } = {}) {
  const sim = new Sim({ mode, seed });
  while (!sim.done) {
    if (sim.tick < playTicks && sim.tick % 90 === 0) {
      const t = nextTarget(sim);
      if (t) for (const ch of t.text.slice(t.progress)) sim.input(ch);
    }
    sim.step();
  }
  return sim;
}

// Digita `text` no tick `at` e depois não faz mais nada.
export function typesOnce({ mode = 'endless', seed = 1, at = 300, text }) {
  const sim = new Sim({ mode, seed });
  while (!sim.done) {
    if (sim.tick === at) for (const ch of text) sim.input(ch);
    sim.step();
  }
  return sim;
}

// Os pontos de controle que um cliente honesto mandaria durante a partida:
// um a cada CHECKPOINT_TICKS, com o trecho do log até ali. `lagMs(k)` é
// quanto o k-ésimo chegou depois da hora em que aquele tick aconteceu.
// Cada item serve ao juiz ({ tick, count, hash, at }) e à rota do servidor
// ({ from, tick, entries }).
export function checkpoints(run, issuedAt = 0, lagMs = () => 50) {
  const out = [];
  let hash = '';
  let pos = 0;
  for (let tick = CHECKPOINT_TICKS, k = 0; tick <= run.ticks; tick += CHECKPOINT_TICKS, k++) {
    let count = pos;
    while (count < run.log.length && run.log[count][0] <= tick) count++;
    const entries = run.log.slice(pos, count);
    hash = chainHash(hash, entries);
    out.push({ seq: k + 1, tick, count, hash, at: issuedAt + (tick * 1000) / TICK_RATE + lagMs(k), from: pos, entries });
    pos = count;
  }
  return out;
}
