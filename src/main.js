import { Sim, RELEASE, TICK_RATE, SIM_VERSION, CHECKPOINT_TICKS } from './sim.js';
import { STAGES } from './content.js';
import { createRenderer } from './render.js';
import { createInput } from './input.js';
import { createAntiCheat, mountDecoys, watchCanvas } from './anticheat.js';
import { createAudio } from './audio.js';
import { store } from './storage.js';
import { api } from './api.js';
import { CONFIG } from './config.js';
import { dayKey, dayLabel, localSeed, msToReset, simMode } from './daily.js';
import { createXray } from './xray.js';
import { ACHIEVEMENTS, earned } from './achievements.js';
import { drawCard, copyCard, downloadCard } from './card.js';

const $ = (id) => document.getElementById(id);
const STEP = 1 / TICK_RATE;
// Quanto tempo de jogo um único avanço pode recuperar, em segundos. Com isto
// a partida acompanha o relógio até em 1 quadro por segundo; um travamento
// maior que isso não vira um salto de vários segundos na tela.
const CATCH_UP = 1;
const MODE_NAME = { campaign: 'Campanha', endless: 'Infinito', daily: 'Desafio do dia', practice: 'Treino' };
const VERDICT = {
  human: { mark: '', text: 'Digitação verificada como humana.' },
  suspect: { mark: 'em revisão', text: 'O ritmo das teclas fugiu do padrão humano nesta partida.' },
  bot: { mark: 'automação', text: 'Automação detectada nesta partida.' },
};

const canvas = $('game');
const kbd = $('kbd');
const view = createRenderer(canvas);
const canvasWatch = watchCanvas(canvas);
const audio = createAudio();
audio.on = store.sound;

let screen = 'menu'; // menu | rank | practice | badges | starting | playing | paused | ending | result
let sim = null;
let guard = null;
let xray = null; // erros por caractere e ritmo por linguagem da partida em curso
let practiceStage = 0; // fase escolhida no treino
let checkpoint = null; // { sent, busy, next } dos pontos de controle da partida em curso
let ticket = null; // { id, seed } quando a partida vale para o ranking global
let mode = 'campaign';
let acc = 0; // tempo já passado que ainda não virou um tick inteiro
let last = performance.now(); // até que instante o relógio do jogo já foi contado
let endAt = 0;
let account = null; // resposta de /api/me; null = sem servidor
let daily = null; // resposta de /api/daily; null = sem servidor
let runDay = null; // dia ('AAAA-MM-DD') da partida em curso, se for o desafio
const randomSeed = () => crypto.getRandomValues(new Uint32Array(1))[0];
let demo = newDemo();

// ---------- partida de demonstração atrás do menu ----------

// Um jogador automático mediano: deixa os bugs avançarem antes de atirar,
// para a tela do menu mostrar o jogo acontecendo.
function newDemo() {
  const d = { sim: new Sim({ mode: 'endless', seed: randomSeed() }), wait: 0 };
  for (let i = 0; i < TICK_RATE * 14; i++) stepDemo(d);
  d.sim.events.length = 0;
  return d;
}
function stepDemo(d) {
  const s = d.sim;
  if (--d.wait <= 0) {
    d.wait = 13 + Math.floor(Math.random() * 8);
    const t = s.target || s.enemies.filter((e) => e.kind !== 'trap' && e.x < 760).sort((a, b) => a.x - b.x)[0];
    if (t) s.input(t.text[t.progress]);
  }
  s.step();
}

// ---------- conta ----------

function paintAccount(message = '') {
  const user = account?.user;
  const canLogin = account && account.login !== 'off';
  $('account-user').hidden = !user;
  $('account-guest').hidden = !!user;
  $('btn-login').hidden = !canLogin;
  if (user) $('account-handle').textContent = `@${user.handle}`;
  $('btn-login').textContent = account?.login === 'dev' ? 'Entrar (teste)' : 'Entrar com GitHub';
  $('account-note').textContent =
    message || (user ? 'Suas partidas valem para o ranking global.' : canLogin ? 'Entre para disputar o ranking global. Sem login, a partida fica só neste navegador.' : '');
}

