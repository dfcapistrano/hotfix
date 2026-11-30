// Detecção de automação no cliente. Quatro frentes:
//   1. dinâmica de digitação: gente tem ritmo irregular, segura a tecla por um
//      tempo variável e aperta a próxima antes de soltar a anterior;
//   2. iscas: textos que só existem no DOM / árvore de acessibilidade. Quem
//      digita uma isca não estava olhando para o canvas;
//   3. armadilhas do próprio jogo (comandos em vermelho), contadas pela simulação;
//   4. o ambiente: funções do canvas e do relógio trocadas por um script, e
//      leitura dos pixels do jogo pela própria página.
//
// Nada aqui é à prova de quem controla o navegador. O relatório marca a
// partida no ranking deste navegador e vai ao servidor só como agravante: a
// palavra final é dele, que refaz a partida com sim.js e julga o próprio log
// com critérios que não são enviados ao navegador.

import { DECOYS, CANARY } from './content.js';

const MODIFIERS = new Set(['ShiftLeft', 'ShiftRight', 'ControlLeft', 'ControlRight', 'AltLeft', 'AltRight', 'MetaLeft', 'MetaRight', 'CapsLock']);

const mean = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : 0);
const std = (a) => {
  if (a.length < 2) return 0;
  const m = mean(a);
  return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1));
};

// Funções que um bot costuma trocar para ler o que o jogo desenha (canvas) ou
// para atrasar o jogo (relógio). Extensões de privacidade também trocam
// algumas, então isto pesa pouco sozinho.
const NATIVES = () => [
  ['fillText', CanvasRenderingContext2D.prototype.fillText],
  ['strokeText', CanvasRenderingContext2D.prototype.strokeText],
  ['drawImage', CanvasRenderingContext2D.prototype.drawImage],
  ['getImageData', CanvasRenderingContext2D.prototype.getImageData],
  ['getContext', HTMLCanvasElement.prototype.getContext],
  ['toDataURL', HTMLCanvasElement.prototype.toDataURL],
  ['toBlob', HTMLCanvasElement.prototype.toBlob],
  ['captureStream', HTMLCanvasElement.prototype.captureStream],
  ['requestAnimationFrame', globalThis.requestAnimationFrame],
  ['performance.now', Performance.prototype.now],
  ['Date.now', Date.now],
  ['addEventListener', EventTarget.prototype.addEventListener],
];

// Nomes das funções que não são mais as do navegador. O toString vem de um
// iframe novo: o da página pode ter sido trocado junto, para mentir.
function tampered() {
  let frame = null;
  let str = Function.prototype.toString;
  try {
    frame = document.createElement('iframe');
    frame.hidden = true;
    document.body.append(frame);
    str = frame.contentWindow.Function.prototype.toString;
  } catch {
    // sem iframe (CSP de quem hospeda): vale o toString da própria página
  }
  const names = [];
  for (const [name, fn] of NATIVES()) {
    if (typeof fn !== 'function') continue;
    try {
      if (!/\{\s*\[native code\]\s*\}\s*$/.test(str.call(fn))) names.push(name);
    } catch {
      names.push(name);
    }
  }
  frame?.remove();
  return names;
}

// Conta quantas vezes a página leu os pixels do canvas do jogo. O jogo nunca
// lê; quem lê está fazendo captura ou OCR por script.
export function watchCanvas(canvas) {
  let reads = 0;
  const count = (obj, name) => {
    const orig = obj[name];
    if (typeof orig !== 'function') return;
    obj[name] = function (...args) {
      reads++;
      return orig.apply(this, args);
    };
  };
  for (const name of ['toDataURL', 'toBlob', 'captureStream']) count(canvas, name);
  count(canvas.getContext('2d'), 'getImageData');
  return { reads: () => reads };
}

