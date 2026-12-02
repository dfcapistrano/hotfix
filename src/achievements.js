// Conquistas: ficam só neste navegador. Cada uma é testada no fim da partida
// com c = { mode, r (resumo da simulação), x (raio-x), dailyStreak }.

import { STAGES } from './content.js';

export const ACHIEVEMENTS = [
  { id: 'first', name: 'Primeiro plantão', desc: 'Termine uma partida.', test: () => true },
  { id: 'boss', name: 'Incidente resolvido', desc: 'Derrote um chefe.', test: (c) => c.r.bosses >= 1 },
  { id: 'boons', name: 'Rollback', desc: 'Use 3 comandos do bem na mesma partida.', test: (c) => c.r.boons >= 3 },
  { id: 'perfect-stage', name: 'Sem typo', desc: 'Passe uma fase da campanha com 100% de precisão.', test: (c) => c.mode === 'campaign' && c.x.perfectStages >= 1 },
  { id: 'x8', name: 'Em chamas', desc: 'Chegue ao multiplicador ×8.', test: (c) => c.r.maxMult >= 8 },
  { id: 'chain-10', name: 'Pipeline verde', desc: 'Abata 10 bugs em corrente.', test: (c) => c.r.maxChain >= 10 },
  { id: 'all-s', name: 'Só nota S', desc: 'Termine uma partida com nota S em todas as funções (3 ou mais).', test: (c) => c.r.grades.S >= 3 && c.r.grades.A + c.r.grades.B + c.r.grades.C === 0 },
  { id: 'fast', name: 'Dedos rápidos', desc: 'Termine uma partida de 1 minuto ou mais com 70 WPM.', test: (c) => c.r.wpm >= 70 && c.r.seconds >= 60 },
  { id: 'endless-5', name: 'Uptime', desc: 'Aguente 5 minutos no modo infinito.', test: (c) => c.mode === 'endless' && c.r.seconds >= 300 },
  { id: 'won', name: 'Prod salva', desc: 'Zere a campanha.', test: (c) => c.r.won },
  { id: 'clean', name: 'Mãos limpas', desc: 'Zere a campanha sem digitar nenhuma armadilha.', test: (c) => c.r.won && c.r.trapsTyped === 0 },
  { id: 'all-bosses', name: 'Plantão perfeito', desc: 'Zere a campanha derrotando todos os chefes.', test: (c) => c.r.won && c.r.bosses === STAGES.length },
  { id: 'daily', name: 'Ritual', desc: 'Jogue o desafio do dia.', test: (c) => c.mode === 'daily' },
  { id: 'daily-3', name: 'Três dias de plantão', desc: 'Jogue o desafio do dia em 3 dias seguidos.', test: (c) => c.dailyStreak >= 3 },
  { id: 'daily-7', name: 'Semana de plantão', desc: 'Jogue o desafio do dia em 7 dias seguidos.', test: (c) => c.dailyStreak >= 7 },
];

// Conquistas que esta partida liberou e que o jogador ainda não tinha.
export function earned(c, have) {
  return ACHIEVEMENTS.filter((a) => !have[a.id] && a.test(c));
}
