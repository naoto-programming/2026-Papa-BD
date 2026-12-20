const PLAYER_COLORS = ['#ff4757','#2ed573','#ffa502','#70a1ff','#ff6b81','#1dd1a1','#feca57','#54a0ff','#ff9ff3','#48dbfb'];
const DIRECTIONS = ['up','down','left','right'];
const DIR_VEC = {up:{x:0,y:-1},down:{x:0,y:1},left:{x:-1,y:0},right:{x:1,y:0}};
// 数字は「たま」だけ。ためる +1（上限 MAX_AMMO）、うつ 1こ、まもる 0こ（続けて使えるのは MAX_GUARD_STREAK ターンまで）、はねかえす 2こ
const MAX_AMMO = 3;
const START_AMMO = 1;
const ACTION_COSTS = { charge: 0, shoot: 1, guard: 0, reflect: 2 };
// 最後のこのターン数は、手に入る ⭐ が2倍（ラストスパート）
const LAST_SPURT_TURNS = 2;
// ラストスパートの わざ パワーアップ（2026-12-20 ユーザーの希望「それぞれの選択肢が強化されるように」）
// ためる たま+2 / うつ 当てたら ⭐3（はね返した弾も） / まもる ふせいだら ⭐+1 / はねかえす たま1こ
const SPURT_BONUS = { chargeGain: 2, hitPoints: 3, guardPoints: 1, reflectCost: 1 };
// まもるを続けて使える最大ターン数（3ターン目は使えない）
const MAX_GUARD_STREAK = 2;
// 次のターンが向かい合い（人間の誰かが一直線に並ぶ）になる確率。添字は「向かい合いが何ターン続いたか」
// 0=はじめ・何も起きなかった直後は必ず、1回目の後 70%、2回目の後 45%、3回目の後 20%、4回続いたら 0%（範囲外も 0%）
// （2026-12-20 ユーザーの希望「向かい合う確率を少し高めて」で 50・25・10% から上げた）
// ただし、さいごのターンは続いた回数に関係なく、全員が誰かと並ぶ（GameManager.forceAllInLine）
const SHOWDOWN_CHANCE = [1, 0.7, 0.45, 0.2, 0];
// 向かい合う／向かい合わない移動になるまで、移動を選び直す回数の上限
const SHOWDOWN_TRIES = 12;
// ボーナス⭐発表の賞（同点は全員、数が0の賞は出さない）
const BONUS_AWARDS = [
  { key: 'shots', stat: 'shotCount', emoji: '🔫', title: 'うちまくり賞', desc: 'いちばん たくさん うった' },
  { key: 'blocks', stat: 'blockCount', emoji: '🛡️', title: 'まもり名人賞', desc: 'いちばん たくさん たまを ふせいだ' },
  { key: 'hits', stat: 'hitCount', emoji: '😵', title: 'ドンマイ賞', desc: 'いちばん たくさん あてられた' },
];
// CPU が一直線上に相手がいるときに行動を選ぶ重み（強さ別）
const CPU_WEIGHTS = {
  easy:   { charge: 0.40, shoot: 0.30, guard: 0.20, reflect: 0.10 },
  normal: { charge: 0.25, shoot: 0.40, guard: 0.20, reflect: 0.15 },
  hard:   { charge: 0.20, shoot: 0.45, guard: 0.20, reflect: 0.15 },
};

// ==================== シード付き乱数 ====================
class SeededRandom {
  constructor(seed) {
    let h = 0;
    for (let i = 0; i < seed.length; i++) h = ((h << 5) - h) + seed.charCodeAt(i), h = h & h;
    this.seed = Math.abs(h) || 1;
    // 末尾だけ違うシード（例: ...p1 と ...p2）は最初の数回の出力がほぼ同じになるので捨てる
    for (let i = 0; i < 3; i++) this.next();
  }
  next() { this.seed = (this.seed * 16807) % 2147483647; return (this.seed - 1) / 2147483646; }
  pick(arr) { return arr[Math.floor(this.next() * arr.length)]; }
  shuffle(arr) {
    const r = [...arr];
    for (let i = r.length - 1; i > 0; i--) { const j = Math.floor(this.next() * (i + 1)); [r[i], r[j]] = [r[j], r[i]]; }
    return r;
  }
}