async function loadAccount() {
  account = await api.me();
  const failed = new URLSearchParams(location.search).get('login') === 'erro';
  if (failed) history.replaceState(null, '', location.pathname);
  paintAccount(failed ? 'O login pelo GitHub falhou. Tente de novo.' : '');
  loadDaily();
}

// ---------- desafio do dia ----------

async function loadDaily() {
  const d = await api.daily();
  // A virada é contada no relógio deste navegador a partir de quanto falta,
  // para não depender de a hora dele bater com a do servidor.
  daily = d && { ...d, resetAt: performance.now() + d.resetsIn };
  paintDaily();
}

function paintDaily() {
  const left = Math.max(0, daily ? daily.resetAt - performance.now() : msToReset());
  const h = Math.floor(left / 3600000);
  const m = Math.floor((left % 3600000) / 60000);
  const turn = h ? `vira em ${h} h ${m} min` : `vira em ${Math.max(1, m)} min`;
  const you = daily?.you;
  const lead = you
    ? `seu melhor: ${you.score.toLocaleString('pt-BR')} (posição ${you.position})`
    : daily?.players
      ? `${daily.players} ${daily.players === 1 ? 'jogador' : 'jogadores'} hoje`
      : 'a mesma partida para todo mundo';
  $('daily-note').textContent = `${lead} · ${turn}`;
}

setInterval(() => {
  if (screen !== 'menu') return;
  if (daily && performance.now() >= daily.resetAt) loadDaily();
  else paintDaily();
}, 30000);

$('btn-login').onclick = async () => {
  if (account?.login === 'github') return api.loginWithGitHub();
  try {
    await api.devLogin($('handle').value.trim().replace(/^@/, ''));
    await loadAccount();
  } catch (err) {
    paintAccount(`Não deu para entrar: ${err.message}.`);
  }
};
$('btn-logout').onclick = async () => {
  await api.logout();
  await loadAccount();
};

// ---------- telas ----------

function show(name) {
  for (const id of ['menu', 'rank', 'practice', 'badges', 'pause', 'result']) $(id).hidden = id !== name;
}

async function start(nextMode, stage = practiceStage) {
  if (screen === 'starting') return;
  mode = nextMode;
  practiceStage = stage;
  screen = 'starting';
  audio.unlock();
  store.name = $('handle').value.trim();
  // Logado: o servidor escolhe a seed e depois refaz a partida para validar.
  // O treino não vale ranking: nem pede partida ao servidor.
  ticket = mode !== 'practice' && account?.user ? await api.newRun(mode) : null;
  let seed = ticket ? ticket.seed : randomSeed();
  runDay = null;
  if (mode === 'daily') {
    // Sem login a seed do dia vem de /api/daily; sem servidor, da própria data.
    if (!ticket) {
      const d = await api.daily();
      seed = d ? d.seed : localSeed(dayKey());
      runDay = d ? d.day : dayKey();
    } else runDay = ticket.day;
  }
  sim = new Sim({ mode: simMode(mode), seed, stage: practiceStage });
  view.setDaily(runDay && dayLabel(runDay));
  guard = createAntiCheat(canvasWatch);
  xray = createXray();
  checkpoint = { sent: 0, busy: false, next: CHECKPOINT_TICKS };
  view.resetFx();
  acc = 0;
  last = performance.now();
  show(null);
  screen = 'playing';
  input.reset();
  input.focus();
}

function pause() {
  if (screen !== 'playing') return;
  screen = 'paused';
  show('pause');
  $('btn-resume').focus();
}
function resume() {
  if (screen !== 'paused') return;
  show(null);
  screen = 'playing';
  acc = 0;
  last = performance.now();
  input.reset();
  input.focus();
}
function toMenu() {
  screen = 'menu';
  view.resetFx();
  show('menu');
  paintDaily();
  paintBadgeCount();
  $('btn-campaign').focus();
}

