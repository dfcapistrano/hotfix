// Simulação pura do jogo: sem DOM, sem relógio real, sem Math.random.
// Além dos bugs comuns há armadilhas (não digitar), comandos do bem (digitar
// dá um efeito) e, na campanha, um chefe de várias linhas no fim de cada fase.
// Avança em passos fixos de 1/60 s e registra cada tecla com o tick em que
// chegou. Com (modo, seed, log) qualquer máquina refaz a partida e chega ao
// mesmo placar; é isso que o servidor usa para validar o ranking global.

import { makeRng } from './rng.js';
import { STAGES, TRAPS, BOONS } from './content.js';

// Sobe a cada mudança que faz um mesmo log dar outro placar (regras, conteúdo
// das fases). O servidor só refaz partidas jogadas na versão que ele roda.
export const SIM_VERSION = 3;

export const TICK_RATE = 60;
// De quanto em quanto tempo de jogo o cliente manda ao servidor o trecho do
// log que acabou de acontecer (ponto de controle), em partida que vale ranking.
export const CHECKPOINT_TICKS = 10 * TICK_RATE;
const DT = 1 / TICK_RATE;

export const FIELD = { w: 1280, h: 720, baseX: 168, laneTop: 128, laneGap: 54, lanes: 9, charW: 12.6 };
export const laneY = (lane) => FIELD.laneTop + lane * FIELD.laneGap;
export const RELEASE = '\u001b';

const DAMAGE = { word: 8, expr: 12, snippet: 22 };
// Palavra curta anda só um pouco mais rápido que expressão (7%); com 19% de
// diferença ela disparava na frente do resto da tela.
const SPEED_K = { word: 0.9, expr: 0.84, snippet: 0.5, trap: 1.12, boon: 0.95 };
const KILL_K = { word: 5, expr: 8, snippet: 14 };
const TRAP_DAMAGE = 15;
// Multiplicador: sobe um nível a cada `tier` acertos, até ×`max`. Um erro
// derruba um nível só; bug na prod e armadilha derrubam até ×1.
export const HEAT = { tier: 25, max: 8 };
// Corrente: abater um bug e mirar o próximo em até `gap` ticks mantém a
// corrente. Cada elo depois do primeiro vale +10% nos pontos do abate, até
// `cap` elos (+50%). A janela conta até a mira, não até o abate: senão
// expressão longa, que leva mais de 2 s para digitar, quebraria sempre.
export const CHAIN = { gap: 2 * TICK_RATE, cap: 5 };
// Fora da campanha, uma função a cada tantos caracteres sorteados (contando ela).
const SNIPPET_EVERY = 60;
// Comandos do bem: quanto curam, quanto tempo congelam e de quanto em quanto aparecem.
const BOON = { heal: 14, freezeTicks: 4 * TICK_RATE, first: 18, every: 26 };
// Chefe: dano se chegar à prod, ritmo de bugs menores (fração do cps da fase),
// folga de digitação que define a velocidade dele e altura de cada linha.
export const BOSS = { damage: 35, minionCps: 0.3, pace: 0.6, grace: 6, lane: 4, lineH: 30 };

// A curva de dificuldade foi desenhada para 10 fases; com mais fases o índice
// é esticado para a primeira e a última continuarem nos mesmos extremos.
const level = (index) => (index * 9) / (STAGES.length - 1);

// Altura do texto que o jogador está digitando: no chefe, a da linha atual.
export const enemyY = (e) => laneY(e.lane) + (e.kind === 'boss' ? (e.line - (e.lines.length - 1) / 2) * BOSS.lineH : 0);
// Bugs que precisam sair da tela para a fase acabar.
const blocking = (e) => e.alive && e.kind !== 'trap' && e.kind !== 'boon';
// heat: quanto a nota sobe o multiplicador. S sobe um nível; duas notas A, também.
export const GRADES = [
  { grade: 'S', cps: 7.5, strip: 999, bonus: 1000, heat: HEAT.tier },
  { grade: 'A', cps: 5.5, strip: 8, bonus: 500, heat: 13 },
  { grade: 'B', cps: 3.8, strip: 4, bonus: 200, heat: 0 },
  { grade: 'C', cps: 0, strip: 0, bonus: 0, heat: 0 },
];

