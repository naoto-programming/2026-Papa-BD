const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../js/engine.js');

test('engine module exports the game classes', () => {
  for (const k of ['SeededRandom', 'TurnResolver', 'GameManager']) assert.equal(typeof E[k], 'function');
  assert.deepEqual(E.DIRECTIONS, ['up', 'down', 'left', 'right']);
  assert.deepEqual(E.ACTION_COSTS, { charge: 0, shoot: 1, guard: 0, reflect: 2 });
  assert.deepEqual([E.MAX_AMMO, E.START_AMMO, E.LAST_SPURT_TURNS, E.MAX_GUARD_STREAK], [3, 1, 2, 2]);
  assert.deepEqual(E.SHOWDOWN_CHANCE, [1, 0.7, 0.45, 0.2, 0]);
});

// ==================== 共通ヘルパー ====================
const { GameManager } = E;
function makeGame(specs, mapSize = 7) {
  const g = new GameManager();
  g.setupGame(specs.map((s, i) => ({ name: s.name || `P${i}`, isCPU: !!s.isCPU })), mapSize, { seed: 'test' });
  specs.forEach((s, i) => {
    const p = g.players.get(`p${i}`);
    p.pos = { ...s.pos };
    if (s.ammo !== undefined) p.ammo = s.ammo;
    if (s.guardStreak !== undefined) p.guardStreak = s.guardStreak;
  });
  return g;
}
const act = (o) => new Map(Object.entries(o));
const key = (p) => `${p.x},${p.y}`;

// ==================== Task 2: 開始設定と移動 ====================
test('setupGame creates players with defaults on distinct cells', () => {
  const g = new GameManager();
  g.setupGame([{ name: 'A', isCPU: false }, { name: 'B', isCPU: true }, { name: 'C', isCPU: false }], 5, { seed: 's1', maxTurns: 10 });
  const ps = [...g.players.values()];
  assert.deepEqual(ps.map(p => [p.id, p.name, p.isCPU, p.ammo, p.score, p.guardStreak]),
    [['p0','A',false,1,0,0], ['p1','B',true,1,0,0], ['p2','C',false,1,0,0]]);
  assert.equal(new Set(ps.map(p => key(p.pos))).size, 3);
  assert.equal(g.maxTurns, 10);
});

test('setupGame with the same seed gives the same positions', () => {
  const defs = [{ name: 'A', isCPU: false }, { name: 'B', isCPU: false }];
  const a = new GameManager(); a.setupGame(defs, 7, { seed: 'same' });
  const t0 = Date.now(); while (Date.now() === t0) { /* 時刻が変わっても同じ配置になることを確かめる */ }
  const b = new GameManager(); b.setupGame(defs, 7, { seed: 'same' });
  assert.deepEqual([...a.players.values()].map(p => p.pos), [...b.players.values()].map(p => p.pos));
});

test('applyMoves moves each player once and resolveTurn does not move', () => {
  const g = makeGame([{ pos: { x: 1, y: 1 } }, { pos: { x: 5, y: 5 } }]);
  const moved = g.applyMoves(new Map([['p0', { dir: 'right', dist: 2 }], ['p1', { dir: 'up', dist: 1 }]]));
  assert.deepEqual(g.players.get('p0').pos, { x: 3, y: 1 });
  assert.deepEqual(g.players.get('p1').pos, { x: 5, y: 4 });
  assert.equal(moved.size, 2);
  g.resolveTurn(new Map());
  assert.deepEqual(g.players.get('p0').pos, { x: 3, y: 1 });
  assert.deepEqual(g.players.get('p1').pos, { x: 5, y: 4 });
});

test('applyMoves never puts two players on one cell (chain conflict)', () => {
  const g = makeGame([{ pos: { x: 0, y: 0 } }, { pos: { x: 1, y: 0 } }, { pos: { x: 1, y: 1 } }], 5);
  g.applyMoves(new Map([['p0', { dir: 'right', dist: 1 }], ['p1', { dir: 'down', dist: 1 }], ['p2', { dir: 'up', dist: 1 }]]));
  assert.equal(new Set([...g.players.values()].map(p => key(p.pos))).size, 3);
});

test('applyMoves keeps everyone on distinct cells (6 players, 5x5)', () => {
  for (let s = 0; s < 26; s++) {
    const g = new GameManager();
    g.setupGame(Array.from({ length: 6 }, (_, i) => ({ name: `P${i}`, isCPU: true })), 5, { seed: 'seed' + s });
    for (let t = 0; t < 30; t++) {
      g.applyMoves(g.computeAutoMoves());
      const cells = [...g.players.values()].map(p => p.pos);
      assert.equal(new Set(cells.map(key)).size, 6, `seed${s} turn${t}`);
      for (const c of cells) assert.ok(c.x >= 0 && c.x < 5 && c.y >= 0 && c.y < 5);
      g.currentTurn++;
    }
  }
});

test('computeAutoMoves never plans a move off the board', () => {
  for (let s = 0; s < 50; s++) {
    const g = new GameManager();
    g.setupGame(Array.from({ length: 4 }, (_, i) => ({ name: `P${i}`, isCPU: true })), 5, { seed: 'w' + s });
    for (const [id, m] of g.computeAutoMoves()) {
      const p = g.players.get(id).pos, v = E.DIR_VEC[m.dir];
      const nx = p.x + v.x * m.dist, ny = p.y + v.y * m.dist;
      assert.ok(nx >= 0 && nx < 5 && ny >= 0 && ny < 5, `seed w${s} ${id}`);
    }
  }
});