async function submitGlobal(run, log, ticks, check) {
  const note = $('result-global');
  if (mode === 'practice' || !account || account.login === 'off') return (note.textContent = '');
  if (!account.user) return (note.textContent = 'Entre com o GitHub no menu para disputar o ranking global.');
  if (!run) return (note.textContent = 'Sem conexão com o servidor: esta partida não foi para o ranking global.');
  note.textContent = 'Enviando para o ranking global…';
  try {
    // O relatório do navegador vai junto. O servidor só o usa para agravar; os
    // sinais e as métricas ficam para quem revisa e para a calibração.
    const client = { verdict: check.verdict, review: check.review.length > 0, signals: [...check.hard, ...check.soft, ...check.review], metrics: check.metrics };
    const r = await api.submitRun(run.id, { log, ticks, sim: SIM_VERSION, client });
    note.textContent =
      r.status === 'accepted'
        ? run.day
          ? `Posição ${r.position} no desafio de hoje.`
          : `Posição ${r.position} no ranking global.`
        : r.status === 'review'
          ? 'Partida em revisão: entra no ranking global depois de conferida.'
          : `Partida recusada no ranking global${r.reason ? `: ${r.reason}` : ''}.`;
  } catch (err) {
    note.textContent = `O envio para o ranking global falhou: ${err.message}.`;
  }
  if (run.day) loadDaily();
}

// Em partida que vale ranking, manda ao servidor o trecho do log desde o
// último ponto de controle. Ele anota a hora em que chegou: é o que amarra a
// partida ao relógio de verdade. Falha de rede só adia para a próxima rodada.
function sendCheckpoint() {
  const cp = checkpoint;
  cp.next = sim.tick - (sim.tick % CHECKPOINT_TICKS) + CHECKPOINT_TICKS;
  if (cp.busy) return;
  cp.busy = true;
  const upto = sim.log.length;
  api.checkpoint(ticket.id, { from: cp.sent, tick: sim.tick, entries: sim.log.slice(cp.sent, upto) }).then((r) => {
    if (r.ok) cp.sent = upto;
    else if (Number.isInteger(r.count)) cp.sent = r.count;
    cp.busy = false;
  });
}

