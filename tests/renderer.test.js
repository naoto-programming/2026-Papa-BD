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
