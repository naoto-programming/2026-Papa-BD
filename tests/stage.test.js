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
  // 2026-12-23 から ⭐2ばい は なし。のこりの ターンは みんな たいけつ
  assert.equal(c.sub, 'のこり 2ターン みんな たいけつ！');
  assert.ok(!c.sub.includes('2ばい'));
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
const BONUS = { chargeGain: 2, hitPoints: 3, guardAmmo: 1 };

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

test('powerUps: the five boosted actions with short notes, in button order', () => {
  assert.deepEqual(Stage.powerUps(BONUS).map((p) => [p.type, p.icon, p.name, p.note]), [
    ['charge', '🔋', 'ためる', 'たま +2'],
    ['shoot', '🔫', 'うつ', 'あてたら ⭐3'],
    ['pierce', '⚡', 'つらぬく', 'あてたら ⭐3'],
    ['guard', '🛡️', 'まもる', 'ふせいだら たま+1'],
    ['reflect', '🔁', 'はねかえす', 'あてたら ⭐3'],
  ]);
});

test('powerUps: the notes follow the bonus numbers', () => {
  const notes = Stage.powerUps({ chargeGain: 3, hitPoints: 4, guardAmmo: 2 }).map((p) => p.note);
  assert.deepEqual(notes, ['たま +3', 'あてたら ⭐4', 'あてたら ⭐4', 'ふせいだら たま+2', 'あてたら ⭐4']);
});