// Nota do combo de uma função: caracteres digitados desde a mira e ticks gastos.
export function gradeFor(chars, ticks) {
  if (chars < 10) return GRADES[3];
  const cps = (chars - 1) / (Math.max(1, ticks) * DT);
  return GRADES.find((g) => cps >= g.cps);
}

export class Sim {
  // mode: campaign | endless | practice (uma fase só, sem fim e sem chefe)
  constructor({ mode = 'campaign', seed = 1, stage = 0 } = {}) {
    this.mode = mode;
    this.seed = seed >>> 0;
    this.rng = makeRng(this.seed);
    this.tick = 0;
    this.activeTicks = 0;
    this.score = 0;
    this.streak = 0; // acertos seguidos, sem erro no meio
    this.maxStreak = 0;
    this.heat = 0; // o que define o multiplicador; um erro tira um nível dele
    this.mult = 1;
    this.maxMult = 1;
    this.chain = 0; // abates em corrente
    this.maxChain = 0;
    this.chainUntil = 0; // último tick em que mirar um bug ainda mantém a corrente
    this.integrity = 100;
    this.enemies = [];
    this.targetId = 0;
    this.nextId = 1;
    this.events = [];
    this.log = [];
    this.done = false;
    this.won = false;
    this.trapSeen = false;
    this.boonSeen = false;
    this.frozen = 0; // ticks que os bugs ainda ficam parados
    this.boonTimer = BOON.first;
    this.stats = { correct: 0, errors: 0, kills: 0, trapsTyped: 0, trapsDodged: 0, breaches: 0, boons: 0, bosses: 0, bossesLost: 0, grades: { S: 0, A: 0, B: 0, C: 0 } };
    this.unlocked = mode === 'endless' ? 3 : 0;
    this.nextSnippetAt = SNIPPET_EVERY;
    this._beginStage(mode === 'practice' ? Math.min(STAGES.length - 1, Math.max(0, stage | 0)) : 0);
  }

  get target() {
    return this.targetId ? this.enemies.find((e) => e.id === this.targetId && e.alive) || null : null;
  }
  get stage() {
    return STAGES[this.stageIndex];
  }
  get boss() {
    return this.enemies.find((e) => e.kind === 'boss' && e.alive) || null;
  }
  get wpm() {
    const min = this.activeTicks / TICK_RATE / 60;
    return min > 0.05 ? this.stats.correct / 5 / min : 0;
  }
  get accuracy() {
    const n = this.stats.correct + this.stats.errors;
    return n ? this.stats.correct / n : 1;
  }
  get progress() {
    return this.mode === 'campaign' ? Math.min(1, this.spawnedChars / this.quota) : 0;
  }

  summary() {
    return {
      mode: this.mode,
      seed: this.seed,
      ticks: this.tick,
      score: this.score,
      won: this.won,
      stage: this.mode === 'endless' ? this.unlocked : this.stageIndex + 1,
      stageName: this.mode === 'endless' ? STAGES[this.unlocked - 1].name : this.stage.name,
      seconds: Math.round(this.activeTicks / TICK_RATE),
      wpm: Math.round(this.wpm),
      accuracy: Math.round(this.accuracy * 100),
      maxStreak: this.maxStreak,
      maxMult: this.maxMult,
      maxChain: this.maxChain,
      kills: this.stats.kills,
      trapsTyped: this.stats.trapsTyped,
      boons: this.stats.boons,
      bosses: this.stats.bosses,
      grades: { ...this.stats.grades },
    };
  }

  // ---------- entrada ----------