// ==================== ターン解決エンジン ====================
class TurnResolver {
  // spurt: ラストスパートのターン（わざが パワーアップする）
  constructor(players, mapSize, multiplier = 1, spurt = false) {
    this.players = players;
    this.mapSize = mapSize;
    this.multiplier = multiplier;
    this.spurt = spurt;
  }
  // 行動の解決（移動は含まない。移動は GameManager.applyMoves で1回だけ行う）
  // actions は GameManager.normalizeAction を通した全員分の行動
  resolve(turn, actions) {
    const result = { turn, multiplier: this.multiplier, spurt: this.spurt, actions: new Map(actions), bulletTrails: [], hits: [], clashes: [], guards: [], reflects: [], charges: [], ammoChanges: new Map() };
    this.resolveDefenses(actions, result);
    const bullets = this.resolveShooting(actions, result, turn);
    this.resolveBulletMovement(bullets, actions, result);
    this.resolveCharges(actions, result);
    return result;
  }
  addChange(map, id, delta) { map.set(id, (map.get(id) || 0) + delta); }
  // 全員の移動を同時に適用する。行き先が重なった人は、重ならなくなるまで元の位置に戻す。
  // 戻すのは「動こうとした人」だけなので、必ず終わり、全員が別のマスに収まる。
  resolveAutoMoves(moves) {
    const current = new Map();
    const final = new Map();
    for (const [id, p] of this.players) {
      current.set(id, { ...p.pos });
      const move = moves.get(id);
      let target = { ...p.pos };
      if (move) {
        const v = DIR_VEC[move.dir];
        const np = { x: p.pos.x + v.x * move.dist, y: p.pos.y + v.y * move.dist };
        if (this.inBounds(np)) target = np;
      }
      final.set(id, target);
    }
    const same = (a, b) => a.x === b.x && a.y === b.y;
    let changed = true;
    while (changed) {
      changed = false;
      const byCell = new Map();
      for (const [id, pos] of final) {
        const k = `${pos.x},${pos.y}`;
        if (!byCell.has(k)) byCell.set(k, []);
        byCell.get(k).push(id);
      }
      for (const ids of byCell.values()) {
        if (ids.length < 2) continue;
        for (const id of ids) {
          if (!same(final.get(id), current.get(id))) { final.set(id, current.get(id)); changed = true; }
        }
      }
    }
    const movements = new Map();
    for (const [id, pos] of final) {
      if (!same(pos, current.get(id))) movements.set(id, pos);
      this.players.get(id).pos = pos;
    }
    return movements;
  }
  resolveDefenses(actions, result) {
    for (const [id, p] of this.players) {
      const a = actions.get(id);
      if (a?.type === 'guard') {
        result.guards.push(id);
      } else if (a?.type === 'reflect') {
        const cost = this.spurt ? SPURT_BONUS.reflectCost : ACTION_COSTS.reflect;
        p.ammo -= cost;
        this.addChange(result.ammoChanges, id, -cost);
        result.reflects.push(id);
      }
    }
  }
  resolveShooting(actions, result, turn) {
    const bullets = [];
    for (const [id, p] of this.players) {
      const a = actions.get(id);
      if (a?.type !== 'shoot') continue;
      p.ammo -= ACTION_COSTS.shoot; p.shotCount++;
      this.addChange(result.ammoChanges, id, -ACTION_COSTS.shoot);
      bullets.push({ bulletId: `${id}_t${turn}`, ownerId: id, firedBy: id, pos: { ...p.pos }, prev: null, direction: a.direction, isReflected: false, path: [{ ...p.pos }] });
    }
    return bullets;
  }
  // 弾を1マスずつ進める。各ステップの判定順:
  // 1. 盤外  2. すれ違い（相殺）  3. プレイヤーのいないマスでの衝突（相殺）  4. プレイヤーのいるマス（命中/ガード/リフレクト）
  resolveBulletMovement(bullets, actions, result) {
    const same = (a, b) => a.x === b.x && a.y === b.y;
    const playerAt = (pos) => { for (const p of this.players.values()) if (same(p.pos, pos)) return p; return null; };
    // ownerId ははね返した人に変わる。firedBy は最初にうった人のまま（弾の色に使う）
    const finish = (b, end) => result.bulletTrails.push({ bulletId: b.bulletId, ownerId: b.ownerId, firedBy: b.firedBy, path: b.path, isReflected: b.isReflected, end });
    let active = [...bullets];
    let step = 0;
    while (active.length > 0) {
      step++;
      for (const b of active) {
        const v = DIR_VEC[b.direction];
        b.prev = b.pos;
        b.pos = { x: b.pos.x + v.x, y: b.pos.y + v.y };
        b.path.push({ ...b.pos });
      }
      const done = new Set();
      // 1. 盤外
      for (const b of active) {
        if (this.outOfBounds(b.pos)) { b.path.pop(); finish(b, 'out'); done.add(b); }
      }
      // 2. すれ違い
      for (let i = 0; i < active.length; i++) {
        for (let j = i + 1; j < active.length; j++) {
          const a = active[i], c = active[j];
          if (done.has(a) || done.has(c)) continue;
          if (same(a.pos, c.prev) && same(c.pos, a.prev)) {
            const mid = { x: (a.prev.x + a.pos.x) / 2, y: (a.prev.y + a.pos.y) / 2 };
            a.path[a.path.length - 1] = { ...mid };
            c.path[c.path.length - 1] = { ...mid };
            finish(a, 'clash'); finish(c, 'clash'); done.add(a); done.add(c);
            result.clashes.push({ ...mid, step });
          }
        }
      }
      // 3. プレイヤーのいないマスでの衝突
      const byCell = new Map();
      for (const b of active) {
        if (done.has(b)) continue;
        const k = `${b.pos.x},${b.pos.y}`;
        if (!byCell.has(k)) byCell.set(k, []);
        byCell.get(k).push(b);
      }
      for (const list of byCell.values()) {
        if (list.length < 2 || playerAt(list[0].pos)) continue;
        for (const b of list) { finish(b, 'clash'); done.add(b); }
        result.clashes.push({ ...list[0].pos, step });
      }
      // 4. プレイヤーのいるマス
      for (const b of active) {
        if (done.has(b)) continue;
        const p = playerAt(b.pos);
        if (!p || (b.ownerId === p.id && !b.isReflected)) continue;
        const a = actions.get(p.id);
        const record = (kind, byReflection, extra) => result.hits.push({ kind, targetId: p.id, shooterId: b.ownerId, byReflection, bulletId: b.bulletId, step, ...extra });
        if (b.isReflected) {
          record('hit', true, { points: this.scoreHit(p, b) }); finish(b, 'hit'); done.add(b);
        } else if (a?.type === 'guard') {
          p.blockCount++;
          // ラストスパートは ふせいだ人に ⭐
          const points = this.spurt ? SPURT_BONUS.guardPoints : 0;
          p.score += points;
          record('blocked', false, { points }); finish(b, 'blocked'); done.add(b);
        } else if (a?.type === 'reflect') {
          p.blockCount++;
          record('reflect', false);
          b.direction = this.revDir(b.direction);
          b.isReflected = true;
          b.ownerId = p.id;
        } else {
          record('hit', false, { points: this.scoreHit(p, b) }); finish(b, 'hit'); done.add(b);
        }
      }
      active = active.filter(b => !done.has(b));
    }
  }
  // 当てた人（はね返した弾ならはね返した人）に ⭐ を入れ、入れた数を返す（ラストスパートは SPURT_BONUS.hitPoints）
  scoreHit(target, bullet) {
    target.hitCount++;
    const points = this.spurt ? SPURT_BONUS.hitPoints : this.multiplier;
    const shooter = this.players.get(bullet.ownerId);
    if (shooter) { shooter.score += points; shooter.landedCount++; }
    return points;
  }
  resolveCharges(actions, result) {
    for (const [id, p] of this.players) {
      const a = actions.get(id);
      if (a && a.type !== 'charge') continue;
      const before = p.ammo;
      p.ammo = Math.min(p.ammo + (this.spurt ? SPURT_BONUS.chargeGain : 1), MAX_AMMO);
      if (p.ammo !== before) this.addChange(result.ammoChanges, id, p.ammo - before);
      result.charges.push(id);
    }
  }
  revDir(d) { const r = { up: 'down', down: 'up', left: 'right', right: 'left' }; return r[d]; }
  inBounds(p) { return p.x >= 0 && p.x < this.mapSize && p.y >= 0 && p.y < this.mapSize; }
  outOfBounds(p) { return p.x < 0 || p.x >= this.mapSize || p.y < 0 || p.y >= this.mapSize; }
}

