// Ranking e preferências no localStorage deste navegador.
const KEY = 'hotfix.v1';
const KEEP = 20;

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
  scores(mode) {
    return load().scores?.[mode] || [];
  },
  // Devolve a posição (1 = primeiro) ou null se ficou fora da lista.
  add(mode, entry) {
    const data = load();
    data.scores ??= {};
    const list = [...(data.scores[mode] || []), entry].sort((a, b) => b.score - a.score);
    const pos = list.indexOf(entry);
    data.scores[mode] = list.slice(0, KEEP);
    save(data);
    return pos < KEEP ? pos + 1 : null;
  },
};