  input(ch) {
    if (this.done) return;
    this.log.push([this.tick, ch]);
    if (this.phase === 'intro') return;
    if (ch === RELEASE) {
      this._release();
      return;
    }
    let t = this.target;
    if (!t) {
      t = this._acquire(ch);
      if (!t) {
        this._miss(null, ch);
        return;
      }
      this.targetId = t.id;
      t.lockTick = this.tick;
      t.lockProgress = t.progress;
      if (!t.seen) {
        t.seen = true;
        this.events.push({ type: 'lock', latencyMs: ((this.tick - t.lockableTick) / TICK_RATE) * 1000 });
      }
    }
    if (t.text[t.progress] === ch) this._hit(t);
    else this._miss(t, ch);
    this._sweep();
  }

  _acquire(ch) {
    let best = null;
    for (const e of this.enemies) {
      if (!e.alive || e.lockableTick < 0 || e.text[e.progress] !== ch) continue;
      // Armadilha só vira alvo se nada mais começar com esse caractere.
      const better = !best || (best.kind === 'trap' && e.kind !== 'trap') || ((best.kind === 'trap') === (e.kind === 'trap') && e.x < best.x);
      if (better) best = e;
    }
    return best;
  }

  _release() {
    const t = this.target;
    if (!t) return;
    t.progress = t.floor;
    this.targetId = 0;
    this.events.push({ type: 'release' });
  }

  _hit(t) {
    t.progress++;
    this.streak++;
    if (this.streak > this.maxStreak) this.maxStreak = this.streak;
    this._heat(this.heat + 1);
    this.score += 10 * this.mult;
    this.stats.correct++;
    this.events.push({ type: 'hit', id: t.id, tick: this.tick, ch: t.text[t.progress - 1], x: t.x + 14 + (t.progress - 0.5) * FIELD.charW, y: enemyY(t), streak: this.streak, mult: this.mult });
    if (t.progress >= t.text.length) this._complete(t);
  }

  // expected: o caractere que o alvo pedia; null quando a tecla não mirou em nada.
  _miss(t, got) {
    this.stats.errors++;
    this.events.push({ type: 'miss', expected: t ? t.text[t.progress] : null, got });
    this._drop((this.mult - 2) * HEAT.tier, 'miss');
  }

  // Muda o calor e, com ele, o multiplicador. No ×8 o calor para de subir:
  // assim um erro lá em cima também tira só um nível.
  _heat(value) {
    const from = this.mult;
    this.heat = Math.max(0, Math.min((HEAT.max - 1) * HEAT.tier, value));
    this.mult = 1 + Math.floor(this.heat / HEAT.tier);
    if (this.mult > this.maxMult) this.maxMult = this.mult;
    if (this.mult > from) this.events.push({ type: 'tier', mult: this.mult });
  }

  // Perde a sequência e a corrente; o calor cai para `heat`.
  // cause: miss | breach | trap, para o som e o desenho.
  _drop(heat, cause) {
    const lost = this.streak;
    const from = this.mult;
    this.streak = 0;
    this._heat(heat);
    this._chainBreak();
    if (lost || from > this.mult) this.events.push({ type: 'drop', cause, lost, from, mult: this.mult });
  }

  // Um abate entra na corrente. Devolve o fator dos pontos, em décimos.
  _link() {
    this.chain++;
    if (this.chain > this.maxChain) this.maxChain = this.chain;
    this.chainUntil = this.tick + CHAIN.gap;
    return 10 + Math.min(CHAIN.cap, this.chain - 1);
  }

  _chainBreak() {
    if (this.chain >= 2) this.events.push({ type: 'chainEnd', chain: this.chain });
    this.chain = 0;
  }

  // Caracteres e ticks desde a mira, para medir o ritmo em cada linguagem.
  _pace(t) {
    return { chars: t.text.length - t.lockProgress, ticks: this.tick - t.lockTick };
  }

