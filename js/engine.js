const PLAYER_COLORS = ['#ff4757','#2ed573','#ffa502','#70a1ff','#ff6b81','#1dd1a1','#feca57','#54a0ff','#ff9ff3','#48dbfb'];
const DIRECTIONS = ['up','down','left','right'];
const DIR_VEC = {up:{x:0,y:-1},down:{x:0,y:1},left:{x:-1,y:0},right:{x:1,y:0}};
const ACTION_COSTS = { charge: { mp: 0, st: 0 }, shoot: { mp: 3, st: 0 }, guard: { mp: 1, st: 0 }, reflect: { mp: 3, st: 3 } };

// ==================== シード付き乱数 ====================
class SeededRandom {
  constructor(seed) {
    let h = 0;
    for (let i = 0; i < seed.length; i++) h = ((h << 5) - h) + seed.charCodeAt(i), h = h & h;
    this.seed = Math.abs(h) || 1;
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
  constructor(players, mapSize, seed) {
    this.rng = new SeededRandom(seed);
    this.players = players;
    this.mapSize = mapSize;
  }
  resolve(turn, autoMoves, actions) {
    const result = { turn, autoMoves: new Map(autoMoves), actions: new Map(actions), movements: new Map(), bulletTrails: [], hits: [], guards: [], reflects: [], charges: [], mpChanges: new Map(), staminaChanges: new Map() };
    this.resolveAutoMoves(autoMoves, result);
    this.resolveDefenses(actions, result);
    const bullets = this.resolveShooting(actions, result);
    this.resolveBulletMovement(bullets, result);
    this.resolveCharges(actions, result);
    return result;
  }
  resolveAutoMoves(autoMoves, result) {
    const planned = new Map(); // プレイヤーID -> 意図した移動先
    const currentPositions = new Map(); // プレイヤーID -> 現在位置
    for (const [id, p] of this.players) {
      currentPositions.set(id, { ...p.pos }); // 現在位置を保存
      const move = autoMoves.get(id);
      if (move) {
        const dir = typeof move === 'string' ? move : move.dir;
        const dist = typeof move === 'string' ? 1 : move.dist;
        const v = DIR_VEC[dir];
        const np = { x: p.pos.x + v.x * dist, y: p.pos.y + v.y * dist };
        if (this.inBounds(np)) {
          planned.set(id, np);
        } else {
          // 範囲外なら移動なし
          planned.set(id, { ...p.pos });
        }
      } else {
        // 移動指示がない場合も現在位置に留まる
        planned.set(id, { ...p.pos });
      }
    }

    // 衝突解決
    const finalPositions = new Map(); // プレイヤーID -> 最終的な位置
    const occupiedCells = new Set(); // 占有されたセルのキー (x,y)

    // プレイヤーIDの昇順で処理することで決定論的にする
    const sortedPlayerIds = Array.from(this.players.keys()).sort();

    for (const id of sortedPlayerIds) {
      const intendedPos = planned.get(id);
      const currentPos = currentPositions.get(id);
      const intendedPosKey = `${intendedPos.x},${intendedPos.y}`;

      if (!occupiedCells.has(intendedPosKey)) {
        // 意図した移動先が空いている場合
        finalPositions.set(id, intendedPos);
        occupiedCells.add(intendedPosKey);
        if (currentPos.x !== intendedPos.x || currentPos.y !== intendedPos.y) {
          result.movements.set(id, intendedPos);
        }
      } else {
        // 意図した移動先が既に占有されている場合、移動をキャンセルし現在位置に留まる
        finalPositions.set(id, currentPos);
        occupiedCells.add(`${currentPos.x},${currentPos.y}`); // 現在位置も占有済みとしてマーク
      }
    }

    // プレイヤーの位置を更新
    for (const [id, pos] of finalPositions) {
      this.players.get(id).pos = pos;
    }
  }
  resolveDefenses(actions, result) {
    for (const [id, p] of this.players) {
      const a = actions.get(id);
      if (a?.type === 'guard' && p.mp >= 1) { p.mp -= 1; result.mpChanges.set(id, -1); result.guards.push(id); }
      else if (a?.type === 'reflect' && p.mp >= 3 && p.stamina >= 3) { p.mp -= 3; p.stamina -= 3; result.mpChanges.set(id, -3); result.staminaChanges.set(id, -3); result.reflects.push(id); }
    }
  }
  resolveShooting(actions, result) {
    const bullets = [];
    for (const [id, p] of this.players) {
      const a = actions.get(id);
      if (a?.type === 'shoot' && a.direction && p.mp >= 3) {
        p.mp -= 3; p.shotCount++;
        result.mpChanges.set(id, (result.mpChanges.get(id) || 0) - 3);
        bullets.push({ ownerId: id, pos: { ...p.pos }, direction: a.direction, isReflected: false, originalShooterId: id, bulletId: Math.random().toString(36).substring(2, 10) }); // bulletIdを追加
      }
    }
    return bullets;
  }
  resolveBulletMovement(bullets, result) {
    const active = [...bullets];
    const states = new Map();
    for (const b of active) states.set(b.bulletId, [{ ...b.pos }]); // bulletIdで管理
    while (active.length > 0) {
      for (const b of active) {
        const v = DIR_VEC[b.direction];
        b.pos = { x: b.pos.x + v.x, y: b.pos.y + v.y };
        states.get(b.bulletId).push({ ...b.pos });
      }
      this.resolveBulletCollisions(active);
      this.resolvePlayerHits(active, result);
      for (let i = active.length - 1; i >= 0; i--) {
        if (this.outOfBounds(active[i].pos)) {
          const trail = states.get(active[i].bulletId); trail.pop();
          result.bulletTrails.push({ ownerId: active[i].ownerId, path: trail, isReflected: active[i].isReflected, cancelled: false, bulletId: active[i].bulletId }); // bulletIdをtrailにも追加
          active.splice(i, 1);
        }
      }
    }
  }
  resolveBulletCollisions(bullets) {
    const posToB = new Map();
    for (const b of bullets) {
      const k = `${b.pos.x},${b.pos.y}`;
      if (!posToB.has(k)) posToB.set(k, []);
      posToB.get(k).push(b);
    }
    for (const [k, colliding] of posToB) {
      if (colliding.length >= 2) {
        for (const b of colliding) { const idx = bullets.indexOf(b); if (idx >= 0) bullets.splice(idx, 1); }
      }
    }
  }
  resolvePlayerHits(bullets, result) {
    const toRemove = [];
    for (const [id, p] of this.players) {
      if (!p.isAlive) continue;
      const hitBullets = bullets.filter(b => b.pos.x === p.pos.x && b.pos.y === p.pos.y && (b.ownerId !== id || b.isReflected));
      for (const b of hitBullets) {
        const a = result.actions.get(id); // プレイヤーのアクションを取得

        if (b.isReflected) {
          // 反射された弾は常に命中し、ガードやリフレクトはできない
          p.hitCount++;
          const s = this.players.get(b.ownerId);
          if (s) s.score++;
          result.hits.push({ targetId: id, shooterId: b.ownerId, isReflected: true, reflectedBy: b.reflectedBy, blocked: false, bulletId: b.bulletId });
          toRemove.push(b);
        } else if (a?.type === 'guard') {
          // ガードアクションの場合 (非反射弾のみ)
          result.hits.push({ targetId: id, shooterId: b.ownerId, isReflected: false, blocked: true, bulletId: b.bulletId });
          toRemove.push(b);
        } else if (a?.type === 'reflect' && b.originalShooterId !== id && !b.isReflected) {
          // リフレクトアクションの場合 (非反射弾のみ、かつ元の射手ではない)
          b.direction = this.revDir(b.direction);
          b.isReflected = true; // 反射済みとしてマーク
          b.reflectedBy = id;
          b.ownerId = id; // 反射したプレイヤーが新しい所有者になる
          result.hits.push({ targetId: id, shooterId: b.originalShooterId, isReflected: true, reflectedBy: id, blocked: false, bulletId: b.bulletId });
        } else {
          // それ以外の場合（通常の命中）
          p.hitCount++;
          const s = this.players.get(b.ownerId);
          if (s) s.score++;
          result.hits.push({ targetId: id, shooterId: b.ownerId, isReflected: false, reflectedBy: b.reflectedBy, blocked: false, bulletId: b.bulletId });
          toRemove.push(b);
        }
      }
    }
    for (const b of toRemove) { const idx = bullets.indexOf(b); if (idx >= 0) bullets.splice(idx, 1); }
  }
  resolveCharges(actions, result) {
    for (const [id, p] of this.players) {
      const a = actions.get(id);
      if (!a || a.type === 'charge') {
        p.mp = Math.min(p.mp + 3, 10);
        p.stamina = Math.min(p.stamina + 1, 10);
        result.mpChanges.set(id, (result.mpChanges.get(id) || 0) + 3);
        result.staminaChanges.set(id, (result.staminaChanges.get(id) || 0) + 1);
        result.charges.push(id); // チャージしたプレイヤーを記録
      }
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
    this.isPlaying = false;
    this.turnResults = [];
    this.humanPlayers = new Set();
    this.localPlayerId = 'p0';
    this.cpuDifficulty = 'normal';
    this.isP2P = false;
    this.isHost = false;
    this.p2p = null;
    this.turnTime = 10;
    this.roomData = null;
    this.seed = null;
    this.lastAlignedTarget = new Map();
  }
  setupGame(playerNames, mapSize, diff = 'normal', humanIds = ['p0'], p2p = null, turnTime = 10) {
    this.mapSize = mapSize;
    this.players.clear();
    this.currentTurn = 0;
    this.turnResults = [];
    this.cpuDifficulty = diff;
    this.humanPlayers = new Set(humanIds);
    this.localPlayerId = humanIds[0];
    this.p2p = p2p;
    this.isP2P = !!p2p;
    this.isHost = p2p ? p2p.isHost : false;
    this.turnTime = turnTime;
    // シードをホストが生成してゲーム全体で共有する
    this.seed = Date.now().toString();
    this.lastAlignedTarget = new Map();
    const positions = [];
    for (let y = 0; y < mapSize; y++) for (let x = 0; x < mapSize; x++) positions.push({ x, y });
    const rng = new SeededRandom(Date.now().toString());
    const shuffled = rng.shuffle(positions);
    for (let i = 0; i < playerNames.length; i++) {
      const id = `p${i}`;
      this.players.set(id, { id, name: playerNames[i], pos: shuffled[i], mp: 3, stamina: 5, score: 0, isAlive: true, hitCount: 0, shotCount: 0 });
    }
  }
  resolveTurn(autoMoves, actions, seed) {
    const resolver = new TurnResolver(this.players, this.mapSize, seed);
    const result = resolver.resolve(this.currentTurn, autoMoves, actions);
    this.currentTurn++;
    this.turnResults.push(result); // 結果を保存
    return result;
  }
  getRankings() { return Array.from(this.players.values()).sort((a, b) => b.score - a.score); }
  getAutoMove(playerId) {
    // 互換性用の簡易実装（推奨は computeAutoMoves を使用）
    const rng = new SeededRandom((this.seed || '') + '_' + this.currentTurn + '_' + playerId + '_move');
    const player = this.players.get(playerId);
    if (!player) return { dir: rng.pick(DIRECTIONS), dist: 1 };
    const valid = DIRECTIONS.filter(dir => {
      const v = DIR_VEC[dir];
      const np = { x: player.pos.x + v.x, y: player.pos.y + v.y };
      return np.x >= 0 && np.x < this.mapSize && np.y >= 0 && np.y < this.mapSize;
    });
    const dir = valid.length ? rng.pick(valid) : rng.pick(DIRECTIONS);
    const dist = rng.next() < 0.5 ? 1 : 2;
    return { dir, dist };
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
        const np2 = { x: player.pos.x + v.x * 2, y: player.pos.y + v.y * 2 };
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
        moves.set(id, { dir: pick, dist: moveDist });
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
        moves.set(id, { dir: pick, dist: moveDist }); dirCounts[pick]++; continue;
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
      moves.set(id, { dir: pick, dist: moveDist });
      dirCounts[pick]++;
    }

    return moves;
  }

  updateLastAlignedTargets() {
    // 現在のプレイヤー位置から、各プレイヤーがどの相手と一直線になっているかを記録
    for (const [id, player] of this.players) {
      let best = null;
      let bestDist = Infinity;
      for (const [oid, op] of this.players) {
        if (oid === id) continue;
        if (!op.isAlive) continue; // 生存しているプレイヤーのみをターゲットにする
        if (op.pos.x === player.pos.x || op.pos.y === player.pos.y) {
          const dist = Math.abs(op.pos.x - player.pos.x) + Math.abs(op.pos.y - player.pos.y);
          if (dist < bestDist) { bestDist = dist; best = oid; }
        }
      }
      if (best) this.lastAlignedTarget.set(id, best);
      else this.lastAlignedTarget.delete(id);
    }
  }
  getCPUAction(playerId) {
    const player = this.players.get(playerId);
    const rng = new SeededRandom(Date.now().toString() + playerId + this.currentTurn);
    const dirs = [...DIRECTIONS];
    const weights = { easy: { charge: 0.35, shoot: 0.2, guard: 0.25, reflect: 0.2 }, normal: { charge: 0.2, shoot: 0.35, guard: 0.25, reflect: 0.2 }, hard: { charge: 0.1, shoot: 0.45, guard: 0.2, reflect: 0.25 } };
    const w = weights[this.cpuDifficulty] || weights.normal;
    const enemies = [];
    for (const [id, p] of this.players) {
      if (id !== playerId && p.isAlive) { // 生存しているプレイヤーのみをターゲットにする
        const dist = Math.abs(p.pos.x - player.pos.x) + Math.abs(p.pos.y - player.pos.y);
        enemies.push({ id, pos: p.pos, dist, dir: this.getDirTo(player.pos, p.pos) });
      }
    }
    enemies.sort((a, b) => a.dist - b.dist);
    const nearest = enemies[0];
    const choices = [];
    if (player.mp < 3 || rng.next() < w.charge) choices.push({ type: 'charge' });
    if (player.mp >= 3) {
      const shootDir = nearest && rng.next() < 0.7 ? nearest.dir : rng.pick(dirs);
      choices.push({ type: 'shoot', direction: shootDir });
    }
    if (player.mp >= 1 && rng.next() < w.guard) choices.push({ type: 'guard' });
    if (player.mp >= 3 && player.stamina >= 3 && rng.next() < w.reflect) choices.push({ type: 'reflect' });
    return rng.pick(choices);
  }
  getDirTo(from, to) {
    const dx = to.x - from.x, dy = to.y - from.y;
    return Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'right' : 'left') : (dy > 0 ? 'down' : 'up');
  }
}

if (typeof module !== 'undefined' && module.exports) module.exports = { PLAYER_COLORS, DIRECTIONS, DIR_VEC, ACTION_COSTS, SeededRandom, TurnResolver, GameManager };