test('powerUps: the engine bonus fills every note (no ⭐2ばい, no guard ⭐, no cheap はねかえす)', () => {
  const { SPURT_BONUS } = require('../js/engine.js');
  const notes = Stage.powerUps(SPURT_BONUS).map((p) => p.note);
  assert.ok(notes.every((n) => !/undefined|NaN/.test(n)), notes.join(' / '));
  assert.ok(!notes.some((n) => n.includes('2ばい') || n.includes('⭐+') || n.includes('たま 1こ')), notes.join(' / '));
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

// ---------- のこりの まもる（2026-12-20） ----------
test('guardLeftText: あと N かい', () => {
  assert.equal(Stage.guardLeftText(2), 'あと 2かい');
  assert.equal(Stage.guardLeftText(1), 'あと 1かい');
  assert.equal(Stage.guardLeftText(0), 'あと 0かい');
});

test('guardNote: a normal turn shows the count as the note', () => {
  assert.deepEqual(Stage.guardNote(2), { text: 'あと 2かい', sub: '' });
  assert.deepEqual(Stage.guardNote(1), { text: 'あと 1かい', sub: '' });
});

test('guardNote: the spurt keeps the power-up note and adds the count under it', () => {
  assert.deepEqual(Stage.guardNote(1, 'ふせいだら たま+1'), { text: 'ふせいだら たま+1', sub: 'あと 1かい' });
  assert.deepEqual(Stage.guardNote(2, ''), { text: 'あと 2かい', sub: '' }); // パワーアップの書き方がなければ ふつう
});

// ---------- ギミック ----------
const { GIMMICKS, HAPPENINGS } = require('../js/engine.js');

test('gimmickChips: only the gimmicks that are on, in list order', () => {
  const chips = Stage.gimmickChips({ happening: true, bigStar: true, ammoBox: false }, GIMMICKS);
  assert.deepEqual(chips.map((c) => c.key), ['bigStar', 'happening']);
  assert.deepEqual(chips[0], { key: 'bigStar', emoji: '🌟', name: 'でか⭐' });
});

test('gimmickChips: nothing when every gimmick is off or missing', () => {
  assert.deepEqual(Stage.gimmickChips({ bigStar: false, ammoBox: false, happening: false }, GIMMICKS), []);
  assert.deepEqual(Stage.gimmickChips({}, GIMMICKS), []);
  assert.deepEqual(Stage.gimmickChips(null, GIMMICKS), []);
});

test('gimmickLine: one log line naming the gimmicks that are on', () => {
  const chips = Stage.gimmickChips({ bigStar: true, happening: true }, GIMMICKS);
  assert.equal(Stage.gimmickLine(chips), '🎛️ ギミック： 🌟 でか⭐・🎲 ハプニング');
  assert.equal(Stage.gimmickLine([]), '');
});

test('parseGimmicks: reads the saved toggles, every key present, only true counts as on', () => {
  assert.deepEqual(Stage.parseGimmicks('{"bigStar":true,"happening":true}', GIMMICKS), { bigStar: true, happening: true });
  // たまボックスは 2026-12-24 に なくなった：まえに オンで 保存していても のこらない
  assert.deepEqual(Stage.parseGimmicks('{"ammoBox":true,"old":true}', GIMMICKS), { bigStar: false, happening: false });
});

test('parseGimmicks: nothing saved or broken data means all off', () => {
  const off = { bigStar: false, happening: false };
  assert.deepEqual(Stage.parseGimmicks(null, GIMMICKS), off);
  assert.deepEqual(Stage.parseGimmicks('{oops', GIMMICKS), off);
  assert.deepEqual(Stage.parseGimmicks('[true]', GIMMICKS), off);
  assert.deepEqual(Stage.parseGimmicks('null', GIMMICKS), off);
});

test('gimmickRules: one line per gimmick for あそびかた, the happening line lists the roulette', () => {
  const lines = Stage.gimmickRules(GIMMICKS, HAPPENINGS);
  assert.equal(lines.length, GIMMICKS.length);
  GIMMICKS.forEach((g, i) => assert.ok(lines[i].startsWith(`${g.emoji} ${g.name}：${g.desc}`), lines[i]));
  const happening = lines[GIMMICKS.findIndex((g) => g.key === 'happening')];
  for (const h of HAPPENINGS) assert.ok(happening.includes(`${h.emoji} ${h.name}`), `${h.name} がない: ${happening}`);
});

// ---------- ハプニングの ルーレット ----------
test('rouletteSteps: spins through every item at least twice and lands on the result', () => {
  for (let target = 0; target < 4; target++) {
    const steps = Stage.rouletteSteps(4, target, 1200);
    assert.equal(steps[0].index, 0);
    assert.equal(steps[0].at, 0);
    assert.equal(steps[steps.length - 1].index, target);
    assert.equal(steps[steps.length - 1].at, 1200);
    for (let k = 0; k < 4; k++) assert.ok(steps.filter((s) => s.index === k).length >= 2, `${k} が 2かい 出ない`);
    steps.forEach((s, i) => { if (i > 0) assert.equal(s.index, (steps[i - 1].index + 1) % 4); }); // じゅんばんに まわる
  }
});

test('rouletteSteps: slows down toward the end', () => {
  const steps = Stage.rouletteSteps(4, 3, 1200);
  const gaps = steps.slice(1).map((s, i) => s.at - steps[i].at);
  for (let i = 1; i < gaps.length; i++) assert.ok(gaps[i] >= gaps[i - 1], `はやくなっている: ${gaps.join(',')}`);
  assert.ok(gaps[gaps.length - 1] > gaps[0] * 2, `さいごが ゆっくりに ならない: ${gaps.join(',')}`);
  assert.ok(steps.every((s) => Number.isInteger(s.at)));
});

test('rouletteSteps: one item or none', () => {
  const one = Stage.rouletteSteps(1, 0, 900);
  assert.ok(one.length >= 2 && one.every((s) => s.index === 0) && one[one.length - 1].at === 900);
  assert.deepEqual(Stage.rouletteSteps(0, 0, 900), []);
});

test('roulette timing follows the Stage.TIMES pattern, about 2 seconds', () => {
  const t = Stage.TIMES.roulette;
  assert.ok(t.hold >= 1800 && t.hold <= 2500 && t.ms > t.hold, JSON.stringify(t));
  assert.ok(Stage.ROULETTE_SPIN < t.hold - 600, 'とまってから 読む時間がない');
  assert.ok(Stage.TIMES.rouletteStill.hold < t.hold); // 視差効果を減らす: けっかだけ
});

test('happeningLog: a headline and what happened', () => {
  const name = (id) => ({ p0: 'パパ', p1: 'ママ', p2: 'たろう' })[id];
  const h = (key) => HAPPENINGS.find((x) => x.key === key);
  assert.deepEqual(Stage.happeningLog(h('double'), { key: 'double', multiplier: 2 }, name),
    ['🎲 ハプニング！ ✨ ほし 2ばい', 'この ターンは ⭐が ぜんぶ 2ばい！']);
  assert.deepEqual(Stage.happeningLog(h('fullAmmo'), { key: 'fullAmmo', gains: new Map() }, name),
    ['🎲 ハプニング！ 🔋 たま まんたん', 'みんなの たまが まんたんに なった！']);
  assert.deepEqual(Stage.happeningLog(h('shuffle'), { key: 'shuffle' }, name),
    ['🎲 ハプニング！ 🔀 せきがえ', 'みんなの ばしょが いれかわった！']);
  assert.deepEqual(Stage.happeningLog(h('comeback'), { key: 'comeback', winners: ['p1', 'p2'], points: 2 }, name),
    ['🎲 ハプニング！ 🙌 ぎゃくてん チャンス', 'ママ・たろう に ⭐+2！']);
});

test('happeningLog: the double turn follows the multiplier, and there is no star rain any more', () => {
  const double = HAPPENINGS.find((x) => x.key === 'double');
  assert.equal(Stage.happeningLog(double, { key: 'double', multiplier: 3 }, () => '')[1], 'この ターンは ⭐が ぜんぶ 3ばい！');
  assert.equal(Stage.happeningLog(double, { key: 'double' }, () => '')[1], 'この ターンは ⭐が ぜんぶ 2ばい！');
  assert.ok(!HAPPENINGS.some((x) => x.key === 'starRain'));
  // どの ハプニングも なにが おきたかの 行がある（ルーレットの せつめいの くりかえしではない）
  for (const x of HAPPENINGS) {
    const [, what] = Stage.happeningLog(x, { key: x.key, multiplier: 2, winners: ['p0'], points: 2 }, () => 'パパ');
    assert.ok(what && what !== x.desc, `${x.key}: ${what}`);
  }
});

// ---------- ひろったもの（盤の ⭐ は 2026-12-23、たまボックスは 2026-12-24 で なくなった） ----------
test('pickupLog is gone with the board stars', () => {
  assert.equal(Stage.pickupLog, undefined);
});

test('boxLog is gone with the ammo box', () => {
  assert.equal(Stage.boxLog, undefined);
});

// ---------- けっかの ログ（2026-12-23: つらぬく・まもりを わる・1いボーナス・ほしあつめ・でか⭐） ----------
const nameOf = (id) => ({ p0: 'パパ', p1: 'ママ', p2: 'たろう' })[id];

test('hitLogs: a plain hit, a blocked shot and a reflect (as before)', () => {
  assert.deepEqual(Stage.hitLogs({ kind: 'hit', shooterId: 'p0', targetId: 'p1', byReflection: false, points: 1, bounty: 0 }, nameOf),
    [{ type: 'hit', text: '💥 パパ の たまが ママ に あたった！ ⭐+1' }]);
  assert.deepEqual(Stage.hitLogs({ kind: 'blocked', shooterId: 'p0', targetId: 'p1', points: 0, gain: 0 }, nameOf),
    [{ type: 'block', text: '🛡️ ママ が パパ の たまを ふせいだ！' }]);
  assert.deepEqual(Stage.hitLogs({ kind: 'reflect', shooterId: 'p0', targetId: 'p1' }, nameOf),
    [{ type: 'reflect', text: '🔁 ママ が パパ の たまを はねかえした！' }]);
  assert.deepEqual(Stage.hitLogs({ kind: 'hit', shooterId: 'p1', targetId: 'p0', byReflection: true, points: 3, bounty: 0 }, nameOf),
    [{ type: 'hit', text: '💥 ママ が はねかえした たまが パパ に あたった！ ⭐+3' }]);
});

test('hitLogs: つらぬく says so, breaking a guard says the guard was pierced', () => {
  assert.deepEqual(Stage.hitLogs({ kind: 'hit', shooterId: 'p0', targetId: 'p2', byReflection: false, pierce: true, points: 1, bounty: 0 }, nameOf),
    [{ type: 'hit', text: '⚡ パパ の つらぬく たまが たろう に あたった！ ⭐+1' }]);
  assert.deepEqual(Stage.hitLogs({ kind: 'hit', shooterId: 'p0', targetId: 'p2', byReflection: false, pierce: true, brokeGuard: true, points: 3, bounty: 0 }, nameOf),
    [{ type: 'hit', text: '💥 パパ が たろう の まもりを つらぬいた！ ⭐+3' }]);
  assert.deepEqual(Stage.hitLogs({ kind: 'reflect', shooterId: 'p0', targetId: 'p1', pierce: true }, nameOf),
    [{ type: 'reflect', text: '🔁 ママ が パパ の つらぬく たまを はねかえした！' }]);
});

test('hitLogs: the 1い bonus gets its own line and the numbers add up to the points', () => {
  const lines = Stage.hitLogs({ kind: 'hit', shooterId: 'p1', targetId: 'p0', byReflection: false, points: 2, bounty: 1 }, nameOf);
  assert.deepEqual(lines, [
    { type: 'hit', text: '💥 ママ の たまが パパ に あたった！ ⭐+1' },
    { type: 'hit', text: '👑 ママ は 1いに あてた！ ⭐+1' },
  ]);
  // ラストスパート（3+1）・ほし 2ばい（2+2）
  assert.ok(Stage.hitLogs({ kind: 'hit', shooterId: 'p1', targetId: 'p0', points: 4, bounty: 1 }, nameOf)[0].text.endsWith('⭐+3'));
  assert.ok(Stage.hitLogs({ kind: 'hit', shooterId: 'p1', targetId: 'p0', points: 4, bounty: 2 }, nameOf)[1].text.endsWith('⭐+2'));
});

test('hitLogs: a spurt guard that blocks says the ammo it gained', () => {
  assert.deepEqual(Stage.hitLogs({ kind: 'blocked', shooterId: 'p0', targetId: 'p1', points: 0, gain: 1 }, nameOf),
    [{ type: 'block', text: '🛡️ ママ が パパ の たまを ふせいだ！ たま+1' }]);
});

// ---------- うつで 当てたら たま+1・つらぬくが くだける（2026-12-24） ----------
test('hitLogs: a うつ hit that gave the ammo back says たま+N after the ⭐', () => {
  assert.deepEqual(Stage.hitLogs({ kind: 'hit', shooterId: 'p0', targetId: 'p1', byReflection: false, points: 1, bounty: 0, refund: 1 }, nameOf),
    [{ type: 'hit', text: '💥 パパ の たまが ママ に あたった！ ⭐+1 たま+1' }]);
  // 1いボーナスは べつの行のまま（たま は 当たりの 行に）
  assert.deepEqual(Stage.hitLogs({ kind: 'hit', shooterId: 'p1', targetId: 'p0', byReflection: false, points: 4, bounty: 1, refund: 1 }, nameOf).map((l) => l.text),
    ['💥 ママ の たまが パパ に あたった！ ⭐+3 たま+1', '👑 ママ は 1いに あてた！ ⭐+1']);
  // つらぬく・はねかえした たまは もどらない（refund 0）。refund の ない 古い形も 書かない
  for (const h of [
    { kind: 'hit', shooterId: 'p0', targetId: 'p2', byReflection: false, pierce: true, points: 1, bounty: 0, refund: 0 },
    { kind: 'hit', shooterId: 'p1', targetId: 'p0', byReflection: true, points: 1, bounty: 0, refund: 0 },
    { kind: 'hit', shooterId: 'p0', targetId: 'p1', byReflection: false, points: 1, bounty: 0 },
  ]) assert.ok(!Stage.hitLogs(h, nameOf)[0].text.includes('たま+'), JSON.stringify(h));
});

// 弾の 線（bulletTrails の形）。path の 長さは ステップ + 1
const trail = (bulletId, firedBy, path, end, extra = {}) => ({ bulletId, ownerId: firedBy, firedBy, path, end, isReflected: false, pierce: false, ...extra });
const xy = (...pts) => pts.map(([x, y]) => ({ x, y }));

test('clashLog: two うつ (or two つらぬく) cancel out as before', () => {
  assert.equal(Stage.clashLog({ x: 2, y: 1.5, step: 2, through: [] }, [], nameOf), '💥 たまどうしが ぶつかって きえた！');
  assert.equal(Stage.clashLog({ x: 2, y: 2, step: 1 }, [], nameOf), '💥 たまどうしが ぶつかって きえた！'); // through の ない 古い形
});

test('clashLog: うつ meets つらぬく head-on: the つらぬく bursts and the うつ flies on', () => {
  // パパ (2,0) が した へ うつ、ママ (2,3) が うえ へ つらぬく。2ステップ目に すれ違う（まん中 2,1.5）
  const trails = [
    trail('p1_t0', 'p1', xy([2, 3], [2, 2], [2, 1.5]), 'clash', { pierce: true }),
    trail('p0_t0', 'p0', xy([2, 0], [2, 1], [2, 2], [2, 3]), 'hit'),
  ];
  assert.equal(Stage.clashLog({ x: 2, y: 1.5, step: 2, through: ['p0_t0'] }, trails, nameOf),
    '💥 ママ の つらぬくが くだけた！ パパ の たまは そのまま とぶ！');
});

test('clashLog: names the つらぬく that burst at that crash, not another one', () => {
  // たろう の つらぬく は おなじ (1,1) でも 2ステップ目に くだけた。1ステップ目に くだけたのは ママ の つらぬく
  const trails = [
    trail('p2_t0', 'p2', xy([1, 3], [1, 2], [1, 1]), 'clash', { pierce: true }),
    trail('p1_t0', 'p1', xy([1, 0], [1, 1]), 'clash', { pierce: true }),
    trail('p0_t0', 'p0', xy([0, 1], [1, 1], [2, 1]), 'hit'),
  ];
  assert.equal(Stage.clashLog({ x: 1, y: 1, step: 1, through: ['p0_t0'] }, trails, nameOf),
    '💥 ママ の つらぬくが くだけた！ パパ の たまは そのまま とぶ！');
  // 線が 見つからなくても こわれない
  assert.equal(Stage.clashLog({ x: 1, y: 1, step: 1, through: ['nope'] }, [], nameOf), '💥 つらぬくが くだけた！ うつの たまは そのまま とぶ！');
});

test('resultLines: hits and crashes in the order they happened (the crash before the hit it let through)', () => {
  const trails = [
    trail('p1_t0', 'p1', xy([2, 3], [2, 2], [2, 1.5]), 'clash', { pierce: true }),
    trail('p0_t0', 'p0', xy([2, 0], [2, 1], [2, 2], [2, 3]), 'hit'),
  ];
  const result = {
    hits: [
      { kind: 'hit', shooterId: 'p0', targetId: 'p1', byReflection: false, points: 1, bounty: 0, refund: 1, step: 3, bulletId: 'p0_t0' },
      { kind: 'blocked', shooterId: 'p2', targetId: 'p0', points: 0, gain: 0, step: 1, bulletId: 'p2_t0' },
    ],
    clashes: [{ x: 2, y: 1.5, step: 2, through: ['p0_t0'] }],
    bulletTrails: trails,
  };
  assert.deepEqual(Stage.resultLines(result, nameOf), [
    { type: 'block', text: '🛡️ パパ が たろう の たまを ふせいだ！' },
    { type: 'system', text: '💥 ママ の つらぬくが くだけた！ パパ の たまは そのまま とぶ！' },
    { type: 'hit', text: '💥 パパ の たまが ママ に あたった！ ⭐+1 たま+1' },
  ]);
  // 同じ ステップの 当たりは エンジンの 順のまま。ぶつかりは その ステップの 当たりより 先
  const same = Stage.resultLines({
    hits: [
      { kind: 'hit', shooterId: 'p1', targetId: 'p2', points: 1, bounty: 0, step: 2 },
      { kind: 'hit', shooterId: 'p0', targetId: 'p2', points: 1, bounty: 0, step: 2 },
    ],
    clashes: [{ x: 0, y: 0, step: 2, through: [] }],
  }, nameOf);
  assert.deepEqual(same.map((l) => l.text), [
    '💥 たまどうしが ぶつかって きえた！',
    '💥 ママ の たまが たろう に あたった！ ⭐+1',
    '💥 パパ の たまが たろう に あたった！ ⭐+1',
  ]);
  assert.deepEqual(Stage.resultLines({ hits: [], clashes: [] }, nameOf), []);
});

test('spentAmmo: the ammo left once the chosen actions are paid (shown at the reveal)', () => {
  const { ACTION_COSTS } = require('../js/engine.js');
  const before = new Map([['p0', 1], ['p1', 3], ['p2', 2], ['p3', 0], ['p4', 2], ['p5', 1]]);
  const actions = new Map([
    ['p0', { type: 'shoot', direction: 'up' }], ['p1', { type: 'pierce', direction: 'left' }], ['p2', { type: 'reflect' }],
    ['p3', { type: 'charge' }], ['p4', { type: 'guard' }], ['p5', { type: 'star' }],
  ]);
  assert.deepEqual([...Stage.spentAmmo(before, actions, ACTION_COSTS)], [['p0', 0], ['p1', 1], ['p2', 0], ['p3', 0], ['p4', 2], ['p5', 0]]);
});

test('shootNote: the うつ button says its cost and that a hit gives it back', () => {
  const { ACTION_COSTS, SHOT_HIT_AMMO } = require('../js/engine.js');
  assert.equal(Stage.shootNote(ACTION_COSTS.shoot, SHOT_HIT_AMMO), 'たま 1こ あてたら もどる');
  assert.equal(Stage.shootNote(1, 1), 'たま 1こ あてたら もどる');
  assert.equal(Stage.shootNote(2, 1), 'たま 2こ あてたら たま+1');
  assert.equal(Stage.shootNote(1, 0), 'たま 1こ');
});

test('powerUps: in the spurt a うつ hit is ⭐ and the ammo back, only うつ says so', () => {
  assert.deepEqual(Stage.powerUps(BONUS, 1).map((p) => [p.type, p.note]), [
    ['charge', 'たま +2'],
    ['shoot', 'あてたら ⭐3 たま+1'],
    ['pierce', 'あてたら ⭐3'],
    ['guard', 'ふせいだら たま+1'],
    ['reflect', 'あてたら ⭐3'],
  ]);
  assert.equal(Stage.powerUps({ chargeGain: 2, hitPoints: 4, guardAmmo: 1 }, 2)[1].note, 'あてたら ⭐4 たま+2');
  const { SPURT_BONUS, SHOT_HIT_AMMO } = require('../js/engine.js');
  assert.equal(Stage.powerUps(SPURT_BONUS, SHOT_HIT_AMMO)[1].note, `あてたら ⭐${SPURT_BONUS.hitPoints} たま+${SHOT_HIT_AMMO}`);
  // スパートの コールの カードも おなじ
  assert.deepEqual(Stage.callFor(6, 8, 2, BONUS, 1).powers, Stage.powerUps(BONUS, 1));
});

test('rules: うつ gives the ammo back on a hit, and つらぬく alone bursts against うつ', () => {
  const html = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'index.html'), 'utf8');
  const lines = html.split('\n');
  const shoot = lines.find((l) => l.includes('<li>🔫 うつ'));
  assert.ok(shoot && shoot.includes('あてたら') && shoot.includes('もどる'), shoot);
  const clash = lines.find((l) => l.includes('ぶつかる') && l.includes('つらぬく'));
  assert.ok(clash && clash.includes('つらぬく だけ くだけて') && clash.includes('そのまま とぶ'), clash);
  // ボタンの はじめの 書き方も（試合が はじまると ACTION_NOTES で 書きなおす）
  assert.ok(html.includes('<span class="action-note">たま 1こ あてたら もどる</span>'));
  assert.ok(!html.includes('たまボックス') && !html.includes('📦'));
});