// ==================== Task 3: 弾の判定と結果データ ====================
test('head-on shots cancel at even distance', () => {
  const g = makeGame([{ pos: { x: 0, y: 3 } }, { pos: { x: 4, y: 3 } }]);
  const r = g.resolveTurn(act({ p0: { type: 'shoot', direction: 'right' }, p1: { type: 'shoot', direction: 'left' } }));
  assert.equal(r.hits.length, 0);
  assert.deepEqual(r.clashes.map(c => [c.x, c.y]), [[2, 3]]);
  assert.ok(r.bulletTrails.every(t => t.end === 'clash'));
});

test('head-on shots cancel at odd distance and when adjacent', () => {
  for (const [bx, mid] of [[3, 1.5], [1, 0.5]]) {
    const g = makeGame([{ pos: { x: 0, y: 3 } }, { pos: { x: bx, y: 3 } }]);
    const r = g.resolveTurn(act({ p0: { type: 'shoot', direction: 'right' }, p1: { type: 'shoot', direction: 'left' } }));
    assert.equal(r.hits.length, 0, `distance ${bx}`);
    assert.deepEqual(r.clashes.map(c => [c.x, c.y]), [[mid, 3]]);
  }
});

test('two shooters hitting the same target on the same step both score', () => {
  const g = makeGame([{ pos: { x: 0, y: 3 } }, { pos: { x: 3, y: 3 } }, { pos: { x: 3, y: 0 } }]);
  const r = g.resolveTurn(act({ p0: { type: 'shoot', direction: 'right' }, p2: { type: 'shoot', direction: 'down' }, p1: { type: 'charge' } }));
  assert.deepEqual(r.hits.map(h => [h.kind, h.shooterId, h.targetId, h.step]).sort(), [['hit','p0','p1',3], ['hit','p2','p1',3]]);
  assert.equal(g.players.get('p0').score, 1);
  assert.equal(g.players.get('p2').score, 1);
  assert.equal(g.players.get('p1').hitCount, 2);
  assert.deepEqual([g.players.get('p0').landedCount, g.players.get('p2').landedCount], [1, 1]);
});

test('guard blocks every incoming bullet', () => {
  const g = makeGame([{ pos: { x: 0, y: 3 } }, { pos: { x: 3, y: 3 } }, { pos: { x: 3, y: 0 } }]);
  const r = g.resolveTurn(act({ p0: { type: 'shoot', direction: 'right' }, p2: { type: 'shoot', direction: 'down' }, p1: { type: 'guard' } }));
  assert.deepEqual(r.hits.map(h => h.kind), ['blocked', 'blocked']);
  assert.equal(g.players.get('p0').score + g.players.get('p2').score, 0);
  assert.equal(g.players.get('p1').ammo, 1);
  assert.equal(g.players.get('p1').blockCount, 2);
});

test('reflect sends the bullet back and the reflector scores', () => {
  const g = makeGame([{ pos: { x: 0, y: 3 } }, { pos: { x: 3, y: 3 }, ammo: 2 }]);
  const r = g.resolveTurn(act({ p0: { type: 'shoot', direction: 'right' }, p1: { type: 'reflect' } }));
  assert.deepEqual(r.hits.map(h => [h.kind, h.targetId, h.shooterId, h.byReflection]),
    [['reflect','p1','p0',false], ['hit','p0','p1',true]]);
  assert.equal(g.players.get('p1').score, 1);
  assert.equal(g.players.get('p0').hitCount, 1);
  assert.equal(r.bulletTrails[0].isReflected, true);
  assert.equal(g.players.get('p1').ammo, 0);
  assert.deepEqual([g.players.get('p1').blockCount, g.players.get('p1').landedCount], [1, 1]);
});

test('a bullet with no target ends at the last cell on the board', () => {
  const g = makeGame([{ pos: { x: 1, y: 3 } }, { pos: { x: 5, y: 5 } }]);
  const r = g.resolveTurn(act({ p0: { type: 'shoot', direction: 'left' } }));
  assert.deepEqual(r.bulletTrails[0].path, [{ x: 1, y: 3 }, { x: 0, y: 3 }]);
  assert.equal(r.bulletTrails[0].end, 'out');
});

test('missing or unaffordable actions become charge', () => {
  const g = makeGame([{ pos: { x: 0, y: 0 }, ammo: 0 }, { pos: { x: 6, y: 6 }, ammo: 1 }]);
  const r = g.resolveTurn(act({ p0: { type: 'shoot', direction: 'right' }, p1: { type: 'reflect' } }));
  assert.equal(r.actions.get('p0').type, 'charge');
  assert.equal(r.actions.get('p1').type, 'charge');
  assert.deepEqual([g.players.get('p0').ammo, g.players.get('p1').ammo], [1, 2]);
  assert.equal(g.currentTurn, 1);
});

// ==================== Task 4: 一直線判定・CPU・順位 ====================
const { SeededRandom } = E;
const aligned4 = () => makeGame([
  { pos: { x: 3, y: 3 } }, { pos: { x: 3, y: 0 } }, { pos: { x: 3, y: 1 } }, { pos: { x: 6, y: 3 } }, { pos: { x: 0, y: 6 } }]);

