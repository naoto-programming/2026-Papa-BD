# Grid Battle タブレット対戦化 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 1台のタブレットを順番に回して 2〜6 人で遊べる Grid Battle にし、狙いが結果に直結するようバグを直して、GitHub Pages で公開する。

**Architecture:** 1ファイルの `grid_battle.html` を、`index.html`（画面と CSS）、`js/engine.js`（DOM を使わない計算部分。Node でテストする）、`js/renderer.js`（canvas 描画。描画ループは1本だけ）、`js/app.js`（ターン進行と画面操作）に分ける。ターン進行は async 関数の直列処理にし、二重実行が構造上起きないようにする。

**Tech Stack:** 素の HTML/CSS/JavaScript（ビルドなし、実行時の依存なし）。テストは Node 23 の `node:test`。画面の通し確認は `playwright-core` で、インストール済みの Google Chrome（`channel: 'chrome'`）を動かす（開発用の依存のみ）。

**Spec:** `docs/superpowers/specs/2026-12-19-tablet-local-battle-design.md`

## Global Constraints

- 配信は GitHub Pages（公開リポジトリ `naoto-programming/2026-Papa-BD`、main ブランチ直下）。入口は `index.html`。ビルド不要。ゲーム本体は外部ライブラリを使わない。
- `js/engine.js` は DOM に触らない。末尾で `if (typeof module !== 'undefined' && module.exports) module.exports = { PLAYER_COLORS, DIRECTIONS, DIR_VEC, ACTION_COSTS, SeededRandom, TurnResolver, GameManager };` とし、ブラウザではクラシックスクリプトのグローバルとして使う。
- 行動とコストは変えない: チャージ MP+3 / ST+1（上限 10）、射撃 MP-3、ガード MP-1、リフレクト MP-3 / ST-3。初期値 MP 3、ST 5。
- 自動移動の3ターン周期（`currentTurn % 3` が 0,1 はランダム、2 は最寄りの相手へ近づく）は変えない。
- 人数は 2〜6 人、うち人が1人以上。
- 画面の文言は日本語。既存の配色（背景 `#0a0a0f`、赤 `#ff4757`、`PLAYER_COLORS`）を引き継ぐ。
- Task 2〜4 の間は、ゲームを最後まで通して遊べなくてもよい（エンジンの API が先に変わるため）。ただし毎タスク、ページは読み込みエラーなしで開くこと。GitHub への push は Task 7 だけで行う。
- コミットはこのリポジトリだけの設定（`user.name naoto-programming`、`user.email 159770289+naoto-programming@users.noreply.github.com`）で行う。メッセージの末尾は `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`。
- `gh` と `node` は `/opt/homebrew/bin` にある。シェルでは最初に `export PATH="/opt/homebrew/bin:$PATH"` を実行する。

## Review Focus

1. 行動ボタンの2度押し（ダブルタップ）: 次の人の目隠し画面が飛ばされず、2回目のタップで次の人の選択画面が開かないこと。→ Task 5 `doubleTapDoesNotSkip`
2. 制限時間切れと同時のタップ: 行動は1つだけ記録され、ターンは1回だけ進むこと。→ Task 5 `timeLimitAutoCharges`
3. 対戦中にタブレットを回転: 盤面がちゃんとした大きさで描き直され、エラーが出ないこと。→ Task 6 `resizeMidGame`
4. 5×5 に 6 人: 移動後に2人が同じマスに重ならないこと。→ Task 2 `applyMoves keeps everyone on distinct cells (6 players, 5x5)`
5. 名前欄が空のまま開始: 「プレイヤーN」「CPUN」が入ること。→ Task 5 `emptyNameGetsDefault`

---

### Task 1: リポジトリ作成とファイル分割（動作は変えない）

**Files:**
- Create: `.gitignore`, `js/engine.js`, `js/renderer.js`, `js/app.js`, `tests/engine.test.js`, `tests/e2e/smoke.mjs`, `package.json`
- Rename: `grid_battle.html` → `index.html`

**Interfaces:**
- Produces: `js/engine.js` の module.exports（Global Constraints の形）。E2E の実行方法 `node tests/e2e/smoke.mjs [scenarioName]`（環境変数 `BASE_URL` がなければ `file://` で `index.html` を開く）。

- [ ] **Step 1: git を初期化して元の状態をコミット**

