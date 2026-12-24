const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../js/engine.js');

test('engine module exports the game classes', () => {
  for (const k of ['SeededRandom', 'TurnResolver', 'GameManager']) assert.equal(typeof E[k], 'function');
  assert.deepEqual(E.DIRECTIONS, ['up', 'down', 'left', 'right']);
  assert.deepEqual(E.ACTION_COSTS, { charge: 0, shoot: 1, pierce: 2, guard: 0, reflect: 2, star: 1 });
  assert.deepEqual([E.CALM_STAR, E.BOUNTY_POINTS, E.SHOT_HIT_AMMO], [1, 1, 1]);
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

// ==================== つらぬく（2026-12-23 ユーザーの希望「ガードは割れるが リフレクトで跳ね返せる 貫通弾」） ====================
test('つらぬく costs 2 たま, breaks a guard and hits', () => {
  const g = makeGame([{ pos: { x: 0, y: 3 }, ammo: 3 }, { pos: { x: 3, y: 3 } }]);
  const r = g.resolveTurn(act({ p0: { type: 'pierce', direction: 'right' }, p1: { type: 'guard' } }));
  assert.deepEqual(r.hits.map(h => [h.kind, h.shooterId, h.targetId, h.points, !!h.brokeGuard, !!h.pierce]), [['hit', 'p0', 'p1', 1, true, true]]);
  assert.deepEqual(r.guards, ['p1']);
  assert.deepEqual([g.players.get('p0').ammo, g.players.get('p0').score, g.players.get('p0').shotCount, g.players.get('p0').landedCount], [1, 1, 1, 1]);
  assert.deepEqual([g.players.get('p1').hitCount, g.players.get('p1').blockCount, g.players.get('p1').guardStreak], [1, 0, 1]);
  assert.equal(r.bulletTrails[0].pierce, true);
  assert.equal(r.bulletTrails[0].end, 'hit');
});

test('つらぬく hits a player who is not guarding, without breaking anything', () => {
  const g = makeGame([{ pos: { x: 0, y: 3 }, ammo: 2 }, { pos: { x: 3, y: 3 } }]);
  const r = g.resolveTurn(act({ p0: { type: 'pierce', direction: 'right' }, p1: { type: 'charge' } }));
  assert.deepEqual(r.hits.map(h => [h.kind, h.targetId, !!h.brokeGuard]), [['hit', 'p1', false]]);
  assert.equal(g.players.get('p0').score, 1);
});

test('はねかえす sends つらぬく back like any other bullet', () => {
  const g = makeGame([{ pos: { x: 0, y: 3 }, ammo: 2 }, { pos: { x: 3, y: 3 }, ammo: 2 }]);
  const r = g.resolveTurn(act({ p0: { type: 'pierce', direction: 'right' }, p1: { type: 'reflect' } }));
  assert.deepEqual(r.hits.map(h => [h.kind, h.targetId, h.shooterId, h.byReflection]), [['reflect', 'p1', 'p0', false], ['hit', 'p0', 'p1', true]]);
  assert.deepEqual([g.players.get('p0').score, g.players.get('p1').score], [0, 1]);
  assert.equal(r.bulletTrails[0].isReflected, true);
});

// 2026-12-24 ユーザーの希望「貫通弾と弾はぶつかった時に貫通弾のみが爆散して弾はそのまま相手に当たる」
test('つらぬく and a normal shot meet head-on: only つらぬく bursts, and the normal shot flies on and hits', () => {
  // 偶数（あいだの マスで ぶつかる）・奇数（すれちがう）・となり どうし
  for (const [bx, mid] of [[4, 2], [3, 1.5], [1, 0.5]]) {
    const g = makeGame([{ pos: { x: 0, y: 3 }, ammo: 2 }, { pos: { x: bx, y: 3 }, ammo: 1 }]);
    const r = g.resolveTurn(act({ p0: { type: 'pierce', direction: 'right' }, p1: { type: 'shoot', direction: 'left' } }));
    assert.deepEqual(r.clashes.map(c => [c.x, c.y, c.through]), [[mid, 3, ['p1_t0']]], `distance ${bx}`);
    assert.deepEqual(r.hits.map(h => [h.kind, h.shooterId, h.targetId, h.pierce, h.step]), [['hit', 'p1', 'p0', false, bx]], `distance ${bx}`);
    assert.deepEqual(r.bulletTrails.map(t => [t.ownerId, t.pierce, t.end]).sort(), [['p0', true, 'clash'], ['p1', false, 'hit']]);
    assert.deepEqual([g.players.get('p0').score, g.players.get('p1').score], [0, 1]);
  }
});

test('two normal shots still cancel each other, even with つらぬく in the same crash', () => {
  // ふつう 2つ ＋ つらぬく 1つ が おなじ マスに：ぜんぶ きえる
  let g = makeGame([{ pos: { x: 0, y: 3 }, ammo: 1 }, { pos: { x: 4, y: 3 }, ammo: 1 }, { pos: { x: 2, y: 1 }, ammo: 2 }]);
  let r = g.resolveTurn(act({ p0: { type: 'shoot', direction: 'right' }, p1: { type: 'shoot', direction: 'left' }, p2: { type: 'pierce', direction: 'down' } }));
  assert.equal(r.hits.length, 0);
  assert.deepEqual(r.clashes.map(c => [c.x, c.y, c.through]), [[2, 3, []]]);
  assert.ok(r.bulletTrails.every(t => t.end === 'clash'));
  // つらぬく 2つ ＋ ふつう 1つ：ふつうの弾だけ のこって 下の人に 当たる
  g = makeGame([{ pos: { x: 0, y: 3 }, ammo: 2 }, { pos: { x: 4, y: 3 }, ammo: 2 }, { pos: { x: 2, y: 1 }, ammo: 1 }, { pos: { x: 2, y: 5 } }]);
  r = g.resolveTurn(act({ p0: { type: 'pierce', direction: 'right' }, p1: { type: 'pierce', direction: 'left' }, p2: { type: 'shoot', direction: 'down' }, p3: { type: 'charge' } }));
  assert.deepEqual(r.clashes.map(c => [c.x, c.y, c.through]), [[2, 3, ['p2_t0']]]);
  assert.deepEqual(r.hits.map(h => [h.kind, h.shooterId, h.targetId, h.step]), [['hit', 'p2', 'p3', 4]]);
});

// レビューで 見つかったこと：すれちがいで のこった うつ が、おなじ ステップに ほかの うつ と ぶつかって きえても、
// すれちがいの 記録には「そのまま とぶ」（through）と のこっていた
test('a normal shot that survives つらぬく but then meets another normal shot in the same step is not listed as flying on', () => {
  // p0 の うつ と p1 の つらぬく が 2ステップめに すれちがう（つらぬく だけ くだける）。のこった うつ は (2,3) で p2 の うつ と ぶつかる
  const g = makeGame([{ pos: { x: 0, y: 3 }, ammo: 1 }, { pos: { x: 3, y: 3 }, ammo: 2 }, { pos: { x: 2, y: 1 }, ammo: 1 }]);
  const r = g.resolveTurn(act({ p0: { type: 'shoot', direction: 'right' }, p1: { type: 'pierce', direction: 'left' }, p2: { type: 'shoot', direction: 'down' } }));
  assert.deepEqual(r.clashes.map(c => [c.x, c.y, c.step, c.through]), [[1.5, 3, 2, []], [2, 3, 2, []]]);
  assert.equal(r.hits.length, 0);
  assert.ok(r.bulletTrails.every(t => t.end === 'clash'));
});

test('つらぬく and つらぬく meet head-on and both burst', () => {
  const g = makeGame([{ pos: { x: 0, y: 3 }, ammo: 2 }, { pos: { x: 3, y: 3 }, ammo: 2 }]);
  const r = g.resolveTurn(act({ p0: { type: 'pierce', direction: 'right' }, p1: { type: 'pierce', direction: 'left' } }));
  assert.equal(r.hits.length, 0);
  assert.deepEqual(r.clashes.map(c => [c.x, c.y, c.through]), [[1.5, 3, []]]);
});

test('a normal shot that was sent back by はねかえす also flies through つらぬく', () => {
  // p0 の うつ を p1 が はねかえす。もどる弾に p2 の つらぬく が ぶつかる（p2 の弾だけ きえて、p0 に 当たる）
  const g = makeGame([{ pos: { x: 0, y: 3 }, ammo: 1 }, { pos: { x: 2, y: 3 }, ammo: 2 }, { pos: { x: 1, y: 0 }, ammo: 2 }]);
  const r = g.resolveTurn(act({ p0: { type: 'shoot', direction: 'right' }, p1: { type: 'reflect' }, p2: { type: 'pierce', direction: 'down' } }));
  assert.deepEqual(r.hits.map(h => [h.kind, h.shooterId, h.targetId]), [['reflect', 'p0', 'p1'], ['hit', 'p1', 'p0']]);
  assert.deepEqual(r.clashes.map(c => [c.x, c.y, c.through]), [[1, 3, ['p0_t0']]]);
});

test('つらぬく needs 2 たま; with less it becomes ためる', () => {
  const g = makeGame([{ pos: { x: 0, y: 3 }, ammo: 1 }, { pos: { x: 3, y: 3 } }]);
  assert.deepEqual(g.canUse('p0', 'pierce'), { ok: false, reason: 'ammo' });
  assert.equal(g.costOf('pierce'), 2);
  const r = g.resolveTurn(act({ p0: { type: 'pierce', direction: 'right' } }));
  assert.equal(r.actions.get('p0').type, 'charge');
  assert.equal(g.players.get('p0').ammo, 2);
  assert.deepEqual(g.normalizeAction('p0', { type: 'pierce' }), { type: 'charge' });
  assert.deepEqual(g.normalizeAction('p0', { type: 'pierce', direction: 'right' }), { type: 'pierce', direction: 'right' });
});

test('last spurt: breaking a guard with つらぬく is worth 2', () => {
  const g = makeGame([{ pos: { x: 0, y: 3 }, ammo: 2 }, { pos: { x: 3, y: 3 } }]);
  g.maxTurns = 8; g.currentTurn = 7;
  const r = g.resolveTurn(act({ p0: { type: 'pierce', direction: 'right' }, p1: { type: 'guard' } }));
  assert.deepEqual(r.hits.map(h => [h.kind, h.points, !!h.brokeGuard]), [['hit', 2, true]]);
  assert.equal(g.players.get('p0').score, 2);
});

// レビューの指摘：わられた まもるが、同じ ターンの ほかの 弾を ふせいでいた（ラストスパートは たま+1 まで もらえた）
test('a guard broken by つらぬく stops nothing else that turn (no たま for it in the last spurt)', () => {
  const g = makeGame([{ pos: { x: 3, y: 3 }, ammo: 1 }, { pos: { x: 2, y: 3 }, ammo: 2 }, { pos: { x: 5, y: 3 }, ammo: 1 }]);
  g.maxTurns = 8; g.currentTurn = 6;
  const r = g.resolveTurn(act({ p0: { type: 'guard' }, p1: { type: 'pierce', direction: 'right' }, p2: { type: 'shoot', direction: 'left' } }));
  assert.deepEqual(r.hits.map(h => [h.kind, h.shooterId, h.step, !!h.brokeGuard]), [['hit', 'p1', 1, true], ['hit', 'p2', 2, false]]);
  assert.deepEqual([g.players.get('p0').ammo, g.players.get('p0').blockCount, g.players.get('p0').hitCount], [1, 0, 2]);
  assert.equal(g.players.get('p2').score, 2);
});

test('つらぬく and a normal shot reaching a guard on the same step: the guard breaks and both hit', () => {
  // うつ（p1）は 席が 先でも、同じ ステップの つらぬく（p2）で わられた まもるには ふせがれない
  const g = makeGame([{ pos: { x: 3, y: 3 }, ammo: 1 }, { pos: { x: 1, y: 3 }, ammo: 1 }, { pos: { x: 5, y: 3 }, ammo: 2 }]);
  const r = g.resolveTurn(act({ p0: { type: 'guard' }, p1: { type: 'shoot', direction: 'right' }, p2: { type: 'pierce', direction: 'left' } }));
  assert.deepEqual(r.hits.map(h => [h.kind, h.shooterId, h.step, !!h.brokeGuard]), [['hit', 'p2', 2, true], ['hit', 'p1', 2, false]]);
  assert.deepEqual([g.players.get('p0').blockCount, g.players.get('p1').score, g.players.get('p2').score], [0, 1, 1]);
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

// ==================== のんびりターンの ⭐（2026-12-23 盤の ⭐ の かわり） ====================
// ユーザーの指摘「ステージ上に落ちている星だと どうにもならない運要素が出てしまう」。
// だれとも ならんでいない ターンは、ためる（たま +1）か、たま 1こを ⭐ 1こに かえるかを 自分で えらぶ
// （たまが いっぱいなら かえる、0こなら ためる）。ただで ⭐ がもらえると、いつも ⭐ を とるのが いちばん強かった
test('a player lined up with no one may turn 1 たま into ⭐', () => {
  const g = aligned4();
  assert.deepEqual(g.canUse('p4', 'star'), { ok: true, reason: null });
  assert.deepEqual(g.canUse('p0', 'star'), { ok: false, reason: 'aligned' });
  assert.deepEqual(g.normalizeAction('p0', { type: 'star' }), { type: 'charge' });
  const r = g.resolveTurn(act({ p4: { type: 'star' } }));
  assert.deepEqual(r.stars, [{ id: 'p4', points: 1 }]);
  assert.deepEqual([g.players.get('p4').score, g.players.get('p4').ammo, g.players.get('p4').gatherCount], [1, 0, 1]);
  assert.ok(!r.charges.includes('p4'));
  assert.equal(r.ammoChanges.get('p4'), -1);
  // たまが 0こなら かえられない（ためるになる）
  assert.deepEqual(g.canUse('p4', 'star'), { ok: false, reason: 'ammo' });
  assert.deepEqual(g.normalizeAction('p4', { type: 'star' }), { type: 'charge' });
});

test('needsCalmChoice: lined up with no one, with 1 or 2 たま', () => {
  const g = aligned4();
  assert.equal(g.needsCalmChoice('p4'), true);
  assert.equal(g.needsCalmChoice('p0'), false);
  g.players.get('p4').ammo = 2;
  assert.equal(g.needsCalmChoice('p4'), true);
  g.players.get('p4').ammo = 3;
  assert.equal(g.needsCalmChoice('p4'), false);
  g.players.get('p4').ammo = 0;
  assert.equal(g.needsCalmChoice('p4'), false);
});

test('a player lined up with no one and full of たま gets ⭐ on their own', () => {
  const g = aligned4();
  g.players.get('p4').ammo = 3;
  g.players.get('p0').ammo = 3;
  assert.deepEqual(g.normalizeAction('p4', undefined), { type: 'star' });
  assert.deepEqual(g.normalizeAction('p4', { type: 'charge' }), { type: 'star' });
  // ならんでいる人は たまが いっぱいでも ためる（⭐ には ならない）
  assert.deepEqual(g.normalizeAction('p0', { type: 'charge' }), { type: 'charge' });
  const r = g.resolveTurn(act({}));
  assert.deepEqual(r.stars, [{ id: 'p4', points: 1 }]);
  assert.deepEqual([g.players.get('p4').score, g.players.get('p4').ammo], [1, 2]);
});

test('setupGame puts no stars on the board', () => {
  const g = new GameManager();
  g.setupGame([0, 1, 2, 3].map(i => ({ name: `P${i}` })), 6, { seed: 'nostars', gimmicks: { bigStar: true, ammoBox: true, happening: true } });
  assert.ok(!('stars' in g));
  assert.equal(typeof g.collectStars, 'undefined');
});

test('CPU on a calm turn takes たま when empty and ⭐ when it has plenty', () => {
  for (const diff of ['easy', 'normal', 'hard']) {
    const g = aligned4(); g.cpuDifficulty = diff;
    const pick = (ammo, s) => { g.players.get('p4').ammo = ammo; return g.getCPUAction('p4', new SeededRandom(`calm${diff}${ammo}${s}`)).type; };
    for (let s = 0; s < 100; s++) {
      assert.equal(pick(0, s), 'charge', diff);
      assert.equal(pick(3, s), 'star', diff);
      assert.ok(['charge', 'star'].includes(pick(1, s)), diff);
      assert.ok(['charge', 'star'].includes(pick(2, s)), diff);
    }
  }
});

// ==================== 1いに あてると ⭐+1（2026-12-23 ゲームバランス） ====================
// ターンの はじめに 1い（全員 同点の ときは なし）だった人に、1いでない人が 当てると ⭐ +BOUNTY_POINTS
test('hitting the leader earns 1 more star', () => {
  const g = makeGame([{ pos: { x: 0, y: 3 } }, { pos: { x: 3, y: 3 } }, { pos: { x: 6, y: 0 } }]);
  g.players.get('p1').score = 2;
  const r = g.resolveTurn(act({ p0: { type: 'shoot', direction: 'right' } }));
  assert.deepEqual(r.hits.map(h => [h.kind, h.shooterId, h.targetId, h.points, h.bounty]), [['hit', 'p0', 'p1', 2, 1]]);
  assert.equal(g.players.get('p0').score, 2);
  assert.deepEqual(r.leaders, ['p1']);
});

test('no extra star for hitting someone who is not the leader, or when everyone is tied', () => {
  let g = makeGame([{ pos: { x: 0, y: 3 }, ammo: 1 }, { pos: { x: 3, y: 3 } }]);
  g.players.get('p0').score = 2;
  let r = g.resolveTurn(act({ p0: { type: 'shoot', direction: 'right' } }));
  assert.deepEqual(r.hits.map(h => [h.points, h.bounty]), [[1, 0]]);
  g = makeGame([{ pos: { x: 0, y: 3 } }, { pos: { x: 3, y: 3 } }]);
  r = g.resolveTurn(act({ p0: { type: 'shoot', direction: 'right' } }));
  assert.deepEqual(r.hits.map(h => [h.points, h.bounty]), [[1, 0]]);
  assert.deepEqual(r.leaders, []);
  // 1いどうし（同点の 1い）は なし
  g = makeGame([{ pos: { x: 0, y: 3 } }, { pos: { x: 3, y: 3 } }, { pos: { x: 6, y: 0 } }]);
  g.players.get('p0').score = 2; g.players.get('p1').score = 2;
  r = g.resolveTurn(act({ p0: { type: 'shoot', direction: 'right' } }));
  assert.deepEqual(r.hits.map(h => [h.points, h.bounty]), [[1, 0]]);
  assert.deepEqual(r.leaders, ['p0', 'p1']);
});

test('the leader bonus counts for はねかえす and つらぬく, adds to the spurt 2, and doubles with ほし 2ばい', () => {
  // 1いが うった弾を はねかえして 当てた
  let g = makeGame([{ pos: { x: 0, y: 3 } }, { pos: { x: 3, y: 3 }, ammo: 2 }]);
  g.players.get('p0').score = 1;
  let r = g.resolveTurn(act({ p0: { type: 'shoot', direction: 'right' }, p1: { type: 'reflect' } }));
  assert.deepEqual(r.hits.filter(h => h.kind === 'hit').map(h => [h.shooterId, h.points, h.bounty]), [['p1', 2, 1]]);
  // ラストスパートで 1いの まもるを つらぬく：2+1
  g = makeGame([{ pos: { x: 0, y: 3 }, ammo: 2 }, { pos: { x: 3, y: 3 } }]);
  g.maxTurns = 8; g.currentTurn = 7;
  g.players.get('p1').score = 5;
  r = g.resolveTurn(act({ p0: { type: 'pierce', direction: 'right' }, p1: { type: 'guard' } }));
  assert.deepEqual(r.hits.map(h => [h.points, h.bounty, !!h.brokeGuard]), [[3, 1, true]]);
  // ほし 2ばい：(1+1)×2
  g = makeGame([{ pos: { x: 0, y: 3 } }, { pos: { x: 3, y: 3 } }]);
  g.maxTurns = 8; g.currentTurn = 2;
  g.players.get('p1').score = 1;
  g.applyHappening('double');
  r = g.resolveTurn(act({ p0: { type: 'shoot', direction: 'right' } }));
  assert.deepEqual(r.hits.map(h => [h.points, h.bounty]), [[4, 2]]);
});

test('CPU only shoots toward an aligned opponent and never picks an action it cannot use', () => {
  for (const diff of ['easy', 'normal', 'hard']) {
    const g = aligned4(); g.cpuDifficulty = diff;
    for (let s = 0; s < 200; s++) {
      for (const ammo of [0, 1, 2, 3]) for (const guardStreak of [0, 1, 2]) {
        Object.assign(g.players.get('p0'), { ammo, guardStreak });
        const a = g.getCPUAction('p0', new SeededRandom(`${diff}${s}${ammo}${guardStreak}`));
        if (a.type === 'shoot' || a.type === 'pierce') assert.ok(['up', 'right'].includes(a.direction));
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
  // ならんでいる（だれとも ならんでいないと、たまが いっぱいの ためるは ⭐ に かわる）
  const g = makeGame([{ pos: { x: 0, y: 0 }, ammo: 3 }, { pos: { x: 6, y: 0 }, ammo: 1 }]);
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

// 2026-12-23 盤の ⭐ を なくしたので、ラストスパートの「⭐2ばい」は なくなり、当てたときの ⭐3 だけが のこる
test('the last two turns power up the shot: a hit is worth 2, and nothing else is doubled', () => {
  const g = makeGame([{ pos: { x: 0, y: 3 } }, { pos: { x: 3, y: 3 } }]);
  g.maxTurns = 8;
  g.currentTurn = 5;
  assert.deepEqual([g.pointMultiplier(), g.isLastSpurt()], [1, false]);
  g.currentTurn = 6;
  assert.deepEqual([g.pointMultiplier(), g.isLastSpurt()], [1, true]);
  const r = g.resolveTurn(act({ p0: { type: 'shoot', direction: 'right' } }));
  assert.equal(r.multiplier, 1);
  assert.equal(r.spurt, true);
  assert.equal(r.hits[0].points, 2);
  assert.equal(g.players.get('p0').score, 2);
});

// ==================== ラストスパートの わざ パワーアップ ====================
const spurtGame = (specs) => { const g = makeGame(specs); g.maxTurns = 8; g.currentTurn = 6; return g; };

test('SPURT_BONUS lists the power-ups', () => {
  assert.deepEqual(E.SPURT_BONUS, { chargeGain: 2, hitPoints: 2, guardAmmo: 1 });
});

test('last spurt: charging gives 2 ammo, up to the maximum', () => {
  const g = spurtGame([{ pos: { x: 0, y: 0 }, ammo: 0 }, { pos: { x: 4, y: 4 }, ammo: 2 }]);
  const r = g.resolveTurn(act({}));
  assert.deepEqual([g.players.get('p0').ammo, g.players.get('p1').ammo], [2, 3]);
  assert.deepEqual([r.ammoChanges.get('p0'), r.ammoChanges.get('p1')], [2, 1]);
});

test('last spurt: a reflected hit is worth 2 as well', () => {
  const g = spurtGame([{ pos: { x: 0, y: 3 } }, { pos: { x: 3, y: 3 }, ammo: 2 }]);
  const r = g.resolveTurn(act({ p0: { type: 'shoot', direction: 'right' }, p1: { type: 'reflect' } }));
  const hit = r.hits.find(h => h.kind === 'hit');
  assert.ok(hit && hit.byReflection);
  assert.equal(hit.points, 2);
  assert.equal(g.players.get('p1').score, 2);
});

// 2026-12-23 ユーザーの指摘「ラストスパートで 1位は ガードすれば 勝ててしまう」。ふせいだ ⭐ は やめて、たま +1 に
test('last spurt: blocking a bullet with まもる gives 1 たま and no star; outside the spurt it gives nothing', () => {
  const g = spurtGame([{ pos: { x: 0, y: 3 } }, { pos: { x: 3, y: 3 }, ammo: 1 }]);
  const r = g.resolveTurn(act({ p0: { type: 'shoot', direction: 'right' }, p1: { type: 'guard' } }));
  const block = r.hits.find(h => h.kind === 'blocked');
  assert.deepEqual([block.points, block.gain], [0, 1]);
  assert.deepEqual([g.players.get('p1').score, g.players.get('p1').ammo], [0, 2]);
  assert.equal(r.ammoChanges.get('p1'), 1);
  // たまが いっぱいなら ふえない
  const full = spurtGame([{ pos: { x: 0, y: 3 } }, { pos: { x: 3, y: 3 }, ammo: 3 }]);
  const rf = full.resolveTurn(act({ p0: { type: 'shoot', direction: 'right' }, p1: { type: 'guard' } }));
  assert.deepEqual([rf.hits.find(h => h.kind === 'blocked').gain, full.players.get('p1').ammo], [0, 3]);
  const calm = makeGame([{ pos: { x: 0, y: 3 } }, { pos: { x: 3, y: 3 }, ammo: 1 }]);
  const r2 = calm.resolveTurn(act({ p0: { type: 'shoot', direction: 'right' }, p1: { type: 'guard' } }));
  assert.deepEqual([r2.hits.find(h => h.kind === 'blocked').points, r2.hits.find(h => h.kind === 'blocked').gain], [0, 0]);
  assert.deepEqual([calm.players.get('p1').score, calm.players.get('p1').ammo], [0, 1]);
  assert.equal(r2.spurt, false);
});

// 1こ だと たま2こで 2ターンとも はねかえせて、1位が かならず にげきれた
// 2026-12-24 ユーザーの希望「通常弾のみ当てた場合に弾+1」（ふだんの ターンも ラストスパートも）
test('a normal shot that hits gives 1 たま back, in every turn; つらぬく, はねかえす and blocked shots give none', () => {
  for (const spurt of [false, true]) {
    const mk = (specs) => spurt ? spurtGame(specs) : makeGame(specs);
    const at = `spurt ${spurt}`;
    // うつ で 当てた：たま 1 → 0 → 1（ターンの へりかたは 0）
    let g = mk([{ pos: { x: 0, y: 3 }, ammo: 1 }, { pos: { x: 3, y: 3 }, ammo: 0 }]);
    let r = g.resolveTurn(act({ p0: { type: 'shoot', direction: 'right' }, p1: { type: 'charge' } }));
    assert.equal(r.hits.find(h => h.kind === 'hit').refund, 1, at);
    assert.equal(g.players.get('p0').ammo, 1, at);
    assert.equal(r.ammoChanges.get('p0'), 0, at);
    // たま 3 で うっても 3 に もどる
    g = mk([{ pos: { x: 0, y: 3 }, ammo: 3 }, { pos: { x: 3, y: 3 }, ammo: 0 }]);
    g.resolveTurn(act({ p0: { type: 'shoot', direction: 'right' } }));
    assert.equal(g.players.get('p0').ammo, 3, at);
    // つらぬく で 当てても もどらない
    g = mk([{ pos: { x: 0, y: 3 }, ammo: 2 }, { pos: { x: 3, y: 3 }, ammo: 0 }]);
    r = g.resolveTurn(act({ p0: { type: 'pierce', direction: 'right' }, p1: { type: 'guard' } }));
    assert.equal(r.hits.find(h => h.kind === 'hit').refund, 0, at);
    assert.equal(g.players.get('p0').ammo, 0, at);
    // はねかえした 弾で 当てても、だれの たまも もどらない
    g = mk([{ pos: { x: 0, y: 3 }, ammo: 1 }, { pos: { x: 3, y: 3 }, ammo: 2 }]);
    r = g.resolveTurn(act({ p0: { type: 'shoot', direction: 'right' }, p1: { type: 'reflect' } }));
    assert.equal(r.hits.find(h => h.kind === 'hit').refund, 0, at);
    assert.deepEqual([g.players.get('p0').ammo, g.players.get('p1').ammo], [0, 0], at);
    // まもるで ふせがれたら もどらない
    g = mk([{ pos: { x: 0, y: 3 }, ammo: 1 }, { pos: { x: 3, y: 3 }, ammo: 3 }]);
    g.resolveTurn(act({ p0: { type: 'shoot', direction: 'right' }, p1: { type: 'guard' } }));
    assert.equal(g.players.get('p0').ammo, 0, at);
  }
});

test('はねかえす costs 2 たま in the last spurt too', () => {
  const g = spurtGame([{ pos: { x: 0, y: 3 } }, { pos: { x: 3, y: 3 }, ammo: 1 }]);
  assert.equal(g.costOf('reflect'), 2);
  assert.deepEqual(g.canUse('p1', 'reflect'), { ok: false, reason: 'ammo' });
  g.players.get('p1').ammo = 3;
  g.resolveTurn(act({ p1: { type: 'reflect' } }));
  assert.equal(g.players.get('p1').ammo, 1);
});

test('mapSizeFor picks the board size from the number of players', () => {
  assert.deepEqual([2, 3, 4, 5, 6].map(n => GameManager.mapSizeFor(n)), [5, 6, 6, 7, 7]);
});

// ==================== パーティ版の仕掛け ====================
const humans = (n) => Array.from({ length: n }, (_, i) => ({ name: `P${i}`, isCPU: false }));
const positions = (g) => new Map([...g.players].map(([id, p]) => [id, { ...p.pos }]));

// ひとりひとりの「向かい合いが何ターン続いたか」を そろえて入れる
const setStreak = (g, k) => { for (const p of g.players.values()) p.faceStreak = k; };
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
      if (t >= 6) { if (t === 7 && inLine) finals++; } else if (inLine) longest = Math.max(longest, ++run); else run = 0;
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
    setStreak(g, streak);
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

// 2026-12-20 ユーザーの希望「全員が同じくらいの数向き合うようにして」、2026-12-24「向かい合う回数を同じにして」。
// 毎ターン「全員が だれかと 並ぶ」か「だれも 並ばない」なので、向かい合った ターンの数は いつも 全員 同じ
// （以前は 6人・7×7 で 5%、6人・5×5 で 5割、3人・9×9 で 1割の ターンに ずれていた）
const EQUAL_CASES = [...FACE_CASES, [6, 5, 6], [6, 5, 1], [5, 5, 5], [3, 9, 3], [6, 9, 6], [2, 9, 2]];
test('every player has faced someone on exactly as many turns as everyone else, after every turn', () => {
  for (const [n, size, h] of EQUAL_CASES) {
    for (let s = 0; s < 15; s++) {
      const g = new GameManager();
      g.setupGame(Array.from({ length: n }, (_, i) => ({ name: `P${i}`, isCPU: i >= h })), size, { seed: `eq${n}_${size}_${h}_${s}`, maxTurns: 8 });
      for (let t = 0; t < 8; t++) {
        g.applyMoves(g.computeAutoMoves());
        const c = [...g.players.values()].map(p => p.faceCount);
        assert.equal(Math.max(...c), Math.min(...c), `${n} players (${h} human) on ${size}x${size}, seed ${s}, turn ${t}: ${c}`);
        g.resolveTurn(new Map());
      }
    }
  }
});

// 2026-12-24「できるだけ 様々な人と 戦うように」：15ターンの 試合で、どの 組も 1回は 向かい合い、
// ひとりひとりが 向かい合った 相手の のべ人数の 差は 2まで、組ごとの 回数の 差は 3まで
// （以前は のべ人数の 差が 3人で 最大6、組の 差が 最大7、6人・9×9 だと 1試合に 2.7組が 一度も 会わなかった）
test('opponents rotate: everyone faces about as many opponents in all, and every pair meets in a 15-turn game', () => {
  for (const [n, size, h] of [[3, 6, 3], [3, 9, 1], [4, 6, 1], [4, 9, 4], [5, 7, 5], [6, 7, 2], [6, 9, 6]]) {
    for (let s = 0; s < 12; s++) {
      const g = new GameManager();
      g.setupGame(Array.from({ length: n }, (_, i) => ({ name: `P${i}`, isCPU: i >= h })), size, { seed: `rot${n}_${size}_${h}_${s}`, maxTurns: 15 });
      for (let t = 0; t < 15; t++) { g.applyMoves(g.computeAutoMoves()); g.resolveTurn(new Map()); }
      const ids = [...g.players.keys()].sort();
      const pairs = [], met = new Map(ids.map(id => [id, 0]));
      for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
        const c = g.pairCount(ids[i], ids[j]);
        pairs.push(c); met.set(ids[i], met.get(ids[i]) + c); met.set(ids[j], met.get(ids[j]) + c);
      }
      const at = `${n} players on ${size}x${size}, seed ${s}: pairs ${pairs}`;
      assert.ok(Math.max(...met.values()) - Math.min(...met.values()) <= 2, `${at}, opponents in all ${[...met.values()]}`);
      assert.ok(Math.min(...pairs) >= 1, at);
      assert.ok(Math.max(...pairs) - Math.min(...pairs) <= 3, at);
    }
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

test('applyMoves keeps each player\'s own showdown streak and counts the pairs that faced', () => {
  const g = makeGame([{ pos: { x: 0, y: 0 } }, { pos: { x: 3, y: 0 } }, { pos: { x: 5, y: 5 }, isCPU: true }], 7);
  const streaks = () => [...g.players.values()].map(p => p.faceStreak);
  assert.deepEqual(streaks(), [0, 0, 0]);
  g.applyMoves(new Map());
  assert.deepEqual(streaks(), [1, 1, 0]);
  g.applyMoves(new Map());
  assert.deepEqual(streaks(), [2, 2, 0]);
  g.players.get('p1').pos = { x: 3, y: 5 };
  g.applyMoves(new Map());
  assert.deepEqual(streaks(), [0, 3, 1]);
  assert.deepEqual([g.pairCount('p0', 'p1'), g.pairCount('p1', 'p2'), g.pairCount('p2', 'p1'), g.pairCount('p0', 'p2')], [2, 1, 1, 0]);
});

test('two-player games: never 5 showdown turns in a row before the last spurt, and the final turn always is one', () => {
  const { turns, showdown, longest, finals } = playGames(200);
  const rate = showdown / turns;
  assert.ok(longest <= 4, `longest run ${longest}`);
  assert.equal(finals, 200);
  // くじ 100・70・45・20・0% と さいごの 2ターンで、りろんは 0.794（だれも 並ばない 移動が 作れない ときは 少し 上がる）。
  // まえの 乱数は ターンごとの くじが つながっていて 約 0.75 に なっていた（2026-12-24 に 乱数を なおした）
  assert.ok(rate >= 0.76 && rate <= 0.84, `${showdown}/${turns}`);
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
    setStreak(g, 4);
    assert.ok(finalTurnShowdown(g), `players ${n}, size ${size}, seed ${s}`);
    assert.ok(onBoardAndApart(g), `players ${n}, size ${size}, seed ${s}`);
  }
});

test('the final showdown counts humans: 1 human and 5 CPUs on 9x9', () => {
  const defs = [{ name: 'H', isCPU: false }, ...Array.from({ length: 5 }, (_, i) => ({ name: `C${i}`, isCPU: true }))];
  for (let s = 0; s < 60; s++) {
    const g = new GameManager();
    g.setupGame(defs, 9, { seed: `fincpu${s}`, maxTurns: 6 });
    setStreak(g, 4);
    assert.ok(finalTurnShowdown(g), `seed ${s}`);
    assert.ok(g.getAlignedOpponents('p0').length > 0, `seed ${s}: the human is not in line`);
  }
});

test('the final turn faces off even from opposite corners of a 9x9 board, the same way every time', () => {
  const run = () => {
    const g = makeGame([{ pos: { x: 0, y: 0 } }, { pos: { x: 8, y: 8 } }], 9);
    g.maxTurns = 8;
    setStreak(g, 4);
    assert.ok(finalTurnShowdown(g));
    assert.ok(onBoardAndApart(g));
    return positions(g);
  };
  assert.deepEqual(run(), run());
});

// さいごのターンは、CPU もふくめて全員が誰かと一直線に並ぶ（2026-12-20 ユーザーの希望「最後に対戦していないプレイヤーがいる」）
const everyoneInLine = (g) => [...g.players.keys()].every(id => g.getAlignedOpponents(id).length > 0);

// 2026-12-23 ラストスパートは 2ターンとも 全員が並ぶ（1ターン目に だれとも並ばずに たまを ためた 1位が、
// さいごに はねかえすだけで 逃げきれないように）
test('both last-spurt turns line up every player with someone, CPUs too', () => {
  for (const n of [2, 3, 4, 5, 6]) for (const size of [5, 6, 7, 9]) for (let s = 0; s < 40; s++) {
    const defs = Array.from({ length: n }, (_, i) => ({ name: `P${i}`, isCPU: i % 2 === 1 }));
    const g = new GameManager();
    g.setupGame(defs, size, { seed: `all${n}_${size}_${s}`, maxTurns: 8 });
    setStreak(g, 4);
    for (const turn of [6, 7]) {
      g.currentTurn = turn;
      assert.ok([...g.showdownWants().values()].every(Boolean), `turn ${turn}: everyone wants a showdown`);
      g.applyMoves(g.computeAutoMoves());
      assert.ok(everyoneInLine(g), `players ${n}, size ${size}, seed ${s}, turn ${turn}`);
      assert.ok(onBoardAndApart(g), `players ${n}, size ${size}, seed ${s}, turn ${turn}`);
    }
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

test('bonus awards go to the most, share ties and skip zeros', () => {
  const g = makeGame([0, 1, 2].map(x => ({ pos: { x, y: 0 } })));
  const set = (id, o) => Object.assign(g.players.get(id), o);
  set('p0', { shotCount: 3, blockCount: 0, hitCount: 1, score: 5 });
  set('p1', { shotCount: 3, blockCount: 0, hitCount: 2, score: 1 });
  set('p2', { shotCount: 1, blockCount: 0, hitCount: 0, score: 0 });
  const awards = g.getBonusAwards();
  assert.deepEqual(awards.map(a => [a.key, a.winners, a.value, a.points]), [['shots', ['p0', 'p1'], 3, 0], ['hits', ['p1'], 2, 0]]);
  assert.ok(awards.every(a => a.emoji && a.title && a.desc));
  g.applyBonusAwards();
  assert.deepEqual(['p0', 'p1', 'p2'].map(id => g.players.get(id).score), [5, 1, 0]);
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

// ==================== 2026-12-20 ひとりひとりの確率・いろいろな相手・CPU・ガード・ギミック ====================
// 8ターンを games 回。ひとりひとりの「その前に何ターン続けて向かい合ったか」ごとに、向かい合った割合を数える
// （さいごのターンは全員が並ぶので入れない）。5ターン以上 続いた回数と、戦った相手の数も数える
const playStats = (n, size, humanCount, games, seedTag) => {
  const tries = [0, 0, 0, 0, 0], hits = [0, 0, 0, 0, 0];
  let over4 = 0, slots = 0, met = 0;
  for (let s = 0; s < games; s++) {
    const g = new GameManager();
    g.setupGame(Array.from({ length: n }, (_, i) => ({ name: `P${i}`, isCPU: i >= humanCount })), size, { seed: `${seedTag}${n}_${size}_${humanCount}_${s}`, maxTurns: 8 });
    const streak = new Map([...g.players.keys()].map(id => [id, 0]));
    const opp = new Map([...g.players.keys()].map(id => [id, new Set()]));
    for (let t = 0; t < 8; t++) {
      g.applyMoves(g.computeAutoMoves());
      for (const [a, b] of g.getShowdownPairs()) { opp.get(a).add(b); opp.get(b).add(a); }
      for (const id of g.players.keys()) {
        const inLine = g.getAlignedOpponents(id).length > 0;
        if (t < 6) {
          const k = Math.min(streak.get(id), 4);
          tries[k]++; if (inLine) hits[k]++;
          slots++;
        }
        streak.set(id, inLine ? streak.get(id) + 1 : 0);
        if (t < 6 && streak.get(id) > 4) over4++;
      }
      g.currentTurn++;
    }
    met += [...opp.values()].reduce((a, st) => a + st.size, 0) / (n * (n - 1));
  }
  return { rate: hits.map((h, k) => (tries[k] ? h / tries[k] : null)), over4, slots, met: met / games };
};

// 2026-12-20 ユーザーの希望「向かい合う人がいる確率はプレイヤーごとに定めて」。
// ひとりひとり、自分が何ターン続けて向かい合ったかで 次に向かい合う確率が決まる（100・70・45・20・0%）。
// 以前は「人間の誰かが」続いた回数で決めていたので、人間1人と CPU 5人だと CPU が 5ターン以上 続けて向かい合っていた
test('each player has their own showdown chance by their own streak: 100, 70, 45, 20, 0 percent', () => {
  for (const [n, size, h] of [[3, 6, 3], [4, 6, 1], [6, 7, 1], [6, 7, 6]]) {
    const { rate, over4, slots } = playStats(n, size, h, 100, 'own');
    const tag = `${n} players (${h} human) on ${size}x${size}: ${rate.map(r => r === null ? '-' : r.toFixed(2)).join('/')}`;
    assert.ok(rate[0] >= 0.95, tag);
    assert.ok(rate[1] >= 0.6 && rate[1] <= 0.8, tag);
    assert.ok(rate[2] >= 0.35 && rate[2] <= 0.58, tag);
    assert.ok(rate[3] === null || rate[3] <= 0.3, tag);
    assert.ok(rate[4] === null || rate[4] <= 0.06, tag);
    assert.ok(over4 <= slots * 0.002, `${tag}: ${over4} of ${slots} player-turns were a 5th showdown in a row`);
  }
});

// 2026-12-20 ユーザーの希望「できるだけ色々な人と戦うようにして」。1試合で戦った相手が、ありうる組のうち どれだけか。
// 以前は 3人 96%・4人 84%・5人 77%・6人 70%
test('players meet many different opponents in a game', () => {
  for (const [n, size, h, min] of [[3, 6, 3, 0.98], [4, 6, 4, 0.9], [5, 7, 5, 0.88], [6, 7, 2, 0.85]]) {
    const { met } = playStats(n, size, h, 100, 'meet');
    assert.ok(met >= min, `${n} players on ${size}x${size}: met ${met.toFixed(3)} of the possible opponents`);
  }
});

test('guardsLeft shows how many more turns in a row まもる can be used', () => {
  const g = makeGame([{ pos: { x: 0, y: 3 } }, { pos: { x: 3, y: 3 } }]);
  assert.equal(g.guardsLeft('p0'), 2);
  g.resolveTurn(act({ p0: { type: 'guard' } }));
  assert.equal(g.guardsLeft('p0'), 1);
  g.resolveTurn(act({ p0: { type: 'guard' } }));
  assert.equal(g.guardsLeft('p0'), 0);
  g.resolveTurn(act({ p0: { type: 'charge' } }));
  assert.equal(g.guardsLeft('p0'), 2);
});

// 2026-12-20 ユーザーの希望「CPUはプレイヤーが選択する前からあらかじめその場に応じた選択を決めておいて」
test('decideCPUActions decides every CPU up front, the same way for the same seed and turn', () => {
  const make = () => {
    const g = new GameManager();
    g.setupGame([{ name: 'H' }, { name: 'C1', isCPU: true }, { name: 'C2', isCPU: true }], 5, { seed: 'pre' });
    [{ x: 0, y: 2 }, { x: 4, y: 2 }, { x: 4, y: 0 }].forEach((pos, i) => { g.players.get(`p${i}`).pos = pos; });
    return g;
  };
  const a = make().decideCPUActions();
  assert.deepEqual([...a.keys()], ['p1', 'p2']);
  assert.deepEqual([...a], [...make().decideCPUActions()]);
  const g = make();
  for (const [id, act1] of a) assert.ok(g.canUse(id, act1.type).ok, `${id}: ${act1.type}`);
});

test('CPU never guards or reflects when no aligned opponent can shoot, at every level', () => {
  for (const diff of ['easy', 'normal', 'hard']) {
    const g = aligned4(); g.cpuDifficulty = diff;
    g.players.get('p2').ammo = 0; g.players.get('p3').ammo = 0; g.players.get('p0').ammo = 2;
    for (let s = 0; s < 200; s++) assert.ok(!['guard', 'reflect'].includes(g.getCPUAction('p0', new SeededRandom(diff + 'nt' + s)).type), diff);
  }
});

// 2026-12-23 CPU は むきあった相手との 1ターンの 読みあいを 解いて、まぜかたを きめる（よまれにくい）。
// 2人で むきあった ばめんで たしかめる（turn: 8ターンの 何ターン目か。6・7 は ラストスパート、7 は さいご）
const duel = (me, foe, turn = 2, diff = 'hard') => {
  const g = makeGame([{ pos: { x: 0, y: 3 }, isCPU: true, ...me }, { pos: { x: 3, y: 3 }, ...foe }]);
  g.cpuDifficulty = diff; g.maxTurns = 8; g.currentTurn = turn;
  return g;
};
const rate = (g, types, n = 400, tag = 'r') => {
  let k = 0;
  for (let s = 0; s < n; s++) if (types.includes(g.getCPUAction('p0', new SeededRandom(tag + s)).type)) k++;
  return k / n;
};

// 2026-12-24：うつ で 当てたら たま+1 に なると、読みあいの こたえは まもるが 5割ちかくに なり、星が うごかなくなった
// （CPU だけの 試合で、ならんだ人の 当たりが 0.24 → 0.11）。ラストスパートの 外で、はねかえせない 相手には
// まもるの 半分を うつに まわす（CPU_PRESS）。はねかえせる相手と スパートでは まわさない（はねかえしと 1いの まもりきりに 弱くなるため）
test('pressMix moves part of まもる to うつ (or つらぬく when うつ is not there)', () => {
  const near = (a, b) => a.every((x, i) => Math.abs(x - b[i]) < 1e-9);
  assert.ok(near(GameManager.pressMix([0.3, 0.2, 0.5], ['charge', 'shoot', 'guard'], 0.5), [0.3, 0.45, 0.25]));
  assert.ok(near(GameManager.pressMix([0.5, 0.5], ['charge', 'shoot'], 0.5), [0.5, 0.5]), 'no まもる');
  assert.ok(near(GameManager.pressMix([0.4, 0.2, 0.4], ['charge', 'pierce', 'guard'], 0.5), [0.4, 0.4, 0.2]), 'つらぬく');
  assert.ok(near(GameManager.pressMix([0.6, 0.4], ['charge', 'guard'], 0.5), [0.6, 0.4]), 'nothing to shoot with');
});

test('outside the last spurt the normal CPU presses a foe who cannot はねかえす; not in the spurt, and the hard CPU never', () => {
  const r = (types, me, foe, turn, diff, tag) => rate(duel(me, foe, turn, diff), types, 400, tag);
  // ふつう、たま 1 どうし：まもる 3割より 下（まわさないと 4割5分）、うつ 3割5分より 上
  const guard = r(['guard'], { ammo: 1 }, { ammo: 1 }, 2, 'normal', 'pg');
  assert.ok(guard < 0.3, `guard ${guard}`);
  const shoot = r(['shoot'], { ammo: 1 }, { ammo: 1 }, 2, 'normal', 'ps');
  assert.ok(shoot > 0.35, `shoot ${shoot}`);
  // おなじ 場面でも ラストスパートでは まわさない
  const spurt = r(['guard'], { ammo: 1 }, { ammo: 1 }, 6, 'normal', 'sg');
  assert.ok(spurt > guard + 0.1, `spurt guard ${spurt}`);
  // つよい は まわさない（読みあいの こたえ どおり、まもる 4割より 上）
  const hard = r(['guard'], { ammo: 1 }, { ammo: 1 }, 2, 'hard', 'hg');
  assert.ok(hard > 0.4, `hard guard ${hard}`);
});

test('CPU with no たま mixes ためる and まもる against an armed opponent', () => {
  for (const diff of ['normal', 'hard']) {
    const guard = rate(duel({ ammo: 0 }, { ammo: 2 }, 2, diff), ['guard'], 400, diff + 'z');
    assert.ok(guard > 0.15 && guard < 0.85, `${diff}: guarded ${guard}`);
  }
});

// ユーザーの 場面：さいごの ターンに まもるしか できない 1いには、つらぬくで ガードを わりに いく
// 2026-12-24：うつ と つらぬく が ぶつかると つらぬく だけ くだけ、うつ で 当てたら たま+1。CPU の 読みも おなじ ルールで かぞえる
test('CPU reading counts the new crash rule and the たま back for a うつ hit', () => {
  const g = makeGame([{ pos: { x: 0, y: 3 }, ammo: 2 }, { pos: { x: 3, y: 3 }, ammo: 2 }]);
  const me = g.players.get('p0'), foe = g.players.get('p1'), ctx = g.duelContext();
  const pay = (x, y) => g.duelPayoff(x, y, me, foe, ctx);
  const near = (a, b, what) => assert.ok(Math.abs(a - b) < 1e-9, `${what}: ${a} (want ${b})`);
  // たまの ねうちは [0, 0.5, 0.8, 1.0]。うつ が 当たって ⭐+1、たまは 2→1→2 で もとどおり、相手の つらぬく は たま 2→0
  near(pay('shoot', 'pierce'), 1 + 0.8, 'うつ vs つらぬく');
  near(pay('pierce', 'shoot'), -(1 + 0.8), 'つらぬく vs うつ');
  near(pay('shoot', 'shoot'), 0, 'うつ どうしは 相殺');
  near(pay('pierce', 'pierce'), 0, 'つらぬく どうしも 相殺');
  // ためている 相手に うつ：⭐+1、たま もどる。相手は たま 2→3（+0.2）
  near(pay('shoot', 'charge'), 1 - 0.2, 'うつ vs ためる');
  // つらぬく で 当てても たまは もどらない（2→0 で −0.8）
  near(pay('pierce', 'charge'), 1 - 0.8 - 0.2, 'つらぬく vs ためる');
});

test('on the final turn the CPU breaks a leader who can only guard with つらぬく', () => {
  for (const [diff, min] of [['hard', 0.9], ['normal', 0.7]]) {
    const r = rate(duel({ ammo: 2 }, { ammo: 0, score: 3 }, 7, diff), ['pierce'], 400, diff + 'fin');
    assert.ok(r >= min, `${diff}: pierce rate ${r}`);
  }
});

test('in the last spurt the CPU uses つらぬく against someone who can guard, and うつ against someone who cannot', () => {
  const canGuard = rate(duel({ ammo: 2 }, { ammo: 1 }, 6), ['pierce'], 400, 'pg');
  const tired = rate(duel({ ammo: 2 }, { ammo: 1, guardStreak: 2 }, 6), ['pierce'], 400, 'pt');
  // 2026-12-24 から つらぬく は うつ と ぶつかると くだけるので、まえ（3割より 上）より すくない
  assert.ok(canGuard > 0.08, `pierce rate ${canGuard}`);
  assert.ok(tired < canGuard / 2, `pierce rate against a tired guard ${tired} vs ${canGuard}`);
});

test('CPU shoots less into someone who has 2 たま and could はねかえす', () => {
  const armed = rate(duel({ ammo: 2 }, { ammo: 2 }), ['shoot', 'pierce'], 400, 'sa');
  const light = rate(duel({ ammo: 2 }, { ammo: 1 }), ['shoot', 'pierce'], 400, 'sl');
  assert.ok(armed < light - 0.1, `attack rate ${armed} (foe can reflect) vs ${light}`);
});

// いつも おなじ くせの 人（まもってばかり・はねかえしてばかり・うってばかり・相手の たまを 見るだけの よみ …）と
// 2人で 8ターンの 試合をしても、つよい CPU に 半分も 勝てない
// （以前の CPU には よみ 68%・まもり（はねかえし→まもる）76%・はねかえし 64% で 勝てた）
const habitPlayer = {
  guard: (g, id) => (g.canUse(id, 'guard').ok ? { type: 'guard' } : { type: 'charge' }),
  turtle: (g, id) => (g.canUse(id, 'reflect').ok ? { type: 'reflect' } : g.canUse(id, 'guard').ok ? { type: 'guard' } : { type: 'charge' }),
  shoot: (g, id, o) => (g.canUse(id, 'shoot').ok ? { type: 'shoot', direction: o.dir } : { type: 'charge' }),
  pierce: (g, id, o) => (g.canUse(id, 'pierce').ok ? { type: 'pierce', direction: o.dir } : g.canUse(id, 'shoot').ok ? { type: 'shoot', direction: o.dir } : { type: 'charge' }),
  read: (g, id, o) => {
    const f = g.players.get(o.id), me = g.players.get(id);
    if (f.ammo >= 2 && me.ammo >= 2) return { type: 'reflect' };
    if (f.ammo === 0 && me.ammo >= 2) return { type: 'pierce', direction: o.dir };
    if (f.ammo === 0 && me.ammo >= 1) return { type: 'shoot', direction: o.dir };
    if (f.ammo >= 1 && g.canUse(id, 'guard').ok) return { type: 'guard' };
    return { type: 'charge' };
  },
};
test('in 2-player games a player with one fixed habit wins less than half against the hard CPU', () => {
  for (const [name, habit] of Object.entries(habitPlayer)) {
    let win = 0;
    const games = 60;
    for (let s = 0; s < games; s++) {
      const g = new GameManager();
      const seat = s % 2; // くせの 人の 席
      g.setupGame([0, 1].map(i => ({ name: `P${i}`, isCPU: i !== seat })), 5, { seed: `habit_${name}_${s}`, maxTurns: 8, difficulty: 'hard' });
      const me = `p${seat}`;
      for (let t = 0; t < 8; t++) {
        g.applyMoves(g.computeAutoMoves());
        const actions = g.decideCPUActions();
        const o = g.getAlignedOpponents(me)[0];
        const p = g.players.get(me);
        actions.set(me, o ? habit(g, me, o) : { type: p.ammo >= 2 ? 'star' : 'charge' });
        g.resolveTurn(actions);
      }
      g.applyBonusAwards();
      const top = Math.max(...[...g.players.values()].map(p => p.score));
      const winners = [...g.players.values()].filter(p => p.score === top);
      if (winners.some(p => p.id === me)) win += 1 / winners.length;
    }
    assert.ok(win / games < 0.5, `${name}: won ${(win / games * 100).toFixed(0)}%`);
  }
});

test('CPU aims at the leader more often, since hitting the leader is worth 1 more', () => {
  const g = aligned4(); g.cpuDifficulty = 'hard';
  g.players.get('p0').ammo = 3;
  g.players.get('p3').score = 3; // 右の相手が 1い
  let shots = 0, right = 0;
  for (let s = 0; s < 400; s++) {
    const a = g.getCPUAction('p0', new SeededRandom('lead' + s));
    if (a.type !== 'shoot' && a.type !== 'pierce') continue;
    shots++; if (a.direction === 'right') right++;
  }
  assert.ok(shots > 50 && right / shots >= 0.8, `${right}/${shots} shots at the leader`);
});

test('CPU aims at an opponent who cannot guard any more', () => {
  for (const [diff, min] of [['hard', 1], ['normal', 0.7]]) {
    const g = aligned4(); g.cpuDifficulty = diff;
    g.players.get('p0').ammo = 3;
    g.players.get('p3').guardStreak = 2; // 右の相手は もう まもれない
    let shots = 0, right = 0;
    for (let s = 0; s < 400; s++) {
      const a = g.getCPUAction('p0', new SeededRandom(diff + 'aim' + s));
      if (a.type !== 'shoot') continue;
      shots++; if (a.direction === 'right') right++;
    }
    assert.ok(shots > 100 && right / shots >= min, `${diff}: ${right}/${shots} shots at the open opponent`);
  }
});

// ラストスパートは 当てたら ⭐3。CPU どうしの 試合で、ならんだ人 1人あたりの 当たりが ふつうの ターンより 多い
// （2026-12-24 まで「スパートでは うつ・つらぬく を 多く えらぶ」を みていた。うつ で 当てたら たま+1 に なってからは、
// ふつうの ターンも うつが 多く、スパートは まもる・はねかえすも ふえるので、当たりの 数で みる）
test('in the last spurt more shots land than in normal turns, CPUs only', () => {
  // 2人は ぶれが 大きいので 試合を 多めに
  for (const [n, games] of [[2, 300], [4, 60]]) {
    const c = { normal: [0, 0], spurt: [0, 0] };
    for (let s = 0; s < games; s++) {
      const g = new GameManager();
      g.setupGame(Array.from({ length: n }, (_, i) => ({ name: `P${i}`, isCPU: true })), GameManager.mapSizeFor(n), { seed: `land${n}_${s}`, maxTurns: 8 });
      for (let t = 0; t < 8; t++) {
        g.applyMoves(g.computeAutoMoves());
        const ph = g.isLastSpurt() ? 'spurt' : 'normal';
        c[ph][1] += [...g.players.keys()].filter(id => g.getAlignedOpponents(id).length).length;
        c[ph][0] += g.resolveTurn(g.decideCPUActions()).hits.filter(h => h.kind === 'hit').length;
      }
    }
    const normal = c.normal[0] / c.normal[1], spurt = c.spurt[0] / c.spurt[1];
    assert.ok(spurt > normal, `${n} players: normal ${normal.toFixed(3)}, spurt ${spurt.toFixed(3)}`);
  }
});

// ==================== ギミック（設定で オン・オフ） ====================
// 2026-12-20 ユーザーの希望「何か設定でギミックを追加できるようにしておいて（ギミックは おすすめで）」
const gimmickGame = (gimmicks, n = 2, size = 5, seed = 'gm', maxTurns = 8) => {
  const g = new GameManager();
  g.setupGame(humans(n), size, { seed, maxTurns, gimmicks });
  return g;
};
const occupiedCells = (g) => new Set([...g.players.values()].map(p => key(p.pos)));

test('GIMMICKS lists the optional gimmicks, and every one is off unless turned on', () => {
  // たまボックスは 2026-12-24 に なくした（ユーザーの希望「運ゲー要素を無くして」）
  assert.deepEqual(E.GIMMICKS.map(x => x.key), ['bigStar', 'happening']);
  for (const x of E.GIMMICKS) for (const f of ['emoji', 'name', 'desc']) assert.equal(typeof x[f], 'string', `${x.key}.${f}`);
  assert.deepEqual(E.HAPPENINGS.map(x => x.key), ['double', 'fullAmmo', 'shuffle', 'comeback']);
  const g = gimmickGame(undefined);
  assert.deepEqual(g.gimmicks, { bigStar: false, happening: false });
  assert.equal(g.bigStarHolder, null);
  // まえに たまボックスを オンにして 保存した 設定でも、なにも おきない
  assert.deepEqual(GameManager.gimmicksFrom({ ammoBox: true, bigStar: true }), { bigStar: true, happening: false });
  assert.equal(typeof g.collectBoxes, 'undefined');
  for (let t = 0; t < 8; t++) { g.currentTurn = t; assert.equal(g.isHappeningTurn(), false); }
});

// でか⭐（2026-12-23 盤に おちている でか⭐ を やめて、あてて うばいあう でか⭐ に）。
// はじめは だれも もっていない。さいしょに あてた人が もらい、もっている人に あてると うばえる。さいごに もっていたら ⭐+3
const bigStarGame = (specs) => { const g = makeGame(specs); g.gimmicks.bigStar = true; return g; };

test('でか⭐: nobody has it at first, and the first hit of the game takes it', () => {
  const g = bigStarGame([{ pos: { x: 0, y: 3 }, ammo: 3 }, { pos: { x: 3, y: 3 } }, { pos: { x: 6, y: 0 } }]);
  assert.equal(g.bigStarHolder, null);
  let r = g.resolveTurn(act({ p0: { type: 'shoot', direction: 'right' }, p1: { type: 'guard' } }));
  assert.deepEqual([g.bigStarHolder, r.bigStarMove], [null, null]);
  r = g.resolveTurn(act({ p0: { type: 'shoot', direction: 'right' }, p1: { type: 'charge' } }));
  assert.equal(g.bigStarHolder, 'p0');
  assert.deepEqual(r.bigStarMove, { from: null, to: 'p0' });
  // もっている人が ほかの人に 当てても そのまま
  r = g.resolveTurn(act({ p0: { type: 'shoot', direction: 'right' }, p1: { type: 'charge' } }));
  assert.deepEqual([g.bigStarHolder, r.bigStarMove], ['p0', null]);
});

test('でか⭐: hitting the holder takes it, a reflected shot keeps it, and つらぬく through a guard takes it', () => {
  const g = bigStarGame([{ pos: { x: 0, y: 3 }, ammo: 3 }, { pos: { x: 3, y: 3 }, ammo: 3 }]);
  g.bigStarHolder = 'p1';
  let r = g.resolveTurn(act({ p0: { type: 'shoot', direction: 'right' }, p1: { type: 'reflect' } }));
  assert.deepEqual([g.bigStarHolder, r.bigStarMove], ['p1', null]);
  g.players.get('p0').ammo = 3;
  r = g.resolveTurn(act({ p0: { type: 'pierce', direction: 'right' }, p1: { type: 'guard' } }));
  assert.equal(g.bigStarHolder, 'p0');
  assert.deepEqual(r.bigStarMove, { from: 'p1', to: 'p0' });
  // うばわれた人が はねかえして 当てたら とりかえす
  g.players.get('p1').ammo = 2;
  r = g.resolveTurn(act({ p0: { type: 'shoot', direction: 'right' }, p1: { type: 'reflect' } }));
  assert.equal(g.bigStarHolder, 'p1');
  assert.deepEqual(r.bigStarMove, { from: 'p0', to: 'p1' });
});

test('でか⭐: when two shots hit the holder, the first to land takes it, then seat order', () => {
  // p1 が もっている。p0 は 3マス、p2 は 2マス はなれて うつ → p2 が先に当たる
  let g = bigStarGame([{ pos: { x: 0, y: 3 } }, { pos: { x: 3, y: 3 } }, { pos: { x: 3, y: 1 } }]);
  g.bigStarHolder = 'p1';
  g.resolveTurn(act({ p0: { type: 'shoot', direction: 'right' }, p2: { type: 'shoot', direction: 'down' }, p1: { type: 'charge' } }));
  assert.equal(g.bigStarHolder, 'p2');
  // おなじ はやさなら 席順
  g = bigStarGame([{ pos: { x: 1, y: 3 } }, { pos: { x: 3, y: 3 } }, { pos: { x: 3, y: 1 } }]);
  g.bigStarHolder = 'p1';
  g.resolveTurn(act({ p0: { type: 'shoot', direction: 'right' }, p2: { type: 'shoot', direction: 'down' }, p1: { type: 'charge' } }));
  assert.equal(g.bigStarHolder, 'p0');
  // ターンの はじめに もっていた人への 当たりだけを 見る（同じターンに うばった人が 当てられても つぎへ うつらない）
  g = bigStarGame([{ pos: { x: 0, y: 3 } }, { pos: { x: 3, y: 3 } }, { pos: { x: 0, y: 0 } }]);
  g.bigStarHolder = 'p1';
  g.resolveTurn(act({ p0: { type: 'shoot', direction: 'right' }, p2: { type: 'shoot', direction: 'down' }, p1: { type: 'charge' } }));
  assert.equal(g.bigStarHolder, 'p0');
});

test('でか⭐: whoever has it at the end gets ⭐+3, shown last among the bonus awards', () => {
  const g = bigStarGame([0, 1, 2].map(x => ({ pos: { x, y: 0 } })));
  g.players.get('p0').shotCount = 2;
  g.bigStarHolder = 'p2';
  const awards = g.applyBonusAwards();
  assert.deepEqual(awards.map(a => [a.key, a.winners, a.points]), [['shots', ['p0'], 0], ['bigStar', ['p2'], 3]]);
  assert.ok(awards.every(a => a.emoji && a.title && a.desc));
  assert.deepEqual(['p0', 'p1', 'p2'].map(id => g.players.get(id).score), [0, 0, 3]);
  assert.equal(E.BIG_STAR_POINTS, 3);
});

test('でか⭐ turned off: hits never hand it out and there is no award', () => {
  const g = makeGame([{ pos: { x: 0, y: 3 } }, { pos: { x: 3, y: 3 } }]);
  const r = g.resolveTurn(act({ p0: { type: 'shoot', direction: 'right' } }));
  assert.deepEqual([g.bigStarHolder, r.bigStarMove], [null, null]);
  assert.ok(!g.applyBonusAwards().some(a => a.key === 'bigStar'));
});

// 1こ だと 1試合に 0.4〜0.7回しか ひろわれないので、どの盤も 2こ
test('ハプニング: every third turn except the final one, only when turned on', () => {
  for (const [maxTurns, want] of [[6, [2]], [8, [2, 5]], [12, [2, 5, 8]]]) {
    const g = gimmickGame({ happening: true }, 2, 5, 'hp', maxTurns);
    const got = [];
    for (let t = 0; t < maxTurns; t++) { g.currentTurn = t; if (g.isHappeningTurn()) got.push(t); }
    assert.deepEqual(got, want, `${maxTurns} turns`);
  }
});

test('ハプニング: the roulette is fixed by the seed and turn, and skips ぎゃくてん while everyone is tied', () => {
  const roll = (seed, turn, scores) => {
    const g = gimmickGame({ happening: true }, 3, 6, seed);
    g.currentTurn = turn;
    if (scores) scores.forEach((sc, i) => { g.players.get(`p${i}`).score = sc; });
    return g.rollHappening().key;
  };
  assert.equal(roll('r1', 2), roll('r1', 2));
  const seen = new Set();
  for (let s = 0; s < 80; s++) {
    assert.notEqual(roll('tie' + s, 2), 'comeback');
    seen.add(roll('gap' + s, 5, [3, 1, 0]));
  }
  assert.deepEqual([...seen].sort(), ['comeback', 'double', 'fullAmmo', 'shuffle']);
});

test('ハプニング: what each one does', () => {
  // ほし 2ばい：この ターンだけ、あてた ⭐ も のんびりターンの ⭐ も 2ばい（ほしの あめ の かわり）
  let g = makeGame([{ pos: { x: 0, y: 3 } }, { pos: { x: 3, y: 3 } }, { pos: { x: 6, y: 0 } }]);
  g.gimmicks.happening = true; g.maxTurns = 8; g.currentTurn = 2;
  let d = g.applyHappening('double');
  assert.deepEqual(d, { key: 'double', multiplier: 2 });
  assert.equal(g.pointMultiplier(), 2);
  let r = g.resolveTurn(act({ p0: { type: 'shoot', direction: 'right' }, p2: { type: 'star' } }));
  assert.equal(r.multiplier, 2);
  assert.equal(r.hits[0].points, 2);
  assert.deepEqual(r.stars, [{ id: 'p2', points: 2 }]);
  assert.deepEqual([g.players.get('p0').score, g.players.get('p2').score], [2, 2]);
  assert.equal(g.pointMultiplier(), 1, 'the next turn is back to normal');
  // ラストスパートと かさなると 2×2
  g.currentTurn = 6;
  g.players.get('p0').ammo = 1;
  g.applyHappening('double');
  r = g.resolveTurn(act({ p0: { type: 'shoot', direction: 'right' } }));
  assert.equal(r.hits[0].points, 4);
  // たま まんたん：みんな 3こに。ふえた数を返す
  g = gimmickGame({ happening: true }, 3, 6, 'full');
  g.players.get('p0').ammo = 0; g.players.get('p1').ammo = 2; g.players.get('p2').ammo = 3;
  d = g.applyHappening('fullAmmo');
  assert.deepEqual([...g.players.values()].map(p => p.ammo), [3, 3, 3]);
  assert.deepEqual([...d.gains], [['p0', 3], ['p1', 1], ['p2', 0]]);
  // せきがえ：みんな、だれかが いたマスへ うつる（同じマスに のこる人は いない）
  for (let s = 0; s < 30; s++) {
    g = gimmickGame({ happening: true }, 2 + (s % 5), 7, 'sh' + s);
    const was = positions(g);
    d = g.applyHappening('shuffle');
    const now = positions(g);
    assert.deepEqual([...now.values()].map(key).sort(), [...was.values()].map(key).sort());
    for (const id of g.players.keys()) {
      assert.notDeepEqual(now.get(id), was.get(id), `seed sh${s}: ${id} did not move`);
      assert.deepEqual(d.from.get(id), was.get(id));
      assert.deepEqual(d.to.get(id), now.get(id));
    }
  }
  // ぎゃくてん チャンス：⭐ が いちばん すくない人（同点は みんな）に ⭐+2
  g = gimmickGame({ happening: true }, 4, 6, 'cb');
  [5, 1, 3, 1].forEach((sc, i) => { g.players.get(`p${i}`).score = sc; });
  d = g.applyHappening('comeback');
  assert.deepEqual(d.winners, ['p1', 'p3']);
  assert.equal(d.points, 2);
  assert.deepEqual([...g.players.values()].map(p => p.score), [5, 3, 3, 3]);
});

// ==================== みんなが 公平に（2026-12-24「ゲーム性を上げて みんなが公平に戦えるように」） ====================
// まえの 乱数は、末尾だけ ちがう たね（…_cpu_p0 と …_cpu_p1）の 出力の ずれが どの 試合でも 0.4587 に きまっていて、
// CPU どうしの えらびかたが つながっていた（CPU だけの 3人で 2ばんめの 席が 39% 勝った）
test('seeds that differ only at the end give unrelated numbers, so CPU choices are not tied together', () => {
  const bins = Array(10).fill(0);
  for (let s = 0; s < 400; s++) {
    const a = new SeededRandom(`g${s}_3_cpu_p0`).next(), b = new SeededRandom(`g${s}_3_cpu_p1`).next();
    assert.ok(a >= 0 && a < 1 && b >= 0 && b < 1);
    bins[Math.floor(((b - a + 1) % 1) * 10)]++;
  }
  assert.ok(bins.every(k => k >= 20 && k <= 60), `offsets per tenth: ${bins.join(' ')}`);
  assert.deepEqual([1, 2, 3].map(() => new SeededRandom('same').next()), Array(3).fill(new SeededRandom('same').next()));
});

test('all-CPU games: every seat wins about equally often', () => {
  for (const [n, games] of [[3, 600], [5, 400]]) {
    const won = Array(n).fill(0);
    for (let s = 0; s < games; s++) {
      const g = new GameManager();
      g.setupGame(Array.from({ length: n }, (_, i) => ({ name: `P${i}`, isCPU: true })), GameManager.mapSizeFor(n), { seed: `seat${n}_${s}`, maxTurns: 8 });
      for (let t = 0; t < 8; t++) { g.applyMoves(g.computeAutoMoves()); g.resolveTurn(g.decideCPUActions()); }
      g.applyBonusAwards();
      const top = Math.max(...[...g.players.values()].map(p => p.score));
      const winners = [...g.players.keys()].filter(id => g.players.get(id).score === top);
      for (const id of winners) won[+id.slice(1)] += 1 / winners.length;
    }
    const share = won.map(w => w / games);
    assert.ok(share.every(x => Math.abs(x - 1 / n) <= 0.045), `${n} players: ${share.map(x => (x * 100).toFixed(1)).join('/')}%`);
  }
});

test('a CPU facing two foes in the same state aims at both of them, not always the first direction', () => {
  const g = makeGame([{ pos: { x: 3, y: 3 }, isCPU: true, ammo: 2 }, { pos: { x: 3, y: 0 } }, { pos: { x: 6, y: 3 } }]);
  const dirs = { up: 0, right: 0 };
  for (let s = 0; s < 300; s++) {
    const a = g.getCPUAction('p0', new SeededRandom('aimtie' + s));
    if (a.direction) dirs[a.direction]++;
  }
  const shots = dirs.up + dirs.right;
  assert.ok(shots > 50 && dirs.up > 0.3 * shots && dirs.right > 0.3 * shots, JSON.stringify(dirs));
});

// ボーナス賞（うちまくり・まもり名人・ドンマイ）は 称号だけに。⭐ を くばると、2人の 試合では 賞の ⭐（3.4）が
// ふつうの 6ターン（2.5）より 多く、当てられた人や まもってばかりの人が 1位に なった（3人以上で 25〜34% の 試合で 1位が かわった）
test('bonus awards are titles only: they no longer change ⭐, but でか⭐ still gives ⭐+3', () => {
  const g = makeGame([0, 1, 2].map(x => ({ pos: { x, y: 0 } })));
  g.gimmicks = GameManager.gimmicksFrom({ bigStar: true });
  Object.assign(g.players.get('p0'), { shotCount: 3, hitCount: 0, score: 2 });
  Object.assign(g.players.get('p1'), { shotCount: 1, hitCount: 4, score: 1 });
  g.bigStarHolder = 'p2';
  const awards = g.applyBonusAwards();
  assert.deepEqual(awards.map(a => [a.key, a.winners, a.points]), [['shots', ['p0'], 0], ['hits', ['p1'], 0], ['bigStar', ['p2'], 3]]);
  assert.deepEqual(['p0', 'p1', 'p2'].map(id => g.players.get(id).score), [2, 1, 3]);
});

// ラストスパートの 当たりは ⭐3 → ⭐2（1いに 当てたら +1 は そのまま）。⭐3 だと さいごの 1回の 当たり（1いに 4）が
// ふだんの 差（1〜2）より ずっと 大きく、スパート前に 2つ リードしていても 2人で 50% しか 勝てなかった
test('a hit in the last spurt is worth ⭐2, plus 1 for hitting the 1st-place player', () => {
  const g = makeGame([{ pos: { x: 0, y: 3 } }, { pos: { x: 3, y: 3 } }, { pos: { x: 0, y: 6 } }]);
  g.maxTurns = 8; g.currentTurn = 6;
  g.players.get('p1').score = 2;
  const r = g.resolveTurn(act({ p0: { type: 'shoot', direction: 'right' }, p2: { type: 'shoot', direction: 'up' }, p1: { type: 'charge' } }));
  assert.deepEqual(r.hits.filter(h => h.kind === 'hit').map(h => [h.shooterId, h.targetId, h.points]).sort(), [['p0', 'p1', 3], ['p2', 'p0', 2]]);
});

// 3人・5人で 2人と 向かい合う「まんなか」は、まんなかに なった 回数が 少ない人から。同じなら ⭐ が 少ない人
// （さいごの ターンの まんなかは ほかの人より よく 勝つ：5人で 25% と 17〜20%）
test('the player in the middle of a three is someone who has been in the middle least, and then the one with fewer ⭐', () => {
  for (let s = 0; s < 40; s++) {
    const g = new GameManager();
    g.setupGame(humans(3), 6, { seed: `hub${s}`, maxTurns: 8 });
    g.currentTurn = 7;
    const scores = [[2, 0, 1], [0, 3, 3], [4, 4, 1]][s % 3];
    scores.forEach((sc, i) => { g.players.get(`p${i}`).score = sc; });
    const hubs = [[1, 0, 0], [0, 0, 0], [0, 1, 1], [1, 0, 1]][s % 4];
    hubs.forEach((h, i) => { g.players.get(`p${i}`).hubCount = h; });
    const after = g.afterMoves(g.computeAutoMoves());
    const mid = [...after.keys()].filter(id => g.getAlignedOpponents(id, after).length >= 2);
    const pool = [0, 1, 2].filter(i => hubs[i] === Math.min(...hubs));
    const low = Math.min(...pool.map(i => scores[i]));
    assert.equal(mid.length, 1, `seed hub${s}`);
    assert.ok(pool.filter(i => scores[i] === low).includes(+mid[0].slice(1)), `seed hub${s}: ${mid[0]} in the middle, scores ${scores}, middles so far ${hubs}`);
  }
});

test('applyMoves counts the turns each player stood in the middle', () => {
  const g = makeGame([{ pos: { x: 3, y: 3 } }, { pos: { x: 3, y: 0 } }, { pos: { x: 6, y: 3 } }]);
  assert.deepEqual([...g.players.values()].map(p => p.hubCount), [0, 0, 0]);
  g.applyMoves(new Map());
  g.applyMoves(new Map());
  assert.deepEqual([...g.players.values()].map(p => p.hubCount), [2, 0, 0]);
});
