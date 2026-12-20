// 画面の通し確認。インストール済みの Google Chrome を playwright-core で動かす。
// 使い方: node tests/e2e/smoke.mjs [シナリオ名]
//   BASE_URL があればその URL を開く（なければ file:// で index.html）。
//   SCRATCH があればスクリーンショットをそこへ保存する。
import { chromium } from 'playwright-core';
import { pathToFileURL } from 'node:url';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const BASE = process.env.BASE_URL || pathToFileURL(resolve(ROOT, 'index.html')).href;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function assert(cond, msg) { if (!cond) throw new Error(msg); }


// ==================== 共通ヘルパー ====================
// 開始画面で人数・種類・設定を入れて開始する。names[i] が '' なら名前欄を空にする。
// mapSize は 'auto'（おまかせ）か 5/7/9。盤の大きさと持ち時間は「こまかい設定」の中にある。
async function setup(page, { names = ['', ''], types = [], mapSize = 'auto', maxTurns = 6, timeLimit = 0 } = {}) {
  await page.goto(BASE);
  await page.waitForSelector('#start-btn');
  let rows = await page.locator('.player-row').count();
  while (rows < names.length) { await page.click('#add-player-btn'); rows++; }
  for (let i = 0; i < names.length; i++) {
    const row = page.locator('.player-row').nth(i);
    await row.locator('input.player-name').fill(names[i]);
    const want = types[i] || 'human';
    if ((await row.locator('button.player-type').getAttribute('data-type')) !== want) await row.locator('button.player-type').click();
  }
  await page.selectOption('#max-turns', String(maxTurns));
  if (mapSize !== 'auto' || timeLimit !== 0) {
    await page.locator('details.advanced summary').click();
    await page.selectOption('#map-size', String(mapSize));
    await page.selectOption('#time-limit', String(timeLimit));
  }
  await page.click('#start-btn');
}

const coverVisible = (page) => page.locator('#cover').isVisible();
async function tapCover(page) { await sleep(450); await page.locator('#cover-btn').click({ timeout: 2000 }).catch(() => {}); await sleep(100); }
const enabledActions = (page) => page.locator('.action-btn:not([disabled])');
const targetPadShown = (page) => page.locator('#target-pad.show').isVisible();

// 結果画面が出ていればボーナス発表を進めて、順位が見えたら true
async function stepResult(page) {
  if (!(await page.locator('#result-overlay').isVisible())) return false;
  if (await page.locator('#final-stage').isVisible()) return true;
  await sleep(450);
  await page.locator('#bonus-next-btn').click({ timeout: 1000 }).catch(() => {});
  return false;
}

// 結果画面（順位）が出るまで、目隠し画面を進め、使える行動をランダムに選び続ける
async function playUntilResult(page, { maxMs = 150000, onBonus = null } = {}) {
  const start = Date.now();
  while (Date.now() - start < maxMs) {
    if (onBonus && await page.locator('#bonus-stage').isVisible()) { await onBonus(); onBonus = null; }
    if (await stepResult(page)) return Date.now() - start;
    if (await page.locator('#result-overlay').isVisible()) continue;
    if (await coverVisible(page)) { await tapCover(page); continue; }
    if (await targetPadShown(page)) { await page.locator('.target-btn').first().click({ timeout: 1000 }).catch(() => {}); continue; }
    const acts = enabledActions(page);
    const n = await acts.count();
    if (n > 0) {
      await acts.nth(Math.floor(Math.random() * n)).click({ timeout: 1000 }).catch(() => {});
      await sleep(100);
      continue;
    }
    await sleep(150);
  }
  throw new Error(`${maxMs}ms 以内に結果画面にたどり着かない`);
}

// 結果画面（ボーナス発表か順位）が出るまで遊ぶ。うてるときは うつ を選ぶ（うちまくり賞が出るように）
async function playUntilOverlay(page, maxMs = 150000) {
  const start = Date.now();
  while (Date.now() - start < maxMs) {
    if (await page.locator('#result-overlay').isVisible()) return;
    if (await coverVisible(page)) { await tapCover(page); continue; }
    if (await targetPadShown(page)) { await sleep(450); await page.locator('.target-btn').first().click({ timeout: 1000 }).catch(() => {}); continue; }
    if (await enabledActions(page).count() > 0) {
      const shoot = page.locator('.action-btn[data-action=shoot]:not([disabled])');
      await (await shoot.count() ? shoot : page.locator('.action-btn[data-action=charge]')).click({ timeout: 1000 }).catch(() => {});
      await sleep(150);
      continue;
    }
    await sleep(150);
  }
  throw new Error(`${maxMs}ms 以内に結果画面が出ない`);
}

// 目隠し画面を進めて、最初に選択画面（押せる行動ボタン）が出るまで待つ
async function waitForChoice(page, maxMs = 60000) {
  const start = Date.now();
  while (Date.now() - start < maxMs) {
    if (await coverVisible(page)) { await tapCover(page); continue; }
    if (await enabledActions(page).count() > 0) return;
    if (await page.locator('#result-overlay').isVisible()) throw new Error('選択画面が出ないまま終わった');
    await sleep(150);
  }
  throw new Error('選択画面が出ない');
}

// 「うつ」を押し続けて、「だれを うつ？」が出るまで進める（うてなければ ためる で次へ）。
// 1試合で出ないこともある（1%ほど）ので、そのときは「もう1回」で続ける。
async function untilTargetPad(page, maxMs = 240000) {
  const start = Date.now();
  while (Date.now() - start < maxMs) {
    if (await targetPadShown(page)) return;
    if (await page.locator('#result-overlay').isVisible()) {
      if (await stepResult(page)) await page.locator('#replay-btn').click();
      continue;
    }
    if (await coverVisible(page)) { await tapCover(page); continue; }
    if (await enabledActions(page).count() > 0) {
      const shoot = page.locator('.action-btn[data-action=shoot]:not([disabled])');
      if (await shoot.count()) await shoot.click();
      else await page.locator('.action-btn[data-action=charge]').click();
      await sleep(150);
      continue;
    }
    await sleep(150);
  }
  throw new Error('「だれを うつ？」が出ない');
}
const logText = (page) => page.locator('#log-panel').innerText();

// 演出の層（#stage）に出たものと、結果画面が出た時刻を window.__stageLog に記録する（page.goto より前に呼ぶ）
async function recordStage(page) {
  await page.addInitScript(() => {
    window.__stageLog = [];
    document.addEventListener('DOMContentLoaded', () => {
      const turn = () => document.getElementById('turn-info').textContent;
      new MutationObserver((muts) => {
        for (const m of muts) for (const n of m.addedNodes) {
          if (n.nodeType !== 1) continue;
          window.__stageLog.push({ kind: 'stage', cls: n.className, text: n.textContent, turn: turn(), t: performance.now(),
            names: [...n.querySelectorAll('.vs-name')].map((e) => e.textContent) });
        }
      }).observe(document.getElementById('stage'), { childList: true });
      const ov = document.getElementById('result-overlay');
      new MutationObserver(() => window.__stageLog.push({ kind: 'overlay', shown: !ov.classList.contains('hidden'),
        bonus: !document.getElementById('bonus-stage').classList.contains('hidden'), t: performance.now() }))
        .observe(ov, { attributes: true, attributeFilter: ['class'] });
    });
  });
}
const stageLog = (page) => page.evaluate(() => window.__stageLog);

