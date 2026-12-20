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
  starSeen: new Map(), rankSeen: new Map(), focusId: null, ctx: fakeCtx(), viewSize: 60 * g.mapSize + 32, dpr: 1,
}, extra);
// p0 と p1 が向かい合い、p2 は CPU。ギミックはぜんぶオン
const gimmickGame = () => {
  const g = new E.GameManager();
  g.setupGame([{ name: 'A' }, { name: 'B' }, { name: 'C', isCPU: true }], 5, { seed: 'gm', gimmicks: { bigStar: true, ammoBox: true, happening: true } });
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

test('ammo boxes and the big star are part of the signature', () => {
  const g = gimmickGame();
  const r = drawable(g);
  assert.equal(g.boxes.length, 2);
  assert.equal(g.stars.filter(s => s.big).length, 1);
  const before = r.signature();
  const box = g.boxes.pop();
  assert.notEqual(r.signature(), before, 'a box taken');
  g.boxes.push(box);
  assert.equal(r.signature(), before);
  const big = g.stars.find(s => s.big);
  big.big = false;
  assert.notEqual(r.signature(), before, 'the big star is drawn differently');
});

test('the board draws guard shields, boxes, the big star with its 3 and CPU cards without errors', () => {
  const g = gimmickGame();
  const r = drawable(g);
  r.setCpuReady(['p2']);
  r.draw();
  // 「3」は 座標の数字に 2つ（たてと よこ）、でか⭐ に 1つ
  const threes = () => r.ctx.texts.filter(s => s === '3').length;
  assert.equal(threes(), 3, 'the 3 on the big star');
  assert.ok(r.ctx.texts.includes('？'), 'the face-down card');
  g.players.get('p0').pos = { ...g.boxes[0] }; // 箱の上に立つ
  g.players.get('p0').ammo = 3;
  r.ctx.texts.length = 0;
  r.setCpuReady(null);
  r.draw();
  assert.equal(r.ctx.texts.includes('？'), false, 'no cards once cleared');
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

test('a big star pickup gets a bigger burst and bigger text', () => {
  const g = gimmickGame();
  const small = drawable(g), big = drawable(g);
  small.playPickups([{ id: 'p0', pos: { x: 1, y: 1 }, points: 1 }]);
  big.playPickups([{ id: 'p0', pos: { x: 1, y: 1 }, points: 3, big: true }]);
  try {
    const pts = big.effects.find(e => e.type === 'points');
    assert.equal(pts.text, '+3⭐');
    assert.equal(pts.big, true);
    assert.ok(!small.effects.find(e => e.type === 'points').big);
    assert.ok(big.particles.length > small.particles.length, 'more sparkles');
  } finally { small.cancel('pickup'); big.cancel('pickup'); }
});

test('playBoxPickups bursts the crate with +N ammo and resolves after about 700ms', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const g = gimmickGame();
  const r = drawable(g);
  const empty = settled(r.playBoxPickups([]));
  await flush();
  assert.equal(empty.done, true, 'an empty list resolves at once');
  const s = settled(r.playBoxPickups([{ id: 'p0', pos: { x: 1, y: 2 }, gain: 2 }]));
  const plus = r.effects.find(e => e.type === 'points');
  assert.ok(plus && plus.ammo && plus.text === '+2', '+2 in the ammo style');
  assert.ok(r.effects.some(e => e.type === 'boxburst'), 'the crate bursts');
  assert.ok(r.particles.some(p => p.color === '#48dbfb'), 'blue sparks');
  assert.equal(r.animating(), true);
  t.mock.timers.tick(600);
  await flush();
  assert.equal(s.done, false);
  t.mock.timers.tick(150);
  await flush();
  assert.equal(s.done, true);
  assert.equal(r.animating(), false);
  r.draw();
});

test('new boxes pop in like new stars', () => {
  const g = gimmickGame();
  const r = drawable(g);
  r.draw();
  r.lastSig = r.signature(); r.wasBusy = false;
  const seen = r.boxSeen.get(`${g.boxes[0].x},${g.boxes[0].y}`);
  assert.ok(Number.isFinite(seen));
  assert.equal(r.needsFrame(seen + 10), true, 'popping');
  assert.equal(r.needsFrame(seen + GameRenderer.STAR_POP_MS + 1), true, 'one last frame');
  assert.equal(r.needsFrame(seen + GameRenderer.STAR_POP_MS + 2), false, 'then it rests');
});

test('playHappening resolves at once with nothing to show (and stops the one before)', async () => {
  const r = drawable(gimmickGame());
  const running = settled(r.playHappening(r.game.applyHappening('starRain')));
  assert.ok(r.happening, 'a star rain is playing');
  for (const d of [null, {}, { key: 'starRain', stars: [] }, { key: 'fullAmmo', gains: new Map() }, { key: 'shuffle', from: new Map(), to: new Map() }, { key: 'comeback', winners: [], points: 2 }]) {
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
  for (const key of ['starRain', 'fullAmmo', 'shuffle', 'comeback']) {
    const normal = msOf(false, key), calm = msOf(true, key);
    assert.ok(normal >= 1200 && normal <= 1800, `${key} ${normal}`);
    assert.ok(calm < normal, `${key} reduced ${calm}`);
  }
  // reduced: ゆれと光はなし
  const g = gimmickGame();
  g.players.get('p0').score = 2;
  const q = drawable(g, { reduced: true });
  for (const key of ['starRain', 'fullAmmo', 'comeback']) {
    q.playHappening(g.applyHappening(key));
    assert.equal(q.effects.some(e => e.type === 'shake' || e.type === 'flash'), false, key);
  }
  q.cancel('happening');
  // 重ねて呼ぶと前のものは打ち切られる
  const r = drawable(gimmickGame());
  const first = settled(r.playHappening(r.game.applyHappening('starRain')));
  const second = settled(r.playHappening(r.game.applyHappening('fullAmmo')));
  await flush();
  assert.equal(first.done, true);
  assert.equal(second.done, false);
  assert.equal(r.happening.key, 'fullAmmo');
  t.mock.timers.tick(2000);
  await flush();
  assert.equal(second.done, true);
});

test('star rain: the new stars stay hidden until they land', () => {
  const g = gimmickGame();
  const r = drawable(g);
  const d = g.applyHappening('starRain');
  assert.equal(d.stars.length, 3);
  r.playHappening(d);
  try {
    const hp = r.happening, t0 = hp.t0;
    for (const st of d.stars) assert.equal(r.starHidden(st, t0 + 1), true, 'hidden while falling');
    const old = g.stars.find(st => !d.stars.includes(st));
    assert.equal(r.starHidden(old, t0 + 1), false, 'the stars already on the board stay');
    const lands = hp.falls.map(f => f.land);
    assert.ok(lands.every(l => l > t0 && l < t0 + hp.ms), 'they land before it ends');
    for (const st of d.stars) assert.equal(r.starHidden(st, Math.max(...lands)), false, 'shown after landing');
    // 着いた ⭐ は 小さくなってから出なおさない（落ちてきた大きさのまま、少し はずんで止まる）
    const real = performance.now;
    const f = hp.falls[0], k = `${f.x},${f.y}`;
    try { performance.now = () => f.land + 5; r.draw(); } finally { performance.now = real; }
    const pop = GameRenderer.popIn((f.land + 5 - r.starSeen.get(k)) / GameRenderer.STAR_POP_MS);
    assert.ok(pop >= 0.95, `landed at full size (${pop.toFixed(2)})`);
  } finally { r.cancel('happening'); }
  assert.equal(r.starHidden(d.stars[0], 0), false, 'never hidden once it is over');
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