  _complete(t) {
    if (t.kind === 'boss') return this._bossLine(t);
    this.targetId = 0;
    t.alive = false;
    if (t.kind === 'boon') return this._boon(t);
    if (t.kind === 'trap') {
      this.stats.trapsTyped++;
      this.events.push({ type: 'trapTyped', text: t.text, x: t.x, y: laneY(t.lane) });
      this._drop(0, 'trap');
      this._hurt(TRAP_DAMAGE);
      return;
    }
    const gain = Math.round((t.text.length * KILL_K[t.kind] * this.mult * this._link()) / 10);
    this.score += gain;
    this.stats.kills++;
    this.events.push({ type: 'kill', text: t.text, kind: t.kind, lang: t.lang, x: t.x, y: laneY(t.lane), gain, chain: this.chain, ...this._pace(t) });
    if (t.kind === 'snippet') {
      const g = gradeFor(t.text.length - t.lockProgress, this.tick - t.lockTick);
      this.stats.grades[g.grade]++;
      this.score += g.bonus * this.mult;
      this.events.push({ type: 'blast', grade: g.grade, strip: g.strip, heat: g.heat, bonus: g.bonus * this.mult, x: t.x + (t.text.length * FIELD.charW) / 2, y: laneY(t.lane) });
      if (g.heat) this._heat(this.heat + g.heat);
      if (g.strip > 0) this._blast(g.strip, t);
    }
  }

  _boon(t) {
    this.stats.boons++;
    this.score += t.text.length * KILL_K.word * this.mult;
    if (t.effect === 'heal') this.integrity = Math.min(100, this.integrity + BOON.heal);
    else this.frozen = BOON.freezeTicks;
    this.events.push({ type: 'boon', effect: t.effect, text: t.text, x: t.x, y: laneY(t.lane), heal: BOON.heal, seconds: BOON.freezeTicks / TICK_RATE });
  }

  // Uma linha do chefe terminada: vem a próxima, ou ele cai e leva junto
  // todos os bugs que soltou.
  _bossLine(t) {
    const gain = t.text.length * KILL_K.snippet * this.mult;
    this.score += gain;
    this.events.push({ type: 'bossLine', text: t.text, lang: t.lang, x: t.x, y: enemyY(t), gain, line: t.line, ...this._pace(t) });
    if (t.line + 1 < t.lines.length) {
      t.line++;
      t.text = t.lines[t.line];
      t.progress = 0;
      t.floor = 0;
      t.lockTick = this.tick;
      t.lockProgress = 0;
      return;
    }
    t.alive = false;
    this.targetId = 0;
    this.bossState = 'done';
    const bonus = 300 * (this.stageIndex + 1);
    this.score += bonus;
    this.stats.kills++;
    this.stats.bosses++;
    this._link();
    this.events.push({ type: 'bossKill', name: t.name, x: t.x + t.width / 2, y: laneY(t.lane), bonus });
    this._blast(999, t);
  }

  // O combo arranca `strip` caracteres de cada bug na tela; os que zeram
  // morrem e entram na corrente. `from` é de onde o combo saiu (para o desenho).
  _blast(strip, from) {
    const ox = from.kind === 'boss' ? from.x + from.width / 2 : from.x + (from.text.length * FIELD.charW) / 2;
    const oy = laneY(from.lane);
    for (const e of this.enemies) {
      if (!e.alive || e.kind === 'trap' || e.kind === 'boon' || e.kind === 'boss' || e.lockableTick < 0) continue;
      const before = e.progress;
      e.progress = Math.min(e.text.length, e.progress + strip);
      e.floor = e.progress;
      if (e.progress >= e.text.length) {
        e.alive = false;
        const gain = Math.round((e.text.length * KILL_K.word * this.mult * this._link()) / 10);
        this.score += gain;
        this.stats.kills++;
        this.events.push({ type: 'kill', text: e.text, kind: e.kind, lang: e.lang, x: e.x, y: laneY(e.lane), gain, chain: this.chain, blasted: true, ox, oy });
      } else if (e.progress > before) {
        this.events.push({ type: 'strip', text: e.text.slice(before, e.progress), at: before, lang: e.lang, x: e.x, y: laneY(e.lane), ox, oy });
      }
    }
  }

  _hurt(amount) {
    this.integrity = Math.max(0, this.integrity - amount);
    if (this.integrity <= 0) {
      this.done = true;
      this.events.push({ type: 'gameover' });
    }
  }

  _sweep() {
    if (this.enemies.some((e) => !e.alive)) this.enemies = this.enemies.filter((e) => e.alive);
  }

  // ---------- passo ----------

