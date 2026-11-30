// Revisão manual das partidas marcadas como suspeitas.
//   node server/review.js                lista as pendentes
//   node server/review.js metricas [n]   métricas das últimas n partidas, para calibrar os limiares
//   node server/review.js aceitar <id>   libera no ranking
//   node server/review.js recusar <id>   tira do ranking
import { db } from './db.js';

const [action, id] = process.argv.slice(2);
if (!action) {
  const rows = db.pending();
  if (!rows.length) console.log('Nenhuma partida aguardando revisão.');
  for (const r of rows) {
    const flags = JSON.parse(r.flags || '{}');
    console.log(`${r.id}  @${r.handle}  ${r.mode}${r.day ? ` ${r.day}` : ''}  ${r.score} pts  ${r.wpm} WPM  ${r.accuracy}%`);
    console.log(`  sinais: ${[...(flags.hard || []), ...(flags.soft || [])].join('; ')}`);
    console.log(`  métricas: ${JSON.stringify(flags.metrics || {})}`);
  }
} else if (action === 'metricas') {
  for (const r of db.recent(Number(id) || 30)) {
    const flags = JSON.parse(r.flags || '{}');
    console.log(`${r.status.padEnd(8)} @${r.handle}  ${r.mode}${r.day ? ` ${r.day}` : ''}  ${r.score} pts  ${r.wpm} WPM`);
    console.log(`  ${JSON.stringify(flags.metrics || {})}`);
  }
} else if ((action === 'aceitar' || action === 'recusar') && id) {
  const run = db.run(id);
  if (!run || run.status !== 'review') console.log('Partida não encontrada entre as pendentes.');
  else {
    db.setStatus(id, action === 'aceitar' ? 'accepted' : 'rejected');
    console.log(`Partida ${id} ${action === 'aceitar' ? 'aceita' : 'recusada'}.`);
  }
} else {
  console.log('Uso: node server/review.js [aceitar|recusar <id> | metricas [n]]');
}
