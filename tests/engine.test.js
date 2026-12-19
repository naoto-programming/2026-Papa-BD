const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../js/engine.js');

test('engine module exports the game classes', () => {
  for (const k of ['SeededRandom', 'TurnResolver', 'GameManager']) assert.equal(typeof E[k], 'function');
  assert.deepEqual(E.DIRECTIONS, ['up', 'down', 'left', 'right']);
  assert.deepEqual(E.ACTION_COSTS.reflect, { mp: 3, st: 3 });
});

// ==================== 共通ヘルパー ====================
const { GameManager } = E;
function makeGame(specs, mapSize = 7) {
  const g = new GameManager();
  g.setupGame(specs.map((s, i) => ({ name: s.name || `P${i}`, isCPU: !!s.isCPU })), mapSize, { seed: 'test' });
  specs.forEach((s, i) => {
    const p = g.players.get(`p${i}`);
    p.pos = { ...s.pos };
    if (s.mp !== undefined) p.mp = s.mp;
    if (s.st !== undefined) p.stamina = s.st;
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
  assert.deepEqual(ps.map(p => [p.id, p.name, p.isCPU, p.mp, p.stamina, p.score]),
    [['p0','A',false,3,5,0], ['p1','B',true,3,5,0], ['p2','C',false,3,5,0]]);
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