// ==================== ゲームマネージャー ====================
class GameManager {
  constructor() {
    this.players = new Map();
    this.mapSize = 7;
    this.currentTurn = 0;
    this.maxTurns = 15;
    this.turnResults = [];
    this.cpuDifficulty = 'normal';
    this.seed = null;
    this.stars = [];
  }
  // playerDefs: [{ name, isCPU }]、options: { difficulty, maxTurns, seed }
  setupGame(playerDefs, mapSize, options = {}) {
    this.mapSize = mapSize;
    this.players.clear();
    this.currentTurn = 0;
    this.turnResults = [];
    this.cpuDifficulty = options.difficulty || 'normal';
    this.maxTurns = options.maxTurns || 15;
    this.seed = options.seed || Date.now().toString();
    const cells = [];
    for (let y = 0; y < mapSize; y++) for (let x = 0; x < mapSize; x++) cells.push({ x, y });
    const shuffled = new SeededRandom(this.seed + '_pos').shuffle(cells);
    playerDefs.forEach((def, i) => {
      const id = `p${i}`;
      this.players.set(id, {
        id, name: def.name, isCPU: !!def.isCPU, pos: shuffled[i], ammo: START_AMMO, score: 0, isAlive: true,
        hitCount: 0, shotCount: 0, landedCount: 0, blockCount: 0, pickupCount: 0, guardStreak: 0, faceCount: 0,
      });
    });
    this.showdownStreak = 0;
    this.stars = [];
    this.placeStars(new SeededRandom(this.seed + '_stars'));
  }
  // 盤の ⭐ の数。拾われる数は動く駒の数で決まるので、2人で使う 5×5 だけ多めにする。
  // 1ターンに拾われるのは 2人 約0.27こ〜6人 約0.46こ（おまかせの盤、8ターン×300試合で計測）
  static starCountFor(mapSize) {
    if (mapSize <= 5) return 5;
    return mapSize >= 9 ? 6 : 4;
  }
  // ⭐ が足りない分を、駒も ⭐ もないマスに置く（exclude のマスにも置かない）。置いたマスを返す。
  placeStars(rng, exclude = []) {
    const want = GameManager.starCountFor(this.mapSize) - this.stars.length;
    if (want <= 0) return [];
    const taken = new Set([...this.players.values()].map(p => `${p.pos.x},${p.pos.y}`));
    for (const c of exclude) taken.add(`${c.x},${c.y}`);
    for (const st of this.stars) taken.add(`${st.x},${st.y}`);
    const free = [];
    for (let y = 0; y < this.mapSize; y++) for (let x = 0; x < this.mapSize; x++) if (!taken.has(`${x},${y}`)) free.push({ x, y });
    const spawned = rng.shuffle(free).slice(0, want);
    this.stars.push(...spawned);
    return spawned;
  }
  // 移動で通ったマス・止まったマスの ⭐ を拾う（同じ ⭐ を複数人が通ったら席順で先の人）。
  // そのあと ⭐ を補充する。prev は移動前の位置。
  collectStars(prev) {
    const points = this.pointMultiplier();
    const pickups = [];
    for (const [id, p] of this.players) {
      const from = prev.get(id);
      if (!from) continue;
      const dx = Math.sign(p.pos.x - from.x), dy = Math.sign(p.pos.y - from.y);
      const steps = Math.abs(p.pos.x - from.x) + Math.abs(p.pos.y - from.y);
      let c = { x: from.x, y: from.y };
      for (let i = 0; i < steps; i++) {
        c = { x: c.x + dx, y: c.y + dy };
        const k = this.stars.findIndex(st => st.x === c.x && st.y === c.y);
        if (k < 0) continue;
        this.stars.splice(k, 1);
        p.score += points;
        p.pickupCount++;
        pickups.push({ id, pos: { ...c }, points });
      }
    }
    // 拾ったマスにすぐ新しい ⭐ が出ると、拾っていないように見えるので避ける
    const spawned = this.placeStars(new SeededRandom(`${this.seed}_${this.currentTurn}_stars`), pickups.map(k => k.pos));
    return { pickups, spawned };
  }
  // ボーナス⭐発表の賞と、もらう人
  getBonusAwards() {
    const ps = [...this.players.values()];
    const awards = [];
    for (const d of BONUS_AWARDS) {
      const value = Math.max(0, ...ps.map(p => p[d.stat]));
      if (value === 0) continue;
      awards.push({ key: d.key, emoji: d.emoji, title: d.title, desc: d.desc, value, winners: ps.filter(p => p[d.stat] === value).map(p => p.id) });
    }
    return awards;
  }
  // 賞ごとに、もらう人へ ⭐+1。賞の一覧を返す（試合の最後に1回だけ呼ぶ）
  applyBonusAwards() {
    const awards = this.getBonusAwards();
    for (const a of awards) for (const id of a.winners) this.players.get(id).score += 1;
    return awards;
  }
  // 移動を1回だけ適用する。実際に動いた人の移動先を返す。
  applyMoves(moves) {
    const moved = new TurnResolver(this.players, this.mapSize).resolveAutoMoves(moves);
    this.showdownStreak = this.humansInLine() ? this.showdownStreak + 1 : 0;
    // ひとりひとりが 向かい合ったターンの数（全員が同じくらいになるよう computeAutoMoves が使う）
    for (const p of this.players.values()) if (this.getAlignedOpponents(p.id).length) p.faceCount = (p.faceCount || 0) + 1;
    return moved;
  }
  // 人数に合わせた盤の大きさ（開始画面の「おまかせ」）
  static mapSizeFor(playerCount) {
    return playerCount <= 2 ? 5 : playerCount <= 4 ? 6 : 7;
  }
  // その行動を今使えるか。使えないときは理由（'ammo' たまが足りない / 'tired' まもるを MAX_GUARD_STREAK ターン続けて使った）
  canUse(playerId, type) {
    const p = this.players.get(playerId);
    if (!p || !(type in ACTION_COSTS)) return { ok: false, reason: null };
    if (p.ammo < this.costOf(type)) return { ok: false, reason: 'ammo' };
    if (type === 'guard' && p.guardStreak >= MAX_GUARD_STREAK) return { ok: false, reason: 'tired' };
    return { ok: true, reason: null };
  }
  // 今のターンで その行動に使う たまの数（ラストスパートは はねかえすが安い）
  costOf(type) {
    return type === 'reflect' && this.isLastSpurt() ? SPURT_BONUS.reflectCost : ACTION_COSTS[type];
  }
  // ラストスパート（最後の LAST_SPURT_TURNS ターン）は ⭐ が2倍
  isLastSpurt() { return this.currentTurn >= this.maxTurns - LAST_SPURT_TURNS; }
  // さいごのターン（必ず向かい合う）
  isFinalTurn() { return this.currentTurn === this.maxTurns - 1; }
  pointMultiplier() { return this.isLastSpurt() ? 2 : 1; }
  // 行動を解決する（移動はしない）。
  // 行動がない・使えない・うつのに方向がない場合はためるにする
  normalizeAction(playerId, action) {
    if (!action || !this.canUse(playerId, action.type).ok) return { type: 'charge' };
    if (action.type === 'shoot') return DIRECTIONS.includes(action.direction) ? { type: 'shoot', direction: action.direction } : { type: 'charge' };
    return { type: action.type };
  }
  resolveTurn(actions) {
    const normalized = new Map();
    for (const id of this.players.keys()) normalized.set(id, this.normalizeAction(id, actions.get(id)));
    const result = new TurnResolver(this.players, this.mapSize, this.pointMultiplier(), this.isLastSpurt()).resolve(this.currentTurn, normalized);
    for (const [id, p] of this.players) p.guardStreak = normalized.get(id).type === 'guard' ? p.guardStreak + 1 : 0;
    this.currentTurn++;
    this.turnResults.push(result);
    return result;
  }
  // 点数の高い順。同じ点数は同じ順位（1,1,3…）。同じ点数の中は席順（sort は安定）。
  getRankings() {
    const sorted = Array.from(this.players.values()).sort((a, b) => b.score - a.score);
    return sorted.map(player => ({ player, rank: 1 + sorted.filter(p => p.score > player.score).length }));
  }
  // 上下左右それぞれで、弾が最初に当たる相手を1人ずつ返す（DIRECTIONS の順）
  getAlignedOpponents(playerId, players = this.players) {
    const me = players.get(playerId);
    const result = [];
    for (const dir of DIRECTIONS) {
      const v = DIR_VEC[dir];
      let best = null;
      for (const [id, p] of players) {
        if (id === playerId) continue;
        const dx = p.pos.x - me.pos.x, dy = p.pos.y - me.pos.y;
        let dist;
        if (v.x !== 0 && dy === 0 && Math.sign(dx) === v.x) dist = Math.abs(dx);
        else if (v.y !== 0 && dx === 0 && Math.sign(dy) === v.y) dist = Math.abs(dy);
        else continue;
        if (!best || dist < best.dist) best = { id, dir, dist };
      }
      if (best) result.push(best);
    }
    return result;
  }
  // 端末を渡して選んでもらう必要があるか（一直線上に相手がいて、ためる以外に使える行動がある）
  needsChoice(playerId) {
    if (this.getAlignedOpponents(playerId).length === 0) return false;
    return ['shoot', 'guard', 'reflect'].some(t => this.canUse(playerId, t).ok);
  }
  // 2マス先が盤外なら1マスにする
  fitDist(pos, dir, dist) {
    const v = DIR_VEC[dir];
    const x = pos.x + v.x * dist, y = pos.y + v.y * dist;
    return (dist === 2 && (x < 0 || x >= this.mapSize || y < 0 || y >= this.mapSize)) ? 1 : dist;
  }

