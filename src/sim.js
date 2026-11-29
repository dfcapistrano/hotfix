// Simulação pura do jogo: sem DOM, sem relógio real, sem Math.random.
// Avança em passos fixos de 1/60 s e registra cada tecla com o tick em que
// chegou. Com (modo, seed, log) qualquer máquina refaz a partida e chega ao
// mesmo placar; é isso que o servidor usará para validar o ranking global.

import { makeRng } from './rng.js';
import { STAGES, TRAPS } from './content.js';

export const TICK_RATE = 60;
const DT = 1 / TICK_RATE;

export const FIELD = { w: 1280, h: 720, baseX: 168, laneTop: 128, laneGap: 54, lanes: 9, charW: 12.6 };
export const laneY = (lane) => FIELD.laneTop + lane * FIELD.laneGap;
export const RELEASE = '\u001b';

const DAMAGE = { word: 8, expr: 12, snippet: 22 };
const SPEED_K = { word: 1, expr: 0.84, snippet: 0.5, trap: 1.12 };
const KILL_K = { word: 5, expr: 8, snippet: 14 };
const TRAP_DAMAGE = 15;
const GRADES = [
  { grade: 'S', cps: 7.5, strip: 999, bonus: 1000 },
  { grade: 'A', cps: 5.5, strip: 8, bonus: 500 },
  { grade: 'B', cps: 3.8, strip: 4, bonus: 200 },
  { grade: 'C', cps: 0, strip: 0, bonus: 0 },
];

// Nota do combo de uma função: caracteres digitados desde a mira e ticks gastos.
export function gradeFor(chars, ticks) {
  if (chars < 10) return GRADES[3];
  const cps = (chars - 1) / (Math.max(1, ticks) * DT);
  return GRADES.find((g) => cps >= g.cps);
}

export class Sim {
  constructor({ mode = 'campaign', seed = 1 } = {}) {
    this.mode = mode;
    this.seed = seed >>> 0;
    this.rng = makeRng(this.seed);
    this.tick = 0;
    this.activeTicks = 0;
    this.score = 0;
    this.streak = 0;
    this.maxStreak = 0;
    this.mult = 1;
    this.integrity = 100;
    this.enemies = [];
    this.targetId = 0;
    this.nextId = 1;
    this.events = [];
    this.log = [];
    this.done = false;
    this.won = false;
    this.trapSeen = false;
    this.stats = { correct: 0, errors: 0, kills: 0, trapsTyped: 0, trapsDodged: 0, breaches: 0, grades: { S: 0, A: 0, B: 0, C: 0 } };
    this.unlocked = mode === 'endless' ? 3 : 0;
    this.nextSnippetAt = 70;
    this._beginStage(0);
  }

  get target() {
    return this.targetId ? this.enemies.find((e) => e.id === this.targetId && e.alive) || null : null;
  }
  get stage() {
    return STAGES[this.stageIndex];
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
      stage: this.mode === 'campaign' ? this.stageIndex + 1 : this.unlocked,
      stageName: this.mode === 'campaign' ? this.stage.name : STAGES[this.unlocked - 1].name,
      seconds: Math.round(this.activeTicks / TICK_RATE),
      wpm: Math.round(this.wpm),
      accuracy: Math.round(this.accuracy * 100),
      maxStreak: this.maxStreak,
      kills: this.stats.kills,
      trapsTyped: this.stats.trapsTyped,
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
        this._miss();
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
    else this._miss();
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
    this.mult = Math.min(8, 1 + Math.floor(this.streak / 25));
    this.score += 10 * this.mult;
    this.stats.correct++;
    this.events.push({ type: 'hit', id: t.id, tick: this.tick, x: t.x + 14 + (t.progress - 0.5) * FIELD.charW, y: laneY(t.lane), streak: this.streak });
    if (t.progress >= t.text.length) this._complete(t);
  }

  _miss() {
    this.streak = 0;
    this.mult = 1;
    this.stats.errors++;
    this.events.push({ type: 'miss' });
  }

