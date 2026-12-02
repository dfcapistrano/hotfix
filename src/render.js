// Desenho no canvas. O texto dos inimigos só existe aqui, como pixels:
// não há nó de DOM com as palavras para um script raspar.
//
// O código que o jogador digita também não passa por fillText: cada caractere
// é copiado de um atlas de glifos com drawImage. Quem intercepta fillText para
// ler a partida só enxerga o placar, os avisos e os fantasmas (textos-isca
// desenhados e apagados no mesmo quadro, que nunca aparecem na tela).

import { FIELD, BOSS, HEAT, CHAIN, GRADES, laneY, gradeFor, TICK_RATE } from './sim.js';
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
  S: 'kill -9 em tudo que estava na tela · multiplicador +1 nível',
  A: '8 caracteres arrancados de cada bug · meio nível no multiplicador',
  B: '4 caracteres arrancados de cada bug',
};
// Cor de cada nível do multiplicador (o índice é o multiplicador). O ×8 gira
// pelo círculo de cores em tierColor.
const TIER = [C.dim, C.dim, C.paper, C.mint, '#5cc8ff', C.amber, '#ff8a3d', '#ff5fa2', '#c77dff'];
const GRADE_COLOR = { S: C.amber, A: C.mint, B: C.paper, C: C.dim };
const chainColor = (n) => (n >= 6 ? C.amber : n >= 4 ? '#5cc8ff' : C.mint);
// A régua de ritmo da função vai até este cps; as marcas são as notas B, A e S.
const GAUGE_CPS = 9;
// Avisos das regras do combo: uma vez por página, não a cada partida.
const told = { drop: false, chain: false };