test('starLog: trading ammo for ⭐ on a calm turn', () => {
  assert.equal(Stage.starLog('パパ', { id: 'p0', points: 1 }), '⭐ パパ は たまを ⭐に かえた！ ⭐+1');
  assert.equal(Stage.starLog('ママ', { id: 'p1', points: 2 }), '⭐ ママ は たまを ⭐に かえた！ ⭐+2');
});

test('starNote: the calm ⭐ button says what it costs and gives', () => {
  assert.equal(Stage.starNote(1), 'たま 1こ → ⭐1');
  assert.equal(Stage.starNote(2), 'たま 1こ → ⭐2');
});

test('bigStarLog: the first holder gets it, later it is taken, no move no line', () => {
  assert.equal(Stage.bigStarLog({ from: null, to: 'p1' }, nameOf), '🌟 ママ が でか⭐を ゲット！');
  assert.equal(Stage.bigStarLog({ from: 'p1', to: 'p2' }, nameOf), '🌟 たろう が ママ から でか⭐を うばった！');
  assert.equal(Stage.bigStarLog(null, nameOf), '');
  assert.equal(Stage.bigStarLog(undefined, nameOf), '');
});

test('autoNotes: who was decided for, in a fixed order', () => {
  assert.deepEqual(Stage.autoNotes({ unaligned: ['パパ'], full: ['ママ', 'たろう'], onlyCharge: ['じろう'] }), [
    'パパ は だれとも ならんでいないので じどうで ためる',
    'ママ・たろう は たまが いっぱいなので たま1こを ⭐に かえる',
    'じろう は ためるしか できないので じどうで ためる',
  ]);
  assert.deepEqual(Stage.autoNotes({}), []);
});

