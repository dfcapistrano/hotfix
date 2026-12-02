// Efeitos sonoros sintetizados (WebAudio), sem arquivos.

// Cada acerto toca uma nota da escala pentatônica, que soa bem em qualquer
// ordem: quem digita no ritmo ouve uma melodia. A sequência sobe e desce a
// escala, e cada nível do multiplicador sobe o tom (KEY, em semitons).
const PENTA = [0, 2, 4, 7, 9];
const KEY = [0, 0, 2, 4, 5, 7, 9, 10, 12];
const semis = (i) => 12 * Math.floor(i / 5) + PENTA[i % 5];
const hz = (base, s) => base * 2 ** (s / 12);

export function createAudio() {
  let ctx = null;
  let master = null;
  let on = true;

  const unlock = () => {
    if (!ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      ctx = new AC();
      master = ctx.createGain();
      master.gain.value = 0.1;
      master.connect(ctx.destination);
    }
    if (ctx.state === 'suspended') ctx.resume();
  };

  const tone = (from, to, dur, type = 'square', vol = 1, delay = 0) => {
    if (!on || !ctx) return;
    const t = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(from, t);
    osc.frequency.exponentialRampToValueAtTime(Math.max(30, to), t + dur);
    gain.gain.setValueAtTime(vol, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + dur);
    osc.connect(gain).connect(master);
    osc.start(t);
    osc.stop(t + dur + 0.02);
  };

  return {
    unlock,
    get on() {
      return on;
    },
    set on(v) {
      on = v;
    },
    hit: (streak, mult = 1) => {
      const p = (Math.max(1, streak) - 1) % 16;
      const f = hz(262, semis(p <= 8 ? p : 16 - p) + KEY[mult]);
      tone(f, f, 0.09, 'triangle', 0.6);
      if (mult >= 4) tone(f * 2, f * 2, 0.03, 'square', 0.06);
    },
    // Erro: um baque curto e grave, que avisa sem castigar o ouvido.
    miss: () => tone(180, 110, 0.1, 'triangle', 0.9),
    // Perdeu um nível do multiplicador por erro.
    drop: () => {
      tone(392, 196, 0.3, 'triangle', 0.55);
      tone(370, 185, 0.3, 'sine', 0.35, 0.03);
    },
    // Subiu de nível: arpejo no tom novo.
    tier: (mult) => [0, 4, 7, 12].forEach((s, i) => {
      const f = hz(523, s + KEY[mult]);
      tone(f, f, 0.12, 'triangle', 0.55, i * 0.055);
      tone(f * 2, f * 2, 0.05, 'square', 0.1, i * 0.055);
    }),
    // Abate: cada elo da corrente sobe meio tom, até sete.
    kill: (chain = 1) => {
      const f = hz(660, Math.min(Math.max(1, chain) - 1, 7));
      tone(f, f * 1.5, 0.07, 'square', 0.5);
      tone(f * 1.5, f * 2, 0.08, 'square', 0.4, 0.06);
    },
    breach: () => tone(200, 40, 0.35, 'sawtooth', 1),
    // Combo: varredura; com nota A, um acorde; com S, acorde e brilho.
    blast: (grade = 'B') => {
      tone(220, grade === 'S' ? 1760 : 1320, 0.32, 'triangle', 1);
      if (grade === 'B') return;
      for (const f of grade === 'S' ? [523, 659, 784, 1047] : [523, 659, 784]) tone(f, f, 0.45, 'triangle', 0.35, 0.28);
      tone(1760, 440, 0.3, 'square', 0.25, 0.3);
      if (grade === 'S') [1568, 2093, 2637, 3136].forEach((f, i) => tone(f, f, 0.06, 'square', 0.14, 0.5 + i * 0.05));
    },
    trap: () => {
      tone(520, 130, 0.5, 'sawtooth', 1);
      tone(500, 120, 0.5, 'square', 0.5, 0.08);
    },
    boon: () => [784, 1047, 1319].forEach((f, i) => tone(f, f, 0.1, 'triangle', 0.6, i * 0.07)),
    boss: () => {
      tone(110, 70, 0.6, 'sawtooth', 0.9);
      tone(165, 82, 0.6, 'square', 0.4, 0.1);
    },
    clear: () => [523, 659, 784, 1047].forEach((f, i) => tone(f, f, 0.12, 'square', 0.6, i * 0.09)),
  };
}
