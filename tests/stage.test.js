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

// ---------- ラストスパートの わざ パワーアップ ----------
const BONUS = { chargeGain: 2, hitPoints: 3, guardPoints: 1, reflectCost: 1 };

test('callFor: the final call says everyone battles', () => {
  assert.equal(Stage.callFor(7, 8, 2).sub, 'さいごは みんな たいけつ！');
});

test('callFor: the spurt call carries the power-ups when given the bonus', () => {
  const c = Stage.callFor(6, 8, 2, BONUS);
  assert.equal(c.kind, 'spurt');
  assert.deepEqual(c.powers, Stage.powerUps(BONUS));
  assert.equal(Stage.callFor(6, 8, 2).powers, undefined); // ボーナスを渡さなければ出さない
  assert.equal(Stage.callFor(2, 8, 2, BONUS).powers, undefined); // ふつうのターンには出さない
});

test('powerUps: the four boosted actions with short notes, in button order', () => {
  assert.deepEqual(Stage.powerUps(BONUS).map((p) => [p.type, p.icon, p.name, p.note]), [
    ['charge', '🔋', 'ためる', 'たま +2'],
    ['shoot', '🔫', 'うつ', 'あてたら ⭐3'],
    ['guard', '🛡️', 'まもる', 'ふせいだら ⭐+1'],
    ['reflect', '🔁', 'はねかえす', 'たま 1こ'],
  ]);
});

test('powerUps: the notes follow the bonus numbers', () => {
  const notes = Stage.powerUps({ chargeGain: 3, hitPoints: 4, guardPoints: 2, reflectCost: 0 }).map((p) => p.note);
  assert.deepEqual(notes, ['たま +3', 'あてたら ⭐4', 'ふせいだら ⭐+2', 'たま 0こ']);
});

// ---------- もり上がり（ラストスパートに向けて あつくなる） ----------
test('heatFor: rises from 0 at the first turn to 1 at the spurt', () => {
  // 8ターン: スパートは 7ターン目（currentTurn 6）から
  assert.deepEqual(Stage.heatFor(0, 8, 2), { heat: 0, level: 'calm' });
  assert.deepEqual(Stage.heatFor(3, 8, 2), { heat: 0.5, level: 'calm' });
  assert.deepEqual(Stage.heatFor(6, 8, 2), { heat: 1, level: 'spurt' });
  assert.deepEqual(Stage.heatFor(7, 8, 2), { heat: 1, level: 'final' });
});

test('heatFor: goes up every turn and never past 1', () => {
  for (const max of [6, 8, 12]) {
    const heats = Array.from({ length: max }, (_, t) => Stage.heatFor(t, max, 2).heat);
    for (let t = 1; t < max - 2; t++) assert.ok(heats[t] > heats[t - 1], `${max}ターンの ${t + 1}ターン目が あがらない`);
    assert.ok(heats.every((h) => h >= 0 && h <= 1));
  }
  assert.equal(Stage.heatFor(1, 6, 2).heat, 0.25);
});

test('heatFor: rounds to 3 decimals for the CSS variable', () => {
  assert.equal(Stage.heatFor(1, 8, 2).heat, 0.167);
});

test('heatFor: a game that is all spurt starts hot, the final turn wins', () => {
  assert.deepEqual(Stage.heatFor(0, 2, 2), { heat: 1, level: 'spurt' });
  assert.deepEqual(Stage.heatFor(0, 1, 2), { heat: 1, level: 'final' });
});

test('turnGauge: one pip per turn, filled up to now, the spurt pips marked with the 🔥 flag on the first', () => {
  const pips = Stage.turnGauge(2, 6, 2);
  assert.deepEqual(pips.map((p) => p.state), ['done', 'done', 'now', 'next', 'next', 'next']);
  assert.deepEqual(pips.map((p) => p.spurt), [false, false, false, false, true, true]);
  assert.deepEqual(pips.map((p) => p.flag), [false, false, false, false, true, false]);
  assert.deepEqual(pips.map((p) => p.turn), [1, 2, 3, 4, 5, 6]);
  assert.deepEqual(pips.map((p) => p.heat), [0, 0.25, 0.5, 0.75, 1, 1]);
});

test('turnGauge: the final turn is the last pip', () => {
  const pips = Stage.turnGauge(5, 6, 2);
  assert.deepEqual(pips.map((p) => p.state), ['done', 'done', 'done', 'done', 'done', 'now']);
  assert.equal(pips[5].final, true);
  assert.ok(pips.slice(0, 5).every((p) => !p.final));
});

// ---------- プレイヤー一覧の順位 ----------
const ranked = (list) => list.map(([id, rank]) => ({ player: { id, name: id }, rank }));

test('rankLabels: 👑 for the top, then Nい', () => {
  const r = Stage.rankLabels(ranked([['p1', 1], ['p0', 2], ['p2', 3]]));
  assert.deepEqual([...r], [['p1', '👑'], ['p0', '2い'], ['p2', '3い']]);
});

test('rankLabels: ties share a place (1,1,3)', () => {
  const r = Stage.rankLabels(ranked([['p0', 1], ['p2', 1], ['p1', 3], ['p3', 4]]));
  assert.deepEqual([...r], [['p0', '👑'], ['p2', '👑'], ['p1', '3い'], ['p3', '4い']]);
});

test('rankLabels: nothing while everyone is tied', () => {
  assert.equal(Stage.rankLabels(ranked([['p0', 1], ['p1', 1], ['p2', 1]])).size, 0);
  assert.equal(Stage.rankLabels([]).size, 0);
});
