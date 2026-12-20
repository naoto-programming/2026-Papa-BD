const test = require('node:test');
const assert = require('node:assert/strict');
const { Stage } = require('../js/stage.js');

// ---------- ターンのはじめのコール ----------
test('callFor: the first turn is the start call', () => {
  const c = Stage.callFor(0, 8, 2);
  assert.equal(c.kind, 'start');
  assert.equal(c.text, 'スタート！');
  assert.equal(c.sub, 'ターン 1');
});

test('callFor: a middle turn is a round call with the turn number', () => {
  assert.deepEqual(Stage.callFor(2, 8, 2), { kind: 'round', text: 'ターン 3', sub: '' });
});

test('callFor: the first turn of the last spurt is the flame call', () => {
  const c = Stage.callFor(6, 8, 2);
  assert.equal(c.kind, 'spurt');
  assert.ok(c.text.includes('ラストスパート'));
  assert.ok(c.sub.includes('2ばい'));
});

test('callFor: the final turn is the final call', () => {
  const c = Stage.callFor(7, 8, 2);
  assert.equal(c.kind, 'final');
  assert.equal(c.text, 'ファイナル ターン！');
  assert.ok(c.sub.includes('たいけつ'));
});

test('callFor: the final call wins over the spurt and start calls', () => {
  assert.equal(Stage.callFor(5, 6, 1).kind, 'final'); // スパートが1ターンだけでも、さいごはファイナル
  assert.equal(Stage.callFor(0, 1, 2).kind, 'final'); // 1ターンしかない試合
  assert.equal(Stage.callFor(0, 2, 2).kind, 'spurt'); // スパートはスタートより優先
});

// ---------- VS に出す組 ----------
test('pickVsPairs: shows every pair when there are 3 or fewer', () => {
  const pairs = [['p0', 'p1'], ['p2', 'p3']];
  assert.deepEqual(Stage.pickVsPairs(pairs, () => true), { shown: pairs, rest: 0 });
});

test('pickVsPairs: shows up to 3 pairs and counts the rest', () => {
  const pairs = [['p0', 'p1'], ['p0', 'p2'], ['p1', 'p3'], ['p2', 'p4'], ['p3', 'p5']];
  const r = Stage.pickVsPairs(pairs, () => true);
  assert.equal(r.shown.length, 3);
  assert.equal(r.rest, 2);
});

test('pickVsPairs: pairs with a human come first, keeping the engine order otherwise', () => {
  const human = (id) => id === 'p0' || id === 'p5';
  const pairs = [['p1', 'p2'], ['p2', 'p3'], ['p3', 'p5'], ['p3', 'p4'], ['p0', 'p4']];
  const r = Stage.pickVsPairs(pairs, human);
  assert.deepEqual(r.shown, [['p3', 'p5'], ['p0', 'p4'], ['p1', 'p2']]);
  assert.equal(r.rest, 2);
});

test('pickVsPairs: no pairs', () => {
  assert.deepEqual(Stage.pickVsPairs([], () => true), { shown: [], rest: 0 });
});

test('humanShowdown: only a pair with a human calls for the VS cut-in and せーの', () => {
  const human = (id) => id === 'p0';
  assert.equal(Stage.humanShowdown([['p1', 'p2'], ['p3', 'p4']], human), false);
  assert.equal(Stage.humanShowdown([['p1', 'p2'], ['p0', 'p3']], human), true);
  assert.equal(Stage.humanShowdown([], human), false);
});

// ---------- 結果画面の1行目 ----------
const ranking = (list) => list.map(([name, rank]) => ({ player: { name }, rank }));

test('winnerLine: one winner', () => {
  assert.equal(Stage.winnerLine(ranking([['パパ', 1], ['ママ', 2], ['たろう', 3]])), '🏆 パパ の かち！');
});

test('winnerLine: tied winners are all named', () => {
  assert.equal(Stage.winnerLine(ranking([['パパ', 1], ['ママ', 1], ['たろう', 3]])), '🏆 パパ・ママ が 1い！');
  assert.equal(Stage.winnerLine(ranking([['あ', 1], ['い', 1]])), '🏆 あ・い が 1い！');
});

test('winnerLine: everyone tied (3 or more) is みんな 1い', () => {
  assert.equal(Stage.winnerLine(ranking([['あ', 1], ['い', 1], ['う', 1]])), '🎉 みんな 1い！');
});

test('winnerLine: empty ranking gives an empty line', () => {
  assert.equal(Stage.winnerLine([]), '');
});

// ---------- 文字の長さ（大きさを合わせるため） ----------
test('textUnits: counts characters, spaces as half', () => {
  assert.equal(Stage.textUnits('ターン 3'), 4.5);
  assert.equal(Stage.textUnits('おじいちゃんだよ'), 8);
  assert.equal(Stage.textUnits('🔥'), 1); // 絵文字は1文字
});

test('textUnits: never smaller than the minimum', () => {
  assert.equal(Stage.textUnits('あ', 3), 3);
});