test('getAlignedOpponents returns the first player in each direction', () => {
  assert.deepEqual(aligned4().getAlignedOpponents('p0'), [{ id: 'p2', dir: 'up', dist: 2 }, { id: 'p3', dir: 'right', dist: 3 }]);
});

test('needsChoice: aligned and something other than charge is usable', () => {
  const g = aligned4();
  const p0 = g.players.get('p0');
  assert.equal(g.needsChoice('p4'), false);
  for (const [ammo, guardStreak, want] of [[1, 0, true], [0, 0, true], [0, 1, true], [1, 2, true], [0, 2, false]]) {
    Object.assign(p0, { ammo, guardStreak });
    assert.equal(g.needsChoice('p0'), want, `ammo ${ammo} guardStreak ${guardStreak}`);
  }
});

test('CPU charges when no one is aligned', () => {
  const g = aligned4();
  for (let s = 0; s < 100; s++) assert.equal(g.getCPUAction('p4', new SeededRandom('c' + s)).type, 'charge');
});

test('CPU only shoots toward an aligned opponent and never picks an action it cannot use', () => {
  for (const diff of ['easy', 'normal', 'hard']) {
    const g = aligned4(); g.cpuDifficulty = diff;
    for (let s = 0; s < 200; s++) {
      for (const ammo of [0, 1, 2, 3]) for (const guardStreak of [0, 1, 2]) {
        Object.assign(g.players.get('p0'), { ammo, guardStreak });
        const a = g.getCPUAction('p0', new SeededRandom(`${diff}${s}${ammo}${guardStreak}`));
        if (a.type === 'shoot') assert.ok(['up', 'right'].includes(a.direction));
        assert.ok(g.canUse('p0', a.type).ok, `${diff} ammo ${ammo} guardStreak ${guardStreak}: ${a.type}`);
        assert.equal(g.normalizeAction('p0', a).type, a.type);
      }
    }
  }
});

test('CPU does not charge when its たま is full', () => {
  for (const diff of ['easy', 'normal', 'hard']) {
    const g = aligned4(); g.cpuDifficulty = diff;
    g.players.get('p0').ammo = 3;
    for (let s = 0; s < 200; s++) assert.notEqual(g.getCPUAction('p0', new SeededRandom('f' + diff + s)).type, 'charge');
  }
});

test('hard CPU does not defend when no aligned opponent can shoot', () => {
  const g = aligned4(); g.cpuDifficulty = 'hard';
  g.players.get('p2').ammo = 0; g.players.get('p3').ammo = 0; g.players.get('p0').ammo = 3;
  for (let s = 0; s < 200; s++) assert.ok(!['guard', 'reflect'].includes(g.getCPUAction('p0', new SeededRandom('h' + s)).type));
});

test('getRankings gives equal ranks to equal scores', () => {
  const g = makeGame([{ pos: { x: 0, y: 0 } }, { pos: { x: 1, y: 1 } }, { pos: { x: 2, y: 2 } }, { pos: { x: 3, y: 3 } }]);
  [3, 1, 3, 0].forEach((sc, i) => { g.players.get(`p${i}`).score = sc; });
  assert.deepEqual(g.getRankings().map(r => [r.player.id, r.rank]), [['p0', 1], ['p2', 1], ['p1', 3], ['p3', 4]]);
});

// ==================== パーティ版のルール ====================
test('charge adds one たま up to 3', () => {
  const g = makeGame([{ pos: { x: 0, y: 0 }, ammo: 3 }, { pos: { x: 6, y: 6 }, ammo: 1 }]);
  const r = g.resolveTurn(new Map());
  assert.deepEqual([g.players.get('p0').ammo, g.players.get('p1').ammo], [3, 2]);
  assert.deepEqual([r.ammoChanges.get('p0') || 0, r.ammoChanges.get('p1')], [0, 1]);
});

test('shoot costs 1 たま and reflect costs 2', () => {
  const g = makeGame([{ pos: { x: 0, y: 3 }, ammo: 2 }, { pos: { x: 3, y: 3 }, ammo: 2 }]);
  const r = g.resolveTurn(act({ p0: { type: 'shoot', direction: 'right' }, p1: { type: 'reflect' } }));
  assert.deepEqual([g.players.get('p0').ammo, g.players.get('p1').ammo], [1, 0]);
  assert.deepEqual([r.ammoChanges.get('p0'), r.ammoChanges.get('p1')], [-1, -2]);
});

test('guard up to two turns in a row; the third becomes charge', () => {
  const g = makeGame([{ pos: { x: 0, y: 0 } }, { pos: { x: 6, y: 6 } }]);
  const types = [];
  for (let t = 0; t < 4; t++) types.push(g.resolveTurn(act({ p0: { type: 'guard' } })).actions.get('p0').type);
  assert.deepEqual(types, ['guard', 'guard', 'charge', 'guard']);
});

test('canUse says why an action cannot be used', () => {
  const g = makeGame([{ pos: { x: 0, y: 0 }, ammo: 1 }, { pos: { x: 6, y: 6 } }]);
  assert.deepEqual(g.canUse('p0', 'shoot'), { ok: true, reason: null });
  assert.deepEqual(g.canUse('p0', 'reflect'), { ok: false, reason: 'ammo' });
  assert.deepEqual(g.canUse('p0', 'charge'), { ok: true, reason: null });
  g.resolveTurn(act({ p0: { type: 'guard' } }));
  assert.deepEqual(g.canUse('p0', 'guard'), { ok: true, reason: null });
  g.resolveTurn(act({ p0: { type: 'guard' } }));
  assert.deepEqual(g.canUse('p0', 'guard'), { ok: false, reason: 'tired' });
});