```bash
cd /Users/naoto/Desktop/2026-Papa-BD-main
git init -b main
git config user.name "naoto-programming"
git config user.email "159770289+naoto-programming@users.noreply.github.com"
printf '.idea/\n.DS_Store\nnode_modules/\n' > .gitignore
git add .gitignore grid_battle.html game_data.json docs
git commit -m "chore: import original Grid Battle" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

- [ ] **Step 2: 失敗するテストを書く** `tests/engine.test.js`

```js
const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../js/engine.js');

test('engine module exports the game classes', () => {
  for (const k of ['SeededRandom', 'TurnResolver', 'GameManager']) assert.equal(typeof E[k], 'function');
  assert.deepEqual(E.DIRECTIONS, ['up', 'down', 'left', 'right']);
  assert.deepEqual(E.ACTION_COSTS.reflect, { mp: 3, st: 3 });
});
```

- [ ] **Step 3: 失敗を確認** — `node --test tests/*.test.js` → FAIL（`Cannot find module '../js/engine.js'`）

- [ ] **Step 4: ファイルを分ける**（中身は移すだけ。動作は変えない）
  - `git mv grid_battle.html index.html`
  - `js/engine.js`: 元の 323〜325 行（`PLAYER_COLORS`, `DIRECTIONS`, `DIR_VEC`）と 508〜900 行（`SeededRandom`, `TurnResolver`, `GameManager`）を移す。`ACTION_COSTS = { charge:{mp:0,st:0}, shoot:{mp:3,st:0}, guard:{mp:1,st:0}, reflect:{mp:3,st:3} }` を追加し、export 行を付ける。
  - `js/renderer.js`: 902〜1333 行（`GameRenderer`）。
  - `js/app.js`: 326 行（`PHASE_NAMES`）、328〜506 行（`P2PManager`）、1335〜2017 行（`GameApp` と起動処理）。
  - `index.html`: インラインの `<script>` を `<script src="js/engine.js"></script><script src="js/renderer.js"></script><script src="js/app.js"></script>` に置き換える。

- [ ] **Step 5: テストの成功を確認** — `node --test tests/*.test.js` → PASS

- [ ] **Step 6: E2E の土台を作る**
  - `npm init -y` のあと `package.json` を `"private": true`、`"scripts": {"test": "node --test tests/*.test.js", "e2e": "node tests/e2e/smoke.mjs"}` にし、`npm i -D playwright-core` を実行する。
  - `tests/e2e/smoke.mjs`: `chromium.launch({ channel: 'chrome' })`。シナリオ名から関数への対応表を持ち、引数があればそのシナリオだけを実行する。シナリオごとに新しいページを開き、`pageerror` と `console` の error を集めて、1件でもあれば失敗にする。結果は `PASS name` / `FAIL name: reason` で出力し、失敗があれば終了コード 1。
  - シナリオ `loadCheck`: ページを開いて 2 秒待ち、`await page.evaluate(() => typeof GameManager === 'function' && typeof GameRenderer === 'function')` が true であることを確かめる。

- [ ] **Step 7: E2E を実行** — `node tests/e2e/smoke.mjs` → `PASS loadCheck`

- [ ] **Step 8: コミット**（`git add -A` のあと、`refactor: split into index.html and js/ modules, add test harness`）

---

### Task 2: エンジン — 開始設定と「移動は1回だけ」

**Files:**
- Modify: `js/engine.js`（`GameManager.setupGame`, `computeAutoMoves`, 新規 `applyMoves`, `resolveTurn`、`TurnResolver.constructor`, `resolve`, `resolveAutoMoves`）
- Test: `tests/engine.test.js`

**Interfaces:**
- Produces:
  - `GameManager.setupGame(playerDefs: Array<{name: string, isCPU: boolean}>, mapSize: number, options?: {difficulty?: 'easy'|'normal'|'hard', maxTurns?: number, seed?: string}): void`。初期値は difficulty `'normal'`（`this.cpuDifficulty` に入れる）、maxTurns `15`（`this.maxTurns`）、seed `Date.now().toString()`（`this.seed`）。プレイヤー id は `p0`…、各プレイヤーは `{id, name, isCPU, pos:{x,y}, mp:3, stamina:5, score:0, hitCount:0, shotCount:0, isAlive:true}`。配置は `new SeededRandom(seed + '_pos')` でマスを並べ替えて先頭から割り当てる。
  - `GameManager.applyMoves(moves: Map<string, {dir: string, dist: number}>): Map<string, {x: number, y: number}>`。位置を書き換え、実際に動いた人だけの移動先を返す。
  - `GameManager.resolveTurn(actions: Map<string, Action>): TurnResult`。移動はしない。`currentTurn` を 1 進める。
  - `TurnResolver(players, mapSize)`。seed 引数は削除する。`resolve(turn, actions)` は移動しない。
- GameManager から削除: `humanPlayers`, `localPlayerId`, `isP2P`, `isHost`, `p2p`, `turnTime`, `roomData`, `lastAlignedTarget`, `updateLastAlignedTargets`, `getAutoMove`。

- [ ] **Step 1: 失敗するテストを書く**（ファイル先頭に共通ヘルパーを追加）

```js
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
```

- [ ] **Step 2: 失敗を確認** — `node --test tests/*.test.js` → 新しいテストが FAIL（`applyMoves is not a function` など）

- [ ] **Step 3: 実装する**
  - `setupGame` と `applyMoves` と `resolveTurn` を Interfaces の通りにする。
  - `computeAutoMoves`: `dist` を 2 にするのは、2 マス先も盤内のときだけ。それ以外は 1 にする。
  - `TurnResolver.resolveAutoMoves(moves)` の衝突処理を次のように直す（今の実装は、先に動いた人がいるマスに「元の位置に留まる」人が重なる）:

```
final = 各人の予定位置（盤外なら現在位置）
repeat:
  changed = false
  final をマスごとに数える
  2人以上いるマスについて、そこにいる人のうち final ≠ 現在位置 の人を全員 final = 現在位置 に戻し、changed = true
until !changed
```

    初期位置はすべて別のマスなので、戻った人どうしが重なることはない。この方法なら必ず終わり、全員が別のマスに収まる。

- [ ] **Step 4: 成功を確認** — `node --test tests/*.test.js` → 全件 PASS。`node tests/e2e/smoke.mjs loadCheck` → PASS

- [ ] **Step 5: コミット**（`fix(engine): apply movement once per turn and prevent overlaps`）

---

### Task 3: エンジン — 弾の判定と結果データ

**Files:**
- Modify: `js/engine.js`（`TurnResolver.resolve`, `resolveShooting`, `resolveBulletMovement`、`resolveBulletCollisions` / `resolvePlayerHits` は置き換え、新規 `GameManager.normalizeAction`）
- Test: `tests/engine.test.js`

**Interfaces:**
- Consumes: Task 2 の `setupGame`, `resolveTurn(actions)`
- Produces:
  - `Action = { type: 'charge'|'shoot'|'guard'|'reflect', direction?: 'up'|'down'|'left'|'right' }`
  - `GameManager.normalizeAction(playerId: string, action: Action|undefined): Action`。次の場合は `{type:'charge'}` を返す: 行動がない、MP/ST が足りない、射撃に方向がない。
  - `TurnResult`（renderer と app はこの形だけを使う）:

```
{
  turn: number,
  actions: Map<string, Action>,            // 全員分。normalizeAction を通した後の行動
  bulletTrails: Array<{ bulletId: string, ownerId: string, path: Array<{x:number,y:number}>,
                        isReflected: boolean, end: 'out'|'hit'|'blocked'|'clash' }>,
  hits: Array<{ kind: 'hit'|'blocked'|'reflect', targetId: string, shooterId: string,
                byReflection: boolean, bulletId: string, step: number }>,
  clashes: Array<{ x: number, y: number, step: number }>,
  charges: string[], guards: string[], reflects: string[],
  mpChanges: Map<string, number>, staminaChanges: Map<string, number>
}
```

  - `path[i]` は i ステップ目の位置（`path[0]` は撃った人のマス）。`bulletId` は `` `${ownerId}_t${turn}` ``（乱数は使わない）。
  - `kind:'hit'` はダメージ。`shooterId` に +1 点、`targetId` の `hitCount` を +1。反射された弾が当たったときは `byReflection: true` で、`shooterId` は反射した人。`kind:'reflect'` は `targetId` が `shooterId` の弾を跳ね返した記録。`kind:'blocked'` はガードで防いだ記録。

- [ ] **Step 1: 失敗するテストを書く**

```js
test('head-on shots cancel at even distance', () => {
  const g = makeGame([{ pos: { x: 0, y: 3 } }, { pos: { x: 4, y: 3 } }]);
  const r = g.resolveTurn(act({ p0: { type: 'shoot', direction: 'right' }, p1: { type: 'shoot', direction: 'left' } }));
  assert.equal(r.hits.length, 0);
  assert.deepEqual(r.clashes.map(c => [c.x, c.y]), [[2, 3]]);
  assert.ok(r.bulletTrails.every(t => t.end === 'clash'));
});

test('head-on shots cancel at odd distance and when adjacent', () => {
  for (const [bx, mid] of [[3, 1.5], [1, 0.5]]) {
    const g = makeGame([{ pos: { x: 0, y: 3 } }, { pos: { x: bx, y: 3 } }]);
    const r = g.resolveTurn(act({ p0: { type: 'shoot', direction: 'right' }, p1: { type: 'shoot', direction: 'left' } }));
    assert.equal(r.hits.length, 0, `distance ${bx}`);
    assert.deepEqual(r.clashes.map(c => [c.x, c.y]), [[mid, 3]]);
  }
});

test('two shooters hitting the same target on the same step both score', () => {
  const g = makeGame([{ pos: { x: 0, y: 3 } }, { pos: { x: 3, y: 3 } }, { pos: { x: 3, y: 0 } }]);
  const r = g.resolveTurn(act({ p0: { type: 'shoot', direction: 'right' }, p2: { type: 'shoot', direction: 'down' }, p1: { type: 'charge' } }));
  assert.deepEqual(r.hits.map(h => [h.kind, h.shooterId, h.targetId, h.step]).sort(), [['hit','p0','p1',3], ['hit','p2','p1',3]]);
  assert.equal(g.players.get('p0').score, 1);
  assert.equal(g.players.get('p2').score, 1);
  assert.equal(g.players.get('p1').hitCount, 2);
});

test('guard blocks every incoming bullet', () => {
  const g = makeGame([{ pos: { x: 0, y: 3 } }, { pos: { x: 3, y: 3 } }, { pos: { x: 3, y: 0 } }]);
  const r = g.resolveTurn(act({ p0: { type: 'shoot', direction: 'right' }, p2: { type: 'shoot', direction: 'down' }, p1: { type: 'guard' } }));
  assert.deepEqual(r.hits.map(h => h.kind), ['blocked', 'blocked']);
  assert.equal(g.players.get('p0').score + g.players.get('p2').score, 0);
  assert.equal(g.players.get('p1').mp, 2);
});

test('reflect sends the bullet back and the reflector scores', () => {
  const g = makeGame([{ pos: { x: 0, y: 3 } }, { pos: { x: 3, y: 3 }, mp: 3, st: 3 }]);
  const r = g.resolveTurn(act({ p0: { type: 'shoot', direction: 'right' }, p1: { type: 'reflect' } }));
  assert.deepEqual(r.hits.map(h => [h.kind, h.targetId, h.shooterId, h.byReflection]),
    [['reflect','p1','p0',false], ['hit','p0','p1',true]]);
  assert.equal(g.players.get('p1').score, 1);
  assert.equal(g.players.get('p0').hitCount, 1);
  assert.equal(r.bulletTrails[0].isReflected, true);
});

test('a bullet with no target ends at the last cell on the board', () => {
  const g = makeGame([{ pos: { x: 1, y: 3 } }, { pos: { x: 5, y: 5 } }]);
  const r = g.resolveTurn(act({ p0: { type: 'shoot', direction: 'left' } }));
  assert.deepEqual(r.bulletTrails[0].path, [{ x: 1, y: 3 }, { x: 0, y: 3 }]);
  assert.equal(r.bulletTrails[0].end, 'out');
});

test('missing or unaffordable actions become charge', () => {
  const g = makeGame([{ pos: { x: 0, y: 0 }, mp: 2 }, { pos: { x: 6, y: 6 } }]);
  const r = g.resolveTurn(act({ p0: { type: 'shoot', direction: 'right' } }));
  assert.equal(r.actions.get('p0').type, 'charge');
  assert.equal(r.actions.get('p1').type, 'charge');
  assert.equal(g.players.get('p0').mp, 5);
  assert.equal(g.currentTurn, 1);
});
```

- [ ] **Step 2: 失敗を確認** — `node --test tests/*.test.js` → 新しいテストが FAIL

- [ ] **Step 3: 実装する。** 防御 → 射撃 → 弾の移動 → チャージ の順は今のまま。弾の移動は、1ステップごとに次の順で判定する（spec 6.3）:

```
step++ ; 残っている弾それぞれ: prev = pos; pos += 方向; path に pos を追加
1. 盤外に出た弾: path の最後を取り除き、end='out' で終了
2. すれ違い: a.pos==b.prev かつ b.pos==a.prev の組 → 両方の path の最後を中点 ((a.prev+a.pos)/2) に置き換え、end='clash'、clashes に {中点, step} を1件
3. プレイヤーのいないマスに2つ以上の弾 → すべて end='clash'、clashes に {そのマス, step} を1件
4. プレイヤー P のいるマスにある弾それぞれ（P 自身の反射されていない弾は対象外）:
   反射済み → kind 'hit'（byReflection true）、end='hit'
   P がガード → kind 'blocked'、end='blocked'
   P がリフレクト → 向きを逆にし、isReflected=true、ownerId=P、kind 'reflect' を記録して弾は続行
   それ以外 → kind 'hit'、end='hit'
```

- [ ] **Step 4: 成功を確認** — `node --test tests/*.test.js` → 全件 PASS

- [ ] **Step 5: コミット**（`fix(engine): consistent bullet clash rules and explicit turn result`）

---

### Task 4: エンジン — 一直線判定・自動チャージ判定・CPU・順位

**Files:**
- Modify: `js/engine.js`（新規 `getAlignedOpponents`, `needsChoice`、`getCPUAction` と `getRankings` を置き換え）
- Test: `tests/engine.test.js`

**Interfaces:**
- Produces:
  - `GameManager.getAlignedOpponents(playerId: string): Array<{id: string, dir: string, dist: number}>`。上下左右それぞれで最初にぶつかる相手を1人ずつ、`DIRECTIONS` の順（up, down, left, right）で返す。
  - `GameManager.needsChoice(playerId: string): boolean` = `mp >= 1 && getAlignedOpponents(id).length > 0`
  - `GameManager.getCPUAction(playerId: string, rng?: SeededRandom): Action`
  - `GameManager.getRankings(): Array<{player: Player, rank: number}>`。点数の高い順に並べ、同じ点数は同じ順位（例: 1,1,3）。同じ点数の中は席順。

- [ ] **Step 1: 失敗するテストを書く**

```js
const { SeededRandom } = E;
const aligned4 = () => makeGame([
  { pos: { x: 3, y: 3 } }, { pos: { x: 3, y: 0 } }, { pos: { x: 3, y: 1 } }, { pos: { x: 6, y: 3 } }, { pos: { x: 0, y: 6 } }]);

test('getAlignedOpponents returns the first player in each direction', () => {
  assert.deepEqual(aligned4().getAlignedOpponents('p0'), [{ id: 'p2', dir: 'up', dist: 2 }, { id: 'p3', dir: 'right', dist: 3 }]);
});

test('needsChoice: only when aligned and MP >= 1', () => {
  const g = aligned4();
  assert.equal(g.needsChoice('p0'), true);
  assert.equal(g.needsChoice('p4'), false);
  g.players.get('p0').mp = 0;
  assert.equal(g.needsChoice('p0'), false);
});

test('CPU charges when no one is aligned', () => {
  const g = aligned4();
  for (let s = 0; s < 100; s++) assert.equal(g.getCPUAction('p4', new SeededRandom('c' + s)).type, 'charge');
});

test('CPU only shoots toward an aligned opponent and never picks an unaffordable action', () => {
  for (const diff of ['easy', 'normal', 'hard']) {
    const g = aligned4(); g.cpuDifficulty = diff;
    for (let s = 0; s < 200; s++) {
      for (const [mp, st] of [[3, 5], [1, 0], [10, 10]]) {
        Object.assign(g.players.get('p0'), { mp, stamina: st });
        const a = g.getCPUAction('p0', new SeededRandom(`${diff}${s}${mp}`));
        if (a.type === 'shoot') assert.ok(['up', 'right'].includes(a.direction));
        assert.equal(g.normalizeAction('p0', a).type, a.type);
      }
    }
  }
});

test('hard CPU does not defend when no aligned opponent can shoot', () => {
  const g = aligned4(); g.cpuDifficulty = 'hard';
  g.players.get('p2').mp = 2; g.players.get('p3').mp = 0; g.players.get('p0').mp = 10;
  for (let s = 0; s < 200; s++) assert.ok(!['guard', 'reflect'].includes(g.getCPUAction('p0', new SeededRandom('h' + s)).type));
});

test('getRankings gives equal ranks to equal scores', () => {
  const g = makeGame([{ pos: { x: 0, y: 0 } }, { pos: { x: 1, y: 1 } }, { pos: { x: 2, y: 2 } }, { pos: { x: 3, y: 3 } }]);
  [3, 1, 3, 0].forEach((sc, i) => { g.players.get(`p${i}`).score = sc; });
  assert.deepEqual(g.getRankings().map(r => [r.player.id, r.rank]), [['p0', 1], ['p2', 1], ['p1', 3], ['p3', 4]]);
});
```

- [ ] **Step 2: 失敗を確認** — `node --test tests/*.test.js` → FAIL

- [ ] **Step 3: 実装する。** `getCPUAction`: 一直線上に誰もいないか MP 0 ならチャージ。そうでなければ、払える行動の中から強さ別の重みで選ぶ。射撃の方向は、一直線上の相手の中から乱数で選ぶ。重みの初期値:

| 強さ | charge | shoot | guard | reflect |
|---|---|---|---|---|
| easy | 0.40 | 0.30 | 0.20 | 0.10 |
| normal | 0.25 | 0.40 | 0.20 | 0.15 |
| hard | 0.20 | 0.45 | 0.20 | 0.15 |

  hard は、一直線上の相手が誰も MP 3 以上を持っていなければ guard と reflect の重みを 0 にする。`rng` を省略したときは `new SeededRandom(Date.now() + playerId + this.currentTurn)` を使う。

- [ ] **Step 4: 成功を確認** — `node --test tests/*.test.js` → 全件 PASS

- [ ] **Step 5: コミット**（`feat(engine): alignment helpers, smarter CPU, tie-aware rankings`）

---

### Task 5: 画面とターン進行 — 順番に回す方式

**Files:**
- Modify: `index.html`（開始画面と目隠し画面のマークアップ、関連 CSS。部屋作成・検索・P2P パネルのマークアップと CSS を削除）
- Rewrite: `js/renderer.js`, `js/app.js`（`P2PManager` と P2P 用メソッドはすべて削除）
- Test: `tests/e2e/smoke.mjs`（シナリオを追加）

**Interfaces:**
- Consumes: `setupGame`, `computeAutoMoves`, `applyMoves`, `resolveTurn`, `TurnResult`, `needsChoice`, `getAlignedOpponents`, `getCPUAction`, `getRankings`, `ACTION_COSTS`
- Produces（Task 6 と E2E が使う DOM の ID）:
  - 開始画面: `#setup-overlay`, `#player-rows` の中の `.player-row`（`input.player-name`、`button.player-type` は `data-type="human"|"cpu"` で表示は「人」/「CPU」、`button.remove-player`）, `#add-player-btn`, `#map-size`（5/7/9/11、初期 7）, `#max-turns`（10/15/20、初期 15）, `#time-limit`（値 0/10/5、表示「なし」/「10秒」/「5秒」、初期 0）, `#cpu-difficulty`（CPU が1人以上のときだけ表示）, `#start-btn`
  - 目隠し画面: `#cover`（`#action-panel` だけを覆う）, `#cover-title`, `#cover-sub`, `#cover-btn`
  - 対戦中: `.action-btn[data-action]`, `#direction-pad`, `.dir-btn[data-dir]`（その方向に相手がいれば `.has-target`）, `#phase-text`, `#turn-info`, `#timer`, `#log-panel`, `#players-info`, `#notice`
  - 結果画面: `#result-overlay`, `#result-list`（1人1行の `.result-row`）, `#replay-btn`, `#back-to-setup-btn`
- Renderer API:
  - `start(): void`: `requestAnimationFrame` のループを1本だけ動かす（2回呼んでも1本のまま）。毎フレーム `draw()` する。
  - `focusId: string|null`: 選択中の人の駒にリングを付ける。
  - `playMove(prev: Map<string,{x,y}>, moves: Map<string,{dir,dist}>, ms = 400): Promise<void>`
  - `showReveal(actions: Map<string, Action>, ms = 1200): Promise<void>`: 各駒の上に吹き出しで行動を表示する（🔋 / 🔫+↑↓←→ / 🛡️ / 🔁）。
  - `playResolution(result: TurnResult): Promise<void>`: 1ステップ 120ms で、全部の弾を同じ速さで進める。`step` に達した `hits` と `clashes` の演出を1回ずつ出す（HIT! / GUARD! / REFLECT! / CLASH!）。最後のステップから 700ms 後に resolve する。エフェクトの進み具合は経過時間から計算する（未定義だった `deltaTime` は使わない）。
  - `resize(): void`

- [ ] **Step 1: 失敗する E2E シナリオを書く**（`tests/e2e/smoke.mjs` に追加。共通ヘルパー `setup(page, {names, types, mapSize, maxTurns, timeLimit})` と `playUntilResult(page, {maxMs})` を用意する）
  - `playUntilResult`: `#result-overlay` が見えるまで次を繰り返す。`#cover` が見えていれば 450ms 待って `#cover-btn` を押す。押せる `.action-btn` が見えていれば、MP が足りる行動をランダムに押す。方向パッドが出たら `.dir-btn.has-target` を押す（なければ最初のボタン）。
  - `fullGame2Humans`: 人2人、5×5、10ターン → 結果画面に `.result-row` が 2 行あり、エラー 0 件、150 秒以内に終わる。
  - `oneHumanFiveCpu`: 人1人と CPU 5人、11×11、10ターン → 結果画面に 6 行。
  - `doubleTapDoesNotSkip`: 人3人、5×5。目隠し画面を押し進めて、最初に選択画面が出たところで `.action-btn[data-action=charge]` を `dblclick` → 200ms 後も `#cover` が見えていて、`.action-btn` が押せない（disabled）状態であること。
  - `timeLimitAutoCharges`: 人4人、5×5、制限時間 5 秒。目隠し画面は 450ms 待って押すが、行動ボタンは一切押さない。「時間切れ」が1回以上出て、その次のターンの見出しが出るまで続ける（最大 60 秒）。確認すること: 「時間切れ」が1回以上ある。ログの見出し `--- ターン N ---` は、どの N も1回だけで、1 から欠けずに順に並んでいる（二重処理があると見出しが重複するか飛ぶ）。エラー 0 件。
  - `emptyNameGetsDefault`: 1行目と2行目の名前を空にし、2行目を CPU にして開始 → `#players-info` に「プレイヤー1」と「CPU2」が含まれる。

- [ ] **Step 2: 失敗を確認** — `node tests/e2e/smoke.mjs` → 新しいシナリオが FAIL（`#start-btn` が見つからない など）

- [ ] **Step 3: renderer を書き直す**（Interfaces の API の通り。既存の描画関数（盤面・駒・パーティクル・ガード・リフレクト・チャージ・命中）は流用する。`game.localPlayerId` と `game.humanPlayers` への参照は `focusId` に置き換える）

- [ ] **Step 4: app を書き直す。** ターン進行は次の形の async 関数にし、1ターンが必ず1回だけ進むようにする:

```
async runGame(): while (game.currentTurn < game.maxTurns) await playTurn(); showResults()
async playTurn():
  ターン表示、ログに `--- ターン ${n} ---`（n は 1 から）→ #phase-text「移動中」
  prev = 位置のコピー; moves = game.computeAutoMoves(); game.applyMoves(moves); await renderer.playMove(prev, moves)
  actions = Map
  CPU: actions.set(id, game.getCPUAction(id))
  人で needsChoice が false: charge。理由別に #notice とログに表示
    （「○○ は誰とも一直線にいないので自動チャージ」/「○○ は MP がないので自動チャージ」）
  人で needsChoice が true（席順）: actions.set(id, await askPlayer(id, 次の人の名前 or null, 最初かどうか))
  #phase-text「結果発表」; result = game.resolveTurn(actions)
  await renderer.showReveal(result.actions); await renderer.playResolution(result)
  ログ（kind ごと）とプレイヤー情報を更新
```

  - `askPlayer(id, nextName, isFirst): Promise<Action>`:
    - 最初の人のときは、目隠し画面（タイトル `${name} の番`、サブ「他の人は見ないでね」、ボタン「準備OK」）を待つ。2人目以降は、前の人の決定後に出ている目隠し画面がその役を兼ねる。
    - 選択画面を出す: `renderer.focusId = id`、`#phase-text` は `${name} が選んでいます`。払えない行動のボタンは既存の `cannot-afford` 表示にする。`.has-target` を付け、制限時間が 0 より大きければここから数える。
    - 決めたら（2回目以降は無視）、すぐにボタンを disabled にして目隠し画面に切り替える。次の人がいればタイトル `次は ${nextName} の番`、サブ `決定しました。${nextName} に渡してね`、ボタン「準備OK」。最後の人ならタイトル「全員そろいました」、サブ「みんなで画面を見よう」、ボタン「結果を見る」。
    - 時間切れのときはチャージにし、ログに `${name}: 時間切れでチャージ` と出す。
  - 目隠し画面のボタンは、表示から 400ms は押しても反応しない（2度押しが次の人の画面に入らないように）。
  - 名前欄は空で始め、placeholder に既定の名前を表示する。空のまま開始したら、人は `プレイヤー${席番号}`、CPU は `CPU${席番号}`（席番号は 1 から）。
  - 開始画面: 行が 2 行のときは `.remove-player` を隠す。6 行のときは `#add-player-btn` を disabled にする。人が 0 人のときは `#start-btn` を disabled にする。
  - 選択画面以外では `.action-btn` と `.dir-btn` をすべて disabled にする。
  - 結果画面: `getRankings()` の rank が 1〜3 なら 🥇🥈🥉、4 以上なら `${rank}位`。`#replay-btn` は同じメンバーと設定で `setupGame` からやり直す。`#back-to-setup-btn` は前回の入力を残したまま開始画面に戻る。
  - 制限時間が 0 のときは `#timer` を隠す。

- [ ] **Step 5: 成功を確認** — `node --test tests/*.test.js && node tests/e2e/smoke.mjs` → 全件 PASS

- [ ] **Step 6: コミット**（`feat: pass-and-play local multiplayer with reveal and resolution animation`）

---

### Task 6: タブレット向けレイアウトと誤操作対策

**Files:**
- Modify: `index.html`（`<head>` の meta と CSS）, `js/app.js`（`beforeunload`）
- Test: `tests/e2e/smoke.mjs`

**Interfaces:**
- Consumes: Task 5 の DOM の ID と `renderer.resize()`

- [ ] **Step 1: 失敗する E2E シナリオを書く**
  - `layoutPortraitLandscape`: 820×1180 と 1180×820 のそれぞれで対戦を始めて最初の選択画面まで進め、次を確認する: `#game-canvas` の表示幅が 300px 以上。`document.scrollingElement.scrollWidth <= innerWidth`。`#action-panel` が画面内に収まっている。スクリーンショットを `$SCRATCH/portrait.png` と `$SCRATCH/landscape.png` に保存する（環境変数 `SCRATCH`）。
  - `resizeMidGame`: 820×1180 で始めて移動アニメーション中に 1180×820 に変え、2 秒後の `#game-canvas` の表示幅が `#game-container` の幅以下で、エラーが 0 件。
  - `tabletMeta`: `meta[name=apple-mobile-web-app-capable][content=yes]` と `meta[name=mobile-web-app-capable][content=yes]` がある。`getComputedStyle(document.documentElement).overscrollBehaviorY === 'none'`。
  - `confirmLeaveDuringGame`: 対戦開始後に `page.close({ runBeforeUnload: true })` を呼ぶと、`dialog` イベント（type `beforeunload`）が発生する。開始画面では発生しない。

- [ ] **Step 2: 失敗を確認** — `node tests/e2e/smoke.mjs layoutPortraitLandscape` などを実行 → FAIL

- [ ] **Step 3: 実装する**
  - meta: `apple-mobile-web-app-capable`、`mobile-web-app-capable`、`apple-mobile-web-app-status-bar-style` = `black-translucent`、`theme-color` = `#0a0a0f`。
  - CSS: `html, body { overscroll-behavior: none; }`。`@media (orientation: portrait)` では `#main-area` を縦並びにし、`#left-panel` を横並びの小さなチップ（名前・点数・MP）に、`#right-panel`（ログ）を非表示にする。
  - `beforeunload`: 対戦中（開始〜結果画面の表示まで）だけ `preventDefault()` して確認を出す。

- [ ] **Step 4: 成功を確認** — `node --test tests/*.test.js && SCRATCH=/private/tmp/claude-501/s/393852373344/scratchpad node tests/e2e/smoke.mjs` → 全件 PASS。2枚のスクリーンショットを目で見て、盤面と行動ボタンが欠けずに見えること。

- [ ] **Step 5: コミット**（`feat: tablet layout for portrait/landscape and guards against accidental exit`）

---

### Task 7: GitHub Pages で公開

**Files:** なし（リポジトリの操作のみ）

- [ ] **Step 1: リポジトリを作って push**

```bash
export PATH="/opt/homebrew/bin:$PATH"
cd /Users/naoto/Desktop/2026-Papa-BD-main
gh repo create naoto-programming/2026-Papa-BD --public --source=. --remote=origin --push
```

Expected: `https://github.com/naoto-programming/2026-Papa-BD` が作られ、main が push される。

- [ ] **Step 2: Pages を有効にする**

```bash
gh api -X POST repos/naoto-programming/2026-Papa-BD/pages -f 'source[branch]=main' -f 'source[path]=/'
```

- [ ] **Step 3: 公開を確認** — `gh api repos/naoto-programming/2026-Papa-BD/pages --jq .status` が `built` になるまで 15 秒ごとに確認する（最大 5 分）。そのあと `curl -s -o /dev/null -w '%{http_code}' https://naoto-programming.github.io/2026-Papa-BD/` と `.../js/engine.js` → どちらも `200`。

- [ ] **Step 4: 公開版で E2E** — `BASE_URL=https://naoto-programming.github.io/2026-Papa-BD/ node tests/e2e/smoke.mjs fullGame2Humans` → PASS
