const PLAYER_COLORS = ['#ff4757','#2ed573','#ffa502','#70a1ff','#ff6b81','#1dd1a1','#feca57','#54a0ff','#ff9ff3','#48dbfb'];
const DIRECTIONS = ['up','down','left','right'];
const DIR_VEC = {up:{x:0,y:-1},down:{x:0,y:1},left:{x:-1,y:0},right:{x:1,y:0}};
// 数字は「たま」だけ。ためる +1（上限 MAX_AMMO）、うつ 1こ、つらぬく 2こ、まもる 0こ（続けて使えるのは MAX_GUARD_STREAK ターンまで）、
// はねかえす 2こ。⭐（ほしあつめ）は だれとも ならんでいない ターンだけ（CALM_STAR）
// つらぬく（2026-12-23 ユーザーの希望）：まもるを わって 当たる。はねかえすには ふつうの弾と同じく はね返され、弾どうしは 相殺
const MAX_AMMO = 3;
const START_AMMO = 1;
const ACTION_COSTS = { charge: 0, shoot: 1, pierce: 2, guard: 0, reflect: 2, star: 1 };
// だれとも ならんでいない ターンに、たま 1こを かえて もらえる ⭐（2026-12-23 盤に おちている ⭐ の かわり。
// ユーザーの指摘「ステージ上に落ちている星だと どうにもならない運要素が出てしまう」）。
// ただで もらえると「いつも ⭐」が いちばん強かったので、たま 1こと こうかん（ためる たま+1 と どちらか えらぶ）
const CALM_STAR = 1;
// 1い（ターンの はじめ。全員 同点なら なし）に、1いでない人が 当てると もらえる ⭐（2026-12-23 ゲームバランス。
// 2人の 同点が 3割 → 2割弱、ラストスパート前の 1いの 勝ち 65% → 57%）
const BOUNTY_POINTS = 1;
// 最後のこのターン数は ラストスパート（2ターンとも 全員が だれかと 向かい合う）
const LAST_SPURT_TURNS = 2;
// ラストスパートの わざ パワーアップ（2026-12-20 ユーザーの希望「それぞれの選択肢が強化されるように」）
// ためる たま+2 / うつ・つらぬく・はねかえす 当てたら ⭐3 / まもる ふせいだら たま+1
// （2026-12-23 ふせいだら ⭐+1・はねかえす たま1こ を やめた。1位が まもるだけで 逃げきれたため）
const SPURT_BONUS = { chargeGain: 2, hitPoints: 3, guardAmmo: 1 };
// まもるを続けて使える最大ターン数（3ターン目は使えない）
const MAX_GUARD_STREAK = 2;
// 次のターンに向かい合う（誰かと一直線に並ぶ）確率。ひとりひとり、自分が「何ターン続けて向かい合ったか」が添字
// 0=はじめ・何も起きなかった直後は必ず、1回目の後 70%、2回目の後 45%、3回目の後 20%、4回続いたら 0%（範囲外も 0%）
// （2026-12-20 ユーザーの希望「向かい合う確率を少し高めて」で 50・25・10% から上げた）
// ただし、さいごのターンは続いた回数に関係なく、全員が誰かと並ぶ（GameManager.forceAllInLine）
const SHOWDOWN_CHANCE = [1, 0.7, 0.45, 0.2, 0];
// 向かい合う／向かい合わない移動になるまで、移動を選び直す回数の上限
const SHOWDOWN_TRIES = 12;
// 選んだ移動を 1人ずつ変えて よくする回数の上限（GameManager.polishPlan）
const POLISH_PASSES = 3;