test('the last two turns double the stars and power up the shot: a hit is worth 3', () => {
  const g = makeGame([{ pos: { x: 0, y: 3 } }, { pos: { x: 3, y: 3 } }]);
  g.maxTurns = 8;
  g.currentTurn = 5;
  assert.deepEqual([g.pointMultiplier(), g.isLastSpurt()], [1, false]);
  g.currentTurn = 6;
  assert.deepEqual([g.pointMultiplier(), g.isLastSpurt()], [2, true]);
  const r = g.resolveTurn(act({ p0: { type: 'shoot', direction: 'right' } }));
  assert.equal(r.multiplier, 2);
  assert.equal(r.spurt, true);
  assert.equal(r.hits[0].points, 3);
  assert.equal(g.players.get('p0').score, 3);
});

// ==================== ラストスパートの わざ パワーアップ ====================
const spurtGame = (specs) => { const g = makeGame(specs); g.maxTurns = 8; g.currentTurn = 6; return g; };

test('SPURT_BONUS lists the power-ups', () => {
  assert.deepEqual(E.SPURT_BONUS, { chargeGain: 2, hitPoints: 3, guardPoints: 1, reflectCost: 1 });
});

test('last spurt: charging gives 2 ammo, up to the maximum', () => {
  const g = spurtGame([{ pos: { x: 0, y: 0 }, ammo: 0 }, { pos: { x: 4, y: 4 }, ammo: 2 }]);
  const r = g.resolveTurn(act({}));
  assert.deepEqual([g.players.get('p0').ammo, g.players.get('p1').ammo], [2, 3]);
  assert.deepEqual([r.ammoChanges.get('p0'), r.ammoChanges.get('p1')], [2, 1]);
});

test('last spurt: a reflected hit is worth 3 as well', () => {
  const g = spurtGame([{ pos: { x: 0, y: 3 } }, { pos: { x: 3, y: 3 }, ammo: 2 }]);
  const r = g.resolveTurn(act({ p0: { type: 'shoot', direction: 'right' }, p1: { type: 'reflect' } }));
  const hit = r.hits.find(h => h.kind === 'hit');
  assert.ok(hit && hit.byReflection);
  assert.equal(hit.points, 3);
  assert.equal(g.players.get('p1').score, 3);
});

test('last spurt: blocking a bullet with まもる earns 1 star; outside the spurt it earns none', () => {
  const g = spurtGame([{ pos: { x: 0, y: 3 } }, { pos: { x: 3, y: 3 } }]);
  const r = g.resolveTurn(act({ p0: { type: 'shoot', direction: 'right' }, p1: { type: 'guard' } }));
  const block = r.hits.find(h => h.kind === 'blocked');
  assert.equal(block.points, 1);
  assert.equal(g.players.get('p1').score, 1);
  const calm = makeGame([{ pos: { x: 0, y: 3 } }, { pos: { x: 3, y: 3 } }]);
  const r2 = calm.resolveTurn(act({ p0: { type: 'shoot', direction: 'right' }, p1: { type: 'guard' } }));
  assert.equal(r2.hits.find(h => h.kind === 'blocked').points, 0);
  assert.equal(calm.players.get('p1').score, 0);
  assert.equal(r2.spurt, false);
});

test('last spurt: はねかえす costs only 1 ammo', () => {
  const g = spurtGame([{ pos: { x: 0, y: 3 } }, { pos: { x: 3, y: 3 }, ammo: 1 }]);
  assert.equal(g.costOf('reflect'), 1);
  assert.deepEqual(g.canUse('p1', 'reflect'), { ok: true, reason: null });
  const r = g.resolveTurn(act({ p1: { type: 'reflect' } }));
  assert.equal(r.actions.get('p1').type, 'reflect');
  assert.equal(g.players.get('p1').ammo, 0);
  const calm = makeGame([{ pos: { x: 0, y: 3 } }, { pos: { x: 3, y: 3 }, ammo: 1 }]);
  assert.equal(calm.costOf('reflect'), 2);
  assert.deepEqual(calm.canUse('p1', 'reflect'), { ok: false, reason: 'ammo' });
});

test('mapSizeFor picks the board size from the number of players', () => {
  assert.deepEqual([2, 3, 4, 5, 6].map(n => GameManager.mapSizeFor(n)), [5, 6, 6, 7, 7]);
});

// ==================== パーティ版の仕掛け ====================
const humans = (n) => Array.from({ length: n }, (_, i) => ({ name: `P${i}`, isCPU: false }));
const positions = (g) => new Map([...g.players].map(([id, p]) => [id, { ...p.pos }]));

