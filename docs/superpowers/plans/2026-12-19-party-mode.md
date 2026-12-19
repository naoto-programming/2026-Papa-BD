# Grid Battle パーティ版 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn Grid Battle into a party game: one resource (たま 0–3), four big actions, target by name, a guaranteed showdown every turn, stars on the board, a double-points last spurt, and a bonus-star ceremony.

**Architecture:** Same three classic scripts. `js/engine.js` holds all rules (pure, Node-tested). `js/renderer.js` draws from `game` state and plays timed effects. `js/app.js` runs the async turn loop and the DOM. No build step, no runtime dependencies.

**Tech Stack:** Vanilla JS/HTML/CSS, `node:test` (Node 23), `playwright-core` + installed Chrome for E2E.

**Spec:** `docs/superpowers/specs/2026-12-19-party-mode-design.md`

## Global Constraints

- Screen text is hiragana-centred (kids read it). Action names exactly: ためる / うつ / まもる / はねかえす. Resource name: たま. Score: ⭐.
- `MAX_AMMO = 3`, `START_AMMO = 1`, costs in たま: charge 0 (gives +1), shoot 1, guard 0 (not two turns in a row), reflect 2.
- Hit: shooter ⭐ + multiplier. Reflected hit: reflector ⭐ + multiplier. Nobody ever loses ⭐.
- Last spurt = the final `LAST_SPURT_TURNS = 2` turns, multiplier 2 for hits and pickups.
- Turn options 6 / 8 / 12, default 8. Map size "おまかせ" = 2 players → 5, 3–4 → 6, 5–6 → 7; manual 5 / 7 / 9 under こまかい設定. Time limit なし / 10 / 5 under こまかい設定.
- Showdown: retry move generation (max 12 attempts) until some human player has an aligned opponent; attempt 0 uses the existing seed string so old behaviour is reproducible.
- Bonus awards (each +1⭐, ties all win, omitted when the max is 0): 🔫 うちまくり賞 (shotCount), 🛡️ まもり名人賞 (blockCount), 😵 ドンマイ賞 (hitCount).
- Names only via `textContent` (no `innerHTML` with player data).
- Commits: repo-local identity `naoto-programming <159770289+naoto-programming@users.noreply.github.com>`, message ends with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Push to `origin main` at the end (GitHub Pages).

## Review Focus

1. A player who guarded last turn and has 0 たま is aligned: must be auto-charged, never handed a screen with no usable button.
2. Two players walk through the same star in one move: exactly one pickup, and the star count is restored without spawning on a player or another star.
3. The bonus ceremony with zero awards (e.g. nobody shot): goes straight to the ranking, no empty card.
4. Shoot with exactly one aligned target commits in one tap; with two or more, the target pad lists each by name and "やめる" returns to the four buttons with the timer still running.
5. A cancelled move (two players aiming at one cell) draws no arrow, and the last-spurt banner appears exactly once, at the first spurt turn.

---

### Task 1: Engine rules (たま, actions, multiplier, CPU)

**Files:**
- Modify: `js/engine.js`
- Test: `tests/engine.test.js` (rewrite MP/ST-based tests; keep movement/bullet tests)

**Interfaces:**
- Produces (globals + `module.exports`): `MAX_AMMO`, `START_AMMO`, `LAST_SPURT_TURNS`, `ACTION_COSTS = { charge: 0, shoot: 1, guard: 0, reflect: 2 }`.
- Player: `{ id, name, isCPU, pos, ammo, score, hitCount, shotCount, landedCount, blockCount, pickupCount, guardedLastTurn, isAlive }`.
- `GameManager.canUse(id, type) -> { ok: boolean, reason: null | 'ammo' | 'tired' }`
- `GameManager.needsChoice(id) -> boolean` (aligned and some action other than charge is usable)
- `GameManager.pointMultiplier() -> 1 | 2`, `GameManager.isLastSpurt() -> boolean` (for `currentTurn`, before `resolveTurn`)
- `GameManager.resolveTurn(actions) -> TurnResult` with `multiplier`, `ammoChanges: Map`, hits carrying `points` (kind 'hit' only), and `guardedLastTurn` updated for everyone.
- `TurnResolver(players, mapSize, multiplier = 1)`; `blocked`/`reflect` increment the defender's `blockCount`; a hit increments the scorer's `landedCount`.
- `GameManager.mapSizeFor(n)` (static).

