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

// ==================== バトル演出（ヒットストップ・カメラ・伸び縮み・顔） ====================
const near = (a, b) => Math.abs(a - b) < 1e-6;

test('freezePlan sorts the hit-stops and merges ones at the same moment, keeping the longest', () => {
  assert.deepEqual(
    GameRenderer.freezePlan([{ at: 500, dur: 60 }, { at: 200, dur: 90 }, { at: 500, dur: 110 }, { at: 300, dur: 0 }]),
    [{ at: 200, dur: 90 }, { at: 500, dur: 110 }],
  );
  assert.deepEqual(GameRenderer.freezePlan([]), []);
});

test('stopTime holds the animation still during a hit-stop and resumes after it', () => {
  const fr = [{ at: 200, dur: 100 }, { at: 500, dur: 50 }];
  assert.equal(GameRenderer.stopTime(150, []), 150);
  assert.equal(GameRenderer.stopTime(150, fr), 150);
  assert.equal(GameRenderer.stopTime(200, fr), 200);
  assert.equal(GameRenderer.stopTime(260, fr), 200, 'frozen');
  assert.equal(GameRenderer.stopTime(350, fr), 250);
  assert.equal(GameRenderer.stopTime(620, fr), 500, 'frozen again');
  assert.equal(GameRenderer.stopTime(700, fr), 550);
  let last = -1;
  for (let t = 0; t < 900; t += 7) {
    const a = GameRenderer.stopTime(t, fr);
    assert.ok(a >= last, `went backwards at ${t}`);
    last = a;
  }
});

test('stopStart gives the real time an animation moment is reached (the start of its hit-stop)', () => {
  const fr = [{ at: 200, dur: 100 }, { at: 500, dur: 50 }];
  assert.equal(GameRenderer.stopStart(100, fr), 100);
  assert.equal(GameRenderer.stopStart(200, fr), 200);
  assert.equal(GameRenderer.stopStart(500, fr), 600);
  assert.equal(GameRenderer.stopStart(800, fr), 950);
  for (const a of [0, 200, 333, 500, 800]) assert.equal(GameRenderer.stopTime(GameRenderer.stopStart(a, fr), fr), a);
});

// p0 が右へうち、p1（4マス先）が p1Action をする。final ならさいごのターン
const duel = (final, p1Action = { type: 'charge' }) => {
  const g = new E.GameManager();
  g.setupGame([{ name: 'A' }, { name: 'B' }], 5, { seed: 'hs', maxTurns: 8 });
  if (final) g.currentTurn = g.maxTurns - 1;
  g.players.get('p0').pos = { x: 0, y: 2 };
  g.players.get('p1').pos = { x: 4, y: 2 };
  g.players.get('p1').ammo = 2;
  const result = g.resolveTurn(new Map([['p0', { type: 'shoot', direction: 'right' }], ['p1', p1Action]]));
  return { g, result };
};

test('playResolution waits for the hit-stop as well as the bullets', () => {
  const { g, result } = duel(false);
  const r = bareRenderer(g);
  r.playResolution(result);
  try {
    const S = GameRenderer.STEP_MS;
    assert.equal(r.resolution.ms, GameRenderer.LAUNCH_MS + 4 * S + GameRenderer.RESOLUTION_TAIL_MS + GameRenderer.HITSTOP_MS.hit);
  } finally { r.cancel('resolution'); }
});

// 2026-12-24 ユーザーの希望「最後の攻撃シーンはかなりスローモーションに」: 1.6倍 → 3倍
test('the final turn plays the aim and the bullets in heavy slow motion (3x) with a longer hit-stop', () => {
  const { g, result } = duel(true);
  assert.equal(result.turn, g.maxTurns - 1);
  const r = bareRenderer(g);
  r.playResolution(result);
  try {
    assert.equal(GameRenderer.FINAL_SLOW, 3, 'much slower than the old 1.6x');
    assert.equal(r.resolution.final, true);
    assert.ok(near(r.resolution.step, GameRenderer.STEP_MS * 3));
    assert.ok(near(r.resolution.launch, GameRenderer.LAUNCH_MS * 3), 'the aim is slow too');
    const stop = GameRenderer.HITSTOP_MS.hit * GameRenderer.FINAL_STOP;
    assert.ok(stop > GameRenderer.HITSTOP_MS.hit);
    // 当たったら スローの まま ゆれつづけるので、ゆれが おさまるまで 待つ
    const land = r.resolution.launch + 4 * r.resolution.step + stop, Q = GameRenderer.FINAL_QUAKE;
    assert.ok(near(r.resolution.ms, Math.max(land + GameRenderer.RESOLUTION_TAIL_MS, land + Q.ms + Q.settle)));
    assert.ok(r.resolution.ms >= 4000 && r.resolution.ms <= 9000, `${r.resolution.ms}ms`);
  } finally { r.cancel('resolution'); }
});

test('shakeOffset with a hold keeps shaking hard through the hold, then calms down', () => {
  const fx = [{ type: 'shake', t0: 0, dur: 1600, mag: 20, hold: 700, rate: 2 }];
  const peak = (a, b) => {
    let m = 0;
    for (let t = a; t < b; t += 3) { const o = GameRenderer.shakeOffset(fx, t, false); m = Math.max(m, Math.hypot(o.x, o.y)); }
    return m;
  };
  assert.ok(peak(0, 100) > 14, 'hard from the start');
  assert.ok(peak(550, 700) > 14, 'still hard at the end of the hold');
  assert.ok(peak(1450, 1600) < 4, 'calm at the end');
  for (let t = 0; t < 1700; t += 7) {
    const o = GameRenderer.shakeOffset(fx, t, false);
    assert.ok(Math.abs(o.x) <= 20 && Math.abs(o.y) <= 20, `t=${t}`);
  }
  assert.deepEqual(GameRenderer.shakeOffset(fx, 300, true), { x: 0, y: 0 }, 'not with reduced motion');
});

test('a hit fires at the start of its hit-stop and the explosion is released when it ends', () => {
  const { g, result } = duel(false);
  const r = bareRenderer(g);
  r.playResolution(result);
  try {
    const t0 = r.resolution.t0, at = GameRenderer.LAUNCH_MS + 4 * GameRenderer.STEP_MS, stop = GameRenderer.HITSTOP_MS.hit;
    r.update(t0 + at - 1);
    assert.equal(r.effects.some(e => e.type === 'impact'), false);
    r.update(t0 + at + 1);
    const imp = r.effects.find(e => e.type === 'impact');
    assert.ok(imp, 'impact frame');
    assert.ok(near(imp.t0, t0 + at));
    const text = r.effects.find(e => e.type === 'hit');
    assert.ok(near(text.t0, t0 + at + stop), 'ヒット！ waits for the hit-stop');
    assert.ok(r.effects.some(e => e.type === 'zoom'), 'camera punch-in');
    assert.ok(r.effects.some(e => e.type === 'speedlines'), 'speed lines');
  } finally { r.cancel('resolution'); }
});

test('reduced motion keeps the hit-stop but drops zoom, speed lines and board flashes', () => {
  const { g, result } = duel(false);
  const r = bareRenderer(g);
  r.reduced = true;
  r.playResolution(result);
  try {
    const t0 = r.resolution.t0, at = GameRenderer.LAUNCH_MS + 4 * GameRenderer.STEP_MS;
    assert.equal(r.resolution.ms, GameRenderer.LAUNCH_MS + 4 * GameRenderer.STEP_MS + GameRenderer.RESOLUTION_TAIL_MS + GameRenderer.HITSTOP_MS.hit);
    r.update(t0 + at + 1);
    assert.ok(r.effects.some(e => e.type === 'impact'));
    for (const type of ['zoom', 'speedlines', 'flash', 'dim', 'shake']) assert.equal(r.effects.some(e => e.type === type), false, type);
  } finally { r.cancel('resolution'); }
});

test('zoomAt punches the camera in toward the impact and settles back', () => {
  const z = { type: 'zoom', t0: 100, hold: 110, dur: 430, mag: 0.07, x: 50, y: 60 };
  assert.deepEqual(GameRenderer.zoomAt([], 0, false), { scale: 1, x: 0, y: 0 });
  assert.equal(GameRenderer.zoomAt([z], 99, false).scale, 1);
  const peak = GameRenderer.zoomAt([z], 100 + GameRenderer.ZOOM_IN_MS, false);
  assert.ok(near(peak.scale, 1.07));
  assert.ok(near(peak.x, 50) && near(peak.y, 60));
  assert.ok(near(GameRenderer.zoomAt([z], 200, false).scale, 1.07), 'holds during the hit-stop');
  const mid = GameRenderer.zoomAt([z], 350, false).scale;
  assert.ok(mid > 1 && mid < 1.07);
  assert.equal(GameRenderer.zoomAt([z], 530, false).scale, 1);
  assert.equal(GameRenderer.zoomAt([z], 200, true).scale, 1, 'no zoom with reduced motion');
  const many = [z, { ...z, mag: 0.1 }, { ...z, mag: 0.1 }];
  assert.ok(GameRenderer.zoomAt(many, 200, false).scale <= 1 + GameRenderer.ZOOM_MAX + 1e-9);
});

test('squash stretches the piece on takeoff, squashes it on landing and ends round', () => {
  const s0 = GameRenderer.squash(0), s1 = GameRenderer.squash(1);
  assert.ok(near(s0.sx, 1) && near(s0.sy, 1));
  assert.ok(near(s1.sx, 1) && near(s1.sy, 1));
  const up = GameRenderer.squash(0.12);
  assert.ok(up.sy > 1.05 && up.sx < 1, 'tall and thin while taking off');
  const land = GameRenderer.squash(GameRenderer.HOP_AIR + 0.01);
  assert.ok(land.sy < 0.9 && land.sx > 1.05, 'flat and wide right after landing');
  for (let t = 0; t <= 1; t += 0.01) {
    const s = GameRenderer.squash(t);
    assert.ok(s.sy > 0.6 && s.sy < 1.4 && s.sx > 0.6 && s.sx < 1.4, `t=${t}`);
  }
});

test('faceDetail drops face details on small pieces', () => {
  assert.equal(GameRenderer.faceDetail(4), 0);
  assert.equal(GameRenderer.faceDetail(10), 1); // 9×9 の盤をスマホで（1マス 34px くらい）
  assert.equal(GameRenderer.faceDetail(36), 2); // タブレットの大きなマス
});