  _complete(t) {
    this.targetId = 0;
    t.alive = false;
    if (t.kind === 'trap') {
      this.stats.trapsTyped++;
      this.streak = 0;
      this.mult = 1;
      this.events.push({ type: 'trapTyped', text: t.text, x: t.x, y: laneY(t.lane) });
      this._hurt(TRAP_DAMAGE);
      return;
    }
    const gain = t.text.length * KILL_K[t.kind] * this.mult;
    this.score += gain;
    this.stats.kills++;
    this.events.push({ type: 'kill', text: t.text, kind: t.kind, lang: t.lang, x: t.x, y: laneY(t.lane), gain });
    if (t.kind === 'snippet') {
      const g = gradeFor(t.text.length - t.lockProgress, this.tick - t.lockTick);
      this.stats.grades[g.grade]++;
      this.score += g.bonus * this.mult;
      this.events.push({ type: 'blast', grade: g.grade, strip: g.strip, x: t.x + (t.text.length * FIELD.charW) / 2, y: laneY(t.lane) });
      if (g.strip > 0) this._blast(g.strip);
    }
  }

  _blast(strip) {
    for (const e of this.enemies) {
      if (!e.alive || e.kind === 'trap' || e.lockableTick < 0) continue;
      e.progress = Math.min(e.text.length, e.progress + strip);
      e.floor = e.progress;
      if (e.progress >= e.text.length) {
        e.alive = false;
        const gain = e.text.length * KILL_K.word * this.mult;
        this.score += gain;
        this.stats.kills++;
        this.events.push({ type: 'kill', text: e.text, kind: e.kind, lang: e.lang, x: e.x, y: laneY(e.lane), gain, blasted: true });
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
    if (this.phase === 'intro') {
      if (--this.phaseTicks <= 0) this.phase = 'wave';
      return;
    }
    this.activeTicks++;
    if (this.phase === 'wave') this._spawnTick();
    for (const e of this.enemies) {
      if (!e.alive) continue;
      e.x -= e.speed * DT;
      if (e.lockableTick < 0 && e.x < FIELD.w - 36) e.lockableTick = this.tick;
      if (e.x <= FIELD.baseX) this._breach(e);
      if (this.done) break;
    }
    this._sweep();
    if (this.done) return;
    if (this.mode === 'campaign') {
      if (this.phase === 'wave' && this.spawnedChars >= this.quota) this.phase = 'clearing';
      if (this.phase === 'clearing' && !this.enemies.some((e) => e.kind !== 'trap')) this._stageClear();
    } else {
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
    this.stats.breaches++;
    this.streak = 0;
    this.mult = 1;
    this.events.push({ type: 'breach', kind: e.kind, y: laneY(e.lane) });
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
    if (this.mode === 'campaign') {
      const s = STAGES[index];
      this.quota = Math.round(s.cps * s.seconds);
      this.snippetMarks = index < 2 ? [0.45] : index < 6 ? [0.35, 0.75] : [0.25, 0.55, 0.85];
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
      this.stats.trapsDodged++;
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
    if (this.mode === 'campaign') {
      const i = this.stageIndex;
      return { cps: STAGES[i].cps, speed: 60 + 7 * i, expr: 0.2 + 0.04 * i, trapEvery: i === 0 ? 0 : Math.max(8, 19 - 1.2 * i) };
    }
    const t = this.activeTicks / TICK_RATE;
    return { cps: 2.8 + 0.02 * t, speed: Math.min(230, 68 + 0.38 * t), expr: Math.min(0.6, 0.25 + 0.002 * t), trapEvery: Math.max(5, 15 - 0.04 * t) };
  }

  _spawnTick() {
    const cfg = this._cfg();
    this.budget += cfg.cps * DT;
    if (!this.pending) this.pending = this._pickNext(cfg);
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
  }

  _pickNext(cfg) {
    let kind;
    if (this.mode === 'campaign' && this.snippetIdx < this.snippetMarks.length && this.spawnedChars >= this.quota * this.snippetMarks[this.snippetIdx]) {
      kind = 'snippet';
      this.snippetIdx++;
    } else if (this.mode === 'endless' && this.spawnedChars >= this.nextSnippetAt) {
      kind = 'snippet';
      this.nextSnippetAt = this.spawnedChars + 95;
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
    if (this.mode === 'campaign') return this.stage;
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
      if (!e.alive || e.lane !== lane) continue;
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
export function runLog({ mode, seed, log, ticks }, onEvent) {
  const sim = new Sim({ mode, seed });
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