function finish() {
  const r = sim.summary();
  // Aqui só entra o que o navegador viu no teclado. A análise do log, que é
  // a que decide o ranking global, roda só no servidor.
  const check = guard.report();
  const practice = mode === 'practice';
  const name = account?.user ? `@${account.user.handle}` : store.name || 'anônimo';
  // Partida com automação confirmada não entra no ranking; suspeita entra marcada.
  const banned = check.verdict === 'bot';
  const pos = banned || practice ? null : store.add(runDay ? `daily:${runDay}` : mode, { name, score: r.score, wpm: r.wpm, accuracy: r.accuracy, stage: r.stageName, won: r.won, verdict: check.verdict, date: Date.now() });

  const time = `${Math.floor(r.seconds / 60)} min ${r.seconds % 60} s`;
  $('result-title').textContent = r.won ? 'Prod salva' : practice ? 'Fim do treino' : 'A prod caiu';
  $('result-title').className = r.won ? 'won' : practice ? '' : 'lost';
  $('result-lede').textContent = r.won
    ? `Você zerou a campanha, de HTML até Rust, e resolveu ${r.bosses} de ${STAGES.length} incidentes.`
    : mode === 'campaign'
      ? `Você segurou até a fase ${r.stage} de ${STAGES.length}, ${r.stageName}.`
      : practice
        ? `Você treinou ${r.stageName} por ${time}.`
      : `Você aguentou ${Math.floor(r.seconds / 60)} min ${r.seconds % 60} s no ${runDay ? `desafio de ${dayLabel(runDay)}` : 'modo infinito'}.`;
  $('result-score').textContent = r.score.toLocaleString('pt-BR');
  $('result-wpm').textContent = r.wpm;
  $('result-acc').textContent = `${r.accuracy}%`;
  $('result-streak').textContent = r.maxStreak;
  $('result-chain').textContent = r.maxChain;
  $('result-combos').textContent = r.grades.S + r.grades.A + r.grades.B;
  $('result-rank').textContent = practice ? 'Treino não vale ranking.' : banned ? 'Partida não salva no ranking deste navegador.' : pos ? `Posição ${pos} no ranking deste navegador (${MODE_NAME[mode].toLowerCase()}).` : 'Ficou fora do ranking deste navegador.';
  $('result-check').textContent = VERDICT[check.verdict].text;
  $('result-check').dataset.verdict = check.verdict;
  $('result-debug').hidden = !CONFIG.debug;
  if (CONFIG.debug) $('result-debug').textContent = JSON.stringify(check, null, 1);
  submitGlobal(ticket, sim.log, sim.tick, check);

  const url = CONFIG.siteUrl || location.origin + location.pathname;
  const text = practice
    ? `Treinei ${r.stageName} no Hotfix: ${r.wpm} WPM com ${r.accuracy}% de precisão. Qual linguagem você digita mais rápido?`
    : runDay
    ? `Desafio do dia no Hotfix (${dayLabel(runDay)}): ${r.score.toLocaleString('pt-BR')} pontos a ${r.wpm} WPM com ${r.accuracy}% de precisão. A partida é a mesma para todo mundo: quem faz mais?`
    : r.won
    ? `Zerei o Hotfix, de HTML até Rust: ${r.score.toLocaleString('pt-BR')} pontos a ${r.wpm} WPM. Quem segura a prod melhor?`
    : `Segurei a prod até ${r.stageName} no Hotfix: ${r.score.toLocaleString('pt-BR')} pontos a ${r.wpm} WPM com ${r.accuracy}% de precisão. Quem dura mais?`;
  $('btn-share').href = `https://x.com/intent/post?text=${encodeURIComponent(text)}&url=${encodeURIComponent(url)}`;

  // Raio-x: onde o jogador erra e em que linguagem ele rende mais.
  const x = xray.report();
  $('xray').hidden = !x.weak.length && !x.langs.length;
  $('xray-weak').textContent = x.weak.length
    ? `Seu ponto fraco: ${x.weak.map((w) => `${w.ch === ' ' ? 'espaço' : w.ch} (${w.misses} ${w.misses === 1 ? 'erro' : 'erros'} em ${w.total})`).join(', ')}.`
    : 'Nenhum caractere errado mais de uma vez.';
  const top = Math.max(1, ...x.langs.map((l) => l.wpm));
  $('xray-langs').replaceChildren(
    ...x.langs.map((l) => {
      const li = document.createElement('li');
      const bar = document.createElement('span');
      bar.className = 'bar';
      bar.style.setProperty('--fill', `${Math.round((l.wpm / top) * 100)}%`);
      bar.style.setProperty('--lang', STAGES.find((s) => s.id === l.id).color);
      const name = document.createElement('span');
      name.textContent = l.name;
      const wpm = document.createElement('strong');
      wpm.textContent = `${l.wpm} WPM`;
      li.append(name, bar, wpm);
      return li;
    }),
  );

  // Conquistas: só em partida que vale (treino e automação ficam de fora).
  const fresh = banned || practice ? [] : earned({ mode, r, x, dailyStreak: runDay ? store.markDaily(runDay) : 0 }, store.achievements);
  if (fresh.length) store.unlock(fresh.map((a) => a.id));
  $('unlocked').hidden = !fresh.length;
  $('unlocked-list').replaceChildren(...fresh.map((a) => badgeItem(a, true)));

  drawCard($('card'), {
    headline: r.won
      ? 'Prod salva: campanha zerada'
      : mode === 'campaign'
        ? `Fase ${r.stage} de ${STAGES.length}: ${r.stageName}`
        : practice
          ? `Treino de ${r.stageName}`
          : runDay
            ? `Desafio do dia ${dayLabel(runDay)}`
            : `${time} de sobrevivência`,
    tone: r.won ? 'won' : mode === 'campaign' ? 'lost' : 'plain',
    mode: MODE_NAME[mode],
    score: r.score.toLocaleString('pt-BR'),
    stats: [['WPM', String(r.wpm)], ['precisão', `${r.accuracy}%`], ['maior sequência', String(r.maxStreak)]],
    who: name,
    site: url.replace(/^https?:\/\//, '').replace(/\/$/, ''),
  });
  $('card-note').textContent = 'Cole a imagem no post para mostrar o resultado.';

  screen = 'result';
  view.resetFx();
  show('result');
  // Quem morreu ainda está batendo nas teclas: o botão só aceita Enter depois.
  const again = $('btn-again');
  again.disabled = true;
  setTimeout(() => {
    again.disabled = false;
    if (screen === 'result') again.focus();
  }, 900);
}

// me = { handle, standing } do jogador logado, para destacar a linha dele.
function fillTable(body, rows, toCells, me) {
  body.replaceChildren();
  if (!rows.length) {
    const td = body.insertRow().insertCell();
    td.colSpan = 4;
    td.className = 'empty';
    td.textContent = 'Nenhuma partida ainda. Jogue uma para aparecer aqui.';
    return;
  }
  rows.forEach((row, i) => {
    const tr = body.insertRow();
    if (me && row.handle === me.handle) tr.className = 'me';
    tr.insertCell().textContent = i + 1;
    const who = tr.insertCell();
    const { name, mark } = toCells(row);
    who.textContent = name;
    if (mark) {
      const tag = document.createElement('span');
      tag.className = 'flag';
      tag.textContent = mark;
      who.append(' ', tag);
    }
    tr.insertCell().textContent = row.score.toLocaleString('pt-BR');
    tr.insertCell().textContent = `${row.wpm} WPM, ${row.won ? 'zerou' : row.stage}`;
  });
  // Quem ficou abaixo da lista vê a própria posição no fim.
  if (me?.standing && !rows.some((row) => row.handle === me.handle)) {
    const tr = body.insertRow();
    tr.className = 'me';
    tr.insertCell().textContent = me.standing.position;
    tr.insertCell().textContent = `@${me.handle}`;
    tr.insertCell().textContent = me.standing.score.toLocaleString('pt-BR');
    tr.insertCell().textContent = 'sua melhor';
  }
}

async function renderRank() {
  const modes = ['daily', 'campaign', 'endless'];
  const online = account && account.login !== 'off';
  const boards = online ? await Promise.all(modes.map((m) => api.leaderboard(m))) : null;
  const global = boards?.every(Boolean);
  $('rank-lede').textContent = global
    ? 'Ranking global: a melhor partida de cada jogador, refeita e conferida no servidor.'
    : 'Partidas salvas neste navegador.';
  const today = global ? boards[0].day : dayKey();
  $('rank-daily-title').textContent = `Desafio de ${dayLabel(today)}`;
  modes.forEach((m, i) => {
    const handle = account?.user?.handle;
    if (global) fillTable($(`rank-${m}`), boards[i].rows, (row) => ({ name: `@${row.handle}` }), handle && { handle, standing: boards[i].you });
    else fillTable($(`rank-${m}`), store.scores(m === 'daily' ? `daily:${today}` : m).slice(0, 10), (row) => ({ name: row.name, mark: VERDICT[row.verdict]?.mark }));
  });
}

// ---------- treino e conquistas ----------

function renderPractice() {
  $('practice-list').replaceChildren(
    ...STAGES.map((s, i) => {
      const b = document.createElement('button');
      b.textContent = s.name;
      b.style.setProperty('--lang', s.color);
      b.onclick = () => start('practice', i);
      return b;
    }),
  );
}

function badgeItem(a, have) {
  const li = document.createElement('li');
  li.className = have ? 'have' : '';
  const name = document.createElement('strong');
  name.textContent = a.name;
  const desc = document.createElement('span');
  desc.textContent = a.desc;
  li.append(name, desc);
  return li;
}

function renderBadges() {
  const have = store.achievements;
  $('badges-lede').textContent = `${Object.keys(have).length} de ${ACHIEVEMENTS.length} desbloqueadas neste navegador.`;
  $('badges-list').replaceChildren(...ACHIEVEMENTS.map((a) => badgeItem(a, !!have[a.id])));
}

function paintBadgeCount() {
  $('badges-count').textContent = `${Object.keys(store.achievements).length}/${ACHIEVEMENTS.length}`;
}

// ---------- entrada ----------

// t é a hora em que a tecla foi apertada. A simulação anda até ali antes de
// recebê-la, então o tick registrado no log é o da tecla, não o do quadro em
// que o navegador conseguiu entregá-la.
const input = createInput(kbd, {
  onText(text, t) {
    if (screen !== 'playing') return;
    advance(t);
    guard.chars(text, t);
    for (const ch of text) sim.input(ch);
  },
  onKeyDown: (e) => screen === 'playing' && guard.keydown(e),
  onKeyUp: (e) => screen === 'playing' && guard.keyup(e),
  onEscape(t) {
    if (screen !== 'playing') return;
    advance(t);
    if (sim.target) sim.input(RELEASE);
    else pause();
  },
  onRelease(t) {
    if (screen !== 'playing') return;
    advance(t);
    sim.input(RELEASE);
  },
  onPaste: () => screen === 'playing' && guard.paste(),
  onUntrusted: () => screen === 'playing' && guard.untrusted(),
  onBlur: () => pause(),
});

// Clicar no jogo não pode tirar o foco do teclado.
$('app').addEventListener('mousedown', (e) => {
  if (screen === 'playing') {
    e.preventDefault();
    input.focus();
  }
});
document.addEventListener('visibilitychange', () => document.hidden && pause());
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (screen === 'paused') resume();
  else if (['result', 'rank', 'practice', 'badges'].includes(screen)) toMenu();
});