test('calmHint: the public calm choice is announced by name', () => {
  assert.equal(Stage.calmHint(['パパ', 'ママ']), 'パパ・ママ は だれとも ならんでいない！ ためる？ ⭐に かえる？');
});

// ---------- ボーナス⭐はっぴょう・けっか ----------
test('awardPlus: each award shows its own points (でか⭐ is +3)', () => {
  assert.equal(Stage.awardPlus({ key: 'shots', points: 1 }), '⭐+1');
  assert.equal(Stage.awardPlus({ key: 'bigStar', points: 3 }), '⭐+3');
  assert.equal(Stage.awardPlus({ key: 'old' }), '⭐+1'); // points が ない ふるい形は +1
});

test('awardDesc: count awards say how many times, でか⭐ does not', () => {
  assert.equal(Stage.awardDesc({ key: 'shots', desc: 'いちばん たくさん うった', value: 4 }), 'いちばん たくさん うった（4かい）');
  assert.equal(Stage.awardDesc({ key: 'bigStar', desc: 'さいごに でか⭐を もっていた', value: 3 }), 'さいごに でか⭐を もっていた');
});

test('resultStats: hits landed, hits taken and ⭐ gathered (no more pickups)', () => {
  assert.equal(Stage.resultStats({ landedCount: 3, hitCount: 1, gatherCount: 2 }), 'あてた 3・あてられた 1・あつめた 2');
  assert.equal(Stage.resultStats({ landedCount: 0, hitCount: 0 }), 'あてた 0・あてられた 0・あつめた 0');
});