- [ ] **Step 1: Write failing tests** — `makeGame` takes `ammo`/`guarded` instead of `mp`/`st`. Tests:
  - `setupGame gives everyone 1 たま and 0 ⭐` (ammo 1, score 0, guardedLastTurn false).
  - `charge adds one たま up to 3` (ammo 3 + charge stays 3; ammoChanges records +1 only when it rose — record actual delta).
  - `shoot costs 1 and reflect costs 2; unaffordable becomes charge`.
  - `guard two turns in a row becomes charge` (turn 1 guard ok → turn 2 guard normalised to charge; turn 3 guard ok again).
  - `canUse explains why` → `{ok:false, reason:'ammo'}` for reflect at 1 たま, `{ok:false, reason:'tired'}` for guard after guarding.
  - `needsChoice is false when only charge is possible` (aligned, ammo 0, guardedLastTurn true) and true when aligned with ammo 0 but not tired.
  - `last spurt doubles points` (maxTurns 8, currentTurn 6 → pointMultiplier 2, hit gives score 2, `hits[0].points === 2`; currentTurn 5 → 1).
  - `blocked and reflected bullets count as blocks; hits count as landed`.
  - Existing guard/reflect/two-shooter tests updated to たま.
  - `mapSizeFor` → 2:5, 3:6, 4:6, 5:7, 6:7.
  - CPU tests rewritten: never picks an action `canUse` rejects; never charges at 3 たま when something else is usable; hard CPU does not guard/reflect when no aligned opponent has たま.
- [ ] **Step 2: Run `npm test`** — Expected: the new tests FAIL (ammo undefined etc.).
- [ ] **Step 3: Implement** in `js/engine.js`. Remove MP/ST everywhere.
- [ ] **Step 4: Run `npm test`** — Expected: all pass.
- [ ] **Step 5: Commit** `feat(engine): party rules with たま, guard limit and last-spurt multiplier`.

### Task 2: Engine extras (showdown moves, stars, bonus awards)

**Files:** Modify `js/engine.js`; Test `tests/engine.test.js`

**Interfaces:**
- `GameManager.stars: Array<{x,y}>`, filled by `setupGame` with `STAR_COUNT` stars on empty cells (rng `${seed}_stars`).
- `GameManager.computeAutoMoves()` — showdown retry; attempt k > 0 uses seed suffix `_allmoves_${k}`.
- `GameManager.getAlignedOpponents(id, players = this.players)`.
- `GameManager.collectStars(prev: Map<id,{x,y}>) -> { pickups: [{ id, pos:{x,y}, points }], spawned: [{x,y}] }` — cells passed or landed on count; seat order breaks ties; refills to `STAR_COUNT` on cells with no player and no star (rng `${seed}_${currentTurn}_stars`); adds points to score and `pickupCount`.
- `GameManager.getBonusAwards() -> [{ key, emoji, title, desc, winners: [id], value }]`, order shots, blocks, hits.
- `GameManager.applyBonusAwards()` — same list, +1 score per award per winner.

- [ ] **Step 1: Failing tests:**
  - `computeAutoMoves gives a human a showdown almost every turn` (2 humans, 5×5, 100 games × 8 turns: ≥ 95% of turns some human aligned after `applyMoves`).
  - `computeAutoMoves is deterministic for a seed`.
  - `setupGame places STAR_COUNT stars on empty, distinct cells`.
  - `walking through a star picks it up` (2-cell move over a star at the middle cell) and `landing picks it up`; `points` = multiplier; score and pickupCount rise.
  - `two players crossing one star: one pickup, seat order`.
  - `stars refill to STAR_COUNT and never on a player or another star` (fuzz 50 seeds × 20 turns).
  - `bonus awards pick the max, share ties, skip zeros` and `applyBonusAwards adds 1 per award`.
  - `party balance` (2–6 players, auto map size, 100 games × 8 turns): pickups per turn between 0.2 and 0.8.
- [ ] **Step 2: Run `npm test`** — Expected: FAIL.
- [ ] **Step 3: Implement.** Tune `STAR_COUNT` (start 2; may depend on map size) with a scratch simulation until the balance test's band holds; record the chosen value in a comment.
- [ ] **Step 4: Run `npm test`** — Expected: all pass.
- [ ] **Step 5: Commit** `feat(engine): showdown every turn, stars on the board, bonus awards`.

### Task 3: Renderer (subagent, in parallel with Tasks 1–2)

**Files:** Modify `js/renderer.js`; Test `tests/renderer.test.js`

**Interfaces:**
- Consumes: `game.stars`, `player.ammo`, `MAX_AMMO`, TurnResult hits with `points`.
- Produces: `playPickups(pickups, ms = 700) -> Promise` (popup `+N⭐` at each pickup pos, sparkle; resolves after ms); `static pointsText(n) -> '+N⭐'`.
- Unchanged: `playMove`, `showReveal`, `playResolution`, `resize`, `start`, `stop`, `focusId`, `fitLabel`.

