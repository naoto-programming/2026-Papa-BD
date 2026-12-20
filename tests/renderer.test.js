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

test('the final turn plays the bullets in slow motion with a longer hit-stop', () => {
  const { g, result } = duel(true);
  assert.equal(result.turn, g.maxTurns - 1);
  const r = bareRenderer(g);
  r.playResolution(result);
  try {
    const k = GameRenderer.FINAL_SLOW;
    assert.ok(k > 1);
    assert.equal(r.resolution.final, true);
    assert.ok(near(r.resolution.step, GameRenderer.STEP_MS * k));
    const stop = GameRenderer.HITSTOP_MS.hit * GameRenderer.FINAL_STOP;
    assert.ok(stop > GameRenderer.HITSTOP_MS.hit);
    assert.ok(near(r.resolution.ms, r.resolution.launch + 4 * r.resolution.step + GameRenderer.RESOLUTION_TAIL_MS + stop));
  } finally { r.cancel('resolution'); }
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

test('faces: a hopping piece looks where it is going, and a star pickup makes it happy', () => {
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
  r.playPickups([{ id: 'p0', pos: { x: 2, y: 2 }, points: 1 }]);
  try { assert.equal(r.faceOf(p0, r.pickup.t0 + 50).mood, 'happy'); } finally { r.cancel('pickup'); }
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
  const r = Object.assign(bareRenderer(g), { starSeen: new Map() });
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
  const r = Object.assign(bareRenderer(showdownGame()), { starSeen: new Map() });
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
  const r = Object.assign(bareRenderer(g), { starSeen: new Map(), rankSeen: new Map(), focusId: null });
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
  const q = Object.assign(bareRenderer(showdownGame()), { starSeen: new Map(), rankSeen: new Map(), focusId: null, reduced: true });
  q.game.players.get('p2').score = 1;
  q.trackRanks(1000);
  q.lastSig = q.signature(); q.wasBusy = false;
  assert.equal(q.needsFrame(1001), false);
});

test('the hot spurt board does not keep redrawing when nothing moves', () => {
  const g = showdownGame();
  g.maxTurns = 8; g.currentTurn = 7;
  const r = Object.assign(bareRenderer(g), { starSeen: new Map(), rankSeen: new Map(), focusId: null });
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
  const r = Object.assign(bareRenderer(g), { starSeen: new Map(), rankSeen: new Map() });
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

test('spurt guard: a block flashes a gold shield and shows +1⭐ over the blocker', () => {
  const { g: g2, result: res2 } = duelAt(6, { type: 'guard' });
  assert.equal(res2.hits.find(h => h.kind === 'blocked').points, 1);
  const r2 = bareRenderer(g2);
  r2.playResolution(res2);
  try {
    const at = hitAt(r2) + GameRenderer.HITSTOP_MS.blocked + 200;
    r2.update(at);
    const guard = r2.effects.find(e => e.type === 'guard' && e.id === 'p1');
    assert.ok(guard && guard.gold, 'gold shield');
    const pts = r2.effects.find(e => e.type === 'points' && e.text === '+1⭐');
    assert.ok(pts, '+1⭐');
    assert.deepEqual(pts.pos, g2.players.get('p1').pos);
  } finally { r2.cancel('resolution'); }
  // ラストスパートの前は ⭐ なし、ふつうの盾
  const { g: g3, result: res3 } = duelAt(0, { type: 'guard' });
  const r3 = bareRenderer(g3);
  r3.playResolution(res3);
  try {
    r3.update(hitAt(r3) + GameRenderer.HITSTOP_MS.blocked + 200);
    assert.equal(r3.effects.some(e => e.type === 'points'), false);
    assert.ok(!r3.effects.find(e => e.type === 'guard').gold);
  } finally { r3.cancel('resolution'); }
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
