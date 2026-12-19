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
async function setup(page, { names = ['', ''], types = [], mapSize = 5, maxTurns = 10, timeLimit = 0 } = {}) {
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
  await page.selectOption('#map-size', String(mapSize));
  await page.selectOption('#max-turns', String(maxTurns));
  await page.selectOption('#time-limit', String(timeLimit));
  await page.click('#start-btn');
}

const coverVisible = (page) => page.locator('#cover').isVisible();
async function tapCover(page) { await sleep(450); await page.locator('#cover-btn').click({ timeout: 2000 }).catch(() => {}); await sleep(100); }
const enabledActions = (page) => page.locator('.action-btn:not([disabled]):not(.cannot-afford)');

// 結果画面が出るまで、目隠し画面を進め、払える行動をランダムに選び続ける
async function playUntilResult(page, { maxMs = 150000 } = {}) {
  const start = Date.now();
  while (Date.now() - start < maxMs) {
    if (await page.locator('#result-overlay').isVisible()) return Date.now() - start;
    if (await coverVisible(page)) { await tapCover(page); continue; }
    const acts = enabledActions(page);
    const n = await acts.count();
    if (n > 0) {
      await acts.nth(Math.floor(Math.random() * n)).click({ timeout: 1000 }).catch(() => {});
      await sleep(100);
      if (await page.locator('#direction-pad.show').isVisible()) {
        const t = page.locator('.dir-btn.has-target:not([disabled])');
        if (await t.count()) await t.first().click(); else await page.locator('.dir-btn:not([disabled])').first().click();
      }
      continue;
    }
    await sleep(150);
  }
  throw new Error(`${maxMs}ms 以内に結果画面にたどり着かない`);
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
const logText = (page) => page.locator('#log-panel').innerText();

// ==================== シナリオ ====================
const scenarios = {
  async loadCheck(page) {
    await page.goto(BASE);
    await sleep(2000);
    const ok = await page.evaluate(() => typeof GameManager === 'function' && typeof GameRenderer === 'function');
    assert(ok, 'GameManager / GameRenderer がグローバルにない');
  },

  async fullGame2Humans(page) {
    await setup(page, { names: ['あ', 'い'], mapSize: 5, maxTurns: 10 });
    const ms = await playUntilResult(page, { maxMs: 150000 });
    assert(await page.locator('.result-row').count() === 2, '結果の行数が 2 ではない');
    console.log(`  (${Math.round(ms / 1000)} 秒で終了)`);
  },

  async oneHumanFiveCpu(page) {
    await setup(page, { names: ['', '', '', '', '', ''], types: ['human', 'cpu', 'cpu', 'cpu', 'cpu', 'cpu'], mapSize: 11, maxTurns: 10 });
    await playUntilResult(page, { maxMs: 150000 });
    assert(await page.locator('.result-row').count() === 6, '結果の行数が 6 ではない');
  },

  async doubleTapDoesNotSkip(page) {
    await setup(page, { names: ['', '', ''], mapSize: 5, maxTurns: 10 });
    await waitForChoice(page);
    await page.locator('.action-btn[data-action=charge]').dblclick();
    await sleep(200);
    assert(await coverVisible(page), '2度押しのあと目隠し画面が出ていない');
    assert(await page.locator('.action-btn[data-action=charge]').isDisabled(), '2度押しのあとも行動ボタンが押せる');
  },

  async timeLimitAutoCharges(page) {
    await setup(page, { names: ['', '', '', ''], mapSize: 5, maxTurns: 10, timeLimit: 5 });
    const start = Date.now();
    let doneTurn = null;
    while (Date.now() - start < 60000) {
      const text = await logText(page);
      const m = text.match(/\[T(\d+)\][^\n]*時間切れ/);
      if (m) doneTurn = Number(m[1]);
      if (doneTurn !== null && text.includes(`--- ターン ${doneTurn + 1} ---`)) break;
      if (await coverVisible(page)) { await tapCover(page); continue; }
      await sleep(200);
    }
    const text = await logText(page);
    assert(doneTurn !== null, '「時間切れ」が出なかった');
    const heads = [...text.matchAll(/--- ターン (\d+) ---/g)].map(m => Number(m[1]));
    assert(heads.length >= 2 && heads.every((n, i) => n === i + 1), `ターン見出しが重複または欠落: ${heads.join(',')}`);
  },

  async emptyNameGetsDefault(page) {
    await setup(page, { names: ['', ''], types: ['human', 'cpu'], mapSize: 5, maxTurns: 10 });
    await sleep(800);
    const info = await page.locator('#players-info').innerText();
    assert(info.includes('プレイヤー1') && info.includes('CPU2'), `既定の名前が入っていない: ${info}`);
  },

  async layoutPortraitLandscape(page, ctx) {
    for (const [label, w, h] of [['portrait', 820, 1180], ['landscape', 1180, 820]]) {
      const p = await ctx.context.newPage();
      p.on('pageerror', (e) => ctx.errors.push(`pageerror(${label}): ${e.message}`));
      await p.setViewportSize({ width: w, height: h });
      await setup(p, { names: ['', ''], mapSize: 7, maxTurns: 10 });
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
    await setup(page, { names: ['', ''], mapSize: 7, maxTurns: 10 });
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
    await setup(page, { names: ['', '', ''], mapSize: 5, maxTurns: 10 });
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
    assert(x1 < x2 && y1 < y2, '「準備OK」と「ガード」が重なっていない（テストの前提が崩れた）');
    await page.mouse.dblclick((x1 + x2) / 2, (y1 + y2) / 2);
    await sleep(600);
    assert(!(await coverVisible(page)), '「準備OK」の2度押しで行動が決まってしまった');
    assert(await enabledActions(page).count() > 0, '選択画面が開いていない');
  },

  async boardStaysSquare(page, ctx) {
    for (const [label, w, h] of [['portrait', 820, 1180], ['landscape', 1180, 820]]) {
      const p = await ctx.context.newPage();
      p.on('pageerror', (e) => ctx.errors.push(`pageerror(${label}): ${e.message}`));
      await p.setViewportSize({ width: w, height: h });
      await setup(p, { names: ['', '', ''], mapSize: 9, maxTurns: 10 });
      await waitForChoice(p);
      const square = async (when) => {
        await sleep(450);
        const b = await p.locator('#game-canvas').boundingBox();
        assert(Math.abs(b.width - b.height) <= 1, `${label} ${when}: 盤面が正方形でない (${b.width}x${b.height})`);
      };
      await square('選択画面');
      await p.locator('.action-btn[data-action=shoot]').click();
      assert(await p.locator('#direction-pad.show').isVisible(), `${label}: 方向パッドが出ない`);
      await square('方向パッド表示中');
      await p.close();
    }
  },

  async confirmBackDuringGame(page) {
    await setup(page, { names: ['', ''], mapSize: 7, maxTurns: 10 });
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
    await setup(page, { names: ['', ''], mapSize: 7, maxTurns: 10 });
    await sleep(500);
    assert(await closeAndWatch(page) === 'beforeunload', '対戦中に離れようとしても確認が出ない');
  },
};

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
