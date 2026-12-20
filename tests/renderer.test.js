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
