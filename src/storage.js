// Ranking e preferências no localStorage deste navegador.
const KEY = 'hotfix.v1';
const KEEP = 20;
const DAY_MS = 86400000;
const dayBefore = (day) => new Date(Date.parse(`${day}T12:00:00Z`) - DAY_MS).toISOString().slice(0, 10);

function load() {
  try {
    return JSON.parse(localStorage.getItem(KEY)) || {};
  } catch {
    return {};
  }
}
function save(data) {
  try {
    localStorage.setItem(KEY, JSON.stringify(data));
  } catch {
    // armazenamento indisponível (aba privada): o jogo segue sem ranking
  }
}

export const store = {
  get name() {
    return load().name || '';
  },
  set name(v) {
    save({ ...load(), name: v });
  },
  get sound() {
    return load().sound !== false;
  },
  set sound(v) {
    save({ ...load(), sound: v });
  },
  // { id: quando foi desbloqueada }
  get achievements() {
    return load().achievements || {};
  },
  unlock(ids) {
    const data = load();
    data.achievements = { ...data.achievements };
    for (const id of ids) data.achievements[id] ??= Date.now();
    save(data);
  },
  // Registra que o desafio foi jogado neste dia ('AAAA-MM-DD') e devolve
  // quantos dias seguidos já são, contando este.
  markDaily(day) {
    const data = load();
    const days = [...new Set([...(data.dailyDays || []), day])].sort().slice(-30);
    data.dailyDays = days;
    save(data);
    let streak = 0;
    for (let d = day; days.includes(d); d = dayBefore(d)) streak++;
    return streak;
  },
  scores(mode) {
    return load().scores?.[mode] || [];
  },
  // Devolve a posição (1 = primeiro) ou null se ficou fora da lista.
  add(mode, entry) {
    const data = load();
    data.scores ??= {};
    // O ranking do desafio vale um dia: os dos dias anteriores saem.
    if (mode.startsWith('daily:')) for (const key of Object.keys(data.scores)) if (key.startsWith('daily:') && key !== mode) delete data.scores[key];
    const list = [...(data.scores[mode] || []), entry].sort((a, b) => b.score - a.score);
    const pos = list.indexOf(entry);
    data.scores[mode] = list.slice(0, KEEP);
    save(data);
    return pos < KEEP ? pos + 1 : null;
  },
};