const anyoneInLine = (g) => [...g.players.keys()].some(id => g.getAlignedOpponents(id).length > 0);
// 2人で8ターンを games 回。向かい合ったターンの数と、さいごのターンより前で向かい合いが続いた最長回数、
// さいごのターンに向かい合った試合の数を数える（さいごのターンは必ず向かい合うので、続いた回数には入れない）
const playGames = (games, n = 2, size = 5) => {
  let turns = 0, showdown = 0, longest = 0, finals = 0;
  for (let s = 0; s < games; s++) {
    const g = new GameManager();
    g.setupGame(humans(n), size, { seed: `sd${n}_${s}`, maxTurns: 8 });
    let run = 0;
    for (let t = 0; t < 8; t++) {
      g.applyMoves(g.computeAutoMoves());
      turns++;
      const inLine = anyoneInLine(g);
      if (inLine) showdown++;
      if (t === 7) { if (inLine) finals++; } else if (inLine) longest = Math.max(longest, ++run); else run = 0;
      g.currentTurn++;
    }
  }
  return { turns, showdown, longest, finals };
};
const showdownRateAfterStreak = (streak, seeds = 600) => {
  let showdown = 0;
  for (let s = 0; s < seeds; s++) {
    const g = new GameManager();
    g.setupGame(humans(2), 5, { seed: `st${streak}_${s}`, maxTurns: 8 });
    g.showdownStreak = streak;
    g.applyMoves(g.computeAutoMoves());
    if (anyoneInLine(g)) showdown++;
  }
  return showdown / seeds;
};

// 2026-12-20 ユーザーの希望「向かい合う確率を少し高めて」で 50・25・10% から 70・45・20% に（4回続いたら 0% はそのまま）
test('showdown chance falls with the streak: 100, 70, 45, 20, 0 percent', () => {
  const within = (streak, lo, hi) => { const r = showdownRateAfterStreak(streak); assert.ok(r >= lo && r <= hi, `streak ${streak}: ${r}`); };
  within(0, 0.95, 1);
  within(1, 0.62, 0.78);
  within(2, 0.37, 0.53);
  within(3, 0.13, 0.27);
  assert.equal(showdownRateAfterStreak(4), 0);
  assert.equal(showdownRateAfterStreak(5), 0);
});

// 散らばるようにしても、何も起きなかったターンの次は ほぼ向かい合う。
// 9×9 で たて・よこ どちらも5マス以上はなれていると、ふつうの移動では1ターンで並べないので 9割を下限にする
// （近づく をやめる前は 5×5 98%・7×7 92%・9×9 83% だった）
test('spreading out does not stop showdowns: 2 players still face off after a calm turn', () => {
  for (const [size, min] of [[5, 0.98], [7, 0.95], [9, 0.9]]) {
    let showdown = 0;
    for (let s = 0; s < 300; s++) {
      const g = new GameManager();
      g.setupGame(humans(2), size, { seed: `wide${s}`, maxTurns: 8 });
      g.currentTurn = s % 3; // 3ターン目（はなれる ターン）もふくめて見る
      g.applyMoves(g.computeAutoMoves());
      if (anyoneInLine(g)) showdown++;
    }
    assert.ok(showdown / 300 >= min, `${size}x${size}: ${showdown}/300`);
  }
});

test('applyMoves counts, for each player, the turns spent facing someone', () => {
  const g = makeGame([{ pos: { x: 0, y: 0 } }, { pos: { x: 3, y: 0 } }, { pos: { x: 5, y: 5 }, isCPU: true }], 7);
  const faces = () => [...g.players.values()].map(p => p.faceCount);
  assert.deepEqual(faces(), [0, 0, 0]);
  g.applyMoves(new Map());
  assert.deepEqual(faces(), [1, 1, 0]);
  g.players.get('p2').pos = { x: 3, y: 5 };
  g.applyMoves(new Map());
  assert.deepEqual(faces(), [2, 2, 1]);
});

// 何人でも、ひとりひとりが向かい合うターンの数を 8ターンで数える（人間と CPU の まぜかたも いろいろ）
const FACE_CASES = [[3, 6, 3], [3, 6, 1], [4, 6, 4], [4, 6, 1], [5, 7, 5], [6, 7, 6], [6, 7, 2], [4, 9, 4]];
const faceCounts = (n, size, humanCount, games) => {
  const out = [];
  for (let s = 0; s < games; s++) {
    const g = new GameManager();
    const defs = Array.from({ length: n }, (_, i) => ({ name: `P${i}`, isCPU: i >= humanCount }));
    g.setupGame(defs, size, { seed: `face${n}_${size}_${humanCount}_${s}`, maxTurns: 8 });
    const count = new Map([...g.players.keys()].map(id => [id, 0]));
    for (let t = 0; t < 8; t++) {
      g.applyMoves(g.computeAutoMoves());
      for (const id of g.players.keys()) if (g.getAlignedOpponents(id).length) count.set(id, count.get(id) + 1);
      g.currentTurn++;
    }
    out.push([...count.values()]);
  }
  return out;
};

// 2026-12-20 ユーザーの希望「全員が同じくらいの数向き合うようにして」。
// 以前は 1試合で いちばん多い人と少ない人の差が 平均 2〜3.5ターン、3ターン以上の差が 4〜8割の試合であった
test('everyone faces off about the same number of times in a game', () => {
  for (const [n, size, h] of FACE_CASES) {
    const games = faceCounts(n, size, h, 100);
    const gaps = games.map(c => Math.max(...c) - Math.min(...c));
    const mean = gaps.reduce((a, b) => a + b, 0) / gaps.length;
    const wide = gaps.filter(d => d >= 3).length;
    assert.ok(mean <= 1, `${n} players (${h} human) on ${size}x${size}: mean gap ${mean}`);
    assert.ok(wide <= 3, `${n} players (${h} human) on ${size}x${size}: ${wide} games with a gap of 3 or more`);
  }
});

