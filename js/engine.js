const PLAYER_COLORS = ['#ff4757','#2ed573','#ffa502','#70a1ff','#ff6b81','#1dd1a1','#feca57','#54a0ff','#ff9ff3','#48dbfb'];
const DIRECTIONS = ['up','down','left','right'];
const DIR_VEC = {up:{x:0,y:-1},down:{x:0,y:1},left:{x:-1,y:0},right:{x:1,y:0}};
// 数字は「たま」だけ。ためる +1（上限 MAX_AMMO）、うつ 1こ、つらぬく 2こ、まもる 0こ（続けて使えるのは MAX_GUARD_STREAK ターンまで）、
// はねかえす 2こ。⭐（ほしあつめ）は だれとも ならんでいない ターンだけ（CALM_STAR）
// つらぬく（2026-12-23 ユーザーの希望）：まもるを わって 当たる。はねかえすには ふつうの弾と同じく はね返される。
// 弾どうしが ぶつかると（2026-12-24 ユーザーの希望「貫通弾と弾はぶつかった時に貫通弾のみが爆散して弾はそのまま相手に当たる」）
// つらぬく は かならず くだける。ふつうの弾は、ほかの ふつうの弾と ぶつかったときだけ きえる（つらぬく だけなら そのまま とぶ）
const MAX_AMMO = 3;
const START_AMMO = 1;
const ACTION_COSTS = { charge: 0, shoot: 1, pierce: 2, guard: 0, reflect: 2, star: 1 };
// だれとも ならんでいない ターンに、たま 1こを かえて もらえる ⭐（2026-12-23 盤に おちている ⭐ の かわり。
// ユーザーの指摘「ステージ上に落ちている星だと どうにもならない運要素が出てしまう」）。
// ただで もらえると「いつも ⭐」が いちばん強かったので、たま 1こと こうかん（ためる たま+1 と どちらか えらぶ）
const CALM_STAR = 1;
// ふつうの弾（うつ）で 当てたら、うった人の たまが この数 もどる（2026-12-24 ユーザーの希望「通常弾のみ当てた場合に弾+1」。
// ふだんの ターンも ラストスパートも。つらぬく・はねかえした弾・ふせがれた弾は もどらない）
const SHOT_HIT_AMMO = 1;
// 1い（ターンの はじめ。全員 同点なら なし）に、1いでない人が 当てると もらえる ⭐（2026-12-23 ゲームバランス。
// 2人の 同点が 3割 → 2割弱、ラストスパート前の 1いの 勝ち 65% → 57%）
const BOUNTY_POINTS = 1;
// 最後のこのターン数は ラストスパート（2ターンとも 全員が だれかと 向かい合う）
const LAST_SPURT_TURNS = 2;
// ラストスパートの わざ パワーアップ（2026-12-20 ユーザーの希望「それぞれの選択肢が強化されるように」）
// ためる たま+2 / うつ・つらぬく・はねかえす 当てたら ⭐2 / まもる ふせいだら たま+1
// （2026-12-23 ふせいだら ⭐+1・はねかえす たま1こ を やめた。1位が まもるだけで 逃げきれたため）
// （2026-12-24「みんなが公平に」で 当たり ⭐3 → ⭐2。⭐3 だと さいごの 1回の 当たり（1いに 4）が ふだんの 差（1〜2）より
// ずっと 大きく、スパート前に 2つ リードしていても 2人で 50% しか 勝てなかった。⭐2 で 1つ リード 74%・2つ 71%（2人）、
// 52%・65%（4人）。1いが まもりきる 作戦や ほかの くせの 作戦は ふつうの CPU に 勝ちこさない）
const SPURT_BONUS = { chargeGain: 2, hitPoints: 2, guardAmmo: 1 };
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
// 全員が並ぶ 組み方を さがすとき（GameManager.lineUpPlans）：1回で 動ける マス数、見つける 案の数、ためす 回数の 上限
const LINEUP_MAX_DIST = 2;
const LINEUP_KEEP = 4;
const LINEUP_BUDGET = 60000;