test('faces: the shooter aims, then smiles; the target goes dizzy after the hit-stop and recovers', () => {
  const { g, result } = duel(false);
  const r = bareRenderer(g);
  const p0 = g.players.get('p0'), p1 = g.players.get('p1');
  r.playResolution(result);
  try {
    const t0 = r.resolution.t0, at = GameRenderer.LAUNCH_MS + 4 * GameRenderer.STEP_MS;
    r.update(t0 + 10);
    assert.equal(r.faceOf(p0, t0 + 10).mood, 'aim');
    assert.deepEqual(r.faceOf(p0, t0 + 10).look, { x: 1, y: 0 });
    assert.equal(r.faceOf(p1, t0 + 10).mood, 'sparkle');
    const after = t0 + at + GameRenderer.HITSTOP_MS.hit + 20;
    r.update(after);
    assert.equal(r.faceOf(p1, after).mood, 'dizzy');
    assert.equal(r.faceOf(p0, after).mood, 'happy');
    const later = after + GameRenderer.DIZZY_MS + 10;
    r.update(later);
    assert.notEqual(r.faceOf(p1, later).mood, 'dizzy');
  } finally { r.cancel('resolution'); }
});

test('faces: a guard braces, and everyone looks normal when nothing is happening', () => {
  const { g, result } = duel(false, { type: 'guard' });
  const r = bareRenderer(g);
  const p1 = g.players.get('p1');
  const idle = r.faceOf(p1, 0);
  assert.equal(idle.mood, 'normal');
  assert.deepEqual(idle.look, { x: 0, y: 0 });
  r.playResolution(result);
  try { assert.equal(r.faceOf(p1, r.resolution.t0 + 10).mood, 'brace'); } finally { r.cancel('resolution'); }
});

test('faces: a hopping piece looks where it is going', () => {
  const g = new E.GameManager();
  g.setupGame([{ name: 'A' }, { name: 'B' }], 5, { seed: 'mv' });
  const p0 = g.players.get('p0');
  p0.pos = { x: 2, y: 2 };
  const r = bareRenderer(g);
  r.playMove(new Map([['p0', { x: 0, y: 2 }]]), new Map([['p0', { dir: 'right', dist: 2 }]]));
  try {
    const f = r.faceOf(p0, r.move.t0 + 100);
    assert.equal(f.mood, 'hop');
    assert.deepEqual(f.look, { x: 1, y: 0 });
  } finally { r.cancel('move'); }
});

// p0 と p1 が向かい合い、p2 はだれとも並ばない盤
const showdownGame = () => {
  const g = new E.GameManager();
  g.setupGame([{ name: 'A' }, { name: 'B' }, { name: 'C' }], 5, { seed: 'sd' });
  g.players.get('p0').pos = { x: 0, y: 2 };
  g.players.get('p1').pos = { x: 4, y: 2 };
  g.players.get('p2').pos = { x: 2, y: 0 };
  return g;
};

test('playShowdown makes the facing players glare at each other and keeps the renderer busy', async () => {
  const g = showdownGame();
  const pairs = g.getShowdownPairs();
  assert.deepEqual(pairs, [['p0', 'p1']]);
  const r = bareRenderer(g);
  const first = r.playShowdown(pairs, { final: true }, 5000);
  assert.ok(r.showdown);
  assert.equal(r.showdown.final, true);
  assert.equal(r.needsFrame(r.showdown.t0 + 10), true);
  const now = r.showdown.t0 + 100;
  const f0 = r.faceOf(g.players.get('p0'), now), f1 = r.faceOf(g.players.get('p1'), now);
  assert.equal(f0.mood, 'aim');
  assert.deepEqual(f0.look, { x: 1, y: 0 });
  assert.equal(f1.mood, 'aim');
  assert.deepEqual(f1.look, { x: -1, y: 0 });
  assert.equal(r.faceOf(g.players.get('p2'), now).mood, 'normal');
  // 重ねて呼ぶと前のものは打ち切られる（前の Promise は resolve）
  const second = r.playShowdown(pairs, {}, 5000);
  await first;
  assert.equal(r.showdown.final, false);
  r.cancel('showdown');
  await second;
  assert.equal(r.showdown, null);
});

test('playShowdown with no pairs resolves right away', async () => {
  const r = bareRenderer(showdownGame());
  const p = r.playShowdown([]);
  assert.ok(!r.showdown);
  await p;
  assert.ok(typeof GameRenderer.SHOWDOWN_MS === 'number' && GameRenderer.SHOWDOWN_MS >= 800 && GameRenderer.SHOWDOWN_MS <= 1500);
});

// ==================== 順位・盛り上がる盤・ラストスパートの演出 ====================
test('heatLevel starts calm, rises every turn before the last spurt and peaks on the final turn', () => {
  const H = (t, max = 8) => GameRenderer.heatLevel(t, max, 2);
  assert.equal(H(0), 0);
  for (let t = 1; t < 8; t++) assert.ok(H(t) > H(t - 1), `turn ${t} is hotter than turn ${t - 1}`);
  assert.ok(H(5) < GameRenderer.HEAT_SPURT, 'still before the spurt');
  assert.ok(H(5) >= 0.6, 'just before the spurt is already warm');
  assert.ok(H(6) >= GameRenderer.HEAT_SPURT && H(6) < 1, 'the spurt');
  assert.equal(H(7), 1, 'the final turn is the hottest');
  assert.equal(H(8), 1, 'stays at the peak after the final turn');
  assert.equal(H(-1), 0);
  for (let t = 1; t < 15; t++) assert.ok(H(t, 15) > H(t - 1, 15));
  assert.ok(H(12, 15) < GameRenderer.HEAT_SPURT && H(13, 15) >= GameRenderer.HEAT_SPURT);
  // 短い試合（全部ラストスパート）や、ターン数がないとき
  assert.ok(H(0, 2) >= GameRenderer.HEAT_SPURT);
  assert.equal(H(1, 2), 1);
  assert.equal(H(0, 1), 1);
  assert.equal(GameRenderer.heatLevel(3, undefined, 2), 0);
});