// 演出の層の中が どれも押せない（pointer-events: none）か、画面のあちこちを押しても演出に当たらないか
// （ラストスパートの ほのおの ふち #heat-edge も 演出の層）
const overlaysBlockNothing = (page) => page.evaluate(() => {
  const layers = [document.getElementById('stage'), document.getElementById('confetti'), document.getElementById('heat-edge')];
  const all = layers.flatMap((l) => [l, ...l.querySelectorAll('*')]);
  const catching = all.filter((e) => getComputedStyle(e).pointerEvents !== 'none').map((e) => e.className || e.id);
  const hits = [];
  for (let i = 1; i < 10; i++) {
    for (let j = 1; j < 10; j++) {
      const t = document.elementFromPoint(innerWidth * i / 10, innerHeight * j / 10);
      if (t && layers.some((l) => l.contains(t))) hits.push(t.className || t.id);
    }
  }
  return { shown: all.length - layers.length, catching, hits };
});

// ==================== シナリオ ====================
const scenarios = {
  async loadCheck(page) {
    await page.goto(BASE);
    await sleep(2000);
    const ok = await page.evaluate(() => typeof GameManager === 'function' && typeof GameRenderer === 'function');
    assert(ok, 'GameManager / GameRenderer がグローバルにない');
  },

  // 2人で6ターン: ラストスパートは5ターン目に1回だけ、ボーナス発表のあとに順位
  async fullGame2Humans(page) {
    await setup(page, { names: ['あ', 'い'], maxTurns: 6 });
    let bonusTitle = null;
    const ms = await playUntilResult(page, { maxMs: 150000, onBonus: async () => {
      bonusTitle = await page.locator('#bonus-card .bonus-title').innerText();
      if (process.env.SCRATCH) await page.screenshot({ path: `${process.env.SCRATCH}/bonus.png` });
    } });
    if (process.env.SCRATCH) await page.screenshot({ path: `${process.env.SCRATCH}/result.png` });
    assert(await page.locator('.result-row').count() === 2, '結果の行数が 2 ではない');
    const rows = await page.locator('.result-row').allInnerTexts();
    assert(rows.every((t) => t.includes('⭐')), `順位に ⭐ がない: ${rows.join(' / ')}`);
    const text = await logText(page);
    const spurts = text.split('\n').filter((l) => l.includes('ラストスパート'));
    assert(spurts.length === 1 && spurts[0].startsWith('[T5]'), `ラストスパートの告知が5ターン目に1回ではない: ${spurts.join(' / ')}`);
    const awarded = text.includes('賞:');
    assert(awarded === (bonusTitle !== null), `ボーナスの記録 (${awarded}) と発表画面 (${bonusTitle}) が合わない`);
    console.log(`  (${Math.round(ms / 1000)} 秒で終了、ボーナス: ${bonusTitle || 'なし'})`);
  },

  async oneHumanFiveCpu(page) {
    await setup(page, { names: ['', '', '', '', '', ''], types: ['human', 'cpu', 'cpu', 'cpu', 'cpu', 'cpu'], mapSize: 9, maxTurns: 6 });
    await playUntilResult(page, { maxMs: 150000 });
    assert(await page.locator('.result-row').count() === 6, '結果の行数が 6 ではない');
  },

  async doubleTapDoesNotSkip(page) {
    await setup(page, { names: ['', '', ''], mapSize: 5 });
    await waitForChoice(page);
    await page.locator('.action-btn[data-action=charge]').dblclick();
    await sleep(200);
    assert(await coverVisible(page), '2度押しのあと目隠し画面が出ていない');
    assert(await page.locator('.action-btn[data-action=charge]').isDisabled(), '2度押しのあとも行動ボタンが押せる');
  },

  async timeLimitAutoCharges(page) {
    await setup(page, { names: ['', '', '', ''], mapSize: 5, timeLimit: 5 });
    const start = Date.now();
    let doneTurn = null;
    while (Date.now() - start < 60000) {
      const text = await logText(page);
      const m = text.match(/\[T(\d+)\][^\n]*じかんぎれ/);
      if (m) doneTurn = Number(m[1]);
      if (doneTurn !== null && text.includes(`--- ターン ${doneTurn + 1} ---`)) break;
      if (await coverVisible(page)) { await tapCover(page); continue; }
      await sleep(200);
    }
    const text = await logText(page);
    assert(doneTurn !== null, '「じかんぎれ」が出なかった');
    const heads = [...text.matchAll(/--- ターン (\d+) ---/g)].map(m => Number(m[1]));
    assert(heads.length >= 2 && heads.every((n, i) => n === i + 1), `ターン見出しが重複または欠落: ${heads.join(',')}`);
  },

  async emptyNameGetsDefault(page) {
    await setup(page, { names: ['', ''], types: ['human', 'cpu'] });
    await sleep(800);
    const info = await page.locator('#players-info').innerText();
    assert(info.includes('プレイヤー1') && info.includes('CPU2'), `既定の名前が入っていない: ${info}`);
  },

  async layoutPortraitLandscape(page, ctx) {
    for (const [label, w, h] of [['portrait', 820, 1180], ['landscape', 1180, 820]]) {
      const p = await ctx.context.newPage();
      p.on('pageerror', (e) => ctx.errors.push(`pageerror(${label}): ${e.message}`));
      await p.setViewportSize({ width: w, height: h });
      await setup(p, { names: ['', ''], mapSize: 7 });
      await waitForChoice(p);
      const canvas = await p.locator('#game-canvas').boundingBox();
      const panel = await p.locator('#action-panel').boundingBox();
      const m = await p.evaluate(() => ({ sw: document.scrollingElement.scrollWidth, iw: innerWidth, ih: innerHeight,
        logShown: getComputedStyle(document.getElementById('right-panel')).display !== 'none' }));
      if (process.env.SCRATCH) await p.screenshot({ path: `${process.env.SCRATCH}/${label}.png` });
      assert(canvas.width >= 300, `${label}: 盤面が小さすぎる (${canvas.width}px)`);
      assert(m.sw <= m.iw, `${label}: 横にはみ出している (${m.sw} > ${m.iw})`);
      assert(panel.y >= 0 && panel.y + panel.height <= m.ih + 1, `${label}: 行動パネルが画面からはみ出している`);
      if (label === 'portrait') {
        assert(canvas.width >= 0.75 * m.iw, `portrait: 盤面が画面幅の 75% 未満 (${canvas.width}/${m.iw})`);
        assert(!m.logShown, 'portrait: ログが表示されたまま');
      }
      await p.close();
    }
  },

  async resizeMidGame(page) {
    await page.setViewportSize({ width: 820, height: 1180 });
    await setup(page, { names: ['', ''], mapSize: 7 });
    await sleep(600);
    await page.setViewportSize({ width: 1180, height: 820 });
    await sleep(2000);
    const canvas = await page.locator('#game-canvas').boundingBox();
    const box = await page.locator('#game-container').boundingBox();
    assert(canvas.width <= box.width + 1 && canvas.height <= box.height + 1, `盤面が枠からはみ出している (${canvas.width}x${canvas.height} > ${box.width}x${box.height})`);
  },

  async tabletMeta(page) {
    await page.goto(BASE);
    const r = await page.evaluate(() => ({
      apple: !!document.querySelector('meta[name="apple-mobile-web-app-capable"][content="yes"]'),
      mobile: !!document.querySelector('meta[name="mobile-web-app-capable"][content="yes"]'),
      overscroll: getComputedStyle(document.documentElement).overscrollBehaviorY,
    }));
    assert(r.apple && r.mobile, 'ホーム画面用の meta タグがない');
    assert(r.overscroll === 'none', `overscroll-behavior が none ではない (${r.overscroll})`);
  },

  async coverDoubleTapDoesNotChoose(page) {
    await setup(page, { names: ['', '', ''], mapSize: 5 });
    const start = Date.now();
    while (!(await coverVisible(page))) {
      assert(Date.now() - start < 60000, '目隠し画面が出ない');
      await sleep(150);
    }
    await sleep(450);
    const cb = await page.locator('#cover-btn').boundingBox();
    const gb = await page.locator('.action-btn[data-action=guard]').boundingBox();
    const x1 = Math.max(cb.x, gb.x), x2 = Math.min(cb.x + cb.width, gb.x + gb.width);
    const y1 = Math.max(cb.y, gb.y), y2 = Math.min(cb.y + cb.height, gb.y + gb.height);
    assert(x1 < x2 && y1 < y2, '「じゅんびOK」と「まもる」が重なっていない（テストの前提が崩れた）');
    await page.mouse.dblclick((x1 + x2) / 2, (y1 + y2) / 2);
    await sleep(600);
    assert(!(await coverVisible(page)), '「じゅんびOK」の2度押しで行動が決まってしまった');
    assert(await enabledActions(page).count() > 0, '選択画面が開いていない');
  },

  async boardStaysSquare(page, ctx) {
    for (const [label, w, h] of [['portrait', 820, 1180], ['landscape', 1180, 820]]) {
      const p = await ctx.context.newPage();
      p.on('pageerror', (e) => ctx.errors.push(`pageerror(${label}): ${e.message}`));
      await p.setViewportSize({ width: w, height: h });
      await setup(p, { names: ['', '', '', '', '', ''], types: ['human', 'cpu', 'cpu', 'cpu', 'cpu', 'cpu'], mapSize: 5, maxTurns: 12 });
      await waitForChoice(p);
      const square = async (when) => {
        await sleep(450);
        const b = await p.locator('#game-canvas').boundingBox();
        assert(Math.abs(b.width - b.height) <= 1, `${label} ${when}: 盤面が正方形でない (${b.width}x${b.height})`);
      };
      await square('選択画面');
      await untilTargetPad(p);
      await square('「だれを うつ？」表示中');
      await p.close();
    }
  },

  async confirmBackDuringGame(page) {
    await setup(page, { names: ['', ''], mapSize: 7 });
    await sleep(500);
    let seen = null;
    page.on('dialog', (d) => { seen = d.type(); d.dismiss().catch(() => {}); });
    await page.evaluate(() => history.back());
    await sleep(1000);
    assert(seen === 'confirm', `対戦中に「戻る」をしても確認が出ない (dialog: ${seen})`);
    assert(await page.locator('#setup-overlay').isHidden(), '対戦画面から離れてしまった');
  },

  async confirmLeaveDuringGame(page, ctx) {
    const closeAndWatch = async (p) => {
      let seen = null;
      p.on('dialog', (d) => { seen = d.type(); d.accept().catch(() => {}); });
      await p.close({ runBeforeUnload: true });
      await sleep(1000);
      return seen;
    };
    const idle = await ctx.context.newPage();
    await idle.goto(BASE);
    await idle.locator('.player-name').first().click();
    assert(await closeAndWatch(idle) === null, '開始画面で離れようとしても確認が出てしまう');
    await setup(page, { names: ['', ''], mapSize: 7 });
    await sleep(500);
    assert(await closeAndWatch(page) === 'beforeunload', '対戦中に離れようとしても確認が出ない');
  },

  // ねらえる相手が2人以上なら名前のボタンが出て、「やめる」で4つのボタンに戻る
  async targetPadNamesTargets(page) {
    const names = ['あか', 'みどり', 'きいろ', 'あお', 'ぴんく', 'みずいろ'];
    await setup(page, { names, types: ['human', 'cpu', 'cpu', 'cpu', 'cpu', 'cpu'], mapSize: 5, maxTurns: 12 });
    await untilTargetPad(page);
    if (process.env.SCRATCH) await page.screenshot({ path: `${process.env.SCRATCH}/target-pad.png` });
    const labels = await page.locator('.target-btn').allInnerTexts();
    assert(labels.length >= 2, `相手のボタンが2つ以上ない: ${labels.join(',')}`);
    assert(labels.every((t) => names.slice(1).some((n) => t.includes(n))), `ボタンに相手の名前がない: ${labels.join(',')}`);
    assert(await page.locator('#action-buttons').isHidden(), '「だれを うつ？」のあいだも4つのボタンが見えている');
    await sleep(450); // 出た直後は2度押し対策で反応しない
    await page.locator('#target-cancel').click();
    await sleep(150);
    assert(!(await targetPadShown(page)), '「やめる」で閉じない');
    assert(await page.locator('.action-btn[data-action=charge]').isEnabled(), '「やめる」のあと ためる が押せない');
    await sleep(450);
    await page.locator('.action-btn[data-action=shoot]').click();
    await sleep(450);
    await page.locator('.target-btn').first().click();
    await sleep(300);
    assert(await coverVisible(page), '相手を選んでも決まらない');
  },

  // ボーナス発表の最後「けっかを 見る」を2度押ししても、順位が見えたまま（次の試合が始まらない）
  async bonusDoubleTapShowsRanking(page) {
    for (let attempt = 0; attempt < 3; attempt++) {
      await setup(page, { names: ['', ''], maxTurns: 6 });
      await playUntilOverlay(page);
      if (!(await page.locator('#bonus-stage').isVisible())) continue; // 賞なしの試合だった
      while ((await page.locator('#bonus-next-btn').innerText()) !== 'けっかを 見る') { await sleep(450); await page.click('#bonus-next-btn'); }
      await sleep(450);
      // 1回目で順位が出たあと、同じボタンの上で次のボタンと重なる場所を2回目として押す
      const second = await page.evaluate(() => {
        const btn = document.getElementById('bonus-next-btn');
        const r = btn.getBoundingClientRect();
        btn.click();
        for (let y = r.top + 2; y < r.bottom - 1; y += 3) {
          for (const x of [r.left + 4, r.left + r.width / 2, r.right - 4]) {
            const t = document.elementFromPoint(x, y);
            if (t && (t.id === 'replay-btn' || t.id === 'back-to-setup-btn')) { t.click(); return t.id; }
          }
        }
        return null;
      });
      assert(second !== null, 'テストの前提が崩れた: 「けっかを 見る」と次のボタンが重なっていない');
      await sleep(600);
      assert(await page.locator('#final-stage').isVisible(), '2度押しで順位が見えなくなった');
      assert(await page.locator('#setup-overlay').isHidden(), '2度押しで設定画面に戻ってしまった');
      assert((await page.locator('#turn-info').innerText()).startsWith('ターン 6'), '2度押しで次の試合が始まってしまった');
      return;
    }
    throw new Error('3試合やってもボーナス発表が出なかった');
  },

  // ねらえる相手が2人以上のとき、「うつ」の2度押しで相手が勝手に決まらない。
  // 「やめる」の2度押しで、下にある行動ボタンが押されない。
  async shootDoubleTapOpensPad(page) {
    await setup(page, { names: ['', '', '', '', '', ''], types: ['human', 'cpu', 'cpu', 'cpu', 'cpu', 'cpu'], mapSize: 5, maxTurns: 12 });
    await untilTargetPad(page);
    await sleep(450);
    await page.locator('#target-cancel').click();
    await sleep(450);
    const shoot = page.locator('.action-btn[data-action=shoot]');
    const boxes = await page.locator('.action-btn').evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; }));
    await shoot.dblclick();
    await sleep(300);
    assert(!(await coverVisible(page)), 'うつ の2度押しで相手が勝手に決まった');
    assert(await targetPadShown(page), 'うつ の2度押しで「だれを うつ？」が閉じた');
    await sleep(450);
    const cb = await page.locator('#target-cancel').boundingBox();
    const hit = boxes.map((b) => ({ x1: Math.max(b.x, cb.x), x2: Math.min(b.x + b.w, cb.x + cb.width), y1: Math.max(b.y, cb.y), y2: Math.min(b.y + b.h, cb.y + cb.height) }))
      .find((o) => o.x1 < o.x2 && o.y1 < o.y2);
    const at = hit ? { x: (hit.x1 + hit.x2) / 2, y: (hit.y1 + hit.y2) / 2 } : { x: cb.x + cb.width / 2, y: cb.y + cb.height / 2 };
    await page.mouse.dblclick(at.x, at.y);
    await sleep(300);
    assert(!(await targetPadShown(page)), '「やめる」で閉じない');
    assert(!(await coverVisible(page)), '「やめる」の2度押しで行動が決まってしまった');
  },

  // アプリを切り替えて戻ったら（visibilitychange）、何も動いていなくても盤を描き直す
  async redrawAfterVisibilityChange(page) {
    await page.goto(BASE);
    await sleep(500);
    const alpha = () => page.evaluate(() => {
      const c = document.getElementById('game-canvas');
      return c.getContext('2d').getImageData(Math.floor(c.width / 2), Math.floor(c.height / 2), 1, 1).data[3];
    });
    assert(await alpha() > 0, '最初から盤が描かれていない');
    await page.evaluate(() => {
      const c = document.getElementById('game-canvas');
      const ctx = c.getContext('2d');
      ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, c.width, c.height); ctx.restore();
    });
    await sleep(300);
    assert(await alpha() === 0, 'テストの前提が崩れた: 止まっているのに毎フレーム描いている');
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await sleep(300);
    assert(await alpha() > 0, 'アプリに戻っても盤が描き直されない');
  },

  // 最初のターンは たま 1こ: はねかえす は押せず、理由が書いてある
  async disabledButtonsExplain(page) {
    // 1ターン目に向かい合わない試合（2%ほど）は、たまが2こになってから選ぶことがあるので、たま 1こ で選ぶまで やり直す
    // （対戦中に開き直すと「離れますか？」が出るので、そのときは はいを押す）
    page.on('dialog', (d) => d.accept().catch(() => {}));
    for (let tries = 0; tries < 5; tries++) {
      await setup(page, { names: ['', ''] });
      await waitForChoice(page);
      if ((await page.locator('#ammo-display').innerText()) === '●○○') break;
    }
    if (process.env.SCRATCH) await page.screenshot({ path: `${process.env.SCRATCH}/choice.png` });
    const reflect = page.locator('.action-btn[data-action=reflect]');
    assert(await reflect.isDisabled(), 'たま 1こ なのに はねかえす が押せる');
    assert((await reflect.locator('.action-note').innerText()).includes('たまが たりない'), 'はねかえす に理由が出ていない');
    assert(await page.locator('.action-btn[data-action=shoot]').isEnabled(), 'たま 1こ なのに うつ が押せない');
    assert((await page.locator('#ammo-display').innerText()) === '●○○', 'たまの表示が ●○○ ではない');
  },

  // 「じゅんびOK」のあと、行動ボタンが ぽんと出るときに ちらつかない（明るく→暗く→明るく にならない）。
  // 使えないボタンは ずっと暗いまま（一瞬でも使えそうに見えない）
  async actionButtonsDoNotFlicker(page) {
    await setup(page, { names: ['', ''], mapSize: 5 });
    await page.waitForSelector('#cover:not(.hidden)', { timeout: 60000 });
    await sleep(500);
    const sampling = page.evaluate(() => new Promise((res) => {
      const btns = [...document.querySelectorAll('.action-btn')];
      const out = btns.map(() => []);
      document.getElementById('cover-btn').addEventListener('click', () => {
        const t0 = performance.now();
        const tick = () => {
          btns.forEach((b, i) => out[i].push({ o: Number(getComputedStyle(b).opacity), usable: b.dataset.usable !== '0' }));
          if (performance.now() - t0 < 700) requestAnimationFrame(tick); else res(out.map((s, i) => ({ action: btns[i].dataset.action, s })));
        };
        requestAnimationFrame(tick);
      }, { once: true });
    }));
    await page.click('#cover-btn');
    const buttons = await sampling;
    for (const { action, s } of buttons) {
      const usable = s[s.length - 1].usable;
      if (!usable) assert(s.every((x) => x.o <= 0.5), `使えない ${action} が一瞬 明るくなる: ${s.map((x) => x.o.toFixed(2)).join(' ')}`);
      for (let i = 1; i < s.length; i++) {
        assert(s[i].o >= s[i - 1].o - 0.05, `${action} が ちらつく: ${s.map((x) => x.o.toFixed(2)).join(' ')}`);
      }
    }
  },

  // 向かい合ったターンは、移動のあとに2人の名前の VS カットインが出て、公開の前に「せーの… ドン！」が出る
  async vsCutInShowsNames(page) {
    await recordStage(page);
    const names = ['おじいちゃんだよ', 'ママ'];
    await setup(page, { names, mapSize: 5, maxTurns: 6 });
    const start = Date.now();
    let vs = null;
    while (Date.now() - start < 60000 && !vs) {
      const live = await page.evaluate(() => {
        const box = document.querySelector('#stage .vs');
        if (!box) return null;
        return {
          names: [...box.querySelectorAll('.vs-name')].map((e) => e.textContent),
          fits: [...box.querySelectorAll('.vs-name')].every((e) => e.scrollWidth <= e.clientWidth + 1),
          final: !!box.querySelector('.vs-head'),
          phase: document.getElementById('phase-text').textContent,
        };
      });
      if (live) { vs = live; break; }
      if (await coverVisible(page)) { await tapCover(page); continue; }
      if (await enabledActions(page).count() > 0) { await page.locator('.action-btn[data-action=charge]').click({ timeout: 1000 }).catch(() => {}); continue; }
      await sleep(50);
    }
    assert(vs, 'VS カットインが出ない');
    if (process.env.SCRATCH) await page.screenshot({ path: `${process.env.SCRATCH}/vs.png` });
    assert(vs.names.length === 2 && names.every((n) => vs.names.includes(n)), `VS の名前がちがう: ${vs.names.join(' / ')}`);
    assert(vs.fits, 'VS の名前が枠に収まっていない');
    assert(vs.phase.includes('たいけつ'), `VS のあいだの表示が たいけつ ではない: ${vs.phase}`);
    const vsTurn = (await stageLog(page)).find((e) => e.kind === 'stage' && e.cls.startsWith('vs')).turn;
    // 同じターンの公開の前に「せーの… ドン！」
    while (Date.now() - start < 90000) {
      if ((await stageLog(page)).some((e) => e.kind === 'stage' && e.cls.includes('call-sene') && e.turn === vsTurn)) break;
      if (await coverVisible(page)) { await tapCover(page); continue; }
      if (await enabledActions(page).count() > 0) { await page.locator('.action-btn[data-action=charge]').click({ timeout: 1000 }).catch(() => {}); continue; }
      await sleep(100);
    }
    const sene = (await stageLog(page)).find((e) => e.kind === 'stage' && e.cls.includes('call-sene') && e.turn === vsTurn);
    assert(sene && sene.text.includes('せーの') && sene.text.includes('ドン'), `「せーの… ドン！」が出ない (${vsTurn})`);
  },

  // 盤の上の いなずま（playShowdown）は、VS の帯が引いてから始まる（帯の下に隠れて見えない、を防ぐ）。
  // 最初に VS が出たターンで見る（ファイナル たいけつ の帯は もっと長いので、ふつうの VS の hold を下限にする）
  async lightningAfterVsBand(page) {
    await recordStage(page);
    await page.addInitScript(() => {
      window.__showdowns = [];
      document.addEventListener('DOMContentLoaded', () => {
        const orig = GameRenderer.prototype.playShowdown;
        GameRenderer.prototype.playShowdown = function (pairs, ...rest) {
          if (pairs.length) window.__showdowns.push(performance.now());
          return orig.call(this, pairs, ...rest);
        };
      });
    });
    await setup(page, { names: ['パパ', 'ママ'], mapSize: 5, maxTurns: 6 });
    const start = Date.now();
    let log = [];
    while (Date.now() - start < 90000) {
      log = await stageLog(page);
      const shows = await page.evaluate(() => window.__showdowns.length);
      if (log.some((e) => e.kind === 'stage' && e.cls.startsWith('vs')) && shows > 0) break;
      if (await coverVisible(page)) { await tapCover(page); continue; }
      if (await enabledActions(page).count() > 0) { await page.locator('.action-btn[data-action=charge]').click({ timeout: 1000 }).catch(() => {}); continue; }
      await sleep(50);
    }
    const vsAt = log.find((e) => e.kind === 'stage' && e.cls.startsWith('vs'))?.t;
    const [sdAt] = await page.evaluate(() => window.__showdowns);
    assert(vsAt !== undefined && sdAt !== undefined, 'VS か いなずま が出ない');
    const hold = await page.evaluate(() => Stage.TIMES.vs.hold);
    assert(sdAt - vsAt >= hold - 50, `いなずまが VS の帯の下で始まっている（VS から ${Math.round(sdAt - vsAt)}ms、帯は ${hold}ms）`);
  },

  // 1試合のコール: よーい→スタート、ターン N、ラストスパート、ファイナル ターン と ファイナル たいけつ、
  // 「しゅうりょう〜！」は ボーナス発表より前、結果画面に かった人の1行
  async callsThroughAGame(page) {
    await recordStage(page);
    await setup(page, { names: ['あか', 'あお'], maxTurns: 6 });
    let bonusSeen = false;
    await playUntilResult(page, { maxMs: 150000, onBonus: async () => { bonusSeen = true; } });
    const log = await stageLog(page);
    const calls = log.filter((e) => e.kind === 'stage');
    const at = (turn) => calls.filter((e) => e.turn === `ターン ${turn} / 6`);
    const has = (turn, cls, text) => at(turn).some((e) => e.cls.split(' ').includes(cls) && e.text.includes(text));
    assert(has(1, 'call-ready', 'よーい') && has(1, 'call-start', 'スタート'), '1ターン目に「よーい… スタート！」が出ない');
    for (const n of [2, 3, 4]) assert(has(n, 'call-round', `ターン ${n}`), `${n}ターン目のコールが出ない`);
    assert(has(5, 'call-spurt', 'ラストスパート'), '5ターン目に ラストスパート のコールが出ない');
    assert(calls.filter((e) => e.cls.includes('call-spurt')).length === 1, 'ラストスパート のコールが1回ではない');
    assert(at(5).some((e) => e.cls === 'power' && e.text.includes('わざ パワーアップ')), '5ターン目に「わざ パワーアップ！」が出ない');
    assert(has(6, 'call-final', 'ファイナル ターン') && at(6).some((e) => e.text.includes('みんな たいけつ')), '6ターン目に ファイナル ターン のコールが出ない');
    assert(at(6).some((e) => e.cls === 'vs final' && e.text.includes('ファイナル たいけつ') && e.names.length >= 2), 'さいごのターンに ファイナル たいけつ の VS が出ない');
    const set = calls.find((e) => e.cls.includes('call-gameset'));
    const shown = log.find((e) => e.kind === 'overlay' && e.shown);
    assert(set && set.text.includes('しゅうりょう'), '「しゅうりょう〜！」が出ない');
    assert(shown && set.t < shown.t, '「しゅうりょう〜！」が 結果画面より前に出ていない');
    assert(shown.t - set.t >= 1000, `「しゅうりょう〜！」のあと すぐに結果画面が出た (${Math.round(shown.t - set.t)}ms)`);
    assert(shown.bonus === bonusSeen, `ボーナス発表の有無が合わない (${shown.bonus} / ${bonusSeen})`);
    // かった人の1行は、いちばん ⭐ が多い人（同点なら全員）
    const rows = await page.locator('.result-row').evaluateAll((els) => els.map((e) => ({
      name: e.querySelector('.result-player').textContent, score: Number(e.querySelector('.result-score').textContent.replace('⭐', '')),
      first: e.classList.contains('first') })));
    const top = Math.max(...rows.map((r) => r.score));
    const winners = rows.filter((r) => r.score === top).map((r) => r.name);
    const line = await page.locator('#winner-line').innerText();
    if (winners.length === 1) assert(line === `🏆 ${winners[0]} の かち！`, `かった人の1行がちがう: ${line}`);
    else assert(line === `🏆 ${winners.join('・')} が 1い！`, `同点の1行がちがう: ${line}`);
    assert(rows.every((r) => r.first === (r.score === top)), '1いの行だけが光っていない');
    if (process.env.SCRATCH) await page.screenshot({ path: `${process.env.SCRATCH}/winner.png` });
  },

  // コール・VS・紙吹雪は どのボタンも じゃましない。紙吹雪の中で「もう1回」を押せて、前の試合の演出は消える
  async callsDoNotBlockTaps(page) {
    await setup(page, { names: ['', ''], mapSize: 5, maxTurns: 6 });
    let checked = 0;
    const start = Date.now();
    while (Date.now() - start < 150000) {
      const o = await overlaysBlockNothing(page);
      assert(o.catching.length === 0, `演出が押せてしまう: ${o.catching.slice(0, 5).join(',')}`);
      assert(o.hits.length === 0, `演出に指が当たる: ${o.hits.slice(0, 5).join(',')}`);
      if (o.shown > 0) checked++;
      if (await page.locator('#result-overlay').isVisible()) break;
      if (await coverVisible(page)) { await tapCover(page); continue; }
      if (await enabledActions(page).count() > 0) { await enabledActions(page).first().click({ timeout: 1000 }); continue; }
      await sleep(100);
    }
    assert(checked >= 5, `演出が出ているところを確かめられなかった (${checked})`);
    // ボーナス発表: 紙吹雪の上からでも「つぎへ」が押せる（timeout つきの click は、上に何かあると失敗する）
    while (await page.locator('#bonus-stage').isVisible()) {
      await sleep(450);
      const o = await overlaysBlockNothing(page);
      assert(o.hits.length === 0 && o.catching.length === 0, 'ボーナス発表の紙吹雪に指が当たる');
      await page.locator('#bonus-next-btn').click({ timeout: 2000 });
    }
    assert(await page.locator('#final-stage').isVisible(), '順位が出ない');
    await sleep(450);
    assert(await page.locator('#confetti .cf').count() > 0, '結果画面で紙吹雪が降っていない');
    const o = await overlaysBlockNothing(page);
    assert(o.hits.length === 0 && o.catching.length === 0, '結果画面の紙吹雪に指が当たる');
    await page.locator('#replay-btn').click({ timeout: 2000 });
    await sleep(100);
    assert(await page.locator('#result-overlay').isHidden(), '紙吹雪の中で「もう1回」が押せない');
    assert(await page.locator('#confetti .cf').count() === 0, '新しい試合でも前の紙吹雪が残っている');
    const left = await page.locator('#stage > *').evaluateAll((els) => els.map((e) => e.className));
    assert(left.every((c) => c === 'call call-ready'), `前の試合の演出が残っている: ${left.join(',')}`);
    assert((await page.locator('#turn-info').innerText()).startsWith('ターン 1'), '新しい試合が始まらない');
  },

  // 「視差効果を減らす」なら紙吹雪を出さず、コールは ふわっと出すだけ
  async reducedMotionCalls(page) {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await setup(page, { names: ['', ''], mapSize: 5 });
    const start = Date.now();
    let anim = null;
    while (Date.now() - start < 5000) {
      anim = await page.evaluate(() => {
        const c = document.querySelector('#stage .call-start');
        if (!c) return null;
        return { root: getComputedStyle(c).animationName, text: getComputedStyle(c.querySelector('.call-text')).animationName };
      });
      if (anim) break;
      await sleep(50);
    }
    assert(anim, '「スタート！」が出ない');
    assert(anim.root === 'stage-fade' && anim.text === 'none', `コールが すべったり 落ちたり している: ${JSON.stringify(anim)}`);
    await sleep(400);
    assert(await page.locator('#confetti .cf').count() === 0, '紙吹雪が出ている');
    // ラストスパートの ふちは 光るだけで ゆらめかない（色は出す）
    const edge = await page.evaluate(() => {
      document.body.dataset.heat = 'spurt';
      const e = document.getElementById('heat-edge');
      return { anim: getComputedStyle(e, '::before').animationName, glow: getComputedStyle(e).boxShadow };
    });
    assert(edge.anim === 'none' && edge.glow !== 'none', `ラストスパートの ふちが ゆらめいている: ${JSON.stringify(edge)}`);
  },

  // ラストスパートでは 使える わざが パワーアップ（🔥 と つよくなったことを書く）。
  // はねかえすは スパートの前は たま 1こでは使えず、スパートでは たま 1こで使える
  async spurtButtonsPowered(page) {
    await ammoOneEachTurn(page);
    await setup(page, { names: ['あか', 'あお'], mapSize: 5, maxTurns: 6 });
    const seen = { before: [], spurt: [] };
    const start = Date.now();
    while (Date.now() - start < 150000) {
      if (await page.locator('#result-overlay').isVisible()) break;
      if (await coverVisible(page)) { await tapCover(page); continue; }
      if (await enabledActions(page).count() > 0) {
        const s = await buttonsNow(page);
        (s.spurt ? seen.spurt : seen.before).push(s);
        if (s.spurt && seen.spurt.length === 1 && process.env.SCRATCH) await page.screenshot({ path: `${process.env.SCRATCH}/spurt-buttons.png` });
        await page.locator('.action-btn[data-action=charge]').click({ timeout: 1000 }).catch(() => {});
        await sleep(150);
        continue;
      }
      await sleep(100);
    }
    assert(seen.before.length > 0, 'スパートの前に 選ぶ画面が出なかった');
    assert(seen.spurt.length > 0, 'スパートで 選ぶ画面が出なかった');
    for (const s of seen.before) {
      const b = s.btns;
      assert(s.ammo === '●○○', `テストの前提が崩れた: たまが 1こ ではない (${s.ammo})`);
      assert(Object.values(b).every((x) => !x.powered), `スパートの前なのに 🔥 がついている (ターン ${s.turn})`);
      assert(b.charge.note === 'たま +1' && b.shoot.note === 'たま 1こ', `スパートの前の書き方がちがう: ${b.charge.note} / ${b.shoot.note}`);
      assert(!b.reflect.enabled && b.reflect.note === 'たまが たりない', `スパートの前に たま 1こで はねかえす が使える (${b.reflect.note})`);
    }
    for (const s of seen.spurt) {
      const b = s.btns;
      assert(s.ammo === '●○○', `テストの前提が崩れた: たまが 1こ ではない (${s.ammo})`);
      const want = { charge: 'たま +2', shoot: 'あてたら ⭐3', guard: 'ふせいだら ⭐+1', reflect: 'たま 1こ' };
      for (const [action, note] of Object.entries(want)) {
        assert(b[action].powered && b[action].enabled && b[action].note === note, `スパートの ${action} が パワーアップしていない: ${JSON.stringify(b[action])}`);
      }
      assert(b.charge.flame, 'パワーアップした ボタンに 🔥 が出ていない');
    }
    console.log(`  (スパートの前 ${seen.before.length}かい・スパート ${seen.spurt.length}かい 選んだ)`);
  },

  // たまが 2こ のときは ためても +1 しか ふえない（上限 3）。スパートでも 「たま +2」🔥 と うそを 書かない。
  // ほかの わざは ちゃんと パワーアップしたまま
  async spurtChargeAtTwoAmmo(page) {
    await ammoOneEachTurn(page, 2);
    await setup(page, { names: ['あか', 'あお'], mapSize: 5, maxTurns: 6 });
    const seen = [];
    const start = Date.now();
    while (Date.now() - start < 150000) {
      if (await page.locator('#result-overlay').isVisible()) break;
      if (await coverVisible(page)) { await tapCover(page); continue; }
      if (await enabledActions(page).count() > 0) {
        const s = await buttonsNow(page);
        if (s.spurt) seen.push(s);
        await page.locator('.action-btn[data-action=charge]').click({ timeout: 1000 }).catch(() => {});
        await sleep(150);
        continue;
      }
      await sleep(100);
    }
    assert(seen.length > 0, 'スパートで 選ぶ画面が出なかった');
    for (const s of seen) {
      const b = s.btns;
      assert(s.ammo === '●●○', `テストの前提が崩れた: たまが 2こ ではない (${s.ammo})`);
      assert(b.charge.enabled && !b.charge.powered && b.charge.note === 'たま +1', `たま 2こ なのに ためるが「+2」と書いている: ${JSON.stringify(b.charge)}`);
      assert(b.shoot.powered && b.shoot.note === 'あてたら ⭐3', `うつ が パワーアップしていない: ${JSON.stringify(b.shoot)}`);
      assert(b.reflect.powered && b.reflect.note === 'たま 1こ', `はねかえす が パワーアップしていない: ${JSON.stringify(b.reflect)}`);
    }
    console.log(`  (スパートで ${seen.length}かい 選んだ)`);
  },

  // ヘッダーが 2だんになる 縦持ち（iPad）でも、お知らせは ヘッダーの下に出て かさならない
  async noticeBelowHeader(page) {
    for (const [w, h] of [[820, 1180], [744, 1133], [1180, 820], [390, 844]]) {
      await page.setViewportSize({ width: w, height: h });
      await setup(page, { names: ['おじいちゃんだよ', 'ママ', 'たろう', 'はなこ', 'じろう', 'さぶろう'], types: ['human', 'cpu', 'cpu', 'cpu', 'cpu', 'cpu'], maxTurns: 12 });
      await page.waitForSelector('#turn-gauge .pip');
      // ふつうの ターンと、ラストスパートの 🔥 バッジが出て ヘッダーが のびた ターン の 両方で はかる
      for (const spurt of [false, true]) {
        if (spurt) await page.evaluate(() => document.getElementById('spurt-badge').classList.remove('hidden'));
        // ヘッダーの 大きさが きまった 次の こま まで まつ
        await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
        // ゲームの中で 出る お知らせと 同じ形（showNotice は 文字を入れて show を つけるだけ）
        const r = await page.evaluate(() => {
          const n = document.getElementById('notice');
          n.textContent = 'たろう は だれとも ならんでいないので じどうで ためる';
          n.classList.add('show');
          return { hdr: document.getElementById('header').getBoundingClientRect().bottom, top: n.getBoundingClientRect().top };
        });
        assert(r.top >= r.hdr, `${w}x${h}${spurt ? ' スパート' : ''}: お知らせ（上 ${r.top}px）が ヘッダー（下 ${r.hdr}px）に かさなっている`);
      }
    }
  },

  // 画面のまわりが ターンごとに あつくなり（--heat 0 → スパートで 1、さいごは final）、ヘッダーのゲージが 🔥 まで うまる。
  // ふちの ゆらめきは スパートのあいだだけ（ほかのときは ずっと動くものがない）。新しい試合で もとにもどる
  async heatBuildsUp(page) {
    await setup(page, { names: ['', ''], types: ['human', 'cpu'], mapSize: 5, maxTurns: 6 });
    const byTurn = new Map();
    const start = Date.now();
    while (Date.now() - start < 150000) {
      const s = await heatNow(page);
      if (!byTurn.has(s.turn)) byTurn.set(s.turn, s);
      if (await stepResult(page)) break;
      if (await page.locator('#result-overlay').isVisible()) continue;
      if (await coverVisible(page)) { await tapCover(page); continue; }
      if (await enabledActions(page).count() > 0) { await page.locator('.action-btn[data-action=charge]').click({ timeout: 1000 }).catch(() => {}); continue; }
      await sleep(100);
    }
    const t = (n) => byTurn.get(n);
    for (let n = 1; n <= 6; n++) assert(t(n), `${n}ターン目を 見られなかった`);
    assert(t(1).heat === 0 && t(1).level === 'calm', `1ターン目が さめていない: ${JSON.stringify(t(1))}`);
    for (let n = 2; n <= 5; n++) assert(t(n).heat > t(n - 1).heat, `${n}ターン目で あつくならない: ${t(n - 1).heat} → ${t(n).heat}`);
    assert(t(5).heat === 1 && t(5).level === 'spurt' && t(6).heat === 1 && t(6).level === 'final', `スパートと さいごの あつさがちがう: ${JSON.stringify([t(5), t(6)])}`);
    assert(t(1).line !== t(5).line, 'ヘッダーの ふちの色が 変わっていない');
    for (let n = 1; n <= 6; n++) {
      assert(t(n).pips === 6 && t(n).filled === n, `${n}ターン目の ゲージがちがう (${t(n).filled}/${t(n).pips})`);
      assert(t(n).lit === (n >= 5), `${n}ターン目の 🔥 の旗がちがう`);
      assert((t(n).edge !== 'none') === (n >= 5), `${n}ターン目の ふちの ゆらめきがちがう (${t(n).edge})`);
      if (n < 5) assert(t(n).forever.length === 0, `${n}ターン目に ずっと動くものがある: ${t(n).forever.join(',')}`);
    }
    if (process.env.SCRATCH) await page.screenshot({ path: `${process.env.SCRATCH}/heat-result.png` });
    await sleep(450);
    await page.locator('#replay-btn').click({ timeout: 2000 });
    await sleep(300);
    const again = await heatNow(page);
    assert(again.turn === 1 && again.heat === 0 && again.level === 'calm' && again.filled === 1 && again.edge === 'none',
      `新しい試合で もとにもどらない: ${JSON.stringify(again)}`);
  },

  // ラストスパートの帯のあとに「わざ パワーアップ！」のカード（4つの わざ）。スマホでも はみ出さない
  async powerUpCardWithSpurtCall(page) {
    await page.setViewportSize({ width: 390, height: 844 });
    await recordStage(page);
    await setup(page, { names: ['', ''], types: ['human', 'cpu'], mapSize: 5, maxTurns: 6 });
    const start = Date.now();
    let found = false;
    while (Date.now() - start < 120000) {
      if (await page.locator('#stage .power').count()) { found = true; break; }
      if (await coverVisible(page)) { await tapCover(page); continue; }
      if (await enabledActions(page).count() > 0) { await page.locator('.action-btn[data-action=charge]').click({ timeout: 1000 }).catch(() => {}); continue; }
      await sleep(40);
    }
    assert(found, '「わざ パワーアップ！」が出ない');
    await sleep(500); // カードが ひらききるまで
    const card = await page.evaluate(() => {
      const c = document.querySelector('#stage .power-card');
      if (!c) return null;
      return {
        head: c.querySelector('.power-head').textContent,
        w: c.offsetWidth, h: c.offsetHeight, iw: innerWidth, ih: innerHeight,
        notes: [...c.querySelectorAll('.power-note')].map((e) => e.textContent),
        fits: [...c.querySelectorAll('.power-note, .power-name, .power-head')].every((e) => e.scrollWidth <= e.clientWidth + 1),
        noteSize: parseFloat(getComputedStyle(c.querySelector('.power-note')).fontSize),
      };
    });
    if (process.env.SCRATCH) await page.screenshot({ path: `${process.env.SCRATCH}/power-card-phone.png` });
    assert(card, 'カードが すぐに消えた');
    assert(card.head.includes('わざ パワーアップ'), `カードの見出しがちがう: ${card.head}`);
    assert(JSON.stringify(card.notes) === JSON.stringify(['たま +2', 'あてたら ⭐3', 'ふせいだら ⭐+1', 'たま 1こ']), `カードの わざがちがう: ${card.notes.join(' / ')}`);
    assert(card.w <= card.iw && card.h <= card.ih, `カードが 画面からはみ出す (${card.w}x${card.h})`);
    assert(card.fits, 'カードの文字が はみ出している');
    assert(card.noteSize >= 16, `スマホで カードの文字が小さすぎる (${card.noteSize}px)`);
    const log = await stageLog(page);
    const spurt = log.find((e) => e.kind === 'stage' && e.cls.includes('call-spurt'));
    const power = log.find((e) => e.kind === 'stage' && e.cls === 'power');
    assert(spurt && power && spurt.turn === power.turn && spurt.turn.startsWith('ターン 5'), 'カードが ラストスパートの ターンに出ていない');
    const hold = await page.evaluate(() => Stage.TIMES.spurt.hold);
    assert(power.t - spurt.t >= hold - 50 && power.t - spurt.t <= hold + 400, `カードが ラストスパートの帯のあとに出ていない (${Math.round(power.t - spurt.t)}ms)`);
    const text = await logText(page);
    assert(text.includes('わざ パワーアップ！') && text.includes('はねかえす たま 1こ'), 'ログに パワーアップが書かれていない');
  },

  // ⭐ に差がついたら、左の一覧に順位（👑・2い…）。みんな同じ ⭐ のあいだは出さない。
  // 縦持ちの小さなチップでも 札（チップの左上の シール）は 切れず、名前に かぶらない
  async rankInPlayerList(page) {
    await page.setViewportSize({ width: 820, height: 1180 });
    await setup(page, { names: ['おじいちゃんだよ', 'ママ', 'たろう', 'はなこ'], types: ['human', 'cpu', 'cpu', 'cpu'], maxTurns: 8 });
    let differed = 0, tied = 0;
    const start = Date.now();
    while (Date.now() - start < 150000 && differed < 6) {
      if (await page.locator('#result-overlay').isVisible()) break;
      const s = await page.evaluate(() => [...document.querySelectorAll('#players-info .player-info-item')].map((it) => {
        const b = it.querySelector('.rank-badge');
        // 札は ぽんと出てくる（はじめは scale(0)）ので、動きの入らない 置き場所（offset）で はかる
        const ir = it.getBoundingClientRect(), pr = document.getElementById('left-panel').getBoundingClientRect();
        const nr = it.querySelector('.pname').getBoundingClientRect();
        const r = b && { left: ir.left + it.clientLeft + b.offsetLeft, top: ir.top + it.clientTop + b.offsetTop };
        if (r) { r.width = b.offsetWidth; r.right = r.left + r.width; r.bottom = r.top + b.offsetHeight; }
        return { score: Number(it.querySelector('.stat-line.score .stat-value').textContent), rank: b ? b.dataset.rank : null,
          lead: it.classList.contains('lead'),
          inside: !b || (r.width > 0 && r.left >= pr.left + 1 && r.top >= pr.top + 1 && r.right <= pr.right - 1),
          clear: !b || r.right <= nr.left + 2 || r.bottom <= nr.top + 4 };
      }));
      const scores = s.map((x) => x.score);
      if (scores.every((v) => v === scores[0])) {
        tied++;
        assert(s.every((x) => x.rank === null && !x.lead), `みんな同じ ⭐ なのに 順位が出ている: ${JSON.stringify(s)}`);
      } else {
        differed++;
        for (const x of s) {
          const r = 1 + scores.filter((v) => v > x.score).length;
          assert(x.rank === (r === 1 ? '👑' : `${r}い`), `順位の札がちがう (⭐${x.score} → ${x.rank}、正しくは ${r}い): ${JSON.stringify(s)}`);
          assert(x.lead === (r === 1), '1いの チップだけが 金色ではない');
          assert(x.inside, '順位の札が 一覧の枠で 切れている');
          assert(x.clear, '順位の札が 名前に かぶっている');
        }
        if (differed === 1 && process.env.SCRATCH) await page.screenshot({ path: `${process.env.SCRATCH}/ranks-portrait.png` });
      }
      if (await coverVisible(page)) { await tapCover(page); continue; }
      if (await enabledActions(page).count() > 0) {
        const shoot = page.locator('.action-btn[data-action=shoot]:not([disabled])');
        await (await shoot.count() ? shoot : page.locator('.action-btn[data-action=charge]')).click({ timeout: 1000 }).catch(() => {});
        if (await targetPadShown(page)) { await sleep(450); await page.locator('.target-btn').first().click({ timeout: 1000 }).catch(() => {}); }
        continue;
      }
      await sleep(150);
    }
    assert(tied > 0, 'はじめの みんな 0 の ところを 見られなかった');
    assert(differed > 0, '⭐ に差がつかなかった');
  },
};