- [ ] Draw ⭐ on star cells (static glow; new stars pop in), たま dots above each piece (filled = ammo, empty up to `MAX_AMMO`).
- [ ] On a hit event, also pop `pointsText(h.points)` above the scorer (`shooterId`).
- [ ] Effect texts: ヒット！ / ガード！ / はねかえし！ / ドカン！.
- [ ] Idle: skip `draw()` when no animation slot, effect or particle is active, no focus pulse, and a cheap state signature (positions, ammo, stars, focusId, size) is unchanged.
- [ ] Tests: `pointsText(1) === '+1⭐'`, `pointsText(2) === '+2⭐'`; existing `fitLabel` tests stay green.
- [ ] Commit `feat(renderer): stars, たま dots, point popups, idle redraw skip`.

### Task 4: App and page

**Files:** Modify `js/app.js`, `index.html`

**Interfaces:** Consumes everything above. DOM ids used by E2E: `#max-turns` (6/8/12), `#map-size` (`auto`/5/7/9, inside `details.advanced`), `#time-limit`, `#cpu-difficulty`, `.action-btn[data-action]` with `.action-note`, `#ammo-display`, `#score-display`, `#chooser-name`, `#target-pad` (`.show`), `.target-btn`, `#target-cancel`, `#spurt-badge`, `#bonus-stage`, `#bonus-card`, `#bonus-next-btn`, `#final-stage`, `.result-row`.

- [ ] Setup screen per spec; `readSetup` resolves `auto` with `GameManager.mapSizeFor(n)`.
- [ ] Turn loop: move → `collectStars(prev)` → `renderer.playMove(prev, actualMoves)` (actual = moved players only, as `{dir, dist}` from prev→pos) → `renderer.playPickups` → choices → reveal → resolution.
- [ ] Spurt: at `currentTurn === maxTurns - LAST_SPURT_TURNS` show banner 「ラストスパート！ ⭐2ばい」 and log it once; `#spurt-badge` visible during spurt.
- [ ] Choice screen: 4 buttons; unusable ones `disabled` with `.action-note` 「たまが たりない」/「つづけては つかえない」, usable ones show cost (「たま +1」「たま 1こ」「たま 0」「たま 2こ」). One aligned target → shoot commits; 2+ → `#target-pad` with `.target-btn` per target (color, arrow, name) and `#target-cancel`.
- [ ] Remove the MP不足 modal, direction pad, MP/ST displays. Clear chooser name/たま/⭐ when nobody is choosing.
- [ ] Cover texts: 「${name} の ばん」「ほかの人は 見ないでね」「じゅんびOK」, 「つぎは ${next} の ばん」「きまったよ。${next} に わたしてね」, 「みんな きまった！」「みんなで 画面を 見よう」「けっかを 見る」.
- [ ] Notices (wrap, no clipping): 「${names} は だれとも ならんでいないので じどうで ためる」「${names} は ためるしか できないので じどうで ためる」. Pickup log 「⭐ ${name} が ほしを ひろった！ +N」.
- [ ] Results: `applyBonusAwards()` once; if awards exist show `#bonus-stage` one card per tap on `#bonus-next-btn` (last label 「けっかを 見る」), then `#final-stage` with medals, ⭐, あてた/あてられた/ひろった.
- [ ] CSS: `#action-panel` bottom padding `max(…, env(safe-area-inset-bottom))`; `#notice` wraps.
- [ ] Rules text (あそびかた) rewritten to the party rules.
- [ ] Commit `feat: party mode screens (big buttons, target by name, last spurt, bonus stars)`.

### Task 5: E2E, review, publish

**Files:** Modify `tests/e2e/smoke.mjs`

- [ ] Update helpers: `setup` (`maxTurns` 6/8/12, optional `mapSize` incl. `auto`, opens `details.advanced` when needed), `playUntilResult` (target pad, bonus taps until `.result-row`), drop `.cannot-afford`.
- [ ] Update scenarios using `#direction-pad`/MP; add `targetPadNamesTargets` (6 players on 5×5 until a pad shows; buttons named; cancel returns), `disabledButtonsExplain` (first turn: reflect disabled, note 「たまが たりない」), `bonusThenRanking` (2 humans, 6 turns), `lastSpurtAnnouncedOnce` (log contains 「ラストスパート」 exactly once).
- [ ] `npm test` and `node tests/e2e/smoke.mjs` all PASS; screenshots in portrait/landscape checked by eye.
- [ ] Final whole-branch review by a fresh subagent; fix Critical/Important with RED→GREEN.
- [ ] Push to `origin main`; wait for Pages build; run E2E with `BASE_URL=https://naoto-programming.github.io/2026-Papa-BD/`.