// 何人でも、ひとりひとりが向かい合うのは だいたい 4ターンに3回。いちばん少ない人も 6割以上
// （以前は 3人以上だと ひとりあたり 約5割、いちばん少ない人は 3〜4割）
test('each player faces someone on most turns, whatever the number of players', () => {
  for (const [n, size, h] of FACE_CASES) {
    const games = faceCounts(n, size, h, 100);
    const rate = games.flat().reduce((a, b) => a + b, 0) / (games.length * n * 8);
    const least = games.reduce((a, c) => a + Math.min(...c), 0) / (games.length * 8);
    assert.ok(rate >= 0.65 && rate <= 0.85, `${n} players (${h} human) on ${size}x${size}: rate ${rate}`);
    assert.ok(least >= 0.6, `${n} players (${h} human) on ${size}x${size}: least ${least}`);
  }
});

test('applyMoves counts consecutive showdown turns in showdownStreak', () => {
  const g = makeGame([{ pos: { x: 0, y: 0 } }, { pos: { x: 3, y: 0 } }], 5);
  assert.equal(g.showdownStreak, 0);
  g.applyMoves(new Map());
  assert.equal(g.showdownStreak, 1);
  g.applyMoves(new Map());
  assert.equal(g.showdownStreak, 2);
  g.players.get('p1').pos = { x: 3, y: 2 };
  g.applyMoves(new Map());
  assert.equal(g.showdownStreak, 0);
});

test('two-player games: never 5 showdown turns in a row before the final turn, which always is one', () => {
  const { turns, showdown, longest, finals } = playGames(200);
  const rate = showdown / turns;
  assert.ok(longest <= 4, `longest run ${longest}`);
  assert.equal(finals, 200);
  // 50・25・10% のころは 約 0.69。70・45・20% で 約 0.75（4回続いたら休むので 0.8 より上には ならない）
  assert.ok(rate >= 0.72 && rate <= 0.8, `${showdown}/${turns}`);
});

// ==================== さいごのターンは必ず向かい合う ====================
// さいごのターンの移動を決めて動かし、人間の誰かが一直線に並んだか
const finalTurnShowdown = (g) => { g.currentTurn = g.maxTurns - 1; g.applyMoves(g.computeAutoMoves()); return g.humansInLine(); };
const onBoardAndApart = (g) => {
  const ps = [...g.players.values()];
  return ps.every(p => p.pos.x >= 0 && p.pos.x < g.mapSize && p.pos.y >= 0 && p.pos.y < g.mapSize)
    && new Set(ps.map(p => key(p.pos))).size === ps.length;
};

test('isFinalTurn is true only on the last turn', () => {
  const g = new GameManager();
  g.setupGame(humans(2), 5, { seed: 'fin', maxTurns: 8 });
  const finals = [];
  for (let t = 0; t < 8; t++) { g.currentTurn = t; if (g.isFinalTurn()) finals.push(t); }
  assert.deepEqual(finals, [7]);
});

test('the final turn always has a showdown, even after 4 showdowns in a row', () => {
  for (const n of [2, 3, 4, 6]) for (const size of [5, 7, 9]) for (let s = 0; s < 60; s++) {
    const g = new GameManager();
    g.setupGame(humans(n), size, { seed: `fin${n}_${size}_${s}`, maxTurns: 8 });
    g.showdownStreak = 4;
    assert.ok(finalTurnShowdown(g), `players ${n}, size ${size}, seed ${s}`);
    assert.ok(onBoardAndApart(g), `players ${n}, size ${size}, seed ${s}`);
  }
});

test('the final showdown counts humans: 1 human and 5 CPUs on 9x9', () => {
  const defs = [{ name: 'H', isCPU: false }, ...Array.from({ length: 5 }, (_, i) => ({ name: `C${i}`, isCPU: true }))];
  for (let s = 0; s < 60; s++) {
    const g = new GameManager();
    g.setupGame(defs, 9, { seed: `fincpu${s}`, maxTurns: 6 });
    g.showdownStreak = 4;
    assert.ok(finalTurnShowdown(g), `seed ${s}`);
    assert.ok(g.getAlignedOpponents('p0').length > 0, `seed ${s}: the human is not in line`);
  }
});

test('the final turn faces off even from opposite corners of a 9x9 board, the same way every time', () => {
  const run = () => {
    const g = makeGame([{ pos: { x: 0, y: 0 } }, { pos: { x: 8, y: 8 } }], 9);
    g.maxTurns = 8;
    g.showdownStreak = 4;
    assert.ok(finalTurnShowdown(g));
    assert.ok(onBoardAndApart(g));
    return positions(g);
  };
  assert.deepEqual(run(), run());
});

// さいごのターンは、CPU もふくめて全員が誰かと一直線に並ぶ（2026-12-20 ユーザーの希望「最後に対戦していないプレイヤーがいる」）
const everyoneInLine = (g) => [...g.players.keys()].every(id => g.getAlignedOpponents(id).length > 0);