$('btn-campaign').onclick = () => start('campaign');
$('btn-daily').onclick = () => start('daily');
$('btn-endless').onclick = () => start('endless');
$('btn-rank').onclick = async () => {
  await renderRank();
  screen = 'rank';
  show('rank');
  $('btn-rank-back').focus();
};
$('btn-rank-back').onclick = toMenu;
$('btn-practice').onclick = () => {
  renderPractice();
  screen = 'practice';
  show('practice');
  $('practice-list').children[practiceStage].focus();
};
$('btn-practice-back').onclick = toMenu;
$('btn-badges').onclick = () => {
  renderBadges();
  screen = 'badges';
  show('badges');
  $('btn-badges-back').focus();
};
$('btn-badges-back').onclick = toMenu;
$('btn-card-copy').onclick = async () => {
  try {
    await copyCard($('card'));
    $('card-note').textContent = 'Imagem copiada: cole no post do X.';
  } catch {
    $('card-note').textContent = 'Este navegador não deixa copiar imagem: use "Baixar imagem".';
  }
};
$('btn-card-save').onclick = async () => {
  await downloadCard($('card'), 'hotfix-resultado.png');
  $('card-note').textContent = 'Imagem baixada: anexe ao post do X.';
};
$('btn-resume').onclick = resume;
$('btn-restart').onclick = () => start(mode);
$('btn-quit').onclick = toMenu;
$('btn-again').onclick = () => start(mode);
$('btn-menu').onclick = toMenu;
$('handle').value = store.name;
$('handle').onchange = () => (store.name = $('handle').value.trim());
// O link só aparece depois de configurado em config.js.
$('coffee').href = CONFIG.supportUrl;
$('coffee').hidden = !CONFIG.supportUrl || CONFIG.supportUrl.includes('SEU_USUARIO');
// Patrocínio: texto puro vindo de config.js, sem script nem imagem de terceiros.
const sponsor = CONFIG.sponsor;
if (sponsor?.name && /^https:\/\//.test(sponsor.url)) {
  for (const el of document.querySelectorAll('.sponsor')) {
    const link = el.querySelector('a');
    link.href = sponsor.url;
    link.textContent = sponsor.name;
    el.querySelector('span').textContent = sponsor.tagline ? `· ${sponsor.tagline}` : '';
    el.hidden = false;
  }
}

