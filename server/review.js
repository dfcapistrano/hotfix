// Revisão manual das partidas marcadas como suspeitas.
//   node server/review.js                lista as pendentes
//   node server/review.js metricas [n]   métricas das últimas n partidas
//   node server/review.js calibrar [n]   julga de novo as últimas n partidas (padrão 2000) e sugere limiares
//   node server/review.js aceitar <id>   libera no ranking
//   node server/review.js recusar <id>   tira do ranking
import { db } from './db.js';
import { calibrate, report } from './calibrate.js';
import { simMode } from '../src/daily.js';
import { SIM_VERSION } from '../src/sim.js';

const [action, id] = process.argv.slice(2);
if (!action) {
  const rows = db.pending();
  if (!rows.length) console.log('Nenhuma partida aguardando revisão.');
  for (const r of rows) {
    const flags = JSON.parse(r.flags || '{}');
    console.log(`${r.id}  @${r.handle}  ${r.mode}${r.day ? ` ${r.day}` : ''}  ${r.score} pts  ${r.wpm} WPM  ${r.accuracy}%`);
    console.log(`  sinais: ${[...(flags.hard || []), ...(flags.soft || [])].join('; ')}`);
    console.log(`  métricas: ${JSON.stringify(flags.metrics || {})}`);
    if (flags.client) console.log(`  navegador: ${JSON.stringify(flags.client)}`);
  }
} else if (action === 'metricas') {
  for (const r of db.recent(Number(id) || 30)) {
    const flags = JSON.parse(r.flags || '{}');
    console.log(`${r.status.padEnd(8)} @${r.handle}  ${r.mode}${r.day ? ` ${r.day}` : ''}  ${r.score} pts  ${r.wpm} WPM`);
    console.log(`  ${JSON.stringify(flags.metrics || {})}`);
    if (flags.client) console.log(`  navegador: ${JSON.stringify(flags.client)}`);
  }
} else if (action === 'calibrar') {
  // Só a versão atual da simulação refaz o log; as outras ficam de fora.
  const rows = db.judged(Number(id) || 2000).filter((r) => r.sim === SIM_VERSION);
  const runs = rows.map((r) => ({
    userId: r.user_id,
    mode: simMode(r.mode),
    seed: r.seed,
    log: JSON.parse(r.log),
    ticks: r.ticks,
    elapsedMs: r.submitted_at - r.issued_at,
    checkpoints: db.checkpoints(r.id),
    issuedAt: r.issued_at,
    status: r.status,
    reviewed: r.reviewed_at !== null,
    client: JSON.parse(r.flags || '{}').client?.metricas || null,
  }));
  const names = Object.fromEntries(rows.map((r) => [r.user_id, `@${r.handle}`]));
  for (const line of report({ ...calibrate(runs), names })) console.log(line);
} else if ((action === 'aceitar' || action === 'recusar') && id) {
  const run = db.run(id);
  if (!run || run.status !== 'review') console.log('Partida não encontrada entre as pendentes.');
  else {
    db.setStatus(id, action === 'aceitar' ? 'accepted' : 'rejected');
    console.log(`Partida ${id} ${action === 'aceitar' ? 'aceita' : 'recusada'}.`);
  }
} else {
  console.log('Uso: node server/review.js [aceitar|recusar <id> | metricas [n] | calibrar [n]]');
}
