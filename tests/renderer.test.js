const test = require('node:test');
const assert = require('node:assert/strict');
const { GameRenderer } = require('../js/renderer.js');

// 幅 = 文字数 × フォントサイズ とみなす計測関数
const measure = (text, size) => text.length * size;

test('fitLabel keeps a short name at the largest font', () => {
  assert.deepEqual(GameRenderer.fitLabel('パパ', 100, measure, 20, 9), { text: 'パパ', size: 20 });
});

test('fitLabel shrinks the font so the whole name fits', () => {
  // 6文字 × 13px = 78px <= 80px
  assert.deepEqual(GameRenderer.fitLabel('プレイヤー1', 80, measure, 20, 9), { text: 'プレイヤー1', size: 13 });
});

test('fitLabel keeps names distinguishable when they share a prefix', () => {
  const a = GameRenderer.fitLabel('プレイヤー1', 60, measure, 20, 9).text;
  const b = GameRenderer.fitLabel('プレイヤー2', 60, measure, 20, 9).text;
  assert.notEqual(a, b);
});

test('fitLabel truncates in the middle, keeping the last character, only when the smallest font is too wide', () => {
  const r = GameRenderer.fitLabel('おじいちゃんとおばあちゃん', 40, measure, 20, 9);
  assert.equal(r.size, 9);
  assert.equal(r.text, 'おじ…ん');
  assert.ok(measure(r.text, 9) <= 40);
});

test('fitLabel keeps prefix-sharing names distinct even on a tiny cell', () => {
  const a = GameRenderer.fitLabel('プレイヤー1', 36, measure, 20, 9).text;
  const b = GameRenderer.fitLabel('プレイヤー2', 36, measure, 20, 9).text;
  assert.notEqual(a, b);
});

test('pointsText shows the stars gained', () => {
  assert.equal(GameRenderer.pointsText(1), '+1⭐');
  assert.equal(GameRenderer.pointsText(2), '+2⭐');
});

// ==================== 派手な演出の部品 ====================
const shake = (t0, dur, mag) => ({ type: 'shake', t0, dur, mag });

test('shakeOffset is zero with no shake, and when reduced motion is on', () => {
  assert.deepEqual(GameRenderer.shakeOffset([], 100, false), { x: 0, y: 0 });
  assert.deepEqual(GameRenderer.shakeOffset([shake(0, 300, 10)], 100, true), { x: 0, y: 0 });
  assert.deepEqual(GameRenderer.shakeOffset([shake(0, 300, 10)], 400, false), { x: 0, y: 0 });
});

test('shakeOffset moves the board within the magnitude and calms down by the end', () => {
  const fx = [shake(0, 300, 10)];
  const early = [], late = [];
  for (let t = 0; t < 300; t += 5) {
    const o = GameRenderer.shakeOffset(fx, t, false);
    assert.ok(Math.abs(o.x) <= 10 && Math.abs(o.y) <= 10, `t=${t} ${o.x},${o.y}`);
    (t < 60 ? early : t >= 240 ? late : []).push(Math.hypot(o.x, o.y));
  }
  assert.ok(Math.max(...early) > 3, 'shakes visibly at the start');
  assert.ok(Math.max(...late) < Math.max(...early) / 2, 'shake fades out');
});

test('flashAllowed keeps the board from flashing more than about 3 times a second', () => {
  assert.equal(GameRenderer.flashAllowed([], 1000), true);
  const fx = [{ type: 'flash', t0: 1000, dur: 160 }];
  assert.equal(GameRenderer.flashAllowed(fx, 1100), false);
  assert.equal(GameRenderer.flashAllowed(fx, 1000 + GameRenderer.FLASH_GAP_MS), true);
  assert.ok(GameRenderer.FLASH_GAP_MS >= 334);
});

test('hopLift rises from the ground and lands again', () => {
  assert.equal(GameRenderer.hopLift(0), 0);
  assert.equal(GameRenderer.hopLift(1), 0);
  assert.equal(GameRenderer.hopLift(0.5), 1);
  assert.ok(GameRenderer.hopLift(0.25) > 0 && GameRenderer.hopLift(0.25) < 1);
});

// ==================== 描画の状態（DOM なしで renderer の中身だけ動かす） ====================
const E = require('../js/engine.js');
global.PLAYER_COLORS = E.PLAYER_COLORS;
global.DIR_VEC = E.DIR_VEC;
const bareRenderer = (game) => Object.assign(Object.create(GameRenderer.prototype), { game, effects: [], particles: [], reduced: false, cellSize: 60, padding: 16 });

test('a reflected bullet keeps the color of the player who fired it', () => {
  const g = new E.GameManager();
  g.setupGame([{ name: 'A' }, { name: 'B' }], 5, { seed: 'rf' });
  g.players.get('p0').pos = { x: 0, y: 2 };
  g.players.get('p1').pos = { x: 4, y: 2 };
  g.players.get('p1').ammo = 2;
  const result = g.resolveTurn(new Map([['p0', { type: 'shoot', direction: 'right' }], ['p1', { type: 'reflect' }]]));
  const r = bareRenderer(g);
  r.playResolution(result);
  try {
    assert.ok(r.resolution.trails.length > 0);
    for (const tr of r.resolution.trails) assert.equal(tr.color, r.colorOf('p0'));
  } finally { r.cancel('resolution'); }
});

test('a second flash within FLASH_GAP_MS is skipped even after the first has faded', () => {
  const r = bareRenderer({ players: new Map() });
  const flashesAt = (t) => r.effects.filter(e => e.type === 'flash' && e.t0 === t).length;
  r.flash(1000, [255, 71, 87], 0.3);
  assert.equal(flashesAt(1000), 1);
  r.update(1000 + GameRenderer.FX.flash + 20);
  r.flash(1190, [255, 71, 87], 0.3);
  assert.equal(flashesAt(1190), 0, 'flashed again 190ms later');
  r.update(1000 + GameRenderer.FLASH_GAP_MS + 10);
  r.flash(1000 + GameRenderer.FLASH_GAP_MS + 10, [255, 71, 87], 0.3);
  assert.equal(flashesAt(1000 + GameRenderer.FLASH_GAP_MS + 10), 1);
});