const soundBtn = $('btn-sound');
const paintSound = () => (soundBtn.textContent = audio.on ? 'Som ligado' : 'Som desligado');
soundBtn.onclick = () => {
  audio.on = !audio.on;
  store.sound = audio.on;
  paintSound();
};
paintSound();
$('campaign-note').textContent = `${STAGES.length} fases, de HTML até Rust`;
// Só em localhost com ?debug=1: deixa inspecionar a partida pelo console.
if (CONFIG.debug) globalThis.__hotfix = { get sim() { return sim; } };
paintAccount();
paintDaily();
paintBadgeCount();
loadAccount();
mountDecoys($('lanes'));

// ---------- laço principal ----------

function playSounds(events) {
  for (const ev of events) {
    xray.feed(ev);
    if (ev.type === 'hit') audio.hit(ev.streak, ev.mult);
    else if (ev.type === 'miss') audio.miss();
    else if (ev.type === 'drop' && ev.cause === 'miss' && ev.from > ev.mult) audio.drop();
    else if (ev.type === 'tier') audio.tier(ev.mult);
    else if (ev.type === 'kill' && !ev.blasted) audio.kill(ev.chain);
    else if (ev.type === 'breach') audio.breach();
    else if (ev.type === 'blast' && ev.strip > 0) audio.blast(ev.grade);
    else if (ev.type === 'stageClear') audio.clear();
    else if (ev.type === 'boon') audio.boon();
    else if (ev.type === 'boss') audio.boss();
    else if (ev.type === 'bossLine') audio.kill();
    else if (ev.type === 'bossKill') audio.blast('S');
    else if (ev.type === 'bossBreach') audio.breach();
    else if (ev.type === 'trapTyped') {
      audio.trap();
      guard.trapTyped();
    } else if (ev.type === 'lock') guard.lock(ev.latencyMs);
  }
}