// ==================== ギミック（設定で オン・オフ。2026-12-20 ユーザーの希望。中身は Claude の おすすめ） ====================
// ふやすときは ここに 1つ足し、GameManager に そのしくみを書く（設定画面は この一覧から作る）
const GIMMICKS = [
  { key: 'bigStar', emoji: '🌟', name: 'でか⭐', desc: 'あてて うばいあう。さいごに もっていたら ⭐+3' },
  { key: 'ammoBox', emoji: '📦', name: 'たまボックス', desc: 'とおると たまが +2' },
  { key: 'happening', emoji: '🎲', name: 'ハプニング', desc: '3ターンごとに ルーレットで なにかが おこる' },
];
// ハプニングの ルーレットに 出るもの
const HAPPENINGS = [
  { key: 'double', emoji: '✨', name: 'ほし 2ばい', desc: 'この ターンは ⭐が 2ばい！' },
  { key: 'fullAmmo', emoji: '🔋', name: 'たま まんたん', desc: 'みんなの たまが 3こに！' },
  { key: 'shuffle', emoji: '🔀', name: 'せきがえ', desc: 'みんなの ばしょが いれかわる！' },
  { key: 'comeback', emoji: '🙌', name: 'ぎゃくてん チャンス', desc: 'いちばん ⭐が すくない人に ⭐+2！' },
];
const BIG_STAR_POINTS = 3;   // でか⭐ を さいごに もっていた人の ⭐
const BOX_AMMO = 2;          // たまボックスで ふえる たま
const HAPPENING_EVERY = 3;   // ハプニングは このターンごと（さいごのターンは のぞく）
const COMEBACK_POINTS = 2;   // ぎゃくてん チャンスの ⭐
// ボーナス⭐発表の賞（同点は全員、数が0の賞は出さない）。どれも ⭐+1
const BONUS_AWARDS = [
  { key: 'shots', stat: 'shotCount', emoji: '🔫', title: 'うちまくり賞', desc: 'いちばん たくさん うった' },
  { key: 'blocks', stat: 'blockCount', emoji: '🛡️', title: 'まもり名人賞', desc: 'いちばん たくさん たまを ふせいだ' },
  { key: 'hits', stat: 'hitCount', emoji: '😵', title: 'ドンマイ賞', desc: 'いちばん たくさん あてられた' },
];
// CPU の よみ（2026-12-23）：むきあった 相手との 1ターンの 読みあいを 解いて、まぜかたを きめる。
// たまの ねうち（もっている数ごと。はじめの 1こが いちばん だいじ）。ラストスパート 1ターン目は ×1.5、さいごは 0。
// 8ターンの 試合を まわして えらんだ（これより 高いと ためてばかりで せめつづける人に 負け、低いと 読まれやすい）
const CPU_AMMO_VALUE = [0, 0.5, 0.8, 1.0];
const CPU_SPURT_AMMO_SCALE = 1.5;
// よわい・ふつうは、ときどき えらびかたを まぜる（この わりあいで、使える手から てきとうに）
const CPU_NOISE = { easy: 0.5, normal: 0.2, hard: 0 };
// まぜかたを 解く くりかえしの 回数
const CPU_SOLVE_STEPS = 300;
const CPU_ACTIONS = ['charge', 'shoot', 'pierce', 'guard', 'reflect'];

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
  // multiplier: ⭐ の 倍率（ハプニング「ほし 2ばい」で 2）。spurt: ラストスパートのターン（わざが パワーアップする）
  // leaders: ターンの はじめの 1い（当てると ⭐ +BOUNTY_POINTS）
  constructor(players, mapSize, multiplier = 1, spurt = false, leaders = []) {
    this.players = players;
    this.mapSize = mapSize;
    this.multiplier = multiplier;
    this.spurt = spurt;
    this.leaders = new Set(leaders);
  }
  // 行動の解決（移動は含まない。移動は GameManager.applyMoves で1回だけ行う）
  // actions は GameManager.normalizeAction を通した全員分の行動
  resolve(turn, actions) {
    const result = { turn, multiplier: this.multiplier, spurt: this.spurt, leaders: [...this.leaders], actions: new Map(actions), bulletTrails: [], hits: [], clashes: [], guards: [], reflects: [], charges: [], stars: [], ammoChanges: new Map() };
    this.resolveDefenses(actions, result);
    const bullets = this.resolveShooting(actions, result, turn);
    this.resolveBulletMovement(bullets, actions, result);
    this.resolveCharges(actions, result);
    this.resolveStars(actions, result);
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
        p.ammo -= ACTION_COSTS.reflect;
        this.addChange(result.ammoChanges, id, -ACTION_COSTS.reflect);
        result.reflects.push(id);
      }
    }
  }
  resolveShooting(actions, result, turn) {
    const bullets = [];
    for (const [id, p] of this.players) {
      const a = actions.get(id);
      if (a?.type !== 'shoot' && a?.type !== 'pierce') continue;
      const cost = ACTION_COSTS[a.type];
      p.ammo -= cost; p.shotCount++;
      this.addChange(result.ammoChanges, id, -cost);
      bullets.push({ bulletId: `${id}_t${turn}`, ownerId: id, firedBy: id, pos: { ...p.pos }, prev: null, direction: a.direction, isReflected: false, pierce: a.type === 'pierce', path: [{ ...p.pos }] });
    }
    return bullets;
  }
  // 弾を1マスずつ進める。各ステップの判定順:
  // 1. 盤外  2. すれ違い（相殺）  3. プレイヤーのいないマスでの衝突（相殺）  4. プレイヤーのいるマス（命中/ガード/リフレクト）
  resolveBulletMovement(bullets, actions, result) {
    const same = (a, b) => a.x === b.x && a.y === b.y;
    const playerAt = (pos) => { for (const p of this.players.values()) if (same(p.pos, pos)) return p; return null; };
    // ownerId ははね返した人に変わる。firedBy は最初にうった人のまま（弾の色に使う）。pierce は つらぬく の弾
    const finish = (b, end) => result.bulletTrails.push({ bulletId: b.bulletId, ownerId: b.ownerId, firedBy: b.firedBy, path: b.path, isReflected: b.isReflected, pierce: b.pierce, end });
    let active = [...bullets];
    let step = 0;
    // つらぬく で わられた まもる（その ターンは もう なにも ふせがない）
    const broken = new Set();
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
      // 同じ ステップに 着いた 弾は つらぬく から（さきに まもるを わるので、いっしょに 着いた 弾も 当たる）
      for (const b of [...active].sort((x, y) => y.pierce - x.pierce)) {
        if (done.has(b)) continue;
        const p = playerAt(b.pos);
        if (!p || (b.ownerId === p.id && !b.isReflected)) continue;
        const a = actions.get(p.id);
        const record = (kind, byReflection, extra) => result.hits.push({ kind, targetId: p.id, shooterId: b.ownerId, byReflection, bulletId: b.bulletId, step, pierce: b.pierce, ...extra });
        if (b.isReflected) {
          record('hit', true, this.scoreHit(p, b)); finish(b, 'hit'); done.add(b);
        } else if (a?.type === 'guard' && !broken.has(p.id) && b.pierce) {
          // つらぬく は まもるを わって 当たる
          broken.add(p.id);
          record('hit', false, { ...this.scoreHit(p, b), brokeGuard: true }); finish(b, 'hit'); done.add(b);
        } else if (a?.type === 'guard' && !broken.has(p.id)) {
          p.blockCount++;
          // ラストスパートは ふせいだ人の たまが ふえる（いっぱいなら ふえない）
          const gain = this.spurt ? Math.min(SPURT_BONUS.guardAmmo, MAX_AMMO - p.ammo) : 0;
          if (gain > 0) { p.ammo += gain; this.addChange(result.ammoChanges, p.id, gain); }
          record('blocked', false, { points: 0, gain }); finish(b, 'blocked'); done.add(b);
        } else if (a?.type === 'reflect') {
          p.blockCount++;
          record('reflect', false);
          b.direction = this.revDir(b.direction);
          b.isReflected = true;
          b.ownerId = p.id;
        } else {
          record('hit', false, this.scoreHit(p, b)); finish(b, 'hit'); done.add(b);
        }
      }
      active = active.filter(b => !done.has(b));
    }
  }
  // 当てた人（はね返した弾ならはね返した人）に ⭐ を入れる。{ points: 入れた数, bounty: そのうち 1いに 当てた ぶん } を返す。
  // 1（ラストスパートは SPURT_BONUS.hitPoints）、1いに 当てたら +BOUNTY_POINTS。ぜんぶ × multiplier
  scoreHit(target, bullet) {
    target.hitCount++;
    const bounty = this.leaders.has(target.id) && !this.leaders.has(bullet.ownerId) ? BOUNTY_POINTS * this.multiplier : 0;
    const points = (this.spurt ? SPURT_BONUS.hitPoints : 1) * this.multiplier + bounty;
    const shooter = this.players.get(bullet.ownerId);
    if (shooter) { shooter.score += points; shooter.landedCount++; }
    return { points, bounty };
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
  // だれとも ならんでいない人の ⭐（たま 1こと こうかん）
  resolveStars(actions, result) {
    for (const [id, p] of this.players) {
      if (actions.get(id)?.type !== 'star') continue;
      const points = CALM_STAR * this.multiplier;
      p.ammo -= ACTION_COSTS.star;
      this.addChange(result.ammoChanges, id, -ACTION_COSTS.star);
      p.score += points;
      p.gatherCount = (p.gatherCount || 0) + 1;
      result.stars.push({ id, points });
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
    this.boxes = [];
    this.gimmicks = GameManager.gimmicksFrom();
    this.pairCounts = new Map();
    this.lastHappening = null;
    this.bigStarHolder = null; // でか⭐ を もっている人（ギミック「でか⭐」）
    this.doubleTurn = null;    // ハプニング「ほし 2ばい」の ターン
  }
  // 設定の ギミック（{ bigStar: true, … }）を、ぜんぶの key がそろった形に（書いていないものは オフ）
  static gimmicksFrom(on = {}) {
    return Object.fromEntries(GIMMICKS.map(x => [x.key, !!(on && on[x.key])]));
  }
  // playerDefs: [{ name, isCPU }]、options: { difficulty, maxTurns, seed, gimmicks }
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
        hitCount: 0, shotCount: 0, landedCount: 0, blockCount: 0, gatherCount: 0, guardStreak: 0, faceCount: 0, faceStreak: 0,
      });
    });
    this.gimmicks = GameManager.gimmicksFrom(options.gimmicks);
    this.pairCounts = new Map();
    this.lastHappening = null;
    this.bigStarHolder = null;
    this.doubleTurn = null;
    this.boxes = [];
    this.placeBoxes(new SeededRandom(this.seed + '_boxes'));
  }
  // たまボックスの数（ギミック「たまボックス」がオンのとき）。1こ だと 1試合に 0.4〜0.7回しか ひろわれないので 2こ
  static boxCountFor() { return 2; }
  // 駒・たまボックス・exclude の どれもない マス（左上から順）
  freeCells(exclude = []) {
    const taken = new Set([...this.players.values()].map(p => `${p.pos.x},${p.pos.y}`));
    for (const c of [...exclude, ...this.boxes]) taken.add(`${c.x},${c.y}`);
    const free = [];
    for (let y = 0; y < this.mapSize; y++) for (let x = 0; x < this.mapSize; x++) if (!taken.has(`${x},${y}`)) free.push({ x, y });
    return free;
  }
  // たまボックスが足りない分を置く（ギミック「たまボックス」がオンのときだけ）。置いたマスを返す。
  placeBoxes(rng, exclude = []) {
    if (!this.gimmicks.ammoBox) return [];
    const want = GameManager.boxCountFor(this.mapSize) - this.boxes.length;
    if (want <= 0) return [];
    const spawned = rng.shuffle(this.freeCells(exclude)).slice(0, want);
    this.boxes.push(...spawned);
    return spawned;
  }
  // 移動で通ったマス・止まったマスの たまボックスを拾う（同じものを複数人が通ったら席順で先の人）。
  // たま +BOX_AMMO（3こまで）。たまが いっぱいの人は ひろわない。
  // 動かなかった人（せきがえで 乗った人も）は、いまいる マスの たまボックスを ひろう。
  // そのあと たまボックスを補充する。prev は移動前の位置。
  collectBoxes(prev) {
    const boxPickups = [];
    for (const [id, p] of this.players) {
      const from = prev.get(id);
      if (!from) continue;
      const dx = Math.sign(p.pos.x - from.x), dy = Math.sign(p.pos.y - from.y);
      const steps = Math.abs(p.pos.x - from.x) + Math.abs(p.pos.y - from.y);
      const cells = [];
      for (let i = 1; i <= steps; i++) cells.push({ x: from.x + dx * i, y: from.y + dy * i });
      if (!steps) cells.push({ x: p.pos.x, y: p.pos.y });
      for (const c of cells) {
        const b = this.boxes.findIndex(bx => bx.x === c.x && bx.y === c.y);
        if (b >= 0 && p.ammo < MAX_AMMO) {
          this.boxes.splice(b, 1);
          const gain = Math.min(BOX_AMMO, MAX_AMMO - p.ammo);
          p.ammo += gain;
          boxPickups.push({ id, pos: { ...c }, gain });
        }
      }
    }
    // 拾ったマスにすぐ新しいものが出ると、拾っていないように見えるので避ける
    const boxSpawned = this.placeBoxes(new SeededRandom(`${this.seed}_${this.currentTurn}_boxes`), boxPickups.map(k => k.pos));
    return { boxPickups, boxSpawned };
  }
  // ==================== ハプニング（ギミック） ====================
  // ハプニングが起きるターンか（HAPPENING_EVERY ターンごと。さいごのターンは のぞく）
  isHappeningTurn() {
    return this.gimmicks.happening && (this.currentTurn + 1) % HAPPENING_EVERY === 0 && !this.isFinalTurn();
  }
  // ルーレットの結果（シードとターンで決まる）。前と同じものは なるべく出さない。
  // みんな同じ ⭐ なら ぎゃくてん、みんな たまが いっぱいなら たま まんたん は出さない
  rollHappening() {
    const ps = [...this.players.values()];
    const scores = ps.map(p => p.score);
    let pool = HAPPENINGS.filter(h => {
      if (h.key === 'comeback') return Math.min(...scores) < Math.max(...scores);
      if (h.key === 'fullAmmo') return ps.some(p => p.ammo < MAX_AMMO);
      return true;
    });
    if (pool.length > 1) pool = pool.filter(h => h.key !== this.lastHappening) ;
    return new SeededRandom(`${this.seed}_${this.currentTurn}_happening`).pick(pool);
  }
  // ハプニングを起こす。演出用に なにが変わったかを返す
  applyHappening(key) {
    this.lastHappening = key;
    const rng = new SeededRandom(`${this.seed}_${this.currentTurn}_${key}`);
    if (key === 'double') { this.doubleTurn = this.currentTurn; return { key, multiplier: 2 }; }
    if (key === 'fullAmmo') {
      const gains = new Map();
      for (const [id, p] of this.players) { gains.set(id, MAX_AMMO - p.ammo); p.ammo = MAX_AMMO; }
      return { key, gains };
    }
    if (key === 'shuffle') {
      // まぜた順に 1つずつ となりの人の マスへ（1つの輪なので、同じマスに のこる人はいない）
      const order = rng.shuffle([...this.players.keys()]);
      const from = new Map([...this.players].map(([id, p]) => [id, { ...p.pos }]));
      const to = new Map(order.map((id, i) => [id, { ...from.get(order[(i + 1) % order.length]) }]));
      for (const [id, pos] of to) this.players.get(id).pos = pos;
      return { key, from, to };
    }
    if (key === 'comeback') {
      const low = Math.min(...[...this.players.values()].map(p => p.score));
      const winners = [...this.players.values()].filter(p => p.score === low).map(p => p.id);
      for (const id of winners) this.players.get(id).score += COMEBACK_POINTS;
      return { key, winners, points: COMEBACK_POINTS };
    }
    return { key };
  }
  // ボーナス⭐発表の賞と、もらう人。points は もらう ⭐ の数。
  // ギミック「でか⭐」がオンなら、さいごに でか⭐ を もっている人の 賞（⭐+BIG_STAR_POINTS）を さいごに
  getBonusAwards() {
    const ps = [...this.players.values()];
    const awards = [];
    for (const d of BONUS_AWARDS) {
      const value = Math.max(0, ...ps.map(p => p[d.stat]));
      if (value === 0) continue;
      awards.push({ key: d.key, emoji: d.emoji, title: d.title, desc: d.desc, value, points: 1, winners: ps.filter(p => p[d.stat] === value).map(p => p.id) });
    }
    if (this.gimmicks.bigStar && this.players.has(this.bigStarHolder)) {
      awards.push({ key: 'bigStar', emoji: '🌟', title: 'でか⭐', desc: 'さいごに でか⭐を もっていた', value: BIG_STAR_POINTS, points: BIG_STAR_POINTS, winners: [this.bigStarHolder] });
    }
    return awards;
  }
  // 賞ごとに、もらう人へ ⭐（points）。賞の一覧を返す（試合の最後に1回だけ呼ぶ）
  applyBonusAwards() {
    const awards = this.getBonusAwards();
    for (const a of awards) for (const id of a.winners) this.players.get(id).score += a.points;
    return awards;
  }
  // 移動を1回だけ適用する。実際に動いた人の移動先を返す。
  applyMoves(moves) {
    const moved = new TurnResolver(this.players, this.mapSize).resolveAutoMoves(moves);
    // ひとりひとりが 向かい合ったターンの数（全員が同じくらいに）と 何ターン続いたか（次に向かい合う確率）、
    // 向かい合った組の回数（いろいろな人と戦うように）。どれも computeAutoMoves が使う
    for (const p of this.players.values()) {
      const inLine = this.getAlignedOpponents(p.id).length > 0;
      p.faceStreak = inLine ? (p.faceStreak || 0) + 1 : 0;
      if (inLine) p.faceCount = (p.faceCount || 0) + 1;
    }
    for (const [a, b] of this.getShowdownPairs()) this.pairCounts.set(`${a}|${b}`, this.pairCount(a, b) + 1);
    return moved;
  }
  // a と b が 向かい合った（たがいに いちばん近い相手として並んだ）ターンの数
  pairCount(a, b) {
    return this.pairCounts.get([a, b].sort().join('|')) || 0;
  }
  // 人数に合わせた盤の大きさ（開始画面の「おまかせ」）
  static mapSizeFor(playerCount) {
    return playerCount <= 2 ? 5 : playerCount <= 4 ? 6 : 7;
  }
  // その行動を今使えるか。使えないときは理由（'ammo' たまが足りない / 'tired' まもるを MAX_GUARD_STREAK ターン続けて使った /
  // 'aligned' ⭐（ほしあつめ）は だれとも ならんでいない ターンだけ）
  canUse(playerId, type) {
    const p = this.players.get(playerId);
    if (!p || !(type in ACTION_COSTS)) return { ok: false, reason: null };
    if (p.ammo < this.costOf(type)) return { ok: false, reason: 'ammo' };
    if (type === 'guard' && p.guardStreak >= MAX_GUARD_STREAK) return { ok: false, reason: 'tired' };
    if (type === 'star' && this.getAlignedOpponents(playerId).length > 0) return { ok: false, reason: 'aligned' };
    return { ok: true, reason: null };
  }
  // あと何ターン続けて まもるを使えるか（MAX_GUARD_STREAK から、続けて まもった数を ひく）
  guardsLeft(playerId) {
    const p = this.players.get(playerId);
    return p ? Math.max(0, MAX_GUARD_STREAK - (p.guardStreak || 0)) : 0;
  }
  // 今のターンで その行動に使う たまの数（2026-12-23 から ラストスパートも おなじ）
  costOf(type) {
    return ACTION_COSTS[type];
  }
  // ラストスパート（最後の LAST_SPURT_TURNS ターン。全員が向かい合い、わざが パワーアップ）
  isLastSpurt() { return this.currentTurn >= this.maxTurns - LAST_SPURT_TURNS; }
  // さいごのターン
  isFinalTurn() { return this.currentTurn === this.maxTurns - 1; }
  // このターンの ⭐ の 倍率（ハプニング「ほし 2ばい」の ターンは 2）
  pointMultiplier() { return this.doubleTurn !== null && this.doubleTurn === this.currentTurn ? 2 : 1; }
  // 行動を解決する（移動はしない）。
  // 行動がない・使えない・うつ（つらぬく）のに方向がない場合はためるにする。
  // だれとも ならんでいなくて たまが いっぱいの人の ためるは ⭐（ほしあつめ）にする
  normalizeAction(playerId, action) {
    const p = this.players.get(playerId);
    const calmFull = p && p.ammo >= MAX_AMMO && this.getAlignedOpponents(playerId).length === 0;
    if (!action || !this.canUse(playerId, action.type).ok) return { type: calmFull ? 'star' : 'charge' };
    if (action.type === 'shoot' || action.type === 'pierce') return DIRECTIONS.includes(action.direction) ? { type: action.type, direction: action.direction } : { type: 'charge' };
    if (action.type === 'charge' && calmFull) return { type: 'star' };
    return { type: action.type };
  }
  resolveTurn(actions) {
    const normalized = new Map();
    for (const id of this.players.keys()) normalized.set(id, this.normalizeAction(id, actions.get(id)));
    const result = new TurnResolver(this.players, this.mapSize, this.pointMultiplier(), this.isLastSpurt(), this.leaders()).resolve(this.currentTurn, normalized);
    for (const [id, p] of this.players) p.guardStreak = normalized.get(id).type === 'guard' ? p.guardStreak + 1 : 0;
    result.bigStarMove = this.passBigStar(result.hits);
    this.currentTurn++;
    this.turnResults.push(result);
    return result;
  }
  // でか⭐（ギミック）：ターンの はじめに もっていた人に 当てた人へ うつる（だれも もっていなければ、当てた人へ）。
  // 当たりが いくつかあれば、いちばん はやく当たったもの（同じなら 席順）。うつったら { from, to }、うつらなければ null
  passBigStar(hits) {
    if (!this.gimmicks.bigStar) return null;
    const from = this.bigStarHolder;
    const landed = hits.filter(h => h.kind === 'hit' && h.shooterId !== h.targetId && (from === null || h.targetId === from));
    if (!landed.length) return null;
    landed.sort((a, b) => a.step - b.step || a.shooterId.localeCompare(b.shooterId));
    this.bigStarHolder = landed[0].shooterId;
    return { from, to: this.bigStarHolder };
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
    return ['shoot', 'pierce', 'guard', 'reflect'].some(t => this.canUse(playerId, t).ok);
  }
  // だれとも ならんでいない ターンに、ためるか ⭐ に かえるかを えらぶか
  // （たまが いっぱいなら ⭐、0こなら ためるに きまるので えらばない）
  needsCalmChoice(playerId) {
    const p = this.players.get(playerId);
    return !!p && p.ammo >= ACTION_COSTS.star && p.ammo < MAX_AMMO && this.getAlignedOpponents(playerId).length === 0;
  }
  // いまの 1い（席順）。全員 同点なら いない
  leaders() {
    const ps = [...this.players.values()];
    const top = Math.max(...ps.map(p => p.score));
    return ps.every(p => p.score === top) ? [] : ps.filter(p => p.score === top).map(p => p.id);
  }
  // 2マス先が盤外なら1マスにする
  fitDist(pos, dir, dist) {
    const v = DIR_VEC[dir];
    const x = pos.x + v.x * dist, y = pos.y + v.y * dist;
    return (dist === 2 && (x < 0 || x >= this.mapSize || y < 0 || y >= this.mapSize)) ? 1 : dist;
  }

  // 全員分の移動を決める（決め方は席とターンで決まる乱数なので、同じシードなら同じ結果）。
  // 2026-12-20 ユーザーの希望「向かい合う人がいる確率はプレイヤーごとに定めて」：ひとりひとりが、
  // 自分が何ターン続けて向かい合ったか（faceStreak）で 向かい合いたいかを決める（showdownWants）。
  // 乱数を変えて SHOWDOWN_TRIES 通りの移動を作り、fairestPlan で選び、polishPlan で整える。
  // さいごのターンは、CPU もふくめて全員が誰かと並ぶ移動。なければ forceAllInLine で作る。
  computeAutoMoves() {
    const base = (this.seed || '') + '_' + this.currentTurn + '_allmoves';
    const final = this.isLastSpurt();
    const wants = this.showdownWants();
    const plans = [];
    for (let k = 0; k < SHOWDOWN_TRIES; k++) {
      const moves = this.planMoves(new SeededRandom(k === 0 ? base : `${base}_${k}`));
      plans.push({ moves, after: this.afterMoves(moves) });
    }
    const keep = final ? (pl) => this.everyoneInLine(pl.after) : () => true;
    let good = plans.filter(keep);
    if (!good.length) {
      const fixed = this.forceAllInLine(this.fairestPlan(plans, wants).moves);
      good = [{ moves: fixed, after: this.afterMoves(fixed) }];
    }
    return this.polishPlan(this.fairestPlan(good, wants), wants, keep).moves;
  }
  // ひとりひとりが このターン 向かい合いたいか（id → true/false）。確率は 自分の faceStreak の SHOWDOWN_CHANCE。
  // くじは ターンに 1回だけ ひいて、みんなの確率と くらべる（同じ回数 続いた人どうしは 同じ答えになり、
  // 2人のときは 2人とも同じ。続いた回数が少ない人ほど 向かい合いたい）。さいごのターンは みんな向かい合う
  showdownWants() {
    const final = this.isLastSpurt();
    const u = new SeededRandom(`${this.seed || ''}_${this.currentTurn}_allmoves_want`).next();
    return new Map([...this.players].map(([id, p]) => [id, final || u < (SHOWDOWN_CHANCE[p.faceStreak || 0] ?? 0)]));
  }
  // plans（{ moves, after }）から いちばん よいものを選ぶ。くらべる順（同点のときだけ 次を見る）：
  // 1. 向かい合いたいか どうかが かなう 人間の数 → 2. かなう CPU の数
  // 3. このターンのあと、向かい合った回数の差（いちばん多い人 − いちばん少ない人）が小さいもの
  // 4. 回数が少ない人ほど 並ぶもの（並んだ人の「いちばん多い人との差」の合計が大きいもの）
  // 5. まだ あまり 向かい合っていない組で 向かい合うもの（2026-12-20「できるだけ色々な人と戦うように」）
  // 6. 駒が散らばるもの（spreadScore）。それも同じなら先のもの
  fairestPlan(plans, wants) {
    const counts = new Map([...this.players].map(([id, p]) => [id, p.faceCount || 0]));
    const most = Math.max(...counts.values());
    const keyOf = (after) => {
      const inLine = new Set([...after.keys()].filter(id => this.getAlignedOpponents(id, after).length > 0));
      const next = [...counts].map(([id, c]) => c + (inLine.has(id) ? 1 : 0));
      let humans = 0, cpus = 0, behind = 0, again = 0;
      for (const [id, p] of after) {
        if (wants.get(id) !== inLine.has(id)) continue;
        if (p.isCPU) cpus++; else humans++;
      }
      for (const id of inLine) behind += most - counts.get(id);
      for (const [a, b] of this.getShowdownPairs(after)) again += this.pairCount(a, b);
      return [humans, cpus, -(Math.max(...next) - Math.min(...next)), behind, -again, this.spreadScore(after)];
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
  // fairestPlan で よりよくなるなら それにする（よくならなくなるまで、POLISH_PASSES 回まで）。
  // それでも 向かい合いたいか どうかが かなわない人がいたら、2人の移動を いっしょに変えて探す。乱数は使わない
  polishPlan(plan, wants, keep) {
    const options = [null, ...DIRECTIONS.flatMap(dir => [{ dir, dist: 1 }, { dir, dist: 2 }])];
    const ids = [...this.players.keys()].sort();
    const set = (moves, id, m) => { if (m) moves.set(id, m); else moves.delete(id); };
    const variants = (from, change) => {
      const cands = [from];
      change((edit) => {
        const moves = new Map(from.moves);
        edit(moves);
        const pl = { moves, after: this.afterMoves(moves) };
        if (keep(pl)) cands.push(pl);
      });
      return cands;
    };
    let best = plan;
    for (let pass = 0; pass < POLISH_PASSES; pass++) {
      const next = this.fairestPlan(variants(best, (add) => {
        for (const id of ids) for (const m of options) add((moves) => set(moves, id, m));
      }), wants);
      if (next === best) break;
      best = next;
    }
    const unmet = [...best.after.keys()].some(id => wants.get(id) !== this.getAlignedOpponents(id, best.after).length > 0);
    if (!unmet) return best;
    return this.fairestPlan(variants(best, (add) => {
      for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) {
        for (const a of options) for (const b of options) add((moves) => { set(moves, ids[i], a); set(moves, ids[j], b); });
      }
    }), wants);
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
  getShowdownPairs(players = this.players) {
    const pairs = new Map();
    for (const id of [...players.keys()].sort()) {
      for (const o of this.getAlignedOpponents(id, players)) {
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

  // CPU みんなの行動を、人間が選ぶ前に まとめて決める（2026-12-20 ユーザーの希望「あらかじめ その場に応じた選択を」）。
  // 乱数は シード・ターン・席で決まるので、人間が何を選んでも CPU の行動は かわらない
  decideCPUActions() {
    const out = new Map();
    for (const [id, p] of this.players) {
      if (p.isCPU) out.set(id, this.getCPUAction(id, new SeededRandom(`${this.seed}_${this.currentTurn}_cpu_${id}`)));
    }
    return out;
  }
  // CPU の行動。だれとも ならんでいなければ calmChoice。ならんでいれば、むきあった 相手ごとに 1ターンの 読みあい
  // （点の差 ＋ たまの ねうちの 差）を 解き、いちばん とくな 相手を えらんで、その まぜかたで 手を えらぶ。
  // つよい は そのまま、ふつう・よわい は CPU_NOISE の わりあいで てきとうな手を まぜる（よわい は ねらう相手も 半分 てきとう）。
  // 意味のない手は えらばない：たまが いっぱいの ためる、だれも うてない（たま 0）ときの まもる・はねかえす
  getCPUAction(playerId, rng = new SeededRandom(Date.now() + playerId + this.currentTurn)) {
    const me = this.players.get(playerId);
    const aligned = this.getAlignedOpponents(playerId);
    const level = CPU_NOISE[this.cpuDifficulty] !== undefined ? this.cpuDifficulty : 'normal';
    if (aligned.length === 0) return { type: this.calmChoice(me, level, rng) };
    const threat = aligned.some(o => this.players.get(o.id).ammo >= ACTION_COSTS.shoot);
    const mine = CPU_ACTIONS.filter(t => this.canUse(playerId, t).ok
      && !(t === 'charge' && me.ammo >= MAX_AMMO) && !((t === 'guard' || t === 'reflect') && !threat));
    if (mine.length === 0) return { type: 'charge' };
    const ctx = this.duelContext();
    let best = null;
    for (const o of aligned) {
      const foe = this.players.get(o.id);
      const theirs = CPU_ACTIONS.filter(t => this.canUse(o.id, t).ok);
      const { mix, value } = GameManager.solveMix(mine.map(x => theirs.map(y => this.duelPayoff(x, y, me, foe, ctx))));
      if (!best || value > best.value + 1e-9) best = { o, mix, value };
    }
    const noise = CPU_NOISE[level];
    const mix = best.mix.map(x => (1 - noise) * x + noise / mine.length);
    let r = rng.next(), type = mine[mine.length - 1];
    for (let i = 0; i < mine.length; i++) { r -= mix[i]; if (r < 0) { type = mine[i]; break; } }
    if (type !== 'shoot' && type !== 'pierce') return { type };
    const target = level === 'easy' && rng.next() < 0.5 ? rng.pick(aligned) : best.o;
    return { type, direction: target.dir };
  }
  // CPU の 読みあいに つかう、このターンの ようす（当てたときの ⭐、たまの ねうちの 倍率、1い）
  duelContext() {
    const mult = this.pointMultiplier();
    return {
      hit: (this.isLastSpurt() ? SPURT_BONUS.hitPoints : 1) * mult,
      bounty: BOUNTY_POINTS * mult,
      spurt: this.isLastSpurt(),
      ammoScale: this.isFinalTurn() ? 0 : this.isLastSpurt() ? CPU_SPURT_AMMO_SCALE : 1,
      leaders: new Set(this.leaders()),
    };
  }
  // わたし（me）が x、相手（foe）が y を えらんだときの、わたしから見た とくの大きさ：
  // （わたしの ⭐ − 相手の ⭐）＋（わたしの たまの ねうちの ふえかた − 相手の ふえかた）。2人だけの ターンとして かぞえる
  duelPayoff(x, y, me, foe, ctx) {
    const shot = (k) => k === 'shoot' || k === 'pierce';
    const hitOn = (target, shooter) => ctx.hit + (ctx.leaders.has(target.id) && !ctx.leaders.has(shooter.id) ? ctx.bounty : 0);
    let stars = 0, aMe = -ACTION_COSTS[x], aFoe = -ACTION_COSTS[y];
    if (!(shot(x) && shot(y))) { // うちあいは 相殺
      if (shot(x)) {
        if (y === 'reflect') stars -= hitOn(me, foe);
        else if (y === 'guard' && x === 'shoot') aFoe += ctx.spurt ? SPURT_BONUS.guardAmmo : 0;
        else stars += hitOn(foe, me);
      }
      if (shot(y)) {
        if (x === 'reflect') stars += hitOn(foe, me);
        else if (x === 'guard' && y === 'shoot') aMe += ctx.spurt ? SPURT_BONUS.guardAmmo : 0;
        else stars -= hitOn(me, foe);
      }
    }
    const gain = ctx.spurt ? SPURT_BONUS.chargeGain : 1;
    if (x === 'charge') aMe += gain;
    if (y === 'charge') aFoe += gain;
    const worth = (from, d) => CPU_AMMO_VALUE[Math.max(0, Math.min(MAX_AMMO, from + d))] - CPU_AMMO_VALUE[from];
    return stars + ctx.ammoScale * (worth(me.ammo, aMe) - worth(foe.ammo, aFoe));
  }
  // 2人の 読みあい（行 M[i][j] は わたしが i、相手が j の ときの わたしの とく）の まぜかたと、その ねうち
  // （わたしの まぜかたに 相手が いちばん よく こたえたときの とく）。乱数は つかわない
  static solveMix(M, steps = CPU_SOLVE_STEPS) {
    const n = M.length, m = M[0].length, eta = 0.15;
    const wp = new Array(n).fill(0), wq = new Array(m).fill(0), sum = new Array(n).fill(0);
    const soft = (w) => { const top = Math.max(...w); const e = w.map(x => Math.exp(x - top)); const t = e.reduce((a, b) => a + b, 0); return e.map(x => x / t); };
    for (let t = 0; t < steps; t++) {
      const p = soft(wp), q = soft(wq);
      for (let i = 0; i < n; i++) { sum[i] += p[i]; let v = 0; for (let j = 0; j < m; j++) v += M[i][j] * q[j]; wp[i] += eta * v; }
      for (let j = 0; j < m; j++) { let v = 0; for (let i = 0; i < n; i++) v += M[i][j] * p[i]; wq[j] -= eta * v; }
    }
    const mix = sum.map(x => x / steps);
    let value = Infinity;
    for (let j = 0; j < m; j++) { let v = 0; for (let i = 0; i < n; i++) v += M[i][j] * mix[i]; value = Math.min(value, v); }
    return { mix, value };
  }
  // CPU の のんびりターン：たま 0こ なら ためる、いっぱいなら ⭐。そのあいだは たまが 2こ あれば ⭐（よわい は 半分ずつ）
  calmChoice(me, level, rng) {
    if (me.ammo >= MAX_AMMO) return 'star';
    if (me.ammo < ACTION_COSTS.star) return 'charge';
    if (level === 'easy') return rng.next() < 0.5 ? 'star' : 'charge';
    return me.ammo >= 2 ? 'star' : 'charge';
  }
}

if (typeof module !== 'undefined' && module.exports) module.exports = { PLAYER_COLORS, DIRECTIONS, DIR_VEC, ACTION_COSTS, CALM_STAR, BOUNTY_POINTS, SPURT_BONUS, MAX_AMMO, START_AMMO, LAST_SPURT_TURNS, MAX_GUARD_STREAK, SHOWDOWN_CHANCE, GIMMICKS, HAPPENINGS, BIG_STAR_POINTS, BOX_AMMO, SeededRandom, TurnResolver, GameManager };