  step() {
    if (this.done) return;
    this.tick++;
    // Sem alvo e com a janela vencida, a corrente acaba. Com alvo mirado a
    // tempo ela espera o abate, por mais longo que seja o bug.
    if (this.chain && !this.targetId && this.tick > this.chainUntil) this._chainBreak();
    if (this.phase === 'intro') {
      if (--this.phaseTicks <= 0) this.phase = 'wave';
      return;
    }
    this.activeTicks++;
    // Congelado, nada anda e nada novo entra; o jogador segue digitando.
    if (this.frozen > 0) {
      if (--this.frozen === 0) this.events.push({ type: 'thaw' });
    } else {
      if (this.phase === 'wave' || this.phase === 'boss') this._spawnTick();
      for (const e of this.enemies) {
        if (!e.alive) continue;
        e.x -= e.speed * DT;
        if (e.lockableTick < 0 && e.x < FIELD.w - 36) e.lockableTick = this.tick;
        if (e.x <= FIELD.baseX) this._breach(e);
        if (this.done) break;
      }
    }
    this._sweep();
    if (this.done) return;
    if (this.mode === 'campaign') {
      // onda -> limpar a tela -> chefe -> limpar a tela -> próxima fase
      if (this.phase === 'wave' && this.spawnedChars >= this.quota) this.phase = 'clearing';
      if (this.phase === 'boss' && this.bossState === 'done') this.phase = 'clearing';
      if (this.phase === 'clearing' && !this.enemies.some(blocking)) {
        if (this.bossState === 'none') this._spawnBoss();
        else this._stageClear();
      }
    } else if (this.mode === 'endless') {
      const want = Math.min(STAGES.length, 3 + Math.floor(this.activeTicks / (TICK_RATE * 22)));
      if (want > this.unlocked) {
        this.unlocked = want;
        this.events.push({ type: 'unlock', name: STAGES[want - 1].name });
      }
    }
  }

  _breach(e) {
    e.alive = false;
    if (e.id === this.targetId) this.targetId = 0;
    if (e.kind === 'trap') {
      this.stats.trapsDodged++;
      this.score += 50 * this.mult;
      this.events.push({ type: 'trapPassed', y: laneY(e.lane) });
      return;
    }
    // Comando do bem que ninguém digitou só vai embora.
    if (e.kind === 'boon') return;
    if (e.kind === 'boss') {
      this.bossState = 'done';
      this.stats.bossesLost++;
      this.events.push({ type: 'bossBreach', name: e.name, y: laneY(e.lane) });
      this._drop(0, 'breach');
      this._hurt(BOSS.damage);
      return;
    }
    this.stats.breaches++;
    this.events.push({ type: 'breach', kind: e.kind, y: laneY(e.lane) });
    this._drop(0, 'breach');
    this._hurt(DAMAGE[e.kind]);
  }

  _beginStage(index) {
    this.stageIndex = index;
    this.phase = 'intro';
    this.phaseTicks = Math.round(2.4 * TICK_RATE);
    this.spawnedChars = 0;
    this.snippetIdx = 0;
    this.pending = null;
    this.budget = 0;
    this.bossState = 'none'; // none | alive | done
    if (this.mode === 'campaign') {
      const s = STAGES[index];
      const k = level(index);
      this.quota = Math.round(s.cps * s.seconds);
      this.snippetMarks = k < 2 ? [0.45] : k < 6 ? [0.35, 0.75] : [0.25, 0.55, 0.85];
      this.trapTimer = this._cfg().trapEvery * 0.6;
    } else if (this.mode === 'practice') {
      this.quota = Infinity;
      this.trapTimer = this._cfg().trapEvery * 0.6;
    } else {
      this.quota = Infinity;
      this.trapTimer = 12;
    }
    this.events.push({ type: 'stage', index, mode: this.mode });
  }

