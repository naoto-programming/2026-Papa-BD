const PLAYER_COLORS = ['#ff4757','#2ed573','#ffa502','#70a1ff','#ff6b81','#1dd1a1','#feca57','#54a0ff','#ff9ff3','#48dbfb'];
const DIRECTIONS = ['up','down','left','right'];
const DIR_VEC = {up:{x:0,y:-1},down:{x:0,y:1},left:{x:-1,y:0},right:{x:1,y:0}};
const ACTION_COSTS = { charge: { mp: 0, st: 0 }, shoot: { mp: 3, st: 0 }, guard: { mp: 1, st: 0 }, reflect: { mp: 3, st: 3 } };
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
  constructor(players, mapSize) {
    this.players = players;
    this.mapSize = mapSize;
  }
  // 行動の解決（移動は含まない。移動は GameManager.applyMoves で1回だけ行う）
  // actions は GameManager.normalizeAction を通した全員分の行動
  resolve(turn, actions) {
    const result = { turn, actions: new Map(actions), bulletTrails: [], hits: [], clashes: [], guards: [], reflects: [], charges: [], mpChanges: new Map(), staminaChanges: new Map() };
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
        p.mp -= ACTION_COSTS.guard.mp; this.addChange(result.mpChanges, id, -ACTION_COSTS.guard.mp); result.guards.push(id);
      } else if (a?.type === 'reflect') {
        p.mp -= ACTION_COSTS.reflect.mp; p.stamina -= ACTION_COSTS.reflect.st;
        this.addChange(result.mpChanges, id, -ACTION_COSTS.reflect.mp); this.addChange(result.staminaChanges, id, -ACTION_COSTS.reflect.st);
        result.reflects.push(id);
      }
    }
  }
  resolveShooting(actions, result, turn) {
    const bullets = [];
    for (const [id, p] of this.players) {
      const a = actions.get(id);
      if (a?.type !== 'shoot') continue;
      p.mp -= ACTION_COSTS.shoot.mp; p.shotCount++;
      this.addChange(result.mpChanges, id, -ACTION_COSTS.shoot.mp);
      bullets.push({ bulletId: `${id}_t${turn}`, ownerId: id, pos: { ...p.pos }, prev: null, direction: a.direction, isReflected: false, path: [{ ...p.pos }] });
    }
    return bullets;
  }
  // 弾を1マスずつ進める。各ステップの判定順:
  // 1. 盤外  2. すれ違い（相殺）  3. プレイヤーのいないマスでの衝突（相殺）  4. プレイヤーのいるマス（命中/ガード/リフレクト）
  resolveBulletMovement(bullets, actions, result) {
    const same = (a, b) => a.x === b.x && a.y === b.y;
    const playerAt = (pos) => { for (const p of this.players.values()) if (same(p.pos, pos)) return p; return null; };
    const finish = (b, end) => result.bulletTrails.push({ bulletId: b.bulletId, ownerId: b.ownerId, path: b.path, isReflected: b.isReflected, end });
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
        const record = (kind, byReflection) => result.hits.push({ kind, targetId: p.id, shooterId: b.ownerId, byReflection, bulletId: b.bulletId, step });
        if (b.isReflected) {
          this.scoreHit(p, b); record('hit', true); finish(b, 'hit'); done.add(b);
        } else if (a?.type === 'guard') {
          record('blocked', false); finish(b, 'blocked'); done.add(b);
        } else if (a?.type === 'reflect') {
          record('reflect', false);
          b.direction = this.revDir(b.direction);
          b.isReflected = true;
          b.ownerId = p.id;
        } else {
          this.scoreHit(p, b); record('hit', false); finish(b, 'hit'); done.add(b);
        }
      }
      active = active.filter(b => !done.has(b));
    }
  }
  scoreHit(target, bullet) {
    target.hitCount++;
    const shooter = this.players.get(bullet.ownerId);
    if (shooter) shooter.score++;
  }
  resolveCharges(actions, result) {
    for (const [id, p] of this.players) {
      const a = actions.get(id);
      if (a && a.type !== 'charge') continue;
      p.mp = Math.min(p.mp + 3, 10);
      p.stamina = Math.min(p.stamina + 1, 10);
      this.addChange(result.mpChanges, id, 3);
      this.addChange(result.staminaChanges, id, 1);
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
      this.players.set(id, { id, name: def.name, isCPU: !!def.isCPU, pos: shuffled[i], mp: 3, stamina: 5, score: 0, isAlive: true, hitCount: 0, shotCount: 0 });
    });
  }
  // 移動を1回だけ適用する。実際に動いた人の移動先を返す。
  applyMoves(moves) {
    return new TurnResolver(this.players, this.mapSize).resolveAutoMoves(moves);
  }
  // 行動を解決する（移動はしない）。
  // 行動がない・MP/ST が足りない・射撃に方向がない場合はチャージにする
  normalizeAction(playerId, action) {
    const p = this.players.get(playerId);
    const cost = action && ACTION_COSTS[action.type];
    if (!p || !cost || p.mp < cost.mp || p.stamina < cost.st) return { type: 'charge' };
    if (action.type === 'shoot') return DIRECTIONS.includes(action.direction) ? { type: 'shoot', direction: action.direction } : { type: 'charge' };
    return { type: action.type };
  }
  resolveTurn(actions) {
    const normalized = new Map();
    for (const id of this.players.keys()) normalized.set(id, this.normalizeAction(id, actions.get(id)));
    const result = new TurnResolver(this.players, this.mapSize).resolve(this.currentTurn, normalized);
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
  getAlignedOpponents(playerId) {
    const me = this.players.get(playerId);
    const result = [];
    for (const dir of DIRECTIONS) {
      const v = DIR_VEC[dir];
      let best = null;
      for (const [id, p] of this.players) {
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
  // 端末を渡して選んでもらう必要があるか（一直線上に相手がいて、MP が 1 以上）
  needsChoice(playerId) {
    return this.players.get(playerId).mp >= 1 && this.getAlignedOpponents(playerId).length > 0;
  }
  // 2マス先が盤外なら1マスにする
  fitDist(pos, dir, dist) {
    const v = DIR_VEC[dir];
    const x = pos.x + v.x * dist, y = pos.y + v.y * dist;
    return (dist === 2 && (x < 0 || x >= this.mapSize || y < 0 || y >= this.mapSize)) ? 1 : dist;
  }

  computeAutoMoves() {
    // 全プレイヤー分の移動を一括で決める（3ターン周期：1,2はランダム、3は近づく）
    const moves = new Map();
    const rng = new SeededRandom((this.seed || '') + '_' + this.currentTurn + '_allmoves');
    const dirCounts = { up: 0, down: 0, left: 0, right: 0 };

    // 周期判定：this.currentTurn は 0 始まり。ユーザーの指定に合わせるため、
    // ターン番号 0,1 -> ランダム（1,2 回目）、ターン番号 2 -> 近づく（3回目）、その後繰り返し
    const phase = this.currentTurn % 3; // 0 or 1 => random, 2 => approach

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

      // phase === 2: 近づく（最も近い相手にマンハッタン距離を縮める方向を選ぶ）
      // 近い相手を見つける
      let bestTarget = null;
      let bestDist = Infinity;
      for (const [oid, op] of this.players) {
        if (oid === id) continue;
        if (!op.isAlive) continue; // 生存しているプレイヤーのみをターゲットにする
        const dist = Math.abs(op.pos.x - player.pos.x) + Math.abs(op.pos.y - player.pos.y);
        if (dist < bestDist) { bestDist = dist; bestTarget = op; }
      }

      if (!bestTarget) {
        // 対象がいない（単独）場合はランダム（1-2マス）
        const moveDist = rng.next() < 0.5 ? 1 : 2;
        const pick = rng.pick(validDirs);
        moves.set(id, { dir: pick, dist: this.fitDist(player.pos, pick, moveDist) }); dirCounts[pick]++; continue;
      }

      // 目標に近づく方向の候補を選出
      const approachDirs = [];
      if (bestTarget.pos.x > player.pos.x && validDirs.includes('right')) approachDirs.push('right');
      if (bestTarget.pos.x < player.pos.x && validDirs.includes('left')) approachDirs.push('left');
      if (bestTarget.pos.y > player.pos.y && validDirs.includes('down')) approachDirs.push('down');
      if (bestTarget.pos.y < player.pos.y && validDirs.includes('up')) approachDirs.push('up');

      // 優先候補が空ならランダム
      let pick = null;
      if (approachDirs.length > 0) {
        // 同方向への偏りを減らすため、dirCounts を考慮して最少のものを選ぶ
        approachDirs.sort((a, b) => dirCounts[a] - dirCounts[b]);
        const minCount = dirCounts[approachDirs[0]];
        const bests = approachDirs.filter(d => dirCounts[d] === minCount);
        pick = rng.pick(bests);
      } else {
        // 近づけない場合は、可能な方向の中からランダム
        pick = rng.pick(validDirs);
      }

      const moveDist = rng.next() < 0.5 ? 1 : 2;
      moves.set(id, { dir: pick, dist: this.fitDist(player.pos, pick, moveDist) });
      dirCounts[pick]++;
    }

    return moves;
  }

  getCPUAction(playerId, rng = new SeededRandom(Date.now() + playerId + this.currentTurn)) {
    const me = this.players.get(playerId);
    const aligned = this.getAlignedOpponents(playerId);
    if (aligned.length === 0 || me.mp === 0) return { type: 'charge' };
    const weights = { ...(CPU_WEIGHTS[this.cpuDifficulty] || CPU_WEIGHTS.normal) };
    // むずかしい: 一直線上の相手が誰も撃てない（MP 3 未満）なら守らない
    if (this.cpuDifficulty === 'hard' && !aligned.some(o => this.players.get(o.id).mp >= ACTION_COSTS.shoot.mp)) {
      weights.guard = 0;
      weights.reflect = 0;
    }
    const options = Object.keys(weights).filter(t => weights[t] > 0 && me.mp >= ACTION_COSTS[t].mp && me.stamina >= ACTION_COSTS[t].st);
    const total = options.reduce((sum, t) => sum + weights[t], 0);
    let r = rng.next() * total;
    let type = options[options.length - 1];
    for (const t of options) { r -= weights[t]; if (r < 0) { type = t; break; } }
    if (type === 'shoot') return { type, direction: rng.pick(aligned).dir };
    return { type };
  }
}

if (typeof module !== 'undefined' && module.exports) module.exports = { PLAYER_COLORS, DIRECTIONS, DIR_VEC, ACTION_COSTS, SeededRandom, TurnResolver, GameManager };