// ---------- あそびかた（レビューの指摘：1いどうしで あてても ボーナスは ない） ----------
test('rules: the 1い bonus is for a player who is not 1い', () => {
  const html = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'index.html'), 'utf8');
  const line = html.split('\n').find((l) => l.includes('1いの 人に') || l.includes('1いに あてたら'));
  assert.ok(line, 'the rules mention the 1い bonus');
  assert.match(line, /1いじゃない 人が/);
});

// ---------- みんなが 公平に（2026-12-24）：さいごの 賞は 称号だけ ----------
test('awardPlus: a title-only award (no ⭐) says so instead of ⭐+0', () => {
  assert.equal(Stage.awardPlus({ key: 'shots', points: 0 }), 'しょうごう ゲット！');
  assert.equal(Stage.awardPlus({ key: 'bigStar', points: 3 }), '⭐+3');
});

test('rules and result screen: the closing awards are titles and do not add ⭐', () => {
  const html = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'index.html'), 'utf8');
  assert.ok(!html.includes('ボーナス⭐'), 'no ボーナス⭐ wording is left');
  const line = html.split('\n').find((l) => l.includes('しょうごうの はっぴょう'));
  assert.ok(line && line.includes('⭐は ふえない'), 'the rules say the titles add no ⭐');
  assert.match(html, /<h2>🎉 しょうごう はっぴょう！<\/h2>/);
  const mid = html.split('\n').find((l) => l.includes('まんなか'));
  assert.ok(mid && mid.includes('⭐が すくない'), 'the rules explain who stands in the middle of a three');
});