  _stageClear() {
    for (const e of this.enemies) {
      e.alive = false;
      if (e.kind === 'trap') this.stats.trapsDodged++;
    }
    this.enemies = [];
    this.targetId = 0;
    this.integrity = Math.min(100, this.integrity + 15);
    this.score += 500 * (this.stageIndex + 1);
    this.events.push({ type: 'stageClear', index: this.stageIndex });
    if (this.stageIndex + 1 >= STAGES.length) {
      this.done = true;
      this.won = true;
      this.events.push({ type: 'victory' });
    } else {
      this._beginStage(this.stageIndex + 1);
    }
  }

  // ---------- geração de inimigos ----------

  _cfg() {
    const t = this.activeTicks / TICK_RATE;
    if (this.mode !== 'endless') {
      const i = this.stageIndex;
      const k = level(i);
      const cfg = { cps: STAGES[i].cps, speed: 60 + 7 * k, expr: 0.2 + 0.04 * k, trapEvery: i === 0 ? 0 : Math.max(8, 19 - 1.2 * k) };
      // O treino aperta devagar, para ter fim sem assustar no começo.
      if (this.mode === 'practice') {
        cfg.cps *= 1 + t / 300;
        cfg.speed *= Math.min(1.5, 1 + t / 600);
      }
      return cfg;
    }
    return { cps: 2.8 + 0.02 * t, speed: Math.min(230, 68 + 0.38 * t), expr: Math.min(0.6, 0.25 + 0.002 * t), trapEvery: Math.max(5, 15 - 0.04 * t) };
  }

  _spawnTick() {
    const cfg = this._cfg();
    // Durante o chefe só entram palavras soltas, em ritmo reduzido.
    const boss = this.phase === 'boss';
    this.budget += cfg.cps * (boss ? BOSS.minionCps : 1) * DT;
    if (!this.pending) this.pending = this._pickNext(cfg, boss ? 'word' : null);
    if (this.budget >= this.pending.cost && this._spawn(this.pending, cfg)) {
      this.budget -= this.pending.cost;
      this.spawnedChars += this.pending.text.length;
      this.pending = null;
    }
    if (this.pending) this.budget = Math.min(this.budget, this.pending.cost + 10);

    if (cfg.trapEvery > 0) {
      this.trapTimer -= DT;
      if (this.trapTimer <= 0) {
        const text = this.rng.pick(TRAPS);
        if (!this.enemies.some((e) => e.text === text) && this._spawn({ kind: 'trap', text, lang: 'trap' }, cfg)) {
          this.trapTimer = cfg.trapEvery * this.rng.range(0.7, 1.3);
          if (!this.trapSeen) {
            this.trapSeen = true;
            this.events.push({ type: 'trapIntro' });
          }
        }
      }
    }

    this.boonTimer -= DT;
    if (this.boonTimer <= 0) {
      const boon = this.rng.pick(BOONS);
      if (!this.enemies.some((e) => e.kind === 'boon') && this._spawn({ kind: 'boon', text: boon.text, lang: 'boon', effect: boon.effect }, cfg)) {
        this.boonTimer = BOON.every * this.rng.range(0.8, 1.3);
        if (!this.boonSeen) {
          this.boonSeen = true;
          this.events.push({ type: 'boonIntro' });
        }
      }
    }
  }

  _spawnBoss() {
    const s = this.stage;
    const lines = s.boss.lines;
    const chars = lines.reduce((n, l) => n + l.length, 0);
    // Anda devagar o bastante para dar tempo de digitar tudo com folga.
    const seconds = chars / (this._cfg().cps * BOSS.pace) + BOSS.grace;
    this.enemies.push({
      id: this.nextId++,
      kind: 'boss',
      name: s.boss.name,
      lines,
      line: 0,
      text: lines[0],
      lang: s.id,
      lane: BOSS.lane,
      x: FIELD.w + 10,
      width: Math.max(...lines.map((l) => l.length)) * FIELD.charW + 72,
      speed: (FIELD.w + 10 - FIELD.baseX) / seconds,
      progress: 0,
      floor: 0,
      alive: true,
      seen: false,
      lockableTick: -1,
      lockTick: 0,
      lockProgress: 0,
    });
    this.phase = 'boss';
    this.bossState = 'alive';
    this.pending = null;
    this.budget = 0;
    this.events.push({ type: 'boss', name: s.boss.name, index: this.stageIndex });
  }