// 人間の たまを 毎ターンの はじめに 1こにする（page.goto より前に呼ぶ）
async function ammoOneEachTurn(page, ammo = 1) {
  await page.addInitScript((n) => {
    document.addEventListener('DOMContentLoaded', () => {
      const orig = GameManager.prototype.applyMoves;
      GameManager.prototype.applyMoves = function (...args) {
        for (const p of this.players.values()) if (!p.isCPU) p.ammo = n;
        return orig.apply(this, args);
      };
    });
  }, ammo);
}

// いまの 行動ボタンの ようす（書いてあること・🔥・押せるか）
const buttonsNow = (page) => page.evaluate(() => ({
  turn: document.getElementById('turn-info').textContent,
  spurt: !document.getElementById('spurt-badge').classList.contains('hidden'),
  ammo: document.getElementById('ammo-display').textContent,
  btns: Object.fromEntries([...document.querySelectorAll('.action-btn')].map((b) => [b.dataset.action, {
    note: b.querySelector('.action-note').textContent, powered: b.classList.contains('powered'), enabled: !b.disabled,
    flame: getComputedStyle(b, '::after').content.includes('🔥'),
  }])),
}));

// いまの あつさ（--heat・data-heat・ヘッダーのふちの色・ゲージ・ふちの ゆらめき・ずっと動いているアニメーション）
const heatNow = (page) => page.evaluate(() => {
  const b = document.body;
  return {
    turn: Number(document.getElementById('turn-info').textContent.match(/ターン (\d+)/)[1]),
    heat: Number(b.style.getPropertyValue('--heat')),
    level: b.dataset.heat,
    line: getComputedStyle(document.getElementById('header')).borderBottomColor,
    pips: document.querySelectorAll('#turn-gauge .pip').length,
    filled: document.querySelectorAll('#turn-gauge .pip.done, #turn-gauge .pip.now').length,
    lit: !!document.querySelector('#turn-gauge .gauge-flag.lit'),
    edge: getComputedStyle(document.getElementById('heat-edge'), '::before').animationName,
    forever: document.getAnimations().filter((a) => a.effect && a.effect.getTiming().iterations === Infinity)
      .map((a) => `${a.animationName || '?'}@${a.effect.target?.id || a.effect.target?.className || '?'}`),
  };
});

// ==================== 実行 ====================
const only = process.argv[2];
const names = only ? [only] : Object.keys(scenarios);
for (const n of names) assert(scenarios[n], `シナリオ ${n} がない`);

const browser = await chromium.launch({ channel: 'chrome' });
let failed = 0;
for (const name of names) {
  const context = await browser.newContext({ viewport: { width: 1180, height: 820 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`console: ${m.text()}`); });
  page.on('response', (r) => { if (r.status() >= 400) errors.push(`http ${r.status()}: ${r.url()}`); });
  try {
    await scenarios[name](page, { errors, context, browser });
    assert(errors.length === 0, errors.join(' | '));
    console.log(`PASS ${name}`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${name}: ${e.message}`);
  } finally {
    await context.close().catch(() => {});
  }
}
await browser.close();
process.exit(failed ? 1 : 0);
