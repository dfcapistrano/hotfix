// Efeitos sonoros sintetizados (WebAudio), sem arquivos.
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
    hit: (streak) => tone(420 + Math.min(streak, 60) * 9, 380 + Math.min(streak, 60) * 9, 0.04, 'square', 0.45),
    miss: () => tone(150, 80, 0.12, 'sawtooth', 0.8),
    kill: () => {
      tone(660, 990, 0.07, 'square', 0.6);
      tone(990, 1320, 0.08, 'square', 0.5, 0.06);
    },
    breach: () => tone(200, 40, 0.35, 'sawtooth', 1),
    blast: () => {
      tone(220, 1760, 0.35, 'triangle', 1);
      tone(1760, 440, 0.3, 'square', 0.4, 0.3);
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
