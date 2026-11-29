// Desafio do dia: uma partida do modo infinito com a mesma seed para todo
// mundo e um ranking que vale só naquele dia. O dia vira à meia-noite de
// Brasília, igual no navegador e no servidor.

export const DAILY_TZ = 'America/Sao_Paulo';

const dayFmt = new Intl.DateTimeFormat('en-CA', { timeZone: DAILY_TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
const clockFmt = new Intl.DateTimeFormat('en-GB', { timeZone: DAILY_TZ, hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });

// 'AAAA-MM-DD' do dia do desafio.
export const dayKey = (ms = Date.now()) => dayFmt.format(ms);

// Quanto falta para o desafio virar.
export function msToReset(ms = Date.now()) {
  const [h, m, s] = clockFmt.format(ms).split(':').map(Number);
  return 86400000 - (h * 3600 + m * 60 + s) * 1000 - (ms % 1000);
}

// '2026-11-29' -> '29/11'
export const dayLabel = (day) => `${day.slice(8, 10)}/${day.slice(5, 7)}`;

// O desafio usa as regras do modo infinito; só a seed e o ranking mudam.
export const simMode = (mode) => (mode === 'daily' ? 'endless' : mode);

// Seed tirada da data (FNV-1a), para quando o jogo roda sem servidor. Com
// servidor a seed é sorteada no dia, para ninguém treinar o desafio de amanhã.
export function localSeed(day) {
  let h = 0x811c9dc5;
  for (const ch of `hotfix:${day}`) h = Math.imul(h ^ ch.charCodeAt(0), 0x01000193);
  return h >>> 0;
}