  // 全員分の移動を決める。
  // 向かい合い（人間の誰かが一直線に並ぶ）になるかどうかを、向かい合いが続いたターン数 showdownStreak で決める。
  // なる確率は SHOWDOWN_CHANCE（はじめ・何も起きなかった直後 100%、1回後 70%、2回後 45%、3回後 20%、その後 0%）。
  // 決め方は席とターンで決まる乱数なので、同じシードなら同じ結果。
  // 乱数を変えて SHOWDOWN_TRIES 通りの移動を作り、狙いどおりのものの中から fairestPlan で選び、polishPlan で整える。
  // fairestPlan は、向かい合った回数が全員 同じくらいになるもの（2026-12-20 ユーザーの希望「全員が同じくらいの数
  // 向き合うように」）、同じなら いちばん駒が散らばるもの（同じ日の希望「一か所に集まっているので分散して」）。
  // 狙いどおりのものがなければ直す：さいごのターンは forceAllInLine、向かい合いにしたいときは nudgeIntoLine。
  // 向かい合わないターンにしたいのに できない（4人以上だと よくある）ときは、並ぶ人間が いちばん少ないもの。
  computeAutoMoves() {
    const base = (this.seed || '') + '_' + this.currentTurn + '_allmoves';
    const final = this.isFinalTurn();
    const chance = final ? 1 : (SHOWDOWN_CHANCE[this.showdownStreak] ?? 0);
    const want = new SeededRandom(`${base}_want`).next() < chance;
    const plans = [];
    for (let k = 0; k < SHOWDOWN_TRIES; k++) {
      const moves = this.planMoves(new SeededRandom(k === 0 ? base : `${base}_${k}`));
      plans.push({ moves, after: this.afterMoves(moves) });
    }
    const fits = (pl) => final ? this.everyoneInLine(pl.after) : this.humansInLine(pl.after) === want;
    const calmFirst = !want && !final;
    let good = plans.filter(fits);
    let keep = fits;
    if (!good.length) {
      const first = this.fairestPlan(plans, calmFirst).moves;
      const fixed = final ? this.forceAllInLine(first) : want ? this.nudgeIntoLine(first) : null;
      if (fixed) good = [{ moves: fixed, after: this.afterMoves(fixed) }];
      else { good = plans; keep = () => true; }
    }
    return this.polishPlan(this.fairestPlan(good, calmFirst), keep, calmFirst).moves;
  }
  // plans（{ moves, after }）から いちばん よいものを選ぶ。くらべる順（同点のときだけ 次を見る）：
  // 1. calmFirst のときは 並ぶ人間が少ないもの
  // 2. このターンのあと、向かい合った回数の差（いちばん多い人 − いちばん少ない人）が小さいもの
  // 3. 回数が少ない人ほど 並ぶもの（並んだ人の「いちばん多い人との差」の合計が大きいもの）
  // 4. 駒が散らばるもの（spreadScore）。それも同じなら先のもの
  fairestPlan(plans, calmFirst = false) {
    const counts = new Map([...this.players].map(([id, p]) => [id, p.faceCount || 0]));
    const most = Math.max(...counts.values());
    const keyOf = (after) => {
      const inLine = new Set([...after.keys()].filter(id => this.getAlignedOpponents(id, after).length > 0));
      const next = [...counts].map(([id, c]) => c + (inLine.has(id) ? 1 : 0));
      let humans = 0, behind = 0;
      for (const id of inLine) {
        if (!after.get(id).isCPU) humans++;
        behind += most - counts.get(id);
      }
      return [calmFirst ? -humans : 0, -(Math.max(...next) - Math.min(...next)), behind, this.spreadScore(after)];
    };
    let best = plans[0], bestKey = null;
    for (const pl of plans) {
      const k = keyOf(pl.after);
      if (!bestKey || GameManager.keyBeats(k, bestKey)) { best = pl; bestKey = k; }
    }
    return best;
  }
  // a が b より よいか（前から順に くらべる）
  static keyBeats(a, b) {
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] > b[i];
    return false;
  }
  // 選んだ移動を 1人ずつ ふつうの移動（動かない・1〜2マス）に 変えてみて、keep を守ったまま
  // fairestPlan で よりよくなるものがあれば それにする（1回だけ。乱数は使わない）
  polishPlan(plan, keep, calmFirst = false) {
    const options = [null, ...DIRECTIONS.flatMap(dir => [{ dir, dist: 1 }, { dir, dist: 2 }])];
    const cands = [plan];
    for (const id of [...this.players.keys()].sort()) {
      for (const m of options) {
        const moves = new Map(plan.moves);
        if (m) moves.set(id, m); else moves.delete(id);
        const pl = { moves, after: this.afterMoves(moves) };
        if (keep(pl)) cands.push(pl);
      }
    }
    return this.fairestPlan(cands, calmFirst);
  }
  // 向かい合いにしたいのに どの移動でも並ばなかったとき、1人だけ ふつうの移動（1〜2マスか動かない）に
  // 変えて並ぶものを探す。なければ2人の移動を変えて探す。見つかった中で いちばん散らばるものを返す。なければ null
  nudgeIntoLine(plan) {
    const ids = [...this.players.keys()].sort();
    const options = [null, ...DIRECTIONS.flatMap(dir => [{ dir, dist: 1 }, { dir, dist: 2 }])];
    const set = (moves, id, m) => { if (m) moves.set(id, m); else moves.delete(id); };
    const found = [];
    const tryMoves = (moves) => { const after = this.afterMoves(moves); if (this.humansInLine(after)) found.push({ moves, after }); };
    for (const id of ids) for (const m of options) { const moves = new Map(plan); set(moves, id, m); tryMoves(moves); }
    if (!found.length) {
      for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) {
        for (const a of options) for (const b of options) {
          const moves = new Map(plan); set(moves, ids[i], a); set(moves, ids[j], b); tryMoves(moves);
        }
      }
    }
    return found.length ? this.mostSpread(found).moves : null;
  }
  // plans（{ moves, after }）のうち、駒がいちばん散らばるもの（同点なら先のもの）
  mostSpread(plans) {
    let best = plans[0], bestScore = -Infinity;
    for (const pl of plans) {
      const score = this.spreadScore(pl.after);
      if (score > bestScore) { best = pl; bestScore = score; }
    }
    return best;
  }
  // 散らばり具合：それぞれの駒から いちばん近い駒までの距離（マンハッタン）の合計。
  // 盤の半分より遠くは同じとみなす（すみっこに張りつくのを好まないように）
  spreadScore(players) {
    const ps = [...players.values()];
    const cap = this.spreadCap();
    let sum = 0;
    for (const p of ps) {
      let near = Infinity;
      for (const q of ps) if (q !== p) near = Math.min(near, Math.abs(q.pos.x - p.pos.x) + Math.abs(q.pos.y - p.pos.y));
      sum += Math.min(cap, near);
    }
    return sum;
  }
  // これより遠くはなれても「よく散らばった」とは数えない距離（離れすぎると、次のターンに並べなくなる）
  spreadCap() { return Math.ceil(this.mapSize / 2); }
  // moves を適用したあとの盤（コピー）。本物の盤は変えない
  afterMoves(moves) {
    const clone = new Map([...this.players].map(([id, p]) => [id, { ...p, pos: { ...p.pos } }]));
    new TurnResolver(clone, this.mapSize).resolveAutoMoves(moves);
    return clone;
  }
  // 全員が、ほかの誰かと一直線に並んでいるか
  everyoneInLine(players = this.players) {
    return [...players.keys()].every(id => this.getAlignedOpponents(id, players).length > 0);
  }
  // 全員が並ぶ移動を作る（さいごのターン用。乱数は使わないので、同じ盤なら同じ結果）。
  // plan で動いたあと、まだ誰とも並んでいない人（席順）だけ、もとの位置から まっすぐ（または動かずに）
  // 誰かと同じ列・行の空きマスへ行き先を変える。いちばん近いマスを選ぶ。
  // 並んでいない人がどいても、ほかの人の並びは くずれない（その人と並んでいた人はいない）。
  // 行き先が見つからないときは dashAllInLine（必ずできる）。
  forceAllInLine(plan) {
    const ids = [...this.players.keys()].sort();
    const orig = new Map(ids.map(id => [id, { ...this.players.get(id).pos }]));
    const after = this.afterMoves(plan);
    const pos = new Map(ids.map(id => [id, { ...after.get(id).pos }]));
    for (const id of ids) {
      if (this.lineMate(pos, id, pos.get(id))) continue;
      const o = orig.get(id);
      let best = null;
      const consider = (c, d) => {
        if (this.cellFree(pos, id, c) && this.lineMate(pos, id, c) && (!best || d < best.d)) best = { x: c.x, y: c.y, d };
      };
      consider(o, 0);
      for (const dir of DIRECTIONS) {
        const v = DIR_VEC[dir];
        for (let d = 1; d < this.mapSize; d++) {
          const c = { x: o.x + v.x * d, y: o.y + v.y * d };
          if (!this.isInside(c)) break;
          consider(c, d);
        }
      }
      if (!best) return this.dashAllInLine();
      pos.set(id, { x: best.x, y: best.y });
    }
    return GameManager.movesBetween(orig, pos);
  }
  // だれも動かず、誰とも並んでいない人（席順）が、いちばん近い人の列か行へ まっすぐダッシュする。
  // 並んでいない人の行と列には誰もいないので、行き先のマスはいつも空いていて、必ず全員が並ぶ
  dashAllInLine() {
    const ids = [...this.players.keys()].sort();
    const orig = new Map(ids.map(id => [id, { ...this.players.get(id).pos }]));
    const pos = new Map(ids.map(id => [id, { ...orig.get(id) }]));
    for (const id of ids) {
      const p = pos.get(id);
      if (this.lineMate(pos, id, p)) continue;
      let best = null;
      for (const o of ids) {
        if (o === id) continue;
        const q = pos.get(o);
        for (const c of [{ x: q.x, y: p.y }, { x: p.x, y: q.y }]) {
          const d = Math.abs(c.x - p.x) + Math.abs(c.y - p.y);
          if (d > 0 && (!best || d < best.d)) best = { x: c.x, y: c.y, d };
        }
      }
      if (best) pos.set(id, { x: best.x, y: best.y });
    }
    return GameManager.movesBetween(orig, pos);
  }
  // pos（Map id→{x,y}）で、id 以外の誰かが c と同じ列か行にいるか
  lineMate(pos, id, c) {
    for (const [o, q] of pos) if (o !== id && (q.x === c.x || q.y === c.y)) return true;
    return false;
  }
  // pos で、id 以外の誰も c にいないか
  cellFree(pos, id, c) {
    for (const [o, q] of pos) if (o !== id && q.x === c.x && q.y === c.y) return false;
    return true;
  }
  isInside(c) { return c.x >= 0 && c.x < this.mapSize && c.y >= 0 && c.y < this.mapSize; }
  // from から to へ、それぞれ まっすぐ1回で動く移動（動かない人は入れない）
  static movesBetween(from, to) {
    const moves = new Map();
    for (const [id, a] of from) {
      const b = to.get(id), dx = b.x - a.x, dy = b.y - a.y;
      if (dx === 0 && dy === 0) continue;
      moves.set(id, { dir: dx > 0 ? 'right' : dx < 0 ? 'left' : dy > 0 ? 'down' : 'up', dist: Math.abs(dx) + Math.abs(dy) });
    }
    return moves;
  }
  // 向かい合っている2人の組（弾が届く、いちばん近い相手どうし）。同じ組は1回だけ、席順に並べる
  getShowdownPairs() {
    const pairs = new Map();
    for (const id of [...this.players.keys()].sort()) {
      for (const o of this.getAlignedOpponents(id)) {
        const pair = [id, o.id].sort();
        pairs.set(pair.join('|'), pair);
      }
    }
    return [...pairs.values()].sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]));
  }
  // 人間（いなければ誰か）の誰かが、別のプレイヤーと一直線に並んでいるか
  humansInLine(players = this.players) {
    const humans = [...players.values()].filter(p => !p.isCPU);
    const pool = humans.length ? humans : [...players.values()];
    return pool.some(p => this.getAlignedOpponents(p.id, players).length > 0);
  }
  // moves を適用したとき、humansInLine になるか。盤は変えない。
  hasShowdownAfter(moves) {
    return this.humansInLine(this.afterMoves(moves));
  }
  planMoves(rng) {
    // 全プレイヤー分の移動を一括で決める（3ターン周期：1,2はランダム、3は はなれる）
    const moves = new Map();
    const dirCounts = { up: 0, down: 0, left: 0, right: 0 };

    // 周期判定：this.currentTurn は 0 始まり。ユーザーの指定に合わせるため、
    // ターン番号 0,1 -> ランダム（1,2 回目）、ターン番号 2 -> はなれる（3回目）、その後繰り返し
    const phase = this.currentTurn % 3; // 0 or 1 => random, 2 => spread

    const ids = Array.from(this.players.keys()).sort();
    for (const id of ids) {
      const player = this.players.get(id);
      if (!player) continue;

      // 壁に当たる方向は常に除外（2マス移動も考慮）
      const validDirs = DIRECTIONS.filter(dir => {
        const v = DIR_VEC[dir];
        const np1 = { x: player.pos.x + v.x, y: player.pos.y + v.y };
        return np1.x >= 0 && np1.x < this.mapSize && np1.y >= 0 && np1.y < this.mapSize;
      });

      if (validDirs.length === 0) { moves.set(id, { dir: 'up', dist: 1 }); continue; }

      if (phase === 0 || phase === 1) {
        // ランダム移動（1-2マス）
        const moveDist = rng.next() < 0.5 ? 1 : 2;
        const weighted = [];
        for (const dir of validDirs) {
          const w = 1 / (1 + dirCounts[dir]);
          for (let i = 0; i < Math.max(1, Math.round(w * 10)); i++) weighted.push(dir);
        }
        const pick = rng.pick(weighted.length ? weighted : validDirs);
        moves.set(id, { dir: pick, dist: this.fitDist(player.pos, pick, moveDist) });
        dirCounts[pick]++;
        continue;
      }

      // phase === 2: はなれる（いちばん近い相手から いちばん遠くなる方向と歩数）。
      // 2026-12-20 ユーザーの希望「一か所に集まっているので分散して」で、近づく から変えた。
      // 向かい合いは computeAutoMoves が選ぶので、近づかなくても たたかいは起きる
      let best = null;
      for (const dir of validDirs) {
        for (const dist of [1, 2]) {
          const d = this.fitDist(player.pos, dir, dist);
          const v = DIR_VEC[dir];
          const np = { x: player.pos.x + v.x * d, y: player.pos.y + v.y * d };
          let near = Infinity;
          for (const [oid, op] of this.players) if (oid !== id) near = Math.min(near, Math.abs(op.pos.x - np.x) + Math.abs(op.pos.y - np.y));
          const score = Math.min(near, this.spreadCap()) - dirCounts[dir] * 0.5 + rng.next() * 0.25;
          if (!best || score > best.score) best = { dir, dist: d, score };
        }
      }
      moves.set(id, { dir: best.dir, dist: best.dist });
      dirCounts[best.dir]++;
    }

    return moves;
  }

  getCPUAction(playerId, rng = new SeededRandom(Date.now() + playerId + this.currentTurn)) {
    const me = this.players.get(playerId);
    const aligned = this.getAlignedOpponents(playerId);
    if (aligned.length === 0) return { type: 'charge' };
    const weights = { ...(CPU_WEIGHTS[this.cpuDifficulty] || CPU_WEIGHTS.normal) };
    // たまがいっぱいなら、ためても増えないので選ばない
    if (me.ammo >= MAX_AMMO) weights.charge = 0;
    // むずかしい: 一直線上の相手が誰もうてない（たま 0）なら守らない
    if (this.cpuDifficulty === 'hard' && !aligned.some(o => this.players.get(o.id).ammo >= ACTION_COSTS.shoot)) {
      weights.guard = 0;
      weights.reflect = 0;
    }
    const options = Object.keys(weights).filter(t => weights[t] > 0 && this.canUse(playerId, t).ok);
    if (options.length === 0) return { type: 'charge' };
    const total = options.reduce((sum, t) => sum + weights[t], 0);
    let r = rng.next() * total;
    let type = options[options.length - 1];
    for (const t of options) { r -= weights[t]; if (r < 0) { type = t; break; } }
    if (type === 'shoot') return { type, direction: rng.pick(aligned).dir };
    return { type };
  }
}

if (typeof module !== 'undefined' && module.exports) module.exports = { PLAYER_COLORS, DIRECTIONS, DIR_VEC, ACTION_COSTS, SPURT_BONUS, MAX_AMMO, START_AMMO, LAST_SPURT_TURNS, MAX_GUARD_STREAK, SHOWDOWN_CHANCE, SeededRandom, TurnResolver, GameManager };