test('the final turn lines up every player with someone, CPUs too', () => {
  for (const n of [2, 3, 4, 5, 6]) for (const size of [5, 6, 7, 9]) for (let s = 0; s < 40; s++) {
    const defs = Array.from({ length: n }, (_, i) => ({ name: `P${i}`, isCPU: i % 2 === 1 }));
    const g = new GameManager();
    g.setupGame(defs, size, { seed: `all${n}_${size}_${s}`, maxTurns: 8 });
    g.showdownStreak = 4;
    g.currentTurn = 7;
    g.applyMoves(g.computeAutoMoves());
    assert.ok(everyoneInLine(g), `players ${n}, size ${size}, seed ${s}`);
    assert.ok(onBoardAndApart(g), `players ${n}, size ${size}, seed ${s}`);
  }
});

test('the final turn lines everyone up even when they start scattered, the same way every time', () => {
  const run = () => {
    const g = makeGame([{ pos: { x: 0, y: 0 } }, { pos: { x: 8, y: 8 } }, { pos: { x: 4, y: 2 } }, { pos: { x: 2, y: 6 } }, { pos: { x: 6, y: 4 } }], 9);
    g.maxTurns = 8;
    g.currentTurn = 7;
    g.applyMoves(g.computeAutoMoves());
    assert.ok(everyoneInLine(g));
    assert.ok(onBoardAndApart(g));
    return positions(g);
  };
  assert.deepEqual(run(), run());
});

// 駒が一か所に固まらない：となりの駒までの距離の平均が、ばらばらに置いたときとほぼ同じかそれ以上
const nearestMean = (ps) => ps.reduce((sum, p) => sum + Math.min(...ps.filter(q => q !== p).map(q => Math.abs(q.x - p.x) + Math.abs(q.y - p.y))), 0) / ps.length;
test('pieces spread over the board instead of bunching up', () => {
  for (const [n, size] of [[2, 5], [3, 6], [4, 6], [6, 7], [2, 9], [4, 9]]) {
    let moved = 0, random = 0;
    for (let s = 0; s < 150; s++) {
      const g = new GameManager();
      g.setupGame(humans(n), size, { seed: `spread${n}_${size}_${s}`, maxTurns: 8 });
      for (let t = 0; t < 7; t++) {
        g.applyMoves(g.computeAutoMoves());
        g.currentTurn++;
        moved += nearestMean([...g.players.values()].map(p => p.pos));
      }
      const cells = [];
      for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) cells.push({ x, y });
      random += 7 * nearestMean(new SeededRandom(`rnd${n}_${size}_${s}`).shuffle(cells).slice(0, n));
    }
    assert.ok(moved >= random * 0.95, `${n} players on ${size}x${size}: ${(moved / 1050).toFixed(2)} vs random ${(random / 1050).toFixed(2)}`);
  }
});

test('getShowdownPairs lists each facing pair once, in seat order, nearest only', () => {
  const g = makeGame([
    { pos: { x: 0, y: 0 } }, { pos: { x: 3, y: 0 } }, { pos: { x: 3, y: 4 } }, { pos: { x: 6, y: 6 } }, { pos: { x: 5, y: 0 } },
  ], 7);
  // p0→p1（よこ）、p1→p4（よこ、p0 と p4 の間には p1 がいる）、p1→p2（たて）
  assert.deepEqual(g.getShowdownPairs(), [['p0', 'p1'], ['p1', 'p2'], ['p1', 'p4']]);
  g.players.get('p1').pos = { x: 2, y: 2 };
  g.players.get('p4').pos = { x: 5, y: 3 };
  assert.deepEqual(g.getShowdownPairs(), []);
});

test('computeAutoMoves is deterministic for a seed', () => {
  const run = () => { const g = new GameManager(); g.setupGame(humans(3), 6, { seed: 'det' }); return [...g.computeAutoMoves()]; };
  assert.deepEqual(run(), run());
});

test('setupGame places stars on empty, distinct cells', () => {
  for (let s = 0; s < 30; s++) {
    const g = new GameManager();
    g.setupGame(humans(6), 5, { seed: 'st' + s });
    const occupied = new Set([...g.players.values()].map(p => key(p.pos)));
    const cells = g.stars.map(key);
    assert.equal(cells.length, GameManager.starCountFor(5));
    assert.equal(new Set(cells).size, cells.length);
    assert.ok(cells.every(c => !occupied.has(c)), `seed st${s}`);
  }
});

test('walking over or landing on a star picks it up', () => {
  const g = makeGame([{ pos: { x: 0, y: 0 } }, { pos: { x: 4, y: 4 } }], 5);
  g.stars = [{ x: 1, y: 0 }, { x: 4, y: 3 }];
  const prev = positions(g);
  g.applyMoves(new Map([['p0', { dir: 'right', dist: 2 }], ['p1', { dir: 'up', dist: 1 }]]));
  const { pickups } = g.collectStars(prev);
  assert.deepEqual(pickups.map(k => [k.id, k.pos.x, k.pos.y, k.points]), [['p0', 1, 0, 1], ['p1', 4, 3, 1]]);
  assert.deepEqual([g.players.get('p0').score, g.players.get('p0').pickupCount], [1, 1]);
});

test('stars are worth double in the last spurt', () => {
  const g = makeGame([{ pos: { x: 0, y: 0 } }, { pos: { x: 4, y: 4 } }], 5);
  g.maxTurns = 8; g.currentTurn = 7;
  g.stars = [{ x: 0, y: 1 }];
  const prev = positions(g);
  g.applyMoves(new Map([['p0', { dir: 'down', dist: 1 }]]));
  assert.equal(g.collectStars(prev).pickups[0].points, 2);
  assert.equal(g.players.get('p0').score, 2);
});

