// Cartão do resultado: uma imagem 1200x675 para colar no post, desenhada no
// próprio navegador. O X não aceita imagem pelo link de compartilhar, então
// o jogador copia (ou baixa) o cartão e cola no post.

const C = { ink: '#151433', deep: '#0e0d26', slate: '#1f1e47', line: '#3a3985', paper: '#efe9d8', dim: '#9b97c4', amber: '#ffb627', alert: '#ff4d3d', mint: '#6ef0c2', violet: '#5b2bd6' };
const MONO = '"JetBrains Mono", ui-monospace, "SF Mono", Menlo, Consolas, monospace';
const DISPLAY = '"Jersey 10", "JetBrains Mono", ui-monospace, monospace';
const BUG = ['..X...X..', '...X.X...', '..XXXXX..', 'X.XXXXX.X', '.XXXXXXX.', 'X.XXXXX.X', '.XXXXXXX.', 'X..XXX..X'];

export const CARD = { w: 1200, h: 675 };

// card = { headline, tone: 'won' | 'lost' | 'plain', mode, score, stats: [[rótulo, valor]], who, site }
export function drawCard(canvas, card) {
  canvas.width = CARD.w;
  canvas.height = CARD.h;
  const ctx = canvas.getContext('2d');
  const { w, h } = CARD;

  ctx.fillStyle = C.ink;
  ctx.fillRect(0, 0, w, h);
  // pistas do jogo ao fundo
  ctx.strokeStyle = C.line;
  ctx.globalAlpha = 0.4;
  ctx.setLineDash([4, 16]);
  ctx.beginPath();
  for (let y = 150; y < h - 90; y += 62) {
    ctx.moveTo(0, y + 0.5);
    ctx.lineTo(w, y + 0.5);
  }
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.globalAlpha = 1;

  // bugs decorativos à direita
  const bug = (text, x, y, color) => {
    ctx.font = `600 24px ${MONO}`;
    const bw = ctx.measureText(text).width + 32;
    ctx.fillStyle = C.slate;
    ctx.fillRect(x, y - 22, bw, 44);
    ctx.fillStyle = color;
    ctx.fillRect(x, y - 22, 5, 44);
    ctx.strokeStyle = C.line;
    ctx.lineWidth = 1;
    ctx.strokeRect(x + 0.5, y - 21.5, bw - 1, 43);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = C.paper;
    ctx.fillText(text, x + 18, y + 1);
    ctx.fillStyle = color;
    for (let r = 0; r < BUG.length; r++) for (let c = 0; c < 9; c++) if (BUG[r][c] === 'X') ctx.fillRect(x + bw + 10 + c * 4, y - 16 + r * 4, 4, 4);
  };
  ctx.globalAlpha = 0.85;
  bug('git push', 860, 212, '#c9a0ff');
  bug('fn main() {', 780, 336, '#e8a87c');
  bug('SELECT *', 930, 460, '#ffb3d1');
  ctx.globalAlpha = 1;

  // marca
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.font = `400 120px ${DISPLAY}`;
  ctx.fillStyle = C.violet;
  ctx.fillText('Hotfix', 66, 126);
  ctx.fillStyle = C.amber;
  ctx.fillText('Hotfix', 60, 120);
  ctx.textAlign = 'right';
  ctx.font = `600 26px ${MONO}`;
  ctx.fillStyle = C.dim;
  ctx.fillText(card.mode, w - 60, 104);

  // resultado
  ctx.textAlign = 'left';
  ctx.font = `600 30px ${MONO}`;
  ctx.fillStyle = card.tone === 'won' ? C.mint : card.tone === 'lost' ? C.alert : C.paper;
  ctx.fillText(card.headline, 60, 214);
  // O placar encolhe até caber ao lado dos bugs.
  let size = 210;
  do ctx.font = `400 ${size}px ${DISPLAY}`;
  while (ctx.measureText(card.score).width > 660 && (size -= 10) > 90);
  ctx.fillStyle = C.paper;
  ctx.fillText(card.score, 54, 390);
  ctx.font = `600 24px ${MONO}`;
  ctx.fillStyle = C.dim;
  ctx.fillText('pontos', 62, 428);

  let x = 60;
  for (const [label, value] of card.stats) {
    ctx.font = `400 84px ${DISPLAY}`;
    ctx.fillStyle = C.amber;
    ctx.fillText(value, x, 540);
    const vw = ctx.measureText(value).width;
    ctx.font = `400 22px ${MONO}`;
    ctx.fillStyle = C.dim;
    ctx.fillText(label, x, 572);
    x += Math.max(vw, ctx.measureText(label).width) + 56;
  }

  // rodapé
  ctx.fillStyle = C.deep;
  ctx.fillRect(0, h - 62, w, 62);
  ctx.fillStyle = C.amber;
  ctx.fillRect(0, h - 62, w, 3);
  ctx.font = `600 24px ${MONO}`;
  ctx.textBaseline = 'middle';
  ctx.fillStyle = C.paper;
  ctx.fillText(card.who, 60, h - 29);
  ctx.textAlign = 'right';
  ctx.fillStyle = C.amber;
  ctx.fillText(card.site, w - 60, h - 29);
}

const toBlob = (canvas) => new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('sem imagem'))), 'image/png'));

// Copia o cartão como imagem. Rejeita onde o navegador não deixa copiar imagem.
export async function copyCard(canvas) {
  if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') throw new Error('sem suporte');
  try {
    // A promessa vai dentro do ClipboardItem: o Safari só aceita a cópia assim.
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': toBlob(canvas) })]);
  } catch {
    // Navegador que não aceita promessa ali recebe a imagem já pronta.
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': await toBlob(canvas) })]);
  }
}

export async function downloadCard(canvas, filename) {
  const url = URL.createObjectURL(await toBlob(canvas));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