// ==================== ギミック（設定で オン・オフ。2026-12-20 ユーザーの希望。中身は Claude の おすすめ） ====================
// ふやすときは ここに 1つ足し、GameManager に そのしくみを書く（設定画面は この一覧から作る）。
// たまボックス は 2026-12-24 に なくした（駒は じどうで うごくので、だれが ひろうかは 運だった。ユーザーの希望「運ゲー要素を無くして」）
const GIMMICKS = [
  { key: 'bigStar', emoji: '🌟', name: 'でか⭐', desc: 'あてて うばいあう。さいごに もっていたら ⭐+3' },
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
const HAPPENING_EVERY = 3;   // ハプニングは このターンごと（さいごのターンは のぞく）
const COMEBACK_POINTS = 2;   // ぎゃくてん チャンスの ⭐
// 試合の さいごの 賞（同点は全員、数が0の賞は出さない）。どれも 称号だけで ⭐ は ふえない（AWARD_POINTS）
// （2026-12-24「みんなが公平に」。⭐+1 だと 賞の ⭐ が ふつうの 6ターンより 多く（2人で 3.4 と 2.5）、
// 当てられた人や まもってばかりの人が 1位に なった。3人以上で 25〜34% の 試合で 賞が 1位を かえた）
const AWARD_POINTS = 0;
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
// せめる きもち（2026-12-24）：うつ で 当てたら たま+1 に なると、読みあいの こたえは まもるが 5割ちかくに なり
// 星が うごかなくなった（CPU だけの 試合で ならんだ人の 当たり 0.24 → 0.11）。ラストスパートの 外で、はねかえせない 相手
// （たま 2こ 未満）には、まもるの この わりあいを うつ（なければ つらぬく）に まわす。当たり 0.14〜0.19、まもる 42% → 31%。
// はねかえせる相手と スパートでは まわさない（0.5 を どこでも まわすと、2人で「いつも はねかえす」52%、「1いなら まもりきり」56% に なった）。
// つよい は まわさない（でたらめを まぜないので、「まもれるなら まもる」くせの人に 52% 負けた）
// （2026-12-24 乱数を なおして はかりなおし：まわさないと まもる 43%・当たり 0.10〜0.13、まわすと 31%・0.12〜0.17。
// どちらでも くせの 作戦は ふつうの CPU に 勝ちこさないので、まわす ほうに）
const CPU_PRESS = { easy: 0.5, normal: 0.5, hard: 0 };
// まぜかたを 解く くりかえしの 回数
const CPU_SOLVE_STEPS = 300;
const CPU_ACTIONS = ['charge', 'shoot', 'pierce', 'guard', 'reflect'];

// ==================== シード付き乱数 ====================
class SeededRandom {
  // 文字列の たねを よく まぜて（xmur3）、mulberry32 で 0〜1 の 数を 出す。
  // まえの しくみ（かんたんな ハッシュ ＋ かけざんだけの 乱数）は、末尾だけ ちがう たね（…_p0 と …_p1）の 出力の ずれが
  // いつも 同じ（0.4587）に なり、CPU どうしの えらびかたが つながっていた（2026-12-24「みんなが公平に」）
  constructor(seed) {
    const str = String(seed);
    let h = 1779033703 ^ str.length;
    for (let i = 0; i < str.length; i++) { h = Math.imul(h ^ str.charCodeAt(i), 3432918353); h = (h << 13) | (h >>> 19); }
    h = Math.imul(h ^ (h >>> 16), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    this.state = (h ^ (h >>> 16)) >>> 0;
  }
  next() {
    this.state = (this.state + 0x6D2B79F5) | 0;
    let t = this.state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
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
  // 1. 盤外  2. すれ違い  3. プレイヤーのいないマスでの衝突  4. プレイヤーのいるマス（命中/ガード/リフレクト）
  // 2 と 3 で ぶつかった弾は、つらぬく なら くだけ、ふつうの弾は ほかの ふつうの弾とも ぶつかったときだけ きえる。
  // clashes には ぶつかった ところと、そのまま とんでいく ふつうの弾（through、bulletId）を のこす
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
      // 2. すれ違い（2つずつ。くだけた弾の 線は ぶつかった まんなかで おわる）
      const swaps = [];
      for (let i = 0; i < active.length; i++) {
        for (let j = i + 1; j < active.length; j++) {
          const a = active[i], c = active[j];
          if (done.has(a) || done.has(c)) continue;
          if (same(a.pos, c.prev) && same(c.pos, a.prev)) swaps.push([a, c]);
        }
      }
      const midOf = (a, c) => ({ x: (a.prev.x + a.pos.x) / 2, y: (a.prev.y + a.pos.y) / 2 });
      const burst = new Map();
      for (const [a, c] of swaps) for (const [b, o] of [[a, c], [c, a]]) if (b.pierce || !o.pierce) burst.set(b, midOf(a, c));
      for (const [a, c] of swaps) result.clashes.push({ ...midOf(a, c), step, through: [a, c].filter(b => !burst.has(b)).map(b => b.bulletId) });
      for (const [b, mid] of burst) { b.path[b.path.length - 1] = { ...mid }; finish(b, 'clash'); done.add(b); }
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
        const normal = list.filter(b => !b.pierce);
        const through = normal.length === 1 ? normal : [];
        for (const b of list) if (!through.includes(b)) { finish(b, 'clash'); done.add(b); }
        result.clashes.push({ ...list[0].pos, step, through: through.map(b => b.bulletId) });
      }
      // すれ違いで のこった ふつうの弾も、おなじ ステップに ほかの ふつうの弾と ぶつかって きえたら through から はずす
      const gone = new Set([...done].map(b => b.bulletId));
      for (const c of result.clashes) if (c.step === step) c.through = c.through.filter(id => !gone.has(id));
      // 4. プレイヤーのいるマス
      // 同じ ステップに 着いた 弾は つらぬく から（さきに まもるを わるので、いっしょに 着いた 弾も 当たる）
      for (const b of [...active].sort((x, y) => y.pierce - x.pierce)) {
        if (done.has(b)) continue;
        const p = playerAt(b.pos);
        if (!p || (b.ownerId === p.id && !b.isReflected)) continue;
        const a = actions.get(p.id);
        const record = (kind, byReflection, extra) => result.hits.push({ kind, targetId: p.id, shooterId: b.ownerId, byReflection, bulletId: b.bulletId, step, pierce: b.pierce, ...extra });
        if (b.isReflected) {
          record('hit', true, this.scoreHit(p, b, result)); finish(b, 'hit'); done.add(b);
        } else if (a?.type === 'guard' && !broken.has(p.id) && b.pierce) {
          // つらぬく は まもるを わって 当たる
          broken.add(p.id);
          record('hit', false, { ...this.scoreHit(p, b, result), brokeGuard: true }); finish(b, 'hit'); done.add(b);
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
          record('hit', false, this.scoreHit(p, b, result)); finish(b, 'hit'); done.add(b);
        }
      }
      active = active.filter(b => !done.has(b));
    }
  }
  // 当てた人（はね返した弾ならはね返した人）に ⭐ を入れる。{ points: 入れた数, bounty: そのうち 1いに 当てた ぶん,
  // refund: もどった たま } を返す。⭐ は 1（ラストスパートは SPURT_BONUS.hitPoints）、1いに 当てたら +BOUNTY_POINTS。ぜんぶ × multiplier。
  // ふつうの弾（はね返されていない うつ）なら、うった人の たまが SHOT_HIT_AMMO もどる（3こまで）
  scoreHit(target, bullet, result) {
    target.hitCount++;
    const bounty = this.leaders.has(target.id) && !this.leaders.has(bullet.ownerId) ? BOUNTY_POINTS * this.multiplier : 0;
    const points = (this.spurt ? SPURT_BONUS.hitPoints : 1) * this.multiplier + bounty;
    const shooter = this.players.get(bullet.ownerId);
    let refund = 0;
    if (shooter) {
      shooter.score += points; shooter.landedCount++;
      if (!bullet.pierce && !bullet.isReflected) refund = Math.max(0, Math.min(SHOT_HIT_AMMO, MAX_AMMO - shooter.ammo));
      if (refund > 0) { shooter.ammo += refund; if (result) this.addChange(result.ammoChanges, shooter.id, refund); }
    }
    return { points, bounty, refund };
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
        hitCount: 0, shotCount: 0, landedCount: 0, blockCount: 0, gatherCount: 0, guardStreak: 0, faceCount: 0, faceStreak: 0, hubCount: 0,
      });
    });
    this.gimmicks = GameManager.gimmicksFrom(options.gimmicks);
    this.pairCounts = new Map();
    this.lastHappening = null;
    this.bigStarHolder = null;
    this.doubleTurn = null;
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
  // さいごの 賞と、もらう人。points は もらう ⭐ の数（称号だけの 賞は AWARD_POINTS = 0）。
  // ギミック「でか⭐」がオンなら、さいごに でか⭐ を もっている人の 賞（⭐+BIG_STAR_POINTS）を さいごに
  getBonusAwards() {
    const ps = [...this.players.values()];
    const awards = [];
    for (const d of BONUS_AWARDS) {
      const value = Math.max(0, ...ps.map(p => p[d.stat]));
      if (value === 0) continue;
      awards.push({ key: d.key, emoji: d.emoji, title: d.title, desc: d.desc, value, points: AWARD_POINTS, winners: ps.filter(p => p[d.stat] === value).map(p => p.id) });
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
      const facing = this.getAlignedOpponents(p.id).length;
      const inLine = facing > 0;
      p.faceStreak = inLine ? (p.faceStreak || 0) + 1 : 0;
      if (inLine) p.faceCount = (p.faceCount || 0) + 1;
      if (facing >= 2) p.hubCount = (p.hubCount || 0) + 1; // 2人 いじょうと 向かい合った（3人組の まんなか）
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
    // 全員が並ぶ案（いつも作れる）と、だれも並ばない案（作れれば）も 入れる。向かい合った ターンの数を いつも そろえるため。
    // 全員が並ぶ案は、まだ あまり 向かい合っていない 組どうしで 並ぶもの（lineUpPlans）も
    const all = this.forceAllInLine(this.fairestPlan(plans, wants).moves);
    plans.push({ moves: all, after: this.afterMoves(all) });
    if (final || [...wants.values()].some(Boolean)) plans.push(...this.lineUpPlans(new SeededRandom(`${base}_lineup`)));
    if (!final) {
      const none = this.scatterMoves(new SeededRandom(`${base}_none`));
      if (none) plans.push({ moves: none, after: this.afterMoves(none) });
    }
    const good = plans.filter(keep);
    return this.polishPlan(this.fairestPlan(good, wants), wants, keep).moves;
  }
  // 全員が だれかと 並び、向かい合う 組が「まだ あまり 向かい合っていない 組」になる 移動の 案（{ moves, after } の 一覧）。
  // 組み方（2人の 組と、まんなかの 1人が 2人と 向かい合う 3人組）を、fairestPlan と おなじ ものさし（のべ人数の差 → まんなかの 回数の 差 →
  // まんなかの人の ⭐ → 組の回数）で
  // ならべ、よい順に 盤の上で 作れるか さがす（LINEUP_KEEP こ 見つかるまで）。組どうしは 行も 列も かさならない
  lineUpPlans(rng) {
    const ids = [...this.players.keys()].sort();
    if (ids.length < 2) return [];
    const met = new Map(ids.map(id => [id, ids.reduce((sum, o) => sum + (o === id ? 0 : this.pairCount(id, o)), 0)]));
    const shapes = [];
    // ids を 2人組と 3人組（まんなかの人 h つき）に わける
    const split = (rest, groups) => {
      if (!rest.length) { shapes.push(groups); return; }
      const [a, ...others] = rest;
      for (let i = 0; i < others.length; i++) {
        const b = others[i], left = others.filter((_, k) => k !== i);
        split(left, [...groups, { pair: [a, b] }]);
        for (let j = i + 1; j < others.length; j++) {
          const c = others[j], left3 = others.filter((_, k) => k !== i && k !== j);
          for (const h of [a, b, c]) split(left3, [...groups, { hub: h, ends: [a, b, c].filter(x => x !== h) }]);
        }
      }
    };
    split(ids, []);
    const pairsOf = (groups) => groups.flatMap(g => g.pair ? [g.pair] : g.ends.map(e => [g.hub, e]));
    const costOf = (groups) => {
      const next = new Map(met);
      let again = 0;
      for (const [a, b] of pairsOf(groups)) { next.set(a, next.get(a) + 1); next.set(b, next.get(b) + 1); again += 2 * this.pairCount(a, b) + 1; }
      const { hubGap, hubScore } = this.hubCost(new Set(groups.filter(g => g.hub).map(g => g.hub)));
      return [Math.max(...next.values()) - Math.min(...next.values()), hubGap, hubScore, again];
    };
    const ranked = rng.shuffle(shapes).map(g => ({ g, cost: costOf(g) }))
      .sort((x, y) => x.cost[0] - y.cost[0] || x.cost[1] - y.cost[1] || x.cost[2] - y.cost[2] || x.cost[3] - y.cost[3]);
    // ふつうの 移動（LINEUP_MAX_DIST マスまで）で 作れなければ、まっすぐ 遠くまで 走って 作る（広い盤で はなれているとき）
    const near = new Map(ids.map(id => [id, rng.shuffle(this.reachableCells(id, LINEUP_MAX_DIST))]));
    const far = new Map(ids.map(id => [id, rng.shuffle(this.reachableCells(id, this.mapSize))]));
    const out = [];
    let budget = LINEUP_BUDGET;
    for (const { g } of ranked) {
      if (out.length >= LINEUP_KEEP || budget <= 0) break;
      const cells = this.placeGroups(g, near, () => --budget > 0) || this.placeGroups(g, far, () => --budget > 0);
      if (!cells) continue;
      const moves = GameManager.movesBetween(new Map(ids.map(id => [id, { ...this.players.get(id).pos }])), cells);
      const after = this.afterMoves(moves);
      if (this.everyoneInLine(after)) out.push({ moves, after });
    }
    return out;
  }
  // id が 1回の 移動で 行ける マス（動かない、上下左右に まっすぐ maxDist マスまで）
  reachableCells(id, maxDist) {
    const p = this.players.get(id).pos;
    const out = [{ ...p }];
    for (const dir of DIRECTIONS) for (let d = 1; d <= maxDist; d++) {
      const v = DIR_VEC[dir], c = { x: p.x + v.x * d, y: p.y + v.y * d };
      if (!this.isInside(c)) break;
      out.push(c);
    }
    return out;
  }
  // groups（lineUpPlans の 組み方）を、組どうしが 行も 列も かさならないように 置く。置けたら id → マス、置けなければ null。
  // 2人組は 同じ 行か 列。3人組は まんなかの人と 2人が それぞれ 同じ 行か 列（L の形 か 一列）で、はしの 2人は 直接 向かい合わない
  placeGroups(groups, reach, step) {
    const rows = new Set(), cols = new Set(), at = new Map();
    const free = (cs) => {
      const r = new Set(cs.map(c => c.y)), k = new Set(cs.map(c => c.x));
      for (const y of r) if (rows.has(y)) return false;
      for (const x of k) if (cols.has(x)) return false;
      return true;
    };
    const line = (a, b) => (a.x === b.x) !== (a.y === b.y);
    const between = (a, m, b) => (a.x === m.x && m.x === b.x && (a.y - m.y) * (b.y - m.y) < 0) || (a.y === m.y && m.y === b.y && (a.x - m.x) * (b.x - m.x) < 0);
    const go = (i) => {
      if (i === groups.length) return true;
      const g = groups[i];
      const tryCells = (list, cs) => {
        if (!free(cs)) return false;
        const r = cs.map(c => c.y), k = cs.map(c => c.x);
        r.forEach(y => rows.add(y)); k.forEach(x => cols.add(x));
        list.forEach((id, n) => at.set(id, cs[n]));
        if (go(i + 1)) return true;
        r.forEach(y => rows.delete(y)); k.forEach(x => cols.delete(x));
        list.forEach(id => at.delete(id));
        return false;
      };
      if (g.pair) {
        const [a, b] = g.pair;
        for (const ca of reach.get(a)) for (const cb of reach.get(b)) {
          if (!step()) return false;
          if (line(ca, cb) && tryCells([a, b], [ca, cb])) return true;
        }
        return false;
      }
      const [u, v] = g.ends;
      for (const ch of reach.get(g.hub)) for (const cu of reach.get(u)) {
        if (!line(ch, cu)) continue;
        for (const cv of reach.get(v)) {
          if (!step()) return false;
          if (!line(ch, cv) || cu.x === cv.x && cu.y === cv.y) continue;
          // L の形（はしの 2人は 行も 列も ちがう）か、まんなかの人を はさんだ 一列
          const lShape = cu.x !== cv.x && cu.y !== cv.y;
          if ((lShape || between(cu, ch, cv)) && tryCells([g.hub, u, v], [ch, cu, cv])) return true;
        }
      }
      return false;
    };
    return go(0) ? at : null;
  }
  // だれも だれとも 並ばない（全員が ちがう 行と 列に いる）ように、ふつうの移動（動かない・1〜2マス）を さがす。
  // 見つからなければ null。rng で 移動の ためす順を まぜる
  scatterMoves(rng) {
    const ids = [...this.players.keys()].sort();
    const options = ids.map(id => {
      const p = this.players.get(id).pos;
      const opts = [{ move: null, c: { ...p } }];
      for (const dir of DIRECTIONS) for (const dist of [1, 2]) {
        const v = DIR_VEC[dir], c = { x: p.x + v.x * dist, y: p.y + v.y * dist };
        if (this.isInside(c)) opts.push({ move: { dir, dist }, c });
      }
      return rng.shuffle(opts);
    });
    const rows = new Set(), cols = new Set(), pick = [];
    let tries = 0;
    const place = (i) => {
      if (i === ids.length) return true;
      for (const o of options[i]) {
        if (++tries > 20000) return false;
        if (rows.has(o.c.y) || cols.has(o.c.x)) continue;
        rows.add(o.c.y); cols.add(o.c.x); pick[i] = o;
        if (place(i + 1)) return true;
        rows.delete(o.c.y); cols.delete(o.c.x);
      }
      return false;
    };
    if (ids.length > this.mapSize || !place(0)) return null;
    const moves = new Map();
    ids.forEach((id, i) => { if (pick[i].move) moves.set(id, pick[i].move); });
    return moves;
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
  // 1. このターンのあと、向かい合った回数の差（いちばん多い人 − いちばん少ない人）が小さいもの
  //    （2026-12-24 ユーザーの希望「向かい合う回数を同じにして」で いちばん前に。全員 並ぶか だれも 並ばないか）
  // 2. 向かい合いたいか どうかが かなう 人間の数 → 3. かなう CPU の数
  // 4. 向かい合った 相手の のべ人数（いままでの 組の回数の 合計）の 差が 小さいもの
  // 5. 2人と 向かい合う「まんなか」に なった 回数の 差が 小さいもの → 6. まんなかの人の ⭐ が 少ないもの
  //    （2026-12-24「みんなが公平に」。さいごの ターンの まんなかは よく 勝つ（5人で 25%、ほかは 17〜20%）ので、
  //    まだ まんなかに なっていない人、同じなら ⭐ が 少ない人に）
  // 7. まだ あまり 向かい合っていない組で 向かい合うもの（組ごとに 2×回数+1 の 合計が 小さい。組が 少ない ほうが 1対1 に なる）
  //    （2026-12-20「できるだけ色々な人と戦うように」、2026-12-24「できるだけ様々な人と戦うように」）
  // 8. 遠くまで（LINEUP_MAX_DIST マスより 先まで）走る人が 少ないもの
  // 9. 駒が散らばるもの（spreadScore）。それも同じなら先のもの
  fairestPlan(plans, wants) {
    const counts = new Map([...this.players].map(([id, p]) => [id, p.faceCount || 0]));
    const ids = [...this.players.keys()];
    const met = new Map(ids.map(id => [id, ids.reduce((sum, o) => sum + (o === id ? 0 : this.pairCount(id, o)), 0)]));
    const keyOf = (after) => {
      const inLine = new Set([...after.keys()].filter(id => this.getAlignedOpponents(id, after).length > 0));
      const next = [...counts].map(([id, c]) => c + (inLine.has(id) ? 1 : 0));
      let humans = 0, cpus = 0, again = 0;
      for (const [id, p] of after) {
        if (wants.get(id) !== inLine.has(id)) continue;
        if (p.isCPU) cpus++; else humans++;
      }
      const metNext = new Map(met);
      for (const [a, b] of this.getShowdownPairs(after)) {
        again += 2 * this.pairCount(a, b) + 1;
        metNext.set(a, metNext.get(a) + 1); metNext.set(b, metNext.get(b) + 1);
      }
      const gap = (vals) => Math.max(...vals) - Math.min(...vals);
      let dash = 0;
      for (const [id, p] of after) { const o = this.players.get(id).pos; if (Math.abs(p.pos.x - o.x) + Math.abs(p.pos.y - o.y) > LINEUP_MAX_DIST) dash++; }
      const hubs = new Set([...after.keys()].filter(id => this.getAlignedOpponents(id, after).length >= 2));
      const { hubGap, hubScore } = this.hubCost(hubs);
      return [-gap(next), humans, cpus, -gap([...metNext.values()]), -hubGap, -hubScore, -again, -dash, this.spreadScore(after)];
    };
    let best = plans[0], bestKey = null;
    for (const pl of plans) {
      const k = keyOf(pl.after);
      if (!bestKey || GameManager.keyBeats(k, bestKey)) { best = pl; bestKey = k; }
    }
    return best;
  }
  // hubs（このターン まんなかに なる人）の ものさし：hubGap は そのあとの まんなかの 回数の 差、hubScore は まんなかの人の ⭐ の 合計
  hubCost(hubs) {
    const next = [...this.players].map(([id, p]) => (p.hubCount || 0) + (hubs.has(id) ? 1 : 0));
    let hubScore = 0;
    for (const id of hubs) hubScore += this.players.get(id).score;
    return { hubGap: Math.max(...next) - Math.min(...next), hubScore };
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
  // ラストスパートの 外で はねかえせない 相手なら、まもるの 一部を うつに まわす（pressMix、CPU_PRESS）。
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
    // 同じ ねうちの 相手が 何人か いたら、どの人を ねらうかは 乱数で（まえは いつも 上→下→左→右 の さいしょの人）
    for (const o of rng.shuffle(aligned)) {
      const foe = this.players.get(o.id);
      const theirs = CPU_ACTIONS.filter(t => this.canUse(o.id, t).ok);
      const { mix, value } = GameManager.solveMix(mine.map(x => theirs.map(y => this.duelPayoff(x, y, me, foe, ctx))));
      if (!best || value > best.value + 1e-9) best = { o, mix, value };
    }
    const noise = CPU_NOISE[level];
    const press = !this.isLastSpurt() && this.players.get(best.o.id).ammo < ACTION_COSTS.reflect;
    const mix = (press ? GameManager.pressMix(best.mix, mine, CPU_PRESS[level]) : best.mix).map(x => (1 - noise) * x + noise / mine.length);
    let r = rng.next(), type = mine[mine.length - 1];
    for (let i = 0; i < mine.length; i++) { r -= mix[i]; if (r < 0) { type = mine[i]; break; } }
    if (type !== 'shoot' && type !== 'pierce') return { type };
    const target = level === 'easy' && rng.next() < 0.5 ? rng.pick(aligned) : best.o;
    return { type, direction: target.dir };
  }
  // まぜかた mix（acts の 順）の まもるの tau の わりあいを、うつ（なければ つらぬく）に まわした まぜかた
  static pressMix(mix, acts, tau) {
    const out = [...mix];
    const g = acts.indexOf('guard'), to = acts.includes('shoot') ? acts.indexOf('shoot') : acts.indexOf('pierce');
    if (g < 0 || to < 0) return out;
    const m = out[g] * tau;
    out[g] -= m; out[to] += m;
    return out;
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
  // （わたしの ⭐ − 相手の ⭐）＋（わたしの たまの ねうちの ふえかた − 相手の ふえかた）。2人だけの ターンとして かぞえる。
  // うつ で 当てたら たまが SHOT_HIT_AMMO もどる ぶんも 入れる
  duelPayoff(x, y, me, foe, ctx) {
    const shot = (k) => k === 'shoot' || k === 'pierce';
    const hitOn = (target, shooter) => ctx.hit + (ctx.leaders.has(target.id) && !ctx.leaders.has(shooter.id) ? ctx.bounty : 0);
    let stars = 0, aMe = -ACTION_COSTS[x], aFoe = -ACTION_COSTS[y];
    // うちあい：つらぬく は くだけ、ふつうの弾どうしは 相殺。つらぬく とだけ ぶつかった うつ は そのまま 当たる
    const flies = (k, o) => shot(k) && !(shot(o) && (k === 'pierce' || o === 'shoot'));
    if (flies(x, y)) {
      if (y === 'reflect') stars -= hitOn(me, foe);
      else if (y === 'guard' && x === 'shoot') aFoe += ctx.spurt ? SPURT_BONUS.guardAmmo : 0;
      else { stars += hitOn(foe, me); if (x === 'shoot') aMe += SHOT_HIT_AMMO; }
    }
    if (flies(y, x)) {
      if (x === 'reflect') stars += hitOn(foe, me);
      else if (x === 'guard' && y === 'shoot') aMe += ctx.spurt ? SPURT_BONUS.guardAmmo : 0;
      else { stars -= hitOn(me, foe); if (y === 'shoot') aFoe += SHOT_HIT_AMMO; }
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

if (typeof module !== 'undefined' && module.exports) module.exports = { PLAYER_COLORS, DIRECTIONS, DIR_VEC, ACTION_COSTS, CALM_STAR, BOUNTY_POINTS, SPURT_BONUS, MAX_AMMO, START_AMMO, LAST_SPURT_TURNS, MAX_GUARD_STREAK, SHOWDOWN_CHANCE, GIMMICKS, HAPPENINGS, BIG_STAR_POINTS, SHOT_HIT_AMMO, SeededRandom, TurnResolver, GameManager };
