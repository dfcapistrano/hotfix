// Desenho no canvas. O texto dos inimigos só existe aqui, como pixels:
// não há nó de DOM com as palavras para um script raspar.
//
// O código que o jogador digita também não passa por fillText: cada caractere
// é copiado de um atlas de glifos com drawImage. Quem intercepta fillText para
// ler a partida só enxerga o placar, os avisos e os fantasmas (textos-isca
// desenhados e apagados no mesmo quadro, que nunca aparecem na tela).

import { FIELD, BOSS, laneY, gradeFor, TICK_RATE } from './sim.js';
import { STAGES, DECOYS } from './content.js';

const W = FIELD.w;
const H = FIELD.h;
const CW = FIELD.charW;
const C = { ink: '#151433', deep: '#0e0d26', slate: '#1f1e47', line: '#3a3985', paper: '#efe9d8', dim: '#9b97c4', amber: '#ffb627', alert: '#ff4d3d', mint: '#6ef0c2' };
const MONO = '"JetBrains Mono", ui-monospace, "SF Mono", Menlo, Consolas, monospace';
const DISPLAY = '"Jersey 10", "JetBrains Mono", ui-monospace, monospace';
const LANG = Object.fromEntries(STAGES.map((s) => [s.id, s]));
const TYPED = 'rgba(239,233,216,0.2)'; // caractere já digitado
const IDLE = 'rgba(239,233,216,0.5)'; // linha do chefe que ainda não chegou a vez
const ASCII = Array.from({ length: 94 }, (_, i) => String.fromCharCode(33 + i));
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

const BUG = [
  ['..X...X..', '...X.X...', '..XXXXX..', 'X.XXXXX.X', '.XXXXXXX.', 'X.XXXXX.X', '.XXXXXXX.', 'X..XXX..X'],
  ['..X...X..', '...X.X...', '..XXXXX..', '.XXXXXXX.', 'X.XXXXX.X', '.XXXXXXX.', 'X.XXXXX.X', '.X.XXX.X.'],
];
const PLUS = ['...XXX...', '...XXX...', '...XXX...', 'XXXXXXXXX', 'XXXXXXXXX', '...XXX...', '...XXX...', '...XXX...'];
const SKULL = ['.XXXXXXX.', 'XXXXXXXXX', 'X..XXX..X', 'X..XXX..X', 'XXXX.XXXX', '.XXXXXXX.', '.X.X.X.X.', '.X.X.X.X.'];

const COMBO_TEXT = {
  S: 'kill -9 em tudo que estava na tela',
  A: '8 caracteres arrancados de cada bug',
  B: '4 caracteres arrancados de cada bug',
  C: 'devagar demais para o combo',
};