test('two players passing one star: only the first in seat order gets it', () => {
  const g = makeGame([{ pos: { x: 0, y: 2 } }, { pos: { x: 1, y: 0 } }], 5);
  g.stars = [{ x: 1, y: 2 }];
  const prev = positions(g);
  g.applyMoves(new Map([['p0', { dir: 'right', dist: 2 }], ['p1', { dir: 'down', dist: 2 }]]));
  assert.deepEqual([g.players.get('p0').pos, g.players.get('p1').pos], [{ x: 2, y: 2 }, { x: 1, y: 2 }]);
  assert.deepEqual(g.collectStars(prev).pickups.map(k => k.id), ['p0']);
  assert.equal(g.players.get('p1').score, 0);
});

test('stars refill and never sit on a player or another star', () => {
  for (let s = 0; s < 50; s++) {
    const g = new GameManager();
    g.setupGame(humans(6), 5, { seed: 'rf' + s });
    for (let t = 0; t < 20; t++) {
      const prev = positions(g);
      g.applyMoves(g.computeAutoMoves());
      const { spawned } = g.collectStars(prev);
      const occupied = new Set([...g.players.values()].map(p => key(p.pos)));
      const cells = g.stars.map(key);
      assert.equal(cells.length, GameManager.starCountFor(5));
      assert.equal(new Set(cells).size, cells.length);
      assert.ok(cells.every(c => !occupied.has(c)), `seed rf${s} turn ${t}`);
      assert.ok(spawned.every(c => cells.includes(key(c))));
      g.currentTurn++;
    }
  }
});

test('a new star never appears where one was just picked up', () => {
  for (let s = 0; s < 100; s++) {
    const g = makeGame([{ pos: { x: 0, y: 0 } }, { pos: { x: 4, y: 4 } }], 5);
    g.seed = 'again' + s;
    g.stars = [{ x: 1, y: 0 }, { x: 0, y: 4 }, { x: 4, y: 0 }, { x: 2, y: 2 }, { x: 3, y: 3 }];
    const prev = positions(g);
    g.applyMoves(new Map([['p0', { dir: 'right', dist: 2 }]]));
    const { pickups, spawned } = g.collectStars(prev);
    assert.equal(pickups.length, 1);
    assert.ok(!spawned.some(c => c.x === 1 && c.y === 0), `seed again${s}: refilled on the cell just picked up`);
  }
});

test('bonus awards go to the most, share ties and skip zeros', () => {
  const g = makeGame([0, 1, 2].map(x => ({ pos: { x, y: 0 } })));
  const set = (id, o) => Object.assign(g.players.get(id), o);
  set('p0', { shotCount: 3, blockCount: 0, hitCount: 1, score: 5 });
  set('p1', { shotCount: 3, blockCount: 0, hitCount: 2, score: 1 });
  set('p2', { shotCount: 1, blockCount: 0, hitCount: 0, score: 0 });
  const awards = g.getBonusAwards();
  assert.deepEqual(awards.map(a => [a.key, a.winners, a.value]), [['shots', ['p0', 'p1'], 3], ['hits', ['p1'], 2]]);
  assert.ok(awards.every(a => a.emoji && a.title && a.desc));
  g.applyBonusAwards();
  assert.deepEqual(['p0', 'p1', 'p2'].map(id => g.players.get(id).score), [6, 3, 0]);
});

test('party balance: stars get picked up now and then', () => {
  for (let n = 2; n <= 6; n++) {
    let turns = 0, picks = 0;
    for (let s = 0; s < 100; s++) {
      const g = new GameManager();
      g.setupGame(humans(n), GameManager.mapSizeFor(n), { seed: `b${n}_${s}`, maxTurns: 8 });
      for (let t = 0; t < 8; t++) {
        const prev = positions(g);
        g.applyMoves(g.computeAutoMoves());
        picks += g.collectStars(prev).pickups.length;
        turns++;
        g.currentTurn++;
      }
    }
    const rate = picks / turns;
    assert.ok(rate >= 0.2 && rate <= 0.8, `${n} players: ${rate.toFixed(2)} pickups per turn`);
  }
});

// ==================== 最終レビューの修正 ====================
test('CPUs choosing in the same turn without an rng argument act independently', () => {
  const g = makeGame([0, 1, 2, 3, 4].map(x => ({ pos: { x, y: 3 }, isCPU: true })));
  let allSame = 0;
  for (let t = 0; t < 300; t++) {
    g.currentTurn = t;
    const types = ['p0', 'p1', 'p2', 'p3', 'p4'].map(id => g.getCPUAction(id).type);
    if (types.every(x => x === types[0])) allSame++;
  }
  assert.ok(allSame < 30, `all five CPUs chose the same action in ${allSame}/300 turns`);
});

test('bullet trails remember who fired them, even after a reflection', () => {
  const g = makeGame([{ pos: { x: 0, y: 3 }, ammo: 1 }, { pos: { x: 4, y: 3 }, ammo: 2 }]);
  const r = g.resolveTurn(act({ p0: { type: 'shoot', direction: 'right' }, p1: { type: 'reflect' } }));
  assert.ok(r.bulletTrails.length > 0);
  for (const tr of r.bulletTrails) assert.equal(tr.firedBy, 'p0', JSON.stringify(tr));
});