// '#rrggbb' の明るさ（相対輝度）
const luminance = (hex) => {
  const n = parseInt(hex.slice(1), 16), ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map(v => {
    const c = v / 255; return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
};
const rgbOf = (hex) => { const n = parseInt(hex.slice(1), 16); return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 }; };

test('heatColors turns the board from cool to warm while the cells stay dark behind the pieces', () => {
  const cool = GameRenderer.heatColors(0), warm = GameRenderer.heatColors(GameRenderer.heatLevel(5, 8, 2));
  for (const c of [cool, warm, GameRenderer.heatColors(1)]) {
    for (const k of ['bg', 'cellA', 'cellB', 'grid', 'border', 'label', 'glow']) assert.match(c[k], /^#[0-9a-f]{6}$/, k);
  }
  assert.ok(rgbOf(cool.cellB).b > rgbOf(cool.cellB).r, 'cool blue at the start');
  assert.ok(rgbOf(warm.cellB).r > rgbOf(warm.cellB).b, 'warm red before the spurt');
  let lastRed = -1;
  for (let h = 0; h <= 1.0001; h += 0.05) {
    const c = GameRenderer.heatColors(h);
    for (const k of ['bg', 'cellA', 'cellB']) assert.ok(luminance(c[k]) < 0.03, `${k} at ${h.toFixed(2)} is dark`);
    assert.ok(rgbOf(c.border).r >= lastRed, `border gets redder at ${h.toFixed(2)}`);
    lastRed = rgbOf(c.border).r;
  }
});

test('boardRanks shares a place on ties and shows nothing while everyone is tied', () => {
  const ranks = (list) => Object.fromEntries(GameRenderer.boardRanks(list));
  assert.deepEqual(ranks([['p0', 0], ['p1', 0], ['p2', 0]]), { p0: null, p1: null, p2: null });
  assert.deepEqual(ranks([['p0', 3], ['p1', 1], ['p2', 3], ['p3', 0]]), { p0: 1, p1: 3, p2: 1, p3: 4 });
  assert.deepEqual(ranks([['p0', 2], ['p1', 5]]), { p0: 2, p1: 1 });
  assert.deepEqual(ranks([['p0', 4]]), { p0: null });
  // ゲームの順位（getRankings）と同じ数え方
  const g = new E.GameManager();
  g.setupGame(['A', 'B', 'C', 'D', 'E', 'F'].map(name => ({ name })), 7, { seed: 'rk' });
  [2, 5, 2, 0, 5, 1].forEach((s, i) => { g.players.get(`p${i}`).score = s; });
  const mine = GameRenderer.boardRanks([...g.players.values()].map(p => [p.id, p.score]));
  for (const { player, rank } of g.getRankings()) assert.equal(mine.get(player.id), rank, player.id);
});

// p0 が右へうち、p1（4マス先）が p1Action をする。turn（0 始まり）のターンとして解決する
const duelAt = (turn, p1Action = { type: 'charge' }, p1Ammo = 2) => {
  const g = new E.GameManager();
  g.setupGame([{ name: 'A' }, { name: 'B' }], 5, { seed: 'hs', maxTurns: 8 });
  g.currentTurn = turn;
  g.players.get('p0').pos = { x: 0, y: 2 };
  g.players.get('p1').pos = { x: 4, y: 2 };
  g.players.get('p1').ammo = p1Ammo;
  const result = g.resolveTurn(new Map([['p0', { type: 'shoot', direction: 'right' }], ['p1', p1Action]]));
  return { g, result };
};
const hitAt = (r) => r.resolution.t0 + GameRenderer.LAUNCH_MS + 4 * GameRenderer.STEP_MS;

test('the board keeps this turn\'s stars out of the ranks until the bullet lands', () => {
  const { g, result } = duelAt(0);
  assert.equal(g.players.get('p0').score, 1);
  const r = bareRenderer(g);
  r.showReveal(result.actions);
  try {
    assert.equal(r.shownScores(r.reveal.t0 + 10).get('p0'), 0, 'not during the reveal');
    assert.equal(r.boardRanksAt(r.reveal.t0 + 10).get('p0'), null);
  } finally { r.cancel('reveal'); }
  r.playResolution(result);
  try {
    const at = hitAt(r), stop = GameRenderer.HITSTOP_MS.hit;
    assert.equal(r.shownScores(at + stop - 1).get('p0'), 0, 'not before the explosion');
    assert.equal(r.shownScores(at + stop + 1).get('p0'), 1, 'counted when +1⭐ appears');
    assert.equal(r.boardRanksAt(at + stop + 1).get('p0'), 1);
    assert.equal(r.boardRanksAt(at + stop + 1).get('p1'), 2);
  } finally { r.cancel('resolution'); }
  assert.equal(r.shownScores(0).get('p0'), 1, 'real scores once the animation is over');
});

test('the score is part of the signature, and a rank change pops the badge only for a moment', () => {
  const g = showdownGame();
  const r = Object.assign(bareRenderer(g), { rankSeen: new Map(), focusId: null });
  const before = r.signature();
  g.players.get('p1').score = 2;
  assert.notEqual(r.signature(), before, 'a new score redraws the board');
  r.trackRanks(1000);
  r.lastSig = r.signature(); r.wasBusy = false;
  assert.equal(r.needsFrame(1000), true, 'the new badges pop');
  assert.equal(r.needsFrame(1000 + GameRenderer.RANK_POP_MS + 1), true, 'one last frame');
  assert.equal(r.needsFrame(1000 + GameRenderer.RANK_POP_MS + 2), false, 'then it rests');
  // 順位が変わらなければ、もう一度ぽんとはしない
  r.trackRanks(5000);
  assert.equal(r.needsFrame(5001), false);
  g.players.get('p0').score = 3;
  r.trackRanks(6000);
  r.lastSig = r.signature();
  assert.equal(r.needsFrame(6010), true);
  // 動きを減らす設定なら、ぽんとしない
  const q = Object.assign(bareRenderer(showdownGame()), { rankSeen: new Map(), focusId: null, reduced: true });
  q.game.players.get('p2').score = 1;
  q.trackRanks(1000);
  q.lastSig = q.signature(); q.wasBusy = false;
  assert.equal(q.needsFrame(1001), false);
});

test('the hot spurt board does not keep redrawing when nothing moves', () => {
  const g = showdownGame();
  g.maxTurns = 8; g.currentTurn = 7;
  const r = Object.assign(bareRenderer(g), { rankSeen: new Map(), focusId: null });
  assert.equal(r.heat(), 1);
  assert.equal(r.isSpurt(), true);
  r.lastSig = r.signature(); r.wasBusy = false;
  assert.equal(r.needsFrame(100), false);
  g.currentTurn = 6;
  assert.equal(r.needsFrame(200), true, 'a new heat level redraws once');
});

test('the board heat and the spurt marks follow the turn being resolved, not the next one', () => {
  // 7ターン目（0 始まりで 5）はまだラストスパートの前。resolveTurn のあと game は 6 に進んでいる
  const { g, result } = duelAt(5, { type: 'guard' });
  assert.equal(g.isLastSpurt(), true);
  assert.equal(result.spurt, false);
  const r = Object.assign(bareRenderer(g), { rankSeen: new Map() });
  r.showReveal(result.actions);
  try {
    assert.equal(r.reveal.spurt, false);
    assert.equal(r.isSpurt(), false);
    assert.equal(r.heat(), GameRenderer.heatLevel(5, 8, 2));
  } finally { r.cancel('reveal'); }
  r.playResolution(result);
  try { assert.equal(r.isSpurt(), false); } finally { r.cancel('resolution'); }
  assert.equal(r.isSpurt(), true, 'the next turn is the spurt');
  // ラストスパートのターンなら吹き出しにも 🔥
  const s = duelAt(6, { type: 'guard' });
  const r2 = bareRenderer(s.g);
  r2.showReveal(s.result.actions);
  try { assert.equal(r2.reveal.spurt, true); } finally { r2.cancel('reveal'); }
  // アプリから spurt を渡すこともできる
  r2.showReveal(new Map([['p0', { type: 'charge' }]]), 1200, { spurt: true });
  try { assert.equal(r2.reveal.spurt, true); } finally { r2.cancel('reveal'); }
});

test('spurt guard: a block shows たま +1 beside the blocker (no ⭐), and the dots wait for it', () => {
  const { g, result } = duelAt(6, { type: 'guard' }, 1);
  const blocked = result.hits.find(h => h.kind === 'blocked');
  assert.equal(blocked.points, 0);
  assert.equal(blocked.gain, 1);
  const p1 = g.players.get('p1');
  assert.equal(p1.ammo, 2);
  const r = bareRenderer(g);
  r.showReveal(result.actions);
  try { assert.equal(r.shownAmmo(p1, r.reveal.t0 + 10), 1, 'not during the reveal'); } finally { r.cancel('reveal'); }
  r.playResolution(result);
  try {
    const at = hitAt(r) + GameRenderer.HITSTOP_MS.blocked;
    assert.equal(r.shownAmmo(p1, at - 1), 1, 'the old ammo until the block');
    r.update(at + 200);
    const guard = r.effects.find(e => e.type === 'guard' && e.id === 'p1');
    assert.ok(guard && guard.charged && !guard.gold, 'a charged (not gold) shield');
    const plus = r.effects.find(e => e.type === 'points' && e.ammo);
    assert.ok(plus && plus.text === '+1' && plus.side, 'たま +1 beside the blocker');
    assert.deepEqual(plus.pos, p1.pos);
    assert.equal(r.effects.some(e => e.type === 'points' && e.text.includes('⭐')), false, 'no ⭐ for a block');
    assert.equal(r.shownAmmo(p1, plus.t0 - 1), 1);
    assert.equal(r.shownAmmo(p1, plus.t0), 2, 'the dot fills with the +1');
    assert.equal(r.shownScores(at + 200).get('p1'), 0);
  } finally { r.cancel('resolution'); }
  // たまが いっぱいなら +1 は出ない。ラストスパートの前は ふつうの盾
  for (const [turn, ammo] of [[6, 3], [0, 1]]) {
    const { g: g2, result: res2 } = duelAt(turn, { type: 'guard' }, ammo);
    const r2 = bareRenderer(g2);
    r2.playResolution(res2);
    try {
      r2.update(hitAt(r2) + GameRenderer.HITSTOP_MS.blocked + 200);
      assert.equal(r2.effects.some(e => e.type === 'points'), false, `turn ${turn} ammo ${ammo}`);
      assert.ok(!r2.effects.find(e => e.type === 'guard').charged);
      assert.ok(r2.effects.some(e => e.type === 'hit' && e.text === 'ガード！'));
    } finally { r2.cancel('resolution'); }
  }
});

test('spurt charge: a double charge with +2, and a bigger +3⭐ for a hit', () => {
  const { g, result } = duelAt(6, { type: 'charge' }, 0);
  const r = bareRenderer(g);
  r.playResolution(result);
  try {
    const charge = r.effects.find(e => e.type === 'charge' && e.id === 'p1');
    assert.equal(charge.power, 2);
    const plus = r.effects.find(e => e.type === 'points' && e.text === '+2');
    assert.ok(plus, '+2 over the charger');
    assert.deepEqual(plus.pos, g.players.get('p1').pos);
    r.update(hitAt(r) + GameRenderer.HITSTOP_MS.hit + 20);
    const pts = r.effects.find(e => e.type === 'points' && e.text === '+3⭐');
    assert.ok(pts && pts.big, 'big +3⭐');
    assert.equal(r.resolution.spurt, true);
  } finally { r.cancel('resolution'); }
  // ふつうのターンは +テキストなし
  const n = duelAt(0, { type: 'charge' }, 0);
  const rn = bareRenderer(n.g);
  rn.playResolution(n.result);
  try {
    assert.ok(!rn.effects.find(e => e.type === 'charge').power);
    assert.equal(rn.effects.some(e => e.type === 'points'), false);
  } finally { rn.cancel('resolution'); }
});

test('spurt reflect burns: the reflect effect is fiery', () => {
  const { g, result } = duelAt(6, { type: 'reflect' });
  const r = bareRenderer(g);
  r.playResolution(result);
  try {
    r.update(hitAt(r) + GameRenderer.HITSTOP_MS.reflect + 20);
    const rf = r.effects.find(e => e.type === 'reflect');
    assert.ok(rf && rf.fire);
  } finally { r.cancel('resolution'); }
});

// ==================== ギミックと残りガード・CPU のカード（2026-12-20） ====================
// 何でも受けつける ctx（描いた fillText を覚えておく）。DOM なしで draw() を通すため
const fakeCtx = () => {
  const texts = [];
  const grad = { addColorStop() {} };
  const t = {};
  return new Proxy(t, {
    get(o, k) {
      if (k === 'texts') return texts;
      if (k in o) return o[k];
      if (k === 'measureText') return (s) => ({ width: String(s).length * 8 });
      if (typeof k === 'string' && k.startsWith('create')) return () => grad;
      if (k === 'fillText') return (s) => { texts.push(String(s)); };
      // 本物のキャンバスと同じく、半径が負なら投げる
      if (k === 'arc') return (x, y, r) => { if (r < 0) throw new RangeError(`arc radius ${r}`); };
      if (k === 'ellipse') return (x, y, rx, ry) => { if (rx < 0 || ry < 0) throw new RangeError(`ellipse radius ${rx},${ry}`); };
      return () => {};
    },
    set(o, k, v) { o[k] = v; return true; },
  });
};
const drawable = (g, extra = {}) => Object.assign(bareRenderer(g), {
  rankSeen: new Map(), focusId: null, ctx: fakeCtx(), viewSize: 60 * g.mapSize + 32, dpr: 1,
}, extra);
// 1ターンを acts（{ p0: { type: ... }, ... }。書いていない人は ためる）で解決する
const play = (g, acts) => g.resolveTurn(new Map(Object.entries(acts)));
// 時計を t にとめて 描く
const drawAt = (r, t) => {
  const real = performance.now;
  performance.now = () => t;
  try { r.draw(); } finally { performance.now = real; }
};
// p0 と p1 が向かい合い、p2 は CPU。ギミックはぜんぶオン
const gimmickGame = () => {
  const g = new E.GameManager();
  g.setupGame([{ name: 'A' }, { name: 'B' }, { name: 'C', isCPU: true }], 5, { seed: 'gm', gimmicks: { bigStar: true, happening: true } });
  g.players.get('p0').pos = { x: 0, y: 2 };
  g.players.get('p1').pos = { x: 4, y: 2 };
  g.players.get('p2').pos = { x: 2, y: 0 };
  return g;
};
// setTimeout だけ止めた時計で、Promise が いつ resolve するかを見る
const settled = (p) => { const s = { done: false }; p.then(() => { s.done = true; }); return s; };
const flush = () => new Promise(res => setImmediate(res));

test('the remaining guards are part of the signature', () => {
  const g = gimmickGame();
  const r = drawable(g);
  const before = r.signature();
  g.players.get('p1').guardStreak = 1;
  assert.equal(g.guardsLeft('p1'), 1);
  assert.notEqual(r.signature(), before, 'a used guard redraws the board');
  const one = r.signature();
  g.players.get('p1').guardStreak = 2;
  assert.notEqual(r.signature(), one);
});

test('board stars are gone: no star pickups, no star rain, and game.stars is never read', () => {
  const g = gimmickGame();
  const r = drawable(g);
  for (const m of ['playPickups', 'drawStars', 'drawStarRain', 'happeningStarRain', 'starHidden', 'landedPopStart']) assert.equal(typeof r[m], 'undefined', m);
  assert.equal('starRain' in GameRenderer.HAPPENING_BUILDERS, false);
  assert.equal(GameRenderer.HAPPENING_BUILDERS.double, 'happeningDouble');
  const before = r.signature();
  g.stars = [{ x: 1, y: 1 }, { x: 3, y: 3, big: true }];
  assert.equal(r.signature(), before, 'leftover stars on the game are ignored');
  r.draw();
  assert.equal(r.ctx.texts.filter(s => s === '3').length, 2, 'nothing drawn for them (only the coordinates)');
});

test('the big star holder is part of the signature', () => {
  const g = gimmickGame();
  const r = drawable(g);
  assert.equal(g.bigStarHolder, null);
  const before = r.signature();
  g.bigStarHolder = 'p1';
  const held = r.signature();
  assert.notEqual(held, before, 'the big star shows up on its holder');
  g.bigStarHolder = 'p0';
  assert.notEqual(r.signature(), held, 'the big star changed hands');
  const later = performance.now() + 1e6;
  r.lastSig = r.signature(); r.wasBusy = false;
  assert.equal(r.needsFrame(later), false, 'the board rests');
  g.bigStarHolder = 'p1';
  assert.equal(r.needsFrame(later), true, 'and redraws when the holder changes');
});

test('the board draws guard shields, the big star on its holder with its 3 and CPU cards without errors', () => {
  const g = gimmickGame();
  const r = drawable(g);
  r.setCpuReady(['p2']);
  r.draw();
  // 「3」は 座標の数字に 2つ（たてと よこ）。でか⭐ は もっている人が いるときだけ 1つ
  const threes = () => r.ctx.texts.filter(s => s === '3').length;
  assert.equal(threes(), 2, 'nobody holds the big star yet');
  assert.ok(r.ctx.texts.includes('？'), 'the face-down card');
  g.bigStarHolder = 'p1';
  r.ctx.texts.length = 0;
  r.draw();
  assert.equal(r.bigStarHeldBy(performance.now()), 'p1');
  assert.equal(threes(), 3, 'the 3 on the big star of its holder');
  g.players.get('p0').ammo = 3;
  r.ctx.texts.length = 0;
  r.setCpuReady(null);
  r.draw();
  assert.equal(r.ctx.texts.includes('？'), false, 'no cards once cleared');
  // ギミックが オフなら 出さない
  g.gimmicks.bigStar = false;
  r.ctx.texts.length = 0;
  r.draw();
  assert.equal(threes(), 2);
  assert.equal(r.bigStarHeldBy(performance.now()), null);
});

test('the held big star sits at the lower right of its piece, clear of the face, the dots, the rank mark and the name', () => {
  for (const cs of [24, 34, 46, 60, 100, 180]) {
    const r = Object.assign(bareRenderer({ players: new Map() }), { cellSize: cs });
    const cx = 300, cy = 300, R = cs * 0.3;
    const s = GameRenderer.heldStarAt(cx, cy, cs);
    const box = { l: s.x - s.outer, r: s.x + s.outer, t: s.y - s.outer, b: s.y + s.outer };
    assert.ok(s.outer >= 4, `big enough at ${cs}`);
    // 顔: 目は 右を見て きらきらでも 中心から 0.69R まで。⭐ の 左の とがり（0.951 × 半径）は その外
    assert.ok(s.x - s.outer * 0.951 >= cx + R * 0.69, `face at ${cs}`);
    // たまの ● と 盾のしるしの 列（drawAmmo / drawGuards と同じ高さ）より下
    const L = r.guardLayout(), rowBottom = cy - R - L.r - L.lift + Math.max(L.r, L.h / 2);
    assert.ok(box.t > rowBottom, `dots at ${cs}`);
    // 名前（中心 cy + R + 11、高さは いちばん大きくて max(9, cs × 0.22)）より上
    assert.ok(box.b < cy + R + 11 - Math.max(9, cs * 0.22) / 2, `name at ${cs}`);
    // 順位のしるしは 駒の 左上。となりの駒の 体には とどかない
    assert.ok(box.l > cx, `rank mark at ${cs}`);
    assert.ok(box.r < cx + cs - R, `next piece at ${cs}`);
  }
});

test('the big star stays on its old holder until the deciding hit lands, then flies to the shooter', () => {
  const g = gimmickGame();
  g.bigStarHolder = 'p1';
  const result = play(g, { p0: { type: 'shoot', direction: 'right' } });
  assert.deepEqual(result.bigStarMove, { from: 'p1', to: 'p0' });
  assert.equal(g.bigStarHolder, 'p0', 'the engine already moved it');
  const r = drawable(g);
  r.showReveal(result.actions);
  try { assert.equal(r.bigStarHeldBy(r.reveal.t0 + 10), 'p1', 'still on the old holder during the reveal'); } finally { r.cancel('reveal'); }
  r.playResolution(result);
  try {
    const mv = r.resolution.bigStar, land = hitAt(r) + GameRenderer.HITSTOP_MS.hit;
    assert.ok(mv.start >= land, 'flies after the hit lands');
    assert.equal(r.bigStarHeldBy(land - 1), 'p1');
    const mid = (mv.start + mv.end) / 2;
    assert.equal(r.bigStarHeldBy(mid), null, 'in the air');
    assert.equal(r.bigStarHeldBy(mv.end), 'p0');
    assert.ok(mv.end <= r.resolution.t0 + r.resolution.ms, 'lands before the resolution ends');
    r.update(land + 1);
    assert.ok(r.effects.some(e => e.type === 'starring' && near(e.t0, mv.end) && e.pos.x === 0 && e.pos.y === 2), 'a sparkle where it lands');
    assert.ok(r.particles.some(p => p.color === '#feca57' && near(p.t0, mv.end)), 'gold sparks where it lands');
    drawAt(r, mid);
    assert.equal(r.ctx.texts.filter(s => s === '3').length, 3, 'one big star in the air (and the coordinates)');
  } finally { r.cancel('resolution'); }
  assert.equal(r.bigStarHeldBy(0), 'p0');
  // 動きを減らす設定: みじかく とんで、粒は出さない
  const g2 = gimmickGame();
  g2.bigStarHolder = 'p1';
  const res2 = play(g2, { p0: { type: 'shoot', direction: 'right' } });
  const q = drawable(g2, { reduced: true });
  q.playResolution(res2);
  try {
    const mv = q.resolution.bigStar;
    assert.ok(mv.end - mv.start < GameRenderer.BIG_STAR_FLY.fly, 'a shorter flight');
    q.update(hitAt(q) + GameRenderer.HITSTOP_MS.hit + 1);
    assert.equal(q.particles.some(p => p.color === '#feca57' && near(p.t0, mv.end)), false, 'no sparks');
    drawAt(q, (mv.start + mv.end) / 2);
  } finally { q.cancel('resolution'); }
});

test('the first hit pops the big star in on the shooter when nobody held it', () => {
  const g = gimmickGame();
  const result = play(g, { p0: { type: 'shoot', direction: 'right' } });
  assert.deepEqual(result.bigStarMove, { from: null, to: 'p0' });
  const r = drawable(g);
  r.showReveal(result.actions);
  try { assert.equal(r.bigStarHeldBy(r.reveal.t0 + 10), null, 'nobody has it yet'); } finally { r.cancel('reveal'); }
  r.playResolution(result);
  try {
    const mv = r.resolution.bigStar;
    assert.ok(mv.start >= hitAt(r) + GameRenderer.HITSTOP_MS.hit);
    assert.equal(r.bigStarHeldBy(mv.start - 1), null);
    assert.equal(r.bigStarHeldBy(mv.end), 'p0');
    r.update(hitAt(r) + GameRenderer.HITSTOP_MS.hit + 1);
    assert.ok(r.effects.some(e => e.type === 'starring' && near(e.t0, mv.start) && e.pos.x === 0 && e.pos.y === 2), 'pops with a star ring');
    drawAt(r, (mv.start + mv.end) / 2);
    assert.equal(r.ctx.texts.filter(s => s === '3').length, 3);
  } finally { r.cancel('resolution'); }
  // ギミックが オフなら うごかない
  const { g: off, result: res } = duelAt(0);
  assert.equal(res.bigStarMove, null);
  const q = bareRenderer(off);
  q.playResolution(res);
  try { assert.equal(q.resolution.bigStar, null); } finally { q.cancel('resolution'); }
});

test('CPU cards: the signature follows them, they pop once and then the board rests', () => {
  const g = gimmickGame();
  const r = drawable(g);
  const before = r.signature();
  r.setCpuReady(['p2']);
  assert.notEqual(r.signature(), before, 'cards redraw the board');
  const t0 = r.cardSeen.get('p2');
  r.lastSig = r.signature(); r.wasBusy = false;
  assert.equal(r.needsFrame(t0 + 10), true, 'popping');
  assert.equal(r.needsFrame(t0 + GameRenderer.CARD_POP_MS + 1), true, 'one last frame');
  assert.equal(r.needsFrame(t0 + GameRenderer.CARD_POP_MS + 2), false, 'then it rests');
  // 同じ CPU をもう一度わたしても、ぽんとしなおさない
  r.setCpuReady(['p2']);
  assert.equal(r.cardSeen.get('p2'), t0);
  assert.equal(r.needsFrame(t0 + GameRenderer.CARD_POP_MS + 50), false);
  r.setCpuReady(null);
  assert.equal(r.cpuReady, null);
  assert.equal(r.signature(), before, 'cleared');
  // 動きを減らす設定なら ぽんとしない
  const q = drawable(gimmickGame(), { reduced: true });
  q.setCpuReady(['p2']);
  q.lastSig = q.signature(); q.wasBusy = false;
  assert.equal(q.needsFrame(performance.now()), false);
});

test('showReveal clears the CPU cards (the bubbles take their place)', () => {
  const g = gimmickGame();
  const r = drawable(g);
  r.setCpuReady(['p2']);
  r.showReveal(new Map([['p2', { type: 'charge' }]]));
  try {
    assert.equal(r.cpuReady, null);
    r.draw();
    assert.equal(r.ctx.texts.includes('？'), false);
  } finally { r.cancel('reveal'); }
});

// 2026-12-24 たまボックスは なくなった（だれが ひろうかは 運だったので）
test('ammo boxes are gone: no pickups, no crates, no box constants, and game.boxes is never read', () => {
  const g = gimmickGame();
  const r = drawable(g);
  for (const m of ['playBoxPickups', 'drawBoxes', 'drawCrate', 'drawBoxBursts']) assert.equal(typeof r[m], 'undefined', m);
  for (const k of ['BOX_POP_MS', 'BOX_PICKUP_MS', 'BOX_SIZE']) assert.equal(k in GameRenderer, false, k);
  assert.equal('boxBurst' in GameRenderer.FX, false);
  const before = r.signature();
  g.boxes = [{ x: 1, y: 1 }, { x: 3, y: 3 }];
  assert.equal(r.signature(), before, 'leftover boxes on the game are ignored');
  r.lastSig = r.signature(); r.wasBusy = false;
  assert.equal(r.needsFrame(performance.now() + 1e6), false, 'and the board rests');
  r.draw();
});

test('playHappening resolves at once with nothing to show (and stops the one before)', async () => {
  const r = drawable(gimmickGame());
  const running = settled(r.playHappening(r.game.applyHappening('double')));
  assert.ok(r.happening, 'a ⭐×2 is playing');
  for (const d of [null, {}, { key: 'double', multiplier: 1 }, { key: 'fullAmmo', gains: new Map() }, { key: 'shuffle', from: new Map(), to: new Map() }, { key: 'comeback', winners: [], points: 2 }]) {
    const s = settled(r.playHappening(d));
    await flush();
    assert.equal(s.done, true, JSON.stringify(d));
    assert.ok(!r.happening);
  }
  assert.equal(running.done, true);
});

test('playHappening plays every happening for 1.2 to 1.8 seconds, shorter with reduced motion, and a new one cuts off the last', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const msOf = (reduced, key) => {
    const g = gimmickGame();
    g.players.get('p0').score = 2;
    const r = drawable(g, { reduced });
    r.playHappening(g.applyHappening(key));
    const ms = r.happening.ms;
    r.cancel('happening');
    return ms;
  };
  for (const key of ['double', 'fullAmmo', 'shuffle', 'comeback']) {
    const normal = msOf(false, key), calm = msOf(true, key);
    assert.ok(normal >= 1200 && normal <= 1800, `${key} ${normal}`);
    assert.ok(calm < normal, `${key} reduced ${calm}`);
  }
  // reduced: ゆれと光はなし
  const g = gimmickGame();
  g.players.get('p0').score = 2;
  const q = drawable(g, { reduced: true });
  for (const key of ['double', 'fullAmmo', 'comeback']) {
    q.playHappening(g.applyHappening(key));
    assert.equal(q.effects.some(e => e.type === 'shake' || e.type === 'flash'), false, key);
  }
  q.cancel('happening');
  // 重ねて呼ぶと前のものは打ち切られる
  const r = drawable(gimmickGame());
  const first = settled(r.playHappening(r.game.applyHappening('double')));
  const second = settled(r.playHappening(r.game.applyHappening('fullAmmo')));
  await flush();
  assert.equal(first.done, true);
  assert.equal(second.done, false);
  assert.equal(r.happening.key, 'fullAmmo');
  t.mock.timers.tick(2000);
  await flush();
  assert.equal(second.done, true);
});

test('double: a ✨ ⭐×2 pops over the board (just a fade with reduced motion)', () => {
  const g = gimmickGame();
  const r = drawable(g);
  const d = g.applyHappening('double');
  assert.deepEqual(d, { key: 'double', multiplier: 2 });
  r.playHappening(d);
  try {
    const hp = r.happening, b = hp.banner;
    assert.ok(b && b.t0 >= hp.t0 && b.t0 + b.dur <= hp.t0 + hp.ms, 'the banner fits in the happening');
    assert.ok(r.effects.some(e => e.type === 'flash' && e.t0 === b.t0), 'a gold flash when it pops');
    assert.ok(r.particles.length > 0, 'sparkles');
    drawAt(r, b.t0 + b.dur / 2);
    assert.ok(r.ctx.texts.includes('×2'), '×2');
    assert.ok(r.ctx.texts.includes('ほし 2ばい！'));
    r.ctx.texts.length = 0;
    drawAt(r, b.t0 - 1);
    assert.equal(r.ctx.texts.includes('×2'), false, 'not before it pops');
    drawAt(r, b.t0 + b.dur + 1);
    assert.equal(r.ctx.texts.includes('×2'), false, 'gone at the end');
  } finally { r.cancel('happening'); }
  const q = drawable(gimmickGame(), { reduced: true });
  q.playHappening({ key: 'double', multiplier: 2 });
  try {
    assert.equal(q.effects.some(e => e.type === 'flash' || e.type === 'shake'), false);
    assert.equal(q.particles.length, 0);
    const b = q.happening.banner;
    drawAt(q, b.t0 + b.dur / 2);
    assert.ok(q.ctx.texts.includes('×2'));
  } finally { q.cancel('happening'); }
});

// ==================== つらぬく・ガード ブレイク・ほしあつめ・1いボーナス（2026-12-23） ====================
// p0（0,2）が 右へ つらぬく（たま2）、p1（4,2）が p1Action
const pierceDuel = (p1Action, turn = 0, p1Ammo = 2) => {
  const g = new E.GameManager();
  g.setupGame([{ name: 'A' }, { name: 'B' }], 5, { seed: 'pc', maxTurns: 8 });
  g.currentTurn = turn;
  g.players.get('p0').pos = { x: 0, y: 2 };
  g.players.get('p1').pos = { x: 4, y: 2 };
  g.players.get('p0').ammo = 2;
  g.players.get('p1').ammo = p1Ammo;
  return { g, result: play(g, { p0: { type: 'pierce', direction: 'right' }, p1: p1Action }) };
};

test('pierce: the reveal shows ⚡ with the arrow, and the bullet flies as a lance pointing the way it goes', () => {
  assert.equal(GameRenderer.ACTION_ICONS.pierce, '⚡');
  assert.equal(GameRenderer.ACTION_ICONS.star, '⭐');
  const { g, result } = pierceDuel({ type: 'reflect' });
  assert.equal(result.actions.get('p0').type, 'pierce');
  const r = drawable(g);
  r.showReveal(result.actions);
  try {
    drawAt(r, r.reveal.t0 + 300);
    assert.ok(r.ctx.texts.includes('⚡'), '⚡');
    assert.ok(r.ctx.texts.includes('→'), 'and the arrow');
    const f = r.faceOf(g.players.get('p0'), r.reveal.t0 + 300);
    assert.equal(f.mood, 'aim');
    assert.deepEqual(f.look, { x: 1, y: 0 });
  } finally { r.cancel('reveal'); }
  r.playResolution(result);
  try {
    const tr = r.resolution.trails[0];
    assert.equal(tr.pierce, true);
    assert.ok(r.resolution.shooters.some(s => s.id === 'p0' && s.pierce), 'aims like a shot');
    assert.ok(r.effects.some(e => e.type === 'muzzle' && e.id === 'p0' && e.pierce));
    assert.deepEqual(r.headDir(tr, 0), { x: 1, y: 0 }, 'points right on the way out');
    assert.deepEqual(r.headDir(tr, 5), { x: -1, y: 0 }, 'points back after the reflect');
    const t0 = r.resolution.t0;
    for (const s of [-0.5, 0.5, 2.5, 6, 9]) drawAt(r, t0 + GameRenderer.LAUNCH_MS + s * GameRenderer.STEP_MS);
  } finally { r.cancel('resolution'); }
  // ふつうの弾は やりではない
  const { g: g2, result: res2 } = duelAt(0);
  const r2 = bareRenderer(g2);
  r2.playResolution(res2);
  try {
    assert.equal(r2.resolution.trails[0].pierce, false);
    assert.ok(!r2.resolution.shooters[0].pierce);
  } finally { r2.cancel('resolution'); }
});

test('guard break: a pierce shatters the shield with ガード ブレイク！ instead of ガード！', () => {
  const { g, result } = pierceDuel({ type: 'guard' });
  const hit = result.hits[0];
  assert.equal(hit.kind, 'hit');
  assert.equal(hit.brokeGuard, true);
  const r = drawable(g);
  r.playResolution(result);
  try {
    const at = hitAt(r), stop = GameRenderer.HITSTOP_MS.break;
    assert.ok(stop > GameRenderer.HITSTOP_MS.hit, 'a longer hit-stop for the crack');
    assert.equal(r.resolution.ms, GameRenderer.LAUNCH_MS + 4 * GameRenderer.STEP_MS + GameRenderer.RESOLUTION_TAIL_MS + stop);
    assert.equal(r.shieldUp('p1', at - 1), true, 'the shield is up until the lance arrives');
    assert.equal(r.shieldUp('p1', at + 1), false, 'and gone once it breaks');
    r.update(at + 1);
    const sh = r.effects.find(e => e.type === 'shatter' && e.id === 'p1');
    assert.ok(sh && near(sh.t0, at) && sh.stop === stop && sh.fly, 'the shield cracks during the hit-stop, then flies apart');
    r.update(at + stop + 20);
    const texts = r.effects.filter(e => e.type === 'hit');
    assert.deepEqual(texts.map(e => e.text), ['ガード ブレイク！']);
    assert.equal(texts[0].style, 'break');
    assert.equal(r.effects.some(e => e.type === 'guard'), false, 'no block shield');
    assert.ok(r.effects.some(e => e.type === 'dizzy' && e.id === 'p1'));
    assert.ok(r.effects.some(e => e.type === 'points' && e.text === '+1⭐'));
    assert.ok(r.particles.some(p => p.color === '#2ed573'), 'green shards');
    for (const t of [at + stop / 2, at + stop + 100, at + stop + 400]) drawAt(r, t);
  } finally { r.cancel('resolution'); }
  // 動きを減らす設定: 盾は われて 消えるだけ（とばない。粒・ゆれ・光なし）
  const q = pierceDuel({ type: 'guard' });
  const rq = drawable(q.g, { reduced: true });
  rq.playResolution(q.result);
  try {
    const at = hitAt(rq), stop = GameRenderer.HITSTOP_MS.break;
    rq.update(at + stop + 20);
    assert.equal(rq.effects.find(e => e.type === 'shatter').fly, false);
    assert.equal(rq.particles.some(p => p.color === '#2ed573'), false, 'no shards');
    assert.equal(rq.effects.some(e => e.type === 'shake' || e.type === 'flash'), false);
    for (const t of [at + stop / 2, at + stop + 100]) drawAt(rq, t);
  } finally { rq.cancel('resolution'); }
});

// レビューの指摘：わられた まもるが そのあとの 弾を ふせいで、盾・「ガード！」・たま+1 が また出ていた
test('guard break then a second bullet in the last spurt: it just hits, and the shield does not come back', () => {
  const g = new E.GameManager();
  g.setupGame([{ name: 'G' }, { name: 'A' }, { name: 'B' }], 7, { seed: 'gb', maxTurns: 8 });
  g.currentTurn = 6;
  const at = (id, x, y, ammo) => { const p = g.players.get(id); p.pos = { x, y }; p.ammo = ammo; };
  at('p0', 3, 3, 1); at('p1', 2, 3, 2); at('p2', 5, 3, 1);
  const result = play(g, { p0: { type: 'guard' }, p1: { type: 'pierce', direction: 'right' }, p2: { type: 'shoot', direction: 'left' } });
  const r = drawable(g);
  r.playResolution(result);
  try {
    const end = r.resolution.t0 + r.resolution.ms;
    const texts = [];
    let shield = false;
    for (let t = r.resolution.t0; t <= end; t += 20) {
      r.update(t);
      for (const e of r.effects) if (e.type === 'hit' && !texts.includes(e.text)) texts.push(e.text);
      if (r.effects.some(e => e.type === 'guard')) shield = true;
      if (t > r.resolution.t0 + GameRenderer.LAUNCH_MS + 2 * GameRenderer.STEP_MS) assert.equal(r.shieldUp('p0', t), false, `no shield after the break (t=${t - r.resolution.t0})`);
    }
    assert.deepEqual(texts, ['ガード ブレイク！', 'ヒット！']);
    assert.equal(shield, false, 'no block shield');
    for (const t of [end - 300, end]) drawAt(r, t);
  } finally { r.cancel('resolution'); }
});

test('calm ⭐: a たま dot turns into a ⭐ that pops up as +1⭐ (+2⭐ on a double turn), and the board waits for it', () => {
  const g = gimmickGame();
  const p2 = g.players.get('p2');
  p2.ammo = 2;
  const result = play(g, { p2: { type: 'star' } });
  assert.deepEqual(result.stars, [{ id: 'p2', points: 1 }]);
  assert.equal(p2.ammo, 1);
  assert.equal(p2.score, 1);
  const r = drawable(g);
  r.showReveal(result.actions);
  try {
    const t = r.reveal.t0 + 300;
    assert.equal(r.shownScores(t).get('p2'), 0, 'no ⭐ during the reveal');
    assert.equal(r.shownAmmo(p2, t), 2, 'the dot is still there');
    drawAt(r, t);
    assert.ok(r.ctx.texts.includes('⭐'), 'the ⭐ bubble');
    assert.equal(r.faceOf(p2, t).mood, 'sparkle');
  } finally { r.cancel('reveal'); }
  r.playResolution(result);
  try {
    const ga = r.effects.find(e => e.type === 'gather' && e.id === 'p2');
    assert.ok(ga, 'the dot turns into a ⭐');
    assert.equal(ga.slot, 1, 'the last filled dot');
    const pts = r.effects.find(e => e.type === 'points' && e.text === '+1⭐');
    assert.ok(pts && pts.t0 > ga.t0, '+1⭐ pops after the dot turns');
    assert.deepEqual(pts.pos, p2.pos);
    assert.equal(r.shownAmmo(p2, ga.t0 - 1), 2);
    assert.equal(r.shownAmmo(p2, ga.t0), 1);
    assert.equal(r.shownScores(pts.t0 - 1).get('p2'), 0);
    assert.equal(r.shownScores(pts.t0).get('p2'), 1);
    assert.ok(pts.t0 < r.resolution.t0 + r.resolution.ms, 'within the resolution');
    assert.equal(r.faceOf(p2, pts.t0 + 10).mood, 'happy');
    for (const t of [ga.t0 + 10, (ga.t0 + pts.t0) / 2, pts.t0 + 50, pts.t0 + 300]) drawAt(r, t);
  } finally { r.cancel('resolution'); }
  // ほし 2ばい の ターン
  g.doubleTurn = g.currentTurn;
  const res2 = play(g, { p2: { type: 'star' } });
  assert.equal(res2.multiplier, 2);
  const r2 = drawable(g);
  r2.playResolution(res2);
  try { assert.ok(r2.effects.some(e => e.type === 'points' && e.text === '+2⭐')); } finally { r2.cancel('resolution'); }
  // 動きを減らす設定: 粒なし
  g.players.get('p2').ammo = 2;
  const res3 = play(g, { p2: { type: 'star' } });
  const q = drawable(g, { reduced: true });
  q.playResolution(res3);
  try {
    assert.ok(q.effects.some(e => e.type === 'gather'));
    assert.equal(q.particles.some(p => p.color === '#feca57'), false);
    const ga = q.effects.find(e => e.type === 'gather');
    for (const t of [ga.t0 + 10, ga.t0 + ga.dur - 10]) drawAt(q, t);
  } finally { q.cancel('resolution'); }
});

test('bounty: hitting the leader shows the total with a 1いボーナス line', () => {
  const g = new E.GameManager();
  g.setupGame([{ name: 'A' }, { name: 'B' }], 5, { seed: 'bt', maxTurns: 8 });
  g.players.get('p0').pos = { x: 0, y: 2 };
  g.players.get('p1').pos = { x: 4, y: 2 };
  g.players.get('p1').score = 2;
  const result = play(g, { p0: { type: 'shoot', direction: 'right' } });
  assert.equal(result.hits[0].points, 2);
  assert.equal(result.hits[0].bounty, 1);
  const r = drawable(g);
  r.playResolution(result);
  try {
    const after = hitAt(r) + GameRenderer.HITSTOP_MS.hit + 20;
    r.update(after);
    const pts = r.effects.find(e => e.type === 'points' && e.text === '+2⭐');
    assert.ok(pts, 'the total');
    assert.equal(pts.sub, '1いボーナス +1');
    drawAt(r, after + 100);
    assert.ok(r.ctx.texts.includes('+2⭐') && r.ctx.texts.includes('1いボーナス +1'));
  } finally { r.cancel('resolution'); }
  // 1いでない人に 当てたら ボーナスの行は出ない
  const { g: g2, result: res2 } = duelAt(0);
  const r2 = bareRenderer(g2);
  r2.playResolution(res2);
  try {
    r2.update(hitAt(r2) + GameRenderer.HITSTOP_MS.hit + 20);
    assert.ok(!r2.effects.find(e => e.type === 'points').sub);
  } finally { r2.cancel('resolution'); }
});

test('full ammo: a charge burst on everyone, +N where ammo went up, and the dots fill with the pop', () => {
  const g = gimmickGame();
  g.players.get('p1').ammo = 3;
  const r = drawable(g);
  const d = g.applyHappening('fullAmmo');
  r.playHappening(d);
  try {
    for (const id of ['p0', 'p1', 'p2']) assert.ok(r.effects.some(e => e.type === 'charge' && e.id === id), id);
    const plus = r.effects.filter(e => e.type === 'points' && e.ammo);
    assert.equal(plus.length, 2, 'no +0 for the full one');
    const p0 = g.players.get('p0'), pop = plus.find(e => near(e.pos.x, p0.pos.x) && near(e.pos.y, p0.pos.y));
    assert.equal(pop.text, '+2');
    assert.equal(r.shownAmmo(p0, pop.t0 - 1), 1, 'still the old ammo before +2 pops');
    assert.equal(r.shownAmmo(p0, pop.t0), 3);
  } finally { r.cancel('happening'); }
  assert.equal(r.shownAmmo(g.players.get('p0'), 0), 3);
});

test('shuffle: each piece starts at its old cell and flies to its new one', () => {
  const g = gimmickGame();
  const r = drawable(g);
  const d = g.applyHappening('shuffle');
  r.playHappening(d);
  try {
    const hp = r.happening;
    for (const [id, from] of d.from) {
      const p = g.players.get(id), to = d.to.get(id);
      assert.deepEqual(p.pos, to, 'the engine already moved it');
      const a = r.piecePos(p, hp.t0);
      assert.ok(near(a.x, from.x) && near(a.y, from.y), `${id} at its old cell first`);
      const f = hp.flights.get(id);
      const mid = r.piecePos(p, (f.start + f.end) / 2);
      assert.ok(mid.lift > 0, `${id} flies`);
      const b = r.piecePos(p, hp.t0 + hp.ms - 1);
      assert.ok(near(b.x, to.x) && near(b.y, to.y), `${id} at its new cell at the end`);
    }
    const starts = [...hp.flights.values()].map(f => f.start);
    assert.ok(new Set(starts).size > 1, 'staggered');
    // 飛んでいるところを描いても こわれない（高く飛んでも 影の大きさが負にならない）
    const real = performance.now;
    try {
      for (const f of hp.flights.values()) { performance.now = () => (f.start + f.end) / 2; r.draw(); }
    } finally { performance.now = real; }
  } finally { r.cancel('happening'); }
});

test('comeback: +2⭐ pops over the winners and the ranks wait for it', () => {
  const g = gimmickGame();
  g.players.get('p0').score = 3; g.players.get('p1').score = 1; g.players.get('p2').score = 2;
  const r = drawable(g);
  const d = g.applyHappening('comeback');
  assert.deepEqual(d.winners, ['p1']);
  assert.equal(g.players.get('p1').score, 3);
  r.playHappening(d);
  try {
    const pts = r.effects.find(e => e.type === 'points' && e.text === '+2⭐');
    assert.ok(pts, '+2⭐');
    assert.deepEqual(pts.pos, g.players.get('p1').pos);
    assert.ok(pts.t0 > r.happening.t0, 'after a short build-up');
    assert.equal(r.shownScores(pts.t0 - 1).get('p1'), 1, 'held before the pop');
    assert.equal(r.boardRanksAt(pts.t0 - 1).get('p1'), 3);
    assert.equal(r.shownScores(pts.t0).get('p1'), 3, 'counted with the pop');
    assert.equal(r.boardRanksAt(pts.t0).get('p1'), 1);
  } finally { r.cancel('happening'); }
  assert.equal(r.shownScores(0).get('p1'), 3);
});

test('effects of a happening that start later are not drawn yet', () => {
  const g = gimmickGame();
  const r = drawable(g);
  g.players.get('p0').score = 3;
  r.playHappening(g.applyHappening('comeback'));
  try {
    r.ctx.texts.length = 0;
    // 時計を t0 にとめて描く（+2⭐ はまだ先）
    const real = performance.now;
    const t0 = r.happening.t0;
    performance.now = () => t0;
    try { r.draw(); } finally { performance.now = real; }
    assert.equal(r.ctx.texts.includes('+2⭐'), false);
  } finally { r.cancel('happening'); }
});

// ==================== つらぬくが くだける・うつで たま+1・さいごの スロー（2026-12-24） ====================
// p0（0,3）が 右へ つらぬく、p1（d,3）が 左へ うつ（7×7）。turn（0 始まり）を わたすと その ターンとして 解決する
const lanceVsShot = (d, turn = 0) => {
  const g = new E.GameManager();
  g.setupGame([{ name: 'A' }, { name: 'B' }], 7, { seed: 'lb', maxTurns: 8 });
  g.currentTurn = turn;
  g.players.get('p0').pos = { x: 0, y: 3 };
  g.players.get('p1').pos = { x: d, y: 3 };
  g.players.get('p0').ammo = 2;
  g.players.get('p1').ammo = 1;
  return { g, result: play(g, { p0: { type: 'pierce', direction: 'right' }, p1: { type: 'shoot', direction: 'left' } }) };
};
// 解決の演出を end まで すすめて、出た文字を 順に あつめる（seen: 出た エフェクトの 種類ごとに さいしょの 1つ）
const textsUntil = (r, end, seen = new Map()) => {
  const out = [];
  for (let t = r.resolution.t0; t <= end; t += 10) {
    r.update(t);
    for (const e of r.effects) {
      if (e.type === 'hit' && !out.includes(e.text)) out.push(e.text);
      if (!seen.has(e.type)) seen.set(e.type, e);
    }
  }
  return out;
};

test('pierce vs a normal shot: the lance shatters with パリーン！ and the shot flies on and hits the lancer', () => {
  const { g, result } = lanceVsShot(4);
  assert.deepEqual(result.clashes, [{ x: 2, y: 3, step: 2, through: ['p1_t0'] }]);
  const r = drawable(g);
  r.playResolution(result);
  try {
    const R = r.resolution, S = GameRenderer.STEP_MS, L = GameRenderer.LAUNCH_MS, stop = GameRenderer.HITSTOP_MS.burst;
    assert.ok(stop > 0, 'a short stop on the crash');
    const ev = R.events.find(e => e.clash);
    assert.equal(GameRenderer.stopKind(ev), 'burst');
    const lance = R.trails.find(tr => tr.pierce), shot = R.trails.find(tr => !tr.pierce);
    assert.equal(lance.burstAt, 2);
    assert.deepEqual(shot.breaks, [2]);
    // やりは とんで、止めている間は ひびが入り、止めが おわると 消える（かけらに なる）。ふつうの弾は とびつづける
    assert.equal(GameRenderer.lanceState(lance, 1.9), 'fly');
    assert.equal(GameRenderer.lanceState(lance, 2), 'crack');
    assert.equal(GameRenderer.lanceState(lance, 2.05), 'gone');
    assert.equal(GameRenderer.lanceState(shot, 3), 'fly');
    // ふつうの弾は ぶつかった ところで 白く 光って つきぬける
    assert.ok(GameRenderer.breakGlow(shot, 2) > 0.9, 'glows on the crash');
    assert.ok(GameRenderer.breakGlow(shot, 2.4) > 0, 'and for a moment after');
    assert.equal(GameRenderer.breakGlow(shot, 1.9), 0);
    assert.equal(GameRenderer.breakGlow(shot, 4), 0);
    assert.equal(GameRenderer.breakGlow(lance, 2), 0);
    const crash = R.t0 + L + 2 * S;
    r.update(crash - 1);
    assert.equal(r.effects.some(e => e.type === 'impact'), false);
    r.update(crash + 1);
    assert.equal(r.effects.find(e => e.type === 'impact').kind, 'burst', 'a lance-colored impact frame');
    r.update(crash + stop + 1);
    assert.deepEqual(r.effects.filter(e => e.type === 'hit').map(e => e.text), ['パリーン！'], 'not ドカン！');
    assert.equal(r.effects.find(e => e.type === 'hit').style, 'burst');
    assert.equal(r.effects.some(e => e.type === 'boom'), false, 'no ドカン！ fireball');
    const lb = r.effects.find(e => e.type === 'lanceburst');
    assert.ok(lb && lb.fly && near(lb.t0, crash + stop), 'the lance flies apart when the stop ends');
    assert.deepEqual(lb.dir, { x: 1, y: 0 });
    assert.deepEqual(lb.pos, { x: 2, y: 3 });
    assert.equal(lb.color, r.colorOf('p0'));
    assert.ok(lb.shards.length >= 5);
    assert.ok(r.particles.some(p => p.color === GameRenderer.PIERCE.spark), 'lightning sparks');
    // ふつうの弾は エンジンの とおり 4ステップ目に p0 に 当たる（ぶつかった 止めの ぶん あと）
    const hitT = R.t0 + L + 4 * S + stop;
    r.update(hitT - 1);
    assert.equal(r.effects.some(e => e.type === 'hit' && e.text === 'ヒット！'), false);
    r.update(hitT + GameRenderer.HITSTOP_MS.hit + 1);
    const hit = r.effects.find(e => e.type === 'hit' && e.text === 'ヒット！');
    assert.ok(hit, 'the shot hits');
    assert.deepEqual(hit.pos, { x: 0, y: 3 });
    assert.equal(R.ms, L + 4 * S + GameRenderer.RESOLUTION_TAIL_MS + stop + GameRenderer.HITSTOP_MS.hit);
    for (const t of [crash - 50, crash + stop / 2, crash + stop + 60, crash + stop + 300, hitT + 200]) drawAt(r, t);
  } finally { r.cancel('resolution'); }
});

test('pierce vs a normal shot passing each other (distance 3 and 1): the lance shatters halfway and the shot still hits', () => {
  for (const [d, x] of [[3, 1.5], [1, 0.5]]) {
    const { g, result } = lanceVsShot(d);
    assert.deepEqual(result.clashes.map(c => [c.x, c.through]), [[x, ['p1_t0']]], `d=${d}`);
    const r = drawable(g);
    r.playResolution(result);
    try {
      const R = r.resolution;
      const lance = R.trails.find(tr => tr.pierce), shot = R.trails.find(tr => !tr.pierce);
      assert.equal(lance.burstAt, result.clashes[0].step - 0.5, `d=${d}`);
      assert.deepEqual(shot.breaks, [lance.burstAt]);
      const seen = new Map();
      assert.deepEqual(textsUntil(r, R.t0 + R.ms, seen), ['パリーン！', 'ヒット！'], `d=${d}`);
      const lb = seen.get('lanceburst');
      assert.ok(lb && near(lb.pos.x, x), `d=${d}`);
      const end = R.t0 + R.ms;
      for (const t of [end - R.ms / 2, end - 300]) drawAt(r, t);
    } finally { r.cancel('resolution'); }
  }
});

test('two normal shots still cancel with ドカン！ as before', () => {
  const g = new E.GameManager();
  g.setupGame([{ name: 'A' }, { name: 'B' }], 7, { seed: 'lb', maxTurns: 8 });
  g.players.get('p0').pos = { x: 0, y: 3 };
  g.players.get('p1').pos = { x: 4, y: 3 };
  const result = play(g, { p0: { type: 'shoot', direction: 'right' }, p1: { type: 'shoot', direction: 'left' } });
  assert.deepEqual(result.clashes, [{ x: 2, y: 3, step: 2, through: [] }]);
  const r = drawable(g);
  r.playResolution(result);
  try {
    const R = r.resolution;
    assert.equal(GameRenderer.stopKind(R.events[0]), 'clash');
    for (const tr of R.trails) { assert.equal(tr.burstAt, undefined); assert.deepEqual(tr.breaks, []); }
    const seen = new Map();
    assert.deepEqual(textsUntil(r, R.t0 + R.ms, seen), ['ドカン！']);
    assert.ok(seen.has('boom'));
    assert.equal(seen.has('lanceburst'), false);
    assert.equal(seen.get('impact').kind, 'clash');
  } finally { r.cancel('resolution'); }
});

test('reduced motion: the cracked lance just fades where it broke (no flying shards, sparks, shake or flash)', () => {
  const { g, result } = lanceVsShot(4);
  const r = drawable(g, { reduced: true });
  r.playResolution(result);
  try {
    const R = r.resolution, crash = R.t0 + GameRenderer.LAUNCH_MS + 2 * GameRenderer.STEP_MS, stop = GameRenderer.HITSTOP_MS.burst;
    r.update(crash + stop + 1);
    const lb = r.effects.find(e => e.type === 'lanceburst');
    assert.ok(lb && lb.fly === false);
    assert.equal(r.particles.length, 0);
    assert.equal(r.effects.some(e => e.type === 'shake' || e.type === 'flash' || e.type === 'zoom'), false);
    assert.ok(r.effects.some(e => e.type === 'hit' && e.text === 'パリーン！'));
    for (const t of [crash + stop / 2, crash + stop + 100]) drawAt(r, t);
  } finally { r.cancel('resolution'); }
});

test('うつ hit: the dot leaves with the shot and comes back with an ammo +1 beside the shooter when it hits', () => {
  const { g, result } = duelAt(0);
  const hit = result.hits[0];
  assert.equal(hit.kind, 'hit');
  assert.equal(hit.refund, 1);
  const p0 = g.players.get('p0');
  assert.equal(p0.ammo, 1, 'fired 1 and got 1 back (net 0)');
  const r = drawable(g);
  r.showReveal(result.actions);
  try { assert.equal(r.shownAmmo(p0, r.reveal.t0 + 10), 1, 'the dot is still there during the reveal'); } finally { r.cancel('reveal'); }
  r.playResolution(result);
  try {
    const t0 = r.resolution.t0, fire = t0 + GameRenderer.LAUNCH_MS;
    assert.equal(r.shownAmmo(p0, fire - 1), 1, 'until the shot goes');
    assert.equal(r.shownAmmo(p0, fire), 0, 'the dot leaves with the shot');
    const land = hitAt(r) + GameRenderer.HITSTOP_MS.hit;
    assert.equal(r.shownAmmo(p0, land), 0, 'no early jump on the hit');
    r.update(land + 1);
    assert.ok(r.effects.some(e => e.type === 'points' && e.text === '+1⭐'), '+1⭐ first');
    assert.equal(r.effects.some(e => e.type === 'points' && e.ammo && e.t0 <= land + 1), false, 'the +1 waits a moment');
    r.update(land + GameRenderer.REFUND_POP_MS + 1);
    const plus = r.effects.find(e => e.type === 'points' && e.ammo);
    assert.ok(plus && plus.text === '+1' && plus.side, 'たま +1 beside the shooter (the ⭐ is above)');
    assert.deepEqual(plus.pos, p0.pos);
    assert.ok(near(plus.t0, land + GameRenderer.REFUND_POP_MS));
    assert.equal(r.shownAmmo(p0, plus.t0 - 1), 0);
    assert.equal(r.shownAmmo(p0, plus.t0), 1, 'the dot fills with the +1');
    assert.ok(r.effects.some(e => e.type === 'ring' && near(e.t0, plus.t0) && e.pos.x === 0 && e.pos.y === 2), 'a blue ring on the shooter');
    assert.ok(plus.t0 < t0 + r.resolution.ms, 'within the resolution');
    drawAt(r, plus.t0 + 100);
    assert.ok(r.ctx.texts.includes('+1'));
  } finally { r.cancel('resolution'); }
  assert.equal(r.shownAmmo(p0, 0), 1, 'the real ammo once it is over');
});

test('no たま back for つらぬく, a reflected hit or a blocked shot (their dots just leave with the shot)', () => {
  const cases = [
    ['pierce', pierceDuel({ type: 'charge' }), 'p0', 2, 0],
    ['reflect', duelAt(0, { type: 'reflect' }), 'p0', 1, 0],
    ['blocked', duelAt(0, { type: 'guard' }), 'p0', 1, 0],
  ];
  for (const [name, { g, result }, id, before, after] of cases) {
    for (const h of result.hits) assert.ok(!(h.refund > 0), name);
    const p = g.players.get(id);
    assert.equal(p.ammo, after, name);
    const r = drawable(g);
    r.showReveal(result.actions);
    try { assert.equal(r.shownAmmo(p, r.reveal.t0 + 10), before, `${name} reveal`); } finally { r.cancel('reveal'); }
    r.playResolution(result);
    try {
      const R = r.resolution, fire = R.t0 + R.launch;
      assert.equal(r.shownAmmo(p, fire - 1), before, name);
      assert.equal(r.shownAmmo(p, fire), after, name);
      r.update(R.t0 + R.ms - 1);
      assert.equal(r.effects.some(e => e.type === 'points' && e.ammo), false, name);
    } finally { r.cancel('resolution'); }
  }
});

test('pierce vs a normal shot: the shooter who broke through gets たま +1 when the shot lands', () => {
  const { g, result } = lanceVsShot(4);
  const p1 = g.players.get('p1');
  assert.equal(result.hits[0].refund, 1);
  const r = drawable(g);
  r.playResolution(result);
  try {
    const R = r.resolution;
    r.update(R.t0 + R.ms - 1);
    const plus = r.effects.find(e => e.type === 'points' && e.ammo);
    assert.ok(plus && plus.text === '+1');
    assert.deepEqual(plus.pos, p1.pos);
    assert.equal(r.shownAmmo(p1, plus.t0 - 1), 0);
    assert.equal(r.shownAmmo(p1, plus.t0), 1);
  } finally { r.cancel('resolution'); }
});

// さいごのターン（5×5）: p0（0,2）が 右どなりの p1（1,2）を うち、p2（4,0）が 下へ うつ（だれにも 当たらず 盤の外へ）
const finalScene = () => {
  const g = new E.GameManager();
  g.setupGame([{ name: 'A' }, { name: 'B' }, { name: 'C' }], 5, { seed: 'fq', maxTurns: 8 });
  g.currentTurn = g.maxTurns - 1;
  g.players.get('p0').pos = { x: 0, y: 2 };
  g.players.get('p1').pos = { x: 1, y: 2 };
  g.players.get('p2').pos = { x: 4, y: 0 };
  const result = play(g, { p0: { type: 'shoot', direction: 'right' }, p2: { type: 'shoot', direction: 'down' } });
  return { g, result };
};
const firstHit = (r) => {
  const R = r.resolution, ev = R.events.find(e => e.hit && e.hit.kind === 'hit');
  const tImp = R.t0 + GameRenderer.stopStart(ev.time, R.freezes), stop = r.stopFor(R, ev.time);
  return { ev, tImp, stop, rel: tImp + stop };
};

test('a final-turn hit shakes the board violently for a long moment while the slow motion goes on', () => {
  const { g, result } = finalScene();
  assert.equal(result.hits.length, 1);
  const r = drawable(g);
  r.playResolution(result);
  try {
    const R = r.resolution, { tImp, stop, rel } = firstHit(r);
    r.update(tImp + 1);
    const quake = r.effects.find(e => e.type === 'shake' && near(e.t0, tImp));
    assert.ok(quake && quake.hold > stop, 'a held shake');
    // ふつうの ターンの 当たりと くらべる
    const n = duel(false), rn = bareRenderer(n.g);
    rn.playResolution(n.result);
    let normal;
    try { rn.update(hitAt(rn) + 1); normal = rn.effects.find(e => e.type === 'shake'); } finally { rn.cancel('resolution'); }
    assert.equal(normal.hold, undefined, 'a normal hit is unchanged');
    assert.ok(quake.mag >= normal.mag * 1.6, `much stronger (${quake.mag} vs ${normal.mag})`);
    assert.ok(quake.dur >= normal.dur * 2.5, `much longer (${quake.dur} vs ${normal.dur})`);
    // 当たってから しばらく たっても まだ はげしく ゆれている（ふつうの 当たりなら もう とまっている）
    let peak = 0;
    for (let t = rel + 400; t < rel + 600; t += 3) { const o = GameRenderer.shakeOffset(r.effects, t, false); peak = Math.max(peak, Math.hypot(o.x, o.y)); }
    assert.ok(peak > normal.mag, `still shaking hard 0.4s later (${peak.toFixed(1)}px)`);
    assert.ok(rel + 600 > tImp + normal.dur, 'when a normal hit would have stopped');
    // その間も p2 の弾は スローの まま とんでいる（ふつうの はやさに もどらない）
    const sAt = t => (GameRenderer.stopTime(t - R.t0, R.freezes) - R.launch) / R.step;
    const p2 = R.trails.find(tr => tr.points[0].x === 4);
    assert.ok(near(R.step, GameRenderer.STEP_MS * GameRenderer.FINAL_SLOW));
    assert.ok(near(sAt(rel + 50 + R.step) - sAt(rel + 50), 1), 'one cell per slow step');
    assert.ok(sAt(rel + 600) < p2.realEnd, 'still flying during the shake');
    // 当たった駒も がたがた ふるえる
    const tr = r.effects.find(e => e.type === 'tremble' && e.id === 'p1');
    assert.ok(tr && tr.dur >= quake.dur * 0.8);
    let dy = 0;
    for (let t = rel + 300; t < rel + 500; t += 5) dy = Math.max(dy, Math.abs(r.piecePos(g.players.get('p1'), t).y - 2));
    assert.ok(dy > 0.02, 'the piece shakes up and down too');
    // 爆発も スローで ひろがる
    r.update(rel + 1);
    assert.ok(r.particles.some(p => near(p.t0, rel) && p.dur >= GameRenderer.FX.particle * 1.5), 'slow sparks');
    assert.ok(r.effects.find(e => e.type === 'hit' && e.text === 'ヒット！').dur > GameRenderer.FX.hit);
    // ゆれが おさまってから おわる
    assert.ok(R.t0 + R.ms >= quake.t0 + quake.dur, 'the resolution waits for the shake');
    for (const t of [tImp + stop / 2, rel + 200, rel + 800]) drawAt(r, t);
  } finally { r.cancel('resolution'); }
});

test('a non-final hit keeps its short shake, normal sparks and no trembling piece', () => {
  const { g, result } = duel(false);
  const r = bareRenderer(g);
  r.playResolution(result);
  try {
    const at = hitAt(r), stop = GameRenderer.HITSTOP_MS.hit;
    r.update(at + stop + 1);
    assert.equal(r.effects.some(e => e.type === 'tremble'), false);
    assert.ok(r.particles.filter(p => near(p.t0, at + stop)).every(p => p.dur <= GameRenderer.FX.particle));
    assert.equal(r.effects.find(e => e.type === 'hit').dur, GameRenderer.FX.hit);
    assert.equal(r.resolution.step, GameRenderer.STEP_MS);
  } finally { r.cancel('resolution'); }
});

test('reduced motion: the final turn stays in slow motion but nothing shakes', () => {
  const { g, result } = finalScene();
  const r = drawable(g, { reduced: true });
  r.playResolution(result);
  const q = drawable(finalScene().g);
  q.playResolution(finalScene().result);
  try {
    const R = r.resolution, { rel } = firstHit(r);
    assert.ok(near(R.step, GameRenderer.STEP_MS * GameRenderer.FINAL_SLOW), 'still slow');
    assert.equal(R.ms, q.resolution.ms, 'the same length');
    for (let t = R.t0; t <= R.t0 + R.ms; t += 25) {
      r.update(t);
      assert.equal(r.effects.some(e => e.type === 'shake' || e.type === 'tremble' || e.type === 'zoom'), false, `t=${t - R.t0}`);
      assert.deepEqual(GameRenderer.shakeOffset(r.effects, t, true), { x: 0, y: 0 });
    }
    const p1 = g.players.get('p1');
    for (let t = rel; t < rel + 400; t += 20) assert.ok(near(r.piecePos(p1, t).y, 2), 'the piece holds still');
  } finally { r.cancel('resolution'); q.cancel('resolution'); }
});

test('a long final turn slows down less, so the party waits at most about 9 seconds', () => {
  // 7×7 で 6マス先の はねかえし: 弾は 12ステップ とんで うった人に もどる
  const g = new E.GameManager();
  g.setupGame([{ name: 'A' }, { name: 'B' }], 7, { seed: 'lf', maxTurns: 8 });
  g.currentTurn = g.maxTurns - 1;
  g.players.get('p0').pos = { x: 0, y: 3 };
  g.players.get('p1').pos = { x: 6, y: 3 };
  g.players.get('p1').ammo = 2;
  const result = play(g, { p0: { type: 'shoot', direction: 'right' }, p1: { type: 'reflect' } });
  assert.equal(result.hits.find(h => h.kind === 'hit').step, 12);
  const r = bareRenderer(g);
  r.playResolution(result);
  try {
    const R = r.resolution, k = R.step / GameRenderer.STEP_MS;
    assert.ok(k < GameRenderer.FINAL_SLOW && k >= GameRenderer.FINAL_SLOW_MIN, `slow ${k}`);
    assert.ok(R.launch + 12 * R.step <= GameRenderer.FINAL_TRAVEL_MS + 1e-6);
    assert.ok(R.ms <= 9000, `${R.ms}ms`);
  } finally { r.cancel('resolution'); }
  // 短い ターンは 3倍の まま
  assert.equal(GameRenderer.finalSlow(4), GameRenderer.FINAL_SLOW);
  assert.ok(GameRenderer.finalSlow(30) >= GameRenderer.FINAL_SLOW_MIN);
});
