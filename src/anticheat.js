// Detecção de automação no cliente. Cinco frentes:
//   1. dinâmica de digitação: gente tem ritmo irregular, segura a tecla por um
//      tempo variável e aperta a próxima antes de soltar a anterior;
//   2. iscas: textos que só existem no DOM / árvore de acessibilidade. Quem
//      digita uma isca não estava olhando para o canvas;
//   3. armadilhas do próprio jogo (comandos em vermelho), contadas pela simulação;
//   4. o ambiente: funções do canvas e do relógio trocadas por um script, e
//      leitura dos pixels do jogo pela própria página;
//   5. teclas injetadas pelo sistema operacional. Um bot que captura a tela
//      por fora do navegador é invisível para a página, mas também precisa
//      digitar por fora, e a tecla fabricada chega diferente da de um
//      teclado: sem código físico, maiúscula sem Shift, Shift no mesmo
//      milissegundo da letra, apertada e solta no mesmo instante. Esse bot
//      não alcança a página, então não tem como apagar o que ela anotou.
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
const median = (a) => {
  if (!a.length) return null;
  const s = [...a].sort((x, y) => x - y);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};
const SHIFT = new Set(['ShiftLeft', 'ShiftRight']);
// Celular e tablet: o teclado virtual manda teclas sem código físico e sem
// Shift, e isso não é sinal de nada.
const virtualKeyboard = () => !!globalThis.matchMedia?.('(hover: none) and (pointer: coarse)').matches;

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
  const d = { keyTimes: [], dwell: [], rollover: 0, keydowns: 0, untrusted: 0, pastes: 0, bursts: 0, chars: 0, charTimes: [], locks: [], trapsTyped: 0, decoy: 0, canary: 0, noCode: 0, bareUpper: 0, shiftLead: [] };
  const byCode = new Map(); // caracteres diferentes que cada tecla física produziu
  const touch = virtualKeyboard();
  let shiftAt = null; // hora do Shift que ainda não foi usado por uma tecla
  let buffer = '';

  return {
    keydown(e) {
      if (!e.isTrusted) {
        d.untrusted++;
        return;
      }
      if (e.repeat) return;
      if (SHIFT.has(e.code)) shiftAt = e.timeStamp;
      if (MODIFIERS.has(e.code)) return;
      // Rastro de tecla fabricada. Só conta tecla que produz um caractere.
      if (!touch && typeof e.key === 'string' && [...e.key].length === 1) {
        if (!e.code) d.noCode++;
        else byCode.set(e.code, (byCode.get(e.code) || new Set()).add(e.key));
        if (/^[A-Z]$/.test(e.key) && !e.shiftKey && !e.getModifierState?.('CapsLock')) d.bareUpper++;
        // Só a primeira tecla depois de cada Shift: segurá-lo por várias é normal.
        if (e.shiftKey && shiftAt !== null) d.shiftLead.push(e.timeStamp - shiftAt);
        shiftAt = null;
      }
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
      // Navegador que arredonda o relógio (proteção contra rastreamento) junta
      // horas diferentes no mesmo valor; aí as medidas em milissegundos não valem.
      const coarse = d.keyTimes.length >= 60 && new Set(d.keyTimes.map((t) => Math.round(t) % 100)).size < 12;
      const dwellMid = median(d.dwell);
      const leadMid = median(d.shiftLead);
      const perCode = Math.max(0, ...[...byCode.values()].map((set) => set.size));

      const hard = [];
      const soft = [];
      const review = []; // sinais novos: um só já marca a partida, nenhum recusa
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

      // Teclas injetadas pelo sistema operacional (ver o item 5 lá em cima).
      if (d.noCode >= 5) review.push('caracteres sem tecla física');
      if (d.bareUpper >= 3) review.push('maiúsculas sem Shift');
      // Uma tecla dá no máximo quatro caracteres (pura, Shift, AltGr e os dois juntos).
      if (perCode >= 6) review.push('uma só tecla produzindo vários caracteres');
      if (!coarse && d.shiftLead.length >= 12 && d.shiftLead.filter((x) => x < 10).length >= d.shiftLead.length * 0.8) review.push('Shift no mesmo instante que a tecla');
      if (!coarse && d.dwell.length >= 60 && dwellMid < 20) review.push('teclas apertadas e soltas no mesmo instante');

      const verdict = hard.length ? 'bot' : soft.length >= 2 || review.length ? 'suspect' : 'human';
      return {
        verdict,
        hard,
        soft,
        review,
        metrics: {
          teclas: n,
          caracteres: d.chars,
          intervaloMedioMs: Math.round(ikiMean),
          variacaoRitmo: cv === null ? null : +cv.toFixed(3),
          desvioTempoTeclaMs: +dwellSd.toFixed(1),
          tempoTeclaMs: dwellMid === null ? null : Math.round(dwellMid),
          shiftAntesMs: leadMid === null ? null : Math.round(leadMid),
          maiusculasSemShift: d.bareUpper,
          semTeclaFisica: d.noCode,
          caracteresPorTecla: perCode,
          relogioArredondado: coarse,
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
