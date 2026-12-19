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
