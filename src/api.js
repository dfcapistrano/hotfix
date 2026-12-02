// Conversa com o servidor do ranking global. Se o jogo estiver hospedado como
// arquivos estáticos (sem /api), tudo aqui devolve null e o jogo segue local.

async function call(path, body) {
  const res = await fetch(path, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}
const quiet = (promise) => promise.catch(() => null);

export const api = {
  // { user: {handle, name} | null, login: 'github' | 'dev' | 'off' } ou null sem servidor
  me: () => quiet(call('/api/me')),
  loginWithGitHub: () => location.assign('/api/auth/github/login'),
  devLogin: (handle) => call('/api/auth/dev', { handle }),
  logout: () => quiet(call('/api/auth/logout', {})),
  // { id, seed, day } da partida que vale para o ranking global
  newRun: (mode) => quiet(call('/api/runs', { mode })),
  submitRun: (id, payload) => call(`/api/runs/${id}`, payload),
  // Ponto de controle: { from, tick, entries }. Devolve { ok, count }, em que
  // count é quantas entradas do log o servidor já tem (para acertar o passo
  // quando uma resposta se perde). Nunca lança: a partida não pode travar por rede.
  async checkpoint(id, payload) {
    try {
      const res = await fetch(`/api/runs/${id}/checkpoint`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
      const data = await res.json();
      return { ok: res.ok, count: data.count };
    } catch {
      return { ok: false };
    }
  },
  leaderboard: (mode) => quiet(call(`/api/leaderboard?mode=${mode}`)),
  // { day, seed, resetsIn (ms), players, you } do desafio de hoje
  daily: () => quiet(call('/api/daily')),
};