export function createRenderer(canvas) {
  const ctx = canvas.getContext('2d');
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let dpr = 1;
  let scale = 1;
  let ox = 0;
  let oy = 0;
  let fx;

  const resetFx = () => {
    fx = { beams: [], parts: [], floats: [], rings: [], banner: null, toast: null, shakeAt: -1e9, missAt: -1e9, hurtAt: -1e9 };
  };
  resetFx();

  // ---------- atlas de glifos ----------

  // Um atlas por (tamanho, cor), na resolução da tela. A ordem dos glifos é
  // sorteada a cada atlas: a posição de onde um drawImage copia não diz qual
  // caractere é sem ter acompanhado também a montagem.
  const atlases = new Map();
  let tx = 0; // translação atual do canvas, em pixels do dispositivo
  let ty = 0;
  function atlas(size, color, cw) {
    const key = `${size}|${color}`;
    let a = atlases.get(key);
    if (a) return a;
    const k = dpr * scale;
    const cellW = Math.ceil((cw + 4) * k);
    const cellH = Math.ceil(size * 1.5 * k);
    const cols = 16;
    const order = [...ASCII].sort(() => Math.random() - 0.5);
    const cv = document.createElement('canvas');
    cv.width = cols * cellW;
    cv.height = Math.ceil(order.length / cols) * cellH;
    const g = cv.getContext('2d');
    g.font = `600 ${size * k}px ${MONO}`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillStyle = color;
    const at = new Map();
    order.forEach((ch, i) => {
      const x = (i % cols) * cellW;
      const y = Math.floor(i / cols) * cellH;
      g.fillText(ch, x + cellW / 2, y + cellH / 2);
      at.set(ch, [x, y]);
    });
    a = { cv, at, cellW, cellH, w: cellW / k, h: cellH / k };
    atlases.set(key, a);
    return a;
  }
  // Desenha um caractere do código centrado em (cx, cy), copiando do atlas.
  function glyph(ch, cx, cy, size, color, cw) {
    const a = atlas(size, color, cw);
    const cell = a.at.get(ch);
    if (!cell) {
      // fora do ASCII (não acontece com o conteúdo atual): texto comum
      ctx.font = `600 ${size}px ${MONO}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = color;
      ctx.fillText(ch, cx, cy);
      return;
    }
    // Encaixa no pixel do dispositivo: a cópia sai 1:1 e a letra não borra.
    const k = dpr * scale;
    const gx = (Math.round((cx - a.w / 2) * k + tx) - tx) / k;
    const gy = (Math.round((cy - a.h / 2) * k + ty) - ty) / k;
    ctx.drawImage(a.cv, cell[0], cell[1], a.cellW, a.cellH, gx, gy, a.w, a.h);
  }
  // A fonte chega depois do primeiro quadro: os atlas feitos antes ficaram com a fonte reserva.
  document.fonts?.ready.then(() => atlases.clear());
  document.fonts?.addEventListener?.('loadingdone', () => atlases.clear());

  // ---------- fantasmas ----------

  // Textos-isca que andam pelas pistas como se fossem bugs, desenhados com
  // fillText do jeito que o jogo desenhava o código e apagados logo em
  // seguida pelo fundo do quadro. Ninguém os vê; quem digita um deles estava
  // lendo as chamadas do canvas, e o servidor reconhece a isca no log.
  const ghosts = [];
  let ghostAt = 0;
  function drawGhosts(now) {
    const dt = Math.min(0.1, (now - ghostAt) / 1000);
    ghostAt = now;
    while (ghosts.length < 3) ghosts.push({ text: pick(DECOYS), lane: Math.floor(Math.random() * FIELD.lanes), x: W + 10 + Math.random() * 300, speed: 70 + Math.random() * 70 });
    ctx.font = `600 21px ${MONO}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = C.paper;
    for (const g of ghosts) {
      g.x -= g.speed * dt;
      for (let i = 0; i < g.text.length; i++) if (g.text[i] !== ' ') ctx.fillText(g.text[i], g.x + 14 + i * CW + CW / 2, laneY(g.lane) + 1);
    }
    for (let i = ghosts.length - 1; i >= 0; i--) if (ghosts[i].x <= FIELD.baseX) ghosts.splice(i, 1);
  }

  const resize = () => {
    atlases.clear();
    dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = canvas.clientWidth || 1;
    const h = canvas.clientHeight || 1;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    scale = Math.min(w / W, h / H);
    ox = (w - W * scale) / 2;
    oy = (h - H * scale) / 2;
  };
  new ResizeObserver(resize).observe(canvas);
  resize();

  for (const f of [`600 21px ${MONO}`, `400 64px ${DISPLAY}`]) document.fonts?.load(f);

  // ---------- eventos da simulação viram efeitos ----------

  // '29/11' quando a partida em curso é o desafio do dia; null nas outras.
  let daily = null;
  const setDaily = (label) => (daily = label);

  function consume(events, now) {
    for (const ev of events) {
      switch (ev.type) {
        case 'hit':
          fx.beams.push({ x: ev.x, y: ev.y, t: now });
          break;
        case 'miss':
          fx.missAt = now;
          break;
        case 'kill':
          for (let i = 0; i < ev.text.length; i++) {
            if (ev.text[i] === ' ') continue;
            fx.parts.push({ ch: ev.text[i], x: ev.x + 14 + i * CW, y: ev.y, vx: 40 + Math.random() * 220, vy: -160 + Math.random() * 240, t: now, color: LANG[ev.lang]?.color || C.paper });
          }
          fx.floats.push({ text: `+${ev.gain}`, x: ev.x + 20, y: ev.y - 26, t: now, color: C.amber });
          break;
        case 'blast':
          if (ev.strip > 0) fx.rings.push({ x: ev.x, y: ev.y, t: now });
          fx.banner = { title: `combo ${ev.grade}`, sub: COMBO_TEXT[ev.grade], color: ev.strip > 0 ? C.mint : C.dim, t: now, dur: 1500, size: 96 };
          break;
        case 'bossLine':
          for (let i = 0; i < ev.text.length; i++) {
            if (ev.text[i] === ' ') continue;
            fx.parts.push({ ch: ev.text[i], x: ev.x + 14 + i * CW, y: ev.y, vx: 40 + Math.random() * 220, vy: -160 + Math.random() * 240, t: now, color: LANG[ev.lang]?.color || C.paper });
          }
          fx.floats.push({ text: `+${ev.gain}`, x: ev.x + 20, y: ev.y - 26, t: now, color: C.amber });
          break;
        case 'boss':
          fx.banner = { title: 'incidente', sub: `${ev.name}: digite as linhas antes que chegue à prod`, color: C.alert, t: now, dur: 2600, size: 130 };
          break;
        case 'bossKill':
          fx.rings.push({ x: ev.x, y: ev.y, t: now });
          fx.banner = { title: 'incidente resolvido', sub: `${ev.name}: +${ev.bonus.toLocaleString('pt-BR')}`, color: C.mint, t: now, dur: 1800, size: 96 };
          break;
        case 'bossBreach':
          fx.shakeAt = now;
          fx.hurtAt = now;
          fx.banner = { title: 'incidente em prod', sub: `${ev.name} chegou à produção`, color: C.alert, t: now, dur: 1800, size: 96 };
          break;
        case 'boon':
          fx.floats.push({ text: ev.effect === 'heal' ? `prod +${ev.heal}%` : 'bugs congelados', x: ev.x + 20, y: ev.y - 26, t: now, color: C.mint });
          fx.toast =
            ev.effect === 'heal'
              ? { text: `${ev.text}: a prod recuperou ${ev.heal}%.`, t: now, dur: 2600, color: C.mint }
              : { text: `${ev.text}: bugs parados por ${ev.seconds} s.`, t: now, dur: ev.seconds * 1000, color: C.mint };
          break;
        case 'boonIntro':
          fx.toast = { text: 'Comando em verde é do bem: digite até o fim para recuperar a prod ou parar os bugs.', t: now, dur: 6500, color: C.mint };
          break;
        case 'breach':
          fx.shakeAt = now;
          fx.hurtAt = now;
          fx.floats.push({ text: 'bug em produção', x: FIELD.baseX + 12, y: ev.y - 26, t: now, color: C.alert });
          break;
        case 'trapTyped':
          fx.shakeAt = now;
          fx.hurtAt = now;
          fx.banner = { title: 'você rodou isso em prod', sub: ev.text, color: C.alert, t: now, dur: 1800, size: 72 };
          break;
        case 'trapPassed':
          fx.floats.push({ text: 'armadilha ignorada', x: FIELD.baseX + 12, y: ev.y - 26, t: now, color: C.mint });
          break;
        case 'trapIntro':
          fx.toast = { text: 'Comando em vermelho com caveira é armadilha: não digite, deixe passar.', t: now, dur: 6500, color: C.alert };
          break;
        case 'unlock':
          fx.toast = { text: `Agora também aparece ${ev.name}.`, t: now, dur: 3500, color: C.mint };
          break;
        case 'stage':
          fx.banner =
            ev.mode === 'campaign'
              ? { title: STAGES[ev.index].name, sub: `fase ${ev.index + 1} de ${STAGES.length}`, color: STAGES[ev.index].color, t: now, dur: 2300, size: 150 }
              : ev.mode === 'practice'
                ? { title: STAGES[ev.index].name, sub: 'treino: não vale ranking', color: STAGES[ev.index].color, t: now, dur: 2300, size: 150 }
                : daily
                  ? { title: 'Desafio do dia', sub: `${daily}: a mesma partida para todo mundo`, color: C.amber, t: now, dur: 2300, size: 120 }
                  : { title: 'Modo infinito', sub: 'todas as linguagens, cada vez mais rápido', color: C.amber, t: now, dur: 2300, size: 120 };
          break;
        case 'gameover':
          fx.banner = { title: 'a prod caiu', sub: '', color: C.alert, t: now, dur: 4000, size: 150 };
          break;
        case 'victory':
          fx.banner = { title: 'prod salva', sub: 'você zerou a campanha', color: C.mint, t: now, dur: 4000, size: 150 };
          break;
      }
    }
  }

  // ---------- peças ----------

  function sprite(rows, x, y, px, color) {
    ctx.fillStyle = color;
    for (let r = 0; r < rows.length; r++) for (let c = 0; c < rows[r].length; c++) if (rows[r][c] === 'X') ctx.fillRect(x + c * px, y + r * px, px, px);
  }

  function drawField(now, frozen) {
    if (frozen) {
      ctx.fillStyle = 'rgba(110,240,194,0.07)';
      ctx.fillRect(FIELD.baseX, laneY(0) - 28, W - FIELD.baseX + 4000, laneY(FIELD.lanes - 1) - laneY(0) + 56);
    }
    ctx.strokeStyle = frozen ? C.mint : C.line;
    ctx.globalAlpha = 0.45;
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 13]);
    ctx.lineDashOffset = reduceMotion || frozen ? 0 : (now / 40) % 16;
    ctx.beginPath();
    for (let i = 0; i < FIELD.lanes; i++) {
      ctx.moveTo(FIELD.baseX, laneY(i) + 0.5);
      ctx.lineTo(W + 4000, laneY(i) + 0.5);
    }
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;
  }

  function drawBase(sim, now) {
    const hurt = now - fx.hurtAt < 320;
    const up = Math.ceil((sim.integrity / 100) * FIELD.lanes);
    for (let i = 0; i < FIELD.lanes; i++) {
      const y = laneY(i);
      const alive = i < up;
      ctx.fillStyle = alive ? C.slate : C.deep;
      ctx.fillRect(40, y - 21, 112, 42);
      ctx.strokeStyle = hurt ? C.alert : C.line;
      ctx.lineWidth = hurt ? 2 : 1;
      ctx.strokeRect(40.5, y - 20.5, 111, 41);
      const blink = alive && Math.floor(now / 380 + i * 1.7) % 5 !== 0;
      ctx.fillStyle = alive ? (blink ? C.amber : '#7a5a1c') : C.alert;
      ctx.fillRect(52, y - 4, 8, 8);
      ctx.fillStyle = alive ? C.line : '#2a1730';
      for (let v = 0; v < 4; v++) ctx.fillRect(74 + v * 18, y - 8, 10, 16);
    }
    ctx.fillStyle = hurt ? C.alert : C.amber;
    ctx.fillRect(FIELD.baseX - 6, laneY(0) - 28, 3, laneY(FIELD.lanes - 1) - laneY(0) + 56);

    ctx.textBaseline = 'alphabetic';
    ctx.textAlign = 'left';
    ctx.font = `400 28px ${DISPLAY}`;
    ctx.fillStyle = C.dim;
    ctx.fillText('prod', 40, 610);
    ctx.textAlign = 'right';
    ctx.fillStyle = sim.integrity > 35 ? C.paper : C.alert;
    ctx.fillText(`${Math.round(sim.integrity)}%`, 152, 610);
  }

  // Uma linha de código: o que já foi digitado some, o próximo caractere do
  // alvo ganha o cursor. `live` = é a linha que o jogador pode digitar agora.
  function drawText(text, x, y, progress, { target, hi, ink = C.paper, live = true }) {
    for (let i = 0; i < text.length; i++) {
      const cx = x + 14 + i * CW + CW / 2;
      const ch = text[i];
      const next = live && target && i === progress;
      let color = live ? ink : IDLE;
      if (next) {
        ctx.fillStyle = hi;
        ctx.fillRect(cx - CW / 2, y - 13, CW, 26);
        color = C.ink;
      } else if (i < progress) {
        color = TYPED;
      }
      if (ch === ' ') {
        if (i >= progress && !next) {
          ctx.fillStyle = 'rgba(155,151,196,0.55)';
          ctx.fillRect(cx - 1.5, y - 1.5, 3, 3);
        }
        continue;
      }
      glyph(ch, cx, y + 1, 21, color, CW);
    }
  }

  // O chefe: uma caixa com todas as linhas do incidente, digitadas em ordem.
  function drawBoss(e, sim, now) {
    const n = e.lines.length;
    const target = e.id === sim.targetId;
    const color = LANG[e.lang]?.color || C.paper;
    const fw = Math.max(...e.lines.map((l) => l.length)) * CW + 28;
    const h = n * BOSS.lineH + 18;
    const top = laneY(e.lane) - h / 2;

    ctx.fillStyle = C.deep;
    ctx.fillRect(e.x, top, fw, h);
    ctx.fillStyle = color;
    ctx.fillRect(e.x, top, 6, h);
    ctx.lineWidth = target ? 3 : 2;
    ctx.strokeStyle = target ? C.amber : C.alert;
    ctx.strokeRect(e.x + 0.5, top + 0.5, fw - 1, h - 1);

    for (let i = 0; i < n; i++) {
      const y = laneY(e.lane) + (i - (n - 1) / 2) * BOSS.lineH;
      const done = i < e.line;
      drawText(e.lines[i], e.x, y, done ? e.lines[i].length : i === e.line ? e.progress : 0, { target, hi: C.amber, live: i === e.line });
    }

    const frame = reduceMotion ? 0 : Math.floor(now / 170 + e.id) % 2;
    sprite(BUG[frame], e.x + fw + 12, laneY(e.lane) - 24, 6, color);

    ctx.font = `400 12px ${MONO}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = C.alert;
    ctx.fillText(`incidente: ${e.name} · linha ${e.line + 1} de ${n}`, e.x, top - 6);
  }

  function drawEnemy(e, sim, now) {
    if (e.kind === 'boss') return drawBoss(e, sim, now);
    const y = laneY(e.lane);
    const len = e.text.length;
    const trap = e.kind === 'trap';
    const boon = e.kind === 'boon';
    const snippet = e.kind === 'snippet';
    const target = e.id === sim.targetId;
    const color = trap ? C.alert : boon ? C.mint : LANG[e.lang]?.color || C.paper;
    const h = snippet ? 44 : 36;
    const fw = len * CW + 28;
    const top = y - h / 2;

    ctx.fillStyle = trap ? '#3a1226' : boon ? '#12382f' : C.slate;
    ctx.fillRect(e.x, top, fw, h);
    ctx.fillStyle = color;
    ctx.fillRect(e.x, top, 4, h);
    ctx.lineWidth = target ? 2.5 : trap || boon ? 1.5 : 1;
    ctx.strokeStyle = target ? (trap ? C.alert : boon ? C.mint : C.amber) : trap ? C.alert : boon ? C.mint : C.line;
    if (trap) {
      ctx.setLineDash([9, 6]);
      ctx.lineDashOffset = reduceMotion ? 0 : -(now / 50) % 15;
    }
    ctx.strokeRect(e.x + 0.5, top + 0.5, fw - 1, h - 1);
    ctx.setLineDash([]);

    drawText(e.text, e.x, y, e.progress, { target, hi: trap ? C.alert : boon ? C.mint : C.amber, ink: trap ? '#ffa79d' : boon ? '#c9ffe9' : C.paper });

    const frame = reduceMotion ? 0 : Math.floor(now / 170 + e.id) % 2;
    if (trap) sprite(SKULL, e.x + fw + 8, y - 12, 3, C.alert);
    else if (boon) sprite(PLUS, e.x + fw + 8, y - 12, 3, C.mint);
    else sprite(BUG[frame], e.x + fw + 8, y - 12, 3, color);

    if (trap || snippet || boon) {
      ctx.font = `400 12px ${MONO}`;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';
      if (trap) {
        ctx.fillStyle = C.alert;
        ctx.fillText('armadilha: não digite', e.x, top - 6);
      } else if (boon) {
        ctx.fillStyle = C.mint;
        ctx.fillText(e.effect === 'heal' ? 'do bem: recupera a prod' : 'do bem: para os bugs', e.x, top - 6);
      } else {
        ctx.fillStyle = C.mint;
        const typed = e.progress - e.lockProgress;
        const live = target && typed >= 10 ? `ritmo de combo ${gradeFor(typed, sim.tick - e.lockTick).grade}` : 'função: digite rápido para o combo';
        ctx.fillText(live, e.x, top - 6);
      }
    }
  }

  function drawFx(now) {
    ctx.lineWidth = 2;
    fx.beams = fx.beams.filter((b) => now - b.t < 130);
    for (const b of fx.beams) {
      const k = 1 - (now - b.t) / 130;
      ctx.globalAlpha = k;
      ctx.strokeStyle = C.amber;
      ctx.beginPath();
      ctx.moveTo(FIELD.baseX - 4, b.y + 16);
      ctx.lineTo(b.x, b.y + 16);
      ctx.stroke();
      ctx.fillStyle = C.paper;
      ctx.fillRect(b.x - 3, b.y + 13, 6, 6);
    }
    ctx.globalAlpha = 1;

    fx.rings = fx.rings.filter((r) => now - r.t < 520);
    for (const r of fx.rings) {
      const k = (now - r.t) / 520;
      ctx.globalAlpha = 1 - k;
      ctx.strokeStyle = C.mint;
      ctx.lineWidth = 6 * (1 - k) + 1;
      ctx.beginPath();
      ctx.arc(r.x, r.y, 30 + k * 900, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;

    fx.parts = fx.parts.filter((p) => now - p.t < 620);
    ctx.font = `600 21px ${MONO}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const p of fx.parts) {
      const s = (now - p.t) / 1000;
      ctx.globalAlpha = 1 - s / 0.62;
      ctx.fillStyle = p.color;
      ctx.fillText(p.ch, p.x + p.vx * s, p.y + p.vy * s + 420 * s * s);
    }
    ctx.globalAlpha = 1;

    fx.floats = fx.floats.filter((f) => now - f.t < 900);
    ctx.font = `600 15px ${MONO}`;
    ctx.textAlign = 'left';
    for (const f of fx.floats) {
      const k = (now - f.t) / 900;
      ctx.globalAlpha = 1 - k * k;
      ctx.fillStyle = f.color;
      ctx.fillText(f.text, f.x, f.y - k * 22);
    }
    ctx.globalAlpha = 1;
  }

  function drawHud(sim) {
    ctx.textBaseline = 'alphabetic';
    // esquerda: fase
    ctx.textAlign = 'left';
    ctx.font = `400 48px ${DISPLAY}`;
    const campaign = sim.mode === 'campaign';
    const staged = sim.mode !== 'endless'; // campanha e treino mostram a linguagem
    ctx.fillStyle = staged ? sim.stage.color : C.amber;
    ctx.fillText(staged ? sim.stage.name : daily ? `Desafio ${daily}` : 'Infinito', 40, 52);
    ctx.font = `400 13px ${MONO}`;
    ctx.fillStyle = C.dim;
    const secs = Math.floor(sim.activeTicks / TICK_RATE);
    const clock = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
    const boss = sim.boss;
    ctx.fillText(campaign ? `fase ${sim.stageIndex + 1} de ${STAGES.length}${boss ? ' · incidente' : ''}` : staged ? `treino · ${clock}` : `${clock} de sobrevivência`, 40, 74);
    if (campaign) {
      // Na onda a barra enche; no chefe ela mostra quanto do incidente falta.
      let fill = sim.progress;
      if (boss) {
        const total = boss.lines.reduce((n, l) => n + l.length, 0);
        const typed = boss.lines.slice(0, boss.line).reduce((n, l) => n + l.length, 0) + boss.progress;
        fill = 1 - typed / total;
      }
      ctx.fillStyle = C.slate;
      ctx.fillRect(40, 84, 220, 5);
      ctx.fillStyle = boss ? C.alert : sim.stage.color;
      ctx.fillRect(40, 84, 220 * fill, 5);
    }
    // centro: placar
    ctx.textAlign = 'center';
    ctx.font = `400 68px ${DISPLAY}`;
    ctx.fillStyle = C.paper;
    ctx.fillText(sim.score.toLocaleString('pt-BR'), W / 2, 58);
    ctx.font = `600 14px ${MONO}`;
    ctx.fillStyle = sim.mult > 1 ? C.amber : C.dim;
    ctx.fillText(`×${sim.mult}   sequência ${sim.streak}`, W / 2, 82);
    // direita: ritmo
    ctx.textAlign = 'right';
    ctx.font = `400 48px ${DISPLAY}`;
    ctx.fillStyle = C.paper;
    ctx.fillText(`${Math.round(sim.wpm)} WPM`, W - 40, 52);
    ctx.font = `400 13px ${MONO}`;
    ctx.fillStyle = C.dim;
    ctx.fillText(`${Math.round(sim.accuracy * 100)}% de precisão`, W - 40, 74);
  }

  function drawPrompt(sim, now) {
    const t = sim.target;
    const missed = now - fx.missAt < 160;
    ctx.fillStyle = C.deep;
    ctx.fillRect(40, 632, W - 80, 56);
    ctx.lineWidth = missed ? 3 : 1;
    const tone = t?.kind === 'trap' ? C.alert : t?.kind === 'boon' ? C.mint : C.amber;
    ctx.strokeStyle = missed ? C.alert : t ? tone : C.line;
    ctx.strokeRect(40.5, 632.5, W - 81, 55);

    const cw = 14.4;
    let x = 60;
    ctx.font = `600 24px ${MONO}`;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.fillStyle = C.dim;
    ctx.fillText('prod $', x, 661);
    x += cw * 7;
    const blink = Math.floor(now / 420) % 2 === 0;
    if (t) {
      for (let i = 0; i < t.text.length; i++) {
        const cx = x + i * cw + cw / 2;
        let color = i < t.progress ? tone : IDLE;
        if (i === t.progress) {
          ctx.fillStyle = tone;
          ctx.fillRect(cx - cw / 2, 646, cw, 30);
          color = C.ink;
        }
        if (t.text[i] !== ' ') glyph(t.text[i], cx, 662, 24, color, cw);
      }
    } else if (blink) {
      ctx.fillStyle = C.amber;
      ctx.fillRect(x, 646, cw, 30);
    }
    ctx.font = `400 13px ${MONO}`;
    ctx.textAlign = 'right';
    ctx.fillStyle = t?.kind === 'trap' ? C.alert : t?.kind === 'boon' ? C.mint : C.dim;
    const hint = !t
      ? 'digite o primeiro caractere de um bug para mirar'
      : t.kind === 'trap'
        ? 'isto é uma armadilha: esc solta'
        : t.kind === 'boon'
          ? 'comando do bem: termine para ativar'
          : t.kind === 'boss'
            ? `incidente: linha ${t.line + 1} de ${t.lines.length}`
            : 'esc solta o alvo';
    ctx.fillText(hint, W - 60, 661);
  }

  function drawBanner(now) {
    const b = fx.banner;
    if (b) {
      const k = (now - b.t) / b.dur;
      if (k >= 1) fx.banner = null;
      else {
        ctx.globalAlpha = Math.min(1, k * 8, (1 - k) * 4);
        ctx.textAlign = 'center';
        ctx.textBaseline = 'alphabetic';
        ctx.font = `400 ${b.size}px ${DISPLAY}`;
        ctx.fillStyle = C.deep;
        ctx.fillText(b.title, W / 2 + 6, 346);
        ctx.fillStyle = b.color;
        ctx.fillText(b.title, W / 2, 340);
        if (b.sub) {
          ctx.font = `600 20px ${MONO}`;
          ctx.fillStyle = C.paper;
          ctx.fillText(b.sub, W / 2, 384);
        }
        ctx.globalAlpha = 1;
      }
    }
    const t = fx.toast;
    if (t) {
      const k = (now - t.t) / t.dur;
      if (k >= 1) fx.toast = null;
      else {
        ctx.globalAlpha = Math.min(1, k * 12, (1 - k) * 6);
        ctx.font = `600 15px ${MONO}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        const w = ctx.measureText(t.text).width + 36;
        ctx.fillStyle = C.deep;
        ctx.fillRect(W / 2 - w / 2 + 60, 594, w, 30);
        ctx.strokeStyle = t.color;
        ctx.lineWidth = 1;
        ctx.strokeRect(W / 2 - w / 2 + 60.5, 594.5, w - 1, 29);
        ctx.fillStyle = C.paper;
        ctx.fillText(t.text, W / 2 + 60, 610);
        ctx.globalAlpha = 1;
      }
    }
  }

  function draw(sim, now, { attract = false } = {}) {
    // Os fantasmas entram antes do fundo, que os apaga neste mesmo quadro.
    ctx.setTransform(dpr * scale, 0, 0, dpr * scale, ox * dpr, oy * dpr);
    drawGhosts(now);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = C.ink;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    let sx = 0;
    let sy = 0;
    if (!reduceMotion && !attract && now - fx.shakeAt < 300) {
      const k = 1 - (now - fx.shakeAt) / 300;
      sx = (Math.random() - 0.5) * 16 * k;
      sy = (Math.random() - 0.5) * 16 * k;
    }
    tx = (ox + sx * scale) * dpr;
    ty = (oy + sy * scale) * dpr;
    ctx.setTransform(dpr * scale, 0, 0, dpr * scale, tx, ty);
    drawField(now, sim.frozen > 0);
    drawBase(sim, now);
    for (const e of sim.enemies) if (e.alive) drawEnemy(e, sim, now);
    drawFx(now);
    if (!attract) {
      drawHud(sim);
      drawPrompt(sim, now);
      drawBanner(now);
    }
  }

  return { draw, consume, resetFx, setDaily };
}