// Segundos desde a última vez que o relógio foi contado, no máximo `cap`.
// Uma hora que já passou (tecla apertada antes do último quadro e entregue
// depois) conta zero: o tempo do jogo não volta.
function elapsed(t, cap) {
  const at = Math.min(t, performance.now());
  if (!(at > last)) return 0;
  const dt = Math.min(cap, (at - last) / 1000);
  last = at;
  return dt;
}

// Leva a simulação até o instante t. Ela anda pelo relógio, não pela contagem
// de quadros, e é chamada a cada quadro e a cada tecla: em máquina lenta o
// jogo desenha menos vezes, mas não fica mais devagar que o relógio do
// servidor nem junta no mesmo tick as teclas que chegaram entre dois quadros.
function advance(t) {
  acc += elapsed(t, CATCH_UP);
  while (acc >= STEP) {
    sim.step();
    acc -= STEP;
  }
}

function frame(now) {
  if (screen === 'playing' || screen === 'ending') {
    advance(now);
    if (ticket && screen === 'playing' && sim.tick >= checkpoint.next) sendCheckpoint();
    const events = sim.events.splice(0);
    playSounds(events);
    view.consume(events, now);
    view.draw(sim, now);
    if (sim.done && screen === 'playing') {
      screen = 'ending';
      endAt = now + 1500;
    }
    if (screen === 'ending' && now >= endAt) finish();
  } else if (screen === 'paused') {
    elapsed(now, 0);
    view.draw(sim, now);
  } else {
    acc += elapsed(now, 0.1);
    while (acc >= STEP) {
      stepDemo(demo);
      acc -= STEP;
    }
    if (demo.sim.done || demo.sim.tick > TICK_RATE * 90) demo = newDemo();
    view.consume(demo.sim.events.splice(0), now, { attract: true });
    view.draw(demo.sim, now, { attract: true });
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