// env: o que watchCanvas devolveu para o canvas do jogo (opcional).
export function createAntiCheat(env = null) {
  const readsAtStart = env ? env.reads() : 0;
  const patchedAtStart = tampered();
  const downAt = new Map();
  const d = { keyTimes: [], dwell: [], rollover: 0, keydowns: 0, untrusted: 0, pastes: 0, bursts: 0, chars: 0, charTimes: [], locks: [], trapsTyped: 0, decoy: 0, canary: 0 };
  let buffer = '';

  return {
    keydown(e) {
      if (!e.isTrusted) {
        d.untrusted++;
        return;
      }
      if (e.repeat || MODIFIERS.has(e.code)) return;
      for (const [code, t] of downAt) if (e.timeStamp - t > 2000) downAt.delete(code);
      if (downAt.size > 0) d.rollover++;
      downAt.set(e.code, e.timeStamp);
      d.keydowns++;
      d.keyTimes.push(e.timeStamp);
    },
    keyup(e) {
      const t = downAt.get(e.code);
      if (t === undefined) return;
      d.dwell.push(e.timeStamp - t);
      downAt.delete(e.code);
    },
    chars(text, t) {
      if (text.length > 2) d.bursts++;
      for (const ch of text) {
        d.chars++;
        d.charTimes.push(t);
        buffer = (buffer + ch).slice(-80);
        if (buffer.endsWith(CANARY)) d.canary++;
        for (const tok of DECOYS) if (buffer.endsWith(tok)) d.decoy++;
      }
    },
    untrusted() {
      d.untrusted++;
    },
    paste() {
      d.pastes++;
    },
    lock(latencyMs) {
      d.locks.push(latencyMs);
    },
    trapTyped() {
      d.trapsTyped++;
    },

    report() {
      const iki = [];
      for (let i = 1; i < d.keyTimes.length; i++) {
        const x = d.keyTimes[i] - d.keyTimes[i - 1];
        if (x > 0 && x < 1200) iki.push(x);
      }
      const ikiMean = mean(iki);
      const cv = ikiMean ? std(iki) / ikiMean : null;
      const dwellSd = std(d.dwell);
      // pico sustentado: maior número de caracteres em qualquer janela de 5 s
      let peak = 0;
      for (let i = 0, j = 0; i < d.charTimes.length; i++) {
        while (d.charTimes[i] - d.charTimes[j] > 5000) j++;
        peak = Math.max(peak, i - j + 1);
      }
      const peakCps = peak / 5;
      const fastLocks = d.locks.filter((l) => l < 120).length;
      const n = d.keydowns;
      const patched = [...new Set([...patchedAtStart, ...tampered()])];
      const reads = env ? env.reads() - readsAtStart : 0;

      const hard = [];
      const soft = [];
      if (d.canary) hard.push('digitou a isca para agentes');
      if (d.decoy) hard.push('digitou uma isca que não aparece na tela');
      if (d.untrusted >= 3) hard.push('eventos de teclado sintéticos');
      if (d.trapsTyped >= 3) hard.push('digitou armadilhas repetidamente');
      if (n >= 150 && cv !== null && cv < 0.12) hard.push('ritmo de máquina');
      if (d.dwell.length >= 100 && dwellSd < 2) hard.push('tempo de tecla constante');
      if (peakCps > 18) hard.push('velocidade além do humano');
      if (reads >= 60) hard.push('leitura contínua dos pixels do jogo');

      if (n >= 80 && cv !== null && cv < 0.2) soft.push('ritmo regular demais');
      if (peakCps > 13) soft.push('velocidade muito alta');
      if (n >= 120 && d.rollover === 0 && peakCps > 7) soft.push('nenhuma tecla sobreposta');
      if (n >= 60 && d.dwell.length < n * 0.5) soft.push('teclas sem soltar');
      if (d.chars > n * 1.25 + 8) soft.push('texto sem teclas');
      if (d.locks.length >= 15 && fastLocks / d.locks.length > 0.2) soft.push('reação instantânea');
      if (d.trapsTyped === 2) soft.push('digitou armadilhas');
      if (d.bursts > 5 || d.pastes > 0) soft.push('texto colado');
      if (patched.length) soft.push('funções do navegador trocadas por um script');
      if (reads >= 5 && reads < 60) soft.push('leitura dos pixels do jogo');

      const verdict = hard.length ? 'bot' : soft.length >= 2 ? 'suspect' : 'human';
      return {
        verdict,
        hard,
        soft,
        metrics: {
          teclas: n,
          caracteres: d.chars,
          intervaloMedioMs: Math.round(ikiMean),
          variacaoRitmo: cv === null ? null : +cv.toFixed(3),
          desvioTempoTeclaMs: +dwellSd.toFixed(1),
          sobreposicoes: d.rollover,
          picoCps: +peakCps.toFixed(1),
          mirasRapidas: `${fastLocks}/${d.locks.length}`,
          sinteticos: d.untrusted,
          armadilhas: d.trapsTyped,
          iscas: d.decoy + d.canary,
          funcoesTrocadas: patched.join(',') || null,
          leiturasDoCanvas: reads,
        },
      };
    },
  };
}

// Isca de DOM: parece o estado do jogo (inimigos por pista), mas é falsa e
// invisível. Um script que raspa a página atrás das palavras acha isto.
export function mountDecoys(el) {
  const fill = () => {
    const picks = [...DECOYS].sort(() => Math.random() - 0.5).slice(0, 4);
    el.replaceChildren(
      ...picks.map((word, i) => {
        const node = document.createElement('div');
        node.className = 'enemy';
        node.dataset.lane = String((i * 2 + Math.floor(Math.random() * 2)) % 9);
        node.dataset.word = word;
        node.textContent = word;
        return node;
      }),
    );
  };
  fill();
  return setInterval(fill, 2600);
}