  _pickNext(cfg, forced = null) {
    let kind;
    if (forced) {
      kind = forced;
    } else if (this.mode === 'campaign' && this.snippetIdx < this.snippetMarks.length && this.spawnedChars >= this.quota * this.snippetMarks[this.snippetIdx]) {
      kind = 'snippet';
      this.snippetIdx++;
    } else if (this.mode !== 'campaign' && this.spawnedChars >= this.nextSnippetAt) {
      kind = 'snippet';
      this.nextSnippetAt = this.spawnedChars + SNIPPET_EVERY;
    } else {
      kind = this.rng.next() < cfg.expr ? 'expr' : 'word';
    }
    const stage = this._pickStage();
    const pool = kind === 'snippet' ? stage.snippets : kind === 'expr' ? stage.exprs : stage.words;
    const onScreen = new Set(this.enemies.map((e) => e.text));
    const heads = new Set(this.enemies.map((e) => e.text[e.progress]));
    let text = null;
    for (let k = 0; k < 8; k++) {
      const cand = this.rng.pick(pool);
      if (onScreen.has(cand)) continue;
      if (!text) text = cand;
      if (!heads.has(cand[0])) {
        text = cand;
        break;
      }
    }
    if (!text) text = this.rng.pick(pool);
    return { kind, text, lang: stage.id, cost: text.length + 1 };
  }

  _pickStage() {
    if (this.mode !== 'endless') return this.stage;
    const n = this.unlocked;
    const idx = this.rng.next() < 0.5 ? n - 1 - Math.floor(this.rng.next() * Math.min(2, n)) : Math.floor(this.rng.next() * n);
    return STAGES[idx];
  }

  _spawn(item, cfg) {
    const base = cfg.speed * SPEED_K[item.kind];
    const free = [];
    for (let lane = 0; lane < FIELD.lanes; lane++) if (this._laneFree(lane, base * 1.08)) free.push(lane);
    if (!free.length) return false;
    const lane = free[Math.floor(this.rng.next() * free.length)];
    this.enemies.push({
      id: this.nextId++,
      kind: item.kind,
      text: item.text,
      lang: item.lang,
      effect: item.effect,
      lane,
      x: FIELD.w + 10,
      width: item.text.length * FIELD.charW + 72,
      speed: base * this.rng.range(0.92, 1.08),
      progress: 0,
      floor: 0,
      alive: true,
      seen: false,
      lockableTick: -1,
      lockTick: 0,
      lockProgress: 0,
    });
    return true;
  }

  // Pista livre: o último inimigo já entrou inteiro e o novo não o alcança.
  _laneFree(lane, speed) {
    for (const e of this.enemies) {
      if (!e.alive) continue;
      // O chefe ocupa a pista dele e as duas vizinhas.
      if (e.kind === 'boss' && Math.abs(lane - e.lane) <= 1) return false;
      if (e.lane !== lane) continue;
      const right = e.x + e.width;
      const gap = FIELD.w + 10 - right;
      if (gap < 40) return false;
      if (speed > e.speed && gap / (speed - e.speed) < (e.x - FIELD.baseX) / e.speed) return false;
    }
    return true;
  }
}

// Refaz uma partida a partir do log. Mesmo código no cliente e no servidor.
// `consumed` diz se o log inteiro coube na partida: um log honesto sempre cabe.
export function runLog({ mode, seed, stage, log, ticks }, onEvent) {
  const sim = new Sim({ mode, seed, stage });
  let i = 0;
  const drain = () => {
    if (onEvent) for (const ev of sim.events) onEvent(ev);
    sim.events.length = 0;
  };
  while (!sim.done && sim.tick < ticks) {
    while (i < log.length && log[i][0] === sim.tick) sim.input(log[i++][1]);
    sim.step();
    drain();
  }
  while (!sim.done && i < log.length && log[i][0] === sim.tick) sim.input(log[i++][1]);
  drain();
  return { sim, consumed: i === log.length };
}

export function replay(run) {
  return runLog(run).sim.summary();
}