export function createRenderer(canvas) {
  const ctx = canvas.getContext('2d');
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
  // Cor que muda a cada quadro também é movimento: com movimento reduzido o ×8
  // fica na cor fixa da tabela.
  const tierColor = (mult, now) => (mult >= HEAT.max && !reduceMotion ? `hsl(${Math.round(now / 6) % 360}, 95%, 68%)` : TIER[Math.min(mult, HEAT.max)]);
  let dpr = 1;
  let scale = 1;
  let ox = 0;
  let oy = 0;
  let fx;

  const resetFx = () => {
    fx = {
      beams: [], parts: [], pops: [], bolts: [], floats: [], rings: [], embers: [],
      banner: null, toast: null, flash: null,
      shakeAt: -1e9, shakeAmp: 16, missAt: -1e9, hurtAt: -1e9,
      hitAt: -1e9, tierAt: -1e9, dropAt: -1e9, dropFill: 0, dropMsg: '', scorePopAt: -1e9,
      shown: 0, lastFill: 0, emberAt: 0, grades: new Map(),
    };
  };
  const shake = (now, amp = 16) => {
    fx.shakeAt = now;
    fx.shakeAmp = amp;
  };
  const ring = (x, y, now, { color = C.mint, r0 = 30, r1 = 930, dur = 520, w = 6 } = {}) => fx.rings.push({ x, y, t: now, color, r0, r1, dur, w });
  // Caracteres que voam: os do bug abatido e os arrancados pelo combo.
  const burst = (text, x, at, y, color, now) => {
    for (let i = 0; i < text.length; i++) {
      if (text[i] === ' ') continue;
      fx.parts.push({ ch: text[i], x: x + 14 + (at + i) * CW + CW / 2, y, vx: 40 + Math.random() * 220, vy: -160 + Math.random() * 240, t: now, color });
    }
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

  // attract: eventos da partida de demonstração do menu, que não mostra avisos.
  function consume(events, now, { attract = false } = {}) {
    for (const ev of events) {
      switch (ev.type) {
        case 'hit':
          fx.beams.push({ x: ev.x, y: ev.y, t: now });
          fx.hitAt = now;
          if (!reduceMotion && ev.ch !== ' ') fx.pops.push({ ch: ev.ch, x: ev.x, y: ev.y, t: now });
          break;
        case 'miss':
          fx.missAt = now;
          break;
        case 'tier':
          fx.tierAt = now;
          ring(W / 2 - 168, 70, now, { color: TIER[ev.mult], r0: 12, r1: 140, dur: 420, w: 4 });
          if (!reduceMotion) fx.flash = { color: TIER[ev.mult], t: now, dur: 260, alpha: 0.07 };
          break;
        case 'drop':
          fx.dropAt = now;
          fx.dropFill = ev.from > ev.mult ? 1 : fx.lastFill;
          fx.dropMsg = ev.from > ev.mult && ev.cause === 'miss' ? `erro: ×${ev.from} → ×${ev.mult}` : ev.lost >= 10 ? `sequência de ${ev.lost} perdida` : '';
          if (!attract && !told.drop && ev.cause === 'miss' && ev.from >= 3) {
            told.drop = true;
            fx.toast = { text: 'Um erro tira só um nível do multiplicador. Bug na prod e armadilha zeram.', t: now, dur: 5500, color: C.amber };
          }
          break;
        case 'kill':
          burst(ev.text, ev.x, 0, ev.y, LANG[ev.lang]?.color || C.paper, now);
          fx.floats.push({ text: `+${ev.gain}`, x: ev.x + 20, y: ev.y - 26, t: now, color: C.amber });
          if (ev.blasted) fx.bolts.push({ x0: ev.ox, y0: ev.oy, x1: ev.x + 14 + (ev.text.length * CW) / 2, y1: ev.y, t: now, color: C.mint });
          // Na explosão do combo a corrente aparece só no HUD: um rótulo por bug vira poluição.
          if (ev.chain >= 2 && !ev.blasted) fx.floats.push({ text: `corrente ${ev.chain}`, x: ev.x + 20, y: ev.y - 46, t: now, color: chainColor(ev.chain), size: 13 + Math.min(ev.chain, 8) });
          if (!attract && !told.chain && ev.chain >= 3) {
            told.chain = true;
            fx.toast = { text: `Corrente: abata um bug e mire o próximo em até ${CHAIN.gap / TICK_RATE} s. Cada elo vale +10% nos pontos.`, t: now, dur: 5500, color: C.mint };
          }
          break;
        case 'strip':
          fx.bolts.push({ x0: ev.ox, y0: ev.oy, x1: ev.x + 14 + (ev.at + ev.text.length / 2) * CW, y1: ev.y, t: now, color: C.mint });
          burst(ev.text, ev.x, ev.at, ev.y, LANG[ev.lang]?.color || C.paper, now);
          break;
        case 'blast': {
          const color = GRADE_COLOR[ev.grade];
          if (ev.strip > 0) {
            const S = ev.grade === 'S';
            ring(ev.x, ev.y, now, { color: S ? C.amber : C.mint, r1: S ? 1150 : ev.grade === 'A' ? 760 : 460, dur: S ? 650 : 520, w: S ? 10 : 6 });
            if (S) ring(ev.x, ev.y, now + 110, { color: C.paper, r1: 900, dur: 560, w: 4 });
            if (!reduceMotion) fx.flash = { color: S ? '#fff6dc' : C.mint, t: now, dur: S ? 320 : 200, alpha: S ? 0.32 : 0.1 };
            shake(now, S ? 12 : ev.grade === 'A' ? 7 : 4);
            fx.banner = { title: `combo ${ev.grade}`, sub: COMBO_TEXT[ev.grade], color, t: now, dur: S ? 1900 : 1500, size: S ? 132 : ev.grade === 'A' ? 112 : 92, stamp: true };
            fx.floats.push({ text: `+${ev.bonus.toLocaleString('pt-BR')}`, x: ev.x - 30, y: ev.y - 40, t: now, color, size: 24 });
            fx.scorePopAt = now;
          } else {
            // Nota C não grita: um aviso pequeno em cima da função.
            fx.floats.push({ text: 'devagar para o combo', x: ev.x - 70, y: ev.y - 40, t: now, color: C.dim });
          }
          break;
        }
        case 'bossLine':
          burst(ev.text, ev.x, 0, ev.y, LANG[ev.lang]?.color || C.paper, now);
          fx.floats.push({ text: `+${ev.gain}`, x: ev.x + 20, y: ev.y - 26, t: now, color: C.amber });
          break;
        case 'boss':
          fx.banner = { title: 'incidente', sub: `${ev.name}: digite as linhas antes que chegue à prod`, color: C.alert, t: now, dur: 2600, size: 130 };
          break;
        case 'bossKill':
          ring(ev.x, ev.y, now, { color: C.amber, r1: 1150, dur: 650, w: 10 });
          if (!reduceMotion) fx.flash = { color: '#fff6dc', t: now, dur: 320, alpha: 0.3 };
          shake(now, 12);
          fx.scorePopAt = now;
          fx.banner = { title: 'incidente resolvido', sub: `${ev.name}: +${ev.bonus.toLocaleString('pt-BR')}`, color: C.mint, t: now, dur: 1800, size: 96 };
          break;
        case 'bossBreach':
          shake(now);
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
          shake(now);
          fx.hurtAt = now;
          fx.floats.push({ text: 'bug em produção', x: FIELD.baseX + 12, y: ev.y - 26, t: now, color: C.alert });
          break;
        case 'trapTyped':
          shake(now);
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
        case 'stageClear':
          fx.scorePopAt = now;
          break;
      }
    }
  }

  // ---------- peças ----------

  function sprite(rows, x, y, px, color) {
    ctx.fillStyle = color;
    for (let r = 0; r < rows.length; r++) for (let c = 0; c < rows[r].length; c++) if (rows[r][c] === 'X') ctx.fillRect(x + c * px, y + r * px, px, px);
  }

  // As pistas esquentam com o multiplicador: do ×3 em diante ganham a cor do
  // nível e correm mais rápido; ao subir de nível, piscam.
  function drawField(now, sim) {
    const frozen = sim.frozen > 0;
    if (frozen) {
      ctx.fillStyle = 'rgba(110,240,194,0.07)';
      ctx.fillRect(FIELD.baseX, laneY(0) - 28, W - FIELD.baseX + 4000, laneY(FIELD.lanes - 1) - laneY(0) + 56);
    }
    const hot = sim.mult >= 3;
    const up = Math.max(0, 1 - (now - fx.tierAt) / 320);
    ctx.strokeStyle = frozen ? C.mint : up > 0 ? TIER[sim.mult] : hot ? tierColor(sim.mult, now) : C.line;
    ctx.globalAlpha = frozen ? 0.45 : hot ? 0.3 + 0.6 * up : 0.45 + 0.5 * up;
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 13]);
    ctx.lineDashOffset = reduceMotion || frozen ? 0 : ((now * (1 + (sim.mult - 1) * 0.3)) / 40) % 16;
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
    // Do ×6 em diante a linha da prod brilha na cor do nível.
    if (!hurt && sim.mult >= 6) {
      ctx.globalAlpha = 0.25 + (reduceMotion ? 0 : 0.2 * Math.sin(now / 160));
      ctx.fillStyle = tierColor(sim.mult, now);
      ctx.fillRect(FIELD.baseX - 9, laneY(0) - 28, 9, laneY(FIELD.lanes - 1) - laneY(0) + 56);
      ctx.globalAlpha = 1;
    }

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
      } else drawCharge(e, sim, now, { target, top, h, fw, y });
    }
  }

  // Função mirada: régua do ritmo desde a mira, com as marcas das notas B, A
  // e S, e a nota ao lado do bug. A nota só aparece depois de 10 caracteres,
  // que é quando ela passa a valer (gradeFor).
  function drawCharge(e, sim, now, { target, top, h, fw, y }) {
    const typed = e.progress - e.lockProgress;
    if (!target || typed < 2) {
      ctx.fillStyle = C.mint;
      ctx.fillText('função: digite rápido para o combo', e.x, top - 6);
      return;
    }
    const ticks = Math.max(1, sim.tick - e.lockTick);
    const cps = (typed - 1) / (ticks / TICK_RATE);
    const grade = typed >= 10 ? gradeFor(typed, ticks).grade : null;
    const color = grade ? GRADE_COLOR[grade] : C.dim;
    ctx.fillStyle = color;
    ctx.fillText(grade ? `combo ${grade} · ${cps.toFixed(1).replace('.', ',')} caracteres/s` : `medindo o ritmo: faltam ${10 - typed}`, e.x, top - 6);

    const gy = top + h + 4;
    ctx.fillStyle = C.deep;
    ctx.fillRect(e.x, gy, fw, 5);
    ctx.fillStyle = color;
    ctx.fillRect(e.x, gy, fw * Math.min(1, cps / GAUGE_CPS), 5);
    for (const g of GRADES) {
      if (!g.cps) continue;
      ctx.fillStyle = grade === g.grade ? GRADE_COLOR[g.grade] : C.line;
      ctx.fillRect(e.x + (fw * g.cps) / GAUGE_CPS - 1, gy - 2, 2, 9);
    }

    // Nota A ou S: a caixa brilha. A troca de nota dá um salto na letra.
    if (grade === 'A' || grade === 'S') {
      ctx.globalAlpha = 0.45 + (reduceMotion ? 0 : 0.3 * Math.sin(now / 90));
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      ctx.strokeRect(e.x - 3.5, top - 3.5, fw + 7, h + 7);
      ctx.globalAlpha = 1;
    }
    if (!grade) return;
    const seen = fx.grades.get(e.id);
    if (!seen || seen.grade !== grade) fx.grades.set(e.id, { grade, t: now });
    const pop = reduceMotion ? 0 : Math.max(0, 1 - (now - fx.grades.get(e.id).t) / 220);
    ctx.save();
    ctx.translate(e.x + fw + 54, y);
    ctx.scale(1 + 0.8 * pop * pop, 1 + 0.8 * pop * pop);
    ctx.font = `400 40px ${DISPLAY}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = C.deep;
    ctx.fillText(grade, 3, 5);
    ctx.fillStyle = color;
    ctx.fillText(grade, 0, 2);
    ctx.restore();
    ctx.font = `400 12px ${MONO}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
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

    // Anéis podem começar um pouco depois do evento (o segundo anel do S).
    fx.rings = fx.rings.filter((r) => now - r.t < r.dur);
    for (const r of fx.rings) {
      const k = (now - r.t) / r.dur;
      if (k < 0) continue;
      ctx.globalAlpha = 1 - k;
      ctx.strokeStyle = r.color;
      ctx.lineWidth = r.w * (1 - k) + 1;
      ctx.beginPath();
      ctx.arc(r.x, r.y, r.r0 + k * (r.r1 - r.r0), 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;

    // Raios do combo até cada bug que ele atingiu; tremem a cada quadro.
    fx.bolts = fx.bolts.filter((b) => now - b.t < 300);
    for (const b of fx.bolts) {
      const k = (now - b.t) / 300;
      const jit = reduceMotion ? 0 : 28 * (1 - k);
      ctx.globalAlpha = 1 - k;
      ctx.strokeStyle = b.color;
      ctx.lineWidth = 3 * (1 - k) + 1;
      ctx.beginPath();
      ctx.moveTo(b.x0, b.y0);
      for (let i = 1; i < 7; i++) ctx.lineTo(b.x0 + ((b.x1 - b.x0) * i) / 7 + (Math.random() - 0.5) * jit, b.y0 + ((b.y1 - b.y0) * i) / 7 + (Math.random() - 0.5) * jit);
      ctx.lineTo(b.x1, b.y1);
      ctx.stroke();
      ctx.fillStyle = C.paper;
      ctx.fillRect(b.x1 - 5, b.y1 - 5, 10, 10);
    }
    ctx.globalAlpha = 1;

    // Os caracteres que voam saem do atlas, como o código na tela.
    fx.parts = fx.parts.filter((p) => now - p.t < 620);
    for (const p of fx.parts) {
      const s = (now - p.t) / 1000;
      ctx.globalAlpha = 1 - s / 0.62;
      glyph(p.ch, p.x + p.vx * s, p.y + p.vy * s + 420 * s * s, 21, p.color, CW);
    }
    // A tecla certa salta do bug.
    fx.pops = fx.pops.filter((p) => now - p.t < 240);
    for (const p of fx.pops) {
      const k = (now - p.t) / 240;
      ctx.globalAlpha = 1 - k;
      glyph(p.ch, p.x, p.y - 4 - 22 * Math.sqrt(k), 21, C.amber, CW);
    }
    ctx.globalAlpha = 1;

    fx.floats = fx.floats.filter((f) => now - f.t < 900);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    for (const f of fx.floats) {
      const k = (now - f.t) / 900;
      ctx.globalAlpha = 1 - k * k;
      ctx.font = `600 ${f.size || 15}px ${MONO}`;
      ctx.fillStyle = f.color;
      ctx.fillText(f.text, f.x, f.y - k * 22);
    }
    ctx.globalAlpha = 1;
  }

  // Brasas que sobem do campo do ×5 em diante, mais densas a cada nível.
  function drawEmbers(sim, now) {
    const dt = Math.min(0.1, Math.max(0, (now - fx.emberAt) / 1000));
    fx.emberAt = now;
    if (!reduceMotion && sim.mult >= 5 && fx.embers.length < 70 && Math.random() < (sim.mult - 4) * 7 * dt) {
      fx.embers.push({ x: FIELD.baseX + Math.random() * (W - FIELD.baseX), y: laneY(FIELD.lanes - 1) + 30, vx: (Math.random() - 0.5) * 24, vy: -(30 + Math.random() * 60), t: now, life: 2 + Math.random() * 2.5, size: 2 + Math.random() * 3, color: tierColor(sim.mult, now) });
    }
    fx.embers = fx.embers.filter((e) => (now - e.t) / 1000 < e.life);
    for (const e of fx.embers) {
      e.x += e.vx * dt;
      e.y += e.vy * dt;
      ctx.globalAlpha = 0.45 * (1 - (now - e.t) / 1000 / e.life);
      ctx.fillStyle = e.color;
      ctx.fillRect(e.x, e.y, e.size, e.size);
    }
    ctx.globalAlpha = 1;
  }

  // Clarão da tela inteira: combo, chefe derrotado e subida de nível.
  function drawFlash(now) {
    const f = fx.flash;
    if (!f) return;
    const k = (now - f.t) / f.dur;
    if (k >= 1) {
      fx.flash = null;
      return;
    }
    ctx.globalAlpha = f.alpha * (1 - k);
    ctx.fillStyle = f.color;
    ctx.fillRect(-40, -40, W + 80, H + 80);
    ctx.globalAlpha = 1;
  }

  // Centro do HUD: placar que rola até o valor da partida e, embaixo, o
  // multiplicador, a barra até o próximo nível, a sequência e a corrente.
  function drawCombo(sim, now) {
    const cx = W / 2;
    const diff = sim.score - fx.shown;
    fx.shown = diff > 0 ? fx.shown + Math.max(1, Math.ceil(diff * 0.2)) : sim.score;
    const scorePop = reduceMotion ? 0 : Math.max(0, 1 - (now - fx.scorePopAt) / 280);
    ctx.save();
    ctx.translate(cx, 34);
    ctx.scale(1 + 0.14 * scorePop, 1 + 0.14 * scorePop);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.font = `400 68px ${DISPLAY}`;
    ctx.fillStyle = scorePop > 0.3 ? C.amber : C.paper;
    ctx.fillText(fx.shown.toLocaleString('pt-BR'), 0, 20);
    ctx.restore();

    const mult = sim.mult;
    const color = tierColor(mult, now);
    const tierPop = reduceMotion ? 0 : Math.max(0, 1 - (now - fx.tierAt) / 300);
    const dropK = Math.max(0, 1 - (now - fx.dropAt) / 450);

    // multiplicador: salta ao subir, treme e fica vermelho ao cair
    ctx.save();
    ctx.translate(cx - 168 + (reduceMotion ? 0 : (Math.random() - 0.5) * 10 * dropK), 72);
    ctx.scale(1 + 0.9 * tierPop * tierPop, 1 + 0.9 * tierPop * tierPop);
    ctx.textAlign = 'center';
    ctx.font = `400 40px ${DISPLAY}`;
    ctx.fillStyle = dropK > 0.4 ? C.alert : color;
    ctx.fillText(`×${mult}`, 0, 12);
    ctx.restore();

    // barra até o próximo nível, na cor dele, com marcas de 5 em 5 acertos
    const bx = cx - 124;
    const bw = 248;
    const by = 68;
    const fill = mult >= HEAT.max ? 1 : (sim.heat % HEAT.tier) / HEAT.tier;
    fx.lastFill = fill;
    ctx.fillStyle = C.slate;
    ctx.fillRect(bx, by, bw, 8);
    ctx.fillStyle = mult >= HEAT.max ? color : TIER[mult + 1];
    ctx.fillRect(bx, by, bw * fill, 8);
    if (dropK > 0 && fx.dropFill > fill) {
      ctx.globalAlpha = dropK;
      ctx.fillStyle = C.alert;
      ctx.fillRect(bx + bw * fill, by, bw * (fx.dropFill - fill), 8);
    }
    const hitK = Math.max(0, 1 - (now - fx.hitAt) / 120);
    if (hitK > 0 && fill > 0) {
      ctx.globalAlpha = hitK;
      ctx.fillStyle = C.paper;
      ctx.fillRect(bx + bw * fill - 3, by - 3, 6, 14);
    }
    if (tierPop > 0) {
      ctx.globalAlpha = tierPop;
      ctx.fillStyle = color;
      ctx.fillRect(bx, by, bw, 8);
    }
    ctx.globalAlpha = 1;
    ctx.fillStyle = C.ink;
    for (let i = 1; i < 5; i++) ctx.fillRect(bx + (bw * i) / 5 - 1, by, 2, 8);

    // sequência: o número pulsa a cada acerto
    const hitPop = reduceMotion ? 0 : Math.max(0, 1 - (now - fx.hitAt) / 110);
    ctx.save();
    ctx.translate(cx + 140, 72);
    ctx.scale(1 + 0.2 * hitPop, 1 + 0.2 * hitPop);
    ctx.textAlign = 'left';
    ctx.font = `400 40px ${DISPLAY}`;
    ctx.fillStyle = sim.streak ? C.paper : C.dim;
    const streak = String(sim.streak);
    ctx.fillText(streak, 0, 12);
    const sw = ctx.measureText(streak).width;
    ctx.restore();
    ctx.textAlign = 'left';
    ctx.font = `400 12px ${MONO}`;
    ctx.fillStyle = C.dim;
    ctx.fillText('seguidas', cx + 148 + sw, 84);

    // linha de baixo: a queda, por um instante; senão, a corrente
    let line = '';
    let lineColor = C.dim;
    if (now - fx.dropAt < 1200 && fx.dropMsg) {
      line = fx.dropMsg;
      lineColor = C.alert;
    } else if (sim.chain >= 2) {
      line = `corrente ${sim.chain} · +${Math.min(CHAIN.cap, sim.chain - 1) * 10}% por abate`;
      lineColor = chainColor(sim.chain);
    }
    if (line) {
      ctx.textAlign = 'center';
      ctx.font = `600 12px ${MONO}`;
      ctx.fillStyle = lineColor;
      ctx.fillText(line, cx, 95);
    }
    // sem alvo, a janela da corrente encolhe até sumir
    if (sim.chain >= 2 && !sim.targetId) {
      const left = (sim.chainUntil - sim.tick) / CHAIN.gap;
      if (left > 0) {
        ctx.fillStyle = chainColor(sim.chain);
        ctx.fillRect(cx - 90 * left, 99, 180 * left, 2);
      }
    }
  }

  function drawHud(sim, now) {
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
    drawCombo(sim, now);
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
        // O letreiro do combo chega carimbado: grande e assentando no lugar.
        const stamp = b.stamp && !reduceMotion ? Math.max(0, 1 - (now - b.t) / 170) : 0;
        ctx.save();
        ctx.translate(W / 2, 320);
        ctx.scale(1 + 0.7 * stamp * stamp, 1 + 0.7 * stamp * stamp);
        ctx.fillStyle = C.deep;
        ctx.fillText(b.title, 6, 26);
        ctx.fillStyle = b.color;
        ctx.fillText(b.title, 0, 20);
        ctx.restore();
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
      sx = (Math.random() - 0.5) * fx.shakeAmp * k;
      sy = (Math.random() - 0.5) * fx.shakeAmp * k;
    }
    tx = (ox + sx * scale) * dpr;
    ty = (oy + sy * scale) * dpr;
    ctx.setTransform(dpr * scale, 0, 0, dpr * scale, tx, ty);
    drawEmbers(sim, now);
    drawField(now, sim);
    drawBase(sim, now);
    for (const e of sim.enemies) if (e.alive) drawEnemy(e, sim, now);
    drawFx(now);
    drawFlash(now);
    if (!attract) {
      drawHud(sim, now);
      drawPrompt(sim, now);
      drawBanner(now);
    }
  }

  return { draw, consume, resetFx, setDaily };
}
