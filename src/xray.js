// Raio-x da partida: quais caracteres o jogador mais erra e o ritmo dele em
// cada linguagem. Sai dos eventos da simulação, só no navegador.

import { TICK_RATE } from './sim.js';
import { STAGES } from './content.js';

const NAME = Object.fromEntries(STAGES.map((s) => [s.id, s.name]));
const MIN_MISSES = 2; // um erro só não é ponto fraco
const MIN_CHARS = 20; // menos que isso não dá para medir ritmo

export function createXray() {
  const need = new Map(); // caractere -> vezes em que era o próximo
  const missed = new Map(); // caractere -> vezes em que o jogador errou nele
  const langs = new Map(); // linguagem -> { chars, ticks }
  let errors = 0;
  let stageErrors = 0;
  let perfectStages = 0;
  const bump = (map, key) => map.set(key, (map.get(key) || 0) + 1);

  return {
    feed(ev) {
      if (ev.type === 'hit') bump(need, ev.ch);
      else if (ev.type === 'miss') {
        errors++;
        if (ev.expected) {
          bump(need, ev.expected);
          bump(missed, ev.expected);
        }
      } else if ((ev.type === 'kill' && !ev.blasted) || ev.type === 'bossLine') {
        if (!NAME[ev.lang] || !ev.ticks) return;
        const l = langs.get(ev.lang) || { chars: 0, ticks: 0 };
        l.chars += ev.chars;
        l.ticks += ev.ticks;
        langs.set(ev.lang, l);
      } else if (ev.type === 'stage') stageErrors = errors;
      else if (ev.type === 'stageClear' && errors === stageErrors) perfectStages++;
    },
    report() {
      const weak = [...missed]
        .filter(([, n]) => n >= MIN_MISSES)
        .map(([ch, n]) => ({ ch, misses: n, total: need.get(ch), rate: n / need.get(ch) }))
        .sort((a, b) => b.misses - a.misses || b.rate - a.rate)
        .slice(0, 3);
      const byLang = [...langs]
        .filter(([, l]) => l.chars >= MIN_CHARS)
        .map(([id, l]) => ({ id, name: NAME[id], chars: l.chars, wpm: Math.round(l.chars / 5 / (l.ticks / TICK_RATE / 60)) }))
        .sort((a, b) => b.wpm - a.wpm);
      return { weak, langs: byLang, perfectStages };
    },
  };
}
